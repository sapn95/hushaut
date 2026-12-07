// Expenses: who paid what, for whom, on which day. A write runs in one
// transaction that holds its checks, the rows, the shares and the history
// row, and nothing is awaited between a read and a write.
import { MAX_AMOUNT } from '../../public/lib/money.js';
import { computeShares, normalizeSplit } from '../../public/lib/split.js';
import { ConflictError, ValidationError, NotFoundError } from './errors.mjs';
import {
  checkContext, checkDay, cleanText, guardStored, isActiveMember, isMonth, nextMonthStart, parseOp,
  requireHousehold, requireId, requireVersion, writeOp,
} from './shared.mjs';

/** Checked in code, not in the schema: the list grows with the releases. */
export const CATEGORIES = ['groceries', 'household', 'fixed', 'going_out', 'other'];

const CLIENT_ID = /^[A-Za-z0-9_-]{16,64}$/;

const KEYS = { deleted: 'error.expense.deleted', not_deleted: 'error.expense.not_deleted', locked: 'error.expense.locked' };

// The columns a caller may see. `client_id` is the retry key of one device
// and says nothing to anybody else, so it never leaves the store.
const COLUMNS = 'id, amount, purpose, day, category, paid_by, split, version, created_by, created_at, deleted_at';

export function createExpenses(db, { householdId, timeZone }) {
  /** The expense with its shares and the parsed split, deleted or not, or undefined. */
  function load(id) {
    const row = db.get(`SELECT ${COLUMNS} FROM expense WHERE id = ? AND household_id = ?`, id, householdId);
    if (!row) return undefined;
    const shares = db.all('SELECT member_id AS member, amount FROM share WHERE expense_id = ? ORDER BY member_id', id);
    return { ...row, split: JSON.parse(row.split), shares };
  }

  /** The expense, deleted ones included, or NotFoundError. */
  function get(id) {
    const expense = load(requireId(id));
    if (!expense) throw new NotFoundError();
    return expense;
  }

  /**
   * Checks the fields of an expense and works out its shares. `stored` is the
   * row an update changes: a payer or participant who is inactive now is
   * accepted when the stored row already had them, because the edit does
   * not pull anybody in. Throws a ValidationError for the first wrong field.
   */
  function checkFields(input, ctx, stored) {
    const fields = typeof input === 'object' && input !== null ? input : {};
    const { amount } = fields;
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > MAX_AMOUNT) throw new ValidationError('amount', 'error.expense.amount');
    const purpose = cleanText(fields.purpose, 80);
    if (purpose === null) throw new ValidationError('purpose', 'error.expense.purpose');
    const { open_month: openMonth } = requireHousehold(db, householdId);
    const day = checkDay(fields.day, { openMonth, now: ctx.now, timeZone });
    if (!CATEGORIES.includes(fields.category)) throw new ValidationError('category', 'error.expense.category');
    const paidBy = fields.paid_by;
    if (!isActiveMember(db, householdId, paidBy) && !(stored && stored.paid_by === paidBy)) {
      throw new ValidationError('paid_by', 'error.expense.paid_by');
    }
    const split = normalizeSplit(fields.split);
    if (!split.ok) throw new ValidationError('split', split.key);
    const computed = computeShares({ amount, paidBy, split: split.split });
    if (!computed.ok) throw new ValidationError('split', computed.key);
    for (const member of split.split.members) {
      if (!isActiveMember(db, householdId, member) && !stored?.split.members.includes(member)) throw new ValidationError('split', 'error.split.member');
    }
    return { amount, purpose, day, category: fields.category, paid_by: paidBy, split: split.split, shares: computed.shares };
  }

  /**
   * True when a repeated request carries what the stored expense holds. Only
   * the fields are compared, never the rules: a retry of a booking whose day
   * has fallen out of the window since is still the same booking. A value
   * that does not even parse is a different one.
   */
  function sameBody(stored, input) {
    const split = normalizeSplit(input.split);
    return split.ok
      && input.amount === stored.amount
      && cleanText(input.purpose, 80) === stored.purpose
      && input.day === stored.day
      && input.category === stored.category
      && input.paid_by === stored.paid_by
      && JSON.stringify(split.split) === JSON.stringify(stored.split);
  }

  const insertShares = (id, shares) => {
    for (const { member, amount } of shares) db.run('INSERT INTO share (expense_id, member_id, amount) VALUES (?, ?, ?)', id, member, amount);
  };

  /**
   * Books an expense. `input` is `{ client_id, amount, purpose, day, category,
   * paid_by, split }`. Returns `{ expense, created }`. A repeat of the same
   * `client_id` by the same member returns the stored expense with
   * `created: false` and writes nothing, so a double tap or a retry after a
   * lost answer cannot book twice. A repeat with other values is a
   * ConflictError: the first try was saved, and a 200 would tell the person
   * that the corrected values were.
   */
  function create(input, ctx) {
    checkContext(ctx, db, householdId);
    const clientId = input?.client_id;
    if (typeof clientId !== 'string' || !CLIENT_ID.test(clientId)) throw new ValidationError('client_id', 'error.booking.client_id');
    return db.transaction(() => {
      // Looked up before the other checks: the answer to a retry is the row
      // that was booked, even if its day has fallen out of the window since.
      const again = db.get('SELECT id FROM expense WHERE household_id = ? AND created_by IS ? AND client_id = ?', householdId, ctx.by, clientId);
      if (again) {
        const stored = load(again.id);
        if (!sameBody(stored, input)) throw new ConflictError('client_id', 'error.booking.saved_before');
        return { expense: stored, created: false };
      }
      const f = checkFields(input, ctx, null);
      const { lastInsertRowid } = db.run(
        `INSERT INTO expense (household_id, amount, purpose, day, category, paid_by, split, client_id, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        householdId, f.amount, f.purpose, f.day, f.category, f.paid_by, JSON.stringify(f.split), clientId, ctx.by, ctx.now.toISOString(),
      );
      const id = Number(lastInsertRowid);
      insertShares(id, f.shares);
      const expense = load(id);
      writeOp(db, householdId, ctx, { entity: 'expense', entityId: id, action: 'create', after: expense });
      return { expense, created: true };
    });
  }

  /**
   * Changes an expense. `input` is the fields of a create without `client_id`,
   * plus `version`, the one the caller read. A missing version is a
   * ValidationError, a wrong one a StaleError, and a deleted expense or one in
   * a closed month a ConflictError. Returns the expense.
   */
  function update(id, input, ctx) {
    checkContext(ctx, db, householdId);
    requireId(id);
    const version = requireVersion(input);
    return db.transaction(() => {
      const stored = load(id);
      guardStored({ stored, keys: KEYS, openMonth: requireHousehold(db, householdId).open_month, version, wantDeleted: false });
      const f = checkFields(input, ctx, stored);
      const { changes } = db.run(
        `UPDATE expense SET amount = ?, purpose = ?, day = ?, category = ?, paid_by = ?, split = ?, version = version + 1
          WHERE id = ? AND household_id = ? AND version = ?`,
        f.amount, f.purpose, f.day, f.category, f.paid_by, JSON.stringify(f.split), id, householdId, version,
      );
      // The guard read the same version in the same transaction.
      if (changes !== 1) throw new Error('an expense changed under its own transaction');
      db.run('DELETE FROM share WHERE expense_id = ?', id);
      insertShares(id, f.shares);
      const expense = load(id);
      writeOp(db, householdId, ctx, { entity: 'expense', entityId: id, action: 'update', before: stored, after: expense });
      return expense;
    });
  }

  /** Sets `deleted_at` or clears it, and writes the history row. */
  function toggle(id, input, ctx, { restoring }) {
    checkContext(ctx, db, householdId);
    requireId(id);
    const version = requireVersion(input);
    return db.transaction(() => {
      const stored = load(id);
      guardStored({ stored, keys: KEYS, openMonth: requireHousehold(db, householdId).open_month, version, wantDeleted: restoring });
      // A restore is a booking again: it meets the rules of a create.
      if (restoring) checkFields(stored, ctx, null);
      db.run('UPDATE expense SET deleted_at = ?, version = version + 1 WHERE id = ? AND household_id = ?', restoring ? null : ctx.now.toISOString(), id, householdId);
      const expense = load(id);
      writeOp(db, householdId, ctx, { entity: 'expense', entityId: id, action: restoring ? 'restore' : 'remove', before: stored, after: expense });
      return expense;
    });
  }

  /** Deletes an expense softly: the row stays, `deleted_at` is set, and a restore brings it back. */
  const remove = (id, input, ctx) => toggle(id, input, ctx, { restoring: false });

  /** Brings a deleted expense back, under the same checks as a create. */
  const restore = (id, input, ctx) => toggle(id, input, ctx, { restoring: true });

  /** The history rows of an expense, oldest first, parsed. */
  function history(id) {
    get(id);
    return db.all("SELECT * FROM op WHERE household_id = ? AND entity = 'expense' AND entity_id = ? ORDER BY id", householdId, id).map(parseOp);
  }

  /**
   * The live expenses of `month` (default: the open month), newest day first
   * and then newest id, with their shares. `category` narrows the list.
   */
  function list({ month, category } = {}) {
    const wanted = month ?? requireHousehold(db, householdId).open_month;
    if (!isMonth(wanted)) throw new ValidationError('month', 'error.ledger.month');
    if (category !== undefined && !CATEGORIES.includes(category)) throw new ValidationError('category', 'error.expense.category');
    const from = `${wanted}-01`;
    const to = nextMonthStart(wanted);
    const filter = category === undefined ? '' : ' AND category = ?';
    const rows = db.all(
      `SELECT ${COLUMNS} FROM expense WHERE household_id = ? AND deleted_at IS NULL AND day >= ? AND day < ?${filter} ORDER BY day DESC, id DESC`,
      householdId, from, to, ...(category === undefined ? [] : [category]),
    );
    const byExpense = new Map(rows.map(row => [row.id, []]));
    for (const share of db.all(
      `SELECT s.expense_id, s.member_id AS member, s.amount FROM share s JOIN expense e ON e.id = s.expense_id
        WHERE e.household_id = ? AND e.deleted_at IS NULL AND e.day >= ? AND e.day < ? ORDER BY s.member_id`, householdId, from, to,
    )) byExpense.get(share.expense_id)?.push({ member: share.member, amount: share.amount });
    return rows.map(row => ({ ...row, split: JSON.parse(row.split), shares: byExpense.get(row.id) }));
  }

  /** The months that have live expenses, newest first. */
  function months() {
    return db.all('SELECT DISTINCT substr(day, 1, 7) AS month FROM expense WHERE household_id = ? AND deleted_at IS NULL ORDER BY month DESC', householdId).map(row => row.month);
  }

  return { create, update, remove, restore, get, history, list, months };
}

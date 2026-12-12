// Expenses: who paid what, for whom, on which day. A write runs in one
// transaction that holds its checks, the rows, the shares and the history
// row, and nothing is awaited between a read and a write.
import { MAX_AMOUNT } from '../../public/lib/money.js';
import { normalizePeriod } from '../../public/lib/period.js';
import { computeShares, normalizeSplit } from '../../public/lib/split.js';
import { ConflictError, ValidationError, NotFoundError } from './errors.mjs';
import { finishItems } from './list.mjs';
import {
  checkContext, checkDay, cleanText, guardStored, insertShares, isActiveMember, isMonth, nextMonthStart, parseOp, periodOf,
  readStays, requireHousehold, requireId, requireVersion, shareOut, writeOp,
} from './shared.mjs';

/** Checked in code, not in the schema: the list grows with the releases. */
export const CATEGORIES = ['groceries', 'drinks', 'household', 'fixed', 'going_out', 'other'];

const CLIENT_ID = /^[A-Za-z0-9_-]{16,64}$/;

const KEYS = { deleted: 'error.expense.deleted', not_deleted: 'error.expense.not_deleted', locked: 'error.expense.locked' };

// The columns a caller may see. `client_id` is the retry key of one device
// and says nothing to anybody else, so it never leaves the store.
const COLUMNS = 'id, amount, purpose, day, category, paid_by, split, period_from, period_to, repeating_id, due_day, version, created_by, created_at, deleted_at';

/** A stored row as a caller sees it: the two period columns folded into `period`, the split parsed. */
function present(row, shares) {
  const rest = { ...row };
  delete rest.period_from;
  delete rest.period_to;
  return { ...rest, split: JSON.parse(row.split), period: periodOf(row), shares };
}

/**
 * The expense of a household with its shares and the parsed split, deleted or
 * not, or undefined. Exported for the repeating store, which books expenses
 * itself and needs the same row for its history.
 */
export function loadExpense(db, householdId, id) {
  const row = db.get(`SELECT ${COLUMNS} FROM expense WHERE id = ? AND household_id = ?`, id, householdId);
  if (!row) return undefined;
  const shares = db.all('SELECT member_id AS member, amount, days FROM share WHERE expense_id = ? ORDER BY member_id', id).map(shareOut);
  return present(row, shares);
}

export function createExpenses(db, { householdId, timeZone }) {
  const load = id => loadExpense(db, householdId, id);

  /** The expense, deleted ones included, or NotFoundError. */
  function get(id) {
    const expense = load(requireId(id));
    if (!expense) throw new NotFoundError();
    return expense;
  }

  /** The person whose part of a direct fixed cost this expense is, or 0 for any other expense. */
  function partOf(id) {
    return db.get('SELECT repeat_part FROM expense WHERE id = ? AND household_id = ?', id, householdId)?.repeat_part ?? 0;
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
    const period = normalizePeriod(fields.period);
    if (!period.ok) throw new ValidationError('period', period.key);
    // The stays are read only for a period, which is the only thing that weighs them.
    const stays = period.period ? readStays(db, householdId, split.split.members) : undefined;
    const computed = computeShares({ amount, paidBy, split: split.split, period: period.period, stays });
    if (!computed.ok) throw new ValidationError(computed.key.startsWith('error.period.') ? 'period' : 'split', computed.key);
    for (const member of split.split.members) {
      if (!isActiveMember(db, householdId, member) && !stored?.split.members.includes(member)) throw new ValidationError('split', 'error.split.member');
    }
    return { amount, purpose, day, category: fields.category, paid_by: paidBy, split: split.split, period: period.period, stays, shares: computed.shares };
  }

  /**
   * True when a repeated request carries what the stored expense holds. Only
   * the fields are compared, never the rules: a retry of a booking whose day
   * has fallen out of the window since is still the same booking. A value
   * that does not even parse is a different one.
   */
  function sameBody(stored, input) {
    const split = normalizeSplit(input.split);
    const period = normalizePeriod(input.period);
    return split.ok
      && period.ok
      && (period.period?.from ?? null) === (stored.period?.from ?? null)
      && (period.period?.to ?? null) === (stored.period?.to ?? null)
      && input.amount === stored.amount
      && cleanText(input.purpose, 80) === stored.purpose
      && input.day === stored.day
      && input.category === stored.category
      && input.paid_by === stored.paid_by
      && JSON.stringify(split.split) === JSON.stringify(stored.split);
  }

  /**
   * The ids of `finish_list`: the checked items of the shopping list that this
   * expense finishes. Absent is none. A list that is no list of ids, too long
   * or holding a repeated one is refused.
   */
  function finishIds(input) {
    const given = input?.finish_list;
    if (given === undefined || given === null) return [];
    if (!Array.isArray(given) || given.length > 300 || !given.every(id => Number.isSafeInteger(id) && id >= 1) || new Set(given).size !== given.length) {
      throw new ValidationError('finish_list', 'error.list.finish');
    }
    return given;
  }

  /**
   * Books an expense. `input` is `{ client_id, amount, purpose, day, category,
   * paid_by, split, period }`; `period` is `{ from, to }` or absent. With
   * `finish_list` (ids of checked shopping-list items) the same transaction
   * takes those items off the list once the expense is stored, so a cart is
   * emptied exactly when its expense is saved and never before. Returns `{ expense, created }`
   * and, with `finish_list`, `finished`: the ids that were taken off. A repeat of the same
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
    const finish = finishIds(input);
    return db.transaction(() => {
      // Looked up before the other checks: the answer to a retry is the row
      // that was booked, even if its day has fallen out of the window since.
      const again = db.get('SELECT id FROM expense WHERE household_id = ? AND created_by IS ? AND client_id = ?', householdId, ctx.by, clientId);
      if (again) {
        const stored = load(again.id);
        if (!sameBody(stored, input)) throw new ConflictError('client_id', 'error.booking.saved_before');
        return { expense: stored, created: false, ...(finish.length > 0 ? { finished: [] } : {}) };
      }
      const f = checkFields(input, ctx, null);
      const { lastInsertRowid } = db.run(
        `INSERT INTO expense (household_id, amount, purpose, day, category, paid_by, split, period_from, period_to, client_id, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        householdId, f.amount, f.purpose, f.day, f.category, f.paid_by, JSON.stringify(f.split), f.period?.from ?? null, f.period?.to ?? null, clientId, ctx.by, ctx.now.toISOString(),
      );
      const id = Number(lastInsertRowid);
      insertShares(db, id, f.shares, f.stays);
      const expense = load(id);
      writeOp(db, householdId, ctx, { entity: 'expense', entityId: id, action: 'create', after: expense });
      return { expense, created: true, ...(finish.length > 0 ? { finished: finishItems(db, householdId, ctx, finish) } : {}) };
    });
  }

  /**
   * Changes an expense. `input` is the fields of a create without `client_id`,
   * plus `version`, the one the caller read. A missing version is a
   * ValidationError, a wrong one a StaleError, a deleted expense a ConflictError and one in
   * a closed month a LockedError. Returns the expense.
   */
  function update(id, input, ctx) {
    checkContext(ctx, db, householdId);
    requireId(id);
    const version = requireVersion(input);
    return db.transaction(() => {
      const stored = load(id);
      guardStored({ stored, keys: KEYS, openMonth: requireHousehold(db, householdId).open_month, version, wantDeleted: false });
      // The part of a direct fixed cost is paid by the person it belongs to (a CHECK says so): another payer is refused here, not left to the schema.
      if (partOf(id) !== 0 && input?.paid_by !== stored.paid_by) throw new ValidationError('paid_by', 'error.expense.part_payer');
      const f = checkFields(input, ctx, stored);
      const { changes } = db.run(
        `UPDATE expense SET amount = ?, purpose = ?, day = ?, category = ?, paid_by = ?, split = ?, period_from = ?, period_to = ?, version = version + 1
          WHERE id = ? AND household_id = ? AND version = ?`,
        f.amount, f.purpose, f.day, f.category, f.paid_by, JSON.stringify(f.split), f.period?.from ?? null, f.period?.to ?? null, id, householdId, version,
      );
      // The guard read the same version in the same transaction.
      if (changes !== 1) throw new Error('an expense changed under its own transaction');
      db.run('DELETE FROM share WHERE expense_id = ?', id);
      insertShares(db, id, f.shares, f.stays);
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
      `SELECT s.expense_id, s.member_id AS member, s.amount, s.days FROM share s JOIN expense e ON e.id = s.expense_id
        WHERE e.household_id = ? AND e.deleted_at IS NULL AND e.day >= ? AND e.day < ? ORDER BY s.member_id`, householdId, from, to,
    )) byExpense.get(share.expense_id)?.push(shareOut(share));
    return rows.map(row => present(row, byExpense.get(row.id)));
  }

  /** The months that have live expenses, newest first. */
  function months() {
    return db.all('SELECT DISTINCT substr(day, 1, 7) AS month FROM expense WHERE household_id = ? AND deleted_at IS NULL ORDER BY month DESC', householdId).map(row => row.month);
  }

  return { create, update, remove, restore, get, history, list, months, partOf };
}

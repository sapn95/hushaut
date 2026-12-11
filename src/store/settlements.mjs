// Settlements: one person paid another to bring a balance towards zero. The
// direction always comes from the caller. The store never derives it from a
// balance, because the balance can change while a form is open.
import { MAX_AMOUNT } from '../../public/lib/money.js';
import { isDay } from '../../public/lib/period.js';
import { ConflictError, ValidationError, NotFoundError } from './errors.mjs';
import {
  checkContext, checkDay, guardStored, isActiveMember, parseOp, requireHousehold, requireId, requireVersion, writeOp,
} from './shared.mjs';

/** Checked in code, not in the schema: the list grows with the releases. */
export const WAYS = ['twint', 'bank', 'cash'];

const CLIENT_ID = /^[A-Za-z0-9_-]{16,64}$/;

const KEYS = { deleted: 'error.settlement.deleted', not_deleted: 'error.settlement.not_deleted', locked: 'error.settlement.locked' };

// `client_id` stays inside the store, as it does for expenses.
const COLUMNS = 'id, from_member, to_member, amount, day, way, repeating_id, due_day, version, created_by, created_at, deleted_at';

/** The settlement of a household, deleted or not, or undefined. Exported for the repeating store. */
export const loadSettlement = (db, householdId, id) => db.get(`SELECT ${COLUMNS} FROM settlement WHERE id = ? AND household_id = ?`, id, householdId);

export function createSettlements(db, { householdId, timeZone }) {
  /** The settlement, deleted or not, or undefined. */
  const load = id => loadSettlement(db, householdId, id);

  /** The settlement, deleted ones included, or NotFoundError. */
  function get(id) {
    const settlement = load(requireId(id));
    if (!settlement) throw new NotFoundError();
    return settlement;
  }

  /**
   * Checks the fields of a settlement. `stored` is the row an update
   * changes: a member who is inactive now is accepted when the stored row
   * already named them.
   */
  function checkFields(input, ctx, stored) {
    const fields = typeof input === 'object' && input !== null ? input : {};
    const { amount, from_member: from, to_member: to } = fields;
    if (!isActiveMember(db, householdId, from) && !(stored && stored.from_member === from)) throw new ValidationError('from_member', 'error.settlement.from_member');
    if (!isActiveMember(db, householdId, to) && !(stored && stored.to_member === to)) throw new ValidationError('to_member', 'error.settlement.to_member');
    if (from === to) throw new ValidationError('to_member', 'error.settlement.same_member');
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > MAX_AMOUNT) throw new ValidationError('amount', 'error.settlement.amount');
    const day = checkDay(fields.day, { openMonth: requireHousehold(db, householdId).open_month, now: ctx.now, timeZone });
    if (!WAYS.includes(fields.way)) throw new ValidationError('way', 'error.settlement.way');
    return { from_member: from, to_member: to, amount, day, way: fields.way };
  }

  /**
   * True when a repeated request carries what the stored settlement holds. Only the fields are compared, never the rules.
   * A day in a closed month was stored on the first day of a later month (see `create`), so a valid day in an earlier month matches that.
   */
  const sameBody = (stored, input) => ['from_member', 'to_member', 'amount', 'way'].every(field => input[field] === stored[field])
    && (input.day === stored.day || (isDay(input.day) && stored.day.endsWith('-01') && input.day.slice(0, 7) < stored.day.slice(0, 7)));

  /**
   * Books a settlement: `{ client_id, from_member, to_member, amount, day,
   * way }`, `from_member` having paid `to_member`. Returns
   * `{ settlement, created }`, and a repeat of the same `client_id` by the
   * same member returns the stored one with `created: false`. A payment that
   * is entered after its month was closed is dated on the first open day: it
   * happened, and the balance has to show it. An expense in a closed month is
   * refused, and so is moving a settlement into one.
   */
  function create(input, ctx) {
    checkContext(ctx, db, householdId);
    const clientId = input?.client_id;
    if (typeof clientId !== 'string' || !CLIENT_ID.test(clientId)) throw new ValidationError('client_id', 'error.booking.client_id');
    return db.transaction(() => {
      const again = db.get('SELECT id FROM settlement WHERE household_id = ? AND created_by IS ? AND client_id = ?', householdId, ctx.by, clientId);
      if (again) {
        const stored = load(again.id);
        if (!sameBody(stored, input)) throw new ConflictError('client_id', 'error.booking.saved_before');
        return { settlement: stored, created: false };
      }
      const firstOpen = `${requireHousehold(db, householdId).open_month}-01`;
      const late = isDay(input.day) && input.day < firstOpen;
      const f = checkFields(late ? { ...input, day: firstOpen } : input, ctx, null);
      const { lastInsertRowid } = db.run(
        `INSERT INTO settlement (household_id, from_member, to_member, amount, day, way, client_id, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        householdId, f.from_member, f.to_member, f.amount, f.day, f.way, clientId, ctx.by, ctx.now.toISOString(),
      );
      const settlement = load(Number(lastInsertRowid));
      writeOp(db, householdId, ctx, { entity: 'settlement', entityId: settlement.id, action: 'create', after: settlement });
      return { settlement, created: true };
    });
  }

  /** Changes a settlement. `input` is the fields of a create without `client_id`, plus `version`. Returns the settlement. */
  function update(id, input, ctx) {
    checkContext(ctx, db, householdId);
    requireId(id);
    const version = requireVersion(input);
    return db.transaction(() => {
      const stored = load(id);
      guardStored({ stored, keys: KEYS, openMonth: requireHousehold(db, householdId).open_month, version, wantDeleted: false });
      const f = checkFields(input, ctx, stored);
      db.run(
        `UPDATE settlement SET from_member = ?, to_member = ?, amount = ?, day = ?, way = ?, version = version + 1
          WHERE id = ? AND household_id = ? AND version = ?`,
        f.from_member, f.to_member, f.amount, f.day, f.way, id, householdId, version,
      );
      const settlement = load(id);
      writeOp(db, householdId, ctx, { entity: 'settlement', entityId: id, action: 'update', before: stored, after: settlement });
      return settlement;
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
      db.run('UPDATE settlement SET deleted_at = ?, version = version + 1 WHERE id = ? AND household_id = ?', restoring ? null : ctx.now.toISOString(), id, householdId);
      const settlement = load(id);
      writeOp(db, householdId, ctx, { entity: 'settlement', entityId: id, action: restoring ? 'restore' : 'remove', before: stored, after: settlement });
      return settlement;
    });
  }

  /** Deletes a settlement softly. */
  const remove = (id, input, ctx) => toggle(id, input, ctx, { restoring: false });

  /** Brings a deleted settlement back, under the same checks as a create. */
  const restore = (id, input, ctx) => toggle(id, input, ctx, { restoring: true });

  /** The history rows of a settlement, oldest first, parsed. */
  function history(id) {
    get(id);
    return db.all("SELECT * FROM op WHERE household_id = ? AND entity = 'settlement' AND entity_id = ? ORDER BY id", householdId, id).map(parseOp);
  }

  /** The live settlements, newest day first and then newest id. */
  function list() {
    return db.all(`SELECT ${COLUMNS} FROM settlement WHERE household_id = ? AND deleted_at IS NULL ORDER BY day DESC, id DESC`, householdId);
  }

  return { create, update, remove, restore, get, history, list };
}

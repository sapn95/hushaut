// One household: its name, which month the books start in, which month is
// open, and the start balance. The store is bound to one household id. The
// row is made by `access.createHousehold`, never from a GET, because the
// month it names depends on the time zone.
import { MAX_AMOUNT } from '../../public/lib/money.js';
import { ConflictError, ValidationError } from './errors.mjs';
import { checkContext, cleanText, isMonth, monthOf, requireAdmin, requireHousehold, todayIn, writeOp } from './shared.mjs';

const ID_KEY = /^[1-9][0-9]{0,14}$/;

// How far back the books may start: two years. A typo in the year would
// otherwise open a household years ago.
const MAX_MONTHS_BACK = 24;

/** The number of months from year 0 to `month`, to take a difference of two months. */
const monthIndex = month => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));

export function createHousehold(db, { householdId, timeZone }) {
  /** `{ id, name, start_month, open_month }`. */
  function get() {
    return requireHousehold(db, householdId);
  }

  /**
   * Renames the household. Administrators only. The last name wins, so there
   * is no version: a rename is rare.
   */
  function rename(name, ctx) {
    checkContext(ctx, db, householdId);
    requireAdmin(db, householdId, ctx.by);
    const clean = cleanText(name, 40);
    if (clean === null) throw new ValidationError('household', 'error.household.name');
    return db.transaction(() => {
      const before = get();
      db.run('UPDATE household SET name = ? WHERE id = ?', clean, householdId);
      writeOp(db, householdId, ctx, { entity: 'household', entityId: householdId, action: 'rename', before: { name: before.name }, after: { name: clean } });
      return get();
    });
  }

  /** The start month and the start balance as `[{ member, amount }]`, by member. Zero rows are not stored. */
  function start() {
    const { start_month: month } = requireHousehold(db, householdId);
    return {
      start_month: month,
      balances: db.all("SELECT member_id AS member, amount FROM carry WHERE household_id = ? AND month = ? AND source = 'start' ORDER BY member_id", householdId, month),
    };
  }

  /**
   * What the open month starts from: `{ month, source, balances }`, the carry
   * rows of the open month by member. `source` is `start` while the books are
   * still in their first month and `close` after a month was closed. Zero
   * rows are not stored, neither of a start balance nor of a close.
   */
  function carry() {
    const { start_month: first, open_month: month } = requireHousehold(db, householdId);
    return {
      month,
      source: month === first ? 'start' : 'close',
      balances: db.all('SELECT member_id AS member, amount FROM carry WHERE household_id = ? AND month = ? ORDER BY member_id', householdId, month),
    };
  }

  /** The balances of `input` as a Map from member id to Rappen, or null when they are malformed. */
  function readBalances(input) {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
    const keys = Object.keys(input);
    if (!keys.every(k => ID_KEY.test(k))) return null;
    const out = new Map();
    for (const k of keys) {
      const value = input[k];
      if (!Number.isSafeInteger(value) || Math.abs(value) > MAX_AMOUNT) return null;
      out.set(Number(k), value);
    }
    return out;
  }

  /** The state the history keeps: the month and the balances by member id. */
  const snapshot = ({ start_month: month, balances }) => ({ start_month: month, balances: Object.fromEntries(balances.map(row => [String(row.member), row.amount])) });

  /**
   * Sets the start month and the start balance. `balances` is
   * `{ '<memberId>': Rappen }`, positive meaning the others owe that member,
   * and it must add up to zero. Only while no month has been closed, and not
   * for a month after today, more than 24 months before it, or after the
   * earliest live booking.
   */
  function setStart(input, ctx) {
    checkContext(ctx, db, householdId);
    // `input` is parsed JSON in the end, so it can be null, which destructuring would not survive.
    const month = input?.start_month;
    const balances = input?.balances;
    if (!isMonth(month)) throw new ValidationError('start_month', 'error.start.month');
    const table = readBalances(balances);
    if (!table) throw new ValidationError('balances', 'error.start.balances');
    let sum = 0;
    for (const amount of table.values()) sum += amount;
    if (sum !== 0) throw new ValidationError('balances', 'error.start.sum');

    return db.transaction(() => {
      const row = requireHousehold(db, householdId);
      if (row.open_month !== row.start_month) throw new ConflictError('start_month', 'error.start.locked');
      const current = monthOf(todayIn(ctx.now, timeZone));
      if (month > current) throw new ValidationError('start_month', 'error.start.future');
      if (monthIndex(current) - monthIndex(month) > MAX_MONTHS_BACK) throw new ValidationError('start_month', 'error.start.past');
      for (const id of table.keys()) {
        if (!db.get('SELECT 1 AS found FROM member WHERE id = ? AND household_id = ?', id, householdId)) throw new ValidationError('balances', 'error.start.balances');
      }
      const earliest = db.get(
        `SELECT MIN(day) AS day FROM (
           SELECT day FROM expense WHERE household_id = ?1 AND deleted_at IS NULL
           UNION ALL SELECT day FROM settlement WHERE household_id = ?1 AND deleted_at IS NULL)`,
        householdId,
      ).day;
      if (earliest && month > monthOf(earliest)) throw new ConflictError('start_month', 'error.start.after_booking');

      const before = snapshot(start());
      db.run("DELETE FROM carry WHERE household_id = ? AND source = 'start'", householdId);
      // The month moves first: SQL refuses a carry row for a month before the open one.
      db.run('UPDATE household SET start_month = ?, open_month = ? WHERE id = ?', month, month, householdId);
      for (const [id, amount] of [...table].sort((a, b) => a[0] - b[0])) {
        if (amount !== 0) db.run("INSERT INTO carry (household_id, month, member_id, amount, source) VALUES (?, ?, ?, ?, 'start')", householdId, month, id, amount);
      }
      const result = start();
      writeOp(db, householdId, ctx, { entity: 'start', action: 'set', before, after: snapshot(result) });
      return result;
    });
  }

  return { get, rename, start, carry, setStart };
}

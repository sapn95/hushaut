// One household: its name, which month the books start in, which month is
// open, and the start balance. The store is bound to one household id. The
// row is made by `access.createHousehold`, never from a GET, because the
// month it names depends on the time zone.
import { MAX_AMOUNT } from '../../public/lib/money.js';
import { normalizeSplit } from '../../public/lib/split.js';
import { ConflictError, ValidationError } from './errors.mjs';
import { checkContext, checkVersion, cleanText, isMonth, monthOf, requireAdmin, requireHousehold, todayIn, writeOp } from './shared.mjs';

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

  /** The ids of the active members, ascending. */
  const activeIds = () => db.all('SELECT id FROM member WHERE household_id = ? AND active = 1 ORDER BY id', householdId).map(row => row.id);

  /**
   * The standard split of the household, as it applies today: `{ mode, members,
   * percent, version, fell_back, saved }`. `mode` is `equal` or `percent`,
   * `members` the active members, `percent` the table of a percent default
   * (member id to whole percent, null for equal) and `version` the number of
   * saves (0: nobody saved one, the split is equal). A percent default holds
   * the table of the members it was saved for. When the active members are
   * not exactly those any more (somebody joined, left or was set inactive) it
   * no longer fits: the split is then equal, `fell_back` is true and `saved`
   * is the table that no longer fits, so a page can say so. The row is kept:
   * a member who comes back makes it fit again. Nothing here ever changes an
   * expense that was booked.
   */
  function defaultSplit() {
    const row = db.get('SELECT mode, percent, version FROM household_split_default WHERE household_id = ?', householdId);
    const members = activeIds();
    if (!row) return { mode: 'equal', members, percent: null, version: 0, fell_back: false, saved: null };
    if (row.mode === 'equal') return { mode: 'equal', members, percent: null, version: row.version, fell_back: false, saved: null };
    const table = JSON.parse(row.percent);
    const named = Object.keys(table).map(Number).sort((a, b) => a - b);
    const fits = named.length === members.length && named.every((id, i) => id === members[i]);
    return fits
      ? { mode: 'percent', members, percent: table, version: row.version, fell_back: false, saved: null }
      : { mode: 'equal', members, percent: null, version: row.version, fell_back: true, saved: table };
  }

  /**
   * Saves the standard split: `input` is `{ version, mode: 'equal' }` or
   * `{ version, mode: 'percent', percent: { '<memberId>': whole percent } }`
   * with a percentage for every active member, adding up to 100. `version` is
   * the one the caller read (0 while nobody saved one), a stale one is a
   * StaleError. Any member may do it, as any member may book an expense; the
   * history row says who did. Percent needs two active members. Returns the
   * split as `defaultSplit()` reads it.
   */
  function setDefaultSplit(input, ctx) {
    checkContext(ctx, db, householdId);
    const version = input?.version;
    if (!Number.isSafeInteger(version) || version < 0) throw new ValidationError('version', 'error.version.missing');
    if (input.mode !== 'equal' && input.mode !== 'percent') throw new ValidationError('mode', 'error.split.mode');
    return db.transaction(() => {
      const row = db.get('SELECT mode, percent, version FROM household_split_default WHERE household_id = ?', householdId);
      checkVersion(row?.version ?? 0, version);
      let percent = null;
      if (input.mode === 'percent') {
        const members = activeIds();
        if (members.length < 2) throw new ValidationError('mode', 'error.split_default.members');
        const checked = normalizeSplit({ mode: 'percent', members, percent: input.percent });
        if (!checked.ok) throw new ValidationError('percent', checked.key);
        percent = checked.split.percent;
      }
      const before = row ? { mode: row.mode, percent: row.percent === null ? null : JSON.parse(row.percent), version: row.version } : null;
      if (row) {
        db.run(
          'UPDATE household_split_default SET mode = ?, percent = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE household_id = ?',
          input.mode, percent === null ? null : JSON.stringify(percent), ctx.by, ctx.now.toISOString(), householdId,
        );
      } else {
        db.run(
          'INSERT INTO household_split_default (household_id, mode, percent, version, updated_by, updated_at) VALUES (?, ?, ?, 1, ?, ?)',
          householdId, input.mode, percent === null ? null : JSON.stringify(percent), ctx.by, ctx.now.toISOString(),
        );
      }
      writeOp(db, householdId, ctx, { entity: 'split_default', action: 'set', before, after: { mode: input.mode, percent, version: (row?.version ?? 0) + 1 } });
      return defaultSplit();
    });
  }

  /** The saved row for the export, or null: `{ mode, percent, version, updated_by, updated_at }`. */
  function exportSplit() {
    const row = db.get('SELECT mode, percent, version, updated_by, updated_at FROM household_split_default WHERE household_id = ?', householdId);
    return row ? { ...row, percent: row.percent === null ? null : JSON.parse(row.percent) } : null;
  }

  return { get, rename, start, carry, setStart, defaultSplit, setDefaultSplit, exportSplit };
}

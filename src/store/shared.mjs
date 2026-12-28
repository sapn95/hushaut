// What the stores have in common: the acting context, the history row, the
// calendar rules and the text checks. Only the stores import this file.
import { localDate, addDays } from '../cal/zone.mjs';
import { ConflictError, ForbiddenError, LockedError, NotFoundError, StaleError, ValidationError } from './errors.mjs';

/**
 * Checks the `{ by, now }` a write is given. A wrong context is a bug in the
 * caller, not something a person typed, so it throws a TypeError and not one
 * of the errors the web layer turns into an answer. `by` is null for the
 * system, which books fixed costs from 0.5.0 on. With `db` and `householdId`
 * given, a `by` that is no member of that household is refused too: only some
 * tables have a foreign key on it, an op row for a person who does not exist
 * would be taken over by a later member with the same id, and a member of
 * another household must not write into this one. The calls are synchronous,
 * so nothing can remove the member between this check and the write.
 */
export function checkContext(ctx, db, householdId) {
  if (!ctx || !(ctx.now instanceof Date) || Number.isNaN(ctx.now.getTime())) throw new TypeError('a write needs a context with a valid `now`');
  if (ctx.by !== null && !(Number.isSafeInteger(ctx.by) && ctx.by >= 1)) throw new TypeError('a write needs a context with `by`: a member id, or null for the system');
  if (db && ctx.by !== null && !db.get('SELECT 1 AS found FROM member WHERE id = ? AND household_id = ?', ctx.by, householdId)) throw new TypeError('a write needs a context with `by`: a member of this household');
  return ctx;
}

/** Appends one row to the history of `householdId`. The caller is inside a transaction. */
export function writeOp(db, householdId, ctx, { entity, entityId = null, action, before = null, after = null }) {
  db.run(
    'INSERT INTO op (household_id, at, member_id, entity, entity_id, action, before, after, via) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    householdId, ctx.now.toISOString(), ctx.by, entity, entityId, action,
    before === null ? null : JSON.stringify(before),
    after === null ? null : JSON.stringify(after),
    ctx.via ?? null,
  );
}

/** A history row as the pages read it: the actor as `by`, the snapshots parsed. */
export function parseOp(row) {
  return {
    id: row.id,
    at: row.at,
    by: row.member_id,
    entity: row.entity,
    entity_id: row.entity_id,
    action: row.action,
    before: row.before === null ? null : JSON.parse(row.before),
    after: row.after === null ? null : JSON.parse(row.after),
    ...(row.via ? { via: row.via } : {}),
  };
}

/** `YYYY-MM` of a `YYYY-MM-DD` day. */
export const monthOf = day => day.slice(0, 7);

/** A month as `YYYY-MM` with a real month number and a year from 2000. */
export const isMonth = value => typeof value === 'string' && /^[2-9][0-9]{3}-(?:0[1-9]|1[0-2])$/.test(value);

/** The first day of the month after `month`. */
export function nextMonthStart(month) {
  const [year, number] = month.split('-').map(Number);
  // December 9999 has no next month: month 13 sorts after every real day as text, where "10000-01-01" would sort before.
  if (year === 9999 && number === 12) return '9999-13-01';
  return number === 12 ? `${year + 1}-01-01` : `${String(year).padStart(4, '0')}-${String(number + 1).padStart(2, '0')}-01`;
}

const LENGTHS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * True for a real calendar day written `YYYY-MM-DD` with a year from 2000.
 * Worked out by hand and not with `Date`, which would turn 30 February into
 * 2 March and call it a day.
 */
export function isDay(value) {
  const m = typeof value === 'string' ? /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(value) : null;
  if (!m || !isMonth(`${m[1]}-${m[2]}`)) return false;
  const year = Number(m[1]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const length = Number(m[2]) === 2 && leap ? 29 : LENGTHS[Number(m[2]) - 1];
  return Number(m[3]) >= 1 && Number(m[3]) <= length;
}

/** Today in the household's zone, which is not always today in UTC. */
export const todayIn = (now, timeZone) => localDate(now, timeZone);

/**
 * Checks the day of a booking against the lock and the clock: a real day, on
 * or after the first day of `openMonth`, and not later than tomorrow in the
 * household's zone (somebody a few time zones east may book a day ahead).
 * A day in a closed month is a LockedError (423), every other fault a ValidationError for the field `day`.
 */
export function checkDay(day, { openMonth, now, timeZone }) {
  if (!isDay(day)) throw new ValidationError('day', 'error.day.invalid');
  if (day < `${openMonth}-01`) throw new LockedError('day', 'error.day.closed');
  if (day > addDays(todayIn(now, timeZone), 1)) throw new ValidationError('day', 'error.day.future');
  return day;
}

/**
 * Text a person typed: normalised, trimmed, 1 to `max` characters, without
 * control characters and bidi overrides, which could scramble the line it is
 * shown in. It must also show something: `trim()` leaves a zero-width space
 * alone, and a booking whose purpose is invisible says nothing. Returns the
 * clean text or null.
 */
export function cleanText(value, max) {
  const text = typeof value === 'string' ? value.normalize('NFC').trim() : '';
  if (!text || [...text].length > max || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(text)) return null;
  if (!/[\p{L}\p{N}\p{P}\p{S}]/u.test(text)) return null;
  return text;
}

/** Reads the `version` a caller sends: a positive integer, or a ValidationError. */
export function requireVersion(input) {
  const version = input?.version;
  if (!Number.isSafeInteger(version) || version < 1) throw new ValidationError('version', 'error.version.missing');
  return version;
}

/** Refuses a version that is not the stored one. */
export function checkVersion(stored, sent) {
  if (stored !== sent) throw new StaleError(stored);
}

/** A row id from the web layer: a positive safe integer, or NotFoundError. */
export function requireId(id) {
  if (!Number.isSafeInteger(id) || id < 1) throw new NotFoundError();
  return id;
}

/**
 * The id for a new member: one above every id a member has or ever had, in
 * any household. SQLite hands the highest id out again once its row is
 * deleted, and a removed person stays in the history by their id. A new
 * person with that id would inherit what the removed one did. Called inside
 * the transaction that inserts.
 */
export const nextMemberId = db => db.get(
  `SELECT 1 + MAX(
     COALESCE((SELECT MAX(id) FROM member), 0),
     COALESCE((SELECT MAX(entity_id) FROM op WHERE entity = 'member'), 0),
     COALESCE((SELECT MAX(member_id) FROM op), 0)
   ) AS id`,
).id;

/** True when `id` is an active member of the household. */
export const isActiveMember = (db, householdId, id) => Number.isSafeInteger(id)
  && db.get('SELECT 1 AS found FROM member WHERE id = ? AND household_id = ? AND active = 1', id, householdId) !== undefined;

/**
 * The household row, or NotFoundError: a store is bound to an id that
 * `forHousehold` has checked, so a missing row here means it was deleted
 * under a running program, which only a hand edit can do.
 */
export function requireHousehold(db, id) {
  const row = db.get('SELECT id, name, start_month, open_month FROM household WHERE id = ?', id);
  if (!row) throw new NotFoundError();
  return row;
}

/**
 * Refuses (ForbiddenError) unless `memberId` is an active administrator of the
 * household. The second line behind the route flag `admin: true`.
 */
export function requireAdmin(db, householdId, memberId) {
  if (!db.get("SELECT 1 AS found FROM member WHERE id = ? AND household_id = ? AND active = 1 AND role = 'admin'", memberId, householdId)) throw new ForbiddenError();
}

/** True when a booking dated `day` lies before the first day of the open month. */
export const isLocked = (day, openMonth) => day < `${openMonth}-01`;

/**
 * The checks every write on a stored booking starts with, in this order: the
 * row exists, it is as deleted as the write needs it to be, it is not in a
 * closed month (LockedError), and the caller edited the version that is
 * stored. `keys` holds the three refusal keys of the entity.
 */
export function guardStored({ stored, keys, openMonth, version, wantDeleted }) {
  if (!stored) throw new NotFoundError();
  if (wantDeleted && !stored.deleted_at) throw new ConflictError('id', keys.not_deleted);
  if (!wantDeleted && stored.deleted_at) throw new ConflictError('id', keys.deleted);
  if (isLocked(stored.day, openMonth)) throw new LockedError('day', keys.locked);
  checkVersion(stored.version, version);
}

/**
 * The stays of members, as `computeShares` and `spreadShares` take them:
 * `{ '<id>': { moved_in, moved_out } }`. It reads the member whether active or
 * not, because an edit of an old expense keeps a person who has left. An id
 * that is no member of the household is left out, and the split check then
 * refuses the table. The one function that knows where a stay is kept.
 */
export function readStays(db, householdId, ids) {
  const stays = {};
  for (const id of ids) {
    const row = db.get('SELECT moved_in, moved_out FROM member WHERE id = ? AND household_id = ?', id, householdId);
    if (row) stays[String(id)] = { moved_in: row.moved_in, moved_out: row.moved_out };
  }
  return stays;
}

/**
 * Writes the shares of an expense; `days` is only there for a period expense.
 * For a period expense `stays` is what the shares were weighed with, and each
 * share keeps the stay of its member, so that the months can be cut later from
 * what was true at the booking. The caller is inside a transaction.
 */
export function insertShares(db, expenseId, shares, stays) {
  for (const { member, amount, days } of shares) {
    const stay = days === undefined ? null : stays?.[String(member)] ?? null;
    db.run(
      'INSERT INTO share (expense_id, member_id, amount, days, stay_in, stay_out) VALUES (?, ?, ?, ?, ?, ?)',
      expenseId, member, amount, days ?? null, stay?.moved_in ?? null, stay?.moved_out ?? null,
    );
  }
}

/** The `{ from, to }` of a row's two period columns, or null. */
export const periodOf = row => (row.period_from === null ? null : { from: row.period_from, to: row.period_to });

/** The shares of rows as a caller sees them: `days` only when it is set. */
export const shareOut = row => (row.days === null ? { member: row.member, amount: row.amount } : { member: row.member, amount: row.amount, days: row.days });

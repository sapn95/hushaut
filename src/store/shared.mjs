// What the stores have in common: the acting context, the history row, the
// calendar rules and the text checks. Only the stores import this file.
import { localDate, addDays } from '../cal/zone.mjs';
import { ConflictError, NotFoundError, StaleError, ValidationError } from './errors.mjs';

/**
 * Checks the `{ by, now }` a write is given. A wrong context is a bug in the
 * caller, not something a person typed, so it throws a TypeError and not one
 * of the errors the web layer turns into an answer. `by` is null for the
 * system, which books fixed costs from 0.5.0 on. With `db` given, a `by` that
 * is no member is refused too: only some tables have a foreign key on it, and
 * an op row for a person who does not exist would be taken over by a later
 * member with the same id. The calls are synchronous, so nothing can remove
 * the member between this check and the write.
 */
export function checkContext(ctx, db) {
  if (!ctx || !(ctx.now instanceof Date) || Number.isNaN(ctx.now.getTime())) throw new TypeError('a write needs a context with a valid `now`');
  if (ctx.by !== null && !(Number.isSafeInteger(ctx.by) && ctx.by >= 1)) throw new TypeError('a write needs a context with `by`: a member id, or null for the system');
  if (db && ctx.by !== null && !db.get('SELECT 1 AS found FROM member WHERE id = ?', ctx.by)) throw new TypeError('a write needs a context with `by`: a member that exists');
  return ctx;
}

/** Appends one row to the history. The caller is inside a transaction. */
export function writeOp(db, ctx, { entity, entityId = null, action, before = null, after = null }) {
  db.run(
    'INSERT INTO op (at, member_id, entity, entity_id, action, before, after) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ctx.now.toISOString(), ctx.by, entity, entityId, action,
    before === null ? null : JSON.stringify(before),
    after === null ? null : JSON.stringify(after),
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
  };
}

/** `YYYY-MM` of a `YYYY-MM-DD` day. */
export const monthOf = day => day.slice(0, 7);

/** A month as `YYYY-MM` with a real month number and a year from 2000. */
export const isMonth = value => typeof value === 'string' && /^[2-9][0-9]{3}-(?:0[1-9]|1[0-2])$/.test(value);

/** The first day of the month after `month`. */
export function nextMonthStart(month) {
  const [year, number] = month.split('-').map(Number);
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
 * Throws a ValidationError for the field `day`.
 */
export function checkDay(day, { openMonth, now, timeZone }) {
  if (!isDay(day)) throw new ValidationError('day', 'error.day.invalid');
  if (day < `${openMonth}-01`) throw new ValidationError('day', 'error.day.closed');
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

/** True when `id` is an active member. */
export const isActiveMember = (db, id) => Number.isSafeInteger(id) && db.get('SELECT 1 AS found FROM member WHERE id = ? AND active = 1', id) !== undefined;

/**
 * The household row, or an Error: a store that books needs it, and a missing
 * row is a set-up bug (`household.init(now)` was not called), not something
 * a person did.
 */
export function requireHousehold(db) {
  const row = db.get('SELECT start_month, open_month FROM household WHERE id = 1');
  if (!row) throw new Error('the household is not set up: call household.init(now) at start-up');
  return row;
}

/** True when a booking dated `day` lies before the first day of the open month. */
export const isLocked = (day, openMonth) => day < `${openMonth}-01`;

/**
 * The checks every write on a stored booking starts with, in this order: the
 * row exists, it is as deleted as the write needs it to be, it is not in a
 * closed month, and the caller edited the version that is stored. `keys`
 * holds the three conflict keys of the entity.
 */
export function guardStored({ stored, keys, openMonth, version, wantDeleted }) {
  if (!stored) throw new NotFoundError();
  if (wantDeleted && !stored.deleted_at) throw new ConflictError('id', keys.not_deleted);
  if (!wantDeleted && stored.deleted_at) throw new ConflictError('id', keys.deleted);
  if (isLocked(stored.day, openMonth)) throw new ConflictError('day', keys.locked);
  checkVersion(stored.version, version);
}

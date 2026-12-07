// Events: what happens on which day, and whom it concerns. An event is a whole
// series (one row, an optional repetition), so editing or deleting changes all
// of it. A write runs in one transaction that holds its checks, the rows and
// the history row, and nothing is awaited between a read and a write.
import { CATEGORIES, DEFAULT_CATEGORY } from '../cal/categories.mjs';
import { RECURRENCES, daysBetween, expand } from '../cal/occurrences.mjs';
import { addDays } from '../cal/zone.mjs';
import { ConflictError, NotFoundError, ValidationError } from './errors.mjs';
import {
  checkContext, checkVersion, cleanText, isActiveMember, isDay, parseOp, requireId, requireVersion, writeOp,
} from './shared.mjs';

const CLIENT_ID = /^[A-Za-z0-9_-]{16,64}$/;
const TIME = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;

/** The first and the last day an event may use. */
export const FIRST_DAY = '2000-01-01';
export const LAST_DAY = '2099-12-31';

/** Limits, in days from the start day to the end day: a span, a repeating span, a window. */
export const MAX_SPAN = 62;
export const MAX_REPEAT_SPAN = 6;
export const MAX_WINDOW = 62;
/** The most people one event can name. */
export const MAX_MEMBERS = 12;
/** The longest reason for a left-out day, and the most left-out days one event keeps. */
export const MAX_REASON = 40;
export const MAX_SKIPS = 400;

// The columns a caller may see. `client_id` is the retry key of one device
// and says nothing to anybody else, so it never leaves the store.
const COLUMNS = 'id, title, place, note, start_day, start_time, end_day, end_time, recurrence, recur_until, category, version, created_by, created_at, deleted_at';

const inRange = day => isDay(day) && day >= FIRST_DAY && day <= LAST_DAY;

/**
 * Text that may be empty: missing and '' are the empty text, anything else
 * must be clean text of at most `max` characters.
 */
function optionalText(value, max, field, key) {
  if (value === undefined || value === null || value === '') return '';
  const text = cleanText(value, max);
  if (text === null) throw new ValidationError(field, key);
  return text;
}

/** Whether `day` is the start day of an occurrence of a repeating event (`event` needs the fields `expand` reads). */
const isOccurrenceDay = (event, day) => event.recurrence !== 'none' && expand(event, day, day).some(o => o.start_day === day);

const missing = value => value === undefined || value === null || value === '';

/**
 * Checks everything about an event that needs no database, in the order of
 * the error keys, and returns the clean fields (without `members`, which
 * needs the household). Throws a ValidationError for the first wrong field.
 */
function parseFields(input, fallbackCategory = DEFAULT_CATEGORY) {
  const f = typeof input === 'object' && input !== null ? input : {};
  const title = cleanText(f.title, 80);
  if (title === null) throw new ValidationError('title', 'error.event.title');
  const place = optionalText(f.place, 80, 'place', 'error.event.place');
  const note = optionalText(f.note, 200, 'note', 'error.event.note');
  if (!inRange(f.start_day) || !inRange(f.end_day)) throw new ValidationError('start_day', 'error.event.day');
  const span = daysBetween(f.start_day, f.end_day);
  if (span < 0 || span > MAX_SPAN) throw new ValidationError('end_day', 'error.event.span');
  let startTime = null;
  let endTime = null;
  if (!missing(f.start_time) || !missing(f.end_time)) {
    if (!TIME.test(f.start_time) || !TIME.test(f.end_time)) throw new ValidationError('start_time', 'error.event.time');
    startTime = f.start_time;
    endTime = f.end_time;
    if (span === 0 && endTime <= startTime) throw new ValidationError('end_time', 'error.event.time_order');
  }
  if (!RECURRENCES.includes(f.recurrence ?? 'none')) throw new ValidationError('recurrence', 'error.event.recurrence');
  const recurrence = f.recurrence ?? 'none';
  let until = null;
  if (!missing(f.recur_until)) {
    if (recurrence === 'none' || !inRange(f.recur_until) || f.recur_until < f.start_day) throw new ValidationError('recur_until', 'error.event.until');
    until = f.recur_until;
  }
  if (recurrence !== 'none' && span > MAX_REPEAT_SPAN) throw new ValidationError('end_day', 'error.event.repeat_span');
  // A caller that does not know categories (an older client) keeps what the event has.
  const category = f.category ?? fallbackCategory;
  if (!CATEGORIES.includes(category)) throw new ValidationError('category', 'error.event.category');
  const members = f.members ?? [];
  if (!Array.isArray(members) || members.length > MAX_MEMBERS || !members.every(Number.isSafeInteger) || new Set(members).size !== members.length) {
    throw new ValidationError('members', 'error.event.members');
  }
  return {
    title, place, note, start_day: f.start_day, start_time: startTime, end_day: f.end_day, end_time: endTime, recurrence, recur_until: until, category, members: [...members].sort((a, b) => a - b),
  };
}

export function createEvents(db, { householdId }) {
  /** The days an event leaves out, oldest first, as `[{ day, reason }]`. */
  function skipsOf(id) {
    return db.all('SELECT day, reason FROM event_skip WHERE household_id = ? AND event_id = ? ORDER BY day', householdId, id);
  }

  /** The event with its concerned members, deleted or not, or undefined. */
  function load(id) {
    const row = db.get(`SELECT ${COLUMNS} FROM event WHERE id = ? AND household_id = ?`, id, householdId);
    if (!row) return undefined;
    const members = db.all(
      `SELECT em.member_id AS member FROM event_member em JOIN event e ON e.id = em.event_id
        WHERE e.id = ? AND e.household_id = ? AND em.household_id = e.household_id ORDER BY em.member_id`, id, householdId,
    ).map(r => r.member);
    return { ...row, members, skips: skipsOf(id) };
  }

  /** The event, deleted ones included, or NotFoundError. An id of another household is the same error. */
  function get(id) {
    const event = load(requireId(id));
    if (!event) throw new NotFoundError();
    return event;
  }

  /**
   * Parses the fields and checks the people named. `stored` is the event an
   * update changes: a person who is inactive now is accepted when the event
   * already names them, because the edit does not pull anybody in.
   */
  function checkFields(input, stored) {
    const fields = parseFields(input, stored?.category);
    for (const member of fields.members) {
      if (!isActiveMember(db, householdId, member) && !stored?.members.includes(member)) throw new ValidationError('members', 'error.event.members');
    }
    return fields;
  }

  /**
   * True when a repeated request carries what the stored event holds. A value
   * that does not even parse is a different one. The people are compared as
   * sent: whether they are still active is no part of the retry.
   */
  function sameBody(stored, input) {
    try {
      const f = parseFields(input);
      return Object.keys(f).every(key => JSON.stringify(f[key]) === JSON.stringify(stored[key]));
    } catch (err) {
      if (err instanceof ValidationError) return false;
      throw err;
    }
  }

  const insertMembers = (id, members) => {
    for (const member of members) db.run('INSERT INTO event_member (household_id, event_id, member_id) VALUES (?, ?, ?)', householdId, id, member);
  };

  /**
   * Adds an event. `input` is `{ client_id, title, place, note, start_day,
   * start_time, end_day, end_time, recurrence, recur_until, members }`. Both
   * times missing (or null, or '') make it an all-day event, `members` empty
   * or missing makes it everybody's. Returns `{ event, created }`. A repeat of
   * the same `client_id` by the same member with the same body returns the
   * stored event with `created: false` and writes nothing. With another body
   * it is a ConflictError: the first try was saved.
   */
  function create(input, ctx) {
    checkContext(ctx, db, householdId);
    const clientId = input?.client_id;
    if (typeof clientId !== 'string' || !CLIENT_ID.test(clientId)) throw new ValidationError('client_id', 'error.booking.client_id');
    return db.transaction(() => {
      const again = db.get('SELECT id FROM event WHERE household_id = ? AND created_by IS ? AND client_id = ?', householdId, ctx.by, clientId);
      if (again) {
        const stored = load(again.id);
        if (!sameBody(stored, input)) throw new ConflictError('client_id', 'error.booking.saved_before');
        return { event: stored, created: false };
      }
      const f = checkFields(input, null);
      const { lastInsertRowid } = db.run(
        `INSERT INTO event (household_id, title, place, note, start_day, start_time, end_day, end_time, recurrence, recur_until, category, client_id, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        householdId, f.title, f.place, f.note, f.start_day, f.start_time, f.end_day, f.end_time, f.recurrence, f.recur_until, f.category, clientId, ctx.by, ctx.now.toISOString(),
      );
      const id = Number(lastInsertRowid);
      insertMembers(id, f.members);
      const event = load(id);
      writeOp(db, householdId, ctx, { entity: 'event', entityId: id, action: 'create', after: event });
      return { event, created: true };
    });
  }

  /**
   * The checks every write on a stored event starts with, in this order: the
   * row exists, it is as deleted as the write needs it to be, and the caller
   * edited the version that is stored. There is no closed month for events.
   */
  function guardEvent(stored, version, wantDeleted) {
    if (!stored) throw new NotFoundError();
    if (wantDeleted && !stored.deleted_at) throw new ConflictError('id', 'error.event.not_deleted');
    if (!wantDeleted && stored.deleted_at) throw new ConflictError('id', 'error.event.deleted');
    checkVersion(stored.version, version);
  }

  /**
   * Changes an event, the whole series. `input` is the fields of a create
   * without `client_id`, plus `version`, the one the caller read. Returns the
   * event.
   */
  function update(id, input, ctx) {
    checkContext(ctx, db, householdId);
    requireId(id);
    const version = requireVersion(input);
    return db.transaction(() => {
      const stored = load(id);
      guardEvent(stored, version, false);
      const f = checkFields(input, stored);
      const { changes } = db.run(
        `UPDATE event SET title = ?, place = ?, note = ?, start_day = ?, start_time = ?, end_day = ?, end_time = ?, recurrence = ?, recur_until = ?, category = ?, version = version + 1
          WHERE id = ? AND household_id = ? AND version = ?`,
        f.title, f.place, f.note, f.start_day, f.start_time, f.end_day, f.end_time, f.recurrence, f.recur_until, f.category, id, householdId, version,
      );
      // The guard read the same version in the same transaction.
      if (changes !== 1) throw new Error('an event changed under its own transaction');
      db.run('DELETE FROM event_member WHERE household_id = ? AND event_id = ?', householdId, id);
      insertMembers(id, f.members);
      // Left-out days stay while they still are an occurrence of the changed
      // series and go when they are not: a day that is no occurrence any more
      // has nothing to leave out, and keeping it would take the day off if the
      // series later came back to it. The history row shows the difference.
      for (const { day } of stored.skips) {
        if (!isOccurrenceDay(f, day)) db.run('DELETE FROM event_skip WHERE household_id = ? AND event_id = ? AND day = ?', householdId, id, day);
      }
      const event = load(id);
      writeOp(db, householdId, ctx, { entity: 'event', entityId: id, action: 'update', before: stored, after: event });
      return event;
    });
  }

  /**
   * Sets `deleted_at` or clears it, and writes the history row. A restore
   * needs no re-check, because no rule can have changed since. A person the
   * event names who has gone inactive meanwhile is dropped from it, and the
   * history row shows that. When that would drop everybody the event names,
   * nobody is dropped: no row at all means everybody, so the event would
   * turn from one person's into every active member's.
   */
  function toggle(id, input, ctx, { restoring }) {
    checkContext(ctx, db, householdId);
    requireId(id);
    const version = requireVersion(input);
    return db.transaction(() => {
      const stored = load(id);
      guardEvent(stored, version, restoring);
      db.run('UPDATE event SET deleted_at = ?, version = version + 1 WHERE id = ? AND household_id = ?', restoring ? null : ctx.now.toISOString(), id, householdId);
      if (restoring) {
        const gone = stored.members.filter(member => !isActiveMember(db, householdId, member));
        if (gone.length < stored.members.length) {
          for (const member of gone) db.run('DELETE FROM event_member WHERE household_id = ? AND event_id = ? AND member_id = ?', householdId, id, member);
        }
      }
      const event = load(id);
      writeOp(db, householdId, ctx, { entity: 'event', entityId: id, action: restoring ? 'restore' : 'remove', before: stored, after: event });
      return event;
    });
  }

  /**
   * Leaves one occurrence out, or takes it back: `input` is `{ version, day,
   * reason }` (`reason` is optional, `skip` only). The day is the start day of
   * an occurrence of a repeating event. The event's version rises, so a client
   * that holds the old one is refused and the feed's SEQUENCE follows. The
   * event is returned.
   */
  function toggleSkip(id, input, ctx, { leaving }) {
    checkContext(ctx, db, householdId);
    requireId(id);
    const version = requireVersion(input);
    const day = input?.day;
    if (!inRange(day)) throw new ValidationError('day', 'error.event.day');
    const reason = leaving ? optionalText(input.reason, MAX_REASON, 'reason', 'error.event.reason') : '';
    return db.transaction(() => {
      const stored = load(id);
      guardEvent(stored, version, false);
      const was = stored.skips.some(s => s.day === day);
      if (leaving) {
        if (!isOccurrenceDay(stored, day)) throw new ValidationError('day', 'error.event.skip_day');
        if (was) throw new ConflictError('day', 'error.event.skipped');
        if (stored.skips.length >= MAX_SKIPS) throw new ValidationError('day', 'error.event.skip_limit');
        db.run('INSERT INTO event_skip (household_id, event_id, day, reason) VALUES (?, ?, ?, ?)', householdId, id, day, reason);
      } else {
        if (!was) throw new ConflictError('day', 'error.event.not_skipped');
        db.run('DELETE FROM event_skip WHERE household_id = ? AND event_id = ? AND day = ?', householdId, id, day);
      }
      db.run('UPDATE event SET version = version + 1 WHERE id = ? AND household_id = ?', id, householdId);
      const event = load(id);
      writeOp(db, householdId, ctx, { entity: 'event', entityId: id, action: leaving ? 'skip' : 'unskip', before: stored, after: event });
      return event;
    });
  }

  /** Leaves out the occurrence that starts on `input.day`. */
  const skip = (id, input, ctx) => toggleSkip(id, input, ctx, { leaving: true });

  /** Takes a left-out day back: the occurrence takes place again. */
  const unskip = (id, input, ctx) => toggleSkip(id, input, ctx, { leaving: false });

  /** Deletes an event softly: the row stays, `deleted_at` is set, and a restore brings it back. */
  const remove = (id, input, ctx) => toggle(id, input, ctx, { restoring: false });

  /** Brings a deleted event back. */
  const restore = (id, input, ctx) => toggle(id, input, ctx, { restoring: true });

  /** The history rows of an event, oldest first, parsed. NotFoundError for an id of another household. */
  function history(id) {
    get(id);
    return db.all("SELECT * FROM op WHERE household_id = ? AND entity = 'event' AND entity_id = ? ORDER BY id", householdId, id).map(parseOp);
  }

  /** The people each live event of the household concerns: `Map` of event id to sorted ids. */
  function membersByEvent() {
    const byEvent = new Map();
    for (const { event_id: id, member } of db.all(
      `SELECT em.event_id, em.member_id AS member FROM event_member em JOIN event e ON e.id = em.event_id
        WHERE e.household_id = ? AND em.household_id = e.household_id AND e.deleted_at IS NULL ORDER BY em.member_id`, householdId,
    )) {
      if (!byEvent.has(id)) byEvent.set(id, []);
      byEvent.get(id).push(member);
    }
    return byEvent;
  }

  /** The left-out days of each live event from `from` on, or of all of them: `Map` of event id to `[{ day, reason }]`. */
  function skipsByEvent(from) {
    const byEvent = new Map();
    for (const { event_id: id, day, reason } of db.all(
      `SELECT es.event_id, es.day, es.reason FROM event_skip es JOIN event e ON e.id = es.event_id
        WHERE e.household_id = ? AND es.household_id = e.household_id AND e.deleted_at IS NULL AND es.day >= ? ORDER BY es.day`, householdId, from,
    )) {
      if (!byEvent.has(id)) byEvent.set(id, []);
      byEvent.get(id).push({ day, reason });
    }
    return byEvent;
  }

  const withMembers = (rows, byEvent, skips = new Map()) => rows.map(row => ({ ...row, members: byEvent.get(row.id) ?? [], skips: skips.get(row.id) ?? [] }));

  /**
   * Every live event, with its people, oldest start day first: what the export
   * and the feed read. A household of two or three has a few hundred at most.
   */
  function listEvents() {
    const rows = db.all(`SELECT ${COLUMNS} FROM event WHERE household_id = ? AND deleted_at IS NULL ORDER BY start_day, id`, householdId);
    return withMembers(rows, membersByEvent(), skipsByEvent(FIRST_DAY));
  }

  /**
   * The occurrences that touch the days `from` to `to` (both inclusive,
   * `YYYY-MM-DD`, at most 62 days apart), of every live event. `member` (an
   * id) keeps the events that name nobody or name that person. Ordered by
   * start day, all-day first, then start time, then event id.
   */
  function occurrences({ from, to, member } = {}) {
    if (!inRange(from) || !inRange(to)) throw new ValidationError('from', 'error.event.day');
    if (daysBetween(from, to) < 0 || daysBetween(from, to) > MAX_WINDOW) throw new ValidationError('from', 'error.event.window');
    if (member !== undefined && !Number.isSafeInteger(member)) throw new ValidationError('member', 'error.event.members');
    const rows = db.all(
      `SELECT ${COLUMNS} FROM event
        WHERE household_id = ? AND deleted_at IS NULL AND start_day <= ?
          AND (recurrence <> 'none' OR end_day >= ?) AND (recur_until IS NULL OR recur_until >= date(?, ?))`,
      // recur_until is the last day an occurrence may START on, so the last
      // one can still reach into the window by up to MAX_REPEAT_SPAN days.
      householdId, to, from, from, `-${MAX_REPEAT_SPAN} days`,
    );
    const found = [];
    // A left-out day is the start day of its occurrence, which may begin up to a week before the window.
    const skips = skipsByEvent(addDays(from, -MAX_REPEAT_SPAN));
    for (const event of withMembers(rows, membersByEvent(), skips)) {
      const left = new Map(event.skips.map(s => [s.day, s.reason]));
      if (member !== undefined && event.members.length > 0 && !event.members.includes(member)) continue;
      for (const o of expand(event, from, to)) {
        found.push({
          event_id: event.id, title: event.title, place: event.place, note: event.note, members: event.members, all_day: o.start_time === null,
          start_day: o.start_day, start_time: o.start_time, end_day: o.end_day, end_time: o.end_time, recurrence: event.recurrence, version: event.version,
          category: event.category, skipped: left.has(o.start_day), skip_reason: left.get(o.start_day) ?? '',
        });
      }
    }
    // An all-day event sorts before a timed one of the same day: '' < 'HH:MM'.
    return found.sort((a, b) => (a.start_day < b.start_day ? -1 : a.start_day > b.start_day ? 1 : 0)
      || (a.start_time ?? '').localeCompare(b.start_time ?? '')
      || a.event_id - b.event_id);
  }

  return { create, update, skip, unskip, remove, restore, get, history, occurrences, listEvents };
}

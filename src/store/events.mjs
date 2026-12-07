// Events: what happens on which day, and whom it concerns. An event is a whole
// series (one row, an optional repetition), so editing or deleting changes all
// of it. A write runs in one transaction that holds its checks, the rows and
// the history row, and nothing is awaited between a read and a write.
import { RECURRENCES, daysBetween, expand } from '../cal/occurrences.mjs';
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

// The columns a caller may see. `client_id` is the retry key of one device
// and says nothing to anybody else, so it never leaves the store.
const COLUMNS = 'id, title, place, note, start_day, start_time, end_day, end_time, recurrence, recur_until, version, created_by, created_at, deleted_at';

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

const missing = value => value === undefined || value === null || value === '';

/**
 * Checks everything about an event that needs no database, in the order of
 * the error keys, and returns the clean fields (without `members`, which
 * needs the household). Throws a ValidationError for the first wrong field.
 */
function parseFields(input) {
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
  const members = f.members ?? [];
  if (!Array.isArray(members) || members.length > MAX_MEMBERS || !members.every(Number.isSafeInteger) || new Set(members).size !== members.length) {
    throw new ValidationError('members', 'error.event.members');
  }
  return {
    title, place, note, start_day: f.start_day, start_time: startTime, end_day: f.end_day, end_time: endTime, recurrence, recur_until: until, members: [...members].sort((a, b) => a - b),
  };
}

export function createEvents(db, { householdId }) {
  /** The event with its concerned members, deleted or not, or undefined. */
  function load(id) {
    const row = db.get(`SELECT ${COLUMNS} FROM event WHERE id = ? AND household_id = ?`, id, householdId);
    if (!row) return undefined;
    const members = db.all(
      `SELECT em.member_id AS member FROM event_member em JOIN event e ON e.id = em.event_id
        WHERE e.id = ? AND e.household_id = ? AND em.household_id = e.household_id ORDER BY em.member_id`, id, householdId,
    ).map(r => r.member);
    return { ...row, members };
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
    const fields = parseFields(input);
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
        `INSERT INTO event (household_id, title, place, note, start_day, start_time, end_day, end_time, recurrence, recur_until, client_id, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        householdId, f.title, f.place, f.note, f.start_day, f.start_time, f.end_day, f.end_time, f.recurrence, f.recur_until, clientId, ctx.by, ctx.now.toISOString(),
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
        `UPDATE event SET title = ?, place = ?, note = ?, start_day = ?, start_time = ?, end_day = ?, end_time = ?, recurrence = ?, recur_until = ?, version = version + 1
          WHERE id = ? AND household_id = ? AND version = ?`,
        f.title, f.place, f.note, f.start_day, f.start_time, f.end_day, f.end_time, f.recurrence, f.recur_until, id, householdId, version,
      );
      // The guard read the same version in the same transaction.
      if (changes !== 1) throw new Error('an event changed under its own transaction');
      db.run('DELETE FROM event_member WHERE household_id = ? AND event_id = ?', householdId, id);
      insertMembers(id, f.members);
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

  const withMembers = (rows, byEvent) => rows.map(row => ({ ...row, members: byEvent.get(row.id) ?? [] }));

  /**
   * Every live event, with its people, oldest start day first: what the export
   * and the feed read. A household of two or three has a few hundred at most.
   */
  function listEvents() {
    const rows = db.all(`SELECT ${COLUMNS} FROM event WHERE household_id = ? AND deleted_at IS NULL ORDER BY start_day, id`, householdId);
    return withMembers(rows, membersByEvent());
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
    for (const event of withMembers(rows, membersByEvent())) {
      if (member !== undefined && event.members.length > 0 && !event.members.includes(member)) continue;
      for (const o of expand(event, from, to)) {
        found.push({
          event_id: event.id, title: event.title, place: event.place, note: event.note, members: event.members, all_day: o.start_time === null,
          start_day: o.start_day, start_time: o.start_time, end_day: o.end_day, end_time: o.end_time, recurrence: event.recurrence, version: event.version,
        });
      }
    }
    // An all-day event sorts before a timed one of the same day: '' < 'HH:MM'.
    return found.sort((a, b) => (a.start_day < b.start_day ? -1 : a.start_day > b.start_day ? 1 : 0)
      || (a.start_time ?? '').localeCompare(b.start_time ?? '')
      || a.event_id - b.event_id);
  }

  return { create, update, remove, restore, get, history, occurrences, listEvents };
}

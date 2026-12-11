// Chores: a name, an optional note and a rotation of the household's people.
//
// Who has a chore in a week is worked out (`holderOf`), never stored per week.
// `chore_member` holds the order of the people and the weeks each stands in it
// (`from_week` up to, not including, `to_week`). A change of the order or of
// the people takes effect from the next week: the old rows are closed at that
// week and new ones start there, so no week that has begun is worked out
// differently afterwards (docs/adr/0011-chore-rotation.md has the rule and the
// reasons). What happens in one week is a row of `chore_week`: ticked, handed
// over to somebody else for that week, or skipped. A write runs in one
// transaction with its checks and the history row, and quotes a version.
import { addDays, localDate } from '../cal/zone.mjs';
import { addWeeks, isMonday, weekStart } from '../cal/week.mjs';
import { ConflictError, NotFoundError, ValidationError } from './errors.mjs';
import { checkContext, checkVersion, cleanText, isActiveMember, isDay, requireId, requireVersion, writeOp } from './shared.mjs';

/** The most chores a household keeps (the deleted ones do not count). */
export const MAX_CHORES = 40;
/** The most people in one rotation. */
export const MAX_ROTATION = 12;
export const MAX_NAME = 60;
export const MAX_NOTE = 200;
/** How many weeks ahead a chore may start or be marked (hand over, skip). Ticking is for this week and the weeks before it. */
export const MAX_AHEAD = 8;
export const START_AHEAD = 52;

const KEYS = {
  deleted: 'error.chore.deleted', not_deleted: 'error.chore.not_deleted', paused: 'error.chore.paused', not_paused: 'error.chore.not_paused',
};

/** The actions on one week of one chore, and what each needs. */
export const WEEK_ACTIONS = ['done', 'undone', 'handover', 'unhandover', 'skip', 'unskip'];

/**
 * Whether a rotation row counts for `week` (a Monday). The row must stand in
 * the rotation that week (`from_week` up to `to_week`), and the person must
 * live in the household on that Monday: not before `moved_in` and not after
 * `moved_out` (the last day they live there).
 */
export function inRotation(entry, week) {
  if (entry.from_week > week) return false;
  if (entry.to_week !== null && week >= entry.to_week) return false;
  if (entry.moved_in && entry.moved_in > week) return false;
  if (entry.moved_out && entry.moved_out < week) return false;
  return true;
}

/** The rows of the rotation that count in `week`, in the order of the rotation. `entries` are rows of one chore. */
const ringRows = (entries, week) => entries.filter(entry => inRotation(entry, week)).sort((a, b) => a.position - b.position || a.member - b.member);

/** The people in the rotation in `week`, in the order of the rotation. */
export const ringOf = (entries, week) => ringRows(entries, week).map(entry => entry.member);

/**
 * The row that follows `last` (a member) in `ring`. A person who is still in
 * the ring is placed by this week's order. One who has left is placed by the
 * order of the week before (`lastOrder`): the first person after them there who
 * is still in the ring, wrapping round; the first of the ring when none is.
 */
function followerOf(ring, last, lastOrder) {
  const at = ring.findIndex(entry => entry.member === last);
  if (at >= 0) return ring[(at + 1) % ring.length];
  const from = lastOrder.indexOf(last);
  for (let step = 1; step < lastOrder.length; step += 1) {
    const found = ring.find(entry => entry.member === lastOrder[(from + step) % lastOrder.length]);
    if (found) return found;
  }
  return ring[0];
}

/**
 * Who has the chore in each week from `from` to `to` (Mondays), by the
 * rotation alone: `[{ week, holder }]`, `holder` null when the chore has not
 * started or nobody is in the rotation that week. The rotation is walked from
 * the start week: each week goes to the next person in the order after the
 * one before, among the people in the rotation that week. Where nobody leaves
 * and nobody joins that is week `n mod length`; where somebody does, the turn
 * goes on from the person before and nobody is skipped or has two weeks
 * running (ADR 11). The walk is the whole rule, so it is one function that the
 * board, the feed and the tests share.
 */
export function holdersBetween({ start, entries, from, to }) {
  const found = [];
  // The holder of the week before and the order of that week's rotation. Positions of old and new rows are not comparable (an edit renumbers them), so a holder who is gone is placed by the old order, not by a number.
  let last = null;
  let lastOrder = [];
  for (let week = start; week <= to; week = addDays(week, 7)) {
    const ring = ringRows(entries, week);
    let holder = null;
    if (ring.length > 0) {
      holder = last === null ? ring[0] : followerOf(ring, last, lastOrder);
      last = holder.member;
      lastOrder = ring.map(entry => entry.member);
    }
    if (week >= from) found.push({ week, holder: holder?.member ?? null });
  }
  return found;
}

/** Who has the chore in `week` (a Monday) by the rotation alone, or null. */
export const holderOf = ({ start, week, entries }) => holdersBetween({ start, entries, from: week, to: week })[0]?.holder ?? null;

/** The people a rotation has from `week` on, in order, ignoring where they live: what an edit form shows. */
const configuredAt = (entries, week) => entries
  .filter(e => e.from_week <= week && (e.to_week === null || week < e.to_week))
  .sort((a, b) => a.position - b.position || a.member - b.member)
  .map(e => e.member);

/**
 * Takes a member out of every rotation from `week` on (a Monday), the way a
 * person who is switched off leaves: the weeks before it keep the rotation they
 * had. Called by the member store inside its own transaction. Returns the number
 * of rows it closed or dropped.
 */
export function leaveRotations(db, householdId, memberId, week) {
  const closed = db.run(
    'UPDATE chore_member SET to_week = ? WHERE household_id = ? AND member_id = ? AND from_week < ? AND (to_week IS NULL OR to_week > ?)',
    week, householdId, memberId, week, week,
  ).changes;
  const dropped = db.run('DELETE FROM chore_member WHERE household_id = ? AND member_id = ? AND from_week >= ?', householdId, memberId, week).changes;
  return closed + dropped;
}

function optionalNote(value) {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) return '';
  const note = cleanText(value, MAX_NOTE);
  if (note === null) throw new ValidationError('note', 'error.chore.note');
  return note;
}

function parseName(value) {
  const name = cleanText(value, MAX_NAME);
  if (name === null) throw new ValidationError('name', 'error.chore.name');
  return name;
}

/** The week row as a caller sees it, or the empty state of a week nobody has touched. */
const stateOut = (row, week) => ({
  week,
  state_version: row?.version ?? 0,
  done: row?.done_at ? { by: row.done_by, at: row.done_at } : null,
  handed_to: row?.handed_to ?? null,
  handed: row?.handed_at ? { to: row.handed_to, by: row.handed_by, at: row.handed_at } : null,
  skipped: row?.skipped_at ? { by: row.skipped_by, at: row.skipped_at } : null,
});

export function createChores(db, { householdId, timeZone }) {
  const mondayOf = now => weekStart(localDate(now, timeZone));

  const loadRow = id => db.get(
    'SELECT id, name, note, start_week, paused, deleted_at, version, created_by, created_at FROM chore WHERE id = ? AND household_id = ?', id, householdId,
  );

  /** The rotation rows of the household, grouped by chore (`Map` of arrays). */
  function entriesByChore() {
    const map = new Map();
    for (const row of db.all(
      `SELECT cm.chore_id, cm.member_id AS member, cm.position, cm.from_week, cm.to_week, m.moved_in, m.moved_out
         FROM chore_member cm JOIN member m ON m.id = cm.member_id AND m.household_id = cm.household_id
        WHERE cm.household_id = ? ORDER BY cm.chore_id, cm.position, cm.member_id`, householdId,
    )) {
      if (!map.has(row.chore_id)) map.set(row.chore_id, []);
      map.get(row.chore_id).push(row);
    }
    return map;
  }

  const entriesOf = id => entriesByChore().get(id) ?? [];

  /** A chore as a caller sees it. `members` is the rotation from next week on, in order. */
  function out(row, entries, now) {
    const nextWeek = addWeeks(mondayOf(now), 1);
    return {
      id: row.id, name: row.name, note: row.note, start_week: row.start_week, paused: row.paused === 1, deleted_at: row.deleted_at,
      version: row.version, created_by: row.created_by, created_at: row.created_at,
      // A chore that has not started yet is configured from its start week on, so that is the week to read.
      members: configuredAt(entries, row.start_week > nextWeek ? row.start_week : nextWeek),
    };
  }

  function get(id, { now }) {
    const row = loadRow(requireId(id));
    if (!row) throw new NotFoundError();
    return out(row, entriesOf(row.id), now);
  }

  /** The chores that are not deleted, by id; `removed: true` gives the deleted ones instead, the newest deletion first. */
  function list({ now, removed = false }) {
    const entries = entriesByChore();
    const rows = db.all(
      `SELECT id, name, note, start_week, paused, deleted_at, version, created_by, created_at FROM chore
        WHERE household_id = ? AND deleted_at IS ${removed ? 'NOT ' : ''}NULL ORDER BY ${removed ? 'deleted_at DESC, id DESC' : 'id'}`, householdId,
    );
    return rows.map(row => out(row, entries.get(row.id) ?? [], now));
  }

  const liveCount = () => db.get('SELECT COUNT(*) AS n FROM chore WHERE household_id = ? AND deleted_at IS NULL', householdId).n;

  /** Checks a list of people for a rotation: 1 to MAX_ROTATION distinct active members of this household. */
  function parseMembers(value) {
    if (!Array.isArray(value) || value.length < 1 || value.length > MAX_ROTATION || !value.every(Number.isSafeInteger) || new Set(value).size !== value.length) {
      throw new ValidationError('members', 'error.chore.members');
    }
    for (const id of value) if (!isActiveMember(db, householdId, id)) throw new ValidationError('members', 'error.chore.members');
    return value;
  }

  const insertRing = (id, ids, from) => ids.forEach((member, position) => db.run(
    'INSERT INTO chore_member (household_id, chore_id, member_id, position, from_week) VALUES (?, ?, ?, ?, ?)', householdId, id, member, position, from,
  ));

  /**
   * Puts a chore on the list: `input` is `{ name, note, members, start_week }`.
   * `members` is the order of the rotation, `start_week` the Monday of week 0
   * (the current week when missing; this week or up to START_AHEAD weeks ahead).
   * Returns the chore.
   */
  function create(input, ctx) {
    checkContext(ctx, db, householdId);
    const name = parseName(input?.name);
    const note = optionalNote(input?.note);
    const monday = mondayOf(ctx.now);
    const start = input?.start_week ?? monday;
    if (!isDay(start) || !isMonday(start) || start < monday || start > addWeeks(monday, START_AHEAD)) throw new ValidationError('start_week', 'error.chore.start');
    const members = parseMembers(input?.members);
    return db.transaction(() => {
      if (liveCount() >= MAX_CHORES) throw new ValidationError('name', 'error.chore.full');
      const { lastInsertRowid } = db.run(
        'INSERT INTO chore (household_id, name, note, start_week, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        householdId, name, note, start, ctx.by, ctx.now.toISOString(),
      );
      const id = Number(lastInsertRowid);
      insertRing(id, members, start);
      const chore = get(id, ctx);
      writeOp(db, householdId, ctx, { entity: 'chore', entityId: id, action: 'create', after: chore });
      return chore;
    });
  }

  /** The checks every write on a stored chore starts with: it exists, it is as deleted as the write needs, and the version is the stored one. */
  function guard(stored, version, wantDeleted) {
    if (!stored) throw new NotFoundError();
    if (wantDeleted && !stored.deleted_at) throw new ConflictError('id', KEYS.not_deleted);
    if (!wantDeleted && stored.deleted_at) throw new ConflictError('id', KEYS.deleted);
    checkVersion(stored.version, version);
  }

  /**
   * Changes the name, the note and the rotation: `input` is `{ name, note,
   * members, version }`; `members` may be left out to keep the rotation. A
   * different order or different people take effect next week (the weeks up to
   * then are not touched). Returns the chore.
   */
  function update(id, input, ctx) {
    checkContext(ctx, db, householdId);
    requireId(id);
    const version = requireVersion(input);
    const name = parseName(input.name);
    const note = optionalNote(input.note);
    const members = input.members === undefined ? undefined : parseMembers(input.members);
    return db.transaction(() => {
      const stored = loadRow(id);
      guard(stored, version, false);
      const before = out(stored, entriesOf(id), ctx.now);
      const next = addWeeks(mondayOf(ctx.now), 1);
      if (members !== undefined && JSON.stringify(members) !== JSON.stringify(before.members)) {
        db.run(
          'UPDATE chore_member SET to_week = ? WHERE household_id = ? AND chore_id = ? AND from_week < ? AND (to_week IS NULL OR to_week > ?)',
          next, householdId, id, next, next,
        );
        db.run('DELETE FROM chore_member WHERE household_id = ? AND chore_id = ? AND from_week >= ?', householdId, id, next);
        insertRing(id, members, next);
      }
      db.run('UPDATE chore SET name = ?, note = ?, version = version + 1 WHERE id = ? AND household_id = ?', name, note, id, householdId);
      const after = get(id, ctx);
      writeOp(db, householdId, ctx, { entity: 'chore', entityId: id, action: 'update', before, after });
      return after;
    });
  }

  /** Pauses a chore (nobody has it, the rotation does not move) or resumes it. */
  function setPaused(id, input, ctx, { paused }) {
    checkContext(ctx, db, householdId);
    requireId(id);
    const version = requireVersion(input);
    return db.transaction(() => {
      const stored = loadRow(id);
      guard(stored, version, false);
      if ((stored.paused === 1) === paused) throw new ConflictError('id', paused ? KEYS.paused : KEYS.not_paused);
      const before = out(stored, entriesOf(id), ctx.now);
      db.run('UPDATE chore SET paused = ?, version = version + 1 WHERE id = ? AND household_id = ?', paused ? 1 : 0, id, householdId);
      const after = get(id, ctx);
      writeOp(db, householdId, ctx, { entity: 'chore', entityId: id, action: paused ? 'pause' : 'resume', before, after });
      return after;
    });
  }

  const pause = (id, input, ctx) => setPaused(id, input, ctx, { paused: true });
  const resume = (id, input, ctx) => setPaused(id, input, ctx, { paused: false });

  /** Deletes a chore (soft: the row and its weeks stay) or brings it back. A restore is refused when the household is at its limit. */
  function setRemoved(id, input, ctx, { restoring }) {
    checkContext(ctx, db, householdId);
    requireId(id);
    const version = requireVersion(input);
    return db.transaction(() => {
      const stored = loadRow(id);
      guard(stored, version, restoring);
      if (restoring && liveCount() >= MAX_CHORES) throw new ValidationError('name', 'error.chore.full');
      const before = out(stored, entriesOf(id), ctx.now);
      db.run(
        'UPDATE chore SET deleted_at = ?, version = version + 1 WHERE id = ? AND household_id = ?', restoring ? null : ctx.now.toISOString(), id, householdId,
      );
      const after = get(id, ctx);
      writeOp(db, householdId, ctx, { entity: 'chore', entityId: id, action: restoring ? 'restore' : 'remove', before, after });
      return after;
    });
  }

  const remove = (id, input, ctx) => setRemoved(id, input, ctx, { restoring: false });
  const restore = (id, input, ctx) => setRemoved(id, input, ctx, { restoring: true });

  const weekRow = (id, week) => db.get('SELECT * FROM chore_week WHERE household_id = ? AND chore_id = ? AND week = ?', householdId, id, week);

  /**
   * What each chore that runs in `week` (a Monday) looks like: who has it by the
   * rotation, who has it in the end (after a hand-over), and its state. Paused
   * and deleted chores and chores that start later are not there. Order of the
   * chores: by id.
   */
  function board(week) {
    if (!isDay(week) || !isMonday(week)) throw new ValidationError('week', 'error.chore.week');
    const entries = entriesByChore();
    const states = new Map(db.all('SELECT * FROM chore_week WHERE household_id = ? AND week = ?', householdId, week).map(row => [row.chore_id, row]));
    return db.all(
      `SELECT id, name, note, start_week, version FROM chore WHERE household_id = ? AND deleted_at IS NULL AND paused = 0 AND start_week <= ? ORDER BY id`, householdId, week,
    ).map(chore => {
      const rotation = holderOf({ start: chore.start_week, week, entries: entries.get(chore.id) ?? [] });
      const state = stateOut(states.get(chore.id), week);
      const holder = state.skipped ? null : state.handed_to ?? rotation;
      const status = state.skipped ? 'skipped' : state.done ? 'done' : holder === null ? 'nobody' : 'open';
      return { id: chore.id, name: chore.name, note: chore.note, version: chore.version, rotation, holder, status, ...state };
    });
  }

  /**
   * Marks one week of one chore: `input` is `{ week, action, to, version }`.
   * `week` is a Monday from the chore's start to MAX_AHEAD weeks ahead;
   * `version` is the `state_version` the caller read (0 for a week nobody has
   * touched). Actions: `done` and `undone` (the chore is ticked by the caller,
   * this week or a past one), `handover` (to the member `to`, for this week
   * only) and `unhandover`, `skip` (nobody has it; the rotation does not move)
   * and `unskip`. A week is done, handed over or skipped, never two of them:
   * the one that is in the way has to be undone first. An action that changes
   * nothing (ticking a ticked week) comes back with the stored state and
   * writes nothing. Returns the state of the week.
   */
  function mark(id, input, ctx) {
    checkContext(ctx, db, householdId);
    if (ctx.by === null) throw new TypeError('a chore week needs a context with `by`: a member');
    requireId(id);
    const { week, action, to, version } = input ?? {};
    if (!WEEK_ACTIONS.includes(action)) throw new ValidationError('action', 'error.chore.action');
    if (!Number.isSafeInteger(version) || version < 0) throw new ValidationError('version', 'error.version.missing');
    if (typeof week !== 'string' || !isDay(week) || !isMonday(week)) throw new ValidationError('week', 'error.chore.week');
    const monday = mondayOf(ctx.now);
    if (week > addWeeks(monday, MAX_AHEAD)) throw new ValidationError('week', 'error.chore.week');
    if (action === 'handover' && !isActiveMember(db, householdId, to)) throw new ValidationError('to', 'error.chore.to');
    return db.transaction(() => {
      const stored = loadRow(id);
      if (!stored) throw new NotFoundError();
      if (stored.deleted_at) throw new ConflictError('id', KEYS.deleted);
      if (week < stored.start_week) throw new ValidationError('week', 'error.chore.week');
      const row = weekRow(id, week);
      checkVersion(row?.version ?? 0, version);
      const state = stateOut(row, week);
      const forward = ['done', 'handover', 'skip'].includes(action);
      if (forward && stored.paused === 1) throw new ConflictError('id', KEYS.paused);
      const rotation = holderOf({ start: stored.start_week, week, entries: entriesOf(id) });
      const now = ctx.now.toISOString();
      /** Writes the changed columns of the week row and returns the new state. */
      const write = (changes) => {
        const columns = Object.keys(changes);
        if (row) {
          db.run(
            `UPDATE chore_week SET ${columns.map(c => `${c} = ?`).join(', ')}, version = version + 1 WHERE household_id = ? AND chore_id = ? AND week = ?`,
            ...columns.map(c => changes[c]), householdId, id, week,
          );
        } else {
          db.run(
            `INSERT INTO chore_week (household_id, chore_id, week, ${columns.join(', ')}) VALUES (?, ?, ?, ${columns.map(() => '?').join(', ')})`,
            householdId, id, week, ...columns.map(c => changes[c]),
          );
        }
        const after = stateOut(weekRow(id, week), week);
        writeOp(db, householdId, ctx, { entity: 'chore', entityId: id, action: `week_${action}`, before: state, after });
        return after;
      };
      switch (action) {
        case 'done':
          if (state.done) return state;
          if (state.skipped) throw new ConflictError('week', 'error.chore.skipped');
          if (week > monday) throw new ConflictError('week', 'error.chore.future');
          if ((state.handed_to ?? rotation) === null) throw new ConflictError('id', 'error.chore.nobody');
          return write({ done_by: ctx.by, done_at: now });
        case 'undone':
          return state.done ? write({ done_by: null, done_at: null }) : state;
        case 'handover':
          if (state.skipped) throw new ConflictError('week', 'error.chore.skipped');
          if (state.done) throw new ConflictError('week', 'error.chore.done');
          if (rotation === null) throw new ConflictError('id', 'error.chore.nobody');
          if (to === rotation) throw new ValidationError('to', 'error.chore.same');
          if (state.handed_to === to) return state;
          return write({ handed_to: to, handed_by: ctx.by, handed_at: now });
        case 'unhandover':
          return state.handed ? write({ handed_to: null, handed_by: null, handed_at: null }) : state;
        case 'skip':
          if (state.done) throw new ConflictError('week', 'error.chore.done');
          if (state.handed) throw new ConflictError('week', 'error.chore.handed');
          if (state.skipped) return state;
          if (rotation === null) throw new ConflictError('id', 'error.chore.nobody');
          return write({ skipped_by: ctx.by, skipped_at: now });
        default:
          return state.skipped ? write({ skipped_by: null, skipped_at: null }) : state;
      }
    });
  }

  /**
   * The weeks in `from` to `to` (days, inclusive) in which `memberId` has a
   * chore, for the feed: `[{ id, name, week, version, state_version }]` by week. A skipped
   * week is left out, a handed-over week belongs to the one it was handed to.
   */
  function weeksOf(memberId, from, to) {
    const entries = entriesByChore();
    const chores = db.all(
      'SELECT id, name, start_week, version FROM chore WHERE household_id = ? AND deleted_at IS NULL AND paused = 0 ORDER BY id', householdId,
    );
    const states = new Map(db.all('SELECT * FROM chore_week WHERE household_id = ? AND week BETWEEN ? AND ?', householdId, weekStart(from), weekStart(to))
      .map(row => [`${row.chore_id} ${row.week}`, row]));
    const found = [];
    const first = weekStart(from);
    const walks = new Map(chores.map(chore => [chore.id, new Map(holdersBetween({ start: chore.start_week, entries: entries.get(chore.id) ?? [], from: first, to }).map(w => [w.week, w.holder]))]));
    for (let week = first; week <= to; week = addDays(week, 7)) {
      for (const chore of chores) {
        if (chore.start_week > week) continue;
        const row = states.get(`${chore.id} ${week}`);
        if (row?.skipped_at) continue;
        if ((row?.handed_to ?? walks.get(chore.id).get(week)) === memberId) found.push({ id: chore.id, name: chore.name, week, version: chore.version, state_version: row?.version ?? 0 });
      }
    }
    return found;
  }

  /** Everything the export carries: the chores with their rotation rows and the weeks that have a state. Deleted chores only with `includeDeleted`. */
  function exportRows({ includeDeleted = false } = {}) {
    const live = includeDeleted ? '' : 'AND deleted_at IS NULL';
    const rotation = new Map();
    for (const row of db.all(
      'SELECT chore_id, member_id AS member, position, from_week, to_week FROM chore_member WHERE household_id = ? ORDER BY chore_id, from_week, position', householdId,
    )) {
      if (!rotation.has(row.chore_id)) rotation.set(row.chore_id, []);
      rotation.get(row.chore_id).push({ member: row.member, position: row.position, from_week: row.from_week, to_week: row.to_week });
    }
    const weeks = new Map();
    for (const row of db.all(
      `SELECT chore_id, week, done_by, done_at, handed_to, handed_by, handed_at, skipped_by, skipped_at, version
         FROM chore_week WHERE household_id = ? ORDER BY chore_id, week`, householdId,
    )) {
      if (!weeks.has(row.chore_id)) weeks.set(row.chore_id, []);
      weeks.get(row.chore_id).push({
        week: row.week, done_by: row.done_by, done_at: row.done_at, handed_to: row.handed_to, handed_by: row.handed_by, handed_at: row.handed_at,
        skipped_by: row.skipped_by, skipped_at: row.skipped_at, version: row.version,
      });
    }
    return db.all(
      `SELECT id, name, note, start_week, paused, deleted_at, version, created_by, created_at FROM chore WHERE household_id = ? ${live} ORDER BY id`, householdId,
    ).map(row => ({ ...row, paused: row.paused === 1, rotation: rotation.get(row.id) ?? [], weeks: weeks.get(row.id) ?? [] }));
  }

  return { get, list, create, update, pause, resume, remove, restore, board, mark, weeksOf, exportRows, count: liveCount };
}

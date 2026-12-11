// Waste collection days, entered by hand: a kind, a day and, optionally, a
// repetition every N weeks up to a last day. Kept apart from the calendar's
// events on purpose (ADR 11): an event repeats weekly, monthly or yearly, never
// every N weeks, and its kinds are a free title, where a collection needs the
// kind as a value that the pages and the feed can name in the reader's
// language. The calendar page and the feed draw these days next to the events.
import { KINDS, wasteDays } from '../cal/waste.mjs';
import { daysBetween } from '../cal/occurrences.mjs';
import { ConflictError, NotFoundError, ValidationError } from './errors.mjs';
import { checkContext, checkVersion, cleanText, isDay, requireId, requireVersion, writeOp } from './shared.mjs';

/** The most entries a household keeps (the deleted ones do not count). */
export const MAX_WASTE = 60;
export const MAX_LABEL = 40;
/** The first and the last day an entry may use, as for events. */
export const FIRST_DAY = '2000-01-01';
export const LAST_DAY = '2099-12-31';
/** The widest window `days` answers for, in days. */
export const MAX_WINDOW = 400;

const COLUMNS = 'id, kind, label, day, every_weeks, until_day, deleted_at, version, created_by, created_at';

const KEYS = { deleted: 'error.waste.deleted', not_deleted: 'error.waste.not_deleted' };

const missing = value => value === undefined || value === null || value === '';
const inRange = day => isDay(day) && day >= FIRST_DAY && day <= LAST_DAY;

/** Checks the fields of an entry and returns the clean ones. */
function parse(input) {
  const f = typeof input === 'object' && input !== null ? input : {};
  if (!KINDS.includes(f.kind)) throw new ValidationError('kind', 'error.waste.kind');
  let label = '';
  if (f.kind === 'other') {
    label = cleanText(f.label, MAX_LABEL);
    if (label === null) throw new ValidationError('label', 'error.waste.label');
  }
  if (!inRange(f.day)) throw new ValidationError('day', 'error.waste.day');
  let every = null;
  if (!missing(f.every_weeks)) {
    if (!Number.isSafeInteger(f.every_weeks) || f.every_weeks < 1 || f.every_weeks > 52) throw new ValidationError('every_weeks', 'error.waste.every');
    every = f.every_weeks;
  }
  let until = null;
  if (!missing(f.until_day)) {
    if (every === null || !inRange(f.until_day) || f.until_day < f.day) throw new ValidationError('until_day', 'error.waste.until');
    until = f.until_day;
  }
  return { kind: f.kind, label, day: f.day, every_weeks: every, until_day: until };
}

export function createWaste(db, { householdId }) {
  const load = id => db.get(`SELECT ${COLUMNS} FROM waste WHERE id = ? AND household_id = ?`, id, householdId);

  function get(id) {
    const row = load(requireId(id));
    if (!row) throw new NotFoundError();
    return row;
  }

  /** The entries that are not deleted (or, with `removed`, the deleted ones, the newest deletion first), by first day. */
  function list({ removed = false } = {}) {
    return db.all(
      `SELECT ${COLUMNS} FROM waste WHERE household_id = ? AND deleted_at IS ${removed ? 'NOT ' : ''}NULL ORDER BY ${removed ? 'deleted_at DESC, id DESC' : 'day, id'}`, householdId,
    );
  }

  const liveCount = () => db.get('SELECT COUNT(*) AS n FROM waste WHERE household_id = ? AND deleted_at IS NULL', householdId).n;

  /**
   * The collection days from `from` to `to` (inclusive, at most MAX_WINDOW
   * days apart): `[{ id, kind, label, day, version }]`, by day. Deleted entries are left out.
   */
  function days({ from, to }) {
    if (!isDay(from) || !isDay(to) || to < from || daysBetween(from, to) > MAX_WINDOW) throw new ValidationError('window', 'error.waste.window');
    const found = [];
    for (const entry of list()) {
      for (const day of wasteDays(entry, from, to)) found.push({ id: entry.id, kind: entry.kind, label: entry.label, day, version: entry.version });
    }
    return found.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.id - b.id));
  }

  /** Adds an entry: `input` is `{ kind, label, day, every_weeks, until_day }`. Returns it. */
  function create(input, ctx) {
    checkContext(ctx, db, householdId);
    const f = parse(input);
    return db.transaction(() => {
      if (liveCount() >= MAX_WASTE) throw new ValidationError('kind', 'error.waste.full');
      const { lastInsertRowid } = db.run(
        'INSERT INTO waste (household_id, kind, label, day, every_weeks, until_day, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        householdId, f.kind, f.label, f.day, f.every_weeks, f.until_day, ctx.by, ctx.now.toISOString(),
      );
      const entry = get(Number(lastInsertRowid));
      writeOp(db, householdId, ctx, { entity: 'waste', entityId: entry.id, action: 'create', after: entry });
      return entry;
    });
  }

  function guard(stored, version, wantDeleted) {
    if (!stored) throw new NotFoundError();
    if (wantDeleted && !stored.deleted_at) throw new ConflictError('id', KEYS.not_deleted);
    if (!wantDeleted && stored.deleted_at) throw new ConflictError('id', KEYS.deleted);
    checkVersion(stored.version, version);
  }

  /** Changes an entry: the fields of a create plus `version`. Returns it. */
  function update(id, input, ctx) {
    checkContext(ctx, db, householdId);
    requireId(id);
    const version = requireVersion(input);
    const f = parse(input);
    return db.transaction(() => {
      const stored = load(id);
      guard(stored, version, false);
      db.run(
        'UPDATE waste SET kind = ?, label = ?, day = ?, every_weeks = ?, until_day = ?, version = version + 1 WHERE id = ? AND household_id = ?',
        f.kind, f.label, f.day, f.every_weeks, f.until_day, id, householdId,
      );
      const entry = get(id);
      writeOp(db, householdId, ctx, { entity: 'waste', entityId: id, action: 'update', before: stored, after: entry });
      return entry;
    });
  }

  function setRemoved(id, input, ctx, { restoring }) {
    checkContext(ctx, db, householdId);
    requireId(id);
    const version = requireVersion(input);
    return db.transaction(() => {
      const stored = load(id);
      guard(stored, version, restoring);
      if (restoring && liveCount() >= MAX_WASTE) throw new ValidationError('kind', 'error.waste.full');
      db.run('UPDATE waste SET deleted_at = ?, version = version + 1 WHERE id = ? AND household_id = ?', restoring ? null : ctx.now.toISOString(), id, householdId);
      const entry = get(id);
      writeOp(db, householdId, ctx, { entity: 'waste', entityId: id, action: restoring ? 'restore' : 'remove', before: stored, after: entry });
      return entry;
    });
  }

  const remove = (id, input, ctx) => setRemoved(id, input, ctx, { restoring: false });
  const restore = (id, input, ctx) => setRemoved(id, input, ctx, { restoring: true });

  /** Every entry for the export; the deleted ones only with `includeDeleted`. */
  const exportRows = ({ includeDeleted = false } = {}) => db.all(
    `SELECT ${COLUMNS} FROM waste WHERE household_id = ? ${includeDeleted ? '' : 'AND deleted_at IS NULL'} ORDER BY id`, householdId,
  );

  return { get, list, days, create, update, remove, restore, exportRows, count: liveCount };
}

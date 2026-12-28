// The shopping list: things to buy, shared by the household. An item is open
// until somebody checks it, and is taken off the list by a soft delete (the
// row stays, so an undo and the history have something to point at). A write
// runs in one transaction that holds its checks, the rows and the history
// row. Every write on one item quotes the version the caller read.
import { textKey } from '../../public/lib/list.js';
import { ConflictError, NotFoundError, ValidationError } from './errors.mjs';
import { checkContext, checkVersion, cleanText, requireId, requireVersion, writeOp } from './shared.mjs';

/** The longest text of an item and of its note, in characters. */
export const MAX_TEXT = 80;
export const MAX_NOTE = 80;
/** The most items a household keeps on its list (open and checked, not the removed ones). */
export const MAX_ITEMS = 300;
/** How many suggestions `suggestions` gives at most. */
export const MAX_SUGGESTIONS = 12;

const COLUMNS = `id, text, note, added_by, created_at, done, done_by, done_at, removed, removed_at, version,
  (SELECT via FROM op WHERE op.entity = 'list' AND op.entity_id = list_item.id AND op.household_id = list_item.household_id AND op.action = 'create') AS via`;

const KEYS = { removed: 'error.list.removed', not_removed: 'error.list.not_removed', exists: 'error.list.exists' };

/** A stored row as a caller sees it: the two flags are booleans, and `via` is only there when a program added the item. */
const out = ({ via, ...row }) => ({ ...row, done: row.done === 1, removed: row.removed === 1, ...(via ? { via } : {}) });

/** The note: missing, '' and a text of blanks are no note, anything else is clean text. */
function parseNote(value) {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) return '';
  const note = cleanText(value, MAX_NOTE);
  if (note === null) throw new ValidationError('note', 'error.list.note');
  return note;
}

function parseText(value) {
  const text = cleanText(value, MAX_TEXT);
  if (text === null) throw new ValidationError('text', 'error.list.text');
  return text;
}

/**
 * Takes the checked items among `ids` off the list in the transaction the
 * caller is in: one history row (`finish`) that names the ids that went. An id
 * that is not on the list, not checked or not of this household is left
 * alone, so a repeat or a cart that changed since cannot take more than the
 * person saw. Used when an expense that finishes the shopping is saved.
 * Returns the ids that were taken off, ascending.
 */
export function finishItems(db, householdId, ctx, ids) {
  if (ids.length === 0) return [];
  const marks = ids.map(() => '?').join(', ');
  const taken = db.all(
    `SELECT id FROM list_item WHERE household_id = ? AND removed = 0 AND done = 1 AND id IN (${marks}) ORDER BY id`, householdId, ...ids,
  ).map(row => row.id);
  if (taken.length === 0) return [];
  db.run(
    `UPDATE list_item SET removed = 1, removed_at = ?, version = version + 1 WHERE household_id = ? AND removed = 0 AND done = 1 AND id IN (${taken.map(() => '?').join(', ')})`,
    ctx.now.toISOString(), householdId, ...taken,
  );
  writeOp(db, householdId, ctx, { entity: 'list', action: 'finish', after: { ids: taken } });
  return taken;
}

export function createList(db, { householdId }) {
  /** The item, removed or not, or undefined. */
  function load(id) {
    const row = db.get(`SELECT ${COLUMNS} FROM list_item WHERE id = ? AND household_id = ?`, id, householdId);
    return row ? out(row) : undefined;
  }

  /** The item, removed ones included, or NotFoundError. An id of another household is the same error. */
  function get(id) {
    const item = load(requireId(id));
    if (!item) throw new NotFoundError();
    return item;
  }

  /**
   * The items that are on the list: the open ones first, oldest first (the
   * order they were added in), then the checked ones, the one checked last
   * first. Removed items are left out.
   */
  function list() {
    return db.all(
      `SELECT ${COLUMNS} FROM list_item WHERE household_id = ? AND removed = 0
        ORDER BY done, CASE WHEN done = 0 THEN id END, done_at DESC, id DESC`, householdId,
    ).map(out);
  }

  /** The number of open items, for the overview. */
  function openCount() {
    return db.get('SELECT COUNT(*) AS n FROM list_item WHERE household_id = ? AND removed = 0 AND done = 0', householdId).n;
  }

  /**
   * Texts that were on the list before, the most used first and the newest
   * first among equals, at most `limit` (never more than MAX_SUGGESTIONS).
   * Texts that differ only in case (any letter, `textKey`) count as one, and
   * the spelling of the newest is shown. Removed items count: a thing that was bought often is a
   * good suggestion even when it is off the list today.
   */
  function suggestions(limit = MAX_SUGGESTIONS) {
    const cap = Number.isSafeInteger(limit) && limit >= 1 ? Math.min(limit, MAX_SUGGESTIONS) : MAX_SUGGESTIONS;
    // SQLite folds the case of A-Z only, so it groups the exact spellings and `textKey` joins the groups.
    const groups = new Map();
    for (const row of db.all('SELECT text, COUNT(*) AS uses, MAX(id) AS last_id FROM list_item WHERE household_id = ? GROUP BY text', householdId)) {
      const key = textKey(row.text);
      const seen = groups.get(key);
      if (!seen) groups.set(key, { ...row });
      else {
        seen.uses += row.uses;
        if (row.last_id > seen.last_id) Object.assign(seen, { text: row.text, last_id: row.last_id });
      }
    }
    return [...groups.values()].sort((a, b) => b.uses - a.uses || b.last_id - a.last_id).slice(0, cap).map(row => row.text);
  }

  /** The items that are on the list (removed ones left out) with the same text as `text`, open ones first, apart from the one with id `except`. */
  function listedAs(text, except = 0) {
    const key = textKey(text);
    return db.all(
      `SELECT ${COLUMNS} FROM list_item WHERE household_id = ? AND removed = 0 AND id <> ? ORDER BY done, id`, householdId, except,
    ).filter(row => textKey(row.text) === key).map(out);
  }

  /** Writes one history row for an item whose state changed. */
  const record = (ctx, action, before, after) => writeOp(db, householdId, ctx, { entity: 'list', entityId: after.id, action, before, after });

  /**
   * The checks every write on a stored item starts with, in this order: the
   * row exists, it is as removed as the write needs it to be, and the caller
   * edited the version that is stored.
   */
  function guard(stored, version, wantRemoved) {
    if (!stored) throw new NotFoundError();
    if (wantRemoved && !stored.removed) throw new ConflictError('id', KEYS.not_removed);
    if (!wantRemoved && stored.removed) throw new ConflictError('id', KEYS.removed);
    checkVersion(stored.version, version);
  }

  /**
   * Puts an item on the list: `input` is `{ text, note }`, the note optional.
   * A thing is listed once: when an open item has the same text (without
   * regard to case) nothing is written and that item comes back with
   * `created: false`, which also makes a repeated request harmless. A checked
   * item with that text goes back to open, so "milk" typed after the milk was
   * checked is on the list again and not twice. Returns `{ item, created }`.
   *
   * `reopen_version` (optional, 0 or a version) makes that reopening
   * conditional, for a write that was queued on a device: the checked item is
   * reopened only when it is still at that version, so a check made by
   * somebody else since the writer looked is never undone, and a late repeat
   * of the request does nothing. 0 never matches, which means "never reopen".
   * Without it the item is always reopened, as before.
   */
  function add(input, ctx) {
    checkContext(ctx, db, householdId);
    const text = parseText(input?.text);
    const note = parseNote(input?.note);
    const reopenAt = input?.reopen_version;
    if (reopenAt !== undefined && (!Number.isSafeInteger(reopenAt) || reopenAt < 0)) throw new ValidationError('reopen_version', 'error.version.missing');
    return db.transaction(() => {
      const [same] = listedAs(text);
      if (same && !same.done) return { item: same, created: false };
      if (same && reopenAt !== undefined && same.version !== reopenAt) return { item: same, created: false };
      if (same) {
        db.run('UPDATE list_item SET done = 0, done_by = NULL, done_at = NULL, version = version + 1 WHERE id = ? AND household_id = ?', same.id, householdId);
        const item = load(same.id);
        record(ctx, 'uncheck', same, item);
        return { item, created: false };
      }
      const { n } = db.get('SELECT COUNT(*) AS n FROM list_item WHERE household_id = ? AND removed = 0', householdId);
      if (n >= MAX_ITEMS) throw new ValidationError('text', 'error.list.full');
      const { lastInsertRowid } = db.run(
        'INSERT INTO list_item (household_id, text, note, added_by, created_at) VALUES (?, ?, ?, ?, ?)',
        householdId, text, note, ctx.by, ctx.now.toISOString(),
      );
      const item = load(Number(lastInsertRowid));
      writeOp(db, householdId, ctx, { entity: 'list', entityId: item.id, action: 'create', after: item });
      // Who added it is read off that history row, so it is there only now.
      return { item: ctx.via ? load(item.id) : item, created: true };
    });
  }

  /**
   * Changes the text and the note of an open or checked item: `input` is `{
   * text, note, version }`. Returns the item. A text that another item on the
   * list has (any case) is refused with a ConflictError: a thing is listed once.
   */
  function update(id, input, ctx) {
    checkContext(ctx, db, householdId);
    requireId(id);
    const version = requireVersion(input);
    const text = parseText(input.text);
    const note = parseNote(input.note);
    return db.transaction(() => {
      const stored = load(id);
      guard(stored, version, false);
      if (listedAs(text, stored.id).length > 0) throw new ConflictError('text', KEYS.exists);
      db.run('UPDATE list_item SET text = ?, note = ?, version = version + 1 WHERE id = ? AND household_id = ? AND version = ?', text, note, id, householdId, version);
      const item = load(id);
      record(ctx, 'update', stored, item);
      return item;
    });
  }

  /**
   * Checks an item (`checking`) or opens it again, and says who and when. An
   * item that is in that state already comes back as it is: nothing is
   * written, so a retry cannot overwrite who checked it and when.
   */
  function toggle(id, input, ctx, { checking }) {
    checkContext(ctx, db, householdId);
    requireId(id);
    const version = requireVersion(input);
    return db.transaction(() => {
      const stored = load(id);
      guard(stored, version, false);
      if (stored.done === checking) return stored;
      db.run(
        'UPDATE list_item SET done = ?, done_by = ?, done_at = ?, version = version + 1 WHERE id = ? AND household_id = ?',
        checking ? 1 : 0, checking ? ctx.by : null, checking ? ctx.now.toISOString() : null, id, householdId,
      );
      const item = load(id);
      record(ctx, checking ? 'check' : 'uncheck', stored, item);
      return item;
    });
  }

  /** Checks an item: it is in the cart. */
  const check = (id, input, ctx) => toggle(id, input, ctx, { checking: true });

  /** Opens a checked item again. */
  const uncheck = (id, input, ctx) => toggle(id, input, ctx, { checking: false });

  /** Removes or brings back an item (soft delete). A restore keeps whether it was checked, and is refused when the text is on the list again. */
  function setRemoved(id, input, ctx, { restoring }) {
    checkContext(ctx, db, householdId);
    requireId(id);
    const version = requireVersion(input);
    return db.transaction(() => {
      const stored = load(id);
      guard(stored, version, restoring);
      if (restoring) {
        if (listedAs(stored.text, stored.id).length > 0) throw new ConflictError('text', KEYS.exists);
        const { n } = db.get('SELECT COUNT(*) AS n FROM list_item WHERE household_id = ? AND removed = 0', householdId);
        if (n >= MAX_ITEMS) throw new ValidationError('text', 'error.list.full');
      }
      db.run(
        'UPDATE list_item SET removed = ?, removed_at = ?, version = version + 1 WHERE id = ? AND household_id = ?',
        restoring ? 0 : 1, restoring ? null : ctx.now.toISOString(), id, householdId,
      );
      const item = load(id);
      record(ctx, restoring ? 'restore' : 'remove', stored, item);
      return item;
    });
  }

  const remove = (id, input, ctx) => setRemoved(id, input, ctx, { restoring: false });

  const restore = (id, input, ctx) => setRemoved(id, input, ctx, { restoring: true });

  /**
   * Takes every checked item off the list in one step: one transaction, one
   * history row that names the ids. Returns `{ removed }`, the number of
   * items, 0 when none was checked (nothing is written then).
   */
  function clearDone(ctx) {
    checkContext(ctx, db, householdId);
    return db.transaction(() => {
      const ids = db.all('SELECT id FROM list_item WHERE household_id = ? AND removed = 0 AND done = 1 ORDER BY id', householdId).map(row => row.id);
      if (ids.length === 0) return { removed: 0 };
      db.run(
        'UPDATE list_item SET removed = 1, removed_at = ?, version = version + 1 WHERE household_id = ? AND removed = 0 AND done = 1',
        ctx.now.toISOString(), householdId,
      );
      writeOp(db, householdId, ctx, { entity: 'list', action: 'clear_done', after: { ids } });
      return { removed: ids.length };
    });
  }

  return { get, list, openCount, suggestions, add, update, check, uncheck, remove, restore, clearDone };
}

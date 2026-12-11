// The household's notes: one plain text for the whole household (the house
// rules, the bin days, the Wi-Fi password). Any member edits it. Every write
// quotes the version the caller read, and a stale one is a StaleError, so two
// people editing at once never overwrite each other unseen. The text may hold
// a secret: it is in the export and on its page, and in no log line, no
// history row and no feed. The history row says that the text changed, by
// whom, and how long it is, and nothing of it.
import { StaleError, ValidationError } from './errors.mjs';
import { checkContext, writeOp } from './shared.mjs';

/** The most characters the text may have. */
export const MAX_NOTES = 4000;

// Control characters other than the line break and the tab, and the bidi
// overrides that could scramble a line.
const CONTROL = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u;
const forbidden = c => c !== '\n' && c !== '\t' && CONTROL.test(c);

/**
 * The text as it is stored: as typed, with the line breaks as `\n` and nothing
 * else changed. The text may hold a password, so it is not composed, trimmed or
 * cut at the end of a line: what the person typed is what comes back. A text of
 * blanks only is the empty text, which clears the notes. Throws a
 * ValidationError for a text that is no text, too long, or has a control
 * character.
 */
export function cleanNotes(value) {
  if (typeof value !== 'string') throw new ValidationError('body', 'error.notes.body');
  const text = value.trim() === '' ? '' : value.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  if ([...text].length > MAX_NOTES || [...text].some(forbidden)) throw new ValidationError('body', 'error.notes.body');
  return text;
}

export function createNotes(db, { householdId }) {
  /** `{ body, version, updated_by, updated_at }`; version 0 and an empty text when nobody has written yet. */
  function get() {
    return db.get('SELECT body, version, updated_by, updated_at FROM household_note WHERE household_id = ?', householdId)
      ?? { body: '', version: 0, updated_by: null, updated_at: null };
  }

  /**
   * Replaces the text: `input` is `{ body, version }`, `version` the one the
   * caller read (0 when nobody had written). A text that is the stored one
   * changes nothing and keeps who changed it last. Returns the notes.
   */
  function save(input, ctx) {
    checkContext(ctx, db, householdId);
    if (ctx.by === null) throw new TypeError('the notes need a context with `by`: a member');
    const body = cleanNotes(input?.body);
    const version = input?.version;
    if (!Number.isSafeInteger(version) || version < 0) throw new ValidationError('version', 'error.version.missing');
    return db.transaction(() => {
      const stored = get();
      if (stored.version !== version) throw new StaleError(stored.version);
      if (body === stored.body) return stored;
      if (stored.version === 0) {
        db.run('INSERT INTO household_note (household_id, body, version, updated_by, updated_at) VALUES (?, ?, 1, ?, ?)', householdId, body, ctx.by, ctx.now.toISOString());
      } else {
        db.run('UPDATE household_note SET body = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE household_id = ?', body, ctx.by, ctx.now.toISOString(), householdId);
      }
      const after = get();
      writeOp(db, householdId, ctx, { entity: 'notes', action: 'update', before: { version: stored.version, length: [...stored.body].length }, after: { version: after.version, length: [...after.body].length } });
      return after;
    });
  }

  return { get, save };
}

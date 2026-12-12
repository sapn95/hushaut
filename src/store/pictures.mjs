// Member pictures: one small image per person, kept in the database so that
// the dump holds it and no second place has to be backed up. The browser scales
// the picture to 256 pixels before it sends it; this file is the second line:
// it checks the size and the kind of file and decodes nothing. The bytes are
// never trusted for what they say they are, only for the magic bytes at their
// start, and the type that is stored and served comes from there.
//
// A member has up to two pictures. The own upload always wins. The sign-in
// picture (0.7.0, an option that is off by default) is fetched by the server
// from the identity provider and kept in a table of its own, so that removing
// the own upload falls back to it, and a member who switches it off loses
// nothing else. Both go through the same checks.
//
// A picture is personal data. It is in no history row, no log line and no
// export: the history says that a picture was set or removed, and nothing else.
import { createHash } from 'node:crypto';
import { ValidationError, ForbiddenError, NotFoundError } from './errors.mjs';
import { checkContext, requireAdmin, requireId, writeOp } from './shared.mjs';

/** The most a stored picture may weigh: 100 KiB. The browser sends about a fifth of it. */
export const PICTURE_MAX = 100 * 1024;

/** The shortest file that can be an image at all; below it the magic bytes do not even fit. */
const PICTURE_MIN = 12;

/**
 * The media type of `bytes` from their first bytes, or null. JPEG, PNG and
 * WebP only: a format with scripting (SVG) or with a long history of decoder
 * bugs that the browser does not need here is simply not on the list. For
 * WebP the RIFF size field must also match the length of the file, which a
 * file that is something else wearing a RIFF header rarely does.
 */
export function sniffImage(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < PICTURE_MIN) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP' && bytes.readUInt32LE(4) + 8 === bytes.length) return 'image/webp';
  return null;
}

/** The digest the picture is known by in its address: 16 hex characters of the SHA-256 of the bytes. */
const etagOf = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 16);

/** The checks every picture meets, upload or sign-in: not empty, at most 100 KiB, JPEG, PNG or WebP by its first bytes. Returns `{ type, etag }`. */
function checkBytes(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new ValidationError('image', 'error.picture.empty');
  if (bytes.length > PICTURE_MAX) throw new ValidationError('image', 'error.picture.size');
  const type = sniffImage(bytes);
  if (!type) throw new ValidationError('image', 'error.picture.type');
  return { type, etag: etagOf(bytes) };
}

/**
 * The SQL for the digest of the picture a member shows: the own upload, else
 * the sign-in picture unless the member switched it off, else NULL. `m` is the
 * alias of the member table in the query that uses it.
 */
/** How a try to fetch the sign-in picture can end without a picture: the sign-in named none, or something went wrong. */
export const OUTCOMES = Object.freeze(['none', 'failed']);

export const shownEtagSql = m => `COALESCE(
  (SELECT p.etag FROM member_picture p WHERE p.member_id = ${m}.id AND p.household_id = ${m}.household_id),
  (SELECT s.etag FROM member_signin_picture s WHERE s.member_id = ${m}.id AND s.household_id = ${m}.household_id AND ${m}.signin_picture = 1))`;

export function createPictures(db, { householdId }) {
  /** A stored picture row as a caller sees it. SQLite hands a BLOB back as a Uint8Array; the rest of the program wants a Buffer. */
  const present = row => row && { ...row, bytes: Buffer.from(row.bytes) };

  /**
   * `{ type, bytes, etag, updated_at }` of the picture a member shows, or
   * undefined: the own upload, else the sign-in picture when the member has
   * not switched it off. A member of another household has none here: the
   * join names both.
   */
  function get(memberId) {
    requireId(memberId);
    const own = db.get(
      `SELECT p.type, p.bytes, p.etag, p.updated_at FROM member_picture p JOIN member m ON m.id = p.member_id AND m.household_id = p.household_id
        WHERE p.household_id = ? AND p.member_id = ?`,
      householdId, memberId,
    );
    if (own) return present(own);
    return present(db.get(
      `SELECT s.type, s.bytes, s.etag, s.checked_at AS updated_at FROM member_signin_picture s JOIN member m ON m.id = s.member_id AND m.household_id = s.household_id
        WHERE s.household_id = ? AND s.member_id = ? AND m.signin_picture = 1 AND s.bytes IS NOT NULL`,
      householdId, memberId,
    ));
  }

  /**
   * Sets the picture of the person writing, and replaces the old one. `bytes`
   * is a Buffer. A person sets only their own: an administrator can remove
   * another's picture, never put one there. Refuses a file that is too big or
   * no JPEG, PNG or WebP (ValidationError on `image`). Returns `{ etag, type }`.
   */
  function set(memberId, bytes, ctx) {
    checkContext(ctx, db, householdId);
    if (ctx.by === null || ctx.by !== memberId) throw new ForbiddenError();
    const { type, etag } = checkBytes(bytes);
    return db.transaction(() => {
      const had = db.get('SELECT 1 AS found FROM member_picture WHERE household_id = ? AND member_id = ?', householdId, memberId) !== undefined;
      db.run(
        `INSERT INTO member_picture (household_id, member_id, type, bytes, etag, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (household_id, member_id) DO UPDATE SET type = excluded.type, bytes = excluded.bytes, etag = excluded.etag, updated_at = excluded.updated_at`,
        householdId, memberId, type, bytes, etag, ctx.now.toISOString(),
      );
      writeOp(db, householdId, ctx, { entity: 'member', entityId: memberId, action: had ? 'picture_replace' : 'picture_set' });
      return { etag, type };
    });
  }

  /**
   * Removes a member's picture. The person themselves or an administrator may.
   * Returns `{ removed }`; with no picture there is nothing to remove and no
   * history row is written.
   */
  function remove(memberId, ctx) {
    checkContext(ctx, db, householdId);
    requireId(memberId);
    if (ctx.by !== memberId) requireAdmin(db, householdId, ctx.by);
    if (!db.get('SELECT 1 AS found FROM member WHERE household_id = ? AND id = ?', householdId, memberId)) throw new NotFoundError();
    return db.transaction(() => {
      const { changes } = db.run('DELETE FROM member_picture WHERE household_id = ? AND member_id = ?', householdId, memberId);
      if (changes > 0) writeOp(db, householdId, ctx, { entity: 'member', entityId: memberId, action: 'picture_remove' });
      return { removed: changes > 0 };
    });
  }

  /** Where the picture a member shows comes from: 'own' (an upload), 'sign_in', or null when they show the initials. */
  function source(memberId) {
    requireId(memberId);
    if (db.get('SELECT 1 AS found FROM member_picture WHERE household_id = ? AND member_id = ?', householdId, memberId)) return 'own';
    return get(memberId) ? 'sign_in' : null;
  }

  /**
   * What the sign-in picture fetch needs to know about a member: `{ enabled,
   * checkedAt }`. `enabled` is the member's own switch, `checkedAt` when the
   * identity provider was last asked (an ISO time) or null. A member of
   * another household is NotFoundError, like everywhere else.
   */
  function signInState(memberId) {
    const row = db.get(
      `SELECT m.signin_picture AS enabled, (SELECT s.checked_at FROM member_signin_picture s WHERE s.member_id = m.id AND s.household_id = m.household_id) AS checked_at,
              (SELECT s.outcome FROM member_signin_picture s WHERE s.member_id = m.id AND s.household_id = m.household_id) AS outcome
         FROM member m WHERE m.household_id = ? AND m.id = ?`,
      householdId, requireId(memberId),
    );
    if (!row) throw new NotFoundError();
    return { enabled: row.enabled === 1, checkedAt: row.checked_at, outcome: row.outcome };
  }

  /**
   * Notes that the identity provider is being asked now, and keeps what is
   * stored. Written before the request, so that a crash or a failure still
   * counts as the day's try and a restart does not ask again.
   */
  function markChecked(memberId, ctx) {
    checkContext(ctx, db, householdId);
    if (ctx.by === null || ctx.by !== memberId) throw new ForbiddenError();
    db.run(
      `INSERT INTO member_signin_picture (household_id, member_id, checked_at) VALUES (?, ?, ?)
       ON CONFLICT (household_id, member_id) DO UPDATE SET checked_at = excluded.checked_at`,
      householdId, memberId, ctx.now.toISOString(),
    );
  }

  /**
   * Writes down how the day's try ended, for the person themselves: one of
   * `OUTCOMES` (`none`: the sign-in named no picture; `failed`: anything went
   * wrong). `stored` is written by `setSignIn` together with the picture. It
   * changes nothing when the row is gone (the switch was turned off while the
   * fetch ran), and it keeps the kept picture, if any, as it is.
   */
  function noteOutcome(memberId, outcome, ctx) {
    checkContext(ctx, db, householdId);
    if (ctx.by === null || ctx.by !== memberId) throw new ForbiddenError();
    if (!OUTCOMES.includes(outcome)) throw new TypeError('unknown outcome');
    db.run('UPDATE member_signin_picture SET outcome = ? WHERE household_id = ? AND member_id = ?', outcome, householdId, memberId);
  }

  /**
   * Stores the picture the sign-in offered, for the person themselves, under
   * the same checks as an upload (first bytes, 100 KiB). It never touches the
   * own upload. A history row is written only when the picture is a new one,
   * because the fetch runs every day. A member who has switched the option off
   * since the fetch began keeps nothing: the picture is dropped, and `changed`
   * is false. Returns `{ etag, type, changed }`.
   */
  function setSignIn(memberId, bytes, ctx) {
    checkContext(ctx, db, householdId);
    if (ctx.by === null || ctx.by !== memberId) throw new ForbiddenError();
    const { type, etag } = checkBytes(bytes);
    return db.transaction(() => {
      // The fetch takes seconds, so the switch is read again here, in the transaction that writes.
      const on = db.get('SELECT signin_picture AS enabled FROM member WHERE household_id = ? AND id = ?', householdId, memberId);
      if (on?.enabled !== 1) return { etag, type, changed: false };
      const before = db.get('SELECT etag FROM member_signin_picture WHERE household_id = ? AND member_id = ?', householdId, memberId);
      db.run(
        `INSERT INTO member_signin_picture (household_id, member_id, type, bytes, etag, checked_at, outcome) VALUES (?, ?, ?, ?, ?, ?, 'stored')
         ON CONFLICT (household_id, member_id) DO UPDATE SET type = excluded.type, bytes = excluded.bytes, etag = excluded.etag, checked_at = excluded.checked_at, outcome = 'stored'`,
        householdId, memberId, type, bytes, etag, ctx.now.toISOString(),
      );
      const changed = before?.etag !== etag;
      if (changed) writeOp(db, householdId, ctx, { entity: 'member', entityId: memberId, action: 'picture_signin_set' });
      return { etag, type, changed };
    });
  }

  /**
   * A person switches the sign-in picture on or off for themselves. Off also
   * deletes what is kept, so nothing of it stays; on starts a fetch at the
   * next page. Only the person themselves, and `enabled` must be a boolean.
   */
  function useSignIn(memberId, enabled, ctx) {
    checkContext(ctx, db, householdId);
    if (ctx.by === null || ctx.by !== memberId) throw new ForbiddenError();
    if (typeof enabled !== 'boolean') throw new ValidationError('enabled', 'error.picture.switch');
    return db.transaction(() => {
      const { changes } = db.run('UPDATE member SET signin_picture = ? WHERE id = ? AND household_id = ? AND signin_picture <> ?', enabled ? 1 : 0, memberId, householdId, enabled ? 1 : 0);
      if (!enabled) db.run('DELETE FROM member_signin_picture WHERE household_id = ? AND member_id = ?', householdId, memberId);
      else db.run('DELETE FROM member_signin_picture WHERE household_id = ? AND member_id = ? AND bytes IS NULL', householdId, memberId);
      if (changes > 0) writeOp(db, householdId, ctx, { entity: 'member', entityId: memberId, action: enabled ? 'picture_signin_on' : 'picture_signin_off' });
      return { enabled };
    });
  }

  return { get, source, set, remove, signInState, markChecked, noteOutcome, setSignIn, useSignIn };
}

// Member pictures: one small image per person, kept in the database so that
// the dump holds it and no second place has to be backed up. The browser scales
// the picture to 256 pixels before it sends it; this file is the second line:
// it checks the size and the kind of file and decodes nothing. The bytes are
// never trusted for what they say they are, only for the magic bytes at their
// start, and the type that is stored and served comes from there.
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

export function createPictures(db, { householdId }) {
  /**
   * `{ type, bytes, etag, updated_at }` of a member's picture, or undefined.
   * A member of another household has none here: the join names both.
   */
  function get(memberId) {
    const row = db.get(
      `SELECT p.type, p.bytes, p.etag, p.updated_at FROM member_picture p JOIN member m ON m.id = p.member_id AND m.household_id = p.household_id
        WHERE p.household_id = ? AND p.member_id = ?`,
      householdId, requireId(memberId),
    );
    // SQLite hands a BLOB back as a Uint8Array; the rest of the program wants a Buffer.
    return row && { ...row, bytes: Buffer.from(row.bytes) };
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
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new ValidationError('image', 'error.picture.empty');
    if (bytes.length > PICTURE_MAX) throw new ValidationError('image', 'error.picture.size');
    const type = sniffImage(bytes);
    if (!type) throw new ValidationError('image', 'error.picture.type');
    const etag = etagOf(bytes);
    return db.transaction(() => {
      const had = get(memberId) !== undefined;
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

  return { get, set, remove };
}

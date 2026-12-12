// The receipt photo of an expense: one image per expense, kept in the database
// so that the dump holds it (docs/adr/0013-receipt-photo.md). The browser
// scales the photo and drops its EXIF block; this file is the second line. It
// checks the size, sniffs the magic bytes, reads the dimensions from the header
// and decodes nothing. What is stored and served is typed by the bytes, never by
// what a client said.
//
// A receipt is a write on its expense: it quotes the expense's version, is
// refused for a deleted expense (409) and for one in a closed month (423), bumps
// the version and writes a history row. The row says that a receipt was set,
// replaced or removed, and never a byte, a size or a digest.
import { createHash } from 'node:crypto';
import { ConflictError, NotFoundError, ValidationError } from './errors.mjs';
import { cleanImage, imageSize } from './image-size.mjs';
import { loadExpense } from './expenses.mjs';
import { sniffImage } from './pictures.mjs';
import { checkContext, guardStored, requireHousehold, requireId, requireVersion, writeOp } from './shared.mjs';

/** The most a stored receipt may weigh: 700 KiB. A base64 body of it stays under the 1 MiB cap of a route. */
export const RECEIPT_MAX = 700 * 1024;

/** The longest side a stored receipt may have, in pixels. The browser sends 1600. */
export const RECEIPT_SIDE_MAX = 2400;

/** At most this many receipts per household. */
export const RECEIPT_COUNT_MAX = 300;

/** At most this many bytes of receipts per household: 100 MiB. */
export const RECEIPT_BYTES_MAX = 100 * 1024 * 1024;

const KEYS = { deleted: 'error.expense.deleted', not_deleted: 'error.expense.not_deleted', locked: 'error.expense.locked' };

/**
 * The checks every receipt meets, for a store and for the reading route: not
 * empty, at most 700 KiB, JPEG, PNG or WebP by its first bytes, whole (a header
 * with no image data behind it is refused), a readable header, and no side
 * above 2400 pixels. The metadata (EXIF with the location, XMP, comments) is
 * cut out, whatever client sent it. Returns `{ type, etag, width, height, bytes }`,
 * the bytes being those to store, or throws a ValidationError on the field `image`.
 */
export function checkReceipt(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new ValidationError('image', 'error.receipt.empty');
  if (bytes.length > RECEIPT_MAX) throw new ValidationError('image', 'error.receipt.size');
  const type = sniffImage(bytes);
  if (!type) throw new ValidationError('image', 'error.receipt.type');
  const clean = cleanImage(bytes, type);
  const size = clean && imageSize(clean, type);
  if (!size) throw new ValidationError('image', 'error.receipt.unreadable');
  if (size.width > RECEIPT_SIDE_MAX || size.height > RECEIPT_SIDE_MAX) throw new ValidationError('image', 'error.receipt.dimensions');
  return { type, etag: createHash('sha256').update(clean).digest('hex').slice(0, 16), width: size.width, height: size.height, bytes: clean };
}

export function createReceipts(db, { householdId }) {
  /** What a caller may know about a receipt without its bytes. */
  const metaOf = row => row && { type: row.type, etag: row.etag, size: row.size, width: row.width, height: row.height, created_at: row.created_at };

  /** `{ type, etag, size, width, height, created_at }` of the receipt of an expense of this household, or undefined. No bytes. */
  function meta(expenseId) {
    requireId(expenseId);
    return metaOf(db.get(
      `SELECT type, etag, length(bytes) AS size, width, height, created_at FROM expense_receipt
        WHERE household_id = ? AND expense_id = ?`,
      householdId, expenseId,
    ));
  }

  /**
   * The receipt with its bytes, or undefined. An expense of another household
   * has none here: the query names the household. A deleted expense keeps its
   * receipt, which is shown with the read-only page.
   */
  function get(expenseId) {
    requireId(expenseId);
    const row = db.get(
      `SELECT type, bytes, etag, length(bytes) AS size, width, height, created_at FROM expense_receipt
        WHERE household_id = ? AND expense_id = ?`,
      householdId, expenseId,
    );
    return row && { ...metaOf(row), bytes: Buffer.from(row.bytes) };
  }

  /** `{ count, bytes }`: what the household's receipts take. */
  function usage() {
    const row = db.get('SELECT COUNT(*) AS count, COALESCE(SUM(length(bytes)), 0) AS bytes FROM expense_receipt WHERE household_id = ?', householdId);
    return { count: row.count, bytes: row.bytes };
  }

  /**
   * Sets or replaces the receipt of an expense. `input` is `{ bytes, version }`:
   * the picture as a Buffer and the version of the expense the caller read. The
   * checks come in this order: the expense exists, is not deleted, is not in a
   * closed month and is at that version; then the picture; then the limits of
   * the household. The same picture again is not a change: it returns the stored
   * receipt and writes nothing. Returns `{ receipt, version, changed }`.
   */
  function set(expenseId, input, ctx) {
    checkContext(ctx, db, householdId);
    requireId(expenseId);
    const version = requireVersion(input);
    return db.transaction(() => {
      const stored = loadExpense(db, householdId, expenseId);
      guardStored({ stored, keys: KEYS, openMonth: requireHousehold(db, householdId).open_month, version, wantDeleted: false });
      const checked = checkReceipt(input.bytes);
      const had = meta(expenseId);
      if (had?.etag === checked.etag) return { receipt: had, version: stored.version, changed: false };
      // The household's limits, with the receipt this one replaces not counted.
      const now = usage();
      if (now.count - (had ? 1 : 0) + 1 > RECEIPT_COUNT_MAX || now.bytes - (had?.size ?? 0) + checked.bytes.length > RECEIPT_BYTES_MAX) {
        throw new ConflictError('image', 'error.receipt.quota');
      }
      db.run(
        `INSERT INTO expense_receipt (expense_id, household_id, type, bytes, etag, width, height, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (expense_id) DO UPDATE SET type = excluded.type, bytes = excluded.bytes, etag = excluded.etag,
           width = excluded.width, height = excluded.height, created_at = excluded.created_at`,
        expenseId, householdId, checked.type, checked.bytes, checked.etag, checked.width, checked.height, ctx.now.toISOString(),
      );
      const { changes } = db.run('UPDATE expense SET version = version + 1 WHERE id = ? AND household_id = ? AND version = ?', expenseId, householdId, version);
      // The guard read the same version in the same transaction.
      if (changes !== 1) throw new Error('an expense changed under its own transaction');
      writeOp(db, householdId, ctx, { entity: 'expense', entityId: expenseId, action: had ? 'receipt_replace' : 'receipt_set' });
      return { receipt: meta(expenseId), version: version + 1, changed: true };
    });
  }

  /**
   * Removes the receipt of an expense and with it the bytes. `input` is
   * `{ version }`. An expense with no receipt has nothing to remove: it
   * returns `{ removed: false }` and writes nothing, not even a version. Returns `{ removed, version }`.
   */
  function remove(expenseId, input, ctx) {
    checkContext(ctx, db, householdId);
    requireId(expenseId);
    const version = requireVersion(input);
    return db.transaction(() => {
      const stored = loadExpense(db, householdId, expenseId);
      guardStored({ stored, keys: KEYS, openMonth: requireHousehold(db, householdId).open_month, version, wantDeleted: false });
      const { changes } = db.run('DELETE FROM expense_receipt WHERE household_id = ? AND expense_id = ?', householdId, expenseId);
      if (changes === 0) return { removed: false, version: stored.version };
      db.run('UPDATE expense SET version = version + 1 WHERE id = ? AND household_id = ? AND version = ?', expenseId, householdId, version);
      writeOp(db, householdId, ctx, { entity: 'expense', entityId: expenseId, action: 'receipt_remove' });
      return { removed: true, version: version + 1 };
    });
  }

  /** NotFoundError for an expense that is not this household's; the read route asks before it serves. */
  function requireExpense(expenseId) {
    requireId(expenseId);
    if (!db.get('SELECT 1 AS found FROM expense WHERE id = ? AND household_id = ?', expenseId, householdId)) throw new NotFoundError();
  }

  return { meta, get, usage, set, remove, requireExpense };
}

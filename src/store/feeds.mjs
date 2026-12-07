// Calendar feeds: one secret link per member, so a calendar app can subscribe
// without signing in. The secret is shown once, when it is made. The database
// keeps only its SHA-256, and no history row, log line or error holds either.
import { createHash, randomBytes as systemRandomBytes } from 'node:crypto';
import { checkContext, writeOp } from './shared.mjs';

/** What a token looks like: 43 characters of base64url, the 256 bits of 32 random bytes. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

const hashOf = token => createHash('sha256').update(token).digest('hex');

/**
 * The one store function that does not know the household, because the
 * request that calls it carries nothing but the token. It looks across
 * households on purpose and returns only ids and the short code.
 */
export function createFeedLookup(db) {
  /**
   * `{ household, member, short }` for the active member whose link this is,
   * or null. A token of the wrong length or alphabet returns null before any
   * query, and nothing here throws for a wrong token.
   */
  function lookup(token) {
    if (typeof token !== 'string' || !TOKEN.test(token)) return null;
    const row = db.get(
      `SELECT f.household_id AS household, m.id AS member, m.short AS short
         FROM cal_feed f JOIN member m ON m.id = f.member_id AND m.household_id = f.household_id
        WHERE f.token_hash = ? AND m.active = 1`,
      hashOf(token),
    );
    return row ?? null;
  }
  return { lookup };
}

/**
 * The feeds of one household. `randomBytes` is a parameter so a test can hand
 * in a known source.
 */
export function createFeeds(db, { householdId, randomBytes = systemRandomBytes }) {
  /** `{ on, created_at }` for a member: whether a link exists, and since when. */
  function status(memberId) {
    const row = db.get('SELECT created_at FROM cal_feed WHERE household_id = ? AND member_id = ?', householdId, memberId);
    return { on: row !== undefined, created_at: row?.created_at ?? null };
  }

  /**
   * Makes the link of `ctx.by` or replaces it, and returns `{ token, created }`
   * (`created` is false for a replacement). The old token stops working in the
   * same transaction. The token is returned here and nowhere else.
   */
  function issue(ctx) {
    checkContext(ctx, db, householdId);
    // The system has no calendar to subscribe to.
    if (ctx.by === null) throw new TypeError('a feed needs a context with `by`: a member');
    return db.transaction(() => {
      const token = randomBytes(32).toString('base64url');
      const had = db.get('SELECT 1 AS found FROM cal_feed WHERE household_id = ? AND member_id = ?', householdId, ctx.by) !== undefined;
      if (had) {
        db.run('UPDATE cal_feed SET token_hash = ?, created_at = ? WHERE household_id = ? AND member_id = ?', hashOf(token), ctx.now.toISOString(), householdId, ctx.by);
      } else {
        db.run('INSERT INTO cal_feed (household_id, member_id, token_hash, created_at) VALUES (?, ?, ?, ?)', householdId, ctx.by, hashOf(token), ctx.now.toISOString());
      }
      writeOp(db, householdId, ctx, { entity: 'feed', entityId: ctx.by, action: had ? 'rotate' : 'create' });
      return { token, created: !had };
    });
  }

  /** Turns the link of `ctx.by` off. Returns `{ removed }`; a second call removes nothing and writes no history. */
  function revoke(ctx) {
    checkContext(ctx, db, householdId);
    if (ctx.by === null) throw new TypeError('a feed needs a context with `by`: a member');
    return db.transaction(() => {
      const { changes } = db.run('DELETE FROM cal_feed WHERE household_id = ? AND member_id = ?', householdId, ctx.by);
      if (changes > 0) writeOp(db, householdId, ctx, { entity: 'feed', entityId: ctx.by, action: 'remove' });
      return { removed: changes > 0 };
    });
  }

  /**
   * Removes the link of `memberId` without a history row of its own, for the
   * transaction that removes the member (the caller holds it). Returns the
   * number of rows removed.
   */
  function removeForMember(memberId) {
    return db.run('DELETE FROM cal_feed WHERE household_id = ? AND member_id = ?', householdId, memberId).changes;
  }

  return { status, issue, revoke, removeForMember };
}

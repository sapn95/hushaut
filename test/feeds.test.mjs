import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createFeedLookup } from '../src/store/feeds.mjs';
import { createStores } from '../src/store/index.mjs';
import { NOW, thrown, withLedger } from './fixtures/ledger.mjs';

const sha = token => createHash('sha256').update(token).digest('hex');

test('a token is 43 characters of the allowed set, and only its hash is in the database', () => withLedger(({ stores, db, ctx }) => {
  const { token, created } = stores.feeds.issue(ctx(1));
  assert.equal(created, true);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(db.all('SELECT household_id, member_id, token_hash, created_at FROM cal_feed'), [{ household_id: 1, member_id: 1, token_hash: sha(token), created_at: NOW.toISOString() }]);
  // The token is in no column of any table.
  for (const { name } of db.all("SELECT name FROM sqlite_master WHERE type = 'table'")) {
    assert.ok(!JSON.stringify(db.all(`SELECT * FROM ${name}`)).includes(token), name);
  }
  assert.deepEqual(stores.feeds.status(1), { on: true, created_at: NOW.toISOString() });
  assert.deepEqual(stores.feeds.status(2), { on: false, created_at: null });
}));

test('issue twice rotates: the old token no longer finds the member, the new one does', () => withLedger(({ stores, root, ctx }) => {
  const first = stores.feeds.issue(ctx(1));
  const second = stores.feeds.issue(ctx(1));
  assert.equal(second.created, false);
  assert.notEqual(first.token, second.token);
  assert.equal(root.feeds.lookup(first.token), null);
  assert.deepEqual(root.feeds.lookup(second.token), { household: 1, member: 1, short: 'LU' });
  assert.deepEqual(stores.feeds.revoke(ctx(1)), { removed: true });
  assert.equal(root.feeds.lookup(second.token), null);
}));

test('revoke removes the link, and a second call is fine and writes no history', () => withLedger(({ stores, db, ctx }) => {
  assert.deepEqual(stores.feeds.revoke(ctx(1)), { removed: false }, 'nothing to remove at first');
  assert.equal(db.get("SELECT COUNT(*) AS n FROM op WHERE entity = 'feed'").n, 0);
  stores.feeds.issue(ctx(1));
  assert.deepEqual(stores.feeds.revoke(ctx(1)), { removed: true });
  assert.deepEqual(stores.feeds.revoke(ctx(1)), { removed: false });
  assert.deepEqual(stores.feeds.status(1), { on: false, created_at: null });
  assert.deepEqual(db.all("SELECT entity_id, action FROM op WHERE entity = 'feed' ORDER BY id"), [{ entity_id: 1, action: 'create' }, { entity_id: 1, action: 'remove' }]);
}));

test('each member has a link of their own, and a lookup names the household and the short code', () => withLedger(({ stores, root, ctx }) => {
  const luca = stores.feeds.issue(ctx(1));
  const mara = stores.feeds.issue(ctx(2));
  assert.deepEqual(root.feeds.lookup(luca.token), { household: 1, member: 1, short: 'LU' });
  assert.deepEqual(root.feeds.lookup(mara.token), { household: 1, member: 2, short: 'MA' });
}));

test('an inactive member is not found, and a reactivated one is again, with the same link', () => withLedger(({ stores, root, ctx }) => {
  const { token } = stores.feeds.issue(ctx(2));
  stores.members.setActive(2, { active: false, version: 1 }, ctx(1));
  assert.equal(root.feeds.lookup(token), null);
  stores.members.setActive(2, { active: true, version: 2 }, ctx(1));
  assert.deepEqual(root.feeds.lookup(token), { household: 1, member: 2, short: 'MA' });
}));

test('a token of the wrong length or alphabet returns null without a query, and a wrong one never throws', () => {
  let queries = 0;
  const lookup = createFeedLookup({ get: () => { queries += 1; return undefined; } }).lookup;
  const good = 'a'.repeat(43);
  for (const bad of ['', 'a'.repeat(42), 'a'.repeat(44), `${'a'.repeat(42)}=`, `${'a'.repeat(42)}+`, `${'a'.repeat(42)}/`, `${'a'.repeat(42)}.`, ` ${'a'.repeat(42)}`, `${'a'.repeat(42)}\n`, 'ä'.repeat(43), undefined, null, 5, {}, ['a'.repeat(43)]]) {
    assert.equal(lookup(bad), null);
  }
  assert.equal(queries, 0);
  assert.equal(lookup(good), null);
  assert.equal(queries, 1, 'a well-formed token is looked up once');
  assert.equal(lookup(`${'a'.repeat(41)}_-`), null);
  assert.equal(queries, 2);
});

test('the history rows of a link hold no token and no hash', () => withLedger(({ stores, db, ctx }) => {
  const { token } = stores.feeds.issue(ctx(1));
  const rotated = stores.feeds.issue(ctx(1));
  stores.feeds.revoke(ctx(1));
  const rows = db.all("SELECT * FROM op WHERE entity = 'feed' ORDER BY id");
  assert.deepEqual(rows.map(r => [r.action, r.member_id, r.entity_id, r.before, r.after]), [['create', 1, 1, null, null], ['rotate', 1, 1, null, null], ['remove', 1, 1, null, null]]);
  const text = JSON.stringify(rows);
  for (const secret of [token, rotated.token, sha(token), sha(rotated.token)]) assert.ok(!text.includes(secret));
}));

test('the injected random source is used, 32 bytes of it', () => withLedger(({ db, ctx }) => {
  const asked = [];
  const stores = createStores(db, { randomBytes: n => { asked.push(n); return Buffer.alloc(n, 255); } }).forHousehold(1);
  const { token } = stores.feeds.issue(ctx(1));
  assert.deepEqual(asked, [32]);
  assert.equal(token, `${'_'.repeat(42)}8`);
  assert.equal(db.get('SELECT token_hash FROM cal_feed').token_hash, sha(token));
  // A source that repeats itself is a rotation to the same link, not an error.
  assert.equal(stores.feeds.issue(ctx(1)).created, false);
}));

test('a feed needs a member of this household as the actor, and never the system', () => withLedger(({ stores, ctx }) => {
  assert.ok(thrown(() => stores.feeds.issue({ by: null, now: NOW })) instanceof TypeError);
  assert.ok(thrown(() => stores.feeds.revoke({ by: null, now: NOW })) instanceof TypeError);
  assert.ok(thrown(() => stores.feeds.issue(ctx(77))) instanceof TypeError);
  assert.ok(thrown(() => stores.feeds.issue({ by: 1 })) instanceof TypeError);
}));

test('a link of household 1 is no link of household 2, and a member of 2 cannot issue one in 1', () => withLedger(({ stores, root, ctx }) => {
  const { household, member } = root.access.createHousehold({ email: 'nora@example.com', household: 'Example_Other', name: 'Nora', short: 'NO', language: 'de' }, NOW);
  const other = root.forHousehold(household);
  const mine = stores.feeds.issue(ctx(1));
  const theirs = other.feeds.issue({ by: member, now: NOW });
  assert.equal(root.feeds.lookup(mine.token).household, 1);
  assert.equal(root.feeds.lookup(theirs.token).household, household);
  assert.deepEqual(other.feeds.status(1), { on: false, created_at: null }, 'a member id of another household has no link here');
  assert.ok(thrown(() => stores.feeds.issue({ by: member, now: NOW })) instanceof TypeError);
  assert.equal(other.feeds.removeForMember(1), 0, 'and removes nothing of the other household');
  assert.equal(stores.feeds.status(1).on, true);
}));

test('removeForMember removes the link without a history row and says how many rows went', () => withLedger(({ stores, db, ctx }) => {
  stores.feeds.issue(ctx(2));
  const ops = db.get('SELECT COUNT(*) AS n FROM op').n;
  assert.equal(stores.feeds.removeForMember(2), 1);
  assert.equal(stores.feeds.removeForMember(2), 0);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM op').n, ops);
}));

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConflictError, ForbiddenError, NotFoundError, StaleError, ValidationError } from '../src/store/errors.mjs';
import { NOW, thrown, withLedger } from './fixtures/ledger.mjs';

const refusal = (fn, Class, key) => {
  const err = thrown(fn);
  assert.ok(err instanceof Class, `expected ${Class.name}, got ${err}`);
  if (key !== undefined) assert.equal(err.key, key);
  return err;
};
const invitation = (over = {}) => ({ email: 'noah@example.com', name: 'Noah', short: 'no', language: 'en', ...over });
const signIn = (db, member, email, household = 1) => db.run('INSERT INTO member_email (household_id, email, member_id) VALUES (?, ?, ?)', household, email, member);
const signIns = (stores, ctx, id) => stores.members.adminList(ctx(1)).find(m => m.id === id).signIns;

test('every administrator-only function is a ForbiddenError for a member, and writes nothing', () => withLedger(({ stores, db, ctx }) => {
  const before = JSON.stringify(['op', 'member', 'member_email'].map(table => db.get(`SELECT COUNT(*) AS n FROM ${table}`).n));
  const asMara = ctx(2);
  const calls = {
    adminList: () => stores.members.adminList(asMara),
    add: () => stores.members.add({ name: 'Noah', short: 'NO', language: 'en' }, asMara),
    invite: () => stores.members.invite(invitation(), asMara),
    attach: () => stores.members.attach(2, 'x@example.com', asMara),
    detach: () => stores.members.detach(1, asMara),
    updateOther: () => stores.members.update(1, { name: 'Luca B', short: 'LB', language: 'de', version: 1 }, asMara),
    setRole: () => stores.members.setRole(2, { role: 'admin', version: 1 }, asMara),
    setActive: () => stores.members.setActive(1, { active: false, version: 1 }, asMara),
    remove: () => stores.members.remove(1, asMara),
    rename: () => stores.household.rename('Example_X', asMara),
  };
  for (const [name, call] of Object.entries(calls)) assert.throws(call, ForbiddenError, name);
  assert.equal(new ForbiddenError().key, 'error.forbidden');
  assert.equal(JSON.stringify(['op', 'member', 'member_email'].map(table => db.get(`SELECT COUNT(*) AS n FROM ${table}`).n)), before);
  // A deactivated administrator is none either.
  db.run('UPDATE member SET active = 0 WHERE id = 1');
  assert.throws(() => stores.members.add({ name: 'Noah', short: 'NO', language: 'en' }, ctx(1)), ForbiddenError);
  // The system has no seat in the household and cannot administer it.
  assert.throws(() => stores.members.invite(invitation(), ctx(null)), ForbiddenError);
}));

test('adminList returns the addresses, list and get do not', () => withLedger(({ stores, db, ctx }) => {
  signIn(db, 1, 'luca@example.com');
  signIn(db, 2, 'mara@example.com');
  signIn(db, 2, 'mara.private@example.com');
  const list = stores.members.adminList(ctx(1));
  assert.deepEqual(list.map(m => [m.id, m.role, m.signIns.map(s => s.address)]), [
    [1, 'admin', ['luca@example.com']],
    [2, 'member', ['mara@example.com', 'mara.private@example.com']],
  ]);
  assert.ok(list[1].signIns.every(s => Number.isInteger(s.id)));
  assert.ok(list.every(m => m.version === 1 && m.active === 1 && !('addresses' in m)));
  assert.doesNotMatch(JSON.stringify(stores.members.list()), /@/);
  assert.doesNotMatch(JSON.stringify(stores.members.get(2)), /@/);
}));

test('invite makes the member and the address together, and refuses a taken address, short code, name and a bad role', () => withLedger(({ stores, db, ctx }) => {
  const invited = stores.members.invite(invitation({ email: ' Noah@Example.COM ' }), ctx(1));
  assert.deepEqual(invited, { id: 3, name: 'Noah', short: 'NO', language: 'en', active: 1, role: 'member', version: 1, addresses: 1, moved_in: null, moved_out: null, picture: null });
  assert.equal(stores.members.findByEmail('noah@example.com').id, 3);
  assert.equal(stores.members.invite(invitation({ email: 'lea@example.com', name: 'Lea', short: 'le', role: 'admin' }), ctx(1)).role, 'admin');
  const op = db.get("SELECT * FROM op WHERE action = 'invite' ORDER BY id LIMIT 1");
  assert.deepEqual([op.member_id, op.entity_id, op.before], [1, 3, null]);
  assert.deepEqual(JSON.parse(op.after), { name: 'Noah', short: 'NO', language: 'en', active: 1, role: 'member', moved_in: null, moved_out: null });
  assert.equal(refusal(() => stores.members.invite(invitation({ name: 'Jan', short: 'JA' }), ctx(1)), ConflictError, 'error.member_exists').field, 'email');
  assert.equal(refusal(() => stores.members.invite(invitation({ email: 'x@example.com', short: 'lu' }), ctx(1)), ConflictError, 'error.short_taken').field, 'short');
  assert.equal(refusal(() => stores.members.invite(invitation({ email: 'x@example.com', name: 'mara', short: 'ZZ' }), ctx(1)), ConflictError, 'error.name_taken').field, 'name');
  assert.equal(refusal(() => stores.members.invite(invitation({ email: 'x@example.com', name: 'Jan', short: 'JA', role: 'owner' }), ctx(1)), ValidationError, 'error.member.role').field, 'role');
  for (const email of ['', 'nope', 'a@b', 5, null, undefined, ['a@example.com']]) {
    assert.equal(refusal(() => stores.members.invite(invitation({ email, name: 'Jan', short: 'JA' }), ctx(1)), ValidationError, 'error.member.email').field, 'email');
  }
  refusal(() => stores.members.invite(invitation({ email: 'x@example.com', name: '', short: 'JA' }), ctx(1)), ValidationError, 'error.name');
  assert.equal(stores.members.count(), 4, 'refusals invited nobody');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_email').n, 2);
  // An inactive member still holds their address in this household.
  db.run('UPDATE member SET active = 0 WHERE id = 3');
  refusal(() => stores.members.invite(invitation({ name: 'Jan', short: 'JA' }), ctx(1)), ConflictError, 'error.member_exists');
}));

test('the same address in another household is no conflict, and says nothing of it', () => withLedger(({ stores, root, ctx }) => {
  root.access.createHousehold({ email: 'noah@example.com', household: 'Example_Other', name: 'Noah', short: 'no', language: 'en' }, NOW);
  const invited = stores.members.invite(invitation(), ctx(1));
  assert.equal(invited.addresses, 1);
  assert.deepEqual(root.access.memberships('noah@example.com').map(m => m.household), [1, 2]);
}));

test('attach adds a second address to an active member, and refuses a taken one, a bad one and a member who is not there', () => withLedger(({ stores, db, ctx }) => {
  signIn(db, 2, 'mara@example.com');
  const answer = stores.members.attach(2, 'Mara.Private@example.com', ctx(1));
  assert.equal(answer.member, 2);
  assert.ok(Number.isInteger(answer.id));
  assert.equal(stores.members.get(2).addresses, 2);
  assert.equal(stores.members.findByEmail('mara.private@example.com').id, 2);
  assert.equal(refusal(() => stores.members.attach(1, 'MARA@example.com', ctx(1)), ConflictError, 'error.member_exists').field, 'email');
  refusal(() => stores.members.attach(1, 'nope', ctx(1)), ValidationError, 'error.member.email');
  refusal(() => stores.members.attach(1, 5, ctx(1)), ValidationError, 'error.member.email');
  refusal(() => stores.members.attach(99, 'x@example.com', ctx(1)), NotFoundError);
  refusal(() => stores.members.attach('2', 'x@example.com', ctx(1)), NotFoundError);
  db.run('UPDATE member SET active = 0 WHERE id = 2');
  refusal(() => stores.members.attach(2, 'x@example.com', ctx(1)), NotFoundError);
  const op = db.get("SELECT * FROM op WHERE action = 'attach'");
  assert.deepEqual([op.member_id, op.entity_id], [1, 2]);
}));

test('detach deletes an address by its id; an administrator keeps their last one, and the household keeps an administrator who can sign in', () => withLedger(({ stores, db, ctx }) => {
  signIn(db, 1, 'luca@example.com');
  signIn(db, 2, 'mara@example.com');
  const [mara] = signIns(stores, ctx, 2);
  const [luca] = signIns(stores, ctx, 1);
  // Mara's address goes; she stays and can get one again.
  assert.deepEqual(stores.members.detach(mara.id, ctx(1)), { id: mara.id, member: 2 });
  assert.equal(stores.members.get(2).addresses, 0);
  refusal(() => stores.members.detach(mara.id, ctx(1)), NotFoundError);
  refusal(() => stores.members.detach(9999, ctx(1)), NotFoundError);
  // Luca's last address: the actor locks themselves out.
  const self = refusal(() => stores.members.detach(luca.id, ctx(1)), ConflictError, 'error.member.self');
  assert.equal(self.field, 'member');
  // With a second one it is allowed.
  stores.members.attach(1, 'luca.private@example.com', ctx(1));
  assert.doesNotThrow(() => stores.members.detach(luca.id, ctx(1)));
  assert.equal(stores.members.get(1).addresses, 1);
  // A second administrator who signs in lets the first one go; the last one is not removed by another.
  stores.members.attach(2, 'mara@example.com', ctx(1));
  stores.members.setRole(2, { role: 'admin', version: 1 }, ctx(1));
  const [lucaLast] = signIns(stores, ctx, 1);
  assert.doesNotThrow(() => stores.members.detach(lucaLast.id, ctx(2)), 'Luca loses his address by Mara, who stays an administrator with one');
  // Mara is the last who can sign in and has one address: she cannot take it away from herself.
  const last = signIns(stores, ctx, 2)[0];
  refusal(() => stores.members.detach(last.id, ctx(2)), ConflictError, 'error.member.self');
  const op = db.get("SELECT * FROM op WHERE action = 'detach' ORDER BY id LIMIT 1");
  assert.deepEqual([op.member_id, op.entity_id], [1, 2]);
}));

test('detach: the last address of the last administrator who can sign in stays, when another administrator without one acts', () => withLedger(({ stores, db, ctx }) => {
  signIn(db, 1, 'luca@example.com');
  // Mara is an administrator without a sign-in, so she can act in a test but the household would be left with nobody who can sign in.
  stores.members.setRole(2, { role: 'admin', version: 1 }, ctx(1));
  const [luca] = signIns(stores, ctx, 1);
  assert.equal(refusal(() => stores.members.detach(luca.id, ctx(2)), ConflictError, 'error.admin.last').field, 'member');
  assert.equal(stores.members.get(1).addresses, 1, 'nothing was deleted');
}));

test('update of another person needs an administrator; of oneself it does not', () => withLedger(({ stores, ctx }) => {
  assert.equal(stores.members.update(2, { name: 'Mara B', short: 'MB', language: 'en', version: 1 }, ctx(2)).name, 'Mara B');
  assert.equal(stores.members.update(2, { name: 'Mara C', short: 'MC', language: 'en', version: 2 }, ctx(1)).name, 'Mara C', 'an administrator edits anybody');
  assert.throws(() => stores.members.update(1, { name: 'Luca B', short: 'LB', language: 'de', version: 1 }, ctx(2)), ForbiddenError);
  assert.equal(stores.members.get(1).name, 'Luca');
  // Nobody changes role or active through update.
  stores.members.update(2, { name: 'Mara C', short: 'MC', language: 'en', version: 3, role: 'admin', active: 0 }, ctx(2));
  assert.deepEqual([stores.members.get(2).role, stores.members.get(2).active], ['member', 1]);
}));

test('setRole: stale version, bad role, the last administrator who can sign in, and a demotion that leaves another one', () => withLedger(({ stores, db, ctx }) => {
  signIn(db, 1, 'luca@example.com');
  const promoted = stores.members.setRole(2, { role: 'admin', version: 1 }, ctx(1));
  assert.deepEqual([promoted.role, promoted.version], ['admin', 2]);
  const op = db.get("SELECT * FROM op WHERE action = 'role'");
  assert.deepEqual([op.entity_id, JSON.parse(op.before).role, JSON.parse(op.after).role], [2, 'member', 'admin']);
  const stale = refusal(() => stores.members.setRole(2, { role: 'member', version: 1 }, ctx(1)), StaleError, 'error.version.stale');
  assert.equal(stale.current, 2);
  for (const role of ['owner', '', undefined, null, 5]) refusal(() => stores.members.setRole(2, { role, version: 2 }, ctx(1)), ValidationError, 'error.member.role');
  refusal(() => stores.members.setRole(2, { role: 'member' }, ctx(1)), ValidationError, 'error.version.missing');
  refusal(() => stores.members.setRole(99, { role: 'member', version: 1 }, ctx(1)), NotFoundError);
  // Mara has no sign-in, so Luca is the last administrator who can sign in: he cannot demote himself.
  assert.equal(refusal(() => stores.members.setRole(1, { role: 'member', version: 1 }, ctx(1)), ConflictError, 'error.admin.last').field, 'member');
  assert.equal(stores.members.get(1).role, 'admin');
  // With a second administrator who signs in, Luca may demote himself.
  signIn(db, 2, 'mara@example.com');
  assert.equal(stores.members.setRole(1, { role: 'member', version: 1 }, ctx(1)).role, 'member');
  // Mara is now the last one and cannot demote herself.
  refusal(() => stores.members.setRole(2, { role: 'member', version: 2 }, ctx(2)), ConflictError, 'error.admin.last');
}));

test('setActive: never oneself, never the last administrator who can sign in; reactivating restores the sign-in', () => withLedger(({ stores, db, ctx }) => {
  signIn(db, 1, 'luca@example.com');
  signIn(db, 2, 'mara@example.com');
  refusal(() => stores.members.setActive(1, { active: false, version: 1 }, ctx(1)), ConflictError, 'error.member.self');
  const off = stores.members.setActive(2, { active: false, version: 1 }, ctx(1));
  assert.deepEqual([off.active, off.version, off.addresses], [0, 2, 1], 'the address stays');
  assert.equal(stores.members.findByEmail('mara@example.com').active, 0);
  refusal(() => stores.members.setActive(2, { active: false, version: 1 }, ctx(1)), StaleError, 'error.version.stale');
  const on = stores.members.setActive(2, { active: true, version: 2 }, ctx(1));
  assert.deepEqual([on.active, on.version], [1, 3]);
  const ops = db.all("SELECT * FROM op WHERE action = 'active' ORDER BY id").map(op => [JSON.parse(op.before).active, JSON.parse(op.after).active]);
  assert.deepEqual(ops, [[1, 0], [0, 1]]);
  // The last administrator who signs in cannot be switched off by another administrator without a sign-in either.
  db.run("UPDATE member SET role = 'admin' WHERE id = 2");
  db.run('DELETE FROM member_email WHERE member_id = 2');
  refusal(() => stores.members.setActive(1, { active: false, version: 1 }, ctx(2)), ConflictError, 'error.admin.last');
  assert.throws(() => stores.members.setActive(1, { active: 'no', version: 1 }, ctx(2)), TypeError, 'the route reads a boolean');
  refusal(() => stores.members.setActive(99, { active: false, version: 1 }, ctx(1)), NotFoundError);
}));

test('the history of every administrator function holds no address', () => withLedger(({ stores, db, ctx }) => {
  signIn(db, 1, 'luca@example.com');
  const sentinel = 'mara@example.com';
  const invited = stores.members.invite(invitation({ email: sentinel }), ctx(1));
  const second = stores.members.attach(invited.id, 'mara.second@example.com', ctx(1));
  stores.members.detach(second.id, ctx(1));
  stores.members.setRole(invited.id, { role: 'admin', version: 1 }, ctx(1));
  stores.members.setActive(invited.id, { active: false, version: 2 }, ctx(1));
  stores.household.rename('Example_Flat', ctx(1));
  assert.ok(db.all('SELECT * FROM op').length >= 7);
  const everything = JSON.stringify(db.all('SELECT * FROM op'));
  for (const fragment of ['@', 'example.com', 'mara', 'luca@']) assert.ok(!everything.includes(fragment), fragment);
}));

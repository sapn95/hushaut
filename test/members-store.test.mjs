import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as errors from '../src/store/errors.mjs';
import * as legacy from '../src/store/members.mjs';
import { ConflictError, NotFoundError, StaleError, ValidationError } from '../src/store/errors.mjs';
import { NOW, ctxOf, thrown, withLedger } from './fixtures/ledger.mjs';

const refusal = (fn, Class, key) => {
  const err = thrown(fn);
  assert.ok(err instanceof Class, `expected ${Class.name}, got ${err}`);
  if (key !== undefined) assert.equal(err.key, key);
  return err;
};
const person = (over = {}) => ({ name: 'Noah', short: 'no', language: 'en', ...over });

test('the members store keeps the class and the keys of 0.1.1: ConflictError(field) stands for the two texts it stood for', () => {
  assert.equal(legacy.ConflictError, errors.ConflictError);
  assert.equal(new ConflictError('email').key, 'error.member_exists');
  assert.equal(new ConflictError('short').key, 'error.short_taken');
  assert.equal(new ConflictError('email').field, 'email');
  assert.equal(new ConflictError('member', 'error.member.has_bookings').key, 'error.member.has_bookings');
  assert.throws(() => new ConflictError('nothing'), TypeError, 'a conflict without a text would reach a person as nothing');
});

test('list and get: the member with a version and the number of addresses, never an address', () => withLedger(({ stores }) => {
  stores.members.create({ email: 'noah@example.com', name: 'Noah', short: 'NO', language: 'en' }, NOW);
  stores.members.addEmail(3, 'noah.private@example.com');
  assert.deepEqual(stores.members.list(), [
    { id: 1, name: 'Luca', short: 'LU', language: 'de', active: 1, version: 1, addresses: 0 },
    { id: 2, name: 'Mara', short: 'MA', language: 'de', active: 1, version: 1, addresses: 0 },
    { id: 3, name: 'Noah', short: 'NO', language: 'en', active: 1, version: 1, addresses: 2 },
  ]);
  assert.deepEqual(stores.members.get(3), stores.members.list()[2]);
  assert.doesNotMatch(JSON.stringify(stores.members.list()), /@|example\.com/);
  for (const id of [99, 0, -1, 1.5, '1', null, undefined]) refusal(() => stores.members.get(id), NotFoundError);
}));

test('list is ordered by id, not by name', () => withLedger(({ stores, ctx }) => {
  // Anna sorts before Luca and Mara by name but comes last by id.
  stores.members.add(person({ name: 'Anna', short: 'AN' }), ctx(1));
  assert.deepEqual(stores.members.list().map(m => [m.id, m.name]), [[1, 'Luca'], [2, 'Mara'], [3, 'Anna']]);
}));

test('a write by somebody who is no member is a caller bug, and writes nothing', () => withLedger(({ stores, db, ctx, expense }) => {
  expense();
  const rows = () => JSON.stringify(['op', 'member', 'expense', 'settlement', 'carry'].map(table => db.get(`SELECT COUNT(*) AS n FROM ${table}`).n));
  const before = rows();
  const stranger = ctx(999);
  assert.throws(() => stores.members.add(person(), stranger), /member that exists/);
  assert.throws(() => stores.members.claim(1, 'luca@example.com', stranger), TypeError);
  assert.throws(() => stores.members.detach('luca@example.com', stranger), TypeError);
  assert.throws(() => stores.members.update(1, { name: 'Luca', short: 'LU', language: 'de', version: 1 }, stranger), TypeError);
  assert.throws(() => stores.members.remove(2, stranger), TypeError);
  assert.throws(() => stores.household.setStart({ start_month: '2026-12', balances: {} }, stranger), TypeError);
  assert.throws(() => expense({}, 999), TypeError);
  assert.throws(() => stores.expenses.update(1, { version: 1 }, stranger), TypeError);
  assert.throws(() => stores.expenses.remove(1, { version: 1 }, stranger), TypeError);
  assert.throws(() => stores.settlements.create({ from_member: 2, to_member: 1, amount: 1, day: '2026-12-05', way: 'cash' }, stranger), TypeError);
  assert.throws(() => stores.settlements.update(1, { version: 1 }, stranger), TypeError);
  assert.throws(() => stores.settlements.remove(1, { version: 1 }, stranger), TypeError);
  assert.equal(rows(), before);
  // The system (null) and a real member are fine.
  assert.equal(stores.members.add(person(), ctx(null)).id, 3);
}));

test('add makes a person without an address, validates like the welcome form, and writes the history', () => withLedger(({ stores, db, ctx }) => {
  const added = stores.members.add(person(), ctx(1));
  assert.deepEqual(added, { id: 3, name: 'Noah', short: 'NO', language: 'en', active: 1, version: 1, addresses: 0 });
  assert.equal(stores.members.findByEmail('noah@example.com'), undefined);
  const op = db.get("SELECT * FROM op WHERE entity = 'member' AND entity_id = 3");
  assert.deepEqual([op.member_id, op.action, op.before, op.at], [1, 'add', null, NOW.toISOString()]);
  assert.deepEqual(JSON.parse(op.after), { name: 'Noah', short: 'NO', language: 'en', active: 1 });
  const bad = [[{ name: '' }, 'name', 'error.name'], [{ short: 'X' }, 'short', 'error.short'], [{ language: 'fr' }, 'language', 'error.language']];
  for (const [over, field, key] of bad) {
    const err = refusal(() => stores.members.add(person(over), ctx(1)), ValidationError, key);
    assert.equal(err.field, field);
  }
  const taken = refusal(() => stores.members.add(person({ short: 'lu' }), ctx(1)), ConflictError, 'error.short_taken');
  assert.equal(taken.field, 'short');
  assert.equal(stores.members.count(), 3, 'a refusal adds nobody');
  assert.throws(() => stores.members.add(person({ short: 'ZZ' }), { by: 1 }), TypeError, 'a write needs now');
  assert.throws(() => stores.members.add(person({ short: 'ZZ' }), { by: 0, now: NOW }), TypeError);
  assert.throws(() => stores.members.add(person({ short: 'ZZ' })), TypeError);
}));

test('claim binds an address to an active member without one, and writes no address into the history', () => withLedger(({ stores, db, ctx }) => {
  const claimed = stores.members.claim(2, ' Mara@Example.COM ', ctx(2));
  assert.equal(claimed.addresses, 1);
  assert.equal(stores.members.findByEmail('mara@example.com').id, 2);
  const ops = db.all("SELECT * FROM op WHERE action = 'claim' ORDER BY id");
  assert.equal(ops.length, 1);
  assert.ok(ops.every(op => op.member_id === 2 && op.entity === 'member' && op.entity_id === 2));
  assert.doesNotMatch(JSON.stringify(db.all('SELECT * FROM op')), /@|example\.com/);
}));

test('claim: a person who has a sign-in cannot be claimed by another address, and nothing is written', () => withLedger(({ stores, db, ctx }) => {
  stores.members.claim(2, 'mara@example.com', ctx(2));
  const ops = db.get('SELECT COUNT(*) AS n FROM op').n;
  const err = refusal(() => stores.members.claim(2, 'luca@example.com', ctx(1)), ConflictError, 'error.member.claimed');
  // Not `email`: the welcome page takes that field for "this sign-in is in already" and walks on.
  assert.equal(err.field, 'member');
  assert.equal(stores.members.findByEmail('luca@example.com'), undefined);
  assert.equal(stores.members.get(2).addresses, 1);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM op').n, ops);
  // The same address again is the repeat of a claim that went through.
  assert.equal(refusal(() => stores.members.claim(2, 'MARA@example.com', ctx(2)), ConflictError, 'error.member_exists').field, 'email');
  // Once the sign-in is detached, the person can be claimed again.
  stores.members.detach('mara@example.com', ctx(2));
  assert.equal(stores.members.claim(2, 'luca@example.com', ctx(1)).addresses, 1);
}));

test('claim: an address that has a member is a conflict on email, and a person who is not there is not found', () => withLedger(({ stores, db, ctx }) => {
  stores.members.claim(1, 'luca@example.com', ctx(1));
  const err = refusal(() => stores.members.claim(2, 'LUCA@example.com', ctx(2)), ConflictError, 'error.member_exists');
  assert.equal(err.field, 'email');
  refusal(() => stores.members.claim(99, 'x@example.com', ctx(1)), NotFoundError);
  refusal(() => stores.members.claim('2', 'x@example.com', ctx(1)), NotFoundError);
  db.run('UPDATE member SET active = 0 WHERE id = 2');
  refusal(() => stores.members.claim(2, 'mara@example.com', ctx(1)), NotFoundError);
  assert.equal(stores.members.findByEmail('mara@example.com'), undefined);
  for (const bad of ['', 'no-at-sign', 'a@b@c', 'a b@example.com', `${'x'.repeat(250)}@example.com`, undefined, 'a@b', 'a@b.', 'a@.com', ['a', 'b..com'].join('@'), null, 5, ['a@example.com'], { toString: () => 'a@example.com' }]) {
    refusal(() => stores.members.claim(1, bad, ctx(1)), ValidationError, 'error.member.email');
  }
}));

test('a name is free once: another member has it in any case and in any composition, in add, create and update', () => withLedger(({ stores, db, ctx }) => {
  const taken = fn => refusal(fn, ConflictError, 'error.name_taken').field;
  assert.equal(taken(() => stores.members.add(person({ name: 'LUCA', short: 'ZZ' }), ctx(1))), 'name');
  assert.equal(taken(() => stores.members.add(person({ name: ' mara ', short: 'ZZ' }), ctx(1))), 'name');
  assert.equal(taken(() => stores.members.create({ email: 'x@example.com', name: 'luca', short: 'ZZ', language: 'de' }, NOW)), 'name');
  assert.equal(stores.members.findByEmail('x@example.com'), undefined, 'a refused sign-up writes nothing');
  // An e with a combining diaeresis is the same name as the composed letter.
  stores.members.add(person({ name: 'Zo\u00eb', short: 'ZO' }), ctx(1));
  assert.equal(taken(() => stores.members.add(person({ name: 'ZOE\u0308', short: 'ZP' }), ctx(1))), 'name');
  // A name stored in decomposed form by an older version is compared composed as well.
  db.run('UPDATE member SET name = ? WHERE id = 3', 'Zoe\u0308');
  assert.equal(taken(() => stores.members.add(person({ name: 'ZO\u00cb', short: 'ZQ' }), ctx(1))), 'name');
  // Renaming onto somebody else is refused; keeping one's own name, in another case, is not.
  assert.equal(taken(() => stores.members.update(2, { name: 'luca', short: 'MA', language: 'de', version: 1 }, ctx(2))), 'name');
  assert.equal(stores.members.update(2, { name: 'MARA', short: 'MA', language: 'de', version: 1 }, ctx(2)).name, 'MARA');
  // An inactive person still shows in the history, so their name is not free either.
  db.run('UPDATE member SET active = 0 WHERE id = 1');
  assert.equal(taken(() => stores.members.add(person({ name: 'Luca', short: 'ZZ' }), ctx(2))), 'name');
  assert.equal(stores.members.count(), 3);
}));

test('detach removes the address, keeps the member, and the member can be claimed again', () => withLedger(({ stores, db, ctx }) => {
  stores.members.claim(2, 'mara@example.com', ctx(2));
  const after = stores.members.detach('MARA@example.com', ctx(2));
  assert.deepEqual([after.id, after.addresses, after.name], [2, 0, 'Mara']);
  assert.equal(stores.members.findByEmail('mara@example.com'), undefined);
  assert.equal(stores.members.get(2).name, 'Mara');
  refusal(() => stores.members.detach('mara@example.com', ctx(2)), NotFoundError);
  assert.equal(stores.members.claim(2, 'mara@example.com', ctx(1)).addresses, 1, 'claimed again, by somebody else');
  assert.deepEqual(db.all("SELECT action, member_id FROM op WHERE entity_id = 2 AND action IN ('claim', 'detach') ORDER BY id").map(r => [r.action, r.member_id]), [['claim', 2], ['detach', 2], ['claim', 1]]);
}));

test('update: a version, a stale version, a taken short code, and the history with before and after', () => withLedger(({ stores, db, ctx }) => {
  const mara = stores.members.get(2);
  const changed = stores.members.update(2, { name: 'Mara B', short: 'mb', language: 'en', version: mara.version }, ctx(2));
  assert.deepEqual(changed, { id: 2, name: 'Mara B', short: 'MB', language: 'en', active: 1, version: 2, addresses: 0 });
  const op = db.get("SELECT * FROM op WHERE action = 'update'");
  assert.deepEqual(JSON.parse(op.before), { name: 'Mara', short: 'MA', language: 'de', active: 1 });
  assert.deepEqual(JSON.parse(op.after), { name: 'Mara B', short: 'MB', language: 'en', active: 1 });
  assert.equal(op.member_id, 2);
  // The stale version names the current one.
  const stale = refusal(() => stores.members.update(2, { name: 'Mara C', short: 'MC', language: 'en', version: 1 }, ctx(2)), StaleError, 'error.version.stale');
  assert.equal(stale.current, 2);
  assert.equal(stale.field, 'version');
  // The version is required, whole and positive.
  for (const version of [undefined, null, '2', 0, -1, 1.5]) refusal(() => stores.members.update(2, { name: 'x', short: 'MC', language: 'en', version }, ctx(2)), ValidationError, 'error.version.missing');
  refusal(() => stores.members.update(2, undefined, ctx(2)), ValidationError, 'error.version.missing');
  // Taking the short code of somebody else is a conflict, keeping one's own is not.
  refusal(() => stores.members.update(2, { name: 'Mara B', short: 'LU', language: 'en', version: 2 }, ctx(2)), ConflictError, 'error.short_taken');
  assert.equal(stores.members.update(2, { name: 'Mara B', short: 'MB', language: 'de', version: 2 }, ctx(2)).version, 3);
  refusal(() => stores.members.update(2, { name: '', short: 'MB', language: 'de', version: 3 }, ctx(2)), ValidationError, 'error.name');
  refusal(() => stores.members.update(99, { name: 'x', short: 'XX', language: 'de', version: 1 }, ctx(2)), NotFoundError);
  assert.equal(stores.members.get(2).version, 3, 'refusals did not move the version');
}));

test('remove: a person with a share, a settlement, a carry row, an expense or an act in the history stays', () => withLedger(({ stores, ctx, expense, settlement }) => {
  const refuse = id => refusal(() => stores.members.remove(id, ctx(1)), ConflictError, 'error.member.has_bookings');
  // Luca (1) is in the shares and paid.
  expense();
  refuse(1);
  refuse(2);
  // Noah (3): in the history only through a share of 0, which is still a share.
  stores.members.add(person(), ctx(1));
  expense({ split: { mode: 'percent', members: [1, 3], percent: { 1: 100, 3: 0 } } });
  refuse(3);
  // Lea (4): only as the receiver of a settlement.
  stores.members.add(person({ name: 'Lea', short: 'LE' }), ctx(1));
  settlement({ from_member: 2, to_member: 4 });
  refuse(4);
  // Jan (5): only as the payer of a settlement.
  stores.members.add(person({ name: 'Jan', short: 'JA' }), ctx(1));
  settlement({ from_member: 5, to_member: 1 });
  refuse(5);
  // Ida (6): only a carry row.
  stores.members.add(person({ name: 'Ida', short: 'ID' }), ctx(1));
  stores.household.setStart({ start_month: '2026-12', balances: { 1: -100, 6: 100 } }, ctx(1));
  refuse(6);
}));

test('remove: each single reference keeps a person, shown with rows that carry no history row of their own', () => withLedger(({ stores, db, ctx }) => {
  stores.members.add(person(), ctx(1));
  const row = (paidBy, createdBy) => db.run(
    "INSERT INTO expense (amount, purpose, day, category, paid_by, split, created_by, created_at) VALUES (100, 'x', '2026-12-04', 'other', ?, '{}', ?, 't')", paidBy, createdBy,
  );
  const pay = (from, to, createdBy) => db.run(
    "INSERT INTO settlement (from_member, to_member, amount, day, way, created_by, created_at) VALUES (?, ?, 100, '2026-12-04', 'cash', ?, 't')", from, to, createdBy,
  );
  const variants = [
    ['an expense they paid', () => row(3, 1), () => db.run('DELETE FROM expense')],
    ['an expense they entered', () => row(1, 3), () => db.run('DELETE FROM expense')],
    ['a settlement they paid', () => pay(3, 1, 1), () => db.run('DELETE FROM settlement')],
    ['a settlement they received', () => pay(1, 3, 1), () => db.run('DELETE FROM settlement')],
    ['a settlement they entered', () => pay(1, 2, 3), () => db.run('DELETE FROM settlement')],
    ['a share', () => { const { lastInsertRowid } = row(1, 1); db.run('INSERT INTO share (expense_id, member_id, amount) VALUES (?, 3, 0)', lastInsertRowid); }, () => { db.run('DELETE FROM share'); db.run('DELETE FROM expense'); }],
    ['a carry row', () => db.run("INSERT INTO carry (month, member_id, amount, source) VALUES ('2026-12', 3, 5, 'start')"), () => db.run('DELETE FROM carry')],
  ];
  for (const [what, plant, clear] of variants) {
    plant();
    refusal(() => stores.members.remove(3, ctx(1)), ConflictError, 'error.member.has_bookings');
    assert.equal(stores.members.get(3).name, 'Noah', `${what} keeps them`);
    clear();
  }
  assert.deepEqual(stores.members.remove(3, ctx(1)), { id: 3 }, 'with every row gone they can go');
}));

test('remove: an act in the history about anything but themselves keeps a person', () => withLedger(({ stores, ctx }) => {
  stores.members.add(person(), ctx(1));
  // Noah claims Mara's seat: a history row by Noah about somebody else.
  stores.members.claim(2, 'mara@example.com', ctx(3));
  refusal(() => stores.members.remove(3, ctx(1)), ConflictError, 'error.member.has_bookings');
  // A start balance entered by Noah is such a row as well, even if it names nobody.
  stores.members.detach('mara@example.com', ctx(1));
  stores.household.setStart({ start_month: '2026-12', balances: {} }, ctx(3));
  refusal(() => stores.members.remove(3, ctx(1)), ConflictError, 'error.member.has_bookings');
}));

test('remove: a person with a sign-in is refused, and detaching it first lets them go', () => withLedger(({ stores, db, ctx }) => {
  stores.members.create({ email: 'noah@example.com', name: 'Noah', short: 'NO', language: 'en' }, NOW);
  const ops = db.get('SELECT COUNT(*) AS n FROM op').n;
  const err = refusal(() => stores.members.remove(3, ctx(1)), ConflictError, 'error.member.has_sign_in');
  assert.equal(err.field, 'member');
  assert.equal(stores.members.get(3).addresses, 1);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM op').n, ops, 'a refusal writes nothing');
  stores.members.detach('noah@example.com', ctx(3));
  assert.deepEqual(stores.members.remove(3, ctx(1)), { id: 3 });
}));

test('remove: a person who only has rows about themselves goes, and the history keeps the story', () => withLedger(({ stores, db, ctx }) => {
  // Noah signed himself up (a row by him about himself) and let go of his sign-in.
  stores.members.create({ email: 'noah@example.com', name: 'Noah', short: 'NO', language: 'en' }, NOW);
  stores.members.detach('noah@example.com', ctx(3));
  // Lea was added by Luca (a row by Luca about Lea) and claimed by herself, which is a row about herself.
  stores.members.add(person({ name: 'Lea', short: 'LE' }), ctx(1));
  stores.members.claim(4, 'lea@example.com', ctx(4));
  stores.members.update(4, { name: 'Lea B', short: 'LB', language: 'de', version: 1 }, ctx(4));
  stores.members.detach('lea@example.com', ctx(4));
  assert.deepEqual(stores.members.remove(3, ctx(1)), { id: 3 });
  assert.deepEqual(stores.members.remove(4, ctx(1)), { id: 4 });
  assert.deepEqual(stores.members.list().map(m => m.id), [1, 2]);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_email').n, 0);
  const removed = db.all("SELECT member_id, entity_id, before, after FROM op WHERE action = 'remove' ORDER BY id");
  assert.deepEqual(removed.map(r => [r.member_id, r.entity_id, r.after]), [[1, 3, null], [1, 4, null]]);
  assert.deepEqual(JSON.parse(removed[1].before), { name: 'Lea B', short: 'LB', language: 'de', active: 1 });
  assert.ok(db.get("SELECT 1 AS found FROM op WHERE action = 'create' AND entity_id = 3"), 'the old rows stay');
  refusal(() => stores.members.remove(3, ctx(1)), NotFoundError);
  refusal(() => stores.members.remove(99, ctx(1)), NotFoundError);
  // Luca, who now stands in the history as the one who removed them, is kept.
  refusal(() => stores.members.remove(1, ctx(2)), ConflictError, 'error.member.has_bookings');
  // The short code of a removed person is free again.
  assert.equal(stores.members.add(person({ short: 'no' }), ctx(1)).short, 'NO');
}));

test('the history of a member never holds an address, whatever the member does', () => withLedger(({ stores, db, ctx }) => {
  stores.members.create({ email: 'noah@example.com', name: 'Noah', short: 'NO', language: 'en' }, NOW);
  stores.members.claim(1, 'luca@example.com', ctx(1));
  stores.members.claim(2, 'mara@example.com', ctx(2));
  stores.members.detach('mara@example.com', ctx(2));
  stores.members.claim(2, 'mara.new@example.com', ctx(2));
  stores.members.update(1, { name: 'Luca B', short: 'LB', language: 'en', version: 1 }, ctx(1));
  stores.members.add(person({ name: 'Lea', short: 'LE' }), ctx(1));
  stores.members.remove(4, ctx(1));
  const everything = JSON.stringify(db.all('SELECT * FROM op'));
  for (const fragment of ['@', 'example.com', 'luca', 'mara.', 'noah@']) assert.ok(!everything.includes(fragment), fragment);
  assert.ok(db.all('SELECT * FROM op').length >= 8);
}));

test('the person who signs up is their own actor in the history', () => withLedger(({ stores, db }) => {
  const created = stores.members.create({ email: 'noah@example.com', name: 'Noah', short: 'NO', language: 'en' }, NOW);
  const op = db.get("SELECT * FROM op WHERE action = 'create'");
  assert.deepEqual([op.member_id, op.entity, op.entity_id, op.at], [created.id, 'member', created.id, NOW.toISOString()]);
  assert.deepEqual(JSON.parse(op.after), { name: 'Noah', short: 'NO', language: 'en', active: 1 });
  assert.deepEqual(created, { id: 3, name: 'Noah', short: 'NO', language: 'en', active: 1 }, 'findByEmail keeps its shape');
  assert.ok(ctxOf(1));
}));

test('a new person never gets the id of a removed one, on either way in', () => withLedger(({ stores, db, ctx }) => {
  // Without this SQLite hands the highest id out again, and the history rows
  // of the removed person would read as the new person's.
  const { id: first } = stores.members.add(person(), ctx(1));
  stores.members.remove(first, ctx(1));
  const { id: second } = stores.members.add(person({ name: 'Nora', short: 'nr' }), ctx(1));
  assert.ok(second > first, `${second} must be above ${first}`);
  stores.members.remove(second, ctx(1));
  const signedUp = stores.members.create({ email: 'nora@example.com', name: 'Nora', short: 'NR', language: 'de' }, NOW);
  assert.ok(signedUp.id > second, `${signedUp.id} must be above ${second}`);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM op WHERE entity = 'member' AND entity_id = ?", signedUp.id).n, 1, 'only its own creation');
}));

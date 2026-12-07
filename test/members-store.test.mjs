import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as errors from '../src/store/errors.mjs';
import * as legacy from '../src/store/members.mjs';
import { ConflictError, ForbiddenError, NotFoundError, StaleError, ValidationError } from '../src/store/errors.mjs';
import { NOW, thrown, withLedger } from './fixtures/ledger.mjs';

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

test('list and get: the member with a role, a version and the number of addresses, never an address', () => withLedger(({ stores, ctx }) => {
  const noah = stores.members.invite({ email: 'noah@example.com', name: 'Noah', short: 'NO', language: 'en' }, ctx(1));
  stores.members.attach(noah.id, 'noah.private@example.com', ctx(1));
  assert.deepEqual(stores.members.list(), [
    { id: 1, name: 'Luca', short: 'LU', language: 'de', active: 1, role: 'admin', version: 1, addresses: 0, moved_in: null, moved_out: null, picture: null },
    { id: 2, name: 'Mara', short: 'MA', language: 'de', active: 1, role: 'member', version: 1, addresses: 0, moved_in: null, moved_out: null, picture: null },
    { id: 3, name: 'Noah', short: 'NO', language: 'en', active: 1, role: 'member', version: 1, addresses: 2, moved_in: null, moved_out: null, picture: null },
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

test('a write by somebody who is no member of this household is a caller bug, and writes nothing', () => withLedger(({ stores, root, db, ctx, expense }) => {
  expense();
  const { member: outsider } = root.access.createHousehold({ email: 'noah@example.com', household: 'Example_Other', name: 'Noah', short: 'no', language: 'en' }, NOW);
  const rows = () => JSON.stringify(['op', 'member', 'member_email', 'expense', 'settlement', 'carry'].map(table => db.get(`SELECT COUNT(*) AS n FROM ${table}`).n));
  const before = rows();
  // 999 is nobody; the outsider is an administrator, but of another household.
  for (const stranger of [ctx(999), ctx(outsider)]) {
    assert.throws(() => stores.members.add(person(), stranger), /member of this household/);
    assert.throws(() => stores.members.invite({ ...person(), email: 'x@example.com' }, stranger), TypeError);
    assert.throws(() => stores.members.attach(1, 'x@example.com', stranger), TypeError);
    assert.throws(() => stores.members.detach(1, stranger), TypeError);
    assert.throws(() => stores.members.adminList(stranger), TypeError);
    assert.throws(() => stores.members.update(1, { name: 'Luca', short: 'LU', language: 'de', version: 1 }, stranger), TypeError);
    assert.throws(() => stores.members.setRole(2, { role: 'admin', version: 1 }, stranger), TypeError);
    assert.throws(() => stores.members.setActive(2, { active: false, version: 1 }, stranger), TypeError);
    assert.throws(() => stores.members.remove(2, stranger), TypeError);
    assert.throws(() => stores.household.rename('Example_X', stranger), TypeError);
    assert.throws(() => stores.household.setStart({ start_month: '2026-12', balances: {} }, stranger), TypeError);
    assert.throws(() => stores.expenses.create({ client_id: 'Example_client_0000000x', amount: 1, purpose: 'x', day: '2026-12-04', category: 'other', paid_by: 1, split: { mode: 'equal', members: [1] } }, stranger), TypeError);
    assert.throws(() => stores.expenses.update(1, { version: 1 }, stranger), TypeError);
    assert.throws(() => stores.expenses.remove(1, { version: 1 }, stranger), TypeError);
    assert.throws(() => stores.settlements.create({ from_member: 2, to_member: 1, amount: 1, day: '2026-12-05', way: 'cash' }, stranger), TypeError);
    assert.throws(() => stores.settlements.update(1, { version: 1 }, stranger), TypeError);
    assert.throws(() => stores.settlements.remove(1, { version: 1 }, stranger), TypeError);
  }
  assert.equal(rows(), before);
  // The system (null) is no member and may write; a member of the household may too.
  assert.equal(stores.expenses.create({ client_id: 'Example_client_0000000y', amount: 1, purpose: 'x', day: '2026-12-04', category: 'other', paid_by: 1, split: { mode: 'equal', members: [1] } }, ctx(null)).created, true);
}));

test('add makes a person without an address, validates like the invitation form, and writes the history', () => withLedger(({ stores, db, ctx }) => {
  const added = stores.members.add(person(), ctx(1));
  assert.deepEqual(added, { id: 3, name: 'Noah', short: 'NO', language: 'en', active: 1, role: 'member', version: 1, addresses: 0, moved_in: null, moved_out: null, picture: null });
  assert.equal(stores.members.findByEmail('noah@example.com'), undefined);
  const op = db.get("SELECT * FROM op WHERE entity = 'member' AND entity_id = 3");
  assert.deepEqual([op.household_id, op.member_id, op.action, op.before, op.at], [1, 1, 'add', null, NOW.toISOString()]);
  assert.deepEqual(JSON.parse(op.after), { name: 'Noah', short: 'NO', language: 'en', active: 1, role: 'member', moved_in: null, moved_out: null });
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

test('a name is free once: another member has it in any case and in any composition, in add, invite and update', () => withLedger(({ stores, db, ctx }) => {
  const taken = fn => refusal(fn, ConflictError, 'error.name_taken').field;
  assert.equal(taken(() => stores.members.add(person({ name: 'LUCA', short: 'ZZ' }), ctx(1))), 'name');
  assert.equal(taken(() => stores.members.add(person({ name: ' mara ', short: 'ZZ' }), ctx(1))), 'name');
  assert.equal(taken(() => stores.members.invite({ email: 'x@example.com', name: 'luca', short: 'ZZ', language: 'de' }, ctx(1))), 'name');
  assert.equal(stores.members.findByEmail('x@example.com'), undefined, 'a refused invitation writes nothing');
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
  db.run('UPDATE member SET active = 0 WHERE id = 2');
  assert.equal(taken(() => stores.members.add(person({ name: 'Mara', short: 'ZZ' }), ctx(1))), 'name');
  assert.equal(stores.members.count(), 3);
}));

test('update: a version, a stale version, a taken short code, and the history with before and after', () => withLedger(({ stores, db, ctx }) => {
  const mara = stores.members.get(2);
  const changed = stores.members.update(2, { name: 'Mara B', short: 'mb', language: 'en', version: mara.version }, ctx(2));
  assert.deepEqual(changed, { id: 2, name: 'Mara B', short: 'MB', language: 'en', active: 1, role: 'member', version: 2, addresses: 0, moved_in: null, moved_out: null, picture: null });
  const op = db.get("SELECT * FROM op WHERE action = 'update'");
  assert.deepEqual(JSON.parse(op.before), { name: 'Mara', short: 'MA', language: 'de', active: 1, role: 'member', moved_in: null, moved_out: null });
  assert.deepEqual(JSON.parse(op.after), { name: 'Mara B', short: 'MB', language: 'en', active: 1, role: 'member', moved_in: null, moved_out: null });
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
  refusal(() => stores.members.update(99, { name: 'x', short: 'XX', language: 'de', version: 1 }, ctx(1)), NotFoundError);
  assert.equal(stores.members.get(2).version, 3, 'refusals did not move the version');
}));

test('remove: a person with a share, a settlement, a carry row, an expense or an act in the history stays', () => withLedger(({ stores, ctx, expense, settlement }) => {
  const refuse = id => refusal(() => stores.members.remove(id, ctx(1)), ConflictError, 'error.member.has_bookings');
  // Luca (1) is in the shares and paid, but the caller is never removed by themselves.
  expense();
  refusal(() => stores.members.remove(1, ctx(1)), ConflictError, 'error.member.self');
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
  stores.members.setRole(3, { role: 'admin', version: 1 }, ctx(1));
  // Noah, now an administrator, gives Mara a sign-in: a history row by Noah about somebody else.
  stores.members.attach(2, 'mara@example.com', ctx(3));
  refusal(() => stores.members.remove(3, ctx(1)), ConflictError, 'error.member.has_bookings');
  // A start balance entered by Noah is such a row as well, even if it names nobody.
  stores.members.detach(stores.members.adminList(ctx(1)).find(m => m.id === 2).signIns[0].id, ctx(1));
  stores.household.setStart({ start_month: '2026-12', balances: {} }, ctx(3));
  refusal(() => stores.members.remove(3, ctx(1)), ConflictError, 'error.member.has_bookings');
}));

test('remove: a person with a sign-in is refused, and detaching it first lets them go', () => withLedger(({ stores, db, ctx }) => {
  stores.members.invite({ email: 'noah@example.com', name: 'Noah', short: 'NO', language: 'en' }, ctx(1));
  const ops = db.get('SELECT COUNT(*) AS n FROM op').n;
  const err = refusal(() => stores.members.remove(3, ctx(1)), ConflictError, 'error.member.has_sign_in');
  assert.equal(err.field, 'member');
  assert.equal(stores.members.get(3).addresses, 1);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM op').n, ops, 'a refusal writes nothing');
  stores.members.detach(stores.members.adminList(ctx(1))[2].signIns[0].id, ctx(1));
  assert.deepEqual(stores.members.remove(3, ctx(1)), { id: 3 });
}));

test('remove: a person who only has rows about themselves goes, and the history keeps the story', () => withLedger(({ stores, db, ctx }) => {
  // Noah was invited by Luca (a row by Luca about Noah), renamed himself (a row by him about himself) and lost his sign-in.
  stores.members.invite({ email: 'noah@example.com', name: 'Noah', short: 'NO', language: 'en' }, ctx(1));
  stores.members.update(3, { name: 'Noah B', short: 'NB', language: 'de', version: 1 }, ctx(3));
  stores.members.detach(stores.members.adminList(ctx(1))[2].signIns[0].id, ctx(1));
  stores.members.add(person({ name: 'Lea', short: 'LE' }), ctx(1));
  assert.deepEqual(stores.members.remove(3, ctx(1)), { id: 3 });
  assert.deepEqual(stores.members.remove(4, ctx(1)), { id: 4 });
  assert.deepEqual(stores.members.list().map(m => m.id), [1, 2]);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_email').n, 0);
  const removed = db.all("SELECT member_id, entity_id, before, after FROM op WHERE action = 'remove' ORDER BY id");
  assert.deepEqual(removed.map(r => [r.member_id, r.entity_id, r.after]), [[1, 3, null], [1, 4, null]]);
  assert.deepEqual(JSON.parse(removed[0].before), { name: 'Noah B', short: 'NB', language: 'de', active: 1, role: 'member', moved_in: null, moved_out: null });
  assert.ok(db.get("SELECT 1 AS found FROM op WHERE action = 'invite' AND entity_id = 3"), 'the old rows stay');
  refusal(() => stores.members.remove(3, ctx(1)), NotFoundError);
  refusal(() => stores.members.remove(99, ctx(1)), NotFoundError);
  // Luca, who now stands in the history as the one who removed them, is kept (and Mara may not remove him: only an administrator removes).
  assert.throws(() => stores.members.remove(1, ctx(2)), ForbiddenError);
  // The short code of a removed person is free again.
  assert.equal(stores.members.add(person({ short: 'no' }), ctx(1)).short, 'NO');
}));

test('the history of a member never holds an address, whatever the member does', () => withLedger(({ stores, db, ctx }) => {
  const noah = stores.members.invite({ email: 'noah@example.com', name: 'Noah', short: 'NO', language: 'en' }, ctx(1));
  stores.members.attach(1, 'luca@example.com', ctx(1));
  stores.members.attach(2, 'mara@example.com', ctx(1));
  const [mara] = stores.members.adminList(ctx(1)).filter(m => m.id === 2);
  stores.members.detach(mara.signIns[0].id, ctx(1));
  stores.members.attach(2, 'mara.new@example.com', ctx(1));
  stores.members.update(1, { name: 'Luca B', short: 'LB', language: 'en', version: 1 }, ctx(1));
  stores.members.setRole(noah.id, { role: 'admin', version: 1 }, ctx(1));
  stores.members.setActive(noah.id, { active: false, version: 2 }, ctx(1));
  stores.members.setActive(noah.id, { active: true, version: 3 }, ctx(1));
  stores.members.add(person({ name: 'Lea', short: 'LE' }), ctx(1));
  stores.members.remove(4, ctx(1));
  const everything = JSON.stringify(db.all('SELECT * FROM op'));
  for (const fragment of ['@', 'example.com', 'luca', 'mara.', 'noah@']) assert.ok(!everything.includes(fragment), fragment);
  assert.ok(db.all('SELECT * FROM op').length >= 12);
}));

test('a new person never gets the id of a removed one, on either way in', () => withLedger(({ stores, root, ctx }) => {
  // Without this SQLite hands the highest id out again, and the history rows
  // of the removed person would read as the new person's.
  const { id: first } = stores.members.add(person(), ctx(1));
  stores.members.remove(first, ctx(1));
  const { id: second } = stores.members.invite({ email: 'nora@example.com', name: 'Nora', short: 'nr', language: 'de' }, ctx(1));
  assert.ok(second > first, `${second} must be above ${first}`);
  stores.members.detach(stores.members.adminList(ctx(1)).find(m => m.id === second).signIns[0].id, ctx(1));
  stores.members.remove(second, ctx(1));
  // Ids are one sequence for the whole installation, so a new household's founder is above both.
  const founder = root.access.createHousehold({ email: 'lea@example.com', household: 'Example_Other', name: 'Lea', short: 'le', language: 'de' }, NOW);
  assert.ok(founder.member > second, `${founder.member} must be above ${second}`);
}));

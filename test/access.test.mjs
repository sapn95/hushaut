import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/store/db.mjs';
import { ValidationError } from '../src/store/errors.mjs';
import { createStores } from '../src/store/index.mjs';
import { NOW, thrown } from './fixtures/ledger.mjs';

function withStores(body, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-access-'));
  const db = openDatabase(dir);
  try {
    return body({ db, root: createStores(db, { timeZone: 'Europe/Zurich', ...options }) });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const founder = (over = {}) => ({ email: 'luca@example.com', household: 'Example_Home', name: 'Luca', short: 'lu', language: 'de', ...over });

test('createHousehold makes the household, its administrator, the address and two history rows, in one go', () => withStores(({ db, root }) => {
  const made = root.access.createHousehold(founder({ email: ' Luca@Example.COM ' }), NOW);
  assert.deepEqual(made, { household: 1, member: 1 });
  assert.deepEqual(db.all('SELECT id, name, start_month, open_month, created_at FROM household'), [
    { id: 1, name: 'Example_Home', start_month: '2026-12', open_month: '2026-12', created_at: NOW.toISOString() },
  ]);
  const bound = root.forHousehold(1);
  assert.deepEqual(bound.members.list(), [{ id: 1, name: 'Luca', short: 'LU', language: 'de', active: 1, role: 'admin', version: 1, addresses: 1, moved_in: null, moved_out: null, picture: null }]);
  assert.equal(bound.members.findByEmail('luca@example.com').role, 'admin');
  const ops = db.all('SELECT household_id, member_id, entity, entity_id, action, before, after FROM op ORDER BY id');
  assert.deepEqual(ops.map(op => [op.household_id, op.member_id, op.entity, op.entity_id, op.action, op.before]), [
    [1, 1, 'household', 1, 'create', null],
    [1, 1, 'member', 1, 'create', null],
  ]);
  assert.deepEqual(JSON.parse(ops[0].after), { name: 'Example_Home' });
  assert.deepEqual(JSON.parse(ops[1].after), { name: 'Luca', short: 'LU', language: 'de', active: 1, role: 'admin' });
  assert.doesNotMatch(JSON.stringify(ops), /@|example\.com/);
  // The new member is above every id ever used, so the second household's founder is 2.
  assert.deepEqual(root.access.createHousehold(founder({ household: 'Example_Second' }), NOW), { household: 2, member: 2 });
  assert.deepEqual(root.householdIds(), [1, 2]);
}));

test('a bad household name, person or address is refused and nothing is written', () => withStores(({ db, root }) => {
  const refused = (over, field, key) => {
    const err = thrown(() => root.access.createHousehold(founder(over), NOW));
    assert.ok(err instanceof ValidationError, String(err));
    assert.deepEqual([err.field, err.key], [field, key]);
  };
  for (const household of ['', '  ', 'x'.repeat(41), 5, null, undefined, 'a\u0000b']) refused({ household }, 'household', 'error.household.name');
  refused({ name: '' }, 'name', 'error.name');
  refused({ short: 'X' }, 'short', 'error.short');
  refused({ language: 'fr' }, 'language', 'error.language');
  for (const email of ['', 'nope', undefined, 5]) refused({ email }, 'email', 'error.member.email');
  for (const table of ['household', 'member', 'member_email', 'op']) assert.equal(db.get(`SELECT COUNT(*) AS n FROM ${table}`).n, 0, table);
  assert.equal(root.access.createHousehold(founder({ household: 'x'.repeat(40) }), NOW).household, 1, 'the sequence is not used up by refusals');
}));

test('the month of a new household is the one of the zone', () => {
  withStores(({ root }) => {
    const { household } = root.access.createHousehold(founder(), new Date('2026-12-31T23:30:00Z'));
    assert.equal(root.forHousehold(household).household.get().start_month, '2027-01');
  });
  withStores(({ root }) => {
    const { household } = root.access.createHousehold(founder(), new Date('2026-12-31T23:30:00Z'));
    assert.equal(root.forHousehold(household).household.get().start_month, '2026-12');
  }, { timeZone: 'America/New_York' });
});

test('a founder starts as many households as they like', () => withStores(({ root }) => {
  for (const name of ['Example_One', 'Example_Two', 'Example_Three']) root.access.createHousehold(founder({ household: name }), NOW);
  assert.deepEqual(root.access.memberships('luca@example.com').map(m => m.name), ['Example_One', 'Example_Two', 'Example_Three']);
}));

test('memberships lists only active members, by household, without an address', () => withStores(({ db, root }) => {
  root.access.createHousehold(founder({ household: 'Example_One' }), NOW);
  const second = root.access.createHousehold(founder({ household: 'Example_Two' }), NOW);
  const third = root.access.createHousehold({ ...founder({ household: 'Example_Three' }), email: 'mara@example.com', name: 'Mara', short: 'ma' }, NOW);
  root.forHousehold(third.household).members.invite({ email: 'luca@example.com', name: 'Luca', short: 'lu', language: 'de' }, { by: third.member, now: NOW });
  assert.deepEqual(root.access.memberships('LUCA@example.com'), [
    { household: 1, name: 'Example_One', member: 1, role: 'admin' },
    { household: 2, name: 'Example_Two', member: second.member, role: 'admin' },
    { household: 3, name: 'Example_Three', member: 4, role: 'member' },
  ]);
  db.run('UPDATE member SET active = 0 WHERE id = ?', second.member);
  assert.deepEqual(root.access.memberships('luca@example.com').map(m => m.household), [1, 3], 'an inactive member is no membership');
  assert.deepEqual(root.access.memberships('nobody@example.com'), []);
  assert.doesNotMatch(JSON.stringify(root.access.memberships('luca@example.com')), /@/);
}));

test('membership is the member and the household of one id, or undefined for none, a stranger and an inactive member', () => withStores(({ db, root }) => {
  root.access.createHousehold(founder(), NOW);
  const found = root.access.membership('Luca@example.com', 1);
  assert.deepEqual(found, {
    member: { id: 1, name: 'Luca', short: 'LU', language: 'de', active: 1, version: 1, role: 'admin', picture: null },
    household: { id: 1, name: 'Example_Home' },
  });
  assert.doesNotMatch(JSON.stringify(found), /@/);
  assert.equal(root.access.membership('luca@example.com', 2), undefined, 'no such household');
  assert.equal(root.access.membership('mara@example.com', 1), undefined, 'not a member');
  for (const bad of [0, -1, 1.5, '1', null, undefined, 99]) assert.equal(root.access.membership('luca@example.com', bad), undefined, String(bad));
  db.run('UPDATE member SET active = 0 WHERE id = 1');
  assert.equal(root.access.membership('luca@example.com', 1), undefined);
}));

test('forHousehold: an id that is no household is NotFoundError, the same for every kind of wrong id; the bound set is cached', () => withStores(({ root }) => {
  root.access.createHousehold(founder(), NOW);
  const answers = [2, 0, -1, 1.5, '1', null, undefined, NaN, 2 ** 60].map(id => thrown(() => root.forHousehold(id)));
  for (const err of answers) assert.equal(err?.constructor.name, 'NotFoundError');
  assert.equal(root.forHousehold(1), root.forHousehold(1));
  assert.equal(root.forHousehold(1).id, 1);
  assert.deepEqual(Object.keys(root.forHousehold(1)), ['id', 'members', 'pictures', 'accounts', 'household', 'expenses', 'receipts', 'settlements', 'repeating', 'ledger', 'close', 'budgets', 'events', 'list', 'chores', 'waste', 'notes', 'push', 'feeds', 'exporter']);
  assert.deepEqual(Object.keys(root), ['access', 'feeds', 'householdIds', 'forHousehold', 'catchUp']);
}));

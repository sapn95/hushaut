import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/store/db.mjs';
import { NotFoundError, ValidationError } from '../src/store/errors.mjs';
import { createStores } from '../src/store/index.mjs';
import { NOW, clientId, ctxOf, thrown } from './fixtures/ledger.mjs';

/**
 * Two households that look the same on purpose: the same founder address,
 * short code and name, and a second person, Mara, with the same address in
 * both. Anything that leaks across shows as a difference between them.
 */
function twoHouseholds(body) {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-isolation-'));
  const db = openDatabase(dir);
  try {
    const root = createStores(db, { timeZone: 'Europe/Zurich' });
    const found = { email: 'luca@example.com', name: 'Luca', short: 'lu', language: 'de' };
    const one = root.access.createHousehold({ ...found, household: 'Example_One' }, NOW);
    const two = root.access.createHousehold({ ...found, household: 'Example_Two' }, NOW);
    const make = ({ household, member }) => {
      const stores = root.forHousehold(household);
      const mara = stores.members.invite({ email: 'mara@example.com', name: 'Mara', short: 'ma', language: 'en' }, ctxOf(member));
      return { stores, luca: member, mara: mara.id, ctx: by => ctxOf(by) };
    };
    return body({ db, root, a: make(one), b: make(two) });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const expenseInput = (a, over = {}) => ({
  client_id: clientId(), amount: 4580, purpose: 'Example_Shop', day: '2026-12-04', category: 'groceries', paid_by: a.luca,
  split: { mode: 'equal', members: [a.luca, a.mara] }, ...over,
});

/** Everything a household can read, in one value. */
function readAll(a, someIds) {
  const { stores } = a;
  const out = {
    household: stores.household.get(),
    start: stores.household.start(),
    members: stores.members.list(),
    admin: stores.members.adminList(a.ctx(a.luca)),
    count: stores.members.count(),
    months: stores.expenses.months(),
    expensesDec: stores.expenses.list({ month: '2026-12' }),
    expensesNov: stores.expenses.list({ month: '2026-11' }),
    settlements: stores.settlements.list(),
    balances: stores.ledger.balances(),
    transfers: stores.ledger.transfers(),
    totals: stores.ledger.monthTotals('2026-12'),
    recent: stores.ledger.recent(200),
    check: stores.ledger.check(),
    export: stores.exporter.data({ includeDeleted: true }),
    found: stores.members.findByEmail('mara@example.com'),
  };
  for (const id of someIds.expenses) out[`expense ${id}`] = thrown(() => stores.expenses.get(id))?.constructor.name;
  return out;
}

test('writes through every function of household 2 leave everything household 1 can read as it was', () => twoHouseholds(({ root, a, b }) => {
  // Household 1 has some data of its own, so that "nothing" is not trivially true.
  a.stores.expenses.create(expenseInput(a), a.ctx(a.luca));
  a.stores.settlements.create({ client_id: clientId(), from_member: a.mara, to_member: a.luca, amount: 500, day: '2026-12-05', way: 'cash' }, a.ctx(a.mara));
  const mine = readAll(a, { expenses: [] });
  const baseline = JSON.stringify(mine);

  const ctx = b.ctx(b.luca);
  const { expense } = b.stores.expenses.create(expenseInput(b, { purpose: 'Example_Other_Shop' }), ctx);
  b.stores.expenses.update(expense.id, { ...expenseInput(b, { amount: 5000 }), version: expense.version }, ctx);
  const gone = b.stores.expenses.create(expenseInput(b, { purpose: 'Example_Gone' }), ctx).expense;
  b.stores.expenses.remove(gone.id, { version: gone.version }, ctx);
  const { settlement } = b.stores.settlements.create({ client_id: clientId(), from_member: b.luca, to_member: b.mara, amount: 700, day: '2026-12-05', way: 'twint' }, ctx);
  b.stores.settlements.update(settlement.id, { from_member: b.luca, to_member: b.mara, amount: 800, day: '2026-12-05', way: 'bank', version: settlement.version }, ctx);
  b.stores.household.rename('Example_Renamed', ctx);
  b.stores.household.setStart({ start_month: '2026-11', balances: { [b.luca]: 300, [b.mara]: -300 } }, ctx);
  b.stores.members.add({ name: 'Noah', short: 'NO', language: 'en' }, ctx);
  b.stores.members.attach(b.mara, 'mara.private@example.com', ctx);
  b.stores.members.update(b.mara, { name: 'Mara B', short: 'MB', language: 'en', version: 1 }, ctx);
  b.stores.members.setRole(b.mara, { role: 'admin', version: 2 }, ctx);
  b.stores.members.setActive(b.mara, { active: false, version: 3 }, ctx);
  b.stores.members.setActive(b.mara, { active: true, version: 4 }, ctx);
  const sign = b.stores.members.adminList(ctx).find(m => m.id === b.mara).signIns[1];
  b.stores.members.detach(sign.id, ctx);
  b.stores.members.remove(b.stores.members.list().find(m => m.name === 'Noah').id, ctx);
  b.stores.expenses.history(expense.id);

  assert.equal(JSON.stringify(readAll(a, { expenses: [expense.id, gone.id] })), JSON.stringify({ ...mine, [`expense ${expense.id}`]: 'NotFoundError', [`expense ${gone.id}`]: 'NotFoundError' }), 'household 1 reads the same');
  // And the other way: the second household sees its own rows only.
  assert.equal(b.stores.expenses.list({ month: '2026-12' }).length, 1);
  assert.equal(root.forHousehold(2).ledger.recent(200).every(op => op.entity !== 'expense' || [expense.id, gone.id].includes(op.entity_id)), true);
  assert.notEqual(baseline, JSON.stringify(readAll(b, { expenses: [] })));
}));

test('an id of the other household is NotFoundError for an expense, a settlement, a member and a history', () => twoHouseholds(({ a, b }) => {
  const { expense } = b.stores.expenses.create(expenseInput(b), b.ctx(b.luca));
  const { settlement } = b.stores.settlements.create({ client_id: clientId(), from_member: b.mara, to_member: b.luca, amount: 500, day: '2026-12-05', way: 'cash' }, b.ctx(b.mara));
  const asA = a.ctx(a.luca);
  const notFound = (name, fn) => assert.ok(thrown(fn) instanceof NotFoundError, name);
  notFound('expense get', () => a.stores.expenses.get(expense.id));
  notFound('expense history', () => a.stores.expenses.history(expense.id));
  notFound('expense update', () => a.stores.expenses.update(expense.id, { ...expenseInput(a), version: 1 }, asA));
  notFound('expense remove', () => a.stores.expenses.remove(expense.id, { version: 1 }, asA));
  notFound('expense restore', () => a.stores.expenses.restore(expense.id, { version: 1 }, asA));
  notFound('settlement get', () => a.stores.settlements.get(settlement.id));
  notFound('settlement history', () => a.stores.settlements.history(settlement.id));
  notFound('settlement update', () => a.stores.settlements.update(settlement.id, { from_member: a.mara, to_member: a.luca, amount: 5, day: '2026-12-05', way: 'cash', version: 1 }, asA));
  notFound('settlement remove', () => a.stores.settlements.remove(settlement.id, { version: 1 }, asA));
  notFound('member get', () => a.stores.members.get(b.mara));
  notFound('member update', () => a.stores.members.update(b.mara, { name: 'X', short: 'XX', language: 'de', version: 1 }, asA));
  notFound('member setRole', () => a.stores.members.setRole(b.mara, { role: 'admin', version: 1 }, asA));
  notFound('member setActive', () => a.stores.members.setActive(b.mara, { active: false, version: 1 }, asA));
  notFound('member remove', () => a.stores.members.remove(b.mara, asA));
  notFound('member attach', () => a.stores.members.attach(b.mara, 'x@example.com', asA));
  const sign = b.stores.members.adminList(b.ctx(b.luca)).find(m => m.id === b.mara).signIns[0];
  notFound('detach by the id of a sign-in of the other household', () => a.stores.members.detach(sign.id, asA));
  // Nothing of it happened in household 2.
  assert.equal(b.stores.members.get(b.mara).addresses, 1);
  assert.equal(b.stores.expenses.get(expense.id).version, 1);
}));

test('a payer or a participant of the other household is the existing refusal, and a booking never crosses', () => twoHouseholds(({ db, a, b }) => {
  const asA = a.ctx(a.luca);
  const refused = fn => {
    const err = thrown(fn);
    assert.ok(err instanceof ValidationError, String(err));
    return err.key;
  };
  assert.equal(refused(() => a.stores.expenses.create(expenseInput(a, { paid_by: b.mara }), asA)), 'error.expense.paid_by');
  assert.equal(refused(() => a.stores.expenses.create(expenseInput(a, { split: { mode: 'equal', members: [a.luca, b.mara] } }), asA)), 'error.split.member');
  assert.equal(refused(() => a.stores.settlements.create({ client_id: clientId(), from_member: b.mara, to_member: a.luca, amount: 5, day: '2026-12-05', way: 'cash' }, asA)), 'error.settlement.from_member');
  assert.equal(refused(() => a.stores.settlements.create({ client_id: clientId(), from_member: a.luca, to_member: b.mara, amount: 5, day: '2026-12-05', way: 'cash' }, asA)), 'error.settlement.to_member');
  assert.equal(refused(() => a.stores.household.setStart({ start_month: '2026-12', balances: { [b.mara]: 1, [a.luca]: -1 } }, asA)), 'error.start.balances');
  // An update that names the other household's payer is refused too.
  const { expense } = a.stores.expenses.create(expenseInput(a), asA);
  assert.equal(refused(() => a.stores.expenses.update(expense.id, { ...expenseInput(a, { paid_by: b.luca }), version: 1 }, asA)), 'error.expense.paid_by');
  // No row landed in household 2 by the refused writes.
  assert.equal(db.get('SELECT COUNT(*) AS n FROM expense WHERE household_id = 2').n, 0);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM settlement WHERE household_id = 2').n, 0);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM carry WHERE household_id = 2').n, 0);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM share WHERE member_id IN (SELECT id FROM member WHERE household_id = 2)').n, 0);
}));

test('the same client id from the same person is a repeat only in their own household', () => twoHouseholds(({ a, b }) => {
  const input = expenseInput(a, { client_id: 'Example_client_shared_0001' });
  assert.equal(a.stores.expenses.create(input, a.ctx(a.luca)).created, true);
  assert.equal(a.stores.expenses.create(input, a.ctx(a.luca)).created, false);
  // Luca of household 2 is another member (another id), so his retry key is his own.
  assert.equal(b.stores.expenses.create(expenseInput(b, { client_id: 'Example_client_shared_0001' }), b.ctx(b.luca)).created, true);
}));

test('an address is found in each household for its own member only', () => twoHouseholds(({ root, a, b }) => {
  assert.equal(a.stores.members.findByEmail('mara@example.com').id, a.mara);
  assert.equal(b.stores.members.findByEmail('mara@example.com').id, b.mara);
  assert.notEqual(a.mara, b.mara);
  assert.deepEqual(root.access.memberships('mara@example.com').map(m => [m.household, m.member]), [[1, a.mara], [2, b.mara]]);
  // Removing the address in one household leaves the other's.
  const sign = a.stores.members.adminList(a.ctx(a.luca)).find(m => m.id === a.mara).signIns[0];
  a.stores.members.detach(sign.id, a.ctx(a.luca));
  assert.equal(a.stores.members.findByEmail('mara@example.com'), undefined);
  assert.equal(b.stores.members.findByEmail('mara@example.com').id, b.mara);
}));

test('closing the month of one household does not lock the other, in the store as in SQL', () => twoHouseholds(({ db, a, b }) => {
  a.stores.expenses.create(expenseInput(a, { day: '2026-12-01' }), a.ctx(a.luca));
  db.run("UPDATE household SET open_month = '2027-01' WHERE id = 1");
  assert.equal(b.stores.expenses.create(expenseInput(b, { day: '2026-12-02' }), b.ctx(b.luca)).created, true);
  assert.equal(a.stores.expenses.list({ month: '2027-01' }).length, 0);
}));

const rentInput = (a, over = {}) => ({
  client_id: clientId(), kind: 'expense', purpose: 'Example_Rent', amount: 200000, category: 'fixed', paid_by: a.luca,
  split: { mode: 'equal', members: [a.luca, a.mara] }, first_day: '2026-12-01', ...over,
});

test('repeating entries belong to their household: the other one sees none, cannot change one and books nothing for it', () => twoHouseholds(({ db, root, a, b }) => {
  const { entry } = a.stores.repeating.create(rentInput(a), a.ctx(a.luca));
  assert.deepEqual(b.stores.repeating.list(), []);
  for (const change of [
    () => b.stores.repeating.get(entry.id),
    () => b.stores.repeating.update(entry.id, { version: 1, amount: 1 }, b.ctx(b.luca)),
    () => b.stores.repeating.pause(entry.id, { version: 1 }, b.ctx(b.luca)),
    () => b.stores.repeating.resume(entry.id, { version: 1 }, b.ctx(b.luca)),
    () => b.stores.repeating.end(entry.id, { version: 1 }, b.ctx(b.luca)),
    () => b.stores.repeating.bookings(entry.id),
    () => b.stores.repeating.history(entry.id),
  ]) assert.ok(thrown(change) instanceof NotFoundError);
  // A person of one household cannot be named by an entry of the other.
  const crossing = thrown(() => b.stores.repeating.create(rentInput(b, { paid_by: a.luca }), b.ctx(b.luca)));
  assert.ok(crossing instanceof ValidationError);
  assert.equal(thrown(() => b.stores.repeating.create(rentInput(b, { split: { mode: 'equal', members: [b.luca, a.mara] } }), b.ctx(b.luca))).key, 'error.split.member');
  // The catch-up books each household's own entries, and only those.
  b.stores.repeating.create(rentInput(b, { amount: 99900 }), b.ctx(b.luca));
  assert.deepEqual(root.catchUp(new Date('2026-12-05T14:05:09Z')), { booked: 2, blocked: 0, failed: 0 });
  assert.deepEqual(a.stores.expenses.list({ month: '2026-12' }).map(e => e.amount), [200000]);
  assert.deepEqual(b.stores.expenses.list({ month: '2026-12' }).map(e => e.amount), [99900]);
  assert.deepEqual(db.all('SELECT household_id, repeating_id FROM expense ORDER BY id'), [{ household_id: 1, repeating_id: 1 }, { household_id: 2, repeating_id: 2 }]);
  assert.deepEqual(a.stores.ledger.yearView(2027, { now: NOW }).members.map(m => m.paid), [2400000, 0]);
  assert.deepEqual(b.stores.ledger.yearView(2027, { now: NOW }).members.map(m => m.paid), [1198800, 0]);
  assert.equal(a.stores.exporter.data().repeating.length, 1);
  assert.equal(b.stores.exporter.data().repeating[0].amount, 99900);
}));

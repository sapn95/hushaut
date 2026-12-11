import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeShares } from '../public/lib/split.js';
import { ConflictError, LockedError, StaleError, ValidationError } from '../src/store/errors.mjs';
import { clientId, ctxOf, thrown, withLedger } from './fixtures/ledger.mjs';

/**
 * A fixed sequence of writes of every kind, in a household that grows and
 * shrinks, with a model kept beside it by hand. The model holds what the rows
 * should mean: the start balance and the live bookings. At the end the store's
 * balances must equal what the model gives, the books must check clean and
 * the history must hold one row for every write that went through and none
 * for a refusal or a repeated client id.
 */
test('fifty-odd writes of all kinds end with a clean check and balances that add up to zero', () => withLedger(({ stores, db }) => {
  let writes = 0;
  const step = fn => { const result = fn(); writes += 1; return result; };
  const ops = () => db.get('SELECT COUNT(*) AS n FROM op').n;
  const startOps = ops();
  const at = (day, hour) => new Date(`2026-12-${day}T${hour}:00:00Z`);
  const model = { carry: new Map(), expenses: new Map(), settlements: new Map() };

  const fieldsOf = (e, over = {}) => ({ amount: e.amount, purpose: e.purpose, day: e.day, category: e.category, paid_by: e.paid_by, split: e.split, ...over });
  const remember = e => model.expenses.set(e.id, { amount: e.amount, paid_by: e.paid_by, split: e.split });
  const book = (over, by, when) => {
    const body = { client_id: clientId(), amount: 1000, purpose: 'Example_Booking', day: '2026-12-04', category: 'groceries', paid_by: 1, split: { mode: 'equal', members: [1, 2] }, ...over };
    const { expense, created } = step(() => stores.expenses.create(body, ctxOf(by, when)));
    assert.equal(created, true);
    remember(expense);
    return expense;
  };
  const edit = (e, over, by, when) => {
    const next = step(() => stores.expenses.update(e.id, { ...fieldsOf(e, over), version: e.version }, ctxOf(by, when)));
    remember(next);
    return next;
  };
  const drop = (e, by, when) => {
    const next = step(() => stores.expenses.remove(e.id, { version: e.version }, ctxOf(by, when)));
    model.expenses.delete(e.id);
    return next;
  };
  const undrop = (e, by, when) => {
    const next = step(() => stores.expenses.restore(e.id, { version: e.version }, ctxOf(by, when)));
    remember(next);
    return next;
  };
  const rememberPayment = s => model.settlements.set(s.id, { from: s.from_member, to: s.to_member, amount: s.amount });
  const pay = (over, by, when) => {
    const body = { client_id: clientId(), from_member: 2, to_member: 1, amount: 500, day: '2026-12-05', way: 'twint', ...over };
    const { settlement } = step(() => stores.settlements.create(body, ctxOf(by, when)));
    rememberPayment(settlement);
    return settlement;
  };

  // The household: Luca and Mara are there, Noah and Lea join, Lea leaves again.
  const noah = step(() => stores.members.add({ name: 'Noah', short: 'no', language: 'en' }, ctxOf(1, at('01', '08'))));
  const lea = step(() => stores.members.add({ name: 'Lea', short: 'le', language: 'de' }, ctxOf(1, at('01', '09'))));
  step(() => stores.members.attach(noah.id, 'noah@example.com', ctxOf(1, at('01', '10'))));
  const leaSignIn = step(() => stores.members.attach(lea.id, 'lea@example.com', ctxOf(1, at('01', '11'))));
  step(() => stores.members.update(noah.id, { name: 'Noah B', short: 'nb', language: 'en', version: 1 }, ctxOf(noah.id, at('01', '12'))));
  step(() => stores.members.detach(leaSignIn.id, ctxOf(1, at('01', '13'))));
  step(() => stores.members.remove(lea.id, ctxOf(1, at('01', '14'))));

  // The start balance, entered twice: the second replaces the first.
  step(() => stores.household.setStart({ start_month: '2026-12', balances: { 1: 1500, 2: -1200, 3: -300 } }, ctxOf(1, at('01', '15'))));
  step(() => stores.household.setStart({ start_month: '2026-12', balances: { 1: 1200, 2: -1200, 3: 0 } }, ctxOf(1, at('01', '16'))));
  model.carry = new Map([[1, 1200], [2, -1200]]);

  // Expenses of every split.
  const coop = book({ amount: 4580, day: '2026-12-04', purpose: 'Example_Coop' }, 1, at('04', '10'));
  const migros = book({ amount: 2315, day: '2026-12-03', paid_by: 2, purpose: 'Example_Migros' }, 2, at('03', '10'));
  const strom = book({ amount: 19050, day: '2026-12-02', category: 'fixed', purpose: 'Example_Strom', split: { mode: 'equal', members: [1, 2, 3] } }, 1, at('02', '10'));
  book({ amount: 5900, day: '2026-12-01', category: 'fixed', paid_by: 2, purpose: 'Example_Internet', split: { mode: 'percent', members: [1, 2, 3], percent: { 1: 34, 2: 33, 3: 33 } } }, 2, at('01', '17'));
  const pizza = book({ amount: 7840, day: '2026-12-04', category: 'going_out', paid_by: 3, purpose: 'Example_Pizza', split: { mode: 'fixed', members: [1, 2, 3], fixed: { 1: 2500, 3: 2000 }, rest: 2 } }, 3, at('04', '20'));
  const gift = book({ amount: 3001, day: '2026-12-05', category: 'other', purpose: 'Example_Gift', split: { mode: 'percent', members: [2, 3], percent: { 2: 50, 3: 50 } } }, 1, at('05', '08'));
  const bread = book({ amount: 1, day: '2026-12-05', paid_by: 2, purpose: 'Example_Bread', split: { mode: 'equal', members: [1, 2, 3] } }, 2, at('05', '09'));
  const largest = book({ amount: 10_000_000, day: '2026-12-05', category: 'other', paid_by: 3, purpose: 'Example_Largest', split: { mode: 'fixed', members: [3], fixed: {}, rest: 3 } }, 3, at('05', '09'));
  const odd = book({ amount: 999, day: '2026-12-02', paid_by: 3, purpose: 'Example_Odd', split: { mode: 'percent', members: [1, 2, 3], percent: { 1: 0, 2: 100, 3: 0 } } }, 3, at('02', '12'));

  // Edits, deletes and restores.
  edit(coop, { amount: 4850, purpose: 'Example_Coop_Fixed' }, 2, at('05', '11'));
  edit(strom, { category: 'household' }, 1, at('05', '12'));
  edit(pizza, { amount: 8000, split: { mode: 'fixed', members: [1, 2, 3], fixed: { 1: 2500, 3: 2500 }, rest: 2 } }, 3, at('05', '13'));
  const gone = drop(largest, 3, at('05', '14'));
  undrop(gone, 1, at('05', '14'));
  const bread2 = drop(bread, 2, at('05', '15'));
  undrop(bread2, 1, at('05', '16'));
  edit(gift, { paid_by: 2 }, 1, at('05', '17'));
  drop(odd, 1, at('05', '18'));
  edit(migros, { day: '2026-12-02', split: { mode: 'percent', members: [1, 2], percent: { 1: 100, 2: 0 } } }, 2, at('05', '19'));

  // A repeat of a client id books nothing and writes nothing.
  const once = clientId();
  const body = { client_id: once, amount: 1000, purpose: 'Example_Once', day: '2026-12-05', category: 'other', paid_by: 1, split: { mode: 'equal', members: [1, 2] } };
  remember(step(() => stores.expenses.create(body, ctxOf(1, at('05', '20')))).expense);
  const before = ops();
  assert.equal(stores.expenses.create(body, ctxOf(1, at('05', '21'))).created, false);
  // The same id with another amount is no repeat: it is refused, and nothing is written.
  assert.throws(() => stores.expenses.create({ ...body, amount: 99 }, ctxOf(1, at('05', '21'))), { key: 'error.booking.saved_before' });
  assert.equal(ops(), before);

  // Refusals leave no trace.
  const stale = { ...fieldsOf(coop), version: 1 };
  assert.ok(thrown(() => stores.expenses.update(coop.id, stale, ctxOf(1, at('05', '21')))) instanceof StaleError);
  assert.ok(thrown(() => stores.expenses.update(odd.id, { ...fieldsOf(odd), version: 2 }, ctxOf(1, at('05', '21')))) instanceof ConflictError);
  assert.ok(thrown(() => stores.expenses.create({ ...body, client_id: clientId(), amount: 0 }, ctxOf(1, at('05', '21')))) instanceof ValidationError);
  assert.ok(thrown(() => stores.expenses.create({ ...body, client_id: clientId(), day: '2026-11-30' }, ctxOf(1, at('05', '21')))) instanceof LockedError);
  assert.ok(thrown(() => stores.members.remove(2, ctxOf(1, at('05', '21')))) instanceof ConflictError);
  assert.equal(ops(), before);

  // Settlements: a part, an edit, a delete and a restore, and one the other way round.
  const first = pay({ amount: 3000 }, 2, at('05', '22'));
  pay({ from_member: 3, to_member: 1, amount: 2500, way: 'cash' }, 3, at('05', '22'));
  const third = pay({ from_member: 1, to_member: 3, amount: 700, way: 'bank', day: '2026-12-04' }, 1, at('05', '23'));
  rememberPayment(step(() => stores.settlements.update(first.id, { from_member: 2, to_member: 1, amount: 3500, day: '2026-12-05', way: 'twint', version: first.version }, ctxOf(2, at('06', '08')))));
  const removed = step(() => stores.settlements.remove(third.id, { version: third.version }, ctxOf(1, at('06', '09'))));
  model.settlements.delete(third.id);
  rememberPayment(step(() => stores.settlements.restore(removed.id, { version: removed.version }, ctxOf(1, at('06', '10')))));
  const fourth = pay({ from_member: 2, to_member: 3, amount: 1234 }, 2, at('06', '11'));
  step(() => stores.settlements.remove(fourth.id, { version: fourth.version }, ctxOf(2, at('06', '12'))));
  model.settlements.delete(fourth.id);

  // More expenses on the last day.
  const last = [];
  for (let i = 0; i < 12; i += 1) {
    last.push(book({ amount: 1000 + i * 333, day: '2026-12-06', paid_by: 1 + (i % 3), purpose: `Example_Last_${i}`, split: { mode: 'equal', members: [1, 2, 3] } }, 1 + (i % 3), at('06', '13')));
  }
  undrop(drop(last[0], 1, at('06', '14')), 2, at('06', '15'));

  assert.ok(writes >= 50, `${writes} writes`);
  assert.equal(ops() - startOps, writes, 'one history row for each write that went through, and none for anything else');

  // The model's balances, with the shares from the shared module and nothing from the store.
  const expected = new Map([[1, 0], [2, 0], [3, 0]]);
  for (const [id, amount] of model.carry) expected.set(id, expected.get(id) + amount);
  for (const { amount, paid_by: paidBy, split } of model.expenses.values()) {
    const { shares } = computeShares({ amount, paidBy, split });
    expected.set(paidBy, expected.get(paidBy) + amount);
    for (const share of shares) expected.set(share.member, expected.get(share.member) - share.amount);
  }
  for (const { from, to, amount } of model.settlements.values()) {
    expected.set(from, expected.get(from) + amount);
    expected.set(to, expected.get(to) - amount);
  }
  assert.deepEqual(stores.ledger.balances(), [...expected].map(([member, balance]) => ({ member, balance })));
  assert.equal(stores.ledger.balances().reduce((sum, row) => sum + row.balance, 0), 0);
  assert.deepEqual(stores.ledger.check(), []);
  assert.equal(stores.exporter.data().expenses.length, model.expenses.size);
  assert.equal(stores.exporter.data().settlements.length, model.settlements.size);
  assert.doesNotMatch(JSON.stringify(db.all('SELECT * FROM op')), /@|example\.com/, 'no address anywhere in the history');

  // The transfers close the books.
  for (const t of stores.ledger.transfers()) {
    stores.settlements.create({ client_id: clientId(), from_member: t.from, to_member: t.to, amount: t.amount, day: '2026-12-06', way: 'cash' }, ctxOf(t.from, at('06', '16')));
  }
  assert.ok(stores.ledger.balances().every(row => row.balance === 0));
  assert.deepEqual(stores.ledger.check(), []);
}));

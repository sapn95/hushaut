import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOW, withLedger } from './fixtures/ledger.mjs';

test('the export holds members, the start balance, expenses with shares and settlements, from explicit columns', () => withLedger(({ stores, ctx, expense, settlement }) => {
  stores.household.setStart({ start_month: '2026-12', balances: { 1: 712, 2: -712 } }, ctx(1));
  const coop = expense({ amount: 4580, day: '2026-12-04', purpose: 'Example_Coop', split: { mode: 'percent', members: [1, 2], percent: { 1: 60, 2: 40 } } });
  const early = expense({ amount: 100, day: '2026-12-01', purpose: 'Example_Early', category: 'other' }, 2);
  const payment = settlement({ amount: 800, day: '2026-12-05' });
  const data = stores.exporter.data();
  assert.deepEqual(Object.keys(data), ['household', 'members', 'start', 'carry', 'expenses', 'settlements', 'repeating', 'budgets', 'events', 'list', 'chores', 'waste', 'notes', 'push_kinds', 'default_split']);
  assert.deepEqual(data.members, [{ id: 1, name: 'Luca', short: 'LU', moved_in: null, moved_out: null, has_picture: false }, { id: 2, name: 'Mara', short: 'MA', moved_in: null, moved_out: null, has_picture: false }]);
  assert.deepEqual(data.start, { start_month: '2026-12', balances: [{ member: 1, amount: 712 }, { member: 2, amount: -712 }] });
  assert.deepEqual(data.household, { name: 'Home', start_month: '2026-12', open_month: '2026-12' });
  assert.deepEqual(data.carry, [{ month: '2026-12', member: 1, amount: 712, source: 'start' }, { month: '2026-12', member: 2, amount: -712, source: 'start' }]);
  assert.deepEqual(data.expenses.map(e => e.id), [early.id, coop.id], 'oldest day first');
  assert.deepEqual(Object.keys(data.expenses[1]), ['id', 'amount', 'purpose', 'day', 'category', 'paid_by', 'split', 'period_from', 'period_to', 'repeating_id', 'due_day', 'created_by', 'created_at', 'deleted_at', 'shares', 'receipt']);
  assert.deepEqual(data.expenses[1].split, { mode: 'percent', members: [1, 2], percent: { 1: 60, 2: 40 } });
  assert.deepEqual(data.expenses[1].shares, [{ member: 1, amount: 2748 }, { member: 2, amount: 1832 }]);
  assert.deepEqual(Object.keys(data.settlements[0]), ['id', 'from_member', 'to_member', 'amount', 'day', 'way', 'repeating_id', 'due_day', 'created_by', 'created_at', 'deleted_at']);
  assert.deepEqual(data.settlements[0], { id: payment.id, from_member: 2, to_member: 1, amount: 800, day: '2026-12-05', way: 'twint', repeating_id: null, due_day: null, created_by: 2, created_at: NOW.toISOString(), deleted_at: null });
  assert.deepEqual(JSON.parse(JSON.stringify(data)), data, 'plain data that survives JSON');
}));

test('the export never holds an address or a client id, however many a member has', () => withLedger(({ stores, ctx, expense, settlement }) => {
  stores.members.attach(1, 'luca@example.com', ctx(1));
  stores.members.attach(1, 'luca.private@example.com', ctx(1));
  stores.members.attach(2, 'mara@example.com', ctx(1));
  expense({ client_id: 'Example_client_secret_0001' });
  settlement({ client_id: 'Example_client_secret_0002' });
  const text = JSON.stringify(stores.exporter.data({ includeDeleted: true }));
  for (const fragment of ['@', 'example.com', 'Example_client', 'client_id', 'email', 'token']) assert.ok(!text.includes(fragment), fragment);
}));

test('a column added later does not leave with the export', () => withLedger(({ db, stores, expense, settlement }) => {
  expense({});
  settlement({});
  for (const table of ['member', 'expense', 'settlement']) db.exec(`ALTER TABLE ${table} ADD COLUMN later TEXT DEFAULT 'Example_later'`);
  assert.ok(!JSON.stringify(stores.exporter.data()).includes('Example_later'));
}));

test('deleted bookings are left out, unless asked for, and then they say so', () => withLedger(({ stores, ctx, expense, settlement }) => {
  const keep = expense({ purpose: 'Example_Keep' });
  const drop = expense({ purpose: 'Example_Drop' });
  const pay = settlement({});
  stores.expenses.remove(drop.id, { version: 1 }, ctx(1));
  stores.settlements.remove(pay.id, { version: 1 }, ctx(1));
  const live = stores.exporter.data();
  assert.deepEqual([live.expenses.map(e => e.id), live.settlements], [[keep.id], []]);
  const all = stores.exporter.data({ includeDeleted: true });
  assert.deepEqual(all.expenses.map(e => [e.id, e.deleted_at !== null]), [[keep.id, false], [drop.id, true]]);
  assert.equal(all.settlements.length, 1);
  assert.equal(all.settlements[0].deleted_at, NOW.toISOString());
  assert.deepEqual(all.expenses[1].shares.length, 2);
}));

test('the export of an empty household is empty lists and an empty start', () => withLedger(({ stores }) => {
  assert.deepEqual(stores.exporter.data(), {
    household: { name: 'Home', start_month: '2026-12', open_month: '2026-12' },
    members: [{ id: 1, name: 'Luca', short: 'LU', moved_in: null, moved_out: null, has_picture: false }, { id: 2, name: 'Mara', short: 'MA', moved_in: null, moved_out: null, has_picture: false }],
    start: { start_month: '2026-12', balances: [] },
    carry: [],
    expenses: [],
    settlements: [],
    repeating: [],
    budgets: [],
    events: [],
    list: [],
    chores: [],
    waste: [],
    notes: { body: '', version: 0, updated_by: null, updated_at: null },
    // Nobody saved a standard split: equal, as before.
    default_split: null,
    // Nobody has chosen: every member has the defaults.
    push_kinds: [
      { member: 1, kind: 'expense', enabled: true }, { member: 1, kind: 'settlement', enabled: true }, { member: 1, kind: 'list', enabled: false }, { member: 1, kind: 'chore', enabled: true },
      { member: 2, kind: 'expense', enabled: true }, { member: 2, kind: 'settlement', enabled: true }, { member: 2, kind: 'list', enabled: false }, { member: 2, kind: 'chore', enabled: true },
    ],
  });
}));

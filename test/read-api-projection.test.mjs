// The JSON reads pick their fields one by one. A store that gains a column
// must not change what a client gets, so these tests hand the handlers rows
// with an extra field and compare the exact keys that come out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routes as expenseRoutes } from '../src/web/routes/expenses.mjs';
import { routes as calendarRoutes } from '../src/web/routes/calendar.mjs';
import { routes as moneyRoutes } from '../src/web/routes/money.mjs';

const handlerOf = (routes, path) => routes.find(r => r.method === 'GET' && r.path === path).handler;
const extra = { client_secret_column: 'x', receipt: 'bytes' };
const body = res => res.value;

const expenseRow = () => ({
  id: 1, amount: 4200, purpose: 'Example_Groceries', day: '2026-12-03', category: 'groceries', paid_by: 1,
  split: { mode: 'equal', members: [1, 2] }, period: null, shares: [{ member: 1, amount: 2100, ...extra }, { member: 2, amount: 2100 }],
  repeating_id: null, due_day: null, version: 1, created_by: 1, created_at: '2026-12-03T10:00:00Z', deleted_at: null, ...extra,
});
const EXPENSE_KEYS = ['amount', 'category', 'created_at', 'created_by', 'day', 'deleted_at', 'due_day', 'id', 'paid_by', 'period', 'purpose', 'repeating_id', 'shares', 'split', 'version'];

test('GET /api/expenses and /api/expenses/:id give exactly the named expense fields', () => {
  const stores = { expenses: { list: () => [expenseRow()], get: () => expenseRow() } };
  const listed = body(handlerOf(expenseRoutes, '/api/expenses')({ stores, query: new URLSearchParams('month=2026-12'), now: new Date(), timeZone: 'Europe/Zurich' }));
  assert.deepEqual(Object.keys(listed.expenses[0]).sort(), EXPENSE_KEYS);
  const one = body(handlerOf(expenseRoutes, '/api/expenses/:id')({ stores, params: { id: 1 } }));
  assert.deepEqual(Object.keys(one).sort(), EXPENSE_KEYS);
  assert.deepEqual(Object.keys(one.shares[0]).sort(), ['amount', 'member']);
});

test('GET /api/events gives exactly the named occurrence fields', () => {
  const row = {
    event_id: 1, title: 'Example_Dinner', place: '', note: '', members: [], all_day: false, start_day: '2026-12-10', start_time: '19:00',
    end_day: '2026-12-10', end_time: '21:00', recurrence: 'none', version: 1, category: 'other', skipped: false, skip_reason: '', ...extra,
  };
  const stores = { events: { occurrences: () => [row] } };
  const out = body(handlerOf(calendarRoutes, '/api/events')({ stores, query: new URLSearchParams('from=2026-12-01&to=2026-12-31') }));
  assert.deepEqual(Object.keys(out.occurrences[0]).sort(), [
    'all_day', 'category', 'end_day', 'end_time', 'event_id', 'members', 'note', 'place', 'recurrence', 'skip_reason', 'skipped', 'start_day', 'start_time', 'title', 'version',
  ]);
});

test('GET /api/balance gives exactly member and balance, and from, to and amount', () => {
  const stores = {
    household: { get: () => ({ open_month: '2026-12' }) },
    ledger: { balances: () => [{ member: 1, balance: 2100, ...extra }], transfers: () => [{ from: 2, to: 1, amount: 2100, ...extra }] },
  };
  const out = body(handlerOf(moneyRoutes, '/api/balance')({ stores }));
  assert.deepEqual(Object.keys(out.balances[0]).sort(), ['balance', 'member']);
  assert.deepEqual(Object.keys(out.transfers[0]).sort(), ['amount', 'from', 'to']);
});

// The JSON reads that the MCP server (and any client that is not a browser)
// needs: the households of a person, one household's profile, the balance, the
// expenses of a month, one expense and the occurrences of a calendar window.
// Each answers what the page of the same name shows, to the same people.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, NORA, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';

const json = res => JSON.parse(res.body);
const MARA_JWT = () => token({ email: MARA });

function people(members) {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
}

const booking = (overrides = {}) => ({
  client_id: 'example-client-id-0001', amount: 4200, purpose: 'Example_Groceries', day: '2026-12-03', category: 'groceries', paid_by: 1, split: { mode: 'equal', members: [1, 2] }, ...overrides,
});

test('GET /api/households lists the households of the caller by id and name, and nothing of anybody else', () => withHome(async ({ call, members }) => {
  people(members);
  const mine = await call('/api/households');
  assert.equal(mine.status, 200);
  assert.deepEqual(json(mine), { households: [{ id: 1, name: 'Home', member: 1, role: 'admin' }] });
  assert.deepEqual(json(await call('/api/households', { jwt: MARA_JWT() })).households.map(h => [h.id, h.member, h.role]), [[1, 2, 'member']]);
  assert.doesNotMatch(mine.body, /@/);
  // An address without a household sees an empty list, not a refusal of the person: it may still be a founder.
  assert.equal((await call('/api/households', { jwt: token({ email: NORA }) })).status, 403);
}));

test('GET /api/household gives the profile: zone, today, who is asking and the members, without addresses or roles', () => withHome(async ({ call, members }) => {
  people(members);
  const res = await call('/api/household', { jwt: MARA_JWT() });
  assert.equal(res.status, 200);
  const body = json(res);
  assert.deepEqual(body.household, { id: 1, name: 'Home', start_month: '2026-12', open_month: '2026-12' });
  assert.deepEqual([body.currency, body.time_zone, body.today, body.me], ['CHF', 'Europe/Zurich', '2026-12-05', 2]);
  assert.deepEqual(body.members, [{ id: 1, name: 'Luca', short: 'LU', active: true }, { id: 2, name: 'Mara', short: 'MA', active: true }]);
  assert.doesNotMatch(res.body, /@|role/);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal((await call('/h/9/api/household', { jwt: MARA_JWT() })).status, 404);
  assert.equal((await call('/api/household', { jwt: token({ email: NORA }) })).status, 404);
}));

test('GET /api/balance gives the balances and the payments that settle them, in Rappen', () => withHome(async ({ call, members }) => {
  people(members);
  assert.deepEqual(json(await call('/api/balance')), { month: '2026-12', balances: [{ member: 1, balance: 0 }, { member: 2, balance: 0 }], transfers: [] });
  assert.equal((await call('/api/expenses', { method: 'POST', body: booking() })).status, 201);
  assert.deepEqual(json(await call('/api/balance', { jwt: MARA_JWT() })), {
    month: '2026-12', balances: [{ member: 1, balance: 2100 }, { member: 2, balance: -2100 }], transfers: [{ from: 2, to: 1, amount: 2100 }],
  });
}));

test('GET /api/expenses lists a month (default: the current one) and filters by category; a bad value is a 400 with a field', () => withHome(async ({ call, members }) => {
  people(members);
  await call('/api/expenses', { method: 'POST', body: booking() });
  await call('/api/expenses', { method: 'POST', body: booking({ client_id: 'example-client-id-0002', purpose: 'Example_Beer', category: 'drinks', day: '2026-12-04' }) });
  const now = json(await call('/api/expenses'));
  assert.equal(now.month, '2026-12');
  assert.deepEqual(now.expenses.map(e => e.purpose), ['Example_Beer', 'Example_Groceries']);
  assert.deepEqual(now.expenses[1].shares.map(s => [s.member, s.amount]), [[1, 2100], [2, 2100]]);
  assert.equal('client_id' in now.expenses[0], false);
  assert.deepEqual(json(await call('/api/expenses?category=drinks')).expenses.map(e => e.purpose), ['Example_Beer']);
  assert.deepEqual(json(await call('/api/expenses?month=2026-11')).expenses, []);
  const bad = await call('/api/expenses?month=2026-13');
  assert.equal(bad.status, 400);
  assert.equal(json(bad).field, 'month');
  assert.equal((await call('/api/expenses?category=nope')).status, 400);
}));

test('GET /api/expenses/:id gives one expense with its shares and no receipt; another household or a missing id is a 404', () => withHome(async ({ call, members }) => {
  people(members);
  const made = json(await call('/api/expenses', { method: 'POST', body: booking() }));
  const one = await call(`/api/expenses/${made.id}`, { jwt: MARA_JWT() });
  assert.equal(one.status, 200);
  assert.equal(json(one).purpose, 'Example_Groceries');
  assert.equal(json(one).deleted_at, null);
  assert.doesNotMatch(one.body, /receipt|client_id/);
  assert.equal((await call('/api/expenses/999')).status, 404);
  assert.equal((await call('/api/expenses', { method: 'POST', body: booking(), jwt: token({ email: NORA }) })).status, 404);
  assert.equal((await call(`/h/2/api/expenses/${made.id}`)).status, 404);
}));

test('GET /api/events gives the occurrences of a window and refuses a missing, backwards or too wide one', () => withHome(async ({ call, members }) => {
  people(members);
  const event = { client_id: 'example-client-id-0003', title: 'Example_Dinner', start_day: '2026-12-10', end_day: '2026-12-10', start_time: '19:00', end_time: '21:00', members: [] };
  assert.equal((await call('/api/events', { method: 'POST', body: event })).status, 201);
  const read = json(await call('/api/events?from=2026-12-01&to=2026-12-31'));
  assert.deepEqual([read.from, read.to], ['2026-12-01', '2026-12-31']);
  assert.deepEqual(read.occurrences.map(o => [o.title, o.start_day, o.start_time, o.category]), [['Example_Dinner', '2026-12-10', '19:00', 'other']]);
  assert.deepEqual(json(await call('/api/events?from=2027-01-01&to=2027-01-31')).occurrences, []);
  for (const query of ['', '?from=2026-12-01', '?from=2026-12-31&to=2026-12-01', '?from=2026-01-01&to=2026-12-31', '?from=2026-02-30&to=2026-03-01']) {
    assert.equal((await call(`/api/events${query}`)).status, 400, query);
  }
  assert.equal((await call('/api/events?from=2026-12-01&to=2026-12-31', { jwt: token({ email: NORA }) })).status, 404);
}));

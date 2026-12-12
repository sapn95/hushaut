// Over HTTP: the standard split page and call, finishing the shopping, the fixed costs that wait for an amount, the repeat link, the monthly sums, the days in the calendar and the cards of the overview. The clock is 2026-12-05.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';

const MARA_JWT = () => token({ email: MARA });
const EQUAL = { mode: 'equal', members: [1, 2] };
const people = members => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'de' });
};
const send = (call, method, path, body, jwt) => call(path, { method, body, ...(jwt ? { jwt } : {}) });
const data = res => JSON.parse(res.body);
let counter = 0;
const rent = (over = {}) => ({
  client_id: `Example_r170_${String((counter += 1)).padStart(8, '0')}`, kind: 'expense', purpose: 'Example_Power', amount: 12000, category: 'fixed', paid_by: 1, split: EQUAL, first_day: '2026-12-01', ...over,
});

test('the standard split: the page shows the saved state, any member saves it, a stale or wrong save is refused, and the new-expense form starts from it', () => withHome(async ({ call, members }) => {
  people(members);
  const page = await call('/more/split');
  assert.equal(page.status, 200);
  assert.match(page.body, /id="mode-percent"/);
  assert.match((await call('/more')).body, /href="\/h\/1\/more\/split"/);
  const saved = await send(call, 'PUT', '/api/split-default', { version: 0, mode: 'percent', percent: { 1: 70, 2: 30 } }, MARA_JWT());
  assert.equal(saved.status, 200);
  assert.deepEqual([data(saved).mode, data(saved).version], ['percent', 1]);
  assert.equal((await send(call, 'PUT', '/api/split-default', { version: 0, mode: 'equal' })).status, 409);
  const bad = await send(call, 'PUT', '/api/split-default', { version: 1, mode: 'percent', percent: { 1: 70, 2: 20 } });
  assert.equal(bad.status, 400);
  assert.equal(data(bad).field, 'percent');
  const form = (await call('/expenses/new')).body;
  assert.match(form, /id="split"[^>]*data-mode="percent"/, 'the form starts as a percent split');
  assert.match(form, /value="70"/);
  const household = data(await call('/api/household'));
  assert.deepEqual([household.default_split.mode, household.default_split.percent, household.default_split.fell_back], ['percent', { 1: 70, 2: 30 }, false]);
  assert.equal(JSON.stringify(household).includes('@'), false);
}));

test('finishing the shopping: the list page leads with the finish action, the expense takes the cart with it, and the cart stays when the save is refused', () => withHome(async ({ call, members }) => {
  people(members);
  const milk = data(await send(call, 'POST', '/api/list', { text: 'Example_Milk' }));
  data(await send(call, 'POST', '/api/list', { text: 'Example_Open' }));
  await send(call, 'POST', `/api/list/${milk.id}/check`, { version: 1 });
  const html = (await call('/list')).body;
  assert.match(html, new RegExp(`href="/h/1/expenses/new\\?purpose=Example_Milk&amp;category=groceries&amp;finish=${milk.id}" id="list-expense"`));
  assert.match(html, /id="list-finish-hint"/);
  assert.match(html, /id="list-clear"|list-clear/, 'emptying the cart stays as the smaller action');
  const body = { client_id: 'Example_finish_00000001', amount: 450, purpose: 'Example_Milk', day: '2026-12-05', category: 'groceries', paid_by: 1, split: EQUAL, finish_list: [milk.id] };
  assert.equal((await send(call, 'POST', '/api/expenses', { ...body, amount: 0 })).status, 400);
  assert.equal(data(await call('/api/list')).items.length, 2, 'a refused save keeps the cart');
  const done = await send(call, 'POST', '/api/expenses', body);
  assert.equal(done.status, 201);
  assert.deepEqual(data(done).finished, [milk.id]);
  assert.deepEqual(data(await call('/api/list')).items.map(i => i.text), ['Example_Open']);
}));

test('the overview: the shopping card names the first items and counts the rest, and a waiting fixed cost has its card with the last amount', () => withHome(async ({ call, members }) => {
  people(members);
  for (const text of ['Example_A', 'Example_B', 'Example_C', 'Example_D', 'Example_E', 'Example_F', 'Example_G']) await send(call, 'POST', '/api/list', { text });
  assert.equal((await send(call, 'POST', '/api/repeating', rent({ approx: true }))).status, 201);
  const html = (await call('/')).body;
  assert.match(html, /<ul class="list-peek"><li>Example_A<\/li>/);
  assert.match(html, /Example_E/);
  assert.doesNotMatch(html, /Example_F/, 'five are shown');
  assert.match(html, /and 2 more/);
  assert.match(html, /href="\/h\/1\/repeating#wait-1"/);
  assert.match(html, /CHF 120\.00/);
}));

test('an approximate fixed cost: it waits on the page with the last amount, the confirmation books it once, and the next estimate is the confirmed amount', () => withHome(async ({ call, members, stores }) => {
  people(members);
  const made = data(await send(call, 'POST', '/api/repeating', rent({ approx: true })));
  assert.deepEqual([made.approx, made.booked], [1, 0], 'the clock books nothing');
  const list = (await call('/repeating')).body;
  assert.match(list, /id="wait-1"/);
  assert.match(list, /repeating-wait\.js/);
  assert.match(list, /on the first open day when the due day is before the open month/, 'a late due day is not promised on its own day');
  assert.match((await call('/repeating', { jwt: MARA_JWT() })).body, /am ersten offenen Tag/);
  const wrong = await send(call, 'POST', '/api/repeating/1/confirm', { version: 1, due_day: '2026-12-01', amount: 0 });
  assert.equal(wrong.status, 400);
  const first = await send(call, 'POST', '/api/repeating/1/confirm', { version: 1, due_day: '2026-12-01', amount: 13250 }, MARA_JWT());
  assert.equal(first.status, 201);
  const second = await send(call, 'POST', '/api/repeating/1/confirm', { version: 1, due_day: '2026-12-01', amount: 13250 });
  assert.equal(second.status, 200, 'a second confirmation of the same day writes nothing');
  assert.equal(stores.repeating.get(1).amount, 13250);
  assert.equal((await call('/repeating')).body.includes('id="wait-1"'), false);
  assert.match((await call('/expenses?month=2026-12')).body, /Example_Power/);
}));

test('the fixed-costs page shows the monthly sums and the expense page offers "Repeat" that opens the template form prefilled', () => withHome(async ({ call, members }) => {
  people(members);
  await send(call, 'POST', '/api/repeating', rent({ purpose: 'Example_Insurance', amount: 120000, interval_months: 12, first_day: '2027-03-01' }));
  const list = (await call('/repeating')).body;
  assert.match(list, /CHF 100\.00/, 'a yearly 1200 is 100 a month');
  const made = data(await send(call, 'POST', '/api/expenses', { client_id: 'Example_repeat_0000001', amount: 8800, purpose: 'Example_Gym', day: '2026-12-04', category: 'fixed', paid_by: 1, split: EQUAL }));
  const detail = (await call(`/expenses/${made.id}`)).body;
  assert.match(detail, new RegExp(`href="/h/1/repeating/new\\?kind=expense&amp;from=${made.id}"`));
  const form = (await call(`/repeating/new?kind=expense&from=${made.id}`)).body;
  assert.match(form, /value="Example_Gym"/);
  assert.match(form, /88\.00/);
  const missing = await call('/repeating/new?kind=expense&from=999');
  assert.equal(missing.status, 200, 'an unknown source gives the empty form, not an error');
  assert.doesNotMatch(missing.body, /Example_Gym/);
}));

test('the calendar shows the due days of fixed costs with the amount, and the feed has none', () => withHome(async ({ call, members }) => {
  people(members);
  await send(call, 'POST', '/api/repeating', rent({ first_day: '2026-12-10' }));
  const month = (await call('/calendar?month=2026-12&day=2026-12-10')).body;
  assert.match(month, /Fixed costs due: 1/);
  assert.match(month, /Example_Power, CHF 120\.00/);
  const agenda = (await call('/calendar/agenda')).body;
  assert.match(agenda, /Example_Power, CHF 120\.00/);
  const feed = await send(call, 'POST', '/api/calendar/feed', {});
  assert.ok([200, 201].includes(feed.status), `the feed was made (${feed.status})`);
  const { token: secret } = data(feed);
  assert.match(secret, /^[A-Za-z0-9_-]{43}$/, 'the answer carries the secret of the feed');
  const ics = await call(`/cal/${secret}.ics`, { jwt: null });
  assert.equal(ics.status, 200);
  assert.match(ics.body, /BEGIN:VCALENDAR/, 'the feed has calendar data, so its silence about the cost means something');
  assert.doesNotMatch(ics.body, /Example_Power/);
}));

test('a standing settlement in the calendar says who pays whom, with its purpose in front', () => withHome(async ({ call, members }) => {
  people(members);
  const made = await send(call, 'POST', '/api/repeating', { client_id: 'Example_r170_00000900', kind: 'settlement', purpose: 'Example_Rent', amount: 80000, from_member: 2, to_member: 1, way: 'bank', first_day: '2026-12-10' });
  assert.equal(made.status, 201);
  assert.match((await call('/calendar?month=2026-12&day=2026-12-10')).body, /Example_Rent \(Mara to Luca\), CHF 800\.00/);
  assert.match((await call('/calendar/agenda')).body, /Example_Rent \(Mara to Luca\), CHF 800\.00/);
}));

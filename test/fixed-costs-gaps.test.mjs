// Gaps of the fixed costs and the standard split: each test fails on the line it guards. Names are Luca, Mara and Example_* only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NOW, clientId, ctxOf, thrown, withLedger } from './fixtures/ledger.mjs';
import { LUCA, MARA, withHome } from './fixtures/app.mjs';
import { ValidationError } from '../src/store/errors.mjs';
import { monthlyTotals } from '../public/lib/repeat.js';
import { evenPercent } from '../src/web/pages/split-default.mjs';
import de from '../src/i18n/de.mjs';
import en from '../src/i18n/en.mjs';

const at = day => new Date(`${day}T12:00:00Z`);
const system = day => ctxOf(null, at(day));
const EQUAL = { mode: 'equal', members: [1, 2] };
const RENT = { kind: 'expense', purpose: 'Example_Rent', amount: 200000, category: 'fixed', paid_by: 1, split: EQUAL, first_day: '2026-12-01' };
const make = (env, input, by = 1) => env.stores.repeating.create({ client_id: clientId(), ...input }, env.ctx(by));
const CSS = readFileSync(new URL('../public/app.css', import.meta.url), 'utf8');

const people = members => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'de' });
};
const send = (call, method, path, body) => call(path, { method, body });
const data = res => JSON.parse(res.body);
let counter = 0;
const web = (over = {}) => ({ client_id: `Example_rev_${String((counter += 1)).padStart(8, '0')}`, ...RENT, ...over });

test('a direct part keeps its payer: the store refuses another one cleanly and the edit form offers only that person', () => withLedger(env => {
  const { repeating, expenses } = env.stores;
  const { entry } = make(env, { ...RENT, direct: true });
  repeating.bookDue(system('2026-12-05'));
  const part = env.db.get('SELECT id, version, day, amount, purpose, category, split FROM expense WHERE repeating_id = ? AND repeat_part = 2', entry.id);
  const edit = over => ({ version: part.version, amount: part.amount, purpose: part.purpose, day: part.day, category: part.category, paid_by: 2, split: JSON.parse(part.split), ...over });
  const refused = thrown(() => expenses.update(part.id, edit({ paid_by: 1 }), env.ctx(2)));
  assert.ok(refused instanceof ValidationError, 'a validation error, not the schema CHECK');
  assert.deepEqual([refused.field, refused.key], ['paid_by', 'error.expense.part_payer']);
  assert.equal(expenses.update(part.id, edit({ amount: part.amount - 100 }), env.ctx(2)).amount, part.amount - 100, 'the rest stays editable');
  assert.equal(expenses.partOf(part.id), 2);
  assert.equal(expenses.partOf(env.expense().id), 0);
}));

test('the edit page of a direct part has one payer to choose, an ordinary expense has both', () => withHome(async ({ call, members }) => {
  people(members);
  assert.equal((await send(call, 'POST', '/api/repeating', web({ direct: true }))).status, 201);
  const ordinary = data(await send(call, 'POST', '/api/expenses', { client_id: 'Example_rev_ordinary01', amount: 800, purpose: 'Example_Bread', day: '2026-12-04', category: 'groceries', paid_by: 1, split: EQUAL }));
  const options = html => (/<select[^>]*id="paid_by"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1].match(/<option/g) ?? []).length;
  assert.equal(options((await call('/expenses/1/edit')).body), 1);
  assert.equal(options((await call(`/expenses/${ordinary.id}/edit`)).body), 2);
  const refused = await send(call, 'PUT', '/api/expenses/2', { version: 1, amount: 100000, purpose: 'Example_Rent', day: '2026-12-01', category: 'fixed', paid_by: 1, split: { mode: 'equal', members: [2] } });
  assert.equal(refused.status, 400, 'a refusal, not a 500');
}));

test('a direct entry weighs the amount by the days each person was home, like any period expense', () => withLedger(env => {
  env.db.run("UPDATE member SET moved_in = '2026-12-20' WHERE id = 2");
  make(env, { ...RENT, direct: true, period_of: 'same' });
  env.stores.repeating.bookDue(system('2026-12-05'));
  const rows = env.db.all('SELECT amount, repeat_part FROM expense WHERE repeating_id = 1 ORDER BY repeat_part');
  assert.equal(rows[0].amount + rows[1].amount, 200000);
  // Luca is alone for 19 days and shares 12: Mara carries 12/31 of the days that two share, half of 12/31 of the amount.
  assert.equal(rows[1].amount, 38709);
}));

test('the calendar lists no due day that the booking rules never book or wait for', () => withLedger(env => {
  const { repeating } = env.stores;
  const exact = make(env, { ...RENT, first_day: '2026-01-01' }).entry;
  const approx = make(env, { ...RENT, purpose: 'Example_Power', approx: true, first_day: '2026-01-01' }).entry;
  const window = { from: '2026-01-01', to: '2026-03-31', now: NOW };
  assert.deepEqual(repeating.dueOn(window), [], 'before the entry existed nothing is due');
  assert.deepEqual(repeating.waiting({ now: NOW }).map(w => [w.id, w.due_day]), [[approx.id, '2026-12-01']]);
  assert.deepEqual(repeating.dueOn({ from: '2026-12-01', to: '2026-12-31', now: NOW }).map(d => [d.id, d.state]), [[exact.id, 'due'], [approx.id, 'waiting']]);
}));

test('monthly sums: the parts of the people add up to the household month to the Rappen', () => {
  const entry = { kind: 'expense', amount: 10000, interval_months: 12, status: 'active', approx: 0, direct: 0, paid_by: 1, split: EQUAL };
  const [luca, mara] = [1, 2].map(id => monthlyTotals([entry], id));
  assert.equal(luca.household, 833);
  assert.equal(luca.mine + mara.mine, luca.household);
  assert.equal(monthlyTotals([{ ...entry, amount: 1 }], 1).household, 0, 'a month under half a Rappen is nothing, not an error');
});

test('a confirmed amount is booked by the person who entered it, the clock books as the system', () => withLedger(env => {
  const { repeating } = env.stores;
  const rent = make(env, RENT).entry;
  const power = make(env, { ...RENT, purpose: 'Example_Power', approx: true }).entry;
  repeating.bookDue(system('2026-12-05'));
  repeating.confirm(power.id, { version: 1, due_day: '2026-12-01', amount: 9000 }, ctxOf(2, at('2026-12-05')));
  const by = id => env.db.get('SELECT created_by AS by FROM expense WHERE repeating_id = ?', id).by;
  assert.deepEqual([by(rent.id), by(power.id)], [null, 2]);
}));

test('finishing the shopping: the expense page says how many items stayed on the list, and ignores a bad number', () => withHome(async ({ call, members }) => {
  people(members);
  const made = data(await send(call, 'POST', '/api/expenses', { client_id: 'Example_rev_finish001', amount: 800, purpose: 'Example_Bread', day: '2026-12-04', category: 'groceries', paid_by: 1, split: EQUAL }));
  assert.match((await call(`/expenses/${made.id}?saved=1&left=2`)).body, /Left on the shopping list: 2\./);
  for (const bad of ['0', 'x', '-1', '1000']) assert.doesNotMatch((await call(`/expenses/${made.id}?saved=1&left=${bad}`)).body, /Left on the shopping list/);
}));

test('the detail of an approximate fixed cost keeps its amount as the value and says "approximate" under it, not in the row', () => withHome(async ({ call, members }) => {
  people(members);
  await send(call, 'POST', '/api/repeating', web({ approx: true, purpose: 'Example_Power', amount: 14250 }));
  const html = (await call('/repeating/1')).body;
  assert.match(html, /<p class="hint">The amount is approximate\. You enter it on the due day\.<\/p>/);
  assert.doesNotMatch(html, /About CHF/);
  assert.equal((html.match(/CHF 142\.50/g) ?? []).length, 1, 'the amount is said once');
}));

test('the fixed-costs page: one name everywhere, an intro that is true of an approximate amount, and a waiting cost marked in the list', () => withHome(async ({ call, members }) => {
  people(members);
  await send(call, 'POST', '/api/repeating', web({ approx: true, purpose: 'Example_Power', amount: 12000 }));
  await send(call, 'POST', '/api/repeating', web({ purpose: 'Example_Rent' }));
  const html = (await call('/repeating')).body;
  assert.match(html, /<h1[^>]*>Fixed costs<\/h1>/);
  assert.match((await call('/more')).body, />Fixed costs</);
  assert.match(html, /Only an approximate amount is asked for first/);
  assert.doesNotMatch(html, /The rent, a standing order/);
  assert.match(html, /<p class="wait-title"><strong>Example_Power<\/strong><\/p>\s*<p class="hint">Due [^<]*\. Enter the amount\. Estimate: CHF 120\.00/);
  assert.equal((html.match(/badge-waiting/g) ?? []).length, 1, 'only the waiting entry is marked');
  assert.match(html, /Waiting for the amount/);
  assert.equal((html.match(/Next booking/g) ?? []).length, 1, 'the running rent has its next booking, the waiting cost has none');
}));

test('both languages name the fixed costs the same everywhere', () => {
  for (const language of ['de', 'en']) {
    const all = { de, en }[language];
    assert.equal(all['more.link_repeating'], all['repeating.title']);
    assert.equal(all['year.repeating_link'], all['repeating.title']);
    assert.equal(all['repeating.list_label'], all['repeating.title']);
  }
});

test('the overview rows of waiting fixed costs are touch targets with the amount on its own line', () => withHome(async ({ call, members }) => {
  people(members);
  await send(call, 'POST', '/api/repeating', web({ approx: true, purpose: 'Example_Power', amount: 12000 }));
  await send(call, 'POST', '/api/repeating', web({ approx: true, purpose: 'Example_Water', amount: 9000 }));
  const html = (await call('/')).body;
  assert.equal((html.match(/class="wait-link"/g) ?? []).length, 2);
  assert.match(html, /<span class="hint">Estimate CHF 120\.00<\/span>/, 'never booked: an estimate, not a last bill');
  assert.match(CSS, /\.wait-link \{[^}]*min-height: 44px/);
  assert.match(CSS, /\.wait-link \.hint \{[^}]*white-space: nowrap/);
}));

test('the standard split page is one column with the save button under the fields, and says the sum rule once', () => withHome(async ({ call, members }) => {
  people(members);
  const html = (await call('/more/split')).body;
  assert.match(html, /<form id="split-default" class="split-form"/);
  assert.doesNotMatch(html, /page-cols/);
  assert.doesNotMatch(html, /add up to 100/, 'the error says it when it is true');
  assert.ok(html.indexOf('id="percent_1"') < html.indexOf('type="submit"'));
  assert.match(CSS, /\.split-default-percent\[hidden\] \{ display: none/);
  assert.match(CSS, /\.split-default-percent \{[^}]*flex-direction: column;[^}]*gap: 14px/);
  assert.equal(evenPercent([1, 2]).get(1), 50);
}));

test('the year view projects a direct entry with the same weighing as the booking', async () => {
  const { buildYear } = await import('../public/lib/repeat.js');
  const entry = { id: 1, kind: 'expense', amount: 200000, paid_by: 1, split: EQUAL, direct: 1, period_of: 'same', weekend: 'on', first_day: '2026-12-01', last_day: null, day_of_month: 1, interval_months: 1, paused: 0, skip_before: null, booked: [] };
  const members = [{ id: 1, moved_in: null, moved_out: null }, { id: 2, moved_in: '2026-12-20', moved_out: null }];
  const view = buildYear({ year: 2026, today: '2026-12-05', members, expenses: [], settlements: [], entries: [entry], from: '2026-12-01' });
  const mara = view.months.at(-1).members.find(row => row.member === 2);
  assert.equal(mara.planned.owed, 38709);
});

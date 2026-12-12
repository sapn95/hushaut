// Budgets: the store (what holds from which month, versions, validation, the
// history), the arithmetic that is shared with the month view, and the pages
// and routes against a real server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, NORA, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';
import { NOW, clientId, thrown, withLedger } from './fixtures/ledger.mjs';
import { shiftMonth, standing } from '../src/store/budgets.mjs';
import { StaleError, ValidationError } from '../src/store/errors.mjs';
import { CATEGORIES } from '../src/store/expenses.mjs';

const MARA_JWT = () => token({ email: MARA });
const people = members => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
};
const item = (category, amount, version = 0) => ({ category, amount, version });
const setIn = ({ stores, ctx }, month, items, by = 1) => stores.budgets.set({ month, items }, ctx(by));

test('standing: none without a budget, ok below 80 percent, warn from 80 up to and including 100, over beyond', () => {
  assert.deepEqual(standing(500, null), { state: 'none', left: 0, over: 0 });
  assert.deepEqual(standing(500, 0), { state: 'none', left: 0, over: 0 });
  assert.deepEqual(standing(7999, 10000), { state: 'ok', left: 2001, over: 0 });
  assert.deepEqual(standing(8000, 10000), { state: 'warn', left: 2000, over: 0 });
  assert.deepEqual(standing(10000, 10000), { state: 'warn', left: 0, over: 0 });
  assert.deepEqual(standing(10001, 10000), { state: 'over', left: 0, over: 1 });
  assert.deepEqual(standing(0, 10000), { state: 'ok', left: 10000, over: 0 });
});

test('shiftMonth moves across a year in both directions', () => {
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2027-01', -1), '2026-12');
  assert.equal(shiftMonth('2026-03', -3), '2025-12');
  assert.equal(shiftMonth('2026-12', 0), '2026-12');
});

test('a budget holds from its month on: a raise in March does not rewrite January, and no budget is not a budget of 0', () => withLedger(env => {
  const { stores } = env;
  assert.equal(stores.budgets.inForce('2026-12').size, 0);
  assert.deepEqual(setIn(env, '2026-12', [item('groceries', 40000), item('drinks', 0)]), { changed: 1 }, 'drinks had none and stays without: nothing is written');
  assert.deepEqual(setIn(env, '2027-03', [item('groceries', 50000, 1)]), { changed: 1 });
  const at = month => stores.budgets.inForce(month).get('groceries');
  assert.deepEqual(at('2026-12'), { amount: 40000, from_month: '2026-12' });
  assert.deepEqual(at('2027-02'), { amount: 40000, from_month: '2026-12' });
  assert.deepEqual(at('2027-03'), { amount: 50000, from_month: '2027-03' });
  assert.deepEqual(at('2030-01'), { amount: 50000, from_month: '2027-03' });
  assert.deepEqual(stores.budgets.list(), [
    { category: 'groceries', from_month: '2026-12', amount: 40000, version: 1 },
    { category: 'groceries', from_month: '2027-03', amount: 50000, version: 2 },
  ]);
  // Taking a budget away from a month on is a row of 0, and the months before keep theirs.
  setIn(env, '2027-06', [item('groceries', 0, 2)]);
  assert.equal(stores.budgets.inForce('2027-05').get('groceries').amount, 50000);
  assert.equal(stores.budgets.inForce('2027-06').has('groceries'), false);
  // Setting the same month again is a change of that row, not a second one.
  setIn(env, '2027-06', [item('groceries', 45000, 3)]);
  assert.equal(stores.budgets.list().filter(r => r.from_month === '2027-06').length, 1);
  assert.equal(stores.budgets.inForce('2027-06').get('groceries').amount, 45000);
}));

test('an amount that does not change the budget in force writes nothing, no row and no history', () => withLedger(env => {
  setIn(env, '2026-12', [item('groceries', 40000)]);
  const rows = env.db.get('SELECT COUNT(*) AS n FROM op').n;
  assert.deepEqual(setIn(env, '2027-01', [item('groceries', 40000, 1)]), { changed: 0 }, 'it already is 400 in January');
  assert.equal(env.db.get('SELECT COUNT(*) AS n FROM op').n, rows);
  assert.equal(env.stores.budgets.list().length, 1);
}));

test('the version is one counter per category: a stale writer is refused, and nothing of its other items is written', () => withLedger(env => {
  const { stores } = env;
  setIn(env, '2026-12', [item('groceries', 40000), item('fixed', 200000)]);
  setIn(env, '2026-12', [item('groceries', 42000, 1)], 2);
  const stale = thrown(() => setIn(env, '2026-12', [item('fixed', 210000, 1), item('groceries', 43000, 1)]));
  assert.ok(stale instanceof StaleError);
  assert.equal(stale.current, 2, 'the answer names the stored version');
  assert.equal(stores.budgets.inForce('2026-12').get('fixed').amount, 200000, 'the item that was right is not written either');
  assert.equal(stores.budgets.inForce('2026-12').get('groceries').amount, 42000);
  assert.ok(thrown(() => setIn(env, '2026-12', [item('drinks', 1000, 1)])) instanceof StaleError, 'a category that never had a budget is at version 0');
  // The page's version of a category is the highest of all its rows, also one that starts later.
  setIn(env, '2027-05', [item('groceries', 50000, 2)]);
  assert.equal(stores.budgets.view('2026-12').find(r => r.category === 'groceries').version, 3);
}));

test('every wrong input names its field and key, and nothing is written', () => withLedger(env => {
  const refused = (input, field, key) => {
    const err = thrown(() => env.stores.budgets.set(input, env.ctx(1)));
    assert.ok(err instanceof ValidationError, JSON.stringify(input));
    assert.deepEqual([err.field, err.key], [field, key], JSON.stringify(input));
  };
  const ok = [item('groceries', 1000)];
  refused(null, 'month', 'error.budget.month');
  refused({ month: '2026-13', items: ok }, 'month', 'error.budget.month');
  refused({ month: '2026-11', items: ok }, 'month', 'error.budget.month');
  refused({ month: '2028-01', items: ok }, 'month', 'error.budget.month');
  refused({ month: '2026-12' }, 'items', 'error.budget.items');
  refused({ month: '2026-12', items: [] }, 'items', 'error.budget.items');
  refused({ month: '2026-12', items: [...CATEGORIES, 'x'].map(c => item(c, 1)) }, 'items', 'error.budget.items');
  refused({ month: '2026-12', items: [item('rent', 1000)] }, 'items', 'error.budget.category');
  refused({ month: '2026-12', items: [item('groceries', 1000), item('groceries', 2000)] }, 'items', 'error.budget.category');
  refused({ month: '2026-12', items: [null] }, 'items', 'error.budget.category');
  for (const amount of [-1, 1.5, 10_000_001, '100', null]) refused({ month: '2026-12', items: [item('going_out', amount)] }, 'amount_going_out', 'error.budget.amount');
  for (const version of [-1, 1.5, '1', undefined]) refused({ month: '2026-12', items: [{ category: 'groceries', amount: 1, version }] }, 'version', 'error.version.missing');
  assert.equal(env.stores.budgets.list().length, 0);
  assert.equal(thrown(() => env.stores.budgets.set({ month: '2027-12', items: ok }, env.ctx(1))), undefined, 'a year ahead is the limit: December 2027 is the last month allowed in December 2026');
  assert.equal(thrown(() => env.stores.budgets.set({ month: '2028-01', items: [item('going_out', 5)] }, { by: 1, now: new Date('2026-12-31T23:30:00Z') })), undefined, 'in the zone of the household it is already January 2027 on the last evening of 2026, so one more month is allowed');
  assert.throws(() => env.stores.budgets.set({ month: '2026-12', items: ok }, { by: 9, now: NOW }), TypeError, 'a writer who is no member of the household');
  assert.throws(() => env.stores.budgets.inForce('2026-13'), ValidationError);
  assert.throws(() => env.stores.budgets.view('nope'), ValidationError);
}));

test('a change is a history row with the category, the month and the amounts before and after, by whom and when', () => withLedger(env => {
  setIn(env, '2026-12', [item('groceries', 40000)], 2);
  setIn(env, '2027-01', [item('groceries', 0, 1)], 1);
  const rows = env.stores.ledger.recent(5).filter(op => op.entity === 'budget');
  assert.deepEqual(rows.map(op => [op.action, op.by, op.entity_id]), [['clear', 1, null], ['set', 2, null]]);
  assert.deepEqual(rows[1].before, { category: 'groceries', from_month: null, amount: 0 });
  assert.deepEqual(rows[1].after, { category: 'groceries', from_month: '2026-12', amount: 40000 });
  assert.deepEqual(rows[0].before, { category: 'groceries', from_month: '2026-12', amount: 40000 });
  assert.deepEqual(rows[0].after, { category: 'groceries', from_month: '2027-01', amount: 0 });
}));

test('what counts against a budget is what the month view attributes to that month: a period expense by its month cut', () => withLedger(env => {
  const { stores } = env;
  // 62 days over December and January: half of it counts in each month.
  env.expense({ amount: 31000, category: 'fixed', day: '2026-12-04', period: { from: '2026-12-01', to: '2027-01-31' }, purpose: 'Example_Internet' });
  env.expense({ amount: 1000, category: 'drinks', day: '2026-12-02' });
  env.expense({ amount: 2000, category: 'groceries', day: '2026-12-03' });
  setIn(env, '2026-12', [item('fixed', 20000)]);
  const rowOf = (month, category) => stores.budgets.view(month).find(r => r.category === category);
  assert.equal(rowOf('2026-12', 'fixed').spent, 15500);
  assert.equal(rowOf('2027-01', 'fixed').spent, 15500, 'the same expense counts in January as the year view says');
  for (const month of ['2026-12', '2027-01']) {
    const byCategory = new Map(stores.ledger.monthTotals(month).byCategory.map(r => [r.category, r.amount]));
    for (const row of stores.budgets.view(month)) assert.equal(row.spent, byCategory.get(row.category) ?? 0, `${month} ${row.category}`);
  }
  assert.deepEqual(stores.budgets.view('2026-12').map(r => r.category), CATEGORIES, 'one row per category in the order of the list');
  assert.equal(rowOf('2026-12', 'fixed').budget, 20000);
  assert.equal(rowOf('2026-12', 'drinks').budget, null);
  // A deleted expense is not counted.
  const gone = env.expense({ amount: 9000, category: 'drinks', day: '2026-12-02' });
  stores.expenses.remove(gone.id, { version: 1 }, env.ctx(1));
  assert.equal(rowOf('2026-12', 'drinks').spent, 1000);
}));

test('the average of the last three months counts only months from the start of the household on, and is null before there is one', () => withLedger(env => {
  const { stores, db } = env;
  const average = category => stores.budgets.view('2026-12').find(r => r.category === category).average;
  assert.equal(average('groceries'), null, 'the household starts this month: nothing to compare with');
  db.run("UPDATE household SET start_month = '2026-09', open_month = '2026-09' WHERE id = 1");
  env.expense({ amount: 3000, category: 'groceries', day: '2026-09-05' });
  env.expense({ amount: 6000, category: 'groceries', day: '2026-10-05' });
  env.expense({ amount: 9000, category: 'groceries', day: '2026-11-05' });
  env.expense({ amount: 900, category: 'drinks', day: '2026-11-06' });
  env.expense({ amount: 5000, category: 'groceries', day: '2026-12-02' });
  assert.equal(average('groceries'), 6000, 'September, October and November, and not December itself');
  assert.equal(average('drinks'), 300);
  assert.equal(average('other'), 0, 'a month with nothing is a month of 0');
  db.run("UPDATE household SET start_month = '2026-10', open_month = '2026-10' WHERE id = 1");
  assert.equal(average('groceries'), 7500, 'two months since the start: (6000 + 9000) / 2');
  assert.equal(average('drinks'), 450);
  db.run("UPDATE household SET start_month = '2026-11', open_month = '2026-11' WHERE id = 1");
  assert.equal(average('groceries'), 9000);
  db.run("UPDATE household SET start_month = '2026-12', open_month = '2026-12' WHERE id = 1");
  assert.equal(average('groceries'), null);
  // The mean is rounded to whole Rappen.
  db.run("UPDATE household SET start_month = '2026-10', open_month = '2026-10' WHERE id = 1");
  db.run("UPDATE expense SET amount = 6001 WHERE day = '2026-10-05'");
  assert.equal(average('groceries'), 7501, '(6001 + 9000) / 2 = 7500.5, rounded up');
}));

test('a household sees its own budgets only, and SQL refuses a row that crosses households', () => withLedger(env => {
  const { db, root } = env;
  db.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (2, 'Example_Other', '2026-12', '2026-12', 'now')");
  db.run("INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (9, 2, 'Noah', 'NO', 'de', 'admin', 'now')");
  setIn(env, '2026-12', [item('groceries', 40000)]);
  assert.equal(root.forHousehold(2).budgets.list().length, 0);
  assert.equal(root.forHousehold(2).budgets.inForce('2026-12').size, 0);
  const insert = (household, by) => db.run("INSERT INTO budget (household_id, category, from_month, amount, version, set_by, set_at) VALUES (?, 'drinks', '2026-12', 100, 1, ?, 'now')", household, by);
  assert.match(thrown(() => insert(2, 1)).message, /crosses households/);
  assert.match(thrown(() => insert(7, null)).message, /crosses households/);
  assert.equal(thrown(() => insert(2, 9)), undefined);
  assert.match(thrown(() => db.run("UPDATE budget SET household_id = 1 WHERE household_id = 2")).message, /crosses households/);
  assert.match(thrown(() => db.run("UPDATE budget SET amount = -1 WHERE household_id = 2")).message, /CHECK/);
  assert.match(thrown(() => db.run("UPDATE budget SET from_month = '2026-13' WHERE household_id = 2")).message, /CHECK/);
  assert.match(thrown(() => db.run("UPDATE budget SET version = 0 WHERE household_id = 2")).message, /CHECK/);
}));

test('the export holds the budgets, oldest month first per category, and nothing else of them', () => withLedger(env => {
  setIn(env, '2027-03', [item('groceries', 50000)], 2);
  setIn(env, '2026-12', [item('groceries', 40000, 1), item('drinks', 3000)]);
  assert.deepEqual(env.stores.exporter.data().budgets, [
    { category: 'drinks', from_month: '2026-12', amount: 3000, set_by: 1, set_at: NOW.toISOString() },
    { category: 'groceries', from_month: '2026-12', amount: 40000, set_by: 1, set_at: NOW.toISOString() },
    { category: 'groceries', from_month: '2027-03', amount: 50000, set_by: 2, set_at: NOW.toISOString() },
  ]);
}));

/** An expense through the store of household 1, for the page tests. */
const book = (stores, amount, category, day = '2026-12-04') => stores.expenses.create({
  client_id: clientId(), amount, purpose: `Example_${category}`, day, category, paid_by: 1, split: { mode: 'equal', members: [1, 2] },
}, { by: 1, now: NOW });

/** The bar of a category on the overview: its class, its numbers and its words, as text. */
function barOf(html, label) {
  const bar = [...html.matchAll(/<div class="(bar[^"]*)"><span class="bar-label">([^<]*)<\/span>([\s\S]*?)<\/div>/g)].find(m => m[2] === label);
  assert.ok(bar, `no bar for ${label}`);
  return {
    cls: bar[1],
    value: /<span class="bar-value">([^<]*)</.exec(bar[3])[1],
    meter: /<meter aria-hidden="true" ([^>]*)>/.exec(bar[3])[1],
    state: /<span class="bar-state">([^<]*)</.exec(bar[3])?.[1] ?? null,
  };
}

test('overview: each category with a budget shows spent, the budget and what is left, and the bar changes state at 80 percent and past 100, in words as well', () => withHome(async ({ call, members, stores }) => {
  people(members);
  book(stores, 38000, 'groceries');
  book(stores, 5000, 'drinks');
  book(stores, 1000, 'household');
  book(stores, 6000, 'fixed');
  stores.budgets.set({ month: '2026-12', items: [item('groceries', 40000), item('drinks', 4000), item('going_out', 20000), item('fixed', 20000)] }, { by: 1, now: NOW });
  const html = (await call('/')).body;
  assert.deepEqual(barOf(html, 'Lebensmittel'), { cls: 'bar bar-warn', value: '380.00', meter: 'min="0" max="40000" value="38000"', state: 'von CHF 400.00 · noch CHF 20.00 · fast aufgebraucht' });
  assert.deepEqual(barOf(html, 'Getränke'), { cls: 'bar bar-over', value: '50.00', meter: 'min="0" max="4000" value="4000"', state: 'von CHF 40.00 · CHF 10.00 darüber' });
  assert.deepEqual(barOf(html, 'Fixkosten'), { cls: 'bar bar-ok', value: '60.00', meter: 'min="0" max="20000" value="6000"', state: 'von CHF 200.00 · noch CHF 140.00' });
  assert.deepEqual(barOf(html, 'Ausgang'), { cls: 'bar bar-ok', value: '0.00', meter: 'min="0" max="20000" value="0"', state: 'von CHF 200.00 · noch CHF 200.00' }, 'a budget without spending still has its bar');
  const plain = barOf(html, 'Haushalt');
  assert.deepEqual([plain.cls, plain.value, plain.state], ['bar', '10.00', null], 'spending without a budget shows as it always did');
  assert.match(plain.meter, /^min="0" max="\d+" value="1000"$/);
  assert.deepEqual([...html.matchAll(/<span class="bar-label">([^<]*)<\/span>/g)].map(m => m[1]), ['Lebensmittel', 'Fixkosten', 'Getränke', 'Haushalt', 'Ausgang'], 'the biggest spending first, a budget without spending last');
  assert.match(html, /<a href="\/h\/1\/budgets">Budgets verwalten<\/a>/);
  const english = (await call('/', { jwt: MARA_JWT() })).body;
  assert.equal(barOf(english, 'Groceries').state, 'of CHF 400.00 · CHF 20.00 left · almost used up');
  assert.equal(barOf(english, 'Drinks').state, 'of CHF 40.00 · CHF 10.00 over');
}));

test('overview: with no budget at all the month card is what it was, and with budgets but no spending it still shows them', () => withHome(async ({ call, members, stores }) => {
  people(members);
  const empty = (await call('/')).body;
  assert.match(empty, /In diesem Monat gibt es noch keine Ausgabe\./);
  assert.match(empty, /Budgets verwalten/);
  book(stores, 1000, 'other');
  assert.equal(/bar-state|bar-ok|bar-warn|bar-over/.test((await call('/')).body), false);
  stores.budgets.set({ month: '2026-12', items: [item('groceries', 1000)] }, { by: 1, now: NOW });
  assert.match((await call('/')).body, /<span class="bar-label">Lebensmittel<\/span><span class="bar-value">0\.00<\/span>/, 'a budget without spending still has its bar');
}));

test('overview: a budget of an earlier month still holds, one of a later month does not yet', () => withHome(async ({ call, members, stores }) => {
  people(members);
  book(stores, 1000, 'groceries');
  stores.budgets.set({ month: '2027-01', items: [item('groceries', 5000)] }, { by: 1, now: NOW });
  assert.equal(barOf((await call('/')).body, 'Lebensmittel').state, null, 'it holds from January, this is December');
  stores.budgets.set({ month: '2026-12', items: [item('groceries', 9000, 1)] }, { by: 1, now: NOW });
  assert.equal(barOf((await call('/')).body, 'Lebensmittel').state, 'von CHF 90.00 · noch CHF 80.00');
}));

test('overview: a change of a budget is among the recent changes, as a sentence that says who, which category and what amount, and links to the page', () => withHome(async ({ call, members }) => {
  people(members);
  const body = { month: '2026-12', items: [item('groceries', 40000)] };
  assert.equal((await call('/api/budgets', { method: 'PUT', body, jwt: MARA_JWT() })).status, 200);
  const mine = (await call('/', { jwt: MARA_JWT() })).body;
  assert.match(mine, /<a href="\/h\/1\/budgets">You set the budget “Groceries” to CHF 400\.00<\/a>/);
  const his = (await call('/')).body;
  assert.match(his, /<a href="\/h\/1\/budgets">Mara hat das Budget «Lebensmittel» auf CHF 400\.00 gesetzt<\/a>/);
  await call('/api/budgets', { method: 'PUT', body: { month: '2027-01', items: [item('groceries', 0, 1)] } });
  assert.match((await call('/')).body, /Du hast das Budget «Lebensmittel» aufgehoben/);
}));

test('the budget page: one row per category with the amount in force, this month\'s spending, the average hint and since when; a month field', () => withHome(async ({ call, members, stores, db }) => {
  people(members);
  db.run("UPDATE household SET start_month = '2026-09', open_month = '2026-09' WHERE id = 1");
  book(stores, 6000, 'groceries', '2026-10-05');
  book(stores, 3000, 'groceries', '2026-11-05');
  book(stores, 1250, 'groceries');
  stores.budgets.set({ month: '2026-12', items: [item('groceries', 40050)] }, { by: 1, now: NOW });
  const html = (await call('/budgets')).body;
  const fields = [...html.matchAll(/<input id="amount_([a-z_]+)" name="amount_[a-z_]+"[^>]*>/g)];
  assert.deepEqual(fields.map(m => m[1]), CATEGORIES);
  const groceries = fields[0][0];
  assert.match(groceries, /value="400\.50"/);
  assert.match(groceries, /data-version="1"/);
  assert.match(groceries, /inputmode="decimal"/);
  assert.match(fields[1][0], /placeholder="kein Budget"/);
  assert.match(fields[1][0], / value=""/, 'no budget is an empty field');
  assert.match(fields[1][0], /data-version="0"/);
  assert.match(html, /Dieser Monat: CHF 12\.50\. Schnitt der letzten drei Monate: CHF 30\.00\. Gilt seit Dezember 2026\./);
  assert.match(html, /<input id="month" name="month"[^>]*type="month" value="2026-12"/);
  assert.match(html, /<form id="budgets" class="page-cols" data-categories="groceries,drinks,household,fixed,going_out,other"/);
  assert.match(html, /<script type="module" src="[^"]*budgets\.js"><\/script>/);
  assert.doesNotMatch(html, /Gespeichert\./);
  assert.match((await call('/budgets?saved=1')).body, /Gespeichert\./);
  // The same page in English, and a household that has no earlier month yet.
  const english = (await call('/budgets', { jwt: MARA_JWT() })).body;
  assert.match(english, /This month: CHF 12\.50\. Average of the last three months: CHF 30\.00\. Holds since December 2026\./);
  db.run("UPDATE household SET start_month = '2026-12', open_month = '2026-12' WHERE id = 1");
  assert.match((await call('/budgets')).body, /Es gibt noch keinen vollen Monat zum Vergleichen\./);
}));

test('the budget API: any member sets budgets, a stale version is a 409 with the stored one, and a wrong field is a 400 naming it; a stranger sees nothing', () => withHome(async ({ call, members, db }) => {
  people(members);
  const put = (body, jwt) => call('/api/budgets', { method: 'PUT', body, ...(jwt ? { jwt } : {}) });
  const ok = await put({ month: '2026-12', items: [item('groceries', 40000), item('drinks', 3000)] }, MARA_JWT());
  assert.deepEqual([ok.status, JSON.parse(ok.body)], [200, { changed: 2 }]);
  const stale = await put({ month: '2026-12', items: [item('groceries', 41000, 0)] });
  assert.equal(stale.status, 409);
  assert.deepEqual([JSON.parse(stale.body).field, JSON.parse(stale.body).current], ['version', 1]);
  const bad = await put({ month: '2026-12', items: [item('going_out', -5)] });
  assert.equal(bad.status, 400);
  assert.equal(JSON.parse(bad.body).field, 'amount_going_out');
  assert.equal((await put({ month: '2026-12', items: [item('groceries', 41000, 1)] })).status, 200);
  assert.deepEqual(db.all('SELECT category, from_month, amount, set_by FROM budget ORDER BY category'), [
    { category: 'drinks', from_month: '2026-12', amount: 3000, set_by: 2 },
    { category: 'groceries', from_month: '2026-12', amount: 41000, set_by: 1 },
  ]);
  assert.equal((await call('/budgets', { jwt: token({ email: NORA }) })).status, 404, 'no member of the household, no household');
  assert.equal((await call('/api/budgets', { method: 'PUT', body: {}, jwt: token({ email: NORA }) })).status, 404);
  assert.equal((await call('/api/budgets', { method: 'PUT', body: {}, site: 'cross-site' })).status, 403, 'a write from another site is refused like every write');
}));

test('a GET of the budget page and of the overview writes nothing', () => withHome(async ({ call, members, db }) => {
  people(members);
  const rows = () => [db.get('SELECT COUNT(*) AS n FROM budget').n, db.get('SELECT COUNT(*) AS n FROM op').n];
  const before = rows();
  await call('/budgets');
  await call('/budgets?saved=1');
  await call('/');
  assert.deepEqual(rows(), before);
}));

test('the More page links to the budgets, in the planning card', () => withHome(async ({ call, members }) => {
  people(members);
  const html = (await call('/more')).body;
  assert.match(html, /<a class="menu-row" href="\/h\/1\/budgets"><span class="menu-label">Budgets<\/span>/);
  assert.deepEqual([...html.matchAll(/class="menu-row" href="([^"]*)"/g)].map(m => m[1]).slice(1, 8), ['/h/1/repeating', '/h/1/year', '/h/1/budgets', '/h/1/list', '/h/1/chores', '/h/1/notes', '/h/1/close'], 'in the planning card, after the year view');
}));

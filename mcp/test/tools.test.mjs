// Every tool against the real app, started in-process: AUTH_MODE=none for the
// plain reads and writes, the fixture's Access sign-in (with a token command)
// for the signed-in ones. Each write is followed by the read that shows it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEV_EMAIL } from '../../src/config.mjs';
import { MARA, dataOf, session, token, tempDir, tokenScript, withAppAt, wordsOf } from './harness.mjs';

/** An environment for a session against the app at `url`. */
const envFor = (url, extra = {}) => ({ HUSHAUT_URL: url, ...extra });

test('hushaut_households and the household profile: the only household is used without being named', () => withAppAt(async ({ url }) => {
  const s = await session(envFor(url));
  const result = await s.tool('hushaut_households');
  assert.ok(!result.isError);
  assert.deepEqual(dataOf(result).households, [{ id: 1, name: 'Example_Home', your_member_id: 1 }]);
  assert.deepEqual(result.structuredContent, dataOf(result));
  // The household is found by itself.
  const balance = await s.tool('hushaut_balance');
  assert.equal(dataOf(balance).household, 1);
}, { auth: 'none' }));

test('a person in several households has to name one, and a pinned household cannot be changed by the model', () => withAppAt(async ({ url, stores }) => {
  stores.access.createHousehold({ email: DEV_EMAIL, household: 'Example_Second', name: 'Luca', short: 'LU', language: 'en' }, new Date('2026-12-05T10:00:00Z'));
  const s = await session(envFor(url));
  const asked = await s.tool('hushaut_balance');
  assert.equal(asked.isError, true);
  assert.match(wordsOf(asked), /several households/);
  assert.deepEqual(dataOf(asked).households.map(h => [h.id, h.name]), [[1, 'Example_Home'], [2, 'Example_Second']]);
  assert.equal(dataOf(await s.tool('hushaut_balance', { household: 2 })).household, 2);
  // The second household has one member: Mara does not exist there.
  assert.equal((await s.tool('hushaut_expense_add', { amount: '1', purpose: 'Example_X', paid_by: 'Mara', household: 2 })).isError, true);
  const pinned = await session(envFor(url, { HUSHAUT_HOUSEHOLD: '1' }));
  assert.equal(dataOf(await pinned.tool('hushaut_balance')).household, 1);
  assert.equal(dataOf(await pinned.tool('hushaut_balance', { household: 1 })).household, 1);
  const moved = await pinned.tool('hushaut_balance', { household: 2 });
  assert.equal(moved.isError, true);
  assert.match(wordsOf(moved), /fixed by the setup/);
  // A household the person is not in is the app's 404.
  const stranger = await session(envFor(url));
  const missing = await stranger.tool('hushaut_balance', { household: 9 });
  assert.match(wordsOf(missing), /Not found/);
}, { auth: 'none' }));

test('balance, expenses, expense, list, chores and calendar read what the app holds, with names and CHF amounts', () => withAppAt(async ({ url }) => {
  const s = await session(envFor(url));
  const booked = await s.tool('hushaut_expense_add', { amount: '42.50', purpose: 'Example_Groceries', category: 'groceries', date: '2026-12-03' });
  assert.ok(!booked.isError, wordsOf(booked));
  assert.equal(dataOf(booked).expense.amount, '42.50');
  assert.match(wordsOf(booked), /Entered expense 1: 42\.50 CHF on 2026-12-03/);

  const balance = dataOf(await s.tool('hushaut_balance'));
  assert.deepEqual(balance.balances, [{ member: 'Luca', balance: '21.25' }, { member: 'Mara', balance: '-21.25' }]);
  assert.deepEqual(balance.payments, [{ from: 'Mara', to: 'Luca', amount: '21.25' }]);
  assert.equal(balance.currency, 'CHF');
  // Who "I" am, which month the count starts in, and the household's today.
  assert.deepEqual([balance.you, balance.open_month, balance.today], ['Luca', '2026-12', '2026-12-05']);
  // The count starts at the open month and runs to the end of the books: the sentence says so.
  assert.match(wordsOf(await s.tool('hushaut_balance')), /counted from the start of the open month 2026-12.*including every later booking/);
  assert.equal(dataOf(await s.tool('hushaut_expenses')).today, '2026-12-05');

  const list = dataOf(await s.tool('hushaut_expenses'));
  assert.deepEqual([list.count, list.total, list.expenses[0].purpose, list.expenses[0].paid_by, list.expenses[0].split], [1, '42.50', 'Example_Groceries', 'Luca', { mode: 'equal', members: ['Luca', 'Mara'] }]);
  const one = dataOf(await s.tool('hushaut_expense', { id: 1 }));
  assert.deepEqual(one.expense.shares, [{ member: 'Luca', amount: '21.25' }, { member: 'Mara', amount: '21.25' }]);
  assert.equal(one.expense.deleted, false);

  await s.tool('hushaut_list_add', { name: 'Example_Milk', quantity: '2 l' });
  const shopping = dataOf(await s.tool('hushaut_list'));
  assert.deepEqual(shopping.to_buy.map(i => [i.text, i.note, i.added_by]), [['Example_Milk', '2 l', 'Luca']]);

  await s.tool('hushaut_event_add', { title: 'Example_Dinner', start: '2026-12-10T19:00', end: '2026-12-10T21:30', category: 'outing' });
  const cal = dataOf(await s.tool('hushaut_calendar', { from: '2026-12-01', to: '2026-12-31' }));
  assert.deepEqual(cal.events.map(e => [e.title, e.start_day, e.start_time, e.end_time, e.category, e.people]), [['Example_Dinner', '2026-12-10', '19:00', '21:30', 'outing', 'everyone']]);
  // The default window is today and 13 days on.
  assert.deepEqual([dataOf(await s.tool('hushaut_calendar')).from, dataOf(await s.tool('hushaut_calendar')).to], ['2026-12-05', '2026-12-18']);

  const chores = dataOf(await s.tool('hushaut_chores'));
  assert.equal(chores.week, '2026-11-30');
  assert.deepEqual(chores.chores, []);
}, { auth: 'none' }));

test('the chores of the week say who holds them and whether they are done', () => withAppAt(async ({ url, stores }) => {
  const ctx = { by: 1, now: new Date('2026-12-05T10:00:00Z') };
  const bound = stores.forHousehold(1);
  const made = bound.chores.create({ name: 'Example_Vacuum', note: '', members: [1, 2], start_week: '2026-11-30' }, ctx);
  const s = await session(envFor(url));
  let chores = dataOf(await s.tool('hushaut_chores')).chores;
  assert.deepEqual(chores.map(c => [c.name, c.holder, c.status, c.done_by]), [['Example_Vacuum', 'Luca', 'open', null]]);
  bound.chores.mark(made.id, { week: '2026-11-30', action: 'done', version: 0 }, ctx);
  chores = dataOf(await s.tool('hushaut_chores')).chores;
  assert.deepEqual([chores[0].status, chores[0].done_by], ['done', 'Luca']);
}, { auth: 'none' }));

test('expenses by range and category, newest first, with a limit that says more exist', () => withAppAt(async ({ url }) => {
  const s = await session(envFor(url));
  for (const [amount, purpose, date, category] of [['10', 'Example_One', '2026-12-01', 'groceries'], ['20', 'Example_Two', '2026-12-02', 'drinks'], ['30.5', 'Example_Three', '2026-12-04', 'groceries']]) {
    assert.ok(!(await s.tool('hushaut_expense_add', { amount, purpose, date, category })).isError);
  }
  const all = await s.tool('hushaut_expenses', { from: '2026-12-02', to: '2026-12-31', limit: 1 });
  assert.deepEqual(dataOf(all).expenses.map(e => e.purpose), ['Example_Three']);
  assert.equal(dataOf(all).count, 2);
  assert.match(wordsOf(all), /More exist/);
  assert.equal(dataOf(await s.tool('hushaut_expenses', { category: 'groceries' })).total, '40.50');
  assert.equal(dataOf(await s.tool('hushaut_expenses', { month: '2026-11' })).count, 0);
  for (const bad of [{ month: '2026-12', from: '2026-12-01', to: '2026-12-02' }, { from: '2026-12-01' }, { from: '2026-12-05', to: '2026-12-01' }, { from: '2025-01-01', to: '2026-12-31' }]) {
    const refused = await s.tool('hushaut_expenses', bad);
    assert.equal(refused.isError, true, JSON.stringify(bad));
  }
}, { auth: 'none' }));

test('hushaut_list_add puts an item on the list once, and says when it was there', () => withAppAt(async ({ url }) => {
  const s = await session(envFor(url));
  const first = await s.tool('hushaut_list_add', { name: '  Example_Bread ', note: 'whole grain', quantity: '1' });
  assert.equal(dataOf(first).added, true);
  assert.deepEqual([dataOf(first).item.text, dataOf(first).item.note], ['Example_Bread', '1, whole grain']);
  const again = await s.tool('hushaut_list_add', { name: 'example_bread' });
  assert.equal(dataOf(again).added, false);
  assert.match(wordsOf(again), /Not added as a new item.*If it was in the cart, it is back on the list now/);
  assert.equal(dataOf(await s.tool('hushaut_list')).to_buy.length, 1);
  assert.equal((await s.tool('hushaut_list_add', { name: 'x', quantity: 'y'.repeat(40), note: 'z'.repeat(60) })).isError, true);
}, { auth: 'none' }));

test('hushaut_expense_add: payer and split by name, a number amount, the default day is today, and a request_id makes a repeat harmless', () => withAppAt(async ({ url }) => {
  const s = await session(envFor(url));
  const first = await s.tool('hushaut_expense_add', { amount: 12.5, purpose: 'Example_Taxi', paid_by: 'mara', split: { mode: 'equal', members: ['LU'] } });
  assert.ok(!first.isError, wordsOf(first));
  const row = dataOf(first).expense;
  assert.deepEqual([row.amount, row.paid_by, row.day, row.category, row.split], ['12.50', 'Mara', '2026-12-05', 'other', { mode: 'equal', members: ['Luca'] }]);
  const requestId = dataOf(first).request_id;
  assert.match(requestId, /^[0-9a-f]{32}$/);
  const repeat = await s.tool('hushaut_expense_add', { amount: 12.5, purpose: 'Example_Taxi', paid_by: 'mara', split: { mode: 'equal', members: ['LU'] }, request_id: requestId });
  assert.equal(dataOf(repeat).entered, false);
  assert.equal(dataOf(repeat).expense.id, row.id);
  assert.equal(dataOf(await s.tool('hushaut_expenses')).count, 1);
  // The same request_id with other values is the app's conflict, not a second booking.
  const clash = await s.tool('hushaut_expense_add', { amount: '13', purpose: 'Example_Taxi', paid_by: 'mara', split: { mode: 'equal', members: ['LU'] }, request_id: requestId });
  assert.equal(clash.isError, true);
  assert.match(wordsOf(clash), /saved before, with other values/);
  assert.doesNotMatch(wordsOf(clash), /Nothing was saved/);
  assert.equal(dataOf(await s.tool('hushaut_expenses')).count, 1);
  // The only split mode is the default: "mode" may be left out.
  const bare = await s.tool('hushaut_expense_add', { amount: '3', purpose: 'Example_Bare', split: { members: ['Mara'] } });
  assert.ok(!bare.isError, wordsOf(bare));
  assert.deepEqual(dataOf(bare).expense.split, { mode: 'equal', members: ['Mara'] });
  // A name that is nobody.
  const nobody = await s.tool('hushaut_expense_add', { amount: '1', purpose: 'Example_X', paid_by: 'Nora' });
  assert.equal(nobody.isError, true);
  assert.deepEqual(dataOf(nobody).members.map(m => m.name), ['Luca', 'Mara']);
}, { auth: 'none' }));

test('hushaut_event_add: an all-day event and a timed one; the day-or-start/end rule and the order of times', () => withAppAt(async ({ url }) => {
  const s = await session(envFor(url));
  const allDay = await s.tool('hushaut_event_add', { title: 'Example_Holiday', day: '2026-12-24', category: 'holiday' });
  assert.deepEqual([dataOf(allDay).event.all_day, dataOf(allDay).event.start_day, dataOf(allDay).event.category], [true, '2026-12-24', 'holiday']);
  const requestId = dataOf(allDay).request_id;
  const repeat = await s.tool('hushaut_event_add', { title: 'Example_Holiday', day: '2026-12-24', category: 'holiday', request_id: requestId });
  assert.equal(dataOf(repeat).entered, false);
  assert.equal(dataOf(await s.tool('hushaut_calendar', { from: '2026-12-24', to: '2026-12-24' })).events.length, 1);
  for (const bad of [{ title: 'x' }, { title: 'x', day: '2026-12-24', start: '2026-12-24T10:00', end: '2026-12-24T11:00' }, { title: 'x', start: '2026-12-24T10:00' }, { title: 'x', start: '2026-12-24T11:00', end: '2026-12-24T10:00' }, { title: '   ', day: '2026-12-24' }]) {
    assert.equal((await s.tool('hushaut_event_add', bad)).isError, true, JSON.stringify(bad));
  }
}, { auth: 'none' }));

test('with Access: the token command signs the person in, and the writes are theirs', () => withAppAt(async ({ url, stores }) => {
  const dir = tempDir();
  try {
    const script = tokenScript(dir.path, [token({ email: MARA })]);
    const s = await session(envFor(url, { HUSHAUT_TOKEN_HEADER: 'cf-access-jwt-assertion' }), { tokenArgv: script.argv });
    const done = await s.tool('hushaut_expense_add', { amount: '8', purpose: 'Example_Coffee' });
    assert.ok(!done.isError, wordsOf(done));
    assert.equal(dataOf(done).expense.paid_by, 'Mara');
    assert.equal(stores.forHousehold(1).expenses.get(1).created_by, 2);
    // The token was fetched once and kept for the next calls.
    await s.tool('hushaut_balance');
    assert.equal(script.runs(), 1);
  } finally {
    dir.remove();
  }
}));

test('every tool schema is a closed object, every read is read-only and no write is destructive', () => withAppAt(async ({ url }) => {
  const s = await session(envFor(url));
  const { tools } = (await s.rpc('tools/list', {})).result;
  assert.deepEqual(tools.map(t => t.name), [
    'hushaut_households', 'hushaut_balance', 'hushaut_expenses', 'hushaut_expense', 'hushaut_list', 'hushaut_chores', 'hushaut_calendar', 'hushaut_list_add', 'hushaut_expense_add', 'hushaut_event_add',
  ]);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.ok(tool.description.length > 10 && !tool.description.includes('\n'), tool.name);
    const write = tool.name.endsWith('_add');
    assert.equal(tool.annotations.readOnlyHint, !write, tool.name);
    if (write) assert.equal(tool.annotations.destructiveHint, false, tool.name);
  }
  assert.equal(tools.find(t => t.name === 'hushaut_list_add').annotations.idempotentHint, true);
  assert.equal(tools.find(t => t.name === 'hushaut_expense_add').annotations.idempotentHint, false);
  // There is no tool that deletes, edits, settles or closes.
  assert.equal(tools.some(t => /delete|remove|edit|update|settle|close|restore/.test(t.name)), false);
}, { auth: 'none' }));

test('hushaut_expense_add without a split uses the household standard, says so, and falls back to equal when the saved percentages no longer fit', () => withAppAt(async ({ url, stores }) => {
  const s = await session(envFor(url));
  const plain = await s.tool('hushaut_expense_add', { amount: '10', purpose: 'Example_Plain' });
  assert.deepEqual(dataOf(plain).expense.split, { mode: 'equal', members: ['Luca', 'Mara'] });
  assert.match(wordsOf(plain), /Split: equal among the active members \(the household's standard\)/);
  const ctx = { by: 1, now: new Date('2026-12-05T10:00:00Z') };
  const bound = stores.forHousehold(1);
  bound.household.setDefaultSplit({ version: 0, mode: 'percent', percent: { 1: 70, 2: 30 } }, ctx);
  const standard = await s.tool('hushaut_expense_add', { amount: '10', purpose: 'Example_Standard' });
  assert.ok(!standard.isError, wordsOf(standard));
  assert.deepEqual(dataOf(standard).expense.split, { mode: 'percent', members: ['Luca', 'Mara'], percent: [{ member: 'Luca', percent: 70 }, { member: 'Mara', percent: 30 }] });
  assert.match(wordsOf(standard), /standard split \(percent\)/);
  // The shares are the percentages of the amount.
  const full = dataOf(await s.tool('hushaut_expense', { id: dataOf(standard).expense.id })).expense;
  assert.deepEqual(full.shares.map(x => [x.member, x.amount]), [['Luca', '7.00'], ['Mara', '3.00']]);
  // A split that was asked for beats the standard, a percent one by name.
  const asked = await s.tool('hushaut_expense_add', { amount: '10', purpose: 'Example_Asked', split: { members: ['Luca'] } });
  assert.deepEqual(dataOf(asked).expense.split, { mode: 'equal', members: ['Luca'] });
  const custom = await s.tool('hushaut_expense_add', { amount: '10', purpose: 'Example_Custom', split: { mode: 'percent', percent: [{ member: 'LU', percent: 25 }, { member: 'Mara', percent: 75 }] } });
  assert.ok(!custom.isError, wordsOf(custom));
  assert.deepEqual(dataOf(custom).expense.split.percent, [{ member: 'Luca', percent: 25 }, { member: 'Mara', percent: 75 }]);
  for (const bad of [
    { mode: 'percent' },
    { mode: 'percent', members: ['Luca'], percent: [{ member: 'Luca', percent: 100 }] },
    { mode: 'percent', percent: [{ member: 'Luca', percent: 50 }, { member: 'Luca', percent: 50 }] },
    { mode: 'percent', percent: [{ member: 'Luca', percent: 50 }, { member: 'Mara', percent: 40 }] },
    { mode: 'equal', percent: [{ member: 'Luca', percent: 100 }] },
  ]) assert.equal((await s.tool('hushaut_expense_add', { amount: '1', purpose: 'Example_Bad', split: bad })).isError, true, JSON.stringify(bad));
  // The standard no longer fits when somebody leaves: equal among those who are left, and the answer says why.
  bound.members.setActive(2, { version: 1, active: false }, ctx);
  const fell = await s.tool('hushaut_expense_add', { amount: '10', purpose: 'Example_Fell' });
  assert.deepEqual(dataOf(fell).expense.split, { mode: 'equal', members: ['Luca'] });
  assert.match(wordsOf(fell), /no longer fit/);
}, { auth: 'none' }));

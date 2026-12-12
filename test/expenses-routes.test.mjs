// The expense pages and the expense API against a real server, with Luca and
// Mara signed in as themselves: every route, the happy path and each refusal
// the store can give, what the pages show and what they must never show.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';
import { ERROR_KEYS } from '../src/store/errors.mjs';
import de from '../src/i18n/de.mjs';
import en from '../src/i18n/en.mjs';

const MARA_JWT = () => token({ email: MARA });

/** Luca (id 1) and Mara (id 2) as members who can sign in. */
function people(members, languages = ['de', 'de']) {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: languages[0] });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: languages[1] });
}

const EQUAL = { mode: 'equal', members: [1, 2] };
let counter = 0;
/** A valid booking body, with a client id that this run has not used. */
const booking = (overrides = {}) => ({
  client_id: `Example_client_${String((counter += 1)).padStart(8, '0')}`,
  amount: 4580,
  purpose: 'Example_Coop',
  day: '2026-12-04',
  category: 'groceries',
  paid_by: 1,
  split: EQUAL,
  ...overrides,
});

const post = (call, path, body, jwt) => call(path, { method: 'POST', body, ...(jwt ? { jwt } : {}) });
const put = (call, path, body, jwt) => call(path, { method: 'PUT', body, ...(jwt ? { jwt } : {}) });
const data = res => JSON.parse(res.body);

test('POST /api/expenses books an expense (201 with the row), and the same client id again is 200 with the same row', () =>
  withHome(async ({ call, members, stores }) => {
    people(members);
    const body = booking();
    const first = await post(call, '/api/expenses', body);
    assert.equal(first.status, 201);
    const row = data(first);
    assert.equal(row.amount, 4580);
    assert.equal(row.created_by, 1);
    assert.equal(row.version, 1);
    assert.deepEqual(row.shares, [{ member: 1, amount: 2290 }, { member: 2, amount: 2290 }]);
    assert.ok(!('client_id' in row), 'the retry key of a device does not leave the store');
    const again = await post(call, '/api/expenses', body);
    assert.equal(again.status, 200);
    assert.deepEqual(data(again), row);
    assert.equal(stores.expenses.list({ month: '2026-12' }).length, 1, 'booked once');
    // The same client id from another person is another booking.
    const other = await post(call, '/api/expenses', { ...body, paid_by: 2 }, MARA_JWT());
    assert.equal(other.status, 201);
    assert.equal(data(other).created_by, 2);
    assert.deepEqual(stores.ledger.check(), []);
  }));

test('every refusal of the store is a 400 with the text of the right field, in the language of the person', () =>
  withHome(async ({ call, members }) => {
    people(members, ['de', 'en']);
    const cases = [
      [{ amount: 0 }, 'amount', 'error.expense.amount'],
      [{ amount: 1.5 }, 'amount', 'error.expense.amount'],
      [{ amount: 10_000_001 }, 'amount', 'error.expense.amount'],
      [{ purpose: '   ' }, 'purpose', 'error.expense.purpose'],
      [{ purpose: 'x'.repeat(81) }, 'purpose', 'error.expense.purpose'],
      [{ day: '2026-02-30' }, 'day', 'error.day.invalid'],
      [{ day: '2026-12-07' }, 'day', 'error.day.future'],
      [{ category: '' }, 'category', 'error.expense.category'],
      [{ category: 'holiday' }, 'category', 'error.expense.category'],
      [{ paid_by: 9 }, 'paid_by', 'error.expense.paid_by'],
      [{ split: { mode: 'weights', members: [1, 2] } }, 'split', 'error.split.mode'],
      [{ split: { mode: 'equal', members: [] } }, 'split', 'error.split.members'],
      [{ split: { mode: 'equal', members: [1, 7] } }, 'split', 'error.split.member'],
      [{ split: { mode: 'percent', members: [1, 2], percent: { 1: 50, 2: 'x' } } }, 'split', 'error.split.percent'],
      [{ split: { mode: 'percent', members: [1, 2], percent: { 1: 50, 2: 40 } } }, 'split', 'error.split.percent_sum'],
      [{ split: { mode: 'fixed', members: [1, 2], fixed: { 1: null }, rest: 2 } }, 'split', 'error.split.fixed'],
      [{ split: { mode: 'fixed', members: [1, 2], fixed: { 1: 5000 }, rest: 2 } }, 'split', 'error.split.fixed_over'],
      [{ split: { mode: 'fixed', members: [1, 2], fixed: { 1: 100 }, rest: 3 } }, 'split', 'error.split.rest'],
      [{ client_id: 'short' }, 'client_id', 'error.booking.client_id'],
    ];
    for (const [change, field, key] of cases) {
      const res = await post(call, '/api/expenses', booking(change));
      assert.equal(res.status, 400, key);
      assert.deepEqual(data(res), { error: de[key], field }, key);
    }
    // A day in a month that has been closed is not a typing mistake: 423.
    const closed = await post(call, '/api/expenses', booking({ day: '2026-11-30' }));
    assert.equal(closed.status, 423);
    assert.deepEqual(data(closed), { error: de['error.day.closed'], field: 'day' });
    // The person who signed in with English gets English.
    const english = await post(call, '/api/expenses', booking({ amount: 0 }), MARA_JWT());
    assert.deepEqual(data(english), { error: en['error.expense.amount'], field: 'amount' });
    // A body that is no object at all is the dispatcher's own 400.
    assert.equal((await call('/api/expenses', { method: 'POST', body: '[]' })).status, 400);
  }));

test('PUT /api/expenses/:id changes an expense, bumps the version, and refuses a missing, a stale and a deleted one', () =>
  withHome(async ({ call, members }) => {
    people(members);
    const made = data(await post(call, '/api/expenses', booking()));
    const change = { amount: 5000, purpose: 'Example_Coop Pronto', day: '2026-12-04', category: 'household', paid_by: 2, split: { mode: 'percent', members: [1, 2], percent: { 1: 60, 2: 40 } } };
    const missing = await put(call, `/api/expenses/${made.id}`, change);
    assert.equal(missing.status, 400);
    assert.deepEqual(data(missing), { error: de['error.version.missing'], field: 'version' });
    const ok = await put(call, `/api/expenses/${made.id}`, { ...change, version: 1 }, MARA_JWT());
    assert.equal(ok.status, 200);
    assert.deepEqual(
      [data(ok).version, data(ok).amount, data(ok).paid_by, data(ok).created_by, data(ok).shares],
      [2, 5000, 2, 1, [{ member: 1, amount: 3000 }, { member: 2, amount: 2000 }]],
    );
    // The version the person read is not the stored one any more: 409 names the stored one.
    const stale = await put(call, `/api/expenses/${made.id}`, { ...change, version: 1 });
    assert.equal(stale.status, 409);
    assert.deepEqual(data(stale), { error: de['error.stale'], field: 'version', current: 2 });
    // "Save anyway" is the same call with the version the answer named.
    const anyway = await put(call, `/api/expenses/${made.id}`, { ...change, purpose: 'Example_Mine', version: data(stale).current });
    assert.equal(anyway.status, 200);
    assert.equal(data(anyway).version, 3);
    assert.equal((await put(call, '/api/expenses/999', { ...change, version: 1 })).status, 404);
    const gone = await post(call, `/api/expenses/${made.id}/remove`, { version: 3 });
    assert.equal(gone.status, 200);
    const afterDelete = await put(call, `/api/expenses/${made.id}`, { ...change, version: 4 });
    assert.equal(afterDelete.status, 409);
    assert.deepEqual(data(afterDelete), { error: de['error.expense.deleted'], field: 'id' });
  }));

test('remove and restore set and clear the deletion, and refuse a stale version, a repeat and an unknown id', () =>
  withHome(async ({ call, members, stores }) => {
    people(members);
    const made = data(await post(call, '/api/expenses', booking()));
    const path = action => `/api/expenses/${made.id}/${action}`;
    assert.equal((await post(call, path('remove'), {})).status, 400, 'a version is needed');
    const stale = await post(call, path('remove'), { version: 5 });
    assert.deepEqual([stale.status, data(stale).current], [409, 1]);
    const removed = await post(call, path('remove'), { version: 1 });
    assert.equal(removed.status, 200);
    assert.ok(data(removed).deleted_at);
    assert.equal(data(removed).version, 2);
    assert.equal(stores.expenses.list({ month: '2026-12' }).length, 0, 'a deleted expense is not in the list');
    const twice = await post(call, path('remove'), { version: 2 });
    assert.deepEqual([twice.status, data(twice).error], [409, de['error.expense.deleted']]);
    const restored = await post(call, path('restore'), { version: 2 }, MARA_JWT());
    assert.equal(restored.status, 200);
    assert.equal(data(restored).deleted_at, null);
    const notDeleted = await post(call, path('restore'), { version: 3 });
    assert.deepEqual([notDeleted.status, data(notDeleted).error], [409, de['error.expense.not_deleted']]);
    assert.equal((await post(call, '/api/expenses/999/remove', { version: 1 })).status, 404);
    assert.equal((await post(call, '/api/expenses/999/restore', { version: 1 })).status, 404);
    assert.deepEqual(stores.ledger.check(), []);
  }));

test('a booking in a closed month cannot be changed, deleted or restored, and its page says so without buttons', () =>
  withHome(async ({ call, members, db }) => {
    people(members);
    const made = data(await post(call, '/api/expenses', booking()));
    const gone = data(await post(call, '/api/expenses', booking()));
    const removed = data(await post(call, `/api/expenses/${gone.id}/remove`, { version: 1 }));
    // Move the open month by hand: the close itself is tested in close-routes.test.mjs.
    db.run("UPDATE household SET open_month = '2027-01' WHERE id = 1");
    for (const [method, path, body] of [
      ['PUT', `/api/expenses/${made.id}`, { ...booking(), version: 1 }],
      ['POST', `/api/expenses/${made.id}/remove`, { version: 1 }],
      ['POST', `/api/expenses/${gone.id}/restore`, { version: removed.version }],
    ]) {
      const res = await call(path, { method, body });
      assert.equal(res.status, 423, path);
      assert.deepEqual(data(res), { error: de['error.expense.locked'], field: 'day' });
    }
    const page = await call(`/expenses/${gone.id}`);
    assert.equal(page.status, 200);
    assert.ok(page.body.includes(de['expenses.deleted_notice']), 'it is deleted');
    const locked = await call(`/expenses/${made.id}`);
    assert.ok(locked.body.includes(de['expenses.locked_notice']));
    assert.doesNotMatch(locked.body, /id="delete-open"|\/edit"|<dialog/);
    const edit = await call(`/expenses/${made.id}/edit`);
    assert.deepEqual([edit.status, edit.headers.location], [303, `/h/1/expenses/${made.id}`]);
  }));

test('GET /expenses shows the month: switch, totals, filter, rows with each value in an element of its own', () =>
  withHome(async ({ call, members }) => {
    people(members);
    await post(call, '/api/expenses', booking({ amount: 4580, purpose: 'Example_Coop', day: '2026-12-04' }));
    await post(call, '/api/expenses', booking({ amount: 2315, purpose: '<b>Example_Migros</b>', day: '2026-12-03', paid_by: 2, category: 'household' }));
    const res = await call('/expenses');
    assert.equal(res.status, 200);
    const html = res.body;
    assert.match(html, /<h1>Ausgaben<\/h1>/);
    assert.match(html, /<span class="month-label">Dezember 2026<\/span>/);
    // Total, what Luca paid, what Mara paid.
    assert.match(html, /<span class="stat-label">Total<\/span><span class="stat-value"><span class="sr-only">CHF <\/span>68\.95<\/span>/);
    assert.match(html, /<span class="stat-label">Von dir<\/span><span class="stat-value"><span class="sr-only">CHF <\/span>45\.80<\/span>/);
    assert.match(html, /<span class="stat-label">Von Mara<\/span><span class="stat-value"><span class="sr-only">CHF <\/span>23\.15<\/span>/);
    // Newest day first, with the five values of a row each in an element of its own.
    assert.ok(html.indexOf('Example_Coop') < html.indexOf('Example_Migros'));
    assert.match(html, /<span class="c-purpose">Example_Coop<\/span>\n<span class="c-meta"><span class="c-date">Fr 4\.12\.<\/span><span class="c-by">Du hast bezahlt<\/span><span class="c-category">Lebensmittel<\/span><\/span>/);
    assert.match(html, /<span class="c-by">Mara hat bezahlt<\/span><span class="c-category">Haushalt<\/span>/);
    assert.match(html, /<span class="c-amount"><span class="sr-only">CHF <\/span>45\.80<\/span>/);
    // The effect: plus in green for what Luca is owed, minus in red for what he owes, with words for a screen reader.
    assert.match(html, /<span class="c-effect pos"><span aria-hidden="true">\+22\.90<\/span><span class="sr-only">Dein Saldo steigt um CHF 22\.90<\/span><\/span>/);
    assert.match(html, /<span class="c-effect neg"><span aria-hidden="true">−11\.57<\/span><span class="sr-only">Dein Saldo sinkt um CHF 11\.57<\/span><\/span>/);
    assert.ok(html.includes('&lt;b&gt;Example_Migros&lt;/b&gt;') && !html.includes('<b>Example_Migros'), 'what a person typed is escaped');
    assert.match(html, /<li class="rows-head" aria-hidden="true">/);
    assert.match(html, /<a class="row-link" href="\/h\/1\/expenses\/1">/);
    // The category filter is a link, and the one in force says so.
    assert.match(html, /<a class="chip" href="\/h\/1\/expenses\?month=2026-12" aria-current="true">Alle<\/a>/);
    assert.match(html, /<a class="chip" href="\/h\/1\/expenses\?month=2026-12&amp;category=household">Haushalt<\/a>/);
    const filtered = (await call('/expenses?month=2026-12&category=household')).body;
    assert.ok(filtered.includes('Example_Migros') && !filtered.includes('Example_Coop'));
    assert.match(filtered, /<a class="chip" href="\/h\/1\/expenses\?month=2026-12&amp;category=household" aria-current="true">Haushalt<\/a>/);
    assert.match(filtered, /<span class="stat-label">Total Haushalt<\/span><span class="stat-value"><span class="sr-only">CHF <\/span>23\.15<\/span>/, 'the totals follow the filter and say so');
    assert.match(filtered, /<span class="stat-label">Von dir in Haushalt<\/span><span class="stat-value"><span class="sr-only">CHF <\/span>0\.00<\/span>/);
    assert.match(filtered, /<span class="stat-label">Von Mara in Haushalt<\/span>/);
    assert.ok(!filtered.includes('<span class="stat-label">Total</span>'), 'no total that looks like the whole month');
    const none = (await call('/expenses?category=other')).body;
    assert.ok(none.includes(de['expenses.empty_filter_title']) && none.includes('href="/h/1/expenses?month=2026-12"'));
    assert.doesNotMatch(none, /class="rows"/);
  }));

test('the month switch stops where the books start and where the clock is, and a month with nothing is an empty list', () =>
  withHome(async ({ call, members }) => {
    people(members);
    const december = (await call('/expenses')).body;
    assert.match(december, /<span class="icon-btn" aria-disabled="true" aria-hidden="true">/, 'nowhere to go');
    assert.equal(december.match(/aria-disabled="true"/g).length, 2, 'both ends are muted in the first month');
    assert.ok(december.includes(de['expenses.empty_title']) && december.includes('href="/h/1/expenses/new"'));
    const january = (await call('/expenses?month=2027-01')).body;
    assert.match(january, /<a class="icon-btn" href="\/h\/1\/expenses\?month=2026-12" aria-label="Vorheriger Monat">/);
    assert.equal(january.match(/aria-disabled="true"/g).length, 1, 'next is muted');
    const november = (await call('/expenses?month=2026-11')).body;
    assert.match(november, /<a class="icon-btn" href="\/h\/1\/expenses\?month=2026-12" aria-label="Nächster Monat">/);
    assert.match(november, /<span class="month-label">November 2026<\/span>/);
    // Year change in both directions.
    assert.match((await call('/expenses?month=2027-01')).body, /month=2026-12/);
    assert.match((await call('/expenses?month=2026-12')).body, /<span class="month-label">Dezember 2026<\/span>/);
  }));

test('a month or category the store refuses is the "request not possible" page, not JSON and not a 500', () =>
  withHome(async ({ call, members, lines }) => {
    people(members);
    for (const path of ['/expenses?month=2026-13', '/expenses?month=abc', '/expenses?category=holiday', '/expenses?month=1999-01']) {
      const res = await call(path);
      assert.equal(res.status, 400, path);
      assert.match(res.headers['content-type'], /text\/html/);
      assert.ok(res.body.includes(de['page.bad_request_title']));
    }
    // An empty value means no filter.
    assert.equal((await call('/expenses?category=&month=')).status, 200);
    assert.deepEqual(lines.filter(l => l.startsWith('error on')), []);
  }));

test('"Deleted. Undo" shows for a deleted expense only, and ignores what is not an id', () =>
  withHome(async ({ call, members }) => {
    people(members);
    const made = data(await post(call, '/api/expenses', booking()));
    assert.doesNotMatch((await call(`/expenses?deleted=${made.id}`)).body, /id="undo-box"/, 'a live expense has nothing to undo');
    const removed = data(await post(call, `/api/expenses/${made.id}/remove`, { version: 1 }));
    const html = (await call(`/expenses?month=2026-12&deleted=${made.id}`)).body;
    assert.match(html, new RegExp(`<div class="undo" id="undo-box" data-id="${made.id}" data-version="${removed.version}" data-next="/h/1/expenses\\?month=2026-12"`));
    assert.match(html, /<div class="banner banner-undo" role="status"><p class="banner-text">Gelöscht\.<\/p><button type="button" class="banner-action" id="undo">Rückgängig<\/button><\/div>/);
    assert.match(html, /<div class="banner" data-banner role="alert" hidden><\/div>/);
    for (const junk of ['abc', '0', '-1', '999', '1e3', '01']) {
      const res = await call(`/expenses?deleted=${junk}`);
      assert.equal(res.status, 200, junk);
      assert.doesNotMatch(res.body, /id="undo-box"/, junk);
    }
  }));

test('/expenses/new has one row per member, the viewer first, a date of today, no category chosen, and the client script', () =>
  withHome(async ({ call, members }) => {
    people(members);
    const res = await call('/expenses/new');
    assert.equal(res.status, 200);
    const html = res.body;
    assert.match(html, /<h1>Neue Ausgabe<\/h1>/);
    assert.match(html, /<a class="back" href="\/h\/1\/expenses"/);
    assert.match(html, /<form id="expense-form" class="expense-form" novalidate data-viewer="1" data-members="1,2"/);
    assert.match(html, /<input id="part-1"|id="part-1" name="part_1" checked>/);
    assert.ok(html.indexOf('id="row-1"') < html.indexOf('id="row-2"'));
    assert.match(html, /<option value="" selected>Bitte wählen<\/option>/);
    assert.match(html, /<select id="paid_by"[^>]*><option value="1" selected>Luca \(du\)<\/option><option value="2">Mara<\/option>/);
    assert.match(html, /<input id="day" name="day"[^>]*type="date" value="2026-12-05"/);
    assert.match(html, /min="2026-12-01"/);
    assert.match(html, /max="2026-12-06"/);
    assert.match(html, /<button type="button" id="mode-equal" aria-pressed="true">Gleich<\/button><button type="button" id="mode-percent" aria-pressed="false">Prozent<\/button><button type="button" id="mode-fixed" aria-pressed="false">In CHF<\/button>/);
    assert.match(html, /<input class="split-slider" type="range" id="slider"/, 'two people: a slider on the viewer\'s row');
    assert.equal(html.match(/id="slider"/g).length, 1);
    assert.match(html, /<script type="module" src="\/static\/0\.0\.0-test\/expense-form\.js"><\/script>/);
    assert.match(html, /data-msg-timeout="Keine Antwort erhalten\./);
    assert.match(html, /data-msg-server="[^"]*Es wurde nichts gespeichert\./);
    // Mara sees herself first, and the sentence texts of her language.
    const mara = (await call('/expenses/new', { jwt: MARA_JWT() })).body;
    assert.ok(mara.indexOf('id="row-2"') < mara.indexOf('id="row-1"'));
    assert.match(mara, /data-viewer="2"/);
    assert.match(mara, /<option value="2" selected>Mara \(du\)<\/option>/);
  }));

test('with more than two members the form has a row each and no slider; with fewer than two it shows a notice and no form', () =>
  withHome(async ({ call, members, stores }) => {
    members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
    const alone = await call('/expenses/new');
    assert.equal(alone.status, 200);
    assert.doesNotMatch(alone.body, /<form|<input|expense-form\.js/);
    assert.ok(alone.body.includes(de['expenses.few_members']));
    assert.match(alone.body, /<a class="banner-action" href="\/h\/1\/more\/admin">Personen verwalten<\/a>/);
    stores.members.add({ name: 'Mara', short: 'MA', language: 'de' }, { by: 1, now: new Date() });
    stores.members.add({ name: 'Noah', short: 'NO', language: 'de' }, { by: 1, now: new Date() });
    const three = (await call('/expenses/new')).body;
    assert.match(three, /data-members="1,2,3"/);
    for (const id of [1, 2, 3]) assert.ok(three.includes(`id="row-${id}"`));
    assert.doesNotMatch(three, /id="slider"/);
    // The start values of a percent split add up to 100, the first row taking what is left over.
    const startPercent = id => Number(three.match(new RegExp(`id="percent-${id}"[^>]*value="(\\d+)"`))[1]);
    assert.deepEqual([1, 2, 3].map(startPercent), [34, 33, 33]);
  }));

test('a member who has left stays in the rows of an expense they are part of, marked as such', () =>
  withHome(async ({ call, members, stores, db }) => {
    people(members);
    stores.members.add({ name: 'Noah', short: 'NO', language: 'de' }, { by: 1, now: new Date() });
    const made = data(await post(call, '/api/expenses', booking({ split: { mode: 'equal', members: [1, 2, 3] } })));
    db.run('UPDATE member SET active = 0 WHERE id = 3');
    const edit = (await call(`/expenses/${made.id}/edit`)).body;
    assert.match(edit, /<label for="part-3">Noah \(nicht mehr dabei\)<\/label>/);
    assert.match(edit, /data-members="1,2,3"/);
    const fresh = (await call('/expenses/new')).body;
    assert.doesNotMatch(fresh, /id="row-3"/, 'a new expense does not pull them in');
  }));

test('/expenses/:id/edit is filled from the stored expense: amount, purpose, split, version, the rest of a fixed split', () =>
  withHome(async ({ call, members }) => {
    people(members);
    const fixed = data(await post(call, '/api/expenses', booking({ amount: 5900, purpose: 'Example_Internet', paid_by: 2, category: 'household', split: { mode: 'fixed', members: [1, 2], fixed: { 1: 1000 }, rest: 2 } })));
    const html = (await call(`/expenses/${fixed.id}/edit`)).body;
    assert.match(html, /<h1>Ausgabe bearbeiten<\/h1>/);
    assert.match(html, /<a class="back" href="\/h\/1\/expenses\/1"/);
    assert.match(html, /data-id="1" data-version="1" data-rest="2"/);
    assert.match(html, /value="59\.00"/);
    assert.match(html, /name="purpose"[^>]*value="Example_Internet"/);
    assert.match(html, /<option value="household" selected>Haushalt<\/option>/);
    assert.match(html, /<option value="2" selected>Mara<\/option>/);
    assert.match(html, /id="mode-fixed" aria-pressed="true"/);
    assert.match(html, /id="fixed-1" name="fixed_1"[^>]*value="10\.00"/);
    assert.match(html, /id="fixed-2" name="fixed_2"[^>]*value=""/);
    assert.match(html, /<fieldset class="split" id="split" name="split" data-mode="fixed"/);
    const percent = data(await post(call, '/api/expenses', booking({ split: { mode: 'percent', members: [1, 2], percent: { 1: 70, 2: 30 } } })));
    const p = (await call(`/expenses/${percent.id}/edit`)).body;
    assert.doesNotMatch(p, /data-rest/);
    assert.match(p, /id="percent-1" name="percent_1"[^>]*value="70"/);
    assert.match(p, /id="percent-2" name="percent_2"[^>]*value="30"/);
    assert.match(p, /data-mode="percent"/);
    // A one-person equal split: the other row is there and not ticked, and its percent starts at 0.
    const solo = data(await post(call, '/api/expenses', booking({ split: { mode: 'equal', members: [1] } })));
    const s = (await call(`/expenses/${solo.id}/edit`)).body;
    assert.match(s, /id="part-1" name="part_1" checked/);
    assert.doesNotMatch(s, /id="part-2" name="part_2" checked/);
    assert.match(s, /id="percent-1" name="percent_1"[^>]*value="100"/);
    assert.match(s, /id="percent-2" name="percent_2"[^>]*value="0"/);
    assert.equal((await call('/expenses/999/edit')).status, 404);
  }));

test('editing a deleted expense goes to its read only page', () =>
  withHome(async ({ call, members }) => {
    people(members);
    const made = data(await post(call, '/api/expenses', booking()));
    await post(call, `/api/expenses/${made.id}/remove`, { version: 1 });
    const edit = await call(`/expenses/${made.id}/edit`);
    assert.deepEqual([edit.status, edit.headers.location], [303, `/h/1/expenses/${made.id}`]);
  }));

test('an expense page shows the receipt, who entered it, the split in words and what it does to the balance of the viewer', () =>
  withHome(async ({ call, members }) => {
    people(members);
    const made = data(await post(call, '/api/expenses', booking({ amount: 19050, purpose: 'Example_Strom', category: 'fixed', day: '2026-12-02', split: { mode: 'percent', members: [1, 2], percent: { 1: 60, 2: 40 } } })));
    const luca = (await call(`/expenses/${made.id}`)).body;
    assert.match(luca, /<a class="back" href="\/h\/1\/expenses\?month=2026-12"/);
    assert.match(luca, /<span>Fixkosten<\/span><span>Mi 2\.12\.2026<\/span>/);
    assert.match(luca, /<p class="detail-purpose">Example_Strom<\/p>/);
    assert.match(luca, /<p class="big-amount">CHF 190\.50<\/p>/);
    assert.match(luca, /nach Prozent: Luca 60 %, Mara 40 %/);
    assert.match(luca, /<span class="leader-label">Dein Anteil<\/span>.*<span class="mono">114\.30<\/span>/);
    assert.match(luca, /<span class="leader-label">Anteil Mara<\/span>.*<span class="mono">76\.20<\/span>/);
    assert.match(luca, /<span class="leader-label">Bezahlt von<\/span>.*<span class="mono">Du<\/span>/);
    assert.match(luca, /<span class="amount pos"><span aria-hidden="true">\+76\.20<\/span><span class="sr-only">plus 76\.20<\/span><\/span>/);
    assert.ok(luca.includes('Erfasst von dir, '));
    assert.match(luca, /<a class="btn btn-primary" href="\/h\/1\/expenses\/1\/edit">Bearbeiten<\/a>/);
    assert.match(luca, /<button class="btn btn-danger" type="button" id="delete-open">Löschen<\/button>/);
    assert.match(luca, /<script type="module" src="\/static\/0\.0\.0-test\/expense-detail\.js"><\/script>/);
    const mara = (await call(`/expenses/${made.id}`, { jwt: MARA_JWT() })).body;
    assert.match(mara, /<span class="leader-label">Dein Anteil<\/span>.*<span class="mono">76\.20<\/span>/);
    assert.match(mara, /<span class="leader-label">Anteil Luca<\/span>/);
    assert.match(mara, /<span class="mono">Luca<\/span>/);
    assert.match(mara, /<span class="amount neg"><span aria-hidden="true">−76\.20<\/span><span class="sr-only">minus 76\.20<\/span><\/span>/);
    assert.ok(mara.includes('Erfasst von Luca, '));
    assert.equal((await call('/expenses/999')).status, 404);
  }));

test('the delete dialog says what the delete does to the balance of the viewer: it falls, it rises, it stays', () =>
  withHome(async ({ call, members }) => {
    people(members);
    const paidByLuca = data(await post(call, '/api/expenses', booking({ amount: 4580 }))).id;
    const paidByMara = data(await post(call, '/api/expenses', booking({ amount: 2315, paid_by: 2 }), MARA_JWT())).id;
    const maraOnly = data(await post(call, '/api/expenses', booking({ amount: 1000, paid_by: 2, split: { mode: 'equal', members: [2] } }), MARA_JWT())).id;
    const dialog = async (id, jwt) => (await call(`/expenses/${id}`, jwt ? { jwt } : {})).body.match(/<dialog[\s\S]*<\/dialog>/)[0];
    const falls = await dialog(paidByLuca);
    assert.match(falls, /<p>Dein Saldo sinkt um CHF 22\.90\.<\/p>/);
    assert.match(falls, /<h2 class="dialog-title" id="delete-title">Ausgabe löschen\?<\/h2>/);
    assert.match(falls, /data-id="1" data-version="1" data-next="\/h\/1\/expenses\?month=2026-12&amp;deleted=1"/);
    assert.match(falls, /<button class="btn btn-secondary" type="button" id="delete-cancel" autofocus>Abbrechen<\/button>/);
    assert.match(falls, /<button class="btn btn-danger-fill" type="submit" id="delete-confirm">Löschen<\/button>/);
    assert.match(await dialog(paidByMara), /<p>Dein Saldo steigt um CHF 11\.57\.<\/p>/);
    assert.match(await dialog(maraOnly), /<p>Dein Saldo bleibt gleich\.<\/p>/);
    assert.match(await dialog(paidByLuca, MARA_JWT()), /<p>Dein Saldo steigt um CHF 22\.90\.<\/p>/);
  }));

test('a deleted expense has a read only page with the restore button and no delete, edit or dialog', () =>
  withHome(async ({ call, members }) => {
    people(members);
    const made = data(await post(call, '/api/expenses', booking()));
    await post(call, `/api/expenses/${made.id}/remove`, { version: 1 }, MARA_JWT());
    const html = (await call(`/expenses/${made.id}`)).body;
    assert.ok(html.includes(de['expenses.deleted_notice']));
    assert.match(html, /<form id="restore-form" data-id="1" data-version="2" data-next="\/h\/1\/expenses\/1"/);
    assert.match(html, /<button class="btn btn-primary" type="submit">Wiederherstellen<\/button>/);
    assert.doesNotMatch(html, /id="delete-open"|\/edit"|<dialog/);
    assert.ok(html.includes('Gelöscht von Mara, '));
    // It is the history that tells the story.
    assert.match(html, /<li>Ausgabe gelöscht<\/li>/);
  }));

test('the history is one sentence per changed field, newest first, with who and when', () =>
  withHome(async ({ call, members, stores }) => {
    people(members);
    stores.members.add({ name: 'Noah', short: 'NO', language: 'de' }, { by: 1, now: new Date() });
    const made = data(await post(call, '/api/expenses', booking({ amount: 18700, purpose: 'Example_Strom', day: '2026-12-02', category: 'fixed' })));
    const base = { amount: 18700, purpose: 'Example_Strom', day: '2026-12-02', category: 'fixed', paid_by: 1, split: EQUAL };
    await put(call, `/api/expenses/${made.id}`, { ...base, version: 1, amount: 19050 });
    await put(call, `/api/expenses/${made.id}`, { ...base, version: 2, amount: 19050, purpose: 'Example_Strom Q4', day: '2026-12-03', category: 'household', paid_by: 2 }, MARA_JWT());
    await put(call, `/api/expenses/${made.id}`, { ...base, version: 3, amount: 19050, purpose: 'Example_Strom Q4', day: '2026-12-03', category: 'household', paid_by: 2, split: { mode: 'percent', members: [1, 2], percent: { 1: 60, 2: 40 } } });
    await put(call, `/api/expenses/${made.id}`, { ...base, version: 4, amount: 19050, purpose: 'Example_Strom Q4', day: '2026-12-03', category: 'household', paid_by: 2, split: { mode: 'fixed', members: [1, 2, 3], fixed: { 1: 100, 3: 200 }, rest: 2 } });
    await put(call, `/api/expenses/${made.id}`, { ...base, version: 5, amount: 19050, purpose: 'Example_Strom Q4', day: '2026-12-03', category: 'household', paid_by: 2, split: { mode: 'fixed', members: [1, 2, 3], fixed: { 1: 100, 3: 200 }, rest: 2 } });
    const html = (await call(`/expenses/${made.id}`)).body;
    const lines = [...html.matchAll(/<li class="history-item">.*?<\/ul><\/li>/gs)].map(m => m[0]);
    assert.equal(lines.length, 6);
    const sentences = item => [...item.matchAll(/<li>(.*?)<\/li>/g)].map(m => m[1]);
    // Newest first: the save that changed nothing, then the fixed split, then the rest.
    assert.deepEqual(sentences(lines[0]), ['Gespeichert, ohne dass sich ein Wert geändert hat']);
    assert.deepEqual(sentences(lines[1]), ['Aufteilung von nach Prozent: Luca 60 %, Mara 40 % auf nach Betrag: Luca 1.00, Mara Rest, Noah 2.00 geändert']);
    assert.deepEqual(sentences(lines[2]), ['Aufteilung von gleich auf Luca und Mara auf nach Prozent: Luca 60 %, Mara 40 % geändert']);
    assert.deepEqual(sentences(lines[3]), [
      'Wofür von «Example_Strom» auf «Example_Strom Q4» geändert',
      'Datum von Mi 2.12.2026 auf Do 3.12.2026 geändert',
      'Kategorie von Fixkosten auf Haushalt geändert',
      'Bezahlt von Mara statt von Luca',
    ]);
    assert.deepEqual(sentences(lines[4]), ['Betrag von CHF 187.00 auf CHF 190.50 geändert']);
    assert.deepEqual(sentences(lines[5]), ['Erfasst: Example_Strom, CHF 187.00']);
    assert.match(lines[3], /<time datetime="2026-12-05T14:05:09\.000Z">Sa 5\.12\., 15:05<\/time> · Mara/);
    assert.match(lines[4], /· Du<\/span>/);
    assert.match(html, /Zuletzt geändert von dir, /);
  }));

test('English: the pages and the history are in the language of the person, with the same structure', () =>
  withHome(async ({ call, members }) => {
    people(members, ['en', 'en']);
    const made = data(await post(call, '/api/expenses', booking({ amount: 4580 })));
    await put(call, `/api/expenses/${made.id}`, { ...booking({ amount: 5000 }), version: 1 });
    const list = (await call('/expenses')).body;
    assert.match(list, /<h1>Expenses<\/h1>/);
    assert.match(list, /<span class="c-by">You paid<\/span><span class="c-category">Groceries<\/span>/);
    assert.match(list, /<span class="c-date">Fri 4 Dec<\/span>/);
    assert.match(list, /Your balance rises by CHF 25\.00/);
    const detail = (await call(`/expenses/${made.id}`)).body;
    assert.match(detail, /<li>Amount changed from CHF 45\.80 to CHF 50\.00<\/li>/);
    assert.match(detail, /equally between Luca and Mara/);
    assert.match(detail, /Recorded by you, /);
    assert.match(detail, /Last changed by you, /);
    assert.match((await call('/expenses/new')).body, /<option value="" selected>Please choose<\/option>/);
  }));

test('no page and no answer of the expense routes holds an address, and no log line holds what a person typed', () =>
  withHome(async ({ call, members, lines, stores }) => {
    people(members);
    stores.members.add({ name: 'Noah', short: 'NO', language: 'de' }, { by: 1, now: new Date() });
    const secret = 'Example_Secret_Purpose';
    const answers = [];
    const made = data(await post(call, '/api/expenses', booking({ purpose: secret })));
    answers.push((await post(call, '/api/expenses', booking({ purpose: secret }))).body);
    answers.push((await post(call, '/api/expenses', booking({ purpose: ' ' }))).body);
    answers.push((await put(call, `/api/expenses/${made.id}`, { ...booking({ purpose: secret }), version: 9 }, MARA_JWT())).body);
    answers.push((await put(call, `/api/expenses/${made.id}`, { ...booking({ purpose: secret, amount: 6000 }), version: 1 }, MARA_JWT())).body);
    answers.push((await post(call, `/api/expenses/${made.id}/remove`, { version: 2 })).body);
    for (const path of ['/expenses', '/expenses?month=2026-12&category=groceries', '/expenses/new', `/expenses/${made.id}`, `/expenses/${made.id}/edit`, `/expenses?deleted=${made.id}`]) {
      for (const jwt of [undefined, MARA_JWT()]) answers.push((await call(path, jwt ? { jwt } : {})).body);
    }
    for (const body of answers) assert.doesNotMatch(body, /@example\.com|luca@|mara@/i);
    assert.ok(answers.some(body => body.includes(secret)), 'the purpose is shown where it belongs');
    for (const line of lines) assert.ok(!line.includes(secret) && !/@/.test(line), 'a log line holds no purpose and no address');
  }));

test('a GET of an expense page changes nothing in the database, and a failed write changes nothing either', () =>
  withHome(async ({ call, members, db }) => {
    people(members);
    const made = data(await post(call, '/api/expenses', booking()));
    await post(call, `/api/expenses/${made.id}/remove`, { version: 1 });
    const changes = () => db.get('SELECT total_changes() AS n').n;
    const before = changes();
    for (const path of ['/expenses', '/expenses?month=2026-11', '/expenses?category=other', '/expenses/new', `/expenses/${made.id}`, `/expenses/${made.id}/edit`, `/expenses?deleted=${made.id}`, '/expenses?month=zzz']) {
      for (const jwt of [undefined, MARA_JWT()]) await call(path, jwt ? { jwt } : {});
      await call(path, { method: 'HEAD' });
    }
    assert.equal(changes(), before);
    await post(call, '/api/expenses', booking({ amount: 0 }));
    await put(call, `/api/expenses/${made.id}`, { ...booking(), version: 99 });
    assert.equal(changes(), before, 'a refused write leaves no row, no history and no share');
  }));

test('every route of the expenses is refused from another site, without the header, and as the wrong method', () =>
  withHome(async ({ call, members }) => {
    people(members);
    const made = data(await post(call, '/api/expenses', booking()));
    const writes = [['POST', '/api/expenses'], ['PUT', `/api/expenses/${made.id}`], ['POST', `/api/expenses/${made.id}/remove`], ['POST', `/api/expenses/${made.id}/restore`]];
    for (const [method, path] of writes) {
      assert.equal((await call(path, { method, body: {}, site: 'cross-site' })).status, 403, `${method} ${path} cross-site`);
      assert.equal((await call(path, { method, body: {}, xhr: false })).status, 403, `${method} ${path} without the header`);
      // `/api/expenses` and `/api/expenses/:id` are also read by GET (read-api.test.mjs); the other two are writes only.
      const reads = method === 'POST' && path === '/api/expenses' || method === 'PUT';
      assert.equal((await call(path, { method: 'GET' })).status, reads ? 200 : 405, `GET ${path}`);
    }
    for (const path of ['/expenses', '/expenses/new', `/expenses/${made.id}`, `/expenses/${made.id}/edit`]) {
      assert.equal((await call(path, { method: 'POST', body: {} })).status, 405, `POST ${path}`);
      assert.equal((await call(path, { jwt: null })).status, 403, `${path} without a sign-in`);
    }
    for (const path of ['/expenses/01', '/expenses/1/', '/expenses/%31', '/expenses/1e3', '/expenses/-1', '/expenses/1/edit/']) {
      assert.equal((await call(path)).status, 404, path);
    }
  }));

test('a founder with no household is sent to the form from the root and an old path, and a household page is a 404 for them', () =>
  withHome(async ({ call, bare }) => {
    for (const path of ['/', '/expenses', '/expenses/new', '/expenses/1']) assert.deepEqual([(await bare(path)).status, (await bare(path)).headers.location], [303, '/welcome']);
    // No household 1 yet, so the household's own pages and API are not there.
    assert.equal((await call('/expenses')).status, 404);
    assert.equal((await post(call, '/api/expenses', booking())).status, 404);
  }));

test('every text key of the expense store and the split module has a German and an English text', () => {
  const mine = ERROR_KEYS.filter(key => /^error\.(expense|split|day|booking|version|ledger)\./.test(key));
  assert.ok(mine.length >= 20);
  for (const key of mine) {
    assert.ok(de[key] && en[key], `${key} has both texts`);
    assert.notEqual(de[key], en[key], key);
  }
});

test('the totals of a filtered list name the category, in English too, and an unfiltered list names none', () =>
  withHome(async ({ call, members }) => {
    people(members, ['en', 'en']);
    await post(call, '/api/expenses', booking({ amount: 4580, category: 'going_out' }));
    const filtered = (await call('/expenses?month=2026-12&category=going_out')).body;
    for (const label of ['Total Going out', 'By you in Going out', 'By Mara in Going out']) assert.ok(filtered.includes(`<span class="stat-label">${label}</span>`), label);
    const all = (await call('/expenses?month=2026-12')).body;
    for (const label of ['Total', 'By you', 'By Mara']) assert.ok(all.includes(`<span class="stat-label">${label}</span>`), label);
    assert.ok(!all.includes('in Going out'));
  }));

test('a deleted expense says what its effect would be if restored, and not that it is one today; a live one keeps "Effect on your balance"', () =>
  withHome(async ({ call, members }) => {
    people(members, ['en', 'en']);
    const made = data(await post(call, '/api/expenses', booking()));
    const live = (await call(`/expenses/${made.id}`)).body;
    assert.ok(live.includes('<span class="leader-label">Effect on your balance</span>'));
    assert.ok(!live.includes('if restored'));
    await post(call, `/api/expenses/${made.id}/remove`, { version: 1 });
    const gone = (await call(`/expenses/${made.id}`)).body;
    assert.ok(!gone.includes('<span class="leader-label">Effect on your balance</span>'), 'no live effect on a deleted expense');
    assert.match(gone, /<span class="leader-label">Effect on your balance if restored<\/span>.*\+22\.90/);
  }));

test('after a save the list and the page of an expense say "Saved" (?saved=1), and only then; a GET changes nothing', () =>
  withHome(async ({ call, members, db }) => {
    people(members, ['de', 'en']);
    const made = data(await post(call, '/api/expenses', booking()));
    const banner = text => `<div class="banner banner-info" role="status"><p class="banner-text">${text}</p></div>`;
    const before = db.get('SELECT total_changes() AS n').n;
    for (const path of ['/expenses?month=2026-12&saved=1', `/expenses/${made.id}?saved=1`]) {
      assert.ok((await call(path)).body.includes(banner('Gespeichert.')), path);
      assert.ok((await call(path, { jwt: MARA_JWT() })).body.includes(banner('Saved.')), `${path} in English`);
    }
    for (const path of ['/expenses?month=2026-12', '/expenses?month=2026-12&saved=0', '/expenses?month=2026-12&saved=yes', `/expenses/${made.id}`, `/expenses/${made.id}?saved=`, `/expenses/${made.id}?saved=true`]) {
      assert.ok(!(await call(path)).body.includes('banner-info'), path);
    }
    assert.equal(db.get('SELECT total_changes() AS n').n, before);
  }));

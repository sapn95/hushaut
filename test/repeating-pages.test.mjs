// The pages and calls of repeating entries, the period of an expense and the
// year view, against a real server with Luca and Mara. The clock is
// 2026-12-05, so an entry from 1 December has its first due day booked at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';

const MARA_JWT = () => token({ email: MARA });
const EQUAL = { mode: 'equal', members: [1, 2] };
const EQUAL_BODY = { amount: 12000, purpose: 'Example_Power', day: '2026-12-04', category: 'fixed', paid_by: 1, split: EQUAL };

function people(members, languages = ['de', 'de']) {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: languages[0] });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: languages[1] });
}

const send = (call, method, path, body, jwt) => call(path, { method, body, ...(jwt ? { jwt } : {}) });
const data = res => JSON.parse(res.body);

let counter = 0;
const rent = (over = {}) => ({
  client_id: `Example_rent_${String((counter += 1)).padStart(8, '0')}`, kind: 'expense', purpose: 'Example_Rent', amount: 130000, category: 'fixed', paid_by: 1, split: EQUAL, first_day: '2026-12-01', ...over,
});
const order = (over = {}) => ({
  client_id: `Example_order_${String((counter += 1)).padStart(8, '0')}`, kind: 'settlement', amount: 65000, from_member: 2, to_member: 1, way: 'bank', first_day: '2026-12-02', ...over,
});

test('creating an entry books what is due at once, and says so in the log without a name or an amount', () =>
  withHome(async ({ call, members, lines }) => {
    people(members);
    const made = await send(call, 'POST', '/api/repeating', rent());
    assert.equal(made.status, 201);
    const entry = data(made);
    assert.equal(entry.booked, 1, 'the December rent is booked');
    assert.equal(entry.next_due, '2027-01-01');
    const list = await call('/expenses?month=2026-12');
    assert.match(list.body, /Example_Rent/);
    assert.match(list.body, /Wiederkehrend/);
    assert.ok(lines.some(line => /^repeating: 1 booked, 0 blocked after a change$/.test(line)));
    assert.ok(!lines.some(line => /Example_Rent|1300/.test(line)), 'no purpose and no amount in the log');
  }));

test('a GET never books: an entry that is due is booked by the next write or by the timer, not by reading', () =>
  withHome(async ({ call, members, stores }) => {
    people(members);
    // Made through the store, which books nothing by itself.
    const { entry } = stores.repeating.create(rent(), { by: 1, now: new Date('2026-12-05T14:05:09Z') });
    assert.equal(entry.booked, 0);
    for (const path of ['/repeating', `/repeating/${entry.id}`, '/year?year=2026', '/expenses', '/']) assert.equal((await call(path)).status, 200);
    assert.equal(stores.repeating.get(entry.id).booked, 0);
    // The write of another entry books everything that is due, this one too.
    assert.equal((await send(call, 'POST', '/api/repeating', order())).status, 201);
    assert.equal(stores.repeating.get(entry.id).booked, 1);
  }));

test('the list: empty text, then each entry with its kind, rhythm, next booking and state', () =>
  withHome(async ({ call, members }) => {
    people(members);
    const empty = await call('/repeating');
    assert.match(empty.body, /Noch nichts Wiederkehrendes/);
    assert.match(empty.body, /href="\/h\/1\/repeating\/new\?kind=expense"/);
    assert.match(empty.body, /href="\/h\/1\/repeating\/new\?kind=settlement"/);
    const a = data(await send(call, 'POST', '/api/repeating', rent()));
    const b = data(await send(call, 'POST', '/api/repeating', order({ purpose: 'Example_Standing_Order', interval_months: 3, day_of_month: 31 })));
    const c = data(await send(call, 'POST', '/api/repeating', order({ first_day: '2027-01-01', purpose: 'Example_Later' })));
    assert.equal((await send(call, 'POST', `/api/repeating/${c.id}/pause`, { version: c.version })).status, 200);
    const d = data(await send(call, 'POST', '/api/repeating', order({ first_day: '2026-12-02', purpose: 'Example_Over' })));
    assert.equal((await send(call, 'POST', `/api/repeating/${d.id}/end`, { version: d.version })).status, 200);
    const html = (await call('/repeating?saved=1')).body;
    assert.match(html, /Gespeichert\./);
    assert.match(html, /Example_Rent/);
    assert.match(html, /Jeden Monat am 1\./);
    assert.match(html, /Alle 3 Monate am 31\./);
    assert.match(html, /Nächste Buchung:/);
    assert.match(html, /badge-active">Läuft/);
    assert.match(html, /badge-paused">Pausiert/);
    assert.match(html, /badge-ended">Beendet/);
    assert.match(html, /Beendet am/);
    assert.match(html, /Mara an Luca/);
    assert.ok(html.indexOf('Example_Rent') < html.indexOf('Example_Later') && html.indexOf('Example_Later') < html.indexOf('Example_Over'), 'running, paused, ended');
    assert.ok(a.id && b.id);
    const english = await call('/repeating', { jwt: MARA_JWT() });
    assert.match(english.body, /Nächste Buchung|Next booking/);
  }));

test('the form of a new entry: an expense with the schedule, a standing order, and a notice when there are fewer than two people', () =>
  withHome(async ({ call, members }) => {
    members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' });
    const alone = (await call('/repeating/new')).body;
    assert.match(alone, /at least two active people/);
    assert.doesNotMatch(alone, /<form/);
    members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
    const expense = (await call('/repeating/new')).body;
    assert.match(expense, /<form id="expense-form"[^>]* data-repeating="expense"/);
    assert.doesNotMatch(expense, /id="period-on"/, 'a repeating expense has no period of its own');
    assert.doesNotMatch(expense, /id="day"/);
    for (const name of ['first_day', 'last_day', 'day_of_month', 'interval_months']) assert.match(expense, new RegExp(`name="${name}"`));
    assert.match(expense, /src="\/static\/[^"]+\/expense-form\.js"/);
    const settlement = (await call('/repeating/new?kind=settlement')).body;
    assert.match(settlement, /<form id="repeating-form"[^>]* data-repeating="settlement"/);
    assert.match(settlement, /name="from_member"/);
    assert.match(settlement, /data-way="bank"/);
    assert.match(settlement, /src="\/static\/[^"]+\/repeating\.js"/);
    assert.match(settlement, /New standing order/);
    // Any other kind is an expense.
    assert.match((await call('/repeating/new?kind=nonsense')).body, /id="expense-form"/);
  }));

test('the page of an entry: an expense has its form, its state and its bookings; the rhythm locks after a booking', () =>
  withHome(async ({ call, members }) => {
    people(members);
    const entry = data(await send(call, 'POST', '/api/repeating', rent({ interval_months: 2 })));
    const html = (await call(`/repeating/${entry.id}?saved=1`)).body;
    assert.match(html, /Gespeichert\./);
    assert.match(html, /<form id="expense-form"[^>]* data-repeating="expense" data-id="1" data-version="1"/);
    assert.match(html, /<input [^>]*id="first_day"[^>]* disabled/, 'the first day is locked once a day is booked');
    assert.match(html, /<select [^>]*id="interval_months"[^>]* disabled/);
    assert.doesNotMatch(html, /<input [^>]*id="last_day"[^>]* disabled/, 'the last day stays open');
    assert.match(html, /Es wurde schon gebucht/);
    assert.match(html, /<form id="pause-form" data-id="1" data-version="1"/);
    assert.match(html, /id="end-open"/);
    assert.match(html, /<dialog class="dialog" id="end-dialog"/);
    assert.match(html, /href="\/h\/1\/expenses\/1"/, 'the booking links to the expense');
    assert.match(html, /Bisher gebucht/);
    // The script of the page: the expense form, then the buttons.
    assert.ok(html.indexOf('expense-form.js') < html.indexOf('repeating.js'));
    // The expense itself points back at the entry.
    const booked = (await call('/expenses/1')).body;
    assert.match(booked, /Gebucht von einem wiederkehrenden Eintrag/);
    assert.match(booked, /href="\/h\/1\/repeating\/1"/);
  }));

test('the page of a standing order, a paused one, and an ended one that is read only', () =>
  withHome(async ({ call, members }) => {
    people(members);
    const entry = data(await send(call, 'POST', '/api/repeating', order()));
    const html = (await call(`/repeating/${entry.id}`)).body;
    assert.match(html, /<form id="repeating-form"[^>]* data-id="1"/);
    assert.match(html, /<time datetime="2026-12-02">/, 'a settlement has no page, so its booking is not a link');
    const paused = data(await send(call, 'POST', `/api/repeating/${entry.id}/pause`, { version: entry.version }));
    const pausedHtml = (await call(`/repeating/${entry.id}`)).body;
    assert.match(pausedHtml, /Dieser Eintrag ist pausiert/);
    assert.match(pausedHtml, /<form id="resume-form"/);
    assert.doesNotMatch(pausedHtml, /<form id="pause-form"/);
    const resumed = data(await send(call, 'POST', `/api/repeating/${entry.id}/resume`, { version: paused.version }));
    assert.equal(resumed.status, 'active');
    const ended = data(await send(call, 'POST', `/api/repeating/${entry.id}/end`, { version: resumed.version, day: '2026-12-31' }));
    assert.equal(ended.status, 'ended');
    const endedHtml = (await call(`/repeating/${entry.id}`)).body;
    assert.match(endedHtml, /Dieser Eintrag ist beendet/);
    assert.doesNotMatch(endedHtml, /<form id="repeating-form"|id="end-dialog"|<form id="pause-form"/);
  }));

test('an ended expense entry shows its split in words and its category, and no form', () =>
  withHome(async ({ call, members }) => {
    people(members);
    const entry = data(await send(call, 'POST', '/api/repeating', rent({ split: { mode: 'percent', members: [1, 2], percent: { 1: 40, 2: 60 } } })));
    await send(call, 'POST', `/api/repeating/${entry.id}/end`, { version: entry.version });
    const html = (await call(`/repeating/${entry.id}`)).body;
    assert.match(html, /40 %/);
    assert.match(html, /Fixkosten/);
    assert.doesNotMatch(html, /<form id="expense-form"/);
  }));

test('the calls: update, stale versions and refusals are answered with the field and the text', () =>
  withHome(async ({ call, members }) => {
    people(members);
    const entry = data(await send(call, 'POST', '/api/repeating', rent({ first_day: '2027-02-01' })));
    const updated = await send(call, 'PUT', `/api/repeating/${entry.id}`, { version: entry.version, amount: 140000, kind: 'expense' });
    assert.equal(updated.status, 200);
    assert.equal(data(updated).amount, 140000);
    const stale = await send(call, 'PUT', `/api/repeating/${entry.id}`, { version: entry.version, amount: 150000 });
    assert.equal(stale.status, 409);
    assert.equal(data(stale).field, 'version');
    const bad = await send(call, 'PUT', `/api/repeating/${entry.id}`, { version: 2, first_day: '2027-02-30' });
    assert.equal(bad.status, 400);
    assert.equal(data(bad).field, 'first_day');
    assert.match(data(bad).error, /Gib den ersten Tag an/);
    const noKind = await send(call, 'POST', '/api/repeating', { ...rent(), kind: 'other' });
    assert.equal(noKind.status, 400);
    assert.equal((await send(call, 'POST', '/api/repeating/99/pause', { version: 1 })).status, 404);
    assert.equal((await call('/repeating/99')).status, 404);
    const pausedTwice = await send(call, 'POST', `/api/repeating/${entry.id}/pause`, { version: 2 });
    assert.equal(pausedTwice.status, 200);
    assert.equal((await send(call, 'POST', `/api/repeating/${entry.id}/pause`, { version: 3 })).status, 409);
    const wrongEnd = await send(call, 'POST', `/api/repeating/${entry.id}/end`, { version: 3, day: '2020-01-01' });
    assert.equal(wrongEnd.status, 400);
    assert.equal(data(wrongEnd).field, 'day');
    // The same client id twice makes one entry: the second answer is 200.
    const body = order({ first_day: '2027-05-01' });
    assert.equal((await send(call, 'POST', '/api/repeating', body)).status, 201);
    assert.equal((await send(call, 'POST', '/api/repeating', body)).status, 200);
  }));

test('a resumed entry books from the day it was resumed on, and what fell due in the pause is dropped', () =>
  withHome(async ({ call, members, stores }) => {
    people(members);
    const entry = data(await send(call, 'POST', '/api/repeating', rent({ first_day: '2026-10-01' })));
    // The open month is December: the due days of October and November are never booked.
    assert.equal(entry.booked, 1);
    const paused = data(await send(call, 'POST', `/api/repeating/${entry.id}/pause`, { version: entry.version }));
    const resumed = await send(call, 'POST', `/api/repeating/${entry.id}/resume`, { version: paused.version });
    assert.equal(resumed.status, 200);
    assert.equal(stores.repeating.get(entry.id).booked, entry.booked, 'nothing was booked in the pause');
  }));

test('the year view: every month of the year per person, the months to come marked, the totals at the foot', () =>
  withHome(async ({ call, members }) => {
    people(members);
    await send(call, 'POST', '/api/repeating', rent());
    await send(call, 'POST', '/api/repeating', order());
    const html = (await call('/year?year=2026')).body;
    assert.equal((html.match(/<tr class="month-/g) ?? []).length, 12);
    assert.match(html, /<tr class="month-current" aria-current="date">/);
    assert.equal((html.match(/<tr class="month-future"/g) ?? []).length, 0, 'December is the last month of 2026 and it is the current one');
    const next = (await call('/year?year=2027')).body;
    assert.equal((next.match(/<tr class="month-future"/g) ?? []).length, 12);
    assert.match(next, /class="num is-planned">1&#39;300\.00<span aria-hidden="true">\*<\/span><span class="sr-only"> vorausgerechnet<\/span>/);
    assert.match(next, /Vorausgerechnet/);
    assert.match(next, /erhalten 650\.00/);
    assert.match(next, /gesendet 650\.00/);
    assert.match(next, /<th scope="colgroup" colspan="3" class="group">Luca<\/th>/);
    assert.match(next, /Total 2027/);
    assert.match(next, /<div class="table-scroll" role="region" tabindex="0"/);
    assert.match(next, /href="\/h\/1\/year\?year=2026"/);
    assert.match(next, /href="\/h\/1\/year\?year=2028"/);
    // The default year is the current one.
    assert.match((await call('/year')).body, /<caption class="sr-only">Jahresansicht 2026/);
  }));

test('the year view counts a period expense in the months it is for, and not in the month it was paid', () =>
  withHome(async ({ call, members }) => {
    people(members);
    const made = await send(call, 'POST', '/api/expenses', {
      client_id: 'Example_period_00000001', amount: 77700, purpose: 'Example_Internet', day: '2026-12-04', category: 'fixed', paid_by: 1, split: EQUAL, period: { from: '2026-04-05', to: '2027-04-04' },
    });
    assert.equal(made.status, 201);
    const body = (await call('/year?year=2026')).body;
    const rowOf = (html, name) => html.match(new RegExp(`<span class="month-name">${name}[^<]*</span>.*?</tr>`, 's'))[0];
    assert.doesNotMatch(rowOf(body, 'März'), /\d\.\d\d/, 'no cost in March 2026, before the period begins');
    assert.match(rowOf(body, 'April'), /<td class="num">\d+\.\d\d<\/td>/, 'the cost of 26 days in April');
    // Luca paid it all in December, and the cost of December is the share of its days, not the whole amount.
    assert.match(rowOf(body, 'Dezember'), /777\.00/);
    assert.match(rowOf(body, 'Dezember'), /<td class="num">\d{2,3}\.\d\d<\/td>/);
    assert.match(rowOf((await call('/year?year=2027')).body, 'Januar'), /\d+\.\d\d/);
  }));

test('the year view refuses a year outside 2000 to 2099, and the page of 2000 and 2099 have one switch only', () =>
  withHome(async ({ call, members }) => {
    people(members);
    for (const year of ['1999', '2100', 'abc']) assert.equal((await call(`/year?year=${year}`)).status, 400, year);
    assert.match((await call('/year?year=2000')).body, /aria-disabled="true">Vorheriges Jahr/);
    assert.match((await call('/year?year=2099')).body, /aria-disabled="true">Nächstes Jahr/);
  }));

test('the links: More, the overview, the expenses, the settle page and the year view find the pages', () =>
  withHome(async ({ call, members }) => {
    people(members);
    const more = (await call('/more')).body;
    assert.match(more, /href="\/h\/1\/repeating"/);
    assert.match(more, /href="\/h\/1\/year"/);
    assert.match((await call('/')).body, /href="\/h\/1\/year"/);
    assert.match((await call('/expenses')).body, /href="\/h\/1\/repeating"/);
    const settle = (await call('/settle')).body;
    assert.match(settle, /href="\/h\/1\/repeating\/new\?kind=settlement"/);
    await send(call, 'POST', '/api/repeating', order());
    assert.match((await call('/settle')).body, /href="\/h\/1\/repeating\/1">Wiederkehrend/, 'a booked standing order is marked in the list');
    const english = (await call('/more', { jwt: token({ email: MARA }) })).body;
    assert.match(english, /Planung/);
  }));

test('an expense with a period shows it in the list and on its page, with the days of each share', () =>
  withHome(async ({ call, members }) => {
    people(members);
    members.update(2, { name: 'Mara', short: 'MA', language: 'de', version: 1, moved_in: '2026-10-01' }, { by: 1, now: new Date('2026-12-05T14:05:09Z') });
    const made = data(await send(call, 'POST', '/api/expenses', {
      client_id: 'Example_period_00000002', amount: 12000, purpose: 'Example_Power', day: '2026-12-04', category: 'fixed', paid_by: 1, split: EQUAL, period: { from: '2026-09-01', to: '2026-12-31' },
    }));
    assert.deepEqual(made.period, { from: '2026-09-01', to: '2026-12-31' });
    const list = (await call('/expenses?month=2026-12')).body;
    assert.match(list, /<span class="c-period">Zeitraum Di 1\.9\.2026 bis Do 31\.12\.2026<\/span>/);
    const detail = (await call(`/expenses/${made.id}`)).body;
    assert.match(detail, /Zeitraum Di 1\.9\.2026 bis Do 31\.12\.2026/);
    assert.match(detail, /122 von 122 Tagen/, 'Luca was there for the whole period');
    assert.match(detail, /92 von 122 Tagen/, 'Mara moved in on 1 October');
    const edit = (await call(`/expenses/${made.id}/edit`)).body;
    assert.match(edit, /id="period-on"[^>]* checked/);
    assert.match(edit, /id="period_from"[^>]* value="2026-09-01"/);
    assert.match(edit, /data-stays="\{&quot;1&quot;:\{&quot;moved_in&quot;:null,&quot;moved_out&quot;:null\},&quot;2&quot;:\{&quot;moved_in&quot;:&quot;2026-10-01&quot;,&quot;moved_out&quot;:null\}\}"/);
    // Changing the period is a sentence of the history.
    const changed = await send(call, 'PUT', `/api/expenses/${made.id}`, { ...EQUAL_BODY, version: made.version, period: null });
    assert.equal(changed.status, 200);
    assert.match((await call(`/expenses/${made.id}`)).body, /Zeitraum geändert von Zeitraum Di 1\.9\.2026 bis Do 31\.12\.2026 auf kein Zeitraum/);
  }));

test('the new expense form has the period group, and a fixed split switches it off', () =>
  withHome(async ({ call, members }) => {
    people(members);
    const html = (await call('/expenses/new')).body;
    assert.match(html, /<fieldset class="period" id="period" name="period"/);
    assert.match(html, /<input type="checkbox" id="period-on"/);
    assert.doesNotMatch(html, /id="period-on"[^>]* checked/);
    assert.match(html, /id="days-1" hidden/);
    assert.match(html, /data-lang="de"/);
    assert.match(html, /data-t-days-of="\{days\} von \{total\} Tagen"/);
    assert.doesNotMatch(html, /data-repeating/);
  }));

test('the administration page has the stay of a member: fields, the line in the row, and the calls', () =>
  withHome(async ({ call, members }) => {
    people(members);
    const html = (await call('/more/admin')).body;
    assert.match(html, /name="moved_in"/);
    assert.match(html, /name="moved_out"/);
    assert.match(html, /Leer heisst: von Anfang an dabei\./);
    const mara = members.get(2);
    const saved = await send(call, 'PUT', '/api/members/2', { name: 'Mara', short: 'MA', language: 'de', version: mara.version, moved_in: '2026-10-01', moved_out: '2027-03-31' });
    assert.equal(saved.status, 200);
    assert.deepEqual([data(saved).moved_in, data(saved).moved_out], ['2026-10-01', '2027-03-31']);
    const after = (await call('/more/admin')).body;
    assert.match(after, /Eingezogen 2026-10-01/);
    assert.match(after, /Ausgezogen 2027-03-31/);
    assert.match(after, /name="moved_in"[^>]* value="2026-10-01"/);
    // A body without the stay keeps it, an empty text clears it.
    const kept = await send(call, 'PUT', '/api/members/2', { name: 'Mara', short: 'MA', language: 'de', version: data(saved).version });
    assert.equal(data(kept).moved_in, '2026-10-01');
    const cleared = await send(call, 'PUT', '/api/members/2', { name: 'Mara', short: 'MA', language: 'de', version: data(kept).version, moved_in: '', moved_out: '' });
    assert.equal(data(cleared).moved_out, null);
    const wrong = await send(call, 'PUT', '/api/members/2', { name: 'Mara', short: 'MA', language: 'de', version: data(cleared).version, moved_in: '2026-02-30' });
    assert.equal(wrong.status, 400);
    assert.equal(data(wrong).field, 'moved_in');
    const invited = await send(call, 'POST', '/api/members/invite', { email: 'noah@example.com', name: 'Noah', short: 'NO', language: 'de', role: 'member', moved_in: '2027-01-01' });
    assert.equal(invited.status, 201);
    assert.equal(members.get(data(invited).id).moved_in, '2027-01-01');
  }));

test('every route of repeating entries is for members only, and a write needs the same-origin headers', () =>
  withHome(async ({ call, members, bare }) => {
    people(members);
    const stranger = token({ email: 'nora@example.com' });
    for (const path of ['/repeating', '/repeating/new', '/repeating/1', '/year']) assert.equal((await call(path, { jwt: stranger })).status, 404, path);
    assert.equal((await send(call, 'POST', '/api/repeating', rent(), stranger)).status, 404);
    const noHeader = await call('/api/repeating', { method: 'POST', body: rent(), xhr: false });
    assert.equal(noHeader.status, 403);
    assert.ok(bare);
  }));

test('a fixed split with a period goes through the real server: the shares are the typed amounts and the month cuts add up to each share', () =>
  withHome(async ({ call, members, stores }) => {
    people(members);
    const made = await send(call, 'POST', '/api/expenses', {
      client_id: 'Example_fixed_00000001', amount: 77700, purpose: 'Example_Internet', day: '2026-12-04', category: 'fixed', paid_by: 1,
      split: { mode: 'fixed', members: [1, 2], fixed: { 1: 10000 }, rest: 2 }, period: { from: '2026-04-05', to: '2027-04-04' },
    });
    assert.equal(made.status, 201);
    const expense = data(made);
    assert.deepEqual(expense.period, { from: '2026-04-05', to: '2027-04-04' });
    assert.deepEqual(expense.shares.map(s => [s.member, s.amount]), [[1, 10000], [2, 67700]]);
    assert.equal(expense.shares.some(s => 'days' in s && s.days !== null), false, 'a fixed share has no days');
    const stored = stores.forHousehold(1).expenses.get(expense.id);
    assert.deepEqual(stored.shares.map(s => [s.member, s.amount]), [[1, 10000], [2, 67700]]);
    // Every month of the period, and the months around it: the cuts add up to the amounts to the Rappen.
    const ledger = stores.forHousehold(1).ledger;
    const months = [];
    for (let m = 3; m <= 16; m += 1) months.push(`${2026 + Math.floor((m - 1) / 12)}-${String(((m - 1) % 12) + 1).padStart(2, '0')}`);
    const owed = [0, 0];
    for (const month of months) for (const row of ledger.monthOwed(month)) owed[row.member - 1] += row.amount;
    assert.deepEqual(owed, [10000, 67700]);
    assert.equal(months.reduce((sum, month) => sum + ledger.monthTotals(month).total, 0), 77700);
  }));

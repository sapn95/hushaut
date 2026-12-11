// The month close against a real server: the page, the two writes, the 423
// that a closed month answers every booking with, the 409 of a stale request,
// and a member of another household, who gets nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, NORA, withApp, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';
import de from '../src/i18n/de.mjs';
import en from '../src/i18n/en.mjs';

const NOW = new Date('2026-12-05T14:05:09Z');
const MARA_JWT = () => token({ email: MARA });
const post = (call, path, body, jwt) => call(path, { method: 'POST', body, ...(jwt ? { jwt } : {}) });
const data = res => JSON.parse(res.body);
/** The text a screen reader gets: the visual duplicate of a signed amount is left out. */
const plain = html => html.replace(/<span aria-hidden="true">[^<]*<\/span>/g, '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

/** Luca (id 1, German) and Mara (id 2, English), the books opened in October with a start balance. */
function october({ members, stores }) {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
  stores.household.setStart({ start_month: '2026-10', balances: { 1: 712, 2: -712 } }, { by: 1, now: NOW });
}

const booking = (over = {}) => ({
  client_id: `Example_client_${String(Math.random()).slice(2, 12).padEnd(10, '0')}`, amount: 4580, purpose: 'Example_Coop', day: '2026-12-04', category: 'groceries', paid_by: 1, split: { mode: 'equal', members: [1, 2] }, ...over,
});

test('the close page shows the open month, the balances at its end and what closing does, in both languages', () => withHome(async app => {
  october(app);
  const { call } = app;
  await post(call, '/api/expenses', booking({ day: '2026-10-10', amount: 10000 }));
  const german = await call('/close');
  assert.equal(german.status, 200);
  const text = plain(german.body);
  assert.match(text, /Monatsabschluss/);
  assert.match(text, /Oktober 2026 ist vorbei\. Du kannst den Monat jetzt abschliessen\./);
  assert.match(text, /Saldo am Monatsende Luca \(du\) plus 57\.12 Mara minus 57\.12/, '7.12 start balance and half of the 100.00 Luca paid');
  assert.match(text, /Der Saldo von jedem wird zum Übertrag von November 2026\./);
  assert.doesNotMatch(german.body, /id="close-open"[^>]*disabled/);
  assert.doesNotMatch(german.body, /id="reopen-open"/, 'nothing was closed yet');
  assert.match(german.body, /<script[^>]*src="\/static\/[^"]*\/close\.js"/);
  const english = plain((await call('/close', { jwt: MARA_JWT() })).body);
  assert.match(english, /Month close/);
  assert.match(english, /October 2026 is over\. You can close the month now\./);
  assert.match(english, /Balance at the end of the month Mara \(you\) minus 57\.12 Luca plus 57\.12/);
}));

test('a month that is still running cannot be closed from the page, and says until when it runs', () => withHome(async app => {
  october(app);
  app.stores.household.setStart({ start_month: '2026-12', balances: {} }, { by: 1, now: NOW });
  const page = await app.call('/close');
  const text = plain(page.body);
  assert.match(text, /Dezember 2026 läuft noch bis Do 31\.12\.2026\. Abschliessen kannst du ihn danach\./);
  assert.match(text, /Saldo bisher/);
  assert.match(page.body, /id="close-open"[^>]*disabled/);
  const refused = await post(app.call, '/api/close', { month: '2026-12' });
  assert.equal(refused.status, 409);
  assert.deepEqual(data(refused), { error: de['error.close.not_ended'], field: 'month' });
}));

test('POST /api/close closes the month, and the same request again is a 409 that writes nothing', () => withHome(async app => {
  october(app);
  const { call, stores } = app;
  const first = await post(call, '/api/close', { month: '2026-10' });
  assert.equal(first.status, 200);
  assert.deepEqual(data(first), { closed: '2026-10', open: '2026-11', carry: [{ member: 1, amount: 712 }, { member: 2, amount: -712 }] });
  const ops = app.db.get('SELECT COUNT(*) AS n FROM op').n;
  for (const jwt of [undefined, MARA_JWT()]) {
    const again = await post(call, '/api/close', { month: '2026-10' }, jwt);
    assert.equal(again.status, 409);
    assert.deepEqual(data(again), jwt ? { error: en['error.close.stale'], field: 'version' } : { error: de['error.close.stale'], field: 'version' });
  }
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM op').n, ops);
  assert.equal(stores.household.get().open_month, '2026-11');
  assert.equal((await post(call, '/api/close', {})).status, 400);
  assert.equal((await post(call, '/api/close', { month: 'x' })).status, 400);
}));

test('a booking in a closed month is a 423 with a text that says the month is closed, whatever the kind of write', () => withHome(async app => {
  october(app);
  const { call } = app;
  const old = data(await post(call, '/api/expenses', booking({ day: '2026-10-10' })));
  const gone = data(await post(call, '/api/expenses', booking({ day: '2026-10-11' })));
  await post(call, `/api/expenses/${gone.id}/remove`, { version: 1 });
  const payment = data(await post(call, '/api/settlements', { client_id: 'Example_client_pay_00001', from_member: 2, to_member: 1, amount: 1000, day: '2026-10-12', way: 'cash' }));
  assert.equal((await post(call, '/api/close', { month: '2026-10' })).status, 200);
  const put = (path, body) => call(path, { method: 'PUT', body });
  const attempts = [
    ['create expense', post(call, '/api/expenses', booking({ day: '2026-10-31' })), 'error.day.closed'],
    ['edit expense', put(`/api/expenses/${old.id}`, { ...booking({ day: '2026-11-02' }), version: 1 }), 'error.expense.locked'],
    ['delete expense', post(call, `/api/expenses/${old.id}/remove`, { version: 1 }), 'error.expense.locked'],
    ['restore expense', post(call, `/api/expenses/${gone.id}/restore`, { version: 2 }), 'error.expense.locked'],
    ['edit settlement', put(`/api/settlements/${payment.id}`, { from_member: 2, to_member: 1, amount: 1100, day: '2026-11-02', way: 'cash', version: 1 }), 'error.settlement.locked'],
    ['delete settlement', post(call, `/api/settlements/${payment.id}/remove`, { version: 1 }), 'error.settlement.locked'],
  ];
  for (const [what, pending, key] of attempts) {
    const res = await pending;
    assert.equal(res.status, 423, what);
    assert.deepEqual(data(res), { error: de[key], field: 'day' }, what);
    assert.match(de[key], /abgeschlossen/);
    assert.match(en[key], /closed/);
  }
  // A payment entered late is not refused: it is dated on the first open day.
  const late = await post(call, '/api/settlements', { client_id: 'Example_client_pay_00002', from_member: 2, to_member: 1, amount: 100, day: '2026-10-31', way: 'cash' });
  assert.equal(late.status, 201);
  assert.equal(data(late).day, '2026-11-01');
  // A page of a closed booking is read-only, and a booking in the open month works.
  assert.equal((await post(call, '/api/expenses', booking({ day: '2026-12-02' }))).status, 201);
}));

test('POST /api/reopen opens the month again, refuses a stale request and a month that has bookings, and the statement says where the carry comes from', () => withHome(async app => {
  october(app);
  const { call } = app;
  await post(call, '/api/expenses', booking({ day: '2026-10-10', amount: 10000 }));
  await post(call, '/api/close', { month: '2026-10' });
  const statement = plain((await call('/settle')).body);
  assert.match(statement, /Luca \(du\) Übertrag aus Oktober 2026 plus 57\.12 Bezahlt 0\.00/, 'the carry is the first line of each member');
  assert.doesNotMatch(statement, /Startsaldo/);
  const english = plain((await call('/settle', { jwt: MARA_JWT() })).body);
  assert.match(english, /Mara \(you\) Carried over from October 2026 minus 57\.12 Paid 0\.00/);
  const page = plain((await call('/close')).body);
  assert.match(page, /Abschluss rückgängig machen Oktober 2026 ist abgeschlossen\./);
  assert.match(page, /Oktober 2026 wieder öffnen/);
  const exported = JSON.parse((await call('/export/hushaut.json')).body);
  assert.deepEqual(exported.household, { name: 'Home', start_month: '2026-10', open_month: '2026-11' });
  assert.deepEqual(exported.carry.filter(c => c.source === 'close'), [{ month: '2026-11', member: 1, amount: 5712, source: 'close' }, { month: '2026-11', member: 2, amount: -5712, source: 'close' }]);

  const stale = await post(call, '/api/reopen', { month: '2026-10' });
  assert.equal(stale.status, 409);
  assert.deepEqual(data(stale), { error: de['error.close.stale'], field: 'version' });
  assert.equal((await post(call, '/api/reopen', { month: 'x' })).status, 400);
  // Somebody books in November: the way back is closed.
  await post(call, '/api/expenses', booking({ day: '2026-12-01', purpose: 'Example_Later' }));
  const blocked = await post(call, '/api/reopen', { month: '2026-11' });
  assert.equal(blocked.status, 409);
  assert.deepEqual(data(blocked), { error: de['error.reopen.booked'], field: 'month' });
  assert.match(plain((await call('/close')).body), /In November 2026 wurde schon etwas gebucht\. Darum lässt sich Oktober 2026 nicht mehr öffnen\./);
}));

test('reopening gives the month back with the same numbers', () => withHome(async app => {
  october(app);
  const { call } = app;
  await post(call, '/api/expenses', booking({ day: '2026-10-10', amount: 10000 }));
  const before = plain((await call('/settle')).body);
  await post(call, '/api/close', { month: '2026-10' });
  const done = await post(call, '/api/reopen', { month: '2026-11' });
  assert.equal(done.status, 200);
  assert.deepEqual(data(done), { reopened: '2026-10', open: '2026-10' });
  assert.equal(plain((await call('/settle')).body), before);
  assert.match(plain((await call('/close?reopened=1')).body), /Der Monat ist wieder offen: Oktober 2026\./);
  assert.equal(app.db.get("SELECT COUNT(*) AS n FROM carry WHERE source = 'close'").n, 0);
  assert.match(plain((await call('/close?closed=1')).body), /Der Monat ist abgeschlossen\. Offen ist jetzt Oktober 2026\./, 'the notice is the query, nothing more');
}));

test('the More page and the statement link to the month close', () => withHome(async app => {
  october(app);
  const more = await app.call('/more');
  assert.match(more.body, /<a class="menu-row" href="\/h\/1\/close"><span class="menu-label">Monatsabschluss<\/span><span class="menu-value">Oktober 2026<\/span>/);
  const statement = await app.call('/settle');
  assert.match(statement.body, /href="\/h\/1\/close"/);
  assert.match(plain(statement.body), /Offen ist Oktober 2026\. Beim Abschluss wird der Saldo in den nächsten Monat übertragen\./);
}));

test('a member of another household can neither read, close nor reopen, and nothing changes', () => withApp(async ({ call, stores, db }) => {
  const home = stores.access.createHousehold({ email: LUCA, household: 'Example_Home', name: 'Luca', short: 'LU', language: 'de' }, NOW);
  stores.access.createHousehold({ email: MARA, household: 'Example_Flat', name: 'Mara', short: 'MA', language: 'de' }, NOW);
  const mine = stores.forHousehold(home.household);
  mine.members.invite({ email: 'noah@example.com', name: 'Noah', short: 'NO', language: 'de', role: 'member' }, { by: home.member, now: NOW });
  mine.household.setStart({ start_month: '2026-10', balances: {} }, { by: home.member, now: NOW });
  const snapshot = () => JSON.stringify([db.all('SELECT * FROM household ORDER BY id'), db.all('SELECT * FROM carry'), db.get('SELECT COUNT(*) AS n FROM op')]);
  const before = snapshot();
  const stranger = { jwt: token({ email: MARA }) };
  const asked = [
    await call('/h/1/close', stranger),
    await call('/h/1/api/close', { ...stranger, method: 'POST', body: { month: '2026-10' } }),
    await call('/h/1/api/reopen', { ...stranger, method: 'POST', body: { month: '2026-11' } }),
    await call('/h/1/api/close', { jwt: token({ email: NORA }), method: 'POST', body: { month: '2026-10' } }),
  ];
  const missing = [
    await call('/h/9/close', stranger),
    await call('/h/9/api/close', { ...stranger, method: 'POST', body: { month: '2026-10' } }),
    await call('/h/9/api/reopen', { ...stranger, method: 'POST', body: { month: '2026-11' } }),
    await call('/h/9/api/close', { jwt: token({ email: NORA }), method: 'POST', body: { month: '2026-10' } }),
  ];
  asked.forEach((res, index) => {
    assert.equal(res.status, 404, `request ${index}`);
    assert.equal(res.body, missing[index].body, `request ${index}: the same answer as for a household that does not exist`);
  });
  assert.equal(snapshot(), before);
  // Her own household 2 is hers to close: it has its own open month.
  assert.equal((await call('/h/2/api/close', { ...stranger, method: 'POST', body: { month: '2026-12' } })).status, 409, 'December is still running');
  assert.equal(mine.household.get().open_month, '2026-10');
}));

test('a close leaves a person who never took part removable, on the administration page and in the store', () => withHome(async app => {
  october(app);
  const { call, members, stores } = app;
  const noah = members.add({ name: 'Noah', short: 'NO', language: 'de' });
  await post(call, '/api/expenses', booking({ day: '2026-10-10', amount: 10000 }));
  assert.match((await call('/more/admin')).body, new RegExp(`data-open="remove-${noah.id}"`), 'removable before the close');
  assert.equal((await post(call, '/api/close', { month: '2026-10' })).status, 200);
  const page = (await call('/more/admin')).body;
  assert.match(page, new RegExp(`data-open="remove-${noah.id}"`), 'removable after the close');
  assert.doesNotMatch(page, /data-open="remove-1"/, 'Luca booked and stays');
  assert.equal(stores.members.get(noah.id).id, noah.id);
}));

test('the close dialog says that the close can be undone and its button names the month; the undo button is not red', () => withHome(async app => {
  october(app);
  const { call } = app;
  const dialog = (html, id) => new RegExp(`<dialog class="dialog" id="${id}-dialog".*?</dialog>`, 's').exec(html)[0];
  const german = dialog((await call('/close')).body, 'close');
  assert.match(plain(german), /Rückgängig machen geht, solange in November 2026 nichts gebucht wurde\./);
  assert.match(german, /type="submit">Oktober 2026 abschliessen</);
  const english = dialog((await call('/close', { jwt: MARA_JWT() })).body, 'close');
  assert.match(plain(english), /You can undo the close as long as nothing was booked in November 2026\./);
  assert.match(english, /type="submit">Close October 2026</, 'not a bare "Close", which reads as leaving the sheet');
  assert.doesNotMatch(english, /danger/);
  await post(app.call, '/api/close', { month: '2026-10' });
  const reopen = dialog((await call('/close')).body, 'reopen');
  assert.doesNotMatch(reopen, /danger/, 'the way back is the safe action');
  assert.match(reopen, /type="submit"/);
}));

test('after a close the notice is green and a month that is over as well does not offer the next close as the main button', () => withHome(async app => {
  october(app);
  const { call } = app;
  await post(call, '/api/close', { month: '2026-10' });
  const done = (await call('/close?closed=1')).body;
  assert.match(done, /<div class="banner banner-success" role="status"><p class="banner-text">Der Monat ist abgeschlossen\. Offen ist jetzt November 2026\./);
  assert.match(done, /<div class="banner banner-info"[^>]*><p class="banner-text">November 2026 ist vorbei\./, 'the status line stays, in the other colour');
  assert.match(done, /<button class="btn btn-secondary btn-block" type="button" id="close-open"/);
  const plainPage = (await call('/close')).body;
  assert.match(plainPage, /<button class="btn btn-primary btn-block" type="button" id="close-open"/, 'without the notice it is the main action again');
  assert.doesNotMatch(plainPage, /banner-success/);
  await post(call, '/api/reopen', { month: '2026-11' });
  assert.match((await call('/close?reopened=1')).body, /banner-success/);
}));

test('the texts of the close do not call the balance a carry, and the notice of a closed booking links to the way back', () => withHome(async app => {
  const { call } = app;
  october(app);
  for (const [key, text] of Object.entries(en).filter(([key]) => key.startsWith('close.'))) assert.doesNotMatch(text, /\bcarry\b/i, key);
  await post(call, '/api/expenses', booking({ day: '2026-10-10' }));
  await post(call, '/api/close', { month: '2026-10' });
  const page = (await call('/expenses/1')).body;
  assert.match(page, /Um die Ausgabe zu ändern, mach den Abschluss zuerst rückgängig\./);
  assert.match(page, /<a class="banner-action" href="\/h\/1\/close">Zum Monatsabschluss<\/a>/);
  assert.doesNotMatch(page, /nicht mehr ändern/);
  const reply = await call('/api/expenses/1', { method: 'PUT', body: { ...booking({ day: '2026-11-02' }), version: 1 } });
  assert.equal(reply.status, 423);
  assert.match(data(reply).error, /Monatsabschluss/);
  for (const key of ['error.expense.locked', 'error.settlement.locked', 'error.start.locked', 'expenses.locked_notice']) {
    assert.doesNotMatch(en[key], /no longer|any more/, key);
    assert.doesNotMatch(de[key], /nicht mehr (ändern|geändert)/, key);
  }
}));

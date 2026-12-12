// The people part against a real server: the welcome page and the claim of a
// member, the members, the profile, the start balance, the privacy page and
// the links on the more page. Two people sign in as Luca and Mara. Every
// refusal the store can give is asked for, and no page or answer holds an
// address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, NORA, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';
import { clientId, ctxOf } from './fixtures/ledger.mjs';
import de from '../src/i18n/de.mjs';
import en from '../src/i18n/en.mjs';
import { morePage, routePaths, settingsFor, SETTINGS } from '../src/web/pages/more.mjs';
import { privacyPage, startPage } from '../src/web/pages/people.mjs';
import { navFor } from '../src/web/nav.mjs';
import { ROUTES } from '../src/web/routes/index.mjs';

const mara = () => token({ email: MARA });
const body = res => JSON.parse(res.body);

/** Household 1 with Luca (administrator) and Mara (invited, English). Returns the member ids. */
async function household({ members, stores }) {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
  return stores.members.list().map(m => m.id);
}

/** A booking by Luca, for the tests that need somebody to appear in one. */
const book = (stores, overrides = {}) => stores.expenses.create({
  client_id: clientId(), amount: 4580, purpose: 'Example_Shop', day: '2026-12-04', category: 'groceries', paid_by: 1, split: { mode: 'equal', members: [1, 2] }, ...overrides,
}, ctxOf(1)).expense;

/** No text key shows as itself: a gap in the texts would print `members.title` on the page. */
const noMissingKeys = html => assert.doesNotMatch(html.replace(/<script[\s\S]*?<\/script>/g, ''), /\b(?:members|profile|start|privacy|welcome|more|people|error)\.[a-z_]+\b/);

// ---- welcome and claim -----------------------------------------------------

// ---- add, update, detach, remove --------------------------------------------

test('profile: saving changes the person and the version, a stale version is 409 with the stored one, a missing version is 400', () =>
  withHome(async ctx => {
    const { call, stores } = ctx;
    await household(ctx);
    const before = stores.members.get(1);
    assert.equal(before.version, 1);
    const saved = await call('/api/members/me', { method: 'PUT', body: { name: 'Luca Muster', short: 'lm', language: 'en', version: 1 } });
    assert.equal(saved.status, 200);
    assert.deepEqual(body(saved), { name: 'Luca Muster', short: 'LM', language: 'en', version: 2 });
    assert.equal(stores.members.get(1).name, 'Luca Muster');

    const stale = await call('/api/members/me', { method: 'PUT', body: { name: 'Luca', short: 'lu', language: 'de', version: 1 } });
    assert.equal(stale.status, 409);
    assert.deepEqual(body(stale), { error: en['error.stale'], field: 'version', current: 2 });
    assert.equal(stores.members.get(1).name, 'Luca Muster', 'nothing was written');

    for (const version of [undefined, 0, '2', 1.5, null]) {
      const res = await call('/api/members/me', { method: 'PUT', body: { name: 'Luca', short: 'lu', language: 'de', version } });
      assert.equal(res.status, 400, String(version));
      assert.equal(body(res).field, 'version');
      assert.equal(body(res).error, en['error.version.missing']);
    }
    const taken = await call('/api/members/me', { method: 'PUT', body: { name: 'Luca', short: 'ma', language: 'de', version: 2 } });
    assert.deepEqual(body(taken), { error: en['error.short_taken'], field: 'short' });
    assert.equal(taken.status, 409);
    const invalid = await call('/api/members/me', { method: 'PUT', body: { name: '', short: 'lu', language: 'de', version: 2 } });
    assert.equal(invalid.status, 400);
    assert.equal(body(invalid).field, 'name');
    assert.equal(stores.members.get(2).name, 'Mara', 'only the person looking is changed');
  }));

test('profile: a changed language is the language of the next page', () =>
  withHome(async ctx => {
    const { call } = ctx;
    await household(ctx);
    assert.match((await call('/more/profile')).body, /<html lang="de">/);
    await call('/api/members/me', { method: 'PUT', body: { name: 'Luca', short: 'lu', language: 'en', version: 1 } });
    const page = await call('/more/profile');
    assert.match(page.body, /<html lang="en">/);
    assert.match(page.body, /<h1>Profile<\/h1>/);
    assert.match(page.body, /data-version="2"/, 'the form carries the stored version');
  }));

// ---- the pages ---------------------------------------------------------------

test('members page: alone in the household there is a hint and no dialog', () =>
  withHome(async ({ call, members }) => {
    members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
    const html = (await call('/more/members')).body;
    assert.match(html, /Du bist allein im Haushalt/);
    assert.match(html, /Füge die Person, mit der du teilst, auf der Verwaltungsseite hinzu/, 'an administrator is not told to ask an administrator');
    assert.match(html, /href="\/h\/1\/more\/admin"/);
    assert.doesNotMatch(html, /<dialog/);
  }));

test('profile page: the form is filled with the stored values, "this is not me" has a dialog, and the saved notice shows only for ?saved=1', () =>
  withHome(async ctx => {
    const { call } = ctx;
    await household(ctx);
    const res = await call('/more/profile?saved=1', { jwt: mara() });
    assert.equal(res.status, 200);
    const html = res.body;
    assert.match(html, /<h1>Profile<\/h1>/);
    assert.match(html, /<input id="name" name="name"[^>]*value="Mara"/);
    assert.match(html, /<input id="short" name="short"[^>]*value="MA"/);
    assert.match(html, /<option value="en" selected>/);
    assert.match(html, /class="banner banner-info" role="status"><p class="banner-text">Saved\./);
    assert.doesNotMatch(html, /detach/, 'a sign-in is tied to the person for good');
    assert.match(html, /data-msg-stale="/);
    assert.match(html, /<script type="module" src="\/static\/0\.0\.0-test\/profile\.js"><\/script>/);
    noMissingKeys(html);
    assert.doesNotMatch((await call('/more/profile')).body, /Gespeichert/, 'a plain GET has no notice');
    assert.doesNotMatch((await call('/more/profile?saved=2')).body, /Gespeichert/);
    assert.doesNotMatch(html, /@|example\.com/);
  }));

test('start page: two members get one amount and the choice who owes whom, filled from the stored balance', () =>
  withHome(async ctx => {
    const { call, stores } = ctx;
    await household(ctx);
    const html = (await call('/more/start')).body;
    assert.match(html, /data-mode="two" data-members="1,2"/);
    assert.match(html, /<input id="start_month" name="start_month"[^>]*type="month" value="2026-12"/);
    assert.match(html, /<option value="1">Luca schuldet Mara<\/option>/);
    assert.match(html, /<option value="2" selected>Mara schuldet Luca<\/option>/, 'at 0 the other person is the one who owes');
    assert.match(html, /name="amount"[^>]*value="0\.00"/);
    assert.match(html, /data-msg-saved="Gespeichert\./);
    assert.match(html, /Ab diesem Monat führt hushaut die Buchungen\. Ein abgeschlossener Monat bleibt, wie er ist, bis der Abschluss rückgängig gemacht wird\./);
    assert.match(html, /<button class="btn btn-primary" type="submit">Speichern<\/button>/);
    noMissingKeys(html);

    stores.household.setStart({ start_month: '2026-12', balances: { 1: -8420, 2: 8420 } }, ctxOf(1));
    const filled = (await call('/more/start', { jwt: mara() })).body;
    assert.match(filled, /name="amount"[^>]*value="84\.20"/);
    assert.match(filled, /<option value="1" selected>Luca owes Mara<\/option>/, 'Luca owes Mara, and Mara reads it in English');
    noMissingKeys(filled);
  }));

test('start page: with more than two members one signed amount each and the sum, with one member only the month', () =>
  withHome(async ctx => {
    const { call, stores, members } = ctx;
    members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
    const alone = (await call('/more/start')).body;
    assert.match(alone, /data-mode="none"/);
    assert.match(alone, /Mit einer Person gibt es keinen Startsaldo/);
    assert.match(alone, /href="\/h\/1\/more\/admin"/, 'an administrator is sent to the page that adds people');
    assert.doesNotMatch(alone, /name="amount"|balance_/);
    noMissingKeys(alone);

    members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'de' });
    members.create({ email: NORA, name: 'Noah', short: 'NO', language: 'de' });
    stores.household.setStart({ start_month: '2026-12', balances: { 1: 1000, 2: -400, 3: -600 } }, ctxOf(1));
    const many = (await call('/more/start')).body;
    assert.match(many, /data-mode="many" data-members="1,2,3"/);
    assert.match(many, /name="balance_1"[^>]*value="10\.00"/);
    assert.match(many, /name="balance_2"[^>]*value="-4\.00"/);
    assert.match(many, /name="balance_3"[^>]*value="-6\.00"/);
    assert.match(many, /id="start-sum"/);
    assert.match(many, /<input type="hidden" id="balances" name="balances">/);
    assert.match(many, /id="balances-error"/);
    noMissingKeys(many);
  }));

test('start page: once a month is closed the fields are off, there is no save button, and the page says so', () =>
  withHome(async ctx => {
    const { call, db } = ctx;
    await household(ctx);
    db.run("UPDATE household SET open_month = '2027-01'");
    const html = (await call('/more/start')).body;
    assert.match(html, /Ein Monat wurde schon abgeschlossen\. Um Startmonat oder Startsaldo zu ändern, mach den Abschluss auf der Seite Monatsabschluss rückgängig\./);
    assert.doesNotMatch(html, /type="submit"/);
    assert.match(html, /<input id="start_month"[^>]*disabled/);
    assert.match(html, /<input id="amount"[^>]*disabled/);
    assert.match(html, /<select id="debtor"[^>]*disabled/);
    assert.equal((await call('/api/start', { method: 'PUT', body: { start_month: '2026-12', balances: {} } })).status, 409);
  }));

test('start: both members, the sum, the month and the booking rules, each with the store\'s text on the field it names', () =>
  withHome(async ctx => {
    const { call, stores } = ctx;
    await household(ctx);
    const put = input => call('/api/start', { method: 'PUT', body: input });

    const ok = await put({ start_month: '2026-11', balances: { 2: 8420, 1: -8420 } });
    assert.equal(ok.status, 200);
    assert.deepEqual(body(ok), { start_month: '2026-11', balances: { 1: -8420, 2: 8420 } });
    assert.deepEqual(stores.household.start().balances, [{ member: 1, amount: -8420 }, { member: 2, amount: 8420 }]);
    assert.deepEqual(stores.household.get(), { id: 1, name: 'Home', start_month: '2026-11', open_month: '2026-11' });

    const refusals = [
      [{ start_month: '2026-11', balances: { 1: 100, 2: 0 } }, 400, 'balances', 'error.start.sum'],
      [{ start_month: '2026-11', balances: { 1: 100.5, 2: -100.5 } }, 400, 'balances', 'error.start.balances'],
      [{ start_month: '2026-11', balances: { 1: 100, 99: -100 } }, 400, 'balances', 'error.start.balances'],
      [{ start_month: '2026-11', balances: { 1: 20_000_000, 2: -20_000_000 } }, 400, 'balances', 'error.start.balances'],
      [{ start_month: '2026-11', balances: [] }, 400, 'balances', 'error.start.balances'],
      [{ start_month: '2026-11' }, 400, 'balances', 'error.start.balances'],
      [{ start_month: '2026-13', balances: {} }, 400, 'start_month', 'error.start.month'],
      [{ start_month: '26-11', balances: {} }, 400, 'start_month', 'error.start.month'],
      [{ balances: {} }, 400, 'start_month', 'error.start.month'],
      [{ start_month: '2027-02', balances: {} }, 400, 'start_month', 'error.start.future'],
    ];
    for (const [input, status, field, key] of refusals) {
      const res = await put(input);
      assert.equal(res.status, status, JSON.stringify(input));
      assert.deepEqual(body(res), { error: de[key], field }, JSON.stringify(input));
    }
    assert.deepEqual(stores.household.start().balances, [{ member: 1, amount: -8420 }, { member: 2, amount: 8420 }], 'every refusal left the stored balance alone');

    // A booking in November: the start may not move past it.
    book(stores, { day: '2026-11-20' });
    const late = await put({ start_month: '2026-12', balances: {} });
    assert.equal(late.status, 409);
    assert.deepEqual(body(late), { error: de['error.start.after_booking'], field: 'start_month' });

    const english = await call('/api/start', { method: 'PUT', jwt: mara(), body: { start_month: '2026-11', balances: { 1: 100 } } });
    assert.deepEqual(body(english), { error: en['error.start.sum'], field: 'balances' });
    assert.equal((await call('/api/start', { method: 'PUT', body: { start_month: '2026-11', balances: {} }, site: 'cross-site' })).status, 403);
  }));

test('start: a closed month is a 409 on the month, and an empty balance clears the stored one', () =>
  withHome(async ctx => {
    const { call, stores, db } = ctx;
    await household(ctx);
    await call('/api/start', { method: 'PUT', body: { start_month: '2026-12', balances: { 1: 500, 2: -500 } } });
    const cleared = await call('/api/start', { method: 'PUT', body: { start_month: '2026-12', balances: {} } });
    assert.equal(cleared.status, 200);
    assert.deepEqual(body(cleared), { start_month: '2026-12', balances: {} });
    assert.deepEqual(stores.household.start().balances, []);
    db.run("UPDATE household SET open_month = '2027-01'");
    const locked = await call('/api/start', { method: 'PUT', body: { start_month: '2026-12', balances: {} } });
    assert.equal(locked.status, 409);
    assert.deepEqual(body(locked), { error: de['error.start.locked'], field: 'start_month' });
  }));

test('privacy page: says what is stored, who sees it, where it lies and how to get it out, in both languages, with no address', () =>
  withHome(async ctx => {
    const { call } = ctx;
    await household(ctx);
    const german = (await call('/more/privacy')).body;
    for (const key of ['privacy.stored_title', 'privacy.stored', 'privacy.who_title', 'privacy.who', 'privacy.where_title', 'privacy.where', 'privacy.out_title', 'privacy.out']) {
      assert.ok(german.includes(de[key].replace(/'/g, '&#39;')), `de ${key}`);
    }
    const english = (await call('/more/privacy', { jwt: mara() })).body;
    for (const key of ['privacy.stored_title', 'privacy.stored', 'privacy.who_title', 'privacy.who', 'privacy.where_title', 'privacy.where', 'privacy.out_title', 'privacy.out']) {
      assert.ok(english.includes(en[key].replace(/'/g, '&#39;')), `en ${key}`);
    }
    for (const word of ['name', 'short code', 'language', 'address', 'bookings', 'history', 'every|all members', 'nobody', 'runs the server', 'own server', 'nightly copy', 'export', 'ask whoever runs the server']) {
      assert.match(en['privacy.stored'] + en['privacy.who'] + en['privacy.where'] + en['privacy.out'], new RegExp(word, 'i'), word);
    }
    assert.doesNotMatch(german + english, /@|example\.com/);
    noMissingKeys(german + english);
    assert.match(german, /href="\/h\/1\/more\/export"/, 'the export page exists, so the page links to it');
  }));

test('privacy page: the export link is there when the page exists, and only then', () => {
  const nav = { ...navFor([]), base: '/h/1' };
  const member = { name: 'Luca', short: 'LU' };
  const shown = privacyPage({ member, language: 'en', version: '1.0.0', nav, base: '/h/1', hasExport: true });
  assert.match(shown, /<a class="btn btn-secondary" href="\/h\/1\/more\/export">Export data<\/a>/);
  assert.doesNotMatch(privacyPage({ member, language: 'en', version: '1.0.0', nav, hasExport: false }), /\/more\/export/);
});

// ---- more -----------------------------------------------------------------------

test('more page: the links of the settings pages that exist, with what each holds, and the version', () =>
  withHome(async ctx => {
    const { call } = ctx;
    await household(ctx);
    const html = (await call('/more')).body;
    const hrefs = [...html.matchAll(/<a class="menu-row" href="([^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(hrefs, ['/h/1/settle', '/h/1/repeating', '/h/1/year', '/h/1/budgets', '/h/1/list', '/h/1/chores', '/h/1/notes', '/h/1/close', '/h/1/more/profile', '/h/1/more/account', '/h/1/more/members', '/h/1/more/start', '/h/1/more/split', '/h/1/more/notifications', '/h/1/more/export', '/h/1/more/privacy', '/h/1/more/admin'], 'the statement for the phone first (the bar has no place for it), then the planning pages, then the settings in the order of the list, the administration last, for an administrator');
    const asMember = (await call('/more', { jwt: mara() })).body;
    assert.doesNotMatch(asMember, /\/more\/admin/, 'a member has no administration');
    assert.match(html, /<span class="menu-label">Profil<\/span><span class="menu-value">Luca<\/span>/);
    assert.match(html, /<span class="menu-label">Mitglieder<\/span><span class="menu-value">Luca, Mara<\/span>/);
    assert.match(html, /<span class="menu-label">Startsaldo<\/span><span class="menu-value">Dezember 2026<\/span>/);
    assert.match(html, /<span class="mono">v0\.0\.0-test<\/span>/);
    assert.match(html, /<button class="btn btn-secondary" type="button" id="reset">/);
    noMissingKeys(html);
    const english = (await call('/more', { jwt: mara() })).body;
    assert.match(english, /<span class="menu-label">Start balance<\/span><span class="menu-value">December 2026<\/span>/);
    noMissingKeys(english);
  }));

test('more page: a name with markup is shown as text, in the link note, the members list and the profile form', () =>
  withHome(async ctx => {
    const { call, members } = ctx;
    const name = '"><img src=x onerror=alert(1)>';
    members.create({ email: LUCA, name, short: 'LU', language: 'de' });
    members.create({ email: MARA, name: '<b>Mara</b>', short: 'MA', language: 'de' });
    for (const path of ['/more', '/more/members', '/more/profile', '/more/start']) {
      const res = await call(path);
      assert.equal(res.status, 200, path);
      assert.ok(!res.body.includes('<img') && !res.body.includes('<b>'), `${path}: no tag from a name`);
      assert.match(res.body, /&lt;(?:img src=x onerror=alert\(1\)|b)&gt;/, path);
    }
  }));

test('the list of settings pages: one list, and the export page appears by itself once the table has it', () => {
  assert.deepEqual(SETTINGS.map(item => item.key), ['profile', 'account', 'members', 'start', 'split', 'notifications', 'export', 'privacy', 'admin']);
  assert.deepEqual(settingsFor([]), []);
  assert.deepEqual(settingsFor(['/more/admin', '/more/privacy']).map(item => item.key), ['privacy'], 'not for a member');
  assert.deepEqual(settingsFor(['/more/admin', '/more/privacy'], { admin: true }).map(item => item.key), ['privacy', 'admin']);
  assert.deepEqual(settingsFor(['/more/export', '/expenses', '/more/privacy']).map(item => item.key), ['export', 'privacy']);
  assert.deepEqual(settingsFor(['/more/start', '/more/profile']).map(item => item.key), ['profile', 'start'], 'the list decides the order, not the table');
  const member = { name: 'Luca', short: 'LU' };
  const facts = { name: 'Luca', members: ['Luca', 'Mara'], startMonth: '2026-12' };
  const html = morePage({ member, language: 'en', version: '1.0.0', nav: { ...navFor(['/more']), base: '/h/1' }, paths: ['/more/export', '/more/members'], facts });
  assert.match(html, /<a class="menu-row" href="\/h\/1\/more\/export"><span class="menu-label">Export data<\/span><span class="menu-value">CSV, JSON<\/span>/);
  assert.match(html, /<a class="menu-row" href="\/h\/1\/more\/members"><span class="menu-label">Members<\/span><span class="menu-value">Luca, Mara<\/span>/);
  assert.doesNotMatch(html, /href="\/h\/1\/more\/profile"/);
  assert.doesNotMatch(morePage({ member, language: 'en', version: '1.0.0', nav: navFor(['/more']) }), /menu-row/, 'with no path known there is no link and no empty card');
});

test('routePaths reads the GET routes of the table, and not the writes', async () => {
  const paths = await routePaths();
  for (const path of ['/more', '/more/members', '/more/profile', '/more/start', '/more/privacy']) assert.ok(paths.includes(path), path);
  assert.ok(!paths.includes('/welcome') && !paths.includes('/switch'), 'the pages of a person with no household are not settings');
  assert.ok(!paths.includes('/api/start'));
  assert.deepEqual(paths, ROUTES.filter(r => r.method === 'GET' && r.scope !== 'person').map(r => r.path));
});

test('startPage with fewer than two people to ask and a closed month still renders', () => {
  const member = { id: 1, name: 'Luca', short: 'LU' };
  const html = startPage({ member, language: 'en', version: '1.0.0', nav: navFor([]), members: [member], start: { start_month: '2026-12', balances: [] }, locked: true });
  assert.match(html, /data-mode="none"/);
  assert.match(html, /A month has been closed already/);
});

// ---- no address anywhere ------------------------------------------------------------

test('no page and no answer of the people part holds an address, and no log line does', () =>
  withHome(async ctx => {
    const { call, lines, members } = ctx;
    await household(ctx);
    members.create({ email: NORA, name: 'Noah', short: 'NO', language: 'de' });
    const seen = [];
    const get = async (path, jwt) => seen.push([path, (await call(path, { jwt })).body]);
    for (const jwt of [token(), mara()]) for (const path of ['/more', '/more/members', '/more/profile', '/more/profile?saved=1', '/more/start', '/more/privacy']) await get(path, jwt);
    const writes = [
      ['/api/members/me', 'PUT', token(), { name: 'Luca', short: 'lu', language: 'de', version: 1 }],
      ['/api/members/me', 'PUT', token(), { name: 'Luca', short: 'lu', language: 'de', version: 1 }],
      ['/api/start', 'PUT', token(), { start_month: '2026-12', balances: {} }],
    ];
    for (const [path, method, jwt, input] of writes) {
      const res = await call(path, { method, jwt, body: input });
      seen.push([`${method} ${path}`, res.body]);
    }
    for (const [what, text] of seen) {
      assert.doesNotMatch(text, /example\.com|@/, what);
      assert.ok(!text.includes(LUCA) && !text.includes(MARA), what);
    }
    for (const line of lines) assert.doesNotMatch(line, /example\.com|@/, line);
    assert.ok(seen.length > 8);
  }));

test('every route of the people part needs a member of the household: a stranger meets a household that is not there', () =>
  withHome(async ctx => {
    const { call } = ctx;
    await household(ctx);
    const stranger = token({ email: NORA });
    const closed = [
      ['GET', '/more'], ['GET', '/more/members'], ['GET', '/more/profile'], ['GET', '/more/start'], ['GET', '/more/privacy'],
      ['PUT', '/api/members/me'], ['PUT', '/api/start'],
    ];
    for (const [method, path] of closed) {
      const res = await call(path, { method, jwt: stranger, body: {} });
      assert.equal(res.status, 404, `${method} ${path}`);
    }
    // The 0.2.1 claim and detach of a sign-in are gone.
    for (const path of ['/api/members/claim', '/api/members/detach']) {
      assert.equal((await call(path, { method: 'POST', body: {} })).status, 404, path);
    }
  }));

test('a GET of the people pages writes nothing, also with a query that would show a notice', () =>
  withHome(async ctx => {
    const { call, db } = ctx;
    await household(ctx);
    const changes = () => db.get('SELECT total_changes() AS n').n;
    const before = changes();
    for (const path of ['/more', '/more/members', '/more/profile?saved=1', '/more/start', '/more/privacy', '/welcome']) {
      await call(path);
      await call(path, { jwt: mara() });
    }
    assert.equal(changes(), before);
  }));

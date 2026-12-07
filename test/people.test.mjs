// The people part against a real server: the welcome page and the claim of a
// member, the members, the profile, the start balance, the privacy page and
// the links on the more page. Two people sign in as Luca and Mara. Every
// refusal the store can give is asked for, and no page or answer holds an
// address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, signUp, withApp } from './fixtures/app.mjs';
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

/** Luca signs up, then adds Mara, who signs in as herself later. Returns what `call` needs. */
async function household({ call, stores }, { claim = true } = {}) {
  assert.equal((await call('/api/members', { method: 'POST', body: signUp({ name: 'Luca', short: 'lu' }) })).status, 201);
  if (claim) {
    assert.equal((await call('/api/members', { method: 'POST', jwt: mara(), body: signUp({ name: 'Mara', short: 'ma', language: 'en' }) })).status, 201);
  } else {
    assert.equal((await call('/api/members/add', { method: 'POST', body: { name: 'Mara', short: 'ma', language: 'en' } })).status, 201);
  }
  return stores.members.list().map(m => m.id);
}

/** A booking by Luca, for the tests that need somebody to appear in one. */
const book = (stores, overrides = {}) => stores.expenses.create({
  client_id: clientId(), amount: 4580, purpose: 'Example_Shop', day: '2026-12-04', category: 'groceries', paid_by: 1, split: { mode: 'equal', members: [1, 2] }, ...overrides,
}, ctxOf(1)).expense;

/** No text key shows as itself: a gap in the texts would print `members.title` on the page. */
const noMissingKeys = html => assert.doesNotMatch(html.replace(/<script[\s\S]*?<\/script>/g, ''), /\b(?:members|profile|start|privacy|welcome|more|people|error)\.[a-z_]+\b/);

// ---- welcome and claim -----------------------------------------------------

test('the welcome page: with nobody in the list only the "I am new" form, with members one button each and a confirm step per member', () =>
  withApp(async ctx => {
    const { call } = ctx;
    const empty = await call('/welcome');
    assert.equal(empty.status, 200);
    assert.match(empty.body, /<form id="welcome"/);
    assert.doesNotMatch(empty.body, /data-pick|id="claim"/);
    noMissingKeys(empty.body);

    await household(ctx, { claim: false });
    const page = await call('/welcome', { jwt: mara(), language: 'en' });
    assert.equal(page.status, 200, 'an address without a member');
    assert.match(page.body, /<html lang="en">/);
    // Luca signed in himself: only Mara has no sign-in, so only she is on offer.
    assert.equal(page.body.match(/data-pick="/g).length, 1, 'one button per member without a sign-in');
    assert.doesNotMatch(page.body, /I am Luca|data-pick="1"/);
    assert.match(page.body, /I am Mara/);
    assert.match(page.body, /<div class="claim-confirm" data-confirm="2" hidden>/);
    assert.match(page.body, /Are you Mara, short code MA\?/);
    assert.match(page.body, /<form id="welcome"/, 'the "I am new" form is below');
    assert.match(page.body, /data-taken="LU,MA"/, 'the script avoids the codes of everybody, also of those who are not on offer');
    assert.match(page.body, /<script type="module" src="\/static\/0\.0\.0-test\/welcome\.js"><\/script>/);
    noMissingKeys(page.body);

    const german = await call('/welcome', { jwt: mara(), language: 'de' });
    assert.match(german.body, /Ich bin Mara/);
    assert.match(german.body, /Bist du Mara, Kürzel MA\?/);
    noMissingKeys(german.body);
  }));

test('the welcome page offers nobody who has a sign-in, and when nobody is left it is only the "I am new" form', () =>
  withApp(async ctx => {
    const { call, stores } = ctx;
    assert.equal((await call('/api/members', { method: 'POST', body: signUp({ name: 'Luca', short: 'lu' }) })).status, 201);
    stores.members.add({ name: 'Noah', short: 'no', language: 'en' }, ctxOf(1));
    stores.members.claim(2, 'noah@example.com', ctxOf(2));
    // Mara is allowed in and has no person yet.
    const page = await call('/welcome', { jwt: mara(), language: 'en' });
    assert.equal(page.status, 200);
    assert.doesNotMatch(page.body, /data-pick|id="claim"|I am Luca|I am Noah/, 'both have a sign-in');
    assert.match(page.body, /<form id="welcome"/);
    assert.match(page.body, /data-taken="LU,NO"/, 'their codes are still taken');
  }));

test('claim: a person who has a sign-in is refused with 409 on the member, not on the email, and stays as they are', () =>
  withApp(async ctx => {
    const { call, stores } = ctx;
    await household(ctx, { claim: false });
    const res = await call('/api/members/claim', { method: 'POST', jwt: mara(), body: { member: 1 } });
    assert.equal(res.status, 409);
    // The welcome script walks on for the field `email`, so this must not be it.
    assert.deepEqual(body(res), { error: de['error.member.claimed'], field: 'member' });
    assert.equal(stores.members.findByEmail(MARA), undefined, 'nothing was bound');
    assert.equal(stores.members.get(1).addresses, 1);
    assert.equal(stores.members.findByEmail(LUCA).id, 1, 'Luca keeps the sign-in');
  }));

test('a member who opens the welcome page goes to the home page', () =>
  withApp(async ctx => {
    await household(ctx);
    const res = await ctx.call('/welcome');
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, '/');
  }));

test('claim: a person in the list becomes the sign-in, and the history says who did it', () =>
  withApp(async ctx => {
    const { call, stores, db } = ctx;
    await household(ctx, { claim: false });
    assert.equal(stores.members.findByEmail(MARA), undefined);
    const res = await call('/api/members/claim', { method: 'POST', jwt: mara(), body: { member: 2 } });
    assert.equal(res.status, 200);
    assert.deepEqual(body(res), { name: 'Mara', short: 'MA' });
    assert.equal(stores.members.findByEmail(MARA).id, 2);
    assert.equal((await call('/', { jwt: mara() })).status, 200, 'she is in');
    const op = db.get("SELECT member_id, entity_id, action FROM op WHERE action = 'claim'");
    assert.deepEqual({ ...op }, { member_id: 2, entity_id: 2, action: 'claim' });
  }));

test('claim: no such member and no number are 404, a second claim by the same sign-in is 409, a wrong request is refused first', () =>
  withApp(async ctx => {
    const { call, stores } = ctx;
    assert.equal((await call('/api/members', { method: 'POST', body: signUp() })).status, 201);
    await call('/api/members/add', { method: 'POST', body: { name: 'Mara', short: 'ma', language: 'de' } });
    for (const member of [99, 0, -1, 1.5, '2', null, undefined, [2], { id: 2 }]) {
      const res = await call('/api/members/claim', { method: 'POST', jwt: mara(), body: { member } });
      assert.equal(res.status, 404, JSON.stringify(member));
      assert.equal(body(res).error, de['error.not_found']);
    }
    assert.equal(stores.members.findByEmail(MARA), undefined, 'nothing was bound');
    // Luca has a sign-in already: the 409 the page treats as "an earlier try went through".
    const again = await call('/api/members/claim', { method: 'POST', body: { member: 2 } });
    assert.equal(again.status, 409);
    assert.deepEqual(body(again), { error: de['error.member_exists'], field: 'email' });
    assert.equal((await call('/api/members/claim', { method: 'POST', jwt: mara(), body: { member: 2 }, site: 'cross-site' })).status, 403);
    assert.equal((await call('/api/members/claim', { method: 'POST', jwt: mara(), body: 'nope' })).status, 400);
  }));

test('claim: a person who was set inactive cannot be claimed', () =>
  withApp(async ctx => {
    const { call, db } = ctx;
    await household(ctx, { claim: false });
    db.run('UPDATE member SET active = 0 WHERE id = 2');
    assert.equal((await call('/api/members/claim', { method: 'POST', jwt: mara(), body: { member: 2 } })).status, 404);
    assert.doesNotMatch((await call('/welcome', { jwt: mara() })).body, /I am Mara|Ich bin Mara/, 'and the page does not offer them');
  }));

// ---- add, update, detach, remove --------------------------------------------

test('sign-up: the answer names the new member by id, as add does, and holds no address', () =>
  withApp(async ctx => {
    const { call } = ctx;
    const first = await call('/api/members', { method: 'POST', body: signUp({ name: 'Luca', short: 'lu', language: 'en' }) });
    assert.equal(first.status, 201);
    assert.deepEqual(body(first), { id: 1, name: 'Luca', short: 'LU', language: 'en' });
    // A name another member has, in any case, is refused on the name.
    const clash = await call('/api/members', { method: 'POST', jwt: mara(), body: signUp({ name: 'LUCA', short: 'mx' }) });
    assert.equal(clash.status, 409);
    assert.deepEqual(body(clash), { error: de['error.name_taken'], field: 'name' });
    const second = await call('/api/members', { method: 'POST', jwt: mara(), body: signUp({ name: 'Mara', short: 'ma' }) });
    assert.equal(body(second).id, 2);
    assert.doesNotMatch(first.body + second.body, /@|example\.com/);
  }));

test('add: a person without a sign-in is made, with the short code upper-cased, and the answer holds no address', () =>
  withApp(async ctx => {
    const { call, stores } = ctx;
    await household(ctx);
    const res = await call('/api/members/add', { method: 'POST', body: { name: 'Noah', short: 'no', language: 'en' } });
    assert.equal(res.status, 201);
    assert.deepEqual(body(res), { id: 3, name: 'Noah', short: 'NO', language: 'en' });
    assert.equal(stores.members.get(3).addresses, 0);
    assert.doesNotMatch(res.body, /@|example\.com/);
  }));

test('add: every refusal names its field, in the language of the person', () =>
  withApp(async ctx => {
    const { call } = ctx;
    await household(ctx);
    const cases = [
      [{ name: '', short: 'no', language: 'de' }, 400, 'name', 'error.name'],
      [{ name: 'x'.repeat(41), short: 'no', language: 'de' }, 400, 'name', 'error.name'],
      [{ name: 'Noah', short: 'n', language: 'de' }, 400, 'short', 'error.short'],
      [{ name: 'Noah', short: 'n-', language: 'de' }, 400, 'short', 'error.short'],
      [{ name: 'Noah', short: '\u0410B', language: 'de' }, 400, 'short', 'error.short'],
      [{ name: '\u{1F600}', short: 'no', language: 'de' }, 400, 'name', 'error.name_chars'],
      [{ name: 'No\u200bah', short: 'no', language: 'de' }, 400, 'name', 'error.name_chars'],
      [{ name: 'LUCA', short: 'no', language: 'de' }, 409, 'name', 'error.name_taken'],
      [{ name: 'Noah', short: 'no', language: 'fr' }, 400, 'language', 'error.language'],
      [{ name: 'Noah', short: 'lu', language: 'de' }, 409, 'short', 'error.short_taken'],
      [{ name: 'Noah', short: 'MA', language: 'de' }, 409, 'short', 'error.short_taken'],
    ];
    for (const [input, status, field, key] of cases) {
      const res = await call('/api/members/add', { method: 'POST', body: input });
      assert.equal(res.status, status, JSON.stringify(input));
      assert.deepEqual(body(res), { error: de[key], field });
    }
    assert.equal((await call('/api/members/add', { method: 'POST', body: { name: 'Noah', short: 'no1', language: 'de' } })).status, 400, 'a digit is no letter');
    assert.equal((await call('/api/members/add', { method: 'POST', body: { name: 'Noah', short: 'noa', language: 'de' } })).status, 201);
    const english = await call('/api/members/add', { method: 'POST', jwt: mara(), body: { name: 'Noah', short: 'lu', language: 'de' } });
    assert.deepEqual(body(english), { error: en['error.short_taken'], field: 'short' }, 'Mara reads English');
    assert.equal((await call('/api/members/add', { method: 'POST', jwt: null, body: { name: 'Noah', short: 'no', language: 'de' } })).status, 403);
  }));

test('profile: saving changes the person and the version, a stale version is 409 with the stored one, a missing version is 400', () =>
  withApp(async ctx => {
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
  withApp(async ctx => {
    const { call } = ctx;
    await household(ctx);
    assert.match((await call('/more/profile')).body, /<html lang="de">/);
    await call('/api/members/me', { method: 'PUT', body: { name: 'Luca', short: 'lu', language: 'en', version: 1 } });
    const page = await call('/more/profile');
    assert.match(page.body, /<html lang="en">/);
    assert.match(page.body, /<h1>Profile<\/h1>/);
    assert.match(page.body, /data-version="2"/, 'the form carries the stored version');
  }));

test('detach: the sign-in no longer has a person, the person stays and can be claimed again', () =>
  withApp(async ctx => {
    const { call, stores, db } = ctx;
    await household(ctx);
    const res = await call('/api/members/detach', { method: 'POST', jwt: mara(), body: {} });
    assert.equal(res.status, 200);
    assert.equal(stores.members.findByEmail(MARA), undefined);
    assert.equal(stores.members.get(2).addresses, 0);
    const home = await call('/', { jwt: mara() });
    assert.equal(home.status, 303);
    assert.equal(home.headers.location, '/welcome');
    assert.equal((await call('/api/members/detach', { method: 'POST', jwt: mara(), body: {} })).status, 403, 'without a person there is nothing to detach');
    assert.match((await call('/welcome', { jwt: mara() })).body, /data-pick="2"/, 'she is in the list again');
    assert.equal((await call('/api/members/claim', { method: 'POST', jwt: mara(), body: { member: 2 } })).status, 200);
    const actions = db.all("SELECT action FROM op WHERE entity = 'member' AND entity_id = 2 ORDER BY id").map(row => row.action);
    assert.deepEqual(actions, ['create', 'detach', 'claim']);
  }));

test('remove: a person without bookings is deleted, a person in a booking or in the start balance is refused with the store\'s text', () =>
  withApp(async ctx => {
    const { call, stores } = ctx;
    await household(ctx);
    await call('/api/members/add', { method: 'POST', body: { name: 'Noah', short: 'no', language: 'de' } });
    await call('/api/members/add', { method: 'POST', body: { name: 'Lea', short: 'le', language: 'de' } });
    const removed = await call('/api/members/3/remove', { method: 'POST', body: {} });
    assert.equal(removed.status, 200);
    assert.deepEqual(body(removed), { id: 3 });
    assert.equal(stores.members.list().some(m => m.id === 3), false);

    book(stores);
    // Mara has a sign-in: the store says so before it looks at the bookings.
    const signedIn = await call('/api/members/2/remove', { method: 'POST', body: {} });
    assert.equal(signedIn.status, 409);
    assert.deepEqual(body(signedIn), { error: de['error.member.has_sign_in'], field: 'member' });
    stores.members.detach(MARA, ctxOf(2));
    const booked = await call('/api/members/2/remove', { method: 'POST', body: {} });
    assert.equal(booked.status, 409);
    assert.deepEqual(body(booked), { error: de['error.member.has_bookings'], field: 'member' });

    stores.household.setStart({ start_month: '2026-12', balances: { 4: 500, 1: -500 } }, ctxOf(1));
    const start = await call('/api/members/4/remove', { method: 'POST', body: {} });
    assert.equal(start.status, 409, 'a person in the start balance');
    assert.equal(body(start).field, 'member');

    assert.equal((await call('/api/members/99/remove', { method: 'POST', body: {} })).status, 404);
    const self = await call('/api/members/1/remove', { method: 'POST', body: {} });
    assert.equal(self.status, 409, 'nobody removes the sign-in they are using');
    assert.deepEqual(body(self), { error: de['members.remove_self'], field: 'member' });
    assert.ok(stores.members.get(1), 'Luca is still there');
    assert.equal((await call('/api/members/2/remove', { method: 'POST', body: {}, site: 'cross-site' })).status, 403);
  }));

test('remove: a person who only acted, in no booking, gets the button, and the store refuses because the history names them', () =>
  withApp(async ctx => {
    const { call, stores } = ctx;
    await household(ctx);
    // Mara set the start month with no balances: no booking, no carry row, but a history row by her.
    assert.equal((await call('/api/start', { method: 'PUT', jwt: mara(), body: { start_month: '2026-12', balances: {} } })).status, 200);
    stores.members.detach(MARA, ctxOf(2));
    assert.match((await call('/more/members')).body, /data-open="remove-2"/, 'the page cannot see the history');
    const res = await call('/api/members/2/remove', { method: 'POST', body: {} });
    assert.equal(res.status, 409);
    assert.deepEqual(body(res), { error: de['error.member.has_bookings'], field: 'member' });
    assert.ok(stores.members.get(2));
  }));

test('members page: yourself gets no Remove button even with no booking, and a person who only paid a booking is not offered one', () =>
  withApp(async ctx => {
    const { call, stores } = ctx;
    await household(ctx);
    await call('/api/members/add', { method: 'POST', body: { name: 'Noah', short: 'no', language: 'de' } });
    const before = (await call('/more/members')).body;
    assert.doesNotMatch(before, /data-open="remove-1"/, 'Luca has no booking, still it is his own sign-in');
    assert.doesNotMatch(before, /data-open="remove-2"/, 'Mara has no booking either, but she has a sign-in');
    assert.match(before, /data-open="remove-3"/);
    // Noah only paid: the booking was made by Luca and splits between Luca and Mara.
    book(stores, { paid_by: 3, split: { mode: 'equal', members: [1, 2] } });
    const after = (await call('/more/members')).body;
    assert.doesNotMatch(after, /data-open="remove-3"/);
    assert.equal((await call('/api/members/3/remove', { method: 'POST', body: {} })).status, 409);
  }));

test('remove: a person who created a deleted booking is not offered the button either', () =>
  withApp(async ctx => {
    const { call, stores } = ctx;
    await household(ctx);
    const expense = stores.expenses.create({
      client_id: clientId(), amount: 1000, purpose: 'Example_Shop', day: '2026-12-04', category: 'groceries', paid_by: 1, split: { mode: 'equal', members: [1] },
    }, ctxOf(2)).expense;
    stores.expenses.remove(expense.id, { version: expense.version }, ctxOf(2));
    assert.doesNotMatch((await call('/more/members')).body, /data-open="remove-2"/);
  }));

// ---- the pages ---------------------------------------------------------------

test('members page: who is signed in, a Remove button only where it can work, a dialog for each, and no address', () =>
  withApp(async ctx => {
    const { call, stores } = ctx;
    await household(ctx);
    await call('/api/members/add', { method: 'POST', body: { name: 'Noah', short: 'no', language: 'de' } });
    book(stores, { paid_by: 2, split: { mode: 'equal', members: [2] } });
    const res = await call('/more/members');
    assert.equal(res.status, 200);
    const html = res.body;
    assert.match(html, /<h1>Mitglieder<\/h1>/);
    assert.match(html, /<a class="back" href="\/more"/);
    assert.match(html, /Luca <span class="person-you">\(du\)<\/span>/);
    assert.equal(html.match(/<li class="person">/g).length, 3);
    assert.equal(html.match(/Noch nicht angemeldet/g).length, 1, 'only Noah has no sign-in');
    assert.equal(html.match(/<span>Angemeldet<\/span>/g).length, 2);
    assert.doesNotMatch(html, /data-open="remove-1"/, 'not yourself');
    assert.doesNotMatch(html, /data-open="remove-2"/, 'not a person in a booking');
    assert.match(html, /data-open="remove-3" aria-label="Noah entfernen"/);
    assert.equal(html.match(/<dialog class="dialog"/g).length, 1);
    assert.match(html, /<dialog class="dialog" id="remove-3" aria-labelledby="remove-3-title">/);
    assert.match(html, /Noah entfernen\?/);
    assert.match(html, /data-taken="LU,MA,NO"/);
    assert.match(html, /<script type="module" src="\/static\/0\.0\.0-test\/members\.js"><\/script>/);
    noMissingKeys(html);
    assert.doesNotMatch(html, /@|example\.com/);
    const english = (await call('/more/members', { jwt: mara() })).body;
    assert.match(english, /<h1>Members<\/h1>/);
    assert.match(english, /Luca<\/span><span class="person-meta"><span>Short code LU<\/span><span>Signed in<\/span>/);
    noMissingKeys(english);
  }));

test('members page: alone in the household there is a hint and no dialog', () =>
  withApp(async ({ call }) => {
    await call('/api/members', { method: 'POST', body: signUp() });
    const html = (await call('/more/members')).body;
    assert.match(html, /Du bist allein im Haushalt/);
    assert.doesNotMatch(html, /<dialog/);
  }));

test('profile page: the form is filled with the stored values, "this is not me" has a dialog, and the saved notice shows only for ?saved=1', () =>
  withApp(async ctx => {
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
    assert.match(html, /Detach the sign-in from Mara\?/);
    assert.match(html, /data-open="detach"/);
    assert.match(html, /<form id="detach-form"/);
    assert.match(html, /data-msg-stale="/);
    assert.match(html, /<script type="module" src="\/static\/0\.0\.0-test\/profile\.js"><\/script>/);
    noMissingKeys(html);
    assert.doesNotMatch((await call('/more/profile')).body, /Gespeichert/, 'a plain GET has no notice');
    assert.doesNotMatch((await call('/more/profile?saved=2')).body, /Gespeichert/);
    assert.doesNotMatch(html, /@|example\.com/);
  }));

test('start page: two members get one amount and the choice who owes whom, filled from the stored balance', () =>
  withApp(async ctx => {
    const { call, stores } = ctx;
    await household(ctx);
    const html = (await call('/more/start')).body;
    assert.match(html, /data-mode="two" data-members="1,2"/);
    assert.match(html, /<input id="start_month" name="start_month"[^>]*type="month" value="2026-12"/);
    assert.match(html, /<option value="1">Luca schuldet Mara<\/option>/);
    assert.match(html, /<option value="2" selected>Mara schuldet Luca<\/option>/, 'at 0 the other person is the one who owes');
    assert.match(html, /name="amount"[^>]*value="0\.00"/);
    assert.match(html, /data-msg-saved="Gespeichert\./);
    assert.match(html, /Ab diesem Monat führt hushaut die Buchungen\. Sobald ein Monat abgeschlossen ist, lässt er sich nicht mehr ändern\./);
    assert.match(html, /<button class="btn btn-primary" type="submit">Speichern<\/button>/);
    noMissingKeys(html);

    stores.household.setStart({ start_month: '2026-12', balances: { 1: -8420, 2: 8420 } }, ctxOf(1));
    const filled = (await call('/more/start', { jwt: mara() })).body;
    assert.match(filled, /name="amount"[^>]*value="84\.20"/);
    assert.match(filled, /<option value="1" selected>Luca owes Mara<\/option>/, 'Luca owes Mara, and Mara reads it in English');
    noMissingKeys(filled);
  }));

test('start page: with more than two members one signed amount each and the sum, with one member only the month', () =>
  withApp(async ctx => {
    const { call, stores } = ctx;
    await call('/api/members', { method: 'POST', body: signUp() });
    const alone = (await call('/more/start')).body;
    assert.match(alone, /data-mode="none"/);
    assert.match(alone, /Mit einer Person gibt es keinen Startsaldo/);
    assert.match(alone, /href="\/more\/members"/);
    assert.doesNotMatch(alone, /name="amount"|balance_/);
    noMissingKeys(alone);

    await call('/api/members/add', { method: 'POST', body: { name: 'Mara', short: 'ma', language: 'de' } });
    await call('/api/members/add', { method: 'POST', body: { name: 'Noah', short: 'no', language: 'de' } });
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
  withApp(async ctx => {
    const { call, db } = ctx;
    await household(ctx);
    db.run("UPDATE household SET open_month = '2027-01'");
    const html = (await call('/more/start')).body;
    assert.match(html, /Ein Monat wurde schon abgeschlossen\. Startmonat und Startsaldo lassen sich nicht mehr ändern\./);
    assert.doesNotMatch(html, /type="submit"/);
    assert.match(html, /<input id="start_month"[^>]*disabled/);
    assert.match(html, /<input id="amount"[^>]*disabled/);
    assert.match(html, /<select id="debtor"[^>]*disabled/);
    assert.equal((await call('/api/start', { method: 'PUT', body: { start_month: '2026-12', balances: {} } })).status, 409);
  }));

test('start: both members, the sum, the month and the booking rules, each with the store\'s text on the field it names', () =>
  withApp(async ctx => {
    const { call, stores } = ctx;
    await household(ctx);
    const put = input => call('/api/start', { method: 'PUT', body: input });

    const ok = await put({ start_month: '2026-11', balances: { 2: 8420, 1: -8420 } });
    assert.equal(ok.status, 200);
    assert.deepEqual(body(ok), { start_month: '2026-11', balances: { 1: -8420, 2: 8420 } });
    assert.deepEqual(stores.household.start().balances, [{ member: 1, amount: -8420 }, { member: 2, amount: 8420 }]);
    assert.deepEqual(stores.household.get(), { start_month: '2026-11', open_month: '2026-11' });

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
  withApp(async ctx => {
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
  withApp(async ctx => {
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
    assert.match(german, /href="\/more\/export"/, 'the export page exists, so the page links to it');
  }));

test('privacy page: the export link is there when the page exists, and only then', () => {
  const nav = navFor([]);
  const member = { name: 'Luca', short: 'LU' };
  const shown = privacyPage({ member, language: 'en', version: '1.0.0', nav, hasExport: true });
  assert.match(shown, /<a class="btn btn-secondary" href="\/more\/export">Export data<\/a>/);
  assert.doesNotMatch(privacyPage({ member, language: 'en', version: '1.0.0', nav, hasExport: false }), /\/more\/export/);
});

// ---- more -----------------------------------------------------------------------

test('more page: the links of the settings pages that exist, with what each holds, and the version', () =>
  withApp(async ctx => {
    const { call } = ctx;
    await household(ctx);
    const html = (await call('/more')).body;
    const hrefs = [...html.matchAll(/<a class="menu-row" href="([^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(hrefs, ['/more/profile', '/more/members', '/more/start', '/more/export', '/more/privacy'], 'in the order of the list');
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
  withApp(async ctx => {
    const { call } = ctx;
    const name = '"><img src=x onerror=alert(1)>';
    assert.equal((await call('/api/members', { method: 'POST', body: signUp({ name }) })).status, 201);
    assert.equal((await call('/api/members/add', { method: 'POST', body: { name: '<b>Mara</b>', short: 'ma', language: 'de' } })).status, 201);
    for (const path of ['/more', '/more/members', '/more/profile', '/more/start', '/welcome']) {
      // Luca has a person, so the welcome page is for the other sign-in.
      const res = await call(path, { jwt: path === '/welcome' ? mara() : undefined });
      assert.equal(res.status, 200, path);
      assert.ok(!res.body.includes('<img') && !res.body.includes('<b>'), `${path}: no tag from a name`);
      assert.match(res.body, /&lt;(?:img src=x onerror=alert\(1\)|b)&gt;/, path);
    }
  }));

test('the list of settings pages: one list, and the export page appears by itself once the table has it', () => {
  assert.deepEqual(SETTINGS.map(item => item.key), ['profile', 'members', 'start', 'export', 'privacy']);
  assert.deepEqual(settingsFor([]), []);
  assert.deepEqual(settingsFor(['/more/export', '/expenses', '/more/privacy']).map(item => item.key), ['export', 'privacy']);
  assert.deepEqual(settingsFor(['/more/start', '/more/profile']).map(item => item.key), ['profile', 'start'], 'the list decides the order, not the table');
  const member = { name: 'Luca', short: 'LU' };
  const facts = { name: 'Luca', members: ['Luca', 'Mara'], startMonth: '2026-12' };
  const html = morePage({ member, language: 'en', version: '1.0.0', nav: navFor(['/more']), paths: ['/more/export', '/more/members'], facts });
  assert.match(html, /<a class="menu-row" href="\/more\/export"><span class="menu-label">Export data<\/span><span class="menu-value">CSV, JSON<\/span>/);
  assert.match(html, /<a class="menu-row" href="\/more\/members"><span class="menu-label">Members<\/span><span class="menu-value">Luca, Mara<\/span>/);
  assert.doesNotMatch(html, /href="\/more\/profile"/);
  assert.doesNotMatch(morePage({ member, language: 'en', version: '1.0.0', nav: navFor(['/more']) }), /menu-row/, 'with no path known there is no link and no empty card');
});

test('routePaths reads the GET routes of the table, and not the writes', async () => {
  const paths = await routePaths();
  for (const path of ['/more', '/more/members', '/more/profile', '/more/start', '/more/privacy', '/welcome']) assert.ok(paths.includes(path), path);
  assert.ok(!paths.includes('/api/start'));
  assert.deepEqual(paths, ROUTES.filter(r => r.method === 'GET').map(r => r.path));
});

test('startPage with fewer than two people to ask and a closed month still renders', () => {
  const member = { id: 1, name: 'Luca', short: 'LU' };
  const html = startPage({ member, language: 'en', version: '1.0.0', nav: navFor([]), members: [member], start: { start_month: '2026-12', balances: [] }, locked: true });
  assert.match(html, /data-mode="none"/);
  assert.match(html, /A month has been closed already/);
});

// ---- no address anywhere ------------------------------------------------------------

test('no page and no answer of the people part holds an address, and no log line does', () =>
  withApp(async ctx => {
    const { call, lines } = ctx;
    await household(ctx);
    await call('/api/members/add', { method: 'POST', body: { name: 'Noah', short: 'no', language: 'de' } });
    const seen = [];
    const get = async (path, jwt) => seen.push([path, (await call(path, { jwt })).body]);
    for (const jwt of [token(), mara()]) for (const path of ['/more', '/more/members', '/more/profile', '/more/profile?saved=1', '/more/start', '/more/privacy']) await get(path, jwt);
    await call('/api/members/detach', { method: 'POST', jwt: mara(), body: {} });
    await get('/welcome', mara());
    const writes = [
      ['/api/members/claim', 'POST', mara(), { member: 2 }],
      ['/api/members/claim', 'POST', mara(), { member: 2 }],
      ['/api/members/add', 'POST', token(), { name: 'Jan', short: 'ja', language: 'de' }],
      ['/api/members/add', 'POST', token(), { name: 'Jan', short: 'ja', language: 'de' }],
      ['/api/members/me', 'PUT', token(), { name: 'Luca', short: 'lu', language: 'de', version: 1 }],
      ['/api/members/me', 'PUT', token(), { name: 'Luca', short: 'lu', language: 'de', version: 1 }],
      ['/api/members/detach', 'POST', token(), {}],
      ['/api/members/9/remove', 'POST', token(), {}],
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
    assert.ok(seen.length > 15);
  }));

test('every route of the people part needs a member, except the welcome page, the sign-up and the claim', () =>
  withApp(async ({ call }) => {
    const stranger = token({ email: MARA });
    const open = [['GET', '/welcome'], ['POST', '/api/members'], ['POST', '/api/members/claim']];
    const closed = [
      ['GET', '/more', 303], ['GET', '/more/members', 303], ['GET', '/more/profile', 303], ['GET', '/more/start', 303], ['GET', '/more/privacy', 303],
      ['POST', '/api/members/add', 403], ['PUT', '/api/members/me', 403], ['POST', '/api/members/detach', 403], ['POST', '/api/members/2/remove', 403], ['PUT', '/api/start', 403],
    ];
    for (const [method, path, status] of closed) {
      const res = await call(path, { method, jwt: stranger, body: {} });
      assert.equal(res.status, status, `${method} ${path}`);
    }
    assert.equal((await call(open[0][1], { jwt: stranger })).status, 200);
    assert.equal((await call(open[2][1], { method: 'POST', jwt: stranger, body: { member: 5 } })).status, 404);
  }));

test('a GET of the people pages writes nothing, also with a query that would show a notice', () =>
  withApp(async ctx => {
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

// What the review of 0.3.0 found, one test each: the administration page has
// a layout, an administrator is led to the page that adds people, a member who
// opens an administrators' page is told so, a phone shows the household's
// name, and an old tab that writes to a moved path is told that hushaut was
// updated. Two households, Mara in both: a member in the first, the
// administrator of the second.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LUCA, MARA, withApp } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';
import { adminPage } from '../src/web/pages/admin.mjs';
import { navFor } from '../src/web/nav.mjs';
import { peoplePath } from '../src/web/pages/parts.mjs';
import { membersPage } from '../src/web/pages/people.mjs';
import { fewMembersPage } from '../src/web/pages/expense-form.mjs';

const NOW = new Date('2026-12-05T14:05:09Z');
const as = email => ({ jwt: token({ email }) });
const CSS = readFileSync(join(import.meta.dirname, '..', 'public', 'app.css'), 'utf8');

function seed(stores) {
  const home = stores.access.createHousehold({ email: LUCA, household: 'Example_Home', name: 'Luca', short: 'LU', language: 'en' }, NOW);
  const mara = stores.forHousehold(home.household).members.invite({ email: MARA, name: 'Mara', short: 'MA', language: 'en', role: 'member' }, { by: home.member, now: NOW });
  const flat = stores.access.createHousehold({ email: MARA, household: 'Example_Flat', name: 'Mara', short: 'MA', language: 'en' }, NOW);
  return { a: home.household, b: flat.household, luca: home.member, mara: mara.id };
}

test('a non-boolean `active` is a 400 with the text of a refused body, never a 500, and nothing changes', () =>
  withApp(async ({ call, stores, lines }) => {
    const s = seed(stores);
    for (const active of ['no', 1, null, [], { a: 1 }]) {
      const res = await call(`/h/${s.a}/api/members/${s.mara}/active`, { method: 'POST', body: { active, version: 1 }, ...as(LUCA) });
      assert.equal(res.status, 400, JSON.stringify(active));
      assert.deepEqual(JSON.parse(res.body), { error: 'The details could not be read.', field: 'active' });
    }
    assert.equal(stores.forHousehold(s.a).members.get(s.mara).active, 1);
    assert.deepEqual(lines.filter(line => line.startsWith('error on')), []);
    const ok = await call(`/h/${s.a}/api/members/${s.mara}/active`, { method: 'POST', body: { active: false, version: 1 }, ...as(LUCA) });
    assert.equal(ok.status, 200);
  }));

test('a member on an administrators\' page is told that, inside the frame, with the way back to More', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    const res = await call(`/h/${s.a}/more/admin`, as(MARA));
    assert.equal(res.status, 403);
    assert.match(res.body, /<title>Administrators only · hushaut<\/title>/);
    assert.match(res.body, /Only administrators of this household/);
    assert.match(res.body, /class="nav"/, 'the navigation is there');
    assert.match(res.body, /<a class="btn btn-secondary" href="\/h\/1\/more">Back to More<\/a>/);
    assert.doesNotMatch(res.body, /sign-in may not use|Sign in with another address/);
  }));

test('an administrator is led to the administration page, a member to the list of members', () => {
  assert.equal(peoplePath({ role: 'admin' }), '/more/admin');
  assert.equal(peoplePath({ role: 'member' }), '/more/members');
  return withApp(async ({ call, stores }) => {
    const s = seed(stores);
    // Household 2 has Mara alone, as its administrator; household 1 has two active people.
    const alone = await call(`/h/${s.b}/`, as(MARA));
    assert.match(alone.body, /href="\/h\/2\/more\/admin"/, 'the onboarding step of an administrator');
    assert.doesNotMatch(alone.body, /href="\/h\/2\/more\/members"/);
    const settle = await call(`/h/${s.b}/settle`, as(MARA));
    assert.match(settle.body, /<a class="banner-action" href="\/h\/2\/more\/admin">/);
    const members = await call(`/h/${s.b}/more/members`, as(MARA));
    assert.match(members.body, /href="\/h\/2\/more\/admin"/);
    assert.doesNotMatch(members.body, /Ask an administrator/);
  });
});

test('a plain member is led to the list of members and told to ask an administrator', () => {
  const member = { id: 2, name: 'Mara', short: 'MA', language: 'en', role: 'member' };
  const nav = { ...navFor(['/', '/more', '/more/members']), base: '/h/1' };
  const alone = [{ id: 2, name: 'Mara', short: 'MA', addresses: 1, active: 1 }];
  const list = membersPage({ member, language: 'en', version: '0.0.0-test', nav, members: alone, base: '/h/1' });
  assert.match(list, /Ask an administrator to add the person you share with/);
  assert.doesNotMatch(list, /more\/admin/);
  const settle = fewMembersPage({ member, language: 'en', version: '0.0.0-test', nav, base: '/h/1' });
  assert.match(settle, /<a class="banner-action" href="\/h\/1\/more\/members">/);
});

test('the household name is in the header of every page for a person with two households, and for nobody else', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    for (const path of ['/', '/expenses', '/expenses/new', '/settle', '/more/admin']) {
      const two = await call(`/h/${s.b}${path}`, as(MARA));
      assert.equal(two.status, 200, path);
      assert.match(two.body, /<a class="top-household" href="\/switch"[^>]*>Example_Flat<\/a>/, path);
    }
    // Pages below another one carry it too, in the heading beside the back link.
    assert.match((await call(`/h/${s.b}/more/admin`, as(MARA))).body, /<header class="top top-below">[\s\S]*?class="top-household"/);
    const one = await call(`/h/${s.a}/`, as(LUCA));
    assert.doesNotMatch(one.body, /top-household/);
    assert.match(CSS, /\.top-household \{[^}]*color: var\(--muted\)/);
  }));

test('the switch page marks the household of the hint and offers the way back; an unknown hint changes nothing', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    const hinted = await call('/switch', { ...as(MARA), language: 'en', headers: { cookie: `hushaut_h=${s.b}` } });
    assert.match(hinted.body, /<a class="menu-row" href="\/h\/2\/" aria-current="true"><span class="menu-label">Example_Flat<\/span><span class="menu-value">Current · Administrator<\/span>/);
    assert.match(hinted.body, /<a class="btn btn-secondary" href="\/h\/2\/">Back to Example_Flat<\/a>/);
    assert.doesNotMatch(hinted.body.split('Example_Home')[1].split('</a>')[0], /Current/);
    for (const cookie of ['hushaut_h=99', 'hushaut_h=0', 'other=1']) {
      const res = await call('/switch', { ...as(MARA), language: 'en', headers: { cookie } });
      assert.doesNotMatch(res.body, /aria-current|Back to/, cookie);
    }
    // Luca belongs to household 1 only: a hint at household 2 is no way back for him.
    const luca = await call('/switch', { ...as(LUCA), headers: { cookie: `hushaut_h=${s.b}` } });
    assert.doesNotMatch(luca.body, /Back to|aria-current/);
  }));

test('a write to an old path without the household is 410 with the update text and writes nothing; a path that is no route stays 404', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    const before = stores.forHousehold(s.a).members.list().length;
    for (const [method, path] of [['POST', '/api/expenses'], ['PUT', '/api/expenses/3'], ['POST', '/api/settlements'], ['PUT', '/api/members/me'], ['POST', '/api/members/claim']]) {
      const res = await call(path, { method, body: {}, language: 'en', ...as(LUCA) });
      if (path === '/api/members/claim') { assert.equal(res.status, 404, 'the claim route is gone'); continue; }
      assert.equal(res.status, 410, path);
      assert.deepEqual(JSON.parse(res.body), { error: 'hushaut was updated. Reload the page and enter it again.' }, path);
      assert.equal(res.headers.location, undefined, 'no redirect: a stale tab must not write into a household chosen by cookie');
    }
    assert.equal(stores.forHousehold(s.a).members.list().length, before);
    assert.equal((await call('/api/nope', { method: 'POST', body: {}, ...as(LUCA) })).status, 404);
    // German for a browser that asks for it.
    const de = await call('/api/expenses', { method: 'POST', body: {}, language: 'de', ...as(LUCA) });
    assert.match(JSON.parse(de.body).error, /^hushaut wurde aktualisiert\./);
  }));

test('the welcome page tells a person who wants to join that an administrator has to add the address', () =>
  withApp(async ({ call }) => {
    const res = await call('/welcome', { ...as(LUCA), language: 'en' });
    assert.equal(res.status, 200);
    assert.match(res.body, /Want to join a household that already exists\? Do not start a new one\./);
  }));

test('inviting an address a household already has is refused with the designed wording', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    const res = await call(`/h/${s.a}/api/members/invite`, { method: 'POST', body: { email: MARA, name: 'Noah', short: 'NO', language: 'en', role: 'member' }, ...as(LUCA) });
    assert.equal(res.status, 409);
    assert.equal(JSON.parse(res.body).error, 'This household already has a person with this address.');
  }));

const luca = { id: 1, name: 'Luca', short: 'LU', language: 'en', active: 1, role: 'admin', version: 3, signIns: [{ id: 11, address: 'luca@example.com' }] };
const sam = { id: 2, name: 'Sam', short: 'SA', language: 'en', active: 1, role: 'admin', version: 1, signIns: [{ id: 12, address: 'sam@example.com' }, { id: 13, address: 'sam.second@example.com' }] };
const render = member => adminPage({ member, language: 'en', version: '0.0.0-test', nav: navFor(['/', '/more']), base: '/h/1', household: { id: 1, name: 'Example_Home' }, people: [luca, sam], used: new Set([1, 2]) });

test('the own last address has no remove button and no dialog; another administrator may remove it, and a second address of oneself too', () => {
  const own = render(luca);
  assert.match(own, /<span class="signin-address">luca@example\.com<\/span>/, 'the address is still shown');
  assert.doesNotMatch(own, /signin-11/);
  assert.match(own, /data-open="signin-12"/, 'Sam has two addresses and Luca is not Sam');
  const asSam = render(sam);
  assert.match(asSam, /data-open="signin-12"/, 'a person with two addresses may remove one of them');
  assert.match(asSam, /data-open="signin-11"/);
});

test('no role button on the own row of an administrator, but on everybody else\'s', () => {
  const html = render(luca);
  const form = id => html.match(new RegExp(`<form class="person-actions" data-person="${id}"[\\s\\S]*?</form>`))[0];
  assert.doesNotMatch(form(1), /data-role/);
  assert.match(form(2), /data-role="member"/);
});

test('the administration page has a rule in the stylesheet for each class it writes, so that a person is a block and no longer a row of squeezed parts', () => {
  const html = render(luca);
  const used = new Set([...html.matchAll(/class="([^"]+)"/g)].flatMap(m => m[1].split(/\s+/)));
  for (const name of ['admin-person', 'signins', 'signin', 'signin-address', 'signin-add', 'person-actions']) {
    assert.ok(used.has(name), `${name} is on the page`);
    assert.match(CSS, new RegExp(`\\.${name}\\b[^{]*\\{`), `${name} has a rule`);
  }
  // The mark and the name share a line; everything else spans the card.
  assert.match(CSS, /\.admin-person \{[^}]*display: grid/);
  assert.match(CSS, /\.signin-address \{[^}]*overflow-wrap: anywhere/);
  assert.match(CSS, /\.person-actions \{[^}]*flex-wrap: wrap/);
});

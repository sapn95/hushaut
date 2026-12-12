// The frame of release 0.3.0 against a real server and real stores: the
// household in the path, who gets in, where the old paths and the root lead,
// the hint cookie, and who may start a household. Two households, Mara in
// both, with her own language in each.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, NORA, ORIGIN, startBody, withApp } from './fixtures/app.mjs';
import { raw } from './fixtures/raw.mjs';
import { token } from './fixtures/access.mjs';
import { json, page } from '../src/web/answers.mjs';
import { ROUTES } from '../src/web/routes/index.mjs';

const NOW = new Date('2026-12-05T14:05:09Z');
const as = email => ({ jwt: token({ email }) });

/**
 * Household 1 (Example_Home): Luca, administrator, German, and Mara, a member,
 * English. Household 2 (Example_Flat): Mara, administrator, German. So the
 * same address is in two households with a different language and role.
 */
function seed(stores) {
  const home = stores.access.createHousehold({ email: LUCA, household: 'Example_Home', name: 'Luca', short: 'LU', language: 'de' }, NOW);
  const mara = stores.forHousehold(home.household).members.invite({ email: MARA, name: 'Mara', short: 'MA', language: 'en', role: 'member' }, { by: home.member, now: NOW });
  const flat = stores.access.createHousehold({ email: MARA, household: 'Example_Flat', name: 'Mara', short: 'MA', language: 'de' }, NOW);
  return { a: home.household, b: flat.household, luca: home.member, maraInA: mara.id, maraInB: flat.member };
}

test('the household is the raw prefix: /h/1 and /h/1/ are the same page, and an id with a zero, an escape or a double slash is no household', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    const overview = await call(`/h/${s.a}/`);
    assert.equal(overview.status, 200);
    assert.equal((await call(`/h/${s.a}`)).body, overview.body);
    // Not a prefix, so a path with no household, which has no such route.
    for (const path of ['/h/01/', '/h/%31/', '/h/1x/', '/h/0/', '/h/-1/', '/h/1e0/', '/h/', '/h', '/H/1/']) {
      assert.equal((await call(path)).status, 404, path);
    }
    // A prefix, and then a path the household does not have.
    for (const path of ['/h/1//', '/h/1/%2e%2e/', '/h/1/expenses/', '/h/1/nope']) {
      assert.equal((await call(path)).status, 404, path);
    }
    assert.match(overview.body, /<body class="app-body" data-base="\/h\/1">/);
  }));

test('a household that is not yours answers the same 404 as one that does not exist, to a page and to the API', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    // Nora is nobody here, Luca is in household 1 only.
    for (const who of [NORA, LUCA]) {
      const strange = await call(`/h/${s.b}/expenses`, as(who));
      const missing = await call('/h/999/expenses', as(who));
      assert.equal(strange.status, 404, who);
      assert.equal(strange.body, missing.body, `${who}: no tell between not yours and not there`);
      assert.doesNotMatch(strange.body, /<nav/, 'the bare page');
      const api = await call(`/h/${s.b}/api/expenses`, { method: 'POST', body: {}, ...as(who) });
      const apiMissing = await call('/h/999/api/expenses', { method: 'POST', body: {}, ...as(who) });
      assert.equal(api.status, 404);
      assert.equal(api.body, apiMissing.body);
      assert.deepEqual(JSON.parse(api.body), { error: 'Das gibt es nicht oder nicht mehr. Lade die Seite neu.' });
    }
  }));

test('a household route with admin: true is 403 for a member and for an administrator of another household', () => {
  const routes = [
    { method: 'GET', path: '/more/secret', admin: true, handler: () => page('<p>for administrators</p>') },
    { method: 'POST', path: '/api/secret', admin: true, handler: () => json(200, { done: true }) },
  ];
  return withApp(async ({ call, stores }) => {
    const s = seed(stores);
    // Luca administers household 1; Mara is a member there and the administrator of household 2.
    assert.equal((await call(`/h/${s.a}/more/secret`, as(LUCA))).status, 200);
    assert.equal((await call(`/h/${s.b}/more/secret`, as(MARA))).status, 200);
    const refused = await call(`/h/${s.a}/more/secret`, as(MARA));
    assert.equal(refused.status, 403);
    assert.match(refused.body, /data-error="admin_only"/);
    const api = await call(`/h/${s.a}/api/secret`, { method: 'POST', body: {}, ...as(MARA) });
    assert.equal(api.status, 403);
    assert.deepEqual(JSON.parse(api.body), { error: 'You have no access to this.' }, 'in Mara\'s language in this household');
    assert.equal((await call(`/h/${s.a}/api/secret`, { method: 'POST', body: {}, ...as(LUCA) })).status, 200);
  }, { routes });
});

test('the API answers JSON under the prefix, for the refusals as well', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    for (const [path, method, status] of [
      [`/h/${s.a}/api/nope`, 'POST', 404],
      [`/h/${s.a}/api/expenses/1`, 'DELETE', 405],
      [`/h/${s.a}/api/expenses/1/remove`, 'GET', 405],
    ]) {
      const res = await call(path, { method, body: {} });
      assert.equal(res.status, status, `${method} ${path}`);
      assert.match(res.headers['content-type'], /^application\/json/, `${method} ${path}`);
    }
    // A write is bound by the household's own members: Luca cannot book for Mara of household 2.
    const foreign = await call(`/h/${s.a}/api/expenses`, { method: 'POST', body: { client_id: 'Example_client_00000001', amount: 1000, purpose: 'Example_Coop', day: '2026-12-04', category: 'groceries', paid_by: s.maraInB, split: { mode: 'equal', members: [s.luca, s.maraInB] } } });
    assert.equal(foreign.status, 400, 'a member of another household is no payer here');
    assert.match(foreign.headers['content-type'], /^application\/json/);
  }));

test('an old path without the prefix is a 303 to the only household, with the path and the query kept', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    // Luca has one household, so every old GET goes there.
    for (const [path, to] of [
      ['/expenses', `/h/${s.a}/expenses`],
      ['/expenses?month=2026-11&category=groceries', `/h/${s.a}/expenses?month=2026-11&category=groceries`],
      ['/expenses/new', `/h/${s.a}/expenses/new`],
      ['/more', `/h/${s.a}/more`],
      ['/settle?saved=1', `/h/${s.a}/settle?saved=1`],
      ['/export/hushaut.json', `/h/${s.a}/export/hushaut.json`],
    ]) {
      const res = await call(path, as(LUCA));
      assert.equal(res.status, 303, path);
      assert.equal(res.headers.location, to, path);
    }
    // Only a GET is sent on. A write without a household has no route, and the API is not a page.
    // A write is answered 410, not 404: it comes from a tab of 0.2 that was open during the upgrade.
    assert.equal((await call('/api/expenses', { method: 'POST', body: {}, ...as(LUCA) })).status, 410);
    assert.equal((await call('/api/expenses', as(LUCA))).status, 404);
    assert.equal((await call('/nope', as(LUCA))).status, 404, 'a path that is no route of a household is no bookmark');
  }));

test('with two households the root and the old paths follow the cookie, and without one they ask the person', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    const mara = as(MARA);
    const root = await call('/', mara);
    assert.equal(root.status, 303);
    assert.equal(root.headers.location, '/switch', 'two households and no hint: the person chooses');
    assert.equal((await call('/expenses', mara)).headers.location, '/switch');
    // The hint picks one of the two.
    for (const id of [s.a, s.b]) {
      const hinted = { ...mara, headers: { cookie: `hushaut_h=${id}` } };
      assert.equal((await call('/', hinted)).headers.location, `/h/${id}/`);
      assert.equal((await call('/expenses?month=2026-12', hinted)).headers.location, `/h/${id}/expenses?month=2026-12`);
    }
    // A hint that names a household she is not in, or one that is not there, or garbage, is ignored.
    for (const cookie of [`hushaut_h=${s.b + 1}`, 'hushaut_h=0', 'hushaut_h=01', 'hushaut_h=%31', 'hushaut_h=abc', 'hushaut_h=', 'other=1', 'hushaut_h=99999999999999999999']) {
      const res = await call('/', { ...mara, headers: { cookie } });
      assert.equal(res.headers.location, '/switch', cookie);
    }
    // Luca is in household 1 only: a hint for the other one does not open it, and he goes to his own.
    const luca = { ...as(LUCA), headers: { cookie: `hushaut_h=${s.b}` } };
    assert.equal((await call('/', luca)).headers.location, `/h/${s.a}/`);
    assert.equal((await call('/expenses', luca)).headers.location, `/h/${s.a}/expenses`);
  }));

test('the root for nobody: a founder with no household goes to the form, a stranger gets the 403 page, a founder with households goes to them', () =>
  withApp(async ({ call, stores }) => {
    const first = await call('/');
    assert.equal(first.status, 303);
    assert.equal(first.headers.location, '/welcome');
    const stranger = await call('/', as(NORA));
    assert.equal(stranger.status, 403);
    seed(stores);
    assert.equal((await call('/')).headers.location, '/h/1/');
  }));

test('the hint cookie is set by a household page read with GET and nothing else, and carries the flags it is meant to', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    const page = await call(`/h/${s.b}/more`, as(MARA));
    assert.equal(page.status, 200);
    assert.deepEqual(page.headers['set-cookie'], [`hushaut_h=${s.b}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly; Secure`], 'Secure, because PUBLIC_ORIGIN is https');
    // Everything else leaves it alone: an API answer, a download, a redirect, an error, a HEAD, a person page, a write.
    const quiet = [
      await call(`/h/${s.b}/api/expenses`, { method: 'POST', body: {}, ...as(MARA) }),
      await call(`/h/${s.b}/export/hushaut.json`, as(MARA)),
      await call(`/h/${s.b}/more`, { method: 'HEAD', ...as(MARA) }),
      await call(`/h/${s.b}/nope`, as(MARA)),
      await call(`/h/${s.b}/expenses/99999`, as(MARA)),
      await call('/expenses', as(MARA)),
      await call('/switch', as(MARA)),
      await call('/', as(MARA)),
      await call(`/h/${s.a}/more/admin`, as(MARA)),
      await call('/h/999/more', as(MARA)),
    ];
    for (const res of quiet) assert.equal(res.headers['set-cookie'], undefined, `${res.status}`);
    // It names the household that was shown, whichever one that was.
    assert.equal((await call(`/h/${s.a}/more`, as(MARA))).headers['set-cookie'][0].split(';')[0], `hushaut_h=${s.a}`);
    // The cookie holds an id and no address and no name.
    assert.doesNotMatch(page.headers['set-cookie'].join(), /example|@|Flat|Home/);
  }));

test('the cookie has no Secure flag when PUBLIC_ORIGIN is plain http, as on a laptop', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    const res = await call(`/h/${s.a}/more`, as(LUCA));
    assert.deepEqual(res.headers['set-cookie'], [`hushaut_h=${s.a}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly`]);
  }, { origin: 'http://localhost:8080' }));

test('each page is in the language of the member in that household: one address, two languages', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    const english = await call(`/h/${s.a}/more`, { ...as(MARA), language: 'de' });
    assert.match(english.body, /<html lang="en">/);
    assert.match(english.body, /Reset session/);
    const german = await call(`/h/${s.b}/more`, { ...as(MARA), language: 'en' });
    assert.match(german.body, /<html lang="de">/);
    assert.match(german.body, /Sitzung zurücksetzen/);
    // The pages that belong to no household are in the browser's language.
    assert.match((await call('/switch', { ...as(MARA), language: 'en' })).body, /<html lang="en">/);
    assert.match((await call('/switch', { ...as(MARA), language: 'de' })).body, /<html lang="de">/);
  }));

test('the switch page lists the households of the address, as links, and a founder may start another', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    const mara = await call('/switch', as(MARA));
    assert.equal(mara.status, 200);
    assert.match(mara.body, new RegExp(`href="/h/${s.a}/"`));
    assert.match(mara.body, new RegExp(`href="/h/${s.b}/"`));
    assert.match(mara.body, /Example_Home/);
    assert.match(mara.body, /Example_Flat/);
    assert.match(mara.body, /href="\/welcome"/, 'Mara is a founder');
    // Luca has one household and is a founder as well; Nora is neither and gets nothing.
    const luca = await call('/switch', as(LUCA));
    assert.doesNotMatch(luca.body, /Example_Flat/);
    assert.equal((await call('/switch', as(NORA))).status, 403);
    // Only an administrator is marked.
    assert.equal(mara.body.match(/Administrator|administrator/g)?.length, 1, 'Mara administers one of the two');
    // The page names no address.
    for (const res of [mara, luca]) assert.doesNotMatch(res.body, /@|example\.com/);
  }, { founders: [LUCA, MARA] }));

test('the more page offers the way to the other households only to a person who has several, and the administration only to an administrator', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    const several = await call(`/h/${s.a}/more`, as(MARA));
    assert.match(several.body, /href="\/switch"/);
    assert.doesNotMatch(several.body, /\/more\/admin/, 'a member sees no administration');
    const one = await call(`/h/${s.a}/more`, as(LUCA));
    assert.doesNotMatch(one.body, /href="\/switch"/, 'one household has nothing to switch to');
    assert.match(one.body, new RegExp(`href="/h/${s.a}/more/admin"`), 'an administrator does');
    assert.match(one.body, /href="\/h\/1\/more\/profile"/);
  }));

test('every link a household page writes carries that household, for both households', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    const allowed = /^(\/h\/[0-9]+\/|\/static\/|\/switch$|\/welcome$|\/manifest\.webmanifest$|\/favicon\.ico$|\/$|#|\/cdn-cgi\/access\/logout$)/;
    for (const [id, who] of [[s.a, LUCA], [s.a, MARA], [s.b, MARA]]) {
      for (const path of ['/', '/expenses', '/expenses/new', '/settle', '/more', '/more/members', '/more/profile', '/more/start', '/more/privacy', '/more/export']) {
        const res = await call(`/h/${id}${path}`, as(who));
        assert.equal(res.status, 200, `${id} ${path}`);
        for (const [, kind, target] of res.body.matchAll(/\b(href|action)="([^"]*)"/g)) {
          assert.match(target, allowed, `${kind} on /h/${id}${path}`);
          if (target.startsWith('/h/')) assert.ok(target.startsWith(`/h/${id}/`), `${target} on /h/${id}${path} leads into the household`);
        }
      }
    }
  }));

test('a household can be started by a founder, and by nobody else', () =>
  withApp(async ({ call, stores, lines }) => {
    const form = await call('/welcome');
    assert.equal(form.status, 200);
    assert.match(form.body, /<form id="welcome"/);
    assert.match(form.body, /<body class="bare" data-base="">/);
    const made = await call('/api/households', { method: 'POST', body: startBody() });
    assert.equal(made.status, 201);
    assert.deepEqual(JSON.parse(made.body), { household: 1 });
    assert.deepEqual(stores.access.memberships(LUCA).map(m => [m.household, m.name, m.role]), [[1, 'Example_Home', 'admin']]);
    // A second one for the same address is fine.
    assert.deepEqual(JSON.parse((await call('/api/households', { method: 'POST', body: startBody({ household: 'Example_Flat', short: 'lf' }) })).body), { household: 2 });
    // Nora has a valid token and no right to start one: 403 for the form and for the call, nothing made.
    const nora = as(NORA);
    assert.equal((await call('/welcome', nora)).status, 403);
    const refused = await call('/api/households', { method: 'POST', body: startBody({ household: 'Example_Nora' }), ...nora });
    assert.equal(refused.status, 403);
    assert.deepEqual(stores.householdIds(), [1, 2]);
    assert.deepEqual(stores.access.memberships(NORA), []);
    // An invited person is no founder either: Mara is one only because the setting lists her.
    assert.ok(lines.every(l => !l.includes('example.com')));
  }));

test('a household cannot be started with a bad name or a bad person, and the answer says which field', () =>
  withApp(async ({ call, stores }) => {
    for (const [overrides, field] of [[{ household: '' }, 'household'], [{ household: 'x'.repeat(41) }, 'household'], [{ name: '' }, 'name'], [{ short: 'x' }, 'short'], [{ language: 'fr' }, 'language']]) {
      const res = await call('/api/households', { method: 'POST', body: startBody(overrides) });
      assert.equal(res.status, 400, JSON.stringify(overrides));
      assert.equal(JSON.parse(res.body).field, field, JSON.stringify(overrides));
    }
    assert.deepEqual(stores.householdIds(), []);
    // The signed-in address is never read from the body: a body that names another one does not start a household for it.
    const res = await call('/api/households', { method: 'POST', body: { ...startBody(), email: NORA } });
    assert.equal(res.status, 201);
    assert.deepEqual(stores.access.memberships(NORA), []);
    assert.equal(stores.access.memberships(LUCA).length, 1);
  }));

test('a non-founder without a membership gets the 403 page on every path outside a household, and the log has no address', () =>
  withApp(async ({ call, lines }) => {
    const nora = as(NORA);
    for (const path of ['/', '/welcome', '/switch', '/expenses', '/more/admin', '/nope']) {
      const res = await call(path, nora);
      assert.equal(res.status, 403, path);
      assert.match(res.body, /<main id="main" data-error="forbidden">/);
    }
    const write = await call('/api/households', { method: 'POST', body: startBody(), ...nora });
    assert.equal(write.status, 403);
    assert.deepEqual(JSON.parse(write.body), { error: 'Dafür hast du keinen Zugriff.' });
    assert.ok(lines.length >= 7);
    for (const line of lines) assert.match(line, /^refused (GET|POST) \S+: no household$/);
    assert.ok(!lines.join('\n').includes('nora'));
  }));

test('the static files, the manifest and the worker need a valid token and nothing more', () =>
  withApp(async ({ call }) => {
    const nora = as(NORA);
    assert.equal((await call('/static/app.css', nora)).status, 200);
    assert.equal((await call('/manifest.webmanifest', nora)).status, 200);
    assert.equal((await call('/sw.js', nora)).status, 200);
    assert.equal((await call('/static/app.css', { jwt: null })).status, 403);
  }));

test('the calendar path stays outside the households: /cal/ is untouched and the household prefix opens nothing there', () =>
  withApp(async ({ call, stores, port }) => {
    const s = seed(stores);
    assert.equal((await call('/cal/test.ics', { jwt: null })).status, 200);
    for (const target of ['/cal/h/1/x', `/h/${s.a}/cal/test.ics`, `/h/${s.a}/cal/`]) {
      const res = await raw(port, { target, headers: { 'cf-access-jwt-assertion': token() } });
      assert.equal(res.status, 404, target);
    }
  }));

test('no household handler can read the address: the sentinel address is in no answer of a walk over the pages', () =>
  withApp(async ({ call, stores, lines }) => {
    const s = seed(stores);
    const walked = [];
    for (const [id, who] of [[s.a, LUCA], [s.a, MARA], [s.b, MARA]]) {
      for (const route of ROUTES.filter(r => r.method === 'GET' && r.scope !== 'person' && !r.admin)) {
        const path = route.path.replace(/:[a-z]+/g, '1');
        walked.push(await call(`/h/${id}${path}`, as(who)));
      }
    }
    walked.push(await call('/switch', as(MARA)), await call('/', as(MARA)), await call('/expenses', as(MARA)));
    for (const res of walked) {
      assert.ok(!res.body.includes(MARA) && !res.body.includes(LUCA), `${res.status} ${res.headers.location ?? ''}`);
      assert.ok(!JSON.stringify(res.headers).includes('example.com'));
    }
    assert.ok(!lines.join('\n').includes('example.com'));
  }, { origin: ORIGIN }));

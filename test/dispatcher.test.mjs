// The dispatcher of src/web/server.mjs: the order of its steps, the rules for
// a request that changes something, the body limits, the answers to store
// errors, the log line of a failure, and the headers of every answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, ORIGIN, signUp, withApp } from './fixtures/app.mjs';
import { raw } from './fixtures/raw.mjs';
import { token } from './fixtures/access.mjs';
import { buildTable } from '../src/web/router.mjs';
import { ROUTES } from '../src/web/routes/index.mjs';
import { download, json, page, redirect } from '../src/web/answers.mjs';
import de from '../src/i18n/de.mjs';
import en from '../src/i18n/en.mjs';

// The policy is written out here on purpose: a change to it must change this test.
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

/** The headers every answer carries. */
function assertHeaders(res, what) {
  assert.equal(res.headers['content-security-policy'], CSP, `${what}: CSP`);
  assert.equal(res.headers['x-content-type-options'], 'nosniff', what);
  assert.equal(res.headers['referrer-policy'], 'no-referrer', what);
  assert.equal(res.headers['cross-origin-resource-policy'], 'same-origin', what);
  assert.ok(res.headers['cache-control'], `${what}: cache-control`);
}

/** Routes of the tests: each records that its handler ran. */
function probes() {
  const ran = [];
  const record = name => ctx => { ran.push([name, ctx.params, ctx.body]); return json(200, { name, params: ctx.params, body: ctx.body }); };
  const routes = [
    { method: 'GET', path: '/', handler: () => { ran.push(['GET /']); return page('<p>home</p>'); } },
    { method: 'GET', path: '/welcome', member: false, handler: record('welcome') },
    { method: 'GET', path: '/expenses/:id', handler: record('expense') },
    { method: 'GET', path: '/expenses/new', handler: record('new') },
    { method: 'GET', path: '/api/read', handler: record('read') },
    { method: 'POST', path: '/api/echo', handler: record('echo') },
    { method: 'POST', path: '/api/open', member: false, handler: record('open') },
    { method: 'PUT', path: '/api/expenses/:id', handler: record('update') },
    { method: 'GET', path: '/go', handler: () => redirect('/more') },
    { method: 'GET', path: '/file', handler: () => download('text/csv', 'hushaut-expenses.csv', 'a;b\r\n') },
    { method: 'GET', path: '/bad-return', handler: () => 'not an answer' },
  ];
  return { ran, routes };
}

/** A signed-in member, for a test that needs one. */
const member = (members, email = LUCA, short = 'LU') => members.create({ email, name: 'Luca', short, language: 'de' });

test('every step refuses before the next one: no token, then the site, then the route, then the member, then the body', () => {
  const { ran, routes } = probes();
  return withApp(async ({ call }) => {
    // 1. No token: nothing else is looked at.
    assert.equal((await call('/api/echo', { method: 'POST', jwt: null, body: {} })).status, 403);
    // 3. A write from another site is refused before the route is looked up, so even an unknown path says 403, not 404.
    assert.equal((await call('/nope', { method: 'POST', site: 'cross-site', body: {} })).status, 403);
    // 4. Then the route: 404 for an unknown path.
    assert.equal((await call('/nope', { method: 'POST', body: {} })).status, 404);
    // 5. The member, before the body is read.
    const noMember = await call('/api/echo', { method: 'POST', body: 'not json at all' });
    assert.equal(noMember.status, 403);
    assert.deepEqual(JSON.parse(noMember.body), { error: de['error.forbidden'] });
    assert.deepEqual(ran, [], 'no handler ran');
  }, { routes });
});

test('a write is refused unless it comes from this site and carries x-requested-with: the whole table, every variant, every method', () =>
  withApp(async ({ call, members }) => {
    member(members);
    // Everything a person may try against every route of the real table, and
    // against a made-up route that asks for as little as the router allows.
    const variants = [
      { name: 'cross-site', options: { site: 'cross-site' } },
      { name: 'same-site', options: { site: 'same-site' } },
      { name: 'none', options: { site: 'none' } },
      { name: 'no headers at all', options: { site: null } },
      { name: 'origin null', options: { headers: { origin: 'null' } } },
      { name: 'another origin', options: { headers: { origin: 'https://evil.example.com' } } },
      { name: 'no x-requested-with', options: { xhr: false } },
      { name: 'no origin', options: { headers: { origin: undefined } } },
    ];
    const table = buildTable(ROUTES);
    let walked = 0;
    for (const route of table) {
      const path = route.pattern.replace(/:[a-z]+/g, '1');
      const methods = new Set([route.method === 'GET' ? 'POST' : route.method, 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE']);
      for (const method of methods) {
        for (const { name, options } of variants) {
          const res = await call(path, { method, body: signUp({ short: 'zz' }), ...options });
          assert.equal(res.status, 403, `${method} ${path} (${name})`);
          assertHeaders(res, `${method} ${path} (${name})`);
          walked += 1;
        }
      }
    }
    assert.equal(walked, table.length * 6 * variants.length, 'the walk covered the table: six methods on every route');
    assert.equal(members.count(), 1, 'nothing was created by any of them');
  }, { origin: ORIGIN }));

test('a route cannot opt out of the rules for a write: a flag that would is refused at start, and member:false changes nothing about the site check', () => {
  const { ran, routes } = probes();
  for (const flag of ['sameOrigin', 'csrf', 'crossSite', 'public', 'xhr', 'skipOrigin']) {
    assert.throws(() => buildTable([{ method: 'POST', path: '/api/x', handler: () => null, [flag]: false }]), /unknown key/, flag);
  }
  return withApp(async ({ call }) => {
    for (const options of [{ site: 'cross-site' }, { site: null }, { xhr: false }, { headers: { origin: 'null' } }]) {
      for (const method of ['POST', 'PUT']) {
        const path = method === 'POST' ? '/api/open' : '/api/expenses/1';
        assert.equal((await call(path, { method, body: {}, ...options })).status, 403, `${method} ${path} ${JSON.stringify(options)}`);
      }
    }
    assert.deepEqual(ran, [], 'no handler ran for a refused request');
    // The same routes with the right headers do run.
    assert.equal((await call('/api/open', { method: 'POST', body: { a: 1 } })).status, 200);
    assert.equal(ran.length, 1);
  }, { routes });
});

test('without PUBLIC_ORIGIN the browser\'s own Sec-Fetch-Site decides, and x-requested-with is still needed', () => {
  const { ran, routes } = probes();
  return withApp(async ({ call }) => {
    assert.equal((await call('/api/open', { method: 'POST', body: {}, xhr: false, headers: { origin: undefined } })).status, 403);
    assert.equal((await call('/api/open', { method: 'POST', body: {}, headers: { origin: undefined } })).status, 200);
    assert.equal((await call('/api/open', { method: 'POST', body: {}, site: null })).status, 403);
    // The custom header alone proves nothing: any script of any site that can
    // set it would pass. With no Sec-Fetch-Site and no PUBLIC_ORIGIN to compare
    // an Origin with, nothing shows that the request is this page's own.
    const headerOnly = await call('/api/open', { method: 'POST', body: {}, site: null, headers: { 'x-requested-with': 'XMLHttpRequest', 'content-type': 'application/json' } });
    assert.equal(headerOnly.status, 403);
    assert.deepEqual(JSON.parse(headerOnly.body), { error: de['error.cross_site'] });
    assert.equal(ran.length, 1);
  }, { auth: 'none', origin: null, routes });
});

test('no GET changes the database: every GET route, with and without a member, and the static answers', () =>
  withApp(async ({ call, db, members }) => {
    const changes = () => db.get('SELECT total_changes() AS n').n;
    const gets = buildTable(ROUTES).filter(route => route.method === 'GET').map(route => route.pattern.replace(/:[a-z]+/g, '1'));
    const paths = [...gets, '/healthz', '/cal/test.ics', '/static/app.css', '/static/0.0.0-test/app.css', '/static/offline.html', '/static/icons/icon-192.png', '/manifest.webmanifest', '/sw.js', '/nope', '/expenses/1', '/api/nope'];
    const before = changes();
    for (const path of paths) {
      await call(path);
      await call(path, { method: 'HEAD' });
      await call(path, { jwt: null });
    }
    assert.equal(changes(), before, 'without a member');
    member(members);
    const mid = changes();
    assert.ok(mid > before, 'the member itself is a change');
    for (const path of paths) await call(path);
    assert.equal(changes(), mid, 'with a member');
  }));

test('an address without a member goes to /welcome from a page and gets 403 JSON from the API, unless the route says member: false', () => {
  const { ran, routes } = probes();
  return withApp(async ({ call }) => {
    const page = await call('/');
    assert.equal(page.status, 303);
    assert.equal(page.headers.location, '/welcome');
    assertHeaders(page, 'redirect');
    const api = await call('/api/read');
    assert.equal(api.status, 403);
    assert.deepEqual(JSON.parse(api.body), { error: de['error.forbidden'] });
    assert.equal((await call('/expenses/4')).status, 303);
    assert.equal((await call('/welcome')).status, 200, 'member: false lets an address without a member in');
    assert.equal((await call('/api/open', { method: 'POST', body: {} })).status, 200);
    assert.equal((await call('/api/echo', { method: 'POST', body: {} })).status, 403);
    assert.deepEqual(ran.map(r => r[0]), ['welcome', 'open']);
  }, { routes });
});

test('an address without a member that writes to a route outside /api/ is refused with 403, not sent to /welcome', () => {
  const ran = [];
  const routes = [{ method: 'POST', path: '/form', handler: () => { ran.push('form'); return json(200, {}); } }];
  return withApp(async ({ call }) => {
    const res = await call('/form', { method: 'POST', body: {} });
    // A redirect would be followed by a script as a GET and read as a success.
    assert.equal(res.status, 403);
    assert.equal(res.headers.location, undefined);
    assert.match(res.body, /<main id="main" data-error="forbidden">/);
    assertHeaders(res, 'stranger on a write route');
    assert.deepEqual(ran, []);
  }, { routes });
});

test('a member who was set inactive may do nothing at all, not even a route that needs no member', () => {
  const { ran, routes } = probes();
  return withApp(async ({ call, members, db }) => {
    member(members);
    assert.equal((await call('/')).status, 200);
    db.run('UPDATE member SET active = 0');
    for (const path of ['/', '/welcome', '/expenses/1']) {
      const res = await call(path);
      assert.equal(res.status, 403, path);
      assert.match(res.body, /<main id="main" data-error="forbidden">/);
    }
    for (const path of ['/api/echo', '/api/open']) {
      const res = await call(path, { method: 'POST', body: {} });
      assert.equal(res.status, 403, path);
      assert.deepEqual(JSON.parse(res.body), { error: de['error.forbidden'] });
    }
    assert.deepEqual(ran.map(r => r[0]), ['GET /']);
  }, { routes });
});

test('404 and 405: a page or JSON by the path, in the person\'s language, with the Allow header', () => {
  const { routes } = probes();
  return withApp(async ({ call, members }) => {
    member(members);
    const missing = await call('/nope');
    assert.equal(missing.status, 404);
    // A member keeps the navigation on an error page.
    assert.match(missing.body, /data-error="not_found"/);
    assert.match(missing.body, /<nav class="nav"/);
    assert.match(missing.body, /Seite nicht gefunden/);
    assert.match(missing.body, /<a class="btn btn-secondary" href="\/">Zur Übersicht<\/a>/);
    assertHeaders(missing, '404');
    const missingApi = await call('/api/nope', { method: 'POST', body: {} });
    assert.equal(missingApi.status, 404);
    assert.deepEqual(JSON.parse(missingApi.body), { error: de['error.not_found'] });

    const wrong = await call('/', { method: 'DELETE', body: {} });
    assert.equal(wrong.status, 405);
    assert.equal(wrong.headers.allow, 'GET, HEAD');
    assert.match(wrong.body, /data-error="method"/);
    const wrongApi = await call('/api/echo', { method: 'DELETE', body: {} });
    assert.equal(wrongApi.status, 405);
    assert.equal(wrongApi.headers.allow, 'POST');
    assert.deepEqual(JSON.parse(wrongApi.body), { error: de['error.method'] });
    assert.equal((await call('/api/echo')).status, 405, 'GET on a POST-only route');
    assert.equal((await call('/api/echo', { method: 'OPTIONS', body: {} })).status, 405, 'OPTIONS with the right headers has no route either');
    assert.equal((await call('/api/echo', { method: 'TRACE', body: {} })).status, 405);
  }, { routes });
});

test('the error pages are in the language of the person: their own, or the browser\'s before there is one', () =>
  withApp(async ({ call, members }) => {
    assert.match((await call('/nope', { language: 'en' })).body, /Page not found/);
    assert.match((await call('/nope', { language: 'fr' })).body, /Seite nicht gefunden/);
    members.create({ email: LUCA, name: 'Luca', short: 'lu', language: 'en' });
    const res = await call('/nope', { language: 'de' });
    assert.match(res.body, /<html lang="en">/);
    assert.match(res.body, /Page not found/);
    assert.match((await call('/nope', { jwt: null, language: 'en' })).body, /No access/);
    assert.deepEqual(JSON.parse((await call('/api/nope', { method: 'POST', body: {} })).body), { error: en['error.not_found'] });
  }));

test('HEAD on a page answers like GET without the body', () =>
  withApp(async ({ call, members }) => {
    member(members);
    for (const path of ['/', '/more', '/nope']) {
      const get = await call(path);
      const head = await call(path, { method: 'HEAD' });
      assert.equal(head.status, get.status, path);
      assert.equal(head.body, '');
      assert.equal(head.headers['content-type'], get.headers['content-type']);
      assert.equal(head.headers['content-length'], String(get.raw.length), 'it names the length of the page');
      assertHeaders(head, `HEAD ${path}`);
    }
    assert.equal((await call('/api/members', { method: 'HEAD' })).status, 405);
  }));

test('a handler gets the context of the plan, and a redirect, a download and a page leave through the same door', () => {
  let seen;
  const routes = [
    { method: 'GET', path: '/expenses/:id', handler: ctx => { seen = ctx; return page('<p>x</p>'); } },
    ...probes().routes.filter(r => ['/go', '/file'].includes(r.path)),
  ];
  return withApp(async ({ call, members }) => {
    member(members);
    const res = await call('/expenses/42?month=2026-12&category=groceries', { language: 'en' });
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(seen).sort(), ['body', 'email', 'language', 'member', 'nav', 'now', 'params', 'query', 'req', 'stores', 't', 'timeZone', 'version'].sort());
    assert.deepEqual(seen.params, { id: 42 });
    assert.equal(seen.query.get('month'), '2026-12');
    assert.equal(seen.query.get('category'), 'groceries');
    assert.equal(seen.body, null);
    assert.equal(seen.email, LUCA);
    assert.equal(seen.member.short, 'LU');
    assert.equal(seen.language, 'de', 'the member\'s language, not the browser\'s');
    assert.equal(seen.t('home.hello', { name: 'X' }), 'Hallo X');
    assert.ok(seen.now instanceof Date);
    assert.equal(seen.now.toISOString(), '2026-12-05T14:05:09.000Z');
    assert.equal(seen.version, '0.0.0-test');
    assert.equal(seen.timeZone, 'Europe/Zurich');
    assert.ok(seen.stores.members.findByEmail);
    assert.deepEqual(seen.nav.items.map(i => i.key), [], 'no page of the navigation among these routes');

    const go = await call('/go');
    assert.equal(go.status, 303);
    assert.equal(go.headers.location, '/more');
    assertHeaders(go, 'redirect');
    const file = await call('/file');
    assert.equal(file.status, 200);
    assert.equal(file.headers['content-type'], 'text/csv; charset=utf-8');
    assert.equal(file.headers['content-disposition'], 'attachment; filename="hushaut-expenses.csv"');
    assert.equal(file.headers['cache-control'], 'no-store');
    assert.equal(file.body, 'a;b\r\n');
    assertHeaders(file, 'download');
  }, { routes });
});

test('the navigation shows the items whose page is in the table, and the profile link when that page is there', () => {
  const routes = [
    { method: 'GET', path: '/', handler: ctx => page(`${ctx.nav.items.map(i => i.key)}|${ctx.nav.profile}`) },
    { method: 'GET', path: '/expenses', handler: () => page('x') },
    { method: 'POST', path: '/settle', handler: () => page('x') },
    { method: 'GET', path: '/more/profile', handler: () => page('x') },
  ];
  return withApp(async ({ call, members }) => {
    member(members);
    assert.equal((await call('/')).body, 'overview,expenses|true', 'a POST route does not make a page, and /settle has no GET');
  }, { routes });
});

test('a handler that returns something that is no answer is a 500, and the log says TypeError and nothing else', () =>
  withApp(async ({ call, lines, members }) => {
    member(members);
    const res = await call('/bad-return');
    assert.equal(res.status, 500);
    assert.equal(lines.at(-1), 'error on GET /bad-return: TypeError');
  }, { routes: probes().routes }));

test('the body must be JSON: another content type is 415, a charset and capitals do not matter', () => {
  const { ran, routes } = probes();
  return withApp(async ({ call }) => {
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/jsonp', 'application/json5', undefined]) {
      const res = await call('/api/open', { method: 'POST', body: '{}', headers: { 'content-type': type } });
      assert.equal(res.status, 415, String(type));
      assert.deepEqual(JSON.parse(res.body), { error: de['error.media_type'] });
    }
    assert.deepEqual(ran, []);
    for (const type of ['application/json', 'application/json; charset=utf-8', 'Application/JSON', ' application/json ;charset=UTF-8']) {
      assert.equal((await call('/api/open', { method: 'POST', body: '{"a":1}', headers: { 'content-type': type } })).status, 200, type);
    }
    assert.equal(ran.length, 4);
  }, { routes });
});

test('a body that is no JSON object is 400, and the handler never sees it', () => {
  const { ran, routes } = probes();
  return withApp(async ({ call }) => {
    for (const body of ['', 'not json', '{"a":', '[1,2]', 'null', '"text"', '42', 'true', '{} trailing']) {
      const res = await call('/api/open', { method: 'POST', body });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.deepEqual(JSON.parse(res.body), { error: de['error.body'] });
    }
    assert.deepEqual(ran, []);
    const ok = await call('/api/open', { method: 'POST', body: '{"__proto__":{"x":1},"a":[1]}' });
    assert.equal(ok.status, 200);
    assert.deepEqual(Object.keys(ran[0][2]), ['__proto__', 'a'], 'a key called __proto__ is data, not a prototype');
    assert.equal({}.x, undefined);
  }, { routes });
});

test('a content-length above 16 KiB is 413 before anything is read, and the socket is closed', () => {
  const { ran, routes } = probes();
  return withApp(async ({ call, port }) => {
    const headers = { 'cf-access-jwt-assertion': token(), 'sec-fetch-site': 'same-origin', origin: ORIGIN, 'x-requested-with': 'XMLHttpRequest', 'content-type': 'application/json' };
    // The client announces 100000 bytes and sends none: the answer must not wait for them.
    const res = await raw(port, { method: 'POST', target: '/api/open', headers: { ...headers, 'content-length': '100000' } });
    assert.equal(res.status, 413);
    assert.equal(res.headers.connection, 'close');
    assert.deepEqual(JSON.parse(res.body), { error: de['error.too_large'] });
    assert.equal(res.closed, true, 'the server ended the connection');
    assertHeaders({ headers: res.headers }, '413');
    // One byte above the limit is enough.
    assert.equal((await raw(port, { method: 'POST', target: '/api/open', headers: { ...headers, 'content-length': '16385' } })).status, 413);
    assert.deepEqual(ran, []);
    // At the limit the body is read and parsed.
    const pad = 'x'.repeat(16384 - '{"pad":""}'.length);
    const exact = JSON.stringify({ pad });
    assert.equal(Buffer.byteLength(exact), 16384);
    assert.equal((await call('/api/open', { method: 'POST', body: exact })).status, 200);
    const over = await call('/api/open', { method: 'POST', body: JSON.stringify({ pad: `${pad}x` }) });
    assert.equal(over.status, 413, 'one byte more, sent in full');
    assert.equal(over.headers.connection, 'close');
    assert.equal(ran.length, 1);
  }, { routes });
});

test('a body that grows past the limit without a content-length ends the same way', () => {
  const { ran, routes } = probes();
  return withApp(async ({ port }) => {
    const headers = { 'cf-access-jwt-assertion': token(), 'sec-fetch-site': 'same-origin', origin: ORIGIN, 'x-requested-with': 'XMLHttpRequest', 'content-type': 'application/json', 'transfer-encoding': 'chunked' };
    const chunk = size => `${size.toString(16)}\r\n${' '.repeat(size)}\r\n`;
    // 3 x 8 KiB of blanks after the opening brace: valid so far, and past the limit.
    const res = await raw(port, { method: 'POST', target: '/api/open', headers, pieces: [chunk(1).replace(' ', '{'), chunk(8192), chunk(8192), chunk(8192), '0\r\n\r\n'] });
    assert.equal(res.status, 413);
    assert.equal(res.headers.connection, 'close');
    assert.deepEqual(JSON.parse(res.body), { error: de['error.too_large'] });
    assert.equal(res.closed, true);
    // A chunked body inside the limit is fine.
    const small = await raw(port, { method: 'POST', target: '/api/open', headers, pieces: ['2\r\n{}\r\n', '0\r\n\r\n'] });
    assert.equal(small.status, 200);
    assert.equal(ran.length, 1);
    // The limit itself, with no content-length to go by: 16384 bytes are read, 16385 are not.
    const piece = text => `${Buffer.byteLength(text).toString(16)}\r\n${text}\r\n`;
    const pad = 'x'.repeat(16384 - '{"pad":""}'.length);
    const exact = JSON.stringify({ pad });
    assert.equal(Buffer.byteLength(exact), 16384);
    const atLimit = await raw(port, { method: 'POST', target: '/api/open', headers, pieces: [piece(exact.slice(0, 8192)), piece(exact.slice(8192)), '0\r\n\r\n'] });
    assert.equal(atLimit.status, 200);
    assert.equal(ran.length, 2);
    // One byte more must be refused before the end of the body: waiting for the end would hang the request.
    const over = JSON.stringify({ pad: `${pad}x` });
    const pastLimit = await raw(port, { method: 'POST', target: '/api/open', headers, pieces: [piece(over.slice(0, 8192)), piece(over.slice(8192)), '0\r\n\r\n'] });
    assert.equal(pastLimit.status, 413);
    assert.equal(pastLimit.headers.connection, 'close');
    assert.equal(ran.length, 2);
  }, { routes });
});

/** Errors as the store will throw them, with the same class names and fields. Defined here, not imported: the web layer tells them apart by name. */
class ValidationError extends Error { constructor(field, key) { super('Example_Secret_Purpose mara@example.com'); this.field = field; this.key = key; } }
class ConflictError extends Error { constructor(field, key) { super('Example_Secret_Purpose mara@example.com'); this.field = field; if (key) this.key = key; } }
class StaleError extends Error { constructor(current) { super('Example_Secret_Purpose mara@example.com'); this.current = current; } }
class NotFoundError extends Error {}

test('store errors become the answers of the plan: 400 and 409 with the field, 409 with the stored version, 404', () => {
  const thrower = (method, path, make) => ({ method, path, handler: () => { throw make(); } });
  const routes = [
    thrower('POST', '/api/validation', () => new ValidationError('name', 'error.name')),
    thrower('POST', '/api/longest-field', () => new ValidationError(`a${'b'.repeat(39)}`, 'error.name')),
    thrower('POST', '/api/conflict', () => new ConflictError('short', 'error.short_taken')),
    thrower('POST', '/api/conflict-old-short', () => new ConflictError('short')),
    thrower('POST', '/api/conflict-old-email', () => new ConflictError('email')),
    thrower('PUT', '/api/stale/:id', () => new StaleError(7)),
    thrower('PUT', '/api/missing/:id', () => new NotFoundError()),
    thrower('GET', '/missing-page/:id', () => new NotFoundError()),
  ].map(r => ({ ...r, member: false }));
  return withApp(async ({ call, lines }) => {
    const send = (path, method = 'POST', language) => call(path, { method, body: {}, language });
    const validation = await send('/api/validation');
    assert.equal(validation.status, 400);
    assert.deepEqual(JSON.parse(validation.body), { error: de['error.name'], field: 'name' });
    assert.deepEqual(JSON.parse((await send('/api/validation', 'POST', 'en')).body), { error: en['error.name'], field: 'name' });
    assert.equal((await send('/api/longest-field')).status, 400, 'a field of 40 characters is still a field');
    const conflict = await send('/api/conflict');
    assert.equal(conflict.status, 409);
    assert.deepEqual(JSON.parse(conflict.body), { error: de['error.short_taken'], field: 'short' });
    assert.deepEqual(JSON.parse((await send('/api/conflict-old-short')).body), { error: de['error.short_taken'], field: 'short' }, 'the 0.1.1 error has a field and no key');
    assert.deepEqual(JSON.parse((await send('/api/conflict-old-email')).body), { error: de['error.member_exists'], field: 'email' });
    const stale = await send('/api/stale/3', 'PUT');
    assert.equal(stale.status, 409);
    assert.deepEqual(JSON.parse(stale.body), { error: de['error.stale'], field: 'version', current: 7 });
    const missing = await send('/api/missing/3', 'PUT');
    assert.equal(missing.status, 404);
    assert.deepEqual(JSON.parse(missing.body), { error: de['error.not_found'] });
    const page404 = await call('/missing-page/3');
    assert.equal(page404.status, 404);
    assert.match(page404.body, /data-error="not_found"/, 'on a page route a missing row is the 404 page');
    for (const res of [validation, conflict, stale, missing, page404]) assertHeaders(res, 'store error');
    assert.deepEqual(lines, [], 'these are answers, not failures: nothing in the log');
    for (const res of [validation, conflict, stale, missing]) assert.ok(!res.body.includes('Example_Secret_Purpose'), 'the message is never sent');
  }, { routes });
});

test('an error that only has the name of a store error but not its shape is a failure, not an answer', () => {
  const routes = [
    { method: 'POST', path: '/api/bad-key', member: false, handler: () => { throw new ValidationError('name', 'not a key'); } },
    { method: 'POST', path: '/api/bad-field', member: false, handler: () => { throw new ValidationError('Bad Field', 'error.name'); } },
    { method: 'POST', path: '/api/bad-conflict', member: false, handler: () => { throw new ConflictError('other'); } },
    { method: 'PUT', path: '/api/bad-stale/:id', member: false, handler: () => { throw new StaleError('7'); } },
    { method: 'PUT', path: '/api/negative-stale/:id', member: false, handler: () => { throw new StaleError(-1); } },
    // A key must start with "error.", and a field has at most 40 characters.
    { method: 'POST', path: '/api/unanchored-key', member: false, handler: () => { throw new ValidationError('name', 'x error.name'); } },
    { method: 'POST', path: '/api/long-field', member: false, handler: () => { throw new ValidationError(`a${'b'.repeat(40)}`, 'error.name'); } },
  ];
  return withApp(async ({ call, lines }) => {
    for (const [path, method, name] of [['/api/bad-key', 'POST', 'ValidationError'], ['/api/bad-field', 'POST', 'ValidationError'], ['/api/bad-conflict', 'POST', 'ConflictError'], ['/api/bad-stale/1', 'PUT', 'StaleError'], ['/api/negative-stale/1', 'PUT', 'StaleError'], ['/api/unanchored-key', 'POST', 'ValidationError'], ['/api/long-field', 'POST', 'ValidationError']]) {
      const res = await call(path, { method, body: {} });
      assert.equal(res.status, 500, path);
      assert.deepEqual(JSON.parse(res.body), { error: de['error.server'] });
      assert.equal(lines.at(-1), `error on ${method} ${path.replace(/\/1$/, '/:id')}: ${name}`);
    }
  }, { routes });
});

test('an unexpected error logs the method, the route pattern and the class, and never the message or what the person typed', () => {
  const sentinel = 'Example_Secret_Purpose';
  class WeirdError extends Error {}
  const routes = [
    { method: 'POST', path: '/api/boom', member: false, handler: () => { throw new Error(`${sentinel} mara@example.com`); } },
    { method: 'PUT', path: '/api/boom/:id', member: false, handler: () => { throw new WeirdError(`${sentinel} mara@example.com`); } },
    { method: 'GET', path: '/throws-string', member: false, handler: () => { throw `${sentinel} mara@example.com`; } },
    { method: 'GET', path: '/throws-null', member: false, handler: () => { throw null; } },
    { method: 'GET', path: '/throws-odd', member: false, handler: () => { throw Object.assign(Object.create(null), { message: sentinel }); } },
    { method: 'GET', path: '/throws-named', member: false, handler: () => { throw new (class { constructor() { this.message = sentinel; } }.constructor)(); } },
    { method: 'GET', path: '/throws-weird-name', member: false, handler: () => { class X {} Object.defineProperty(X, 'name', { value: `${sentinel}-mara@example.com` }); throw new X(); } },
  ];
  return withApp(async ({ call, lines }) => {
    const body = { purpose: sentinel, email: MARA, note: 'mara@example.com' };
    const boom = await call(`/api/boom?purpose=${sentinel}&who=mara@example.com`, { method: 'POST', body, headers: { 'x-extra': sentinel } });
    assert.equal(boom.status, 500);
    assert.deepEqual(JSON.parse(boom.body), { error: de['error.server'] });
    assert.equal(lines.at(-1), 'error on POST /api/boom: Error');
    await call('/api/boom/12', { method: 'PUT', body });
    assert.equal(lines.at(-1), 'error on PUT /api/boom/:id: WeirdError', 'the pattern, not the path with its id');
    await call('/throws-string');
    assert.equal(lines.at(-1), 'error on GET /throws-string: String');
    await call('/throws-null');
    assert.equal(lines.at(-1), 'error on GET /throws-null: Object');
    await call('/throws-odd');
    assert.equal(lines.at(-1), 'error on GET /throws-odd: Object');
    await call('/throws-named');
    assert.match(lines.at(-1), /^error on GET \/throws-named: [A-Za-z]+$/);
    const weird = await call('/throws-weird-name');
    assert.equal(weird.status, 500);
    assert.equal(lines.at(-1), 'error on GET /throws-weird-name: Object', 'a class name that is not an identifier is not printed');
    assert.equal(lines.length, 7);
    const all = lines.join('\n');
    for (const secret of [sentinel, 'mara@example.com', MARA, 'who=']) assert.ok(!all.includes(secret), `the log holds ${secret}`);
    // The page for a person: no detail either.
    const page500 = await call('/throws-string');
    assert.match(page500.body, /data-error="server"/);
    assert.ok(!page500.body.includes(sentinel));
  }, { routes });
});

test('a 500 is in the language of the member when one was found, like every other failure, and the browser\'s before that', () => {
  const routes = [
    { method: 'POST', path: '/api/boom', handler: () => { throw new Error('boom'); } },
    { method: 'GET', path: '/boom-page', handler: () => { throw new Error('boom'); } },
    { method: 'GET', path: '/boom-open', member: false, handler: () => { throw new Error('boom'); } },
  ];
  return withApp(async ({ call, members }) => {
    // No member yet: the browser's language.
    assert.match((await call('/boom-open', { language: 'en' })).body, /Something went wrong/);
    members.create({ email: LUCA, name: 'Luca', short: 'lu', language: 'en' });
    const api = await call('/api/boom', { method: 'POST', body: {}, language: 'de' });
    assert.equal(api.status, 500);
    assert.deepEqual(JSON.parse(api.body), { error: en['error.server'] });
    const pageAnswer = await call('/boom-page', { language: 'de' });
    assert.equal(pageAnswer.status, 500);
    assert.match(pageAnswer.body, /<html lang="en">/);
    assert.match(pageAnswer.body, /Something went wrong/);
  }, { routes });
});

test('a store error thrown while a page is read is an error page, not raw JSON; a write outside /api/ still gets JSON', () => {
  const routes = [
    { method: 'GET', path: '/month', handler: () => { throw new ValidationError('month', 'error.name'); } },
    { method: 'GET', path: '/api/month', handler: () => { throw new ValidationError('month', 'error.name'); } },
    { method: 'POST', path: '/form', handler: () => { throw new ConflictError('short', 'error.short_taken'); } },
  ];
  return withApp(async ({ call, members }) => {
    members.create({ email: LUCA, name: 'Luca', short: 'lu', language: 'en' });
    const res = await call('/month?month=2026-13', { language: 'de' });
    assert.equal(res.status, 400);
    assert.match(res.headers['content-type'], /^text\/html/);
    assert.match(res.body, /data-error="bad_request"/);
    assert.match(res.body, /<nav class="nav"/);
    assert.match(res.body, /Request not possible/);
    assertHeaders(res, 'page with a store error');
    const api = await call('/api/month');
    assert.equal(api.status, 400);
    assert.deepEqual(JSON.parse(api.body), { error: en['error.name'], field: 'month' });
    const write = await call('/form', { method: 'POST', body: {} });
    assert.equal(write.status, 409);
    assert.deepEqual(JSON.parse(write.body), { error: en['error.short_taken'], field: 'short' });
  }, { routes });
});

test('a failure before any route is known is logged with no route and the class of the error', () =>
  withApp(async ({ call, lines, db, members }) => {
    member(members);
    db.close();
    const res = await call('/nope', { jwt: token() });
    // The 404 page does not need the database: the language falls back to the browser's.
    assert.equal(res.status, 404);
    const broken = await call('/more');
    assert.equal(broken.status, 500);
    assert.match(lines.at(-1), /^error on GET \/more: [A-Za-z]+$/);
  }));

test('every answer of every route carries the headers of send(), with the same policy', () => {
  const own = probes().routes.filter(r => !ROUTES.some(p => p.method === r.method && p.path === r.path));
  const routes = [...ROUTES, ...own];
  return withApp(async ({ call, members, port }) => {
    member(members);
    const answers = [];
    const get = async (path, options = {}) => answers.push([`${options.method ?? 'GET'} ${path}`, await call(path, options)]);
    for (const route of buildTable(routes)) {
      const path = route.pattern.replace(/:[a-z]+/g, '1');
      await get(path, { method: route.method, body: signUp({ short: 'zz' }) });
      await get(path, { method: route.method, body: {}, site: 'cross-site' });
      await get(path, { method: route.method, body: {}, jwt: null });
      await get(path, { method: 'DELETE', body: {} });
    }
    for (const [path, jwt] of [['/healthz', null], ['/cal/test.ics', null], ['/cal/x', null], ['/nope', token()], ['/static/app.css', token()], ['/static/0.0.0-test/app.css', token()], ['/static/nope', token()], ['/static/icons/icon-192.png', token()], ['/static/0.0.0-test/offline.html', token()], ['/manifest.webmanifest', token()], ['/sw.js', token()], ['/', null]]) await get(path, { jwt });
    await get('/api/open', { method: 'POST', body: 'x', headers: { 'content-type': 'text/plain' } });
    await get('/api/open', { method: 'POST', body: '[]' });
    for (const [what, res] of answers) assertHeaders(res, what);
    const bad = await raw(port, { target: '/\\evil' });
    assert.equal(bad.status, 400);
    assertHeaders({ headers: bad.headers }, '400');
    const statuses = new Set(answers.map(([, r]) => r.status));
    for (const wanted of [200, 303, 400, 403, 404, 405, 409, 415]) assert.ok(statuses.has(wanted), `the walk saw a ${wanted}`);
    // And no page has an inline script or style, or an event handler.
    for (const [what, res] of answers.filter(([, r]) => (r.headers['content-type'] ?? '').startsWith('text/html'))) {
      assert.ok(!/<style/i.test(res.body), `${what}: no style element`);
      assert.ok(!/\sstyle\s*=/i.test(res.body), `${what}: no style attribute`);
      assert.ok(!/<[^>]*\son[a-z]+\s*=/i.test(res.body), `${what}: no event handler attribute`);
      assert.ok(!/javascript:/i.test(res.body), `${what}: no javascript: URL`);
      for (const script of res.body.matchAll(/<script\b[^>]*>[\s\S]*?<\/script>/g)) assert.match(script[0], /^<script type="module" src="\/static\/0\.0\.0-test\/[a-z]+\.js"><\/script>$/, `${what}: only a module file, no body`);
    }
  }, { routes });
});

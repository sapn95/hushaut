import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { LUCA, ORIGIN, startBody, withHome } from './fixtures/app.mjs';
import { otherKey, token } from './fixtures/access.mjs';
import { PNG_SIGNATURE } from '../src/web/icon.mjs';
import { esc } from '../src/web/pages/layout.mjs';
import de from '../src/i18n/de.mjs';

const PUBLIC = join(import.meta.dirname, '..', 'public');

test('health needs no token, and answers before authentication', () =>
  withHome(async ({ call, lines }) => {
    const res = await call('/healthz', { jwt: null });
    assert.equal(res.status, 200);
    assert.equal(res.body, 'ok');
    assert.deepEqual(lines, [], 'nothing to log for a probe');
  }));

test('every route but /healthz and the test calendar is 403 without a token, whatever the method', () =>
  withHome(async ({ call }) => {
    const paths = [
      '/', '/welcome', '/api/members', '/manifest.webmanifest', '/sw.js', '/version', '/dump', '/api/anything',
      '/static/app.css', '/static/icons/icon-192.png', '/static/offline.html', '/static/fonts/schibsted-grotesk.woff2',
      '/static/nope', '/static/../package.json', '/nope', '/cal', '/calendar', '/CAL/test.ics', '/healthz/', '/.env', '/%2e%2e/etc',
    ];
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      for (const path of paths) {
        const res = await call(path, { method, jwt: null, site: null });
        assert.equal(res.status, 403, `${method} ${path}`);
        // A page for the browser, JSON for the API, and neither names an address or a token.
        if (path.startsWith('/api/')) assert.deepEqual(JSON.parse(res.body), { error: de['error.forbidden'] }, `${method} ${path}`);
        else assert.match(res.body, /<main id="main" data-error="forbidden">/, `${method} ${path}`);
        assert.doesNotMatch(res.body, /@|eyJ/, `${method} ${path}`);
      }
    }
    // /healthz is for probes, which only GET.
    assert.equal((await call('/healthz', { method: 'POST', jwt: null, site: null })).status, 403);
  }));

test('the two exceptions answer without a token: /healthz (200) and the test calendar (200), and the rest of /cal/ is 404', () =>
  withHome(async ({ call }) => {
    assert.equal((await call('/healthz', { jwt: null })).status, 200);
    assert.equal((await call('/healthz?probe=1', { jwt: null })).status, 200, 'a probe may add a query');
    assert.equal((await call('/cal/test.ics', { jwt: null })).status, 200);
    assert.equal((await call('/cal/test.ics?x=1', { jwt: null })).status, 200);
    for (const [method, path] of [['GET', '/cal/'], ['GET', '/cal/x'], ['GET', '/cal/test.ics/'], ['GET', '/cal/TEST.ICS'], ['GET', '/cal/%74est.ics'], ['GET', '/cal/a/b'], ['POST', '/cal/test.ics'], ['PUT', '/cal/x'], ['DELETE', '/cal/test.ics'], ['OPTIONS', '/cal/test.ics']]) {
      const res = await call(path, { method, jwt: null, site: null });
      assert.equal(res.status, 404, `${method} ${path}`);
      assert.equal(res.body, 'not found');
      assert.equal(res.headers.location, undefined, 'never a redirect');
    }
  }));

test('a token that is wrong in any way is 403, and the log never holds the token or an address', () =>
  withHome(async ({ bare, lines }) => {
    const nowS = Math.floor(Date.now() / 1000);
    const bad = [
      token({}, { key: otherKey }),
      token({ aud: ['other-app'] }),
      token({ iss: 'https://evil.example.com' }),
      token({ email: 'stranger@example.com' }),
      token({ exp: nowS - 600 }),
      'not.a.token',
      'x',
    ];
    for (const jwt of bad) assert.equal((await bare('/?secret=1', { jwt })).status, 403);
    assert.equal(lines.length, bad.length);
    for (const line of lines) {
      assert.match(line, /^refused GET \/: [A-Za-z0-9 ()]+$/, 'method, path without the query, and a reason');
      assert.doesNotMatch(line, /secret|@|example\.com/);
    }
    for (const part of bad.flatMap(jwt => jwt.split('.')).filter(part => part.length >= 20)) assert.ok(!lines.join('\n').includes(part), 'no piece of a token');
  }));

test('a founder with no household is sent to the welcome form, others are refused', () =>
  withHome(async ({ bare }) => {
    const res = await bare('/');
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, '/welcome');
    assert.equal((await bare('/', { jwt: token({ email: 'stranger@example.com' }) })).status, 403);
  }));

test('the calendar: format of the test file, and nothing but a fixed label in the log', () =>
  withHome(async ({ call, lines }) => {
    const res = await call('/cal/test.ics', { jwt: null });
    assert.equal(res.headers['content-type'], 'text/calendar; charset=utf-8');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.match(res.body, /^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\n/);
    assert.match(res.body, /SUMMARY:hushaut test\\, fetched 14:05 UTC\r\n/, 'the fetch time, from the injected clock');
    assert.ok(!res.body.includes('METHOD'));
    await call('/cal/x', { jwt: null });
    await call('/cal/secret-token.ics?token=abc', { jwt: null });
    assert.deepEqual(lines, ['cal: test feed served (GET) to -', 'cal: unknown path (GET) from -', 'cal: unknown path (GET) from -']);
  }));

test('the calendar: HEAD answers like GET without the body', () =>
  withHome(async ({ call, lines }) => {
    const get = await call('/cal/test.ics', { jwt: null });
    const head = await call('/cal/test.ics', { jwt: null, method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    assert.equal(head.headers['content-type'], get.headers['content-type']);
    assert.equal(head.headers['cache-control'], 'no-store');
    // Both name the length of the file in bytes, and GET is not chunked. The
    // file arrives whole: a length that is too short would cut its last line.
    assert.match(get.body, /END:VCALENDAR\r\n$/);
    assert.equal(get.headers['content-length'], String(get.raw.length));
    assert.equal(head.headers['content-length'], get.headers['content-length']);
    assert.equal(get.headers['transfer-encoding'], undefined);
    assert.equal((await call('/cal/x', { jwt: null, method: 'HEAD' })).status, 404);
    assert.equal((await call('/cal/test.ics', { jwt: null, method: 'POST' })).status, 404);
    assert.equal((await call('/cal/test.ics', { jwt: null, method: 'DELETE' })).status, 404);
    assert.deepEqual(lines.slice(1), [
      'cal: test feed served (HEAD) to -',
      'cal: unknown path (HEAD) from -',
      'cal: unknown path (POST) from -',
      'cal: unknown path (DELETE) from -',
    ]);
  }));

test('the calendar: the log names the client, in printable ASCII and cut short, and never the path', () =>
  withHome(async ({ call, lines }) => {
    await call('/cal/test.ics', { jwt: null, headers: { 'user-agent': 'Example-Calendar-Fetcher/1.0 (+https://calendar.example.com)' } });
    assert.equal(lines.at(-1), 'cal: test feed served (GET) to Example-Calendar-Fetcher/1.0 (+https://calendar.example.com)');
    // A tab and bytes above ASCII reach the server; each becomes a question
    // mark. The tilde is the last printable character and stays.
    await call('/cal/test.ics', { jwt: null, headers: { 'user-agent': 'a\tb\u00e9c~' } });
    assert.equal(lines.at(-1), 'cal: test feed served (GET) to a?b?c~');
    // An empty name reads like a missing one.
    await call('/cal/test.ics', { jwt: null, headers: { 'user-agent': '' } });
    assert.equal(lines.at(-1), 'cal: test feed served (GET) to -');
    await call('/cal/test.ics', { jwt: null, headers: { 'user-agent': 'x'.repeat(500) } });
    assert.equal(lines.at(-1), `cal: test feed served (GET) to ${'x'.repeat(120)}`);
    await call('/cal/key-123.ics', { jwt: null, headers: { 'user-agent': 'y'.repeat(121) } });
    assert.equal(lines.at(-1), `cal: unknown path (GET) from ${'y'.repeat(120)}`);
    for (const line of lines) assert.ok(!line.includes('/cal/'), line);
  }));

test('only a bare absolute path is a request target', () =>
  withHome(async ({ port }) => {
    const raw = path => new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method: 'GET' }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', reject);
      req.end();
    });
    assert.equal(await raw('//evil.example.com/cal/test.ics'), 400, 'a host in the target is not parsed as a path');
    assert.equal(await raw('//healthz'), 400);
    assert.equal(await raw('/\\evil.example.com/cal/test.ics'), 400, 'a backslash reads as a slash in some parsers');
    assert.equal(await raw('/healthz'), 200);
  }));

test('starting a household: the form, the household, the greeting by name, and a second one for the same founder', () =>
  withHome(async ({ call, bare, members }) => {
    const form = await call('/welcome');
    assert.equal(form.status, 200);
    assert.match(form.body, /<form id="welcome"/);
    assert.match(form.body, /<option value="de" selected>/, 'German by default');

    const created = await call('/api/households', { method: 'POST', body: startBody() });
    assert.equal(created.status, 201);
    assert.deepEqual(JSON.parse(created.body), { household: 1 });
    assert.equal(members.findByEmail(LUCA.toUpperCase()).short, 'LU');

    const home = await call('/');
    assert.equal(home.status, 200);
    assert.match(home.body, /Hallo Luca/);
    assert.match(home.body, /<a class="avatar top-avatar" href="\/h\/1\/more\/profile"[^>]*>LU<\/a>/, 'the avatar links to the profile');
    assert.ok(home.body.includes('<span class="date">Samstag, 5. Dezember</span>'), 'the date in the member\'s language');
    assert.match((await call('/more')).body, /<span class="mono">v0\.0\.0-test<\/span>/, 'the version is on the more page');

    // The same short code is fine in another household: it is unique per household.
    const second = await call('/api/households', { method: 'POST', body: startBody({ household: 'Example_Flat' }) });
    assert.equal(second.status, 201);
    assert.deepEqual(JSON.parse(second.body), { household: 2 });
    assert.equal((await bare('/', { jwt: token({ email: LUCA }) })).headers.location, '/switch', 'two households and no hint');
  }));

test('a second person is invited into the household and sees English if they chose it', () =>
  withHome(async ({ call, members }) => {
    members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
    const mara = token({ email: 'Mara@Example.com' });
    members.create({ email: 'Mara@Example.com', name: 'Mara', short: 'MA', language: 'en' });
    const home = await call('/', { jwt: mara });
    assert.match(home.body, /Hello Mara/);
    assert.match(home.body, /<html lang="en">/);
    assert.ok(home.body.includes('<span class="date">Saturday, 5 December</span>'));
  }));

test('an invalid household is 400 with a message in the right language and the field that was wrong', () =>
  withHome(async ({ call }) => {
    const cases = [
      [startBody({ name: '' }), 'name'],
      [startBody({ name: '   ' }), 'name'],
      [startBody({ name: 'x'.repeat(41) }), 'name'],
      [startBody({ name: 'line\nbreak' }), 'name'],
      [startBody({ name: 123 }), 'name'],
      [startBody({ short: 'l' }), 'short'],
      [startBody({ short: 'luca' }), 'short'],
      [startBody({ short: 'l1' }), 'short'],
      [startBody({ short: 'l u' }), 'short'],
      [startBody({ short: null }), 'short'],
      [startBody({ language: 'fr' }), 'language'],
      [startBody({ language: undefined }), 'language'],
      [startBody({ household: '' }), 'household'],
      [startBody({ household: 'x'.repeat(41) }), 'household'],
    ];
    for (const [body, field] of cases) {
      const res = await call('/api/households', { method: 'POST', body, language: 'en' });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(JSON.parse(res.body).field, field);
      assert.ok(JSON.parse(res.body).error, 'a message');
      assert.notEqual(JSON.parse(res.body).error, de[`error.${field}`] ?? '', 'in English, not German');
    }
    assert.equal(JSON.parse((await call('/api/households', { method: 'POST', body: startBody({ short: 'x' }) })).body).error, de['error.short']);
    for (const body of ['not json', '[1]', 'null', '']) {
      const res = await call('/api/households', { method: 'POST', body });
      assert.equal(res.status, 400, body);
      assert.equal(JSON.parse(res.body).error, de['error.body']);
    }
    const huge = await call('/api/households', { method: 'POST', body: JSON.stringify(startBody({ name: 'x'.repeat(10_000) })) });
    assert.equal(huge.status, 400, 'a body over the limit');
  }));

test('a name with markup is shown as text, in every place it appears', () =>
  withHome(async ({ call }) => {
    const name = '"><img src=x onerror=alert(1)><b>';
    assert.equal((await call('/api/households', { method: 'POST', body: startBody({ name }) })).status, 201);
    const home = (await call('/')).body;
    assert.ok(!home.includes('<img'), 'no tag from the name');
    assert.ok(!home.includes('<b>'));
    assert.match(home, /Hallo &quot;&gt;&lt;img src=x onerror=alert\(1\)&gt;&lt;b&gt;/);
    assert.match(home, /aria-label="&quot;&gt;&lt;img/);
  }));

test('a POST from another site is refused, one from this site is not', () =>
  withHome(async ({ call, stores }) => {
    const cross = await call('/api/households', { method: 'POST', body: startBody(), site: 'cross-site' });
    assert.equal(cross.status, 403);
    assert.equal(JSON.parse(cross.body).error, de['error.cross_site']);
    const sameSite = await call('/api/households', { method: 'POST', body: startBody(), site: 'same-site' });
    assert.equal(sameSite.status, 403);
    const wrongOrigin = await call('/api/households', { method: 'POST', body: startBody(), headers: { origin: 'https://evil.example.com' } });
    assert.equal(wrongOrigin.status, 403, 'Origin must be PUBLIC_ORIGIN');
    const noHeaders = await call('/api/households', { method: 'POST', body: startBody(), site: null });
    assert.equal(noHeaders.status, 403, 'Origin missing: nothing shows it is this page');
    assert.deepEqual(stores.householdIds(), [], 'nothing was created');
    const noXhr = await call('/api/households', { method: 'POST', body: startBody(), xhr: false });
    assert.equal(noXhr.status, 403, 'without X-Requested-With, whatever else is right');
    const viaOriginOnly = await call('/api/households', { method: 'POST', body: startBody(), site: null, headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' } });
    assert.equal(viaOriginOnly.status, 201, 'a client without Sec-Fetch-Site but with the right Origin');
  }));

test('the origin a POST must come from is the configured one, whatever it is', () =>
  withHome(async ({ call, stores }) => {
    const fromElsewhere = await call('/api/households', { method: 'POST', body: startBody(), headers: { origin: ORIGIN } });
    assert.equal(fromElsewhere.status, 403, 'to this app the usual test origin is another site');
    assert.deepEqual(stores.householdIds(), []);
    assert.equal((await call('/api/households', { method: 'POST', body: startBody() })).status, 201, 'a call sends the origin the app was started with');
  }, { origin: 'http://localhost:8080' }));

test('without PUBLIC_ORIGIN (AUTH_MODE=none) the browser\'s own Sec-Fetch-Site decides', () =>
  withHome(async ({ call }) => {
    assert.equal((await call('/api/households', { method: 'POST', body: startBody(), site: null })).status, 403);
    assert.equal((await call('/api/households', { method: 'POST', body: startBody(), site: 'cross-site', headers: { origin: undefined } })).status, 403);
    assert.equal((await call('/api/households', { method: 'POST', body: startBody(), headers: { origin: undefined } })).status, 201);
  }, { auth: 'none', origin: null }));

test('AUTH_MODE=none: every request is the development member, and no token is needed', () =>
  withHome(async ({ bare, call, stores }) => {
    assert.equal((await bare('/', { jwt: null })).headers.location, '/welcome');
    assert.equal((await call('/api/households', { method: 'POST', jwt: null, body: startBody() })).status, 201);
    assert.equal(stores.access.memberships('dev@example.com').length, 1);
  }, { auth: 'none' }));

test('hushaut installs as an app: manifest, icons and the link that carries the cookie', () =>
  withHome(async ({ call }) => {
    const page = (await call('/welcome')).body;
    assert.match(page, /<link rel="manifest" href="\/manifest\.webmanifest" crossorigin="use-credentials">/, 'with the Access cookie, or Access answers for it');
    const res = await call('/manifest.webmanifest');
    assert.equal(res.headers['content-type'], 'application/manifest+json; charset=utf-8');
    const manifest = JSON.parse(res.body);
    assert.deepEqual([manifest.name, manifest.short_name, manifest.id, manifest.start_url, manifest.scope, manifest.display], ['hushaut', 'hushaut', '/', '/', '/', 'standalone']);
    assert.deepEqual([manifest.background_color, manifest.theme_color], ['#f3f1ec', '#f3f1ec']);
    assert.deepEqual(manifest.icons.map(i => `${i.sizes} ${i.purpose}`), ['192x192 any', '512x512 any', '512x512 maskable']);
    for (const icon of [...manifest.icons, { src: '/static/0.0.0-test/icons/apple-touch-icon.png', sizes: '180x180' }]) {
      const png = await call(icon.src);
      assert.equal(png.headers['content-type'], 'image/png', icon.src);
      assert.deepEqual(png.raw.subarray(0, 8), PNG_SIGNATURE);
      assert.equal(png.raw.readUInt32BE(16), Number(icon.sizes.split('x')[0]), 'width in the IHDR');
      assert.equal(png.headers['cache-control'], 'public, max-age=31536000, immutable');
    }
    assert.match(page, /rel="apple-touch-icon" href="\/static\/0\.0\.0-test\/icons\/apple-touch-icon\.png"/);
    // A PNG first for the browsers that take no SVG icon, and the name every
    // browser asks for unprompted.
    assert.match(page, /rel="icon" href="\/static\/0\.0\.0-test\/icons\/icon-48\.png" type="image\/png" sizes="48x48"/);
    assert.match(page, /rel="icon" href="\/static\/0\.0\.0-test\/icon\.svg" type="image\/svg\+xml" sizes="any"/);
    const favicon = await call('/favicon.ico');
    assert.equal(favicon.status, 200);
    assert.equal(favicon.headers['content-type'], 'image/png');
    assert.deepEqual(favicon.raw.subarray(0, 8), PNG_SIGNATURE);
    assert.equal(favicon.raw.readUInt32BE(16), 48, 'width in the IHDR');
    assert.equal(favicon.headers['cache-control'], 'private, max-age=86400');
  }));

test('the service worker is served at the root with its version in front, and the offline page in the visitor\'s language', () =>
  withHome(async ({ call }) => {
    const sw = await call('/sw.js');
    assert.equal(sw.headers['cache-control'], 'no-cache');
    assert.equal(sw.headers['content-type'], 'text/javascript; charset=utf-8');
    assert.ok(sw.body.startsWith('const VERSION = "0.0.0-test";\n'));
    assert.ok(sw.body.endsWith(readFileSync(join(PUBLIC, 'sw.js'), 'utf8')));
    const offline = await call('/static/0.0.0-test/offline.html', { language: 'en-GB,en;q=0.8' });
    assert.equal(offline.status, 200);
    assert.match(offline.body, /<h2 class="card-title">No connection<\/h2>/);
    assert.match(offline.body, /href="\/static\/0\.0\.0-test\/app\.css"/, 'with the stylesheet the worker keeps');
    assert.equal(offline.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.equal(offline.headers.vary, 'accept-language', 'the language is the visitor\'s');
    assert.match((await call('/static/offline.html')).body, /<h2 class="card-title">Keine Verbindung<\/h2>/);
  }));

test('the language before there is a member comes from Accept-Language, German by default', () =>
  withHome(async ({ call }) => {
    assert.match((await call('/welcome', { language: 'en' })).body, /<option value="en" selected>/);
    assert.match((await call('/welcome', { language: 'fr-CH, de;q=0.5' })).body, /<option value="de" selected>/);
    assert.match((await call('/welcome')).body, /<html lang="de">/);
  }));

test('an unknown path with a valid sign-in is 404, and a handler that fails is 500 with the class in the log only', () =>
  withHome(async ({ call, bare, lines, db, members }) => {
    members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
    assert.equal((await call('/nope')).status, 404);
    assert.equal((await call('/api/nope', { method: 'POST' })).status, 404);
    assert.equal((await call('/', { method: 'DELETE' })).status, 405);
    db.close();
    const broken = await call('/');
    assert.equal(broken.status, 500);
    assert.match(broken.body, /<main id="main" data-error="server">/);
    assert.match(lines.at(-1), /^error on GET \(no route\): [A-Za-z]+$/, 'the household is looked up first, so no route is known yet');
    // The log names the route pattern, never the path: a path that looks like
    // a calendar link may carry a secret.
    assert.equal((await bare('/CAL/key-123.ics')).status, 500);
    assert.equal((await bare('/api/CAL/key-123', { method: 'POST' })).status, 500);
    assert.equal(lines.filter(line => line.includes('key-123')).length, 0);
  }));

test('a path that only looks like a calendar link is refused, and the log does not print it', () =>
  withHome(async ({ bare: call, lines }) => {
    for (const path of ['/CAL/key-123.ics', '/Cal/key-123.ics', '/cal%2fkey-123.ics', '/cal%2Fkey-123.ics', '/cal%5ckey-123.ics']) {
      assert.equal((await call(path, { jwt: null })).status, 403, path);
      assert.equal(lines.at(-1), 'refused GET (a calendar path): no Access token', path);
    }
    // A page that only starts with the same letters is printed as usual.
    for (const path of ['/calendar', '/cal', '/calx/key']) {
      assert.equal((await call(path, { jwt: null })).status, 403, path);
      assert.equal(lines.at(-1), `refused GET ${path}: no Access token`);
    }
    assert.equal(lines.filter(line => line.includes('key-123')).length, 0);
  }));

test('a script and a stylesheet the pages name are in the allow list', () =>
  withHome(async ({ call }) => {
    for (const page of [(await call('/welcome')).body, (await call('/static/offline.html')).body]) {
      const links = [...page.matchAll(/(?:src|href)="(\/static\/[^"]+)"/g)];
      assert.ok(links.length >= 4);
      for (const [, src] of links) assert.equal((await call(src)).status, 200, src);
    }
  }));

test('the path in a refusal is cut at 200 characters in the log', () =>
  withHome(async ({ bare: call, lines }) => {
    assert.equal((await call(`/${'a'.repeat(5000)}`, { jwt: null })).status, 403);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^refused GET \/a{199}: no Access token$/);
  }));

test('a version with characters a URL does not allow is percent-encoded in the manifest, in every page link and in the static path', () =>
  withHome(async ({ call }) => {
    const manifest = JSON.parse((await call('/manifest.webmanifest')).body);
    assert.ok(manifest.icons.length > 0);
    for (const icon of manifest.icons) assert.match(icon.src, /^\/static\/a%2Bb%2Fc\/icons\//);
    const page = (await call('/welcome')).body;
    const links = [...page.matchAll(/(?:src|href)="(\/static\/[^"]*)"/g)].map(m => m[1]);
    assert.ok(links.length >= 4, 'icon, apple touch icon, stylesheet and script');
    for (const link of links) assert.match(link, /^\/static\/a%2Bb%2Fc\//, link);
    assert.ok(!page.includes('a+b/c'));
    // And the path is the one the server accepts for immutable caching.
    const pinned = await call('/static/a%2Bb%2Fc/app.css');
    assert.equal(pinned.headers['cache-control'], 'public, max-age=31536000, immutable');
  }, { version: 'a+b/c' }));

test('esc turns every character that could end a text or an attribute into an entity, and does not escape twice', () => {
  assert.equal(esc('&'), '&amp;');
  assert.equal(esc("'"), '&#39;');
  assert.equal(esc('"'), '&quot;');
  assert.equal(esc('<>'), '&lt;&gt;');
  assert.equal(esc('&lt;'), '&amp;lt;', 'an entity typed by a person is shown as typed');
  assert.equal(esc(null), '');
  assert.equal(esc(7), '7');
});

test('a name with an ampersand, an apostrophe and a typed entity is shown as typed, in the text and in the attribute', () =>
  withHome(async ({ call }) => {
    const name = "Tom & Jerry's &lt;b&gt;";
    assert.equal((await call('/api/households', { method: 'POST', body: startBody({ name }) })).status, 201);
    const home = (await call('/')).body;
    assert.ok(home.includes('Hallo Tom &amp; Jerry&#39;s &amp;lt;b&amp;gt;'), 'in the greeting');
    assert.ok(home.includes('aria-label="Tom &amp; Jerry&#39;s &amp;lt;b&amp;gt;, Kürzel LU: Profil öffnen"'), 'in the attribute');
  }));

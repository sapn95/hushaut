import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { LUCA, MARA, ORIGIN, signUp, withApp } from './fixtures/app.mjs';
import { otherKey, token } from './fixtures/access.mjs';
import { PNG_SIGNATURE } from '../src/web/icon.mjs';
import { esc } from '../src/web/pages.mjs';
import de from '../src/i18n/de.mjs';
import en from '../src/i18n/en.mjs';

const PUBLIC = join(import.meta.dirname, '..', 'public');

test('health needs no token, and answers before authentication', () =>
  withApp(async ({ call, lines }) => {
    const res = await call('/healthz', { jwt: null });
    assert.equal(res.status, 200);
    assert.equal(res.body, 'ok');
    assert.deepEqual(lines, [], 'nothing to log for a probe');
  }));

test('every route but /healthz and the test calendar is 403 without a token, whatever the method', () =>
  withApp(async ({ call }) => {
    const paths = [
      '/', '/welcome', '/api/members', '/manifest.webmanifest', '/sw.js', '/version', '/dump', '/api/anything',
      '/static/app.css', '/static/icons/icon-192.png', '/static/offline.html', '/static/fonts/schibsted-grotesk.woff2',
      '/static/nope', '/static/../package.json', '/nope', '/cal', '/calendar', '/CAL/test.ics', '/healthz/', '/.env', '/%2e%2e/etc',
    ];
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      for (const path of paths) {
        const res = await call(path, { method, jwt: null, site: null });
        assert.equal(res.status, 403, `${method} ${path}`);
        assert.equal(res.body, 'forbidden', `${method} ${path}`);
      }
    }
    // /healthz is for probes, which only GET.
    assert.equal((await call('/healthz', { method: 'POST', jwt: null, site: null })).status, 403);
  }));

test('the two exceptions answer without a token: /healthz (200) and the test calendar (200), and the rest of /cal/ is 404', () =>
  withApp(async ({ call }) => {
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
  withApp(async ({ call, lines }) => {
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
    for (const jwt of bad) assert.equal((await call('/?secret=1', { jwt })).status, 403);
    assert.equal(lines.length, bad.length);
    for (const line of lines) {
      assert.match(line, /^refused GET \/: [A-Za-z0-9 ()]+$/, 'method, path without the query, and a reason');
      assert.doesNotMatch(line, /secret|@|example\.com/);
    }
    for (const part of bad.flatMap(jwt => jwt.split('.')).filter(part => part.length >= 20)) assert.ok(!lines.join('\n').includes(part), 'no piece of a token');
  }));

test('a member of the allow list who was never created is sent to the welcome form, others are refused', () =>
  withApp(async ({ call }) => {
    const res = await call('/');
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, '/welcome');
    assert.equal((await call('/', { jwt: token({ email: 'stranger@example.com' }) })).status, 403);
  }));

test('the calendar: format of the test file, and nothing but a fixed label in the log', () =>
  withApp(async ({ call, lines }) => {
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
  withApp(async ({ call, lines }) => {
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
  withApp(async ({ call, lines }) => {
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
  withApp(async ({ port }) => {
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

test('sign-up: welcome form, member creation, greeting by name, and no second go', () =>
  withApp(async ({ call, members }) => {
    const form = await call('/welcome');
    assert.equal(form.status, 200);
    assert.match(form.body, /<form id="welcome"/);
    assert.match(form.body, /<option value="de" selected>/, 'German by default');

    const created = await call('/api/members', { method: 'POST', body: signUp() });
    assert.equal(created.status, 201);
    assert.deepEqual(JSON.parse(created.body), { name: 'Luca', short: 'LU', language: 'de' });
    assert.equal(members.findByEmail(LUCA.toUpperCase()).short, 'LU');

    const home = await call('/');
    assert.equal(home.status, 200);
    assert.match(home.body, /Hallo Luca/);
    assert.match(home.body, /<span class="avatar"[^>]*>LU<\/span>/);
    assert.match(home.body, /<span class="mono">v0\.0\.0-test<\/span>/);
    assert.ok(home.body.includes(`<span class="date">${new Intl.DateTimeFormat('de-CH', { timeZone: 'Europe/Zurich', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date('2026-12-05T14:05:09Z'))}</span>`), 'the date in the member\'s language');
    assert.match(home.body, /Dezember/);

    const again = await call('/welcome');
    assert.equal(again.status, 303);
    assert.equal(again.headers.location, '/');
    const second = await call('/api/members', { method: 'POST', body: signUp({ short: 'lx' }) });
    assert.equal(second.status, 409);
    assert.equal(JSON.parse(second.body).field, 'email');
    assert.equal(JSON.parse(second.body).error, de['error.member_exists']);
  }));

test('a second person with a taken short code gets 409, with another one 201, and sees English if they chose it', () =>
  withApp(async ({ call }) => {
    assert.equal((await call('/api/members', { method: 'POST', body: signUp() })).status, 201);
    const mara = token({ email: 'Mara@Example.com' });
    const taken = await call('/api/members', { method: 'POST', jwt: mara, body: signUp({ name: 'Mara', short: 'Lu', language: 'en' }), language: 'en' });
    assert.equal(taken.status, 409);
    assert.deepEqual(JSON.parse(taken.body), { error: en['error.short_taken'], field: 'short' });
    assert.equal((await call('/api/members', { method: 'POST', jwt: mara, body: signUp({ name: 'Mara', short: 'ma', language: 'en' }) })).status, 201);
    const home = await call('/', { jwt: mara });
    assert.match(home.body, /Hello Mara/);
    assert.match(home.body, /<html lang="en">/);
    assert.ok(home.body.includes(`<span class="date">${new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date('2026-12-05T14:05:09Z'))}</span>`));
    assert.match(home.body, /Saturday.*5 December/);
  }));

test('invalid sign-ups are 400 with a message in the right language', () =>
  withApp(async ({ call }) => {
    const cases = [
      [signUp({ name: '' }), 'name'],
      [signUp({ name: '   ' }), 'name'],
      [signUp({ name: 'x'.repeat(41) }), 'name'],
      [signUp({ name: 'line\nbreak' }), 'name'],
      [signUp({ name: 123 }), 'name'],
      [signUp({ short: 'l' }), 'short'],
      [signUp({ short: 'luca' }), 'short'],
      [signUp({ short: 'l1' }), 'short'],
      [signUp({ short: 'l u' }), 'short'],
      [signUp({ short: null }), 'short'],
      [signUp({ language: 'fr' }), 'language'],
      [signUp({ language: undefined }), 'language'],
    ];
    for (const [body, field] of cases) {
      const res = await call('/api/members', { method: 'POST', body, language: 'en' });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(JSON.parse(res.body).field, field);
      assert.equal(JSON.parse(res.body).error, en[`error.${field}`]);
    }
    assert.equal(JSON.parse((await call('/api/members', { method: 'POST', body: signUp({ short: 'x' }) })).body).error, de['error.short']);
    for (const body of ['not json', '[1]', 'null', '']) {
      const res = await call('/api/members', { method: 'POST', body });
      assert.equal(res.status, 400, body);
      assert.equal(JSON.parse(res.body).error, de['error.body']);
    }
    const huge = await call('/api/members', { method: 'POST', body: JSON.stringify(signUp({ name: 'x'.repeat(10_000) })) });
    assert.equal(huge.status, 400, 'a body over the limit');
  }));

test('a name with markup is shown as text, in every place it appears', () =>
  withApp(async ({ call }) => {
    const name = '"><img src=x onerror=alert(1)><b>';
    assert.equal((await call('/api/members', { method: 'POST', body: signUp({ name }) })).status, 201);
    const home = (await call('/')).body;
    assert.ok(!home.includes('<img'), 'no tag from the name');
    assert.ok(!home.includes('<b>'));
    assert.match(home, /Hallo &quot;&gt;&lt;img src=x onerror=alert\(1\)&gt;&lt;b&gt;/);
    assert.match(home, /aria-label="&quot;&gt;&lt;img/);
  }));

test('a POST from another site is refused, one from this site is not', () =>
  withApp(async ({ call, members }) => {
    const cross = await call('/api/members', { method: 'POST', body: signUp(), site: 'cross-site' });
    assert.equal(cross.status, 403);
    assert.equal(JSON.parse(cross.body).error, 'cross-site request refused');
    const sameSite = await call('/api/members', { method: 'POST', body: signUp(), site: 'same-site' });
    assert.equal(sameSite.status, 403);
    const wrongOrigin = await call('/api/members', { method: 'POST', body: signUp(), headers: { origin: 'https://evil.example.com' } });
    assert.equal(wrongOrigin.status, 403, 'Origin must be PUBLIC_ORIGIN');
    const noHeaders = await call('/api/members', { method: 'POST', body: signUp(), site: null });
    assert.equal(noHeaders.status, 403, 'Origin missing: nothing shows it is this page');
    assert.equal(members.count(), 0, 'nothing was created');
    const viaOriginOnly = await call('/api/members', { method: 'POST', body: signUp(), site: null, headers: { origin: ORIGIN, 'content-type': 'application/json' } });
    assert.equal(viaOriginOnly.status, 201, 'a client without Sec-Fetch-Site but with the right Origin');
  }));

test('the origin a POST must come from is the configured one, whatever it is', () =>
  withApp(async ({ call, members }) => {
    const fromElsewhere = await call('/api/members', { method: 'POST', body: signUp(), headers: { origin: ORIGIN } });
    assert.equal(fromElsewhere.status, 403, 'to this app the usual test origin is another site');
    assert.equal(members.count(), 0);
    assert.equal((await call('/api/members', { method: 'POST', body: signUp() })).status, 201, 'a call sends the origin the app was started with');
  }, { origin: 'http://localhost:8080' }));

test('without PUBLIC_ORIGIN (AUTH_MODE=none) the browser\'s own Sec-Fetch-Site decides', () =>
  withApp(async ({ call }) => {
    assert.equal((await call('/api/members', { method: 'POST', body: signUp(), site: null })).status, 403);
    assert.equal((await call('/api/members', { method: 'POST', body: signUp(), site: 'cross-site', headers: { origin: undefined } })).status, 403);
    assert.equal((await call('/api/members', { method: 'POST', body: signUp(), headers: { origin: undefined } })).status, 201);
  }, { auth: 'none', origin: null }));

test('AUTH_MODE=none: every request is the development member, and no token is needed', () =>
  withApp(async ({ call, members }) => {
    assert.equal((await call('/', { jwt: null })).headers.location, '/welcome');
    assert.equal((await call('/api/members', { method: 'POST', jwt: null, body: signUp() })).status, 201);
    assert.equal(members.findByEmail('dev@example.com').name, 'Luca');
  }, { auth: 'none' }));

test('static files: only the allow list is served, and nothing can climb out of it', () =>
  withApp(async ({ call }) => {
    const served = [];
    for (const entry of readdirSync(PUBLIC, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const name = join(entry.parentPath, entry.name).slice(PUBLIC.length + 1);
      const res = await call(`/static/${name}`);
      if (res.status === 200) {
        served.push(name);
        assert.deepEqual(res.raw, readFileSync(join(PUBLIC, name)), name);
      }
    }
    assert.deepEqual(served.sort(), readdirSync(PUBLIC, { recursive: true }).filter(n => !['sw.js', 'fonts'].includes(n) && n !== 'lib' && !n.startsWith('lib/')).sort(), 'every file of public/ but the worker and the shared modules (the dispatcher of 0.2.0 serves lib/)');
    assert.equal((await call('/static/sw.js')).status, 404, 'the worker is served at /sw.js, with its version');
    for (const path of ['/static/../package.json', '/static/%2e%2e/package.json', '/static/..%2fpackage.json', '/static/fonts/../../package.json', '/static/icons/../app.css', '/static/icons/%2e%2e/app.css', '/static/constructor', '/static/__proto__', '/static/toString', '/static/', '/static/fonts/', '/static/app.css/', '/static/fonts/nope.woff2', '/static/icons/nope.png', '/static/icons/constructor']) {
      assert.equal((await call(path)).status, 404, path);
    }
    const css = await call('/static/app.css');
    assert.equal(css.headers['content-type'], 'text/css; charset=utf-8');
    assert.equal(css.headers['cache-control'], 'max-age=300');
    const js = await call('/static/install.js');
    assert.equal(js.headers['cache-control'], 'no-cache', 'a script without the version is asked for again');
    const pinned = await call('/static/app.css?v=0.0.0-test');
    assert.equal(pinned.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.equal((await call('/static/app.css?v=other')).headers['cache-control'], 'max-age=300');
    assert.equal((await call('/static/fonts/ibm-plex-mono-600.woff2')).headers['content-type'], 'font/woff2');
    assert.equal((await call('/static/fonts/OFL-ibm-plex-mono.txt')).headers['content-type'], 'text/plain; charset=utf-8');
  }));

test('hushaut installs as an app: manifest, icons and the link that carries the cookie', () =>
  withApp(async ({ call }) => {
    const page = (await call('/welcome')).body;
    assert.match(page, /<link rel="manifest" href="\/manifest\.webmanifest" crossorigin="use-credentials">/, 'with the Access cookie, or Access answers for it');
    const res = await call('/manifest.webmanifest');
    assert.equal(res.headers['content-type'], 'application/manifest+json; charset=utf-8');
    const manifest = JSON.parse(res.body);
    assert.deepEqual([manifest.name, manifest.short_name, manifest.id, manifest.start_url, manifest.scope, manifest.display], ['hushaut', 'hushaut', '/', '/', '/', 'standalone']);
    assert.deepEqual([manifest.background_color, manifest.theme_color], ['#f3f1ec', '#f3f1ec']);
    assert.deepEqual(manifest.icons.map(i => `${i.sizes} ${i.purpose}`), ['192x192 any', '512x512 any', '512x512 maskable']);
    for (const icon of [...manifest.icons, { src: '/static/icons/apple-touch-icon.png?v=0.0.0-test', sizes: '180x180' }]) {
      const png = await call(icon.src);
      assert.equal(png.headers['content-type'], 'image/png', icon.src);
      assert.deepEqual(png.raw.subarray(0, 8), PNG_SIGNATURE);
      assert.equal(png.raw.readUInt32BE(16), Number(icon.sizes.split('x')[0]), 'width in the IHDR');
      assert.equal(png.headers['cache-control'], 'public, max-age=31536000, immutable');
    }
    assert.match(page, /rel="apple-touch-icon" href="\/static\/icons\/apple-touch-icon\.png\?v=0\.0\.0-test"/);
  }));

test('the service worker is served at the root with its version in front, and the offline page in the visitor\'s language', () =>
  withApp(async ({ call }) => {
    const sw = await call('/sw.js');
    assert.equal(sw.headers['cache-control'], 'no-cache');
    assert.equal(sw.headers['content-type'], 'text/javascript; charset=utf-8');
    assert.ok(sw.body.startsWith('const VERSION = "0.0.0-test";\n'));
    assert.ok(sw.body.endsWith(readFileSync(join(PUBLIC, 'sw.js'), 'utf8')));
    const offline = await call('/static/offline.html?v=0.0.0-test', { language: 'en-GB,en;q=0.8' });
    assert.equal(offline.status, 200);
    assert.match(offline.body, /<h2>No connection<\/h2>/);
    assert.match(offline.body, /href="\/static\/app\.css\?v=0\.0\.0-test"/, 'with the stylesheet the worker keeps');
    assert.match((await call('/static/offline.html')).body, /<h2>Keine Verbindung<\/h2>/);
  }));

test('the language before there is a member comes from Accept-Language, German by default', () =>
  withApp(async ({ call }) => {
    assert.match((await call('/welcome', { language: 'en' })).body, /<option value="en" selected>/);
    assert.match((await call('/welcome', { language: 'fr-CH, de;q=0.5' })).body, /<option value="de" selected>/);
    assert.match((await call('/welcome')).body, /<html lang="de">/);
  }));

test('every response carries the security headers, and no page has inline script or style', () =>
  withApp(async ({ call }) => {
    await call('/api/members', { method: 'POST', body: signUp() });
    const responses = [];
    for (const [path, jwt] of [['/healthz', null], ['/', token()], ['/welcome', token({ email: MARA })], ['/static/offline.html', token()], ['/manifest.webmanifest', token()], ['/nope', token()], ['/', null], ['/cal/test.ics', null], ['/cal/x', null], ['/sw.js', token()], ['/static/app.css', token()], ['/static/icons/icon-192.png', token()]]) {
      responses.push([path, await call(path, { jwt })]);
    }
    responses.push(['POST', await call('/api/members', { method: 'POST', body: signUp(), site: 'cross-site' })]);
    for (const [path, res] of responses) {
      const csp = res.headers['content-security-policy'];
      assert.match(csp, /default-src 'self'/, path);
      assert.match(csp, /script-src 'self'(;|$)/, path);
      assert.match(csp, /style-src 'self'(;|$)/, path);
      assert.doesNotMatch(csp, /unsafe-|data:.*script|\*/, path);
      assert.match(csp, /frame-ancestors 'none'/);
      assert.equal(res.headers['x-content-type-options'], 'nosniff', path);
      assert.equal(res.headers['referrer-policy'], 'no-referrer', path);
    }
    for (const [path, res] of responses.filter(([, r]) => (r.headers['content-type'] ?? '').startsWith('text/html'))) {
      assert.ok(!/<style/i.test(res.body), `${path}: no style element`);
      assert.ok(!/\sstyle\s*=/i.test(res.body), `${path}: no style attribute`);
      assert.ok(!/<[^>]*\son[a-z]+\s*=/i.test(res.body), `${path}: no event handler attribute`);
      assert.ok(!/javascript:/i.test(res.body), `${path}: no javascript: URL`);
      for (const script of res.body.matchAll(/<script\b[^>]*>[\s\S]*?<\/script>/g)) assert.match(script[0], /^<script type="module" src="\/static\/[a-z]+\.js\?v=0\.0\.0-test"><\/script>$/, `${path}: only a module file, no body`);
    }
    assert.equal(responses.filter(([, r]) => (r.headers['content-type'] ?? '').startsWith('text/html')).length, 3, 'home, welcome and offline page were checked');
    const cacheless = responses.filter(([path, r]) => !['/static/app.css', '/static/icons/icon-192.png', '/static/offline.html'].includes(path) && r.headers['cache-control'] !== 'no-cache');
    for (const [path, res] of cacheless) assert.equal(res.headers['cache-control'], 'no-store', path);
  }));

test('an unknown path with a valid sign-in is 404, and a handler that throws is 500 with the reason in the log only', () =>
  withApp(async ({ call, lines, db }) => {
    assert.equal((await call('/nope')).status, 404);
    assert.equal((await call('/api/nope', { method: 'POST' })).status, 404);
    assert.equal((await call('/', { method: 'DELETE' })).status, 404);
    db.close();
    const broken = await call('/');
    assert.equal(broken.status, 500);
    assert.equal(broken.body, 'something went wrong; see the log');
    assert.match(lines.at(-1), /^error on GET \/: /);
    // The error line hides a path that looks like a calendar link, too.
    assert.equal((await call('/CAL/key-123.ics')).status, 500);
    assert.match(lines.at(-1), /^error on GET \(a calendar path\): /);
  }));

test('a path that only looks like a calendar link is refused, and the log does not print it', () =>
  withApp(async ({ call, lines }) => {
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
  withApp(async ({ call }) => {
    for (const page of [(await call('/welcome')).body, (await call('/static/offline.html')).body]) {
      for (const [, src] of page.matchAll(/(?:src|href)="(\/static\/[^"]+)"/g)) assert.equal((await call(src)).status, 200, src);
    }
  }));

test('the body limit is 4096 bytes: valid JSON over it is refused with the body message, one at it is taken', () =>
  withApp(async ({ call, members, port }) => {
    // Valid, complete JSON with a valid name: only the size can be wrong.
    const bodyOf = size => {
      const base = JSON.stringify(signUp({ pad: '' }));
      return JSON.stringify(signUp({ pad: 'x'.repeat(size - Buffer.byteLength(base)) }));
    };
    for (const size of [4097, 5000, 100_000]) {
      const body = bodyOf(size);
      assert.equal(Buffer.byteLength(body), size);
      const res = await call('/api/members', { method: 'POST', body });
      assert.equal(res.status, 400, `${size} bytes`);
      assert.deepEqual(JSON.parse(res.body), { error: de['error.body'] });
      assert.equal(members.count(), 0, 'no member from a body over the limit');
    }
    // A body that arrives in pieces: the first one is a complete, valid
    // object, the rest is only blanks. Without the size check the rest would
    // just be left out and the object accepted.
    const pieces = await new Promise((resolve, reject) => {
      const req = request({
        host: '127.0.0.1', port, path: '/api/members', method: 'POST',
        headers: { 'cf-access-jwt-assertion': token(), 'sec-fetch-site': 'same-origin', origin: ORIGIN, 'content-type': 'application/json' },
      }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', reject);
      req.write(JSON.stringify(signUp()), () => req.end(' '.repeat(5000)));
    });
    assert.equal(pieces, 400, 'a valid object followed by blanks past the limit');
    assert.equal(members.count(), 0);
    const atLimit = bodyOf(4096);
    assert.equal(Buffer.byteLength(atLimit), 4096);
    assert.equal((await call('/api/members', { method: 'POST', body: atLimit })).status, 201, 'exactly at the limit');
  }));

test('the path in a refusal is cut at 200 characters in the log', () =>
  withApp(async ({ call, lines }) => {
    assert.equal((await call(`/${'a'.repeat(5000)}`, { jwt: null })).status, 403);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^refused GET \/a{199}: no Access token$/);
  }));

test('a version with characters a URL does not allow is percent-encoded in the manifest and in every page link', () =>
  withApp(async ({ call }) => {
    const manifest = JSON.parse((await call('/manifest.webmanifest')).body);
    assert.ok(manifest.icons.length > 0);
    for (const icon of manifest.icons) assert.match(icon.src, /\?v=a%2Bb%2Fc$/);
    const page = (await call('/welcome')).body;
    const links = [...page.matchAll(/(?:src|href)="(\/static\/[^"]*\?v=[^"]*)"/g)].map(m => m[1]);
    assert.ok(links.length >= 4, 'icon, apple touch icon, stylesheet and script');
    for (const link of links) assert.match(link, /\?v=a%2Bb%2Fc$/, link);
    assert.ok(!page.includes('a+b/c'));
    // And the pinned name is the one the server accepts for immutable caching.
    const pinned = await call('/static/app.css?v=a%2Bb%2Fc');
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
  withApp(async ({ call }) => {
    const name = "Tom & Jerry's &lt;b&gt;";
    assert.equal((await call('/api/members', { method: 'POST', body: signUp({ name }) })).status, 201);
    const home = (await call('/')).body;
    assert.ok(home.includes('Hallo Tom &amp; Jerry&#39;s &amp;lt;b&amp;gt;'), 'in the greeting');
    assert.ok(home.includes('aria-label="Tom &amp; Jerry&#39;s &amp;lt;b&amp;gt;, Kürzel LU"'), 'in the attribute');
  }));

// The files under /static/: the versioned path, the old unversioned one, and
// what is not served at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withApp } from './fixtures/app.mjs';
import { raw } from './fixtures/raw.mjs';
import { token } from './fixtures/access.mjs';
import { cacheFor, listPublic, resolveStatic } from '../src/web/static.mjs';

const IMMUTABLE = 'public, max-age=31536000, immutable';

test('a file under the running version is kept for a year, and another version is a 404', () =>
  withApp(async ({ call }) => {
    for (const path of ['app.css', 'frame.js', 'lib/api.js', 'lib/form.js', 'fonts/schibsted-grotesk.woff2', 'icon.svg', 'icons/icon-192.png', 'offline.html']) {
      const res = await call(`/static/0.0.0-test/${path}`);
      assert.equal(res.status, 200, path);
      assert.equal(res.headers['cache-control'], IMMUTABLE, path);
    }
    for (const version of ['0.0.1', '0.0.0-tes', '0.0.0-testx', '0.0.0-TEST', '1.0.0-test', 'foo/0.0.0-test', '']) {
      const res = await call(`/static/${version}/app.css`);
      assert.equal(res.status, 404, `version "${version}"`);
      assert.ok(!res.headers['cache-control']?.includes('immutable'), 'a 404 is never kept');
    }
    assert.equal((await call('/static/0.0.0-test/nope.css')).status, 404);
    assert.equal((await call('/static/0.0.0-test/')).status, 404);
    assert.equal((await call('/static/0.0.0-test')).status, 404);
  }));

test('the unversioned path still works for what an installed app names, kept for five minutes, a script asked for each time', () =>
  withApp(async ({ call }) => {
    const css = await call('/static/app.css');
    assert.equal(css.status, 200);
    assert.equal(css.headers['cache-control'], 'max-age=300');
    assert.equal(css.headers['content-type'], 'text/css; charset=utf-8');
    assert.equal((await call('/static/frame.js')).headers['cache-control'], 'no-cache');
    assert.equal((await call('/static/frame.js')).headers['content-type'], 'text/javascript; charset=utf-8');
    assert.equal((await call('/static/lib/api.js')).status, 200);
    assert.equal((await call('/static/fonts/schibsted-grotesk.woff2')).headers['content-type'], 'font/woff2');
  }));

test('the stylesheet reaches the font by a relative path, so the font carries the version of the stylesheet', () =>
  withApp(async ({ call }) => {
    const css = (await call('/static/0.0.0-test/app.css')).body;
    const url = /url\("(\.\/fonts\/[^"]+)"\)/.exec(css)[1];
    const resolved = new URL(url, 'http://hushaut.example.com/static/0.0.0-test/app.css');
    assert.equal(resolved.pathname, '/static/0.0.0-test/fonts/schibsted-grotesk.woff2');
    assert.equal((await call(resolved.pathname)).status, 200);
  }));

test('a path trick is a 404, and nothing outside public/ is ever opened', () =>
  withApp(async ({ call, port }) => {
    for (const target of [
      '/static/../package.json', '/static/%2e%2e/package.json', '/static/%2E%2E%2Fpackage.json', '/static/0.0.0-test/../app.css',
      '/static/0.0.0-test/%2e%2e/app.css', '/static/0.0.0-test//app.css', '/static//app.css', '/static/./app.css', '/static/app.css/',
      '/static/app.css%00.png', '/static/app.css%00', '/static/%61pp.css', '/static/App.css', '/static/APP.CSS', '/static/.hidden', '/static/lib/', '/static/lib',
      '/static/..%2f..%2fetc%2fpasswd', '/static/%5c..%5cpackage.json', '/static/sw.js', '/static/0.0.0-test/sw.js',
      '/static/src/web/server.mjs', '/static/node_modules', '/static/0.0.0-test%2fapp.css', '/static/0.0.0-test%2Fapp.css',
    ]) {
      const res = await raw(port, { target, headers: { 'cf-access-jwt-assertion': token(), 'sec-fetch-site': 'same-origin' }, wait: 150 });
      // 404 from the file map, or 400 for a target the server refuses before that; never a file.
      assert.ok([400, 404].includes(res.status), `${target} gave ${res.status}`);
      assert.ok(!/"name"\s*:\s*"hushaut"|root:|export /.test(res.body), `${target} leaked a file`);
    }
    // A query string is not part of the path: the name is the file, whatever follows it.
    assert.equal((await call('/static/app.css?x=../../package.json')).status, 200);
    // The decoded form of a legal name is not the name: %61 is not a.
    assert.equal((await call('/static/%61pp.css')).status, 404);
  }));

test('only GET reaches a file: HEAD and POST do not', () =>
  withApp(async ({ call }) => {
    assert.equal((await call('/static/app.css', { method: 'HEAD' })).status, 404);
    assert.equal((await call('/static/app.css', { method: 'POST', body: {} })).status, 404);
    assert.equal((await call('/static/app.css', { method: 'POST', body: {}, site: 'cross-site' })).status, 403);
  }));

test('the service worker is served at /sw.js, never under /static/, and it knows its version path', () =>
  withApp(async ({ call }) => {
    const sw = await call('/sw.js');
    assert.equal(sw.status, 200);
    assert.equal(sw.headers['cache-control'], 'no-cache');
    assert.equal(sw.headers['content-type'], 'text/javascript; charset=utf-8');
    assert.match(sw.body, /^const VERSION = "0\.0\.0-test";/m);
    assert.equal((await call('/static/sw.js')).status, 404);
    assert.equal((await call('/static/0.0.0-test/sw.js')).status, 404);
    assert.equal((await call('/sw.js', { jwt: null })).status, 403, 'behind Access like everything else');
    // The worker's scope is the path it is served from, so only the bare path may serve it.
    assert.equal((await call('/sw.js/')).status, 404);
    assert.equal((await call('/sw.js/x')).status, 404);
    assert.equal((await call('/SW.JS')).status, 404);
    assert.equal((await call('/sw.js?x')).status, 200, 'a query is not part of the path');
  }));

test('the generated files exist under both forms: icons, the offline page, the manifest', () =>
  withApp(async ({ call }) => {
    for (const path of ['icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png']) {
      for (const base of ['/static/0.0.0-test/', '/static/']) {
        const res = await call(base + path);
        assert.equal(res.status, 200, base + path);
        assert.equal(res.headers['content-type'], 'image/png');
        assert.equal(res.raw.subarray(1, 4).toString(), 'PNG');
      }
    }
    const manifest = JSON.parse((await call('/manifest.webmanifest')).body);
    for (const icon of manifest.icons) assert.match(icon.src, /^\/static\/0\.0\.0-test\/icons\//);
  }));

test('resolveStatic compares the version as written in a URL and decodes nothing', () => {
  const files = new Map([['app.css', {}], ['lib/api.js', {}]]);
  const none = () => false;
  assert.deepEqual(resolveStatic(files, '1.2.3', '1.2.3/app.css', none), { name: 'app.css', pinned: true });
  assert.deepEqual(resolveStatic(files, '1.2.3', 'app.css', none), { name: 'app.css', pinned: false });
  assert.deepEqual(resolveStatic(files, 'a+b/c', 'a%2Bb%2Fc/lib/api.js', none), { name: 'lib/api.js', pinned: true });
  assert.equal(resolveStatic(files, '1.2.3', '1.2.4/app.css', none), null);
  assert.equal(resolveStatic(files, '1.2.3', 'a+b/c/app.css', none), null);
  assert.equal(resolveStatic(files, '1.2.3', '1.2.3/', none), null);
  // The version only counts at the start. With a file named as the text that
  // follows a version found in the middle, a lax search would find it.
  const trap = new Map([['.3/app.css', {}]]);
  assert.equal(resolveStatic(trap, '1.2.3', 'ab/1.2.3/app.css', none), null);
  assert.equal(resolveStatic(files, '1.2.3', 'foo/1.2.3/app.css', none), null);
  assert.equal(resolveStatic(files, '1.2.3', '1.2.3x/app.css', none), null);
  assert.deepEqual(resolveStatic(files, '1.2.3', 'icons/x.png', name => name === 'icons/x.png'), { name: 'icons/x.png', pinned: false });
});

test('cacheFor: a pinned file is immutable, an unpinned script is asked for each time, the rest is kept five minutes', () => {
  assert.equal(cacheFor({ pinned: true, type: 'text/javascript' }), IMMUTABLE);
  assert.equal(cacheFor({ pinned: false, type: 'text/javascript' }), 'no-cache');
  assert.equal(cacheFor({ pinned: false, type: 'text/css' }), 'max-age=300');
});

test('listPublic lists files with slashes, leaves out sw.js and dotfiles, and stops on an extension it cannot serve', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-public-'));
  try {
    mkdirSync(join(dir, 'lib'));
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, 'app.css'), 'a');
    writeFileSync(join(dir, 'sw.js'), 'a');
    writeFileSync(join(dir, '.hidden.css'), 'a');
    writeFileSync(join(dir, '.git', 'config.txt'), 'a');
    writeFileSync(join(dir, 'lib', 'api.js'), 'a');
    const files = listPublic(dir);
    assert.deepEqual([...files.keys()].sort(), ['app.css', 'lib/api.js']);
    assert.equal(files.get('lib/api.js').type, 'text/javascript');
    writeFileSync(join(dir, 'secret.env'), 'a');
    assert.throws(() => listPublic(dir), /secret\.env has an extension with no content type/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the real public/ lists, and every file of it has a type', () => {
  const files = listPublic();
  assert.ok(files.size >= 8);
  assert.ok(!files.has('sw.js'));
  for (const [name, { type }] of files) assert.ok(type, name);
});

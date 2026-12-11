import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { fakeIndexedDb } from './fixtures/idb.mjs';

const ORIGIN = 'https://hushaut.example.com';
const VERSION = '1.2.3';
const SOURCE = readFileSync(join(import.meta.dirname, '..', 'public', 'sw.js'), 'utf8');
const BASE = `/static/${VERSION}/`;
const OFFLINE = `${ORIGIN}${BASE}offline.html`;

/**
 * A service worker environment: fake caches, a fake network, and the worker's
 * own listeners. `refused` names the cache operations the browser rejects
 * ('open', 'match', 'put'), as it does with storage switched off or over quota.
 */
function loadWorker({ network = async () => new Response('from the network'), version = VERSION, refused = [], pages = [] } = {}) {
  const stores = new Map();
  const listeners = {};
  const absolute = request => (typeof request === 'string' ? new URL(request, ORIGIN).href : request.url);
  const refuse = operation => { if (refused.includes(operation)) throw new Error(`the browser refused cache.${operation}`); };
  const openCache = name => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    return {
      match: async request => { refuse('match'); return store.get(absolute(request))?.clone(); },
      put: async (request, response) => { refuse('put'); store.set(absolute(request), response); },
      addAll: async urls => { for (const url of urls) store.set(absolute(url), await network(absolute(url))); },
      keys: async () => [...store.keys()].map(url => ({ url })),
      delete: async request => store.delete(absolute(request)),
    };
  };
  const caches = {
    open: async name => { refuse('open'); return openCache(name); },
    keys: async () => [...stores.keys()],
    has: async name => stores.has(name),
    delete: async name => stores.delete(name),
    match: async request => {
      for (const store of stores.values()) if (store.has(absolute(request))) return store.get(absolute(request)).clone();
      return undefined;
    },
  };
  const fetched = [];
  const posted = [];
  const idb = fakeIndexedDb();
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting: () => { fetched.push('skipWaiting'); },
    clients: {
      claim: async () => { fetched.push('claim'); },
      matchAll: async () => pages.map((name, at) => ({ postMessage: message => posted.push({ name, at, message }) })),
    },
  };
  const tracked = async request => {
    fetched.push(typeof request === 'string' ? request : request.url);
    return network(typeof request === 'string' ? request : request.url);
  };
  runInNewContext(`const VERSION = ${JSON.stringify(version)};\n${SOURCE}`, { self, caches, fetch: tracked, Response, URL, Date, indexedDB: idb });

  /** Fires an event; resolves with what the worker answered, or `undefined` when it did not respond. */
  // `waitUntil` can be called after the listener returned (a page load learns from the answer once it came), so every promise is kept and `idle()` waits for all of them.
  const waiting = [];
  const dispatch = async (type, event) => {
    let answer;
    const waits = [];
    listeners[type]({ ...event, respondWith: p => { answer = p; }, waitUntil: p => { waits.push(p); waiting.push(p); } });
    await Promise.all(waits);
    return answer === undefined ? undefined : answer;
  };
  const idle = async () => { while (waiting.length) await waiting.shift(); };
  const fetchEvent = (path, { method = 'GET', mode = 'no-cors', origin = ORIGIN, formData, site } = {}) => dispatch('fetch', { request: { method, mode, url: `${origin}${path}`, formData, headers: { get: name => (name === 'sec-fetch-site' ? site ?? null : null) } } });
  return { stores, fetched, dispatch, fetchEvent, caches, idle, posted, idb, get deleted() { return idb.log.filter(line => line.startsWith('delete ')).map(line => line.slice(7)); } };
}

test('install keeps the offline page, its script and the stylesheet under this version, and takes over at once', async () => {
  const worker = loadWorker();
  await worker.dispatch('install', {});
  assert.deepEqual([...worker.stores.keys()], [`hushaut-${VERSION}`]);
  assert.deepEqual([...worker.stores.get(`hushaut-${VERSION}`).keys()], [OFFLINE, `${ORIGIN}${BASE}app.css`, `${ORIGIN}${BASE}offline.js`]);
  assert.ok(worker.fetched.includes('skipWaiting'));
});

test('activate drops the caches of other versions and nothing else', async () => {
  const worker = loadWorker();
  await worker.caches.open('hushaut-0.9.0');
  await worker.caches.open(`hushaut-${VERSION}`);
  await worker.caches.open('somebody-elses');
  await worker.dispatch('activate', {});
  assert.deepEqual((await worker.caches.keys()).sort(), [`hushaut-${VERSION}`, 'somebody-elses']);
  assert.ok(worker.fetched.includes('claim'));
});

test('a page load goes to the network even when a copy of the page is cached, so an expired sign-in can be renewed', async () => {
  const worker = loadWorker();
  const cache = await worker.caches.open(`hushaut-${VERSION}`);
  await cache.put(`${ORIGIN}/`, new Response('a stale page'));
  for (const path of ['/', '/welcome', '/anything']) {
    await cache.put(`${ORIGIN}${path}`, new Response('a stale page'));
    const answer = await worker.fetchEvent(path, { mode: 'navigate' });
    assert.equal(await (await answer).text(), 'from the network', path);
  }
  assert.ok(worker.fetched.includes(`${ORIGIN}/`));
});

test('a page load that cannot reach the network shows the offline page, or fails plainly when there is none', async () => {
  let up = true;
  const worker = loadWorker({ network: async () => { if (!up) throw new TypeError('offline'); return new Response('an offline page'); } });
  await worker.dispatch('install', {});
  up = false;
  const answer = await (await worker.fetchEvent('/', { mode: 'navigate' }));
  assert.equal(await answer.text(), 'an offline page');
  const empty = loadWorker({ network: async () => { throw new TypeError('offline'); } });
  assert.equal((await (await empty.fetchEvent('/', { mode: 'navigate' }))).type, 'error');
});

test('versioned static files are kept on first use and then served from the cache', async () => {
  let calls = 0;
  const worker = loadWorker({ network: async () => { calls += 1; return new Response('the css'); } });
  const path = `${BASE}app.css`;
  assert.equal(await (await (await worker.fetchEvent(path))).text(), 'the css');
  assert.equal(await (await (await worker.fetchEvent(path))).text(), 'the css');
  assert.equal(calls, 1, 'the second answer came from the cache');
  const failing = loadWorker({ network: async () => new Response('gone', { status: 500 }) });
  assert.equal((await (await failing.fetchEvent(path))).status, 500);
  assert.equal([...failing.stores.values()].reduce((n, s) => n + s.size, 0), 0, 'an error is not kept');
});

test('a version with characters a URL does not allow is matched as the server writes it, percent-encoded', async () => {
  const worker = loadWorker({ version: 'a+b/c' });
  await worker.dispatch('install', {});
  assert.deepEqual([...worker.stores.get('hushaut-a+b/c').keys()], [`${ORIGIN}/static/a%2Bb%2Fc/offline.html`, `${ORIGIN}/static/a%2Bb%2Fc/app.css`, `${ORIGIN}/static/a%2Bb%2Fc/offline.js`]);
  assert.equal(await (await worker.fetchEvent('/static/a%2Bb%2Fc/app.css')).text(), 'from the network');
  assert.equal(await worker.fetchEvent('/static/a+b/c/app.css'), undefined, 'the raw version is another path');
});

test('a cache the browser refuses does not cost the answer: the file still comes from the network', async () => {
  for (const refused of [['put'], ['match'], ['open'], ['open', 'match', 'put']]) {
    let calls = 0;
    const worker = loadWorker({ refused, network: async () => { calls += 1; return new Response('the css'); } });
    const path = `${BASE}app.css`;
    assert.equal(await (await worker.fetchEvent(path)).text(), 'the css', `${refused.join(', ')} refused`);
    assert.equal(await (await worker.fetchEvent(path)).text(), 'the css', `${refused.join(', ')} refused, second request`);
    assert.equal(calls, 2, `${refused.join(', ')} refused: nothing could be served from the cache, so the network answered twice`);
  }
});

test('everything else is left to the browser: other versions, no version, the API, the manifest, other sites, other methods', async () => {
  const worker = loadWorker();
  for (const [path, options] of [
    ['/static/0.0.1/app.css', {}], ['/static/app.css', {}], ['/static/app.css?v=' + VERSION, {}], ['/static/1.2.30/app.css', {}],
    ['/api/members', {}], ['/api/members', { method: 'POST' }],
    // A household's API sits under its prefix and holds personal data just the same.
    ['/h/2/api/expenses', {}], ['/h/12/api/expenses/5', {}], ['/h/2/api/x', { mode: 'navigate' }], ['/h/2/api/expenses', { method: 'POST' }],
    ['/manifest.webmanifest', {}], ['/sw.js', {}], ['/cal/test.ics', {}], [`${BASE}app.css`, { method: 'POST' }],
    [`${BASE}app.css`, { origin: 'https://other.example.com' }], ['/api/x', { mode: 'navigate' }],
  ]) {
    assert.equal(await worker.fetchEvent(path, options), undefined, `${options.method ?? 'GET'} ${path}`);
  }
  assert.equal([...worker.stores.values()].reduce((n, s) => n + s.size, 0), 0, 'nothing was kept');
});

test('a page of a household is a navigation like any other: the network first, and the offline page when there is none', async () => {
  const down = loadWorker({ network: async url => { if (url.endsWith('/h/2/expenses')) throw new TypeError('offline'); return new Response('from the network'); } });
  await down.dispatch('install', {});
  assert.equal(await (await down.fetchEvent('/h/2/expenses', { mode: 'navigate' })).text(), 'from the network', 'the offline page, which the install fetched');
  const up = loadWorker();
  assert.equal(await (await up.fetchEvent('/h/2/expenses', { mode: 'navigate' })).text(), 'from the network');
  // Only a path that looks like /h/<digits>/api/ is skipped: a page whose name merely contains "api" is a page.
  assert.notEqual(await up.fetchEvent('/h/2/apiary', { mode: 'navigate' }), undefined);
  assert.notEqual(await up.fetchEvent('/h/x/api/y', { mode: 'navigate' }), undefined, 'not a household id');
});

test('the worker file answers a page load from the cache only when the network gave none: the kept list page or the offline page', () => {
  const load = SOURCE.slice(SOURCE.indexOf('async function pageLoad'), SOURCE.indexOf("self.addEventListener('sync'"));
  // The network is asked first, and a kept copy is read in the catch of that call and for a gateway answer, nowhere else.
  assert.match(load, /answer = await fetch\(request\);\n\s*\} catch \{\n\s*return whenOffline\(url\);/);
  assert.equal([...load.matchAll(/keptList\(|whenOffline\(/g)].length, 2);
  assert.doesNotMatch(load, /match\(request\)/);
  assert.match(SOURCE, /\(await caches\.match\(OFFLINE\)\) \?\? Response\.error\(\)/);
});

test('a picture is never kept by the worker, so none outlives a sign-out; the page that shows it is not kept either', async () => {
  const worker = loadWorker();
  for (const path of ['/h/1/members/2/picture', '/h/1/members/2/picture?v=0123456789abcdef', '/h/1/api/picture']) {
    assert.equal(await worker.fetchEvent(path), undefined, `${path} goes to the browser's own network handling`);
  }
  assert.deepEqual(worker.fetched, []);
  assert.equal([...worker.stores.values()].reduce((n, s) => n + s.size, 0), 0);
});

// ---------------------------------------------------------------------------
// Sharing to the app: the worker takes the POST of the share target.

const SHARE_CACHE = 'handover-share';
const META = 'https://handover.invalid/meta';
const FILE = 'https://handover.invalid/file';

/** A form as the worker reads it: `get` and `getAll` by name. */
const sharedForm = fields => ({ get: name => fields[name]?.[0] ?? null, getAll: name => fields[name] ?? [] });
/** A file the way the browser hands it over: a Blob with a name. */
const sharedFile = (parts, { type = 'image/png', name = 'Example_bill.png' } = {}) => Object.assign(new Blob(parts, { type }), { name });

test('a share is taken on the device: the file and the words are kept for this hand-over, and the answer is a 303 to /share with the marker', async () => {
  const worker = loadWorker();
  const answer = await (await worker.fetchEvent('/share', { method: 'POST', mode: 'navigate', formData: async () => sharedForm({ title: ['Example_Shop'], text: ['Total CHF 45.90'], files: [sharedFile(['png bytes'])] }) }));
  assert.equal(answer.status, 303);
  assert.equal(answer.headers.get('location'), `${ORIGIN}/share?shared=1`);
  assert.deepEqual(worker.fetched, [], 'nothing went to the network');
  const cache = worker.stores.get(SHARE_CACHE);
  assert.deepEqual([...cache.keys()].sort(), [FILE, META]);
  const meta = await cache.get(META).json();
  assert.deepEqual({ ...meta, at: typeof meta.at }, { at: 'number', title: 'Example_Shop', text: 'Total CHF 45.90', file: { name: 'Example_bill.png', type: 'image/png', size: 9 } });
  assert.equal(await cache.get(FILE).text(), 'png bytes');
  assert.equal([...worker.stores.keys()].filter(k => k.startsWith('hushaut-')).length, 0, 'the hand-over is not in the cache of a version');
});

test('a form posted from another site is not kept, and the answer says nothing was handed over', async () => {
  for (const site of ['cross-site', 'same-site']) {
    const worker = loadWorker();
    const answer = await worker.fetchEvent('/share', { method: 'POST', site, formData: async () => sharedForm({ title: ['Example_Shop'], text: ['CHF 245.50'] }) });
    assert.equal(answer.status, 303, site);
    assert.equal(answer.headers.get('location'), `${ORIGIN}/share?shared=none`, site);
    assert.equal(worker.stores.has(SHARE_CACHE), false, site);
  }
  const own = loadWorker();
  const answer = await own.fetchEvent('/share', { method: 'POST', site: 'none', formData: async () => sharedForm({ title: ['x'] }) });
  assert.equal(answer.headers.get('location'), `${ORIGIN}/share?shared=1`, 'a share the system started is kept');
});

test('a share replaces the one before it, takes only a picture or a PDF, and never a file over the size limit', async () => {
  const worker = loadWorker();
  const share = fields => worker.fetchEvent('/share', { method: 'POST', formData: async () => sharedForm(fields) });
  await (await share({ title: ['first'], files: [sharedFile(['a'])] }));
  await (await share({ title: ['second'], files: [sharedFile(['x'], { type: 'text/html', name: 'page.html' }), sharedFile(['pdf'], { type: 'application/pdf', name: 'bill.pdf' })] }));
  const cache = worker.stores.get(SHARE_CACHE);
  const meta = await cache.get(META).json();
  assert.equal(meta.title, 'second');
  assert.deepEqual(meta.file, { name: 'bill.pdf', type: 'application/pdf', size: 3 });
  assert.equal(await cache.get(FILE).text(), 'pdf');
  const big = { size: 26 * 1024 * 1024, type: 'image/png', name: 'big.png' };
  await (await share({ files: [big] }));
  const only = worker.stores.get(SHARE_CACHE);
  assert.equal((await only.get(META).json()).file, null, 'too large: the words are kept, the file is not');
  assert.equal(only.has(FILE), false);
  await (await share({ text: ['x'.repeat(900)] }));
  assert.equal((await worker.stores.get(SHARE_CACHE).get(META).json()).text.length, 500);
});

test('a share the browser or the cache refuses still ends in the redirect, and leaves nothing behind', async () => {
  const unreadable = loadWorker();
  const answer = await (await unreadable.fetchEvent('/share', { method: 'POST', formData: async () => { throw new TypeError('not a form'); } }));
  assert.equal(answer.status, 303);
  assert.equal(unreadable.stores.has(SHARE_CACHE), false);
  const refused = loadWorker({ refused: ['open'] });
  const second = await (await refused.fetchEvent('/share', { method: 'POST', formData: async () => sharedForm({ title: ['x'] }) }));
  assert.equal(second.status, 303);
});

test('only a POST of this site to /share is the worker\'s: a GET, another path, another site and another method are left alone', async () => {
  const worker = loadWorker();
  const form = async () => sharedForm({});
  for (const [path, options] of [
    ['/share/', { method: 'POST' }], ['/h/1/share', { method: 'POST' }], ['/shared', { method: 'POST' }],
    ['/share', { method: 'POST', origin: 'https://other.example.com' }], ['/share', { method: 'PUT' }], ['/api/expenses', { method: 'POST' }],
  ]) {
    assert.equal(await worker.fetchEvent(path, { formData: form, ...options }), undefined, `${options.method} ${path}`);
  }
  assert.equal(worker.stores.has(SHARE_CACHE), false);
  // The redirect that follows the share is an ordinary page load: the network answers it.
  assert.equal(await (await worker.fetchEvent('/share?shared=1', { mode: 'navigate' })).text(), 'from the network');
});

test('a hand-over nobody collected is deleted when the worker starts and when a version takes over, a fresh one is not', async () => {
  const stale = loadWorker();
  const old = await stale.caches.open(SHARE_CACHE);
  await old.put(META, new Response(JSON.stringify({ at: Date.now() - 11 * 60 * 1000, title: '', text: '', file: null })));
  await stale.dispatch('activate', {});
  assert.equal(stale.stores.has(SHARE_CACHE), false);
  const young = loadWorker();
  await (await young.caches.open(SHARE_CACHE)).put(META, new Response(JSON.stringify({ at: Date.now() - 60 * 1000 })));
  await young.dispatch('activate', {});
  assert.equal(young.stores.has(SHARE_CACHE), true);
  const odd = loadWorker();
  await (await odd.caches.open(SHARE_CACHE)).put(META, new Response('not json'));
  await odd.dispatch('activate', {});
  assert.equal(odd.stores.has(SHARE_CACHE), false, 'an entry that cannot be read is dropped');
  const none = loadWorker();
  await (await none.caches.open(SHARE_CACHE)).put(FILE, new Response('x'));
  await none.dispatch('activate', {});
  assert.equal(none.stores.has(SHARE_CACHE), false, 'a file without its description counts as nothing');
});

test('the old versions are cleaned up without touching the hand-over, and the worker\'s names are the ones the page reads', async () => {
  const worker = loadWorker();
  await (await worker.caches.open(SHARE_CACHE)).put(META, new Response(JSON.stringify({ at: Date.now() })));
  await worker.caches.open('hushaut-0.1.0');
  await worker.dispatch('activate', {});
  assert.ok(worker.stores.has(SHARE_CACHE));
  assert.ok(!worker.stores.has('hushaut-0.1.0'));
  const handover = await import('../public/lib/handover.js');
  assert.equal(handover.HANDOVER_CACHE, SHARE_CACHE);
  assert.equal(handover.HANDOVER_META, META);
  assert.equal(handover.HANDOVER_FILE, FILE);
  assert.ok(SOURCE.includes(`const HANDOVER_MAX_AGE_MS = ${handover.HANDOVER_MAX_AGE_MS / 60000} * 60 * 1000;`), 'the same age limit');
  assert.doesNotMatch(SOURCE.slice(SOURCE.indexOf('async function takeShare'), SOURCE.indexOf("self.addEventListener('install'")), /\bfetch\(/, 'a share goes to no server');
});

test('a sweep that read an old description does not delete the hand-over a share wrote meanwhile', async () => {
  const worker = loadWorker();
  // Let the sweep that runs when the worker starts finish before the old entry exists.
  await new Promise(resolve => setTimeout(resolve, 5));
  const old = await worker.caches.open(SHARE_CACHE);
  await old.put(META, new Response(JSON.stringify({ at: Date.now() - 11 * 60 * 1000, title: 'old', text: '', file: null })));
  // The first read of the description waits, as a slow cache does, while a share arrives.
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let gated = false;
  const open = worker.caches.open;
  worker.caches.open = async name => {
    const cache = await open(name);
    if (name !== SHARE_CACHE) return cache;
    return {
      ...cache,
      match: async request => {
        const answer = await cache.match(request);
        if (gated) return answer;
        gated = true;
        await gate;
        return answer;
      },
    };
  };
  const sweeping = worker.dispatch('activate', {});
  // The share starts only once the sweep holds the old description.
  while (!gated) await new Promise(resolve => setTimeout(resolve, 1));
  await new Promise(resolve => setTimeout(resolve, 1));
  const sharing = worker.fetchEvent('/share', { method: 'POST', formData: async () => sharedForm({ title: ['Example_new'] }) });
  // Give the share every chance to finish before the sweep goes on.
  await new Promise(resolve => setTimeout(resolve, 20));
  release();
  await Promise.all([sweeping, sharing]);
  const meta = await worker.stores.get(SHARE_CACHE)?.get(META)?.json();
  assert.equal(meta?.title, 'Example_new', 'the new hand-over survived');
});

// ---------------------------------------------------------------------------
// The shopping list without a connection: the worker keeps the last list page
// of a household and serves it only when the network gives no answer.

const LISTED = `${ORIGIN}/h/1/list`;
const PAGE_HTML = `<!doctype html><link rel="stylesheet" href="${BASE}app.css"><link rel="preload" href="${BASE}fonts/f.woff2" as="font"><script type="module" src="${BASE}frame.js"></script><script type="module" src="${BASE}list.js"></script><script src="https://other.example.com/x.js"></script><script src="/static/9.9.9/evil.js"></script>`;

/** A response with the properties of a real fetch answer, which `new Response` does not have, and which survive `clone()`. */
function answer(body, { type = 'basic', url = '', redirected = false, status = 200, headers = {} } = {}) {
  const make = response => {
    for (const [name, value] of Object.entries({ type, url, redirected })) Object.defineProperty(response, name, { value });
    const clone = response.clone.bind(response);
    response.clone = () => make(clone());
    return response;
  };
  return make(new Response(body, { status, headers }));
}

/** The app's own list page, as the server answers it: HTML and the header with the ids. */
const listPage = (url = LISTED, pairs = '1.5', extra = {}) => answer(PAGE_HTML, { url, headers: { 'content-type': 'text/html; charset=utf-8', 'x-hushaut-memberships': pairs, 'cache-control': 'no-store', 'content-security-policy': "default-src 'self'" }, ...extra });

/** A network that answers the list page and the static files, and can be switched off. */
function shopNetwork({ page = () => listPage(), up = () => true } = {}) {
  return async url => {
    if (!up()) throw new TypeError('offline');
    const { pathname } = new URL(url);
    if (/^\/h\/[0-9]+\/list$/.test(pathname)) return page(url);
    if (pathname === `${BASE}list.js`) return new Response("import { call } from './lib/api.js';\nimport('./never.js');\nexport {};");
    if (pathname === `${BASE}lib/api.js`) return new Response("import { x } from '../outside.js';\nexport {};");
    if (pathname === `${BASE}outside.js`) return new Response('// escapes one folder up but stays under the version');
    return new Response(`file ${pathname}`);
  };
}

const kept = worker => [...(worker.stores.get(`hushaut-${VERSION}`)?.keys() ?? [])];

test('a list page the network answers is passed on as it came and kept, with the files it needs; a copy is never taken from another host or version', async () => {
  const worker = loadWorker({ network: shopNetwork() });
  const first = await worker.fetchEvent('/h/1/list', { mode: 'navigate' });
  const shown = await first;
  assert.equal(await shown.text(), PAGE_HTML, 'the page itself is the network\'s');
  await worker.idle();
  const keys = kept(worker);
  assert.ok(keys.includes(LISTED));
  for (const file of ['app.css', 'fonts/f.woff2', 'frame.js', 'list.js', 'lib/api.js', 'outside.js']) assert.ok(keys.includes(`${ORIGIN}${BASE}${file}`), file);
  assert.ok(!keys.some(k => k.includes('other.example.com') || k.includes('9.9.9') || k.includes('never.js')), 'only files of this version, and no dynamic imports');
  // The kept copy is the answer with every header it had, the policy included.
  const copy = await (await worker.caches.match(LISTED));
  assert.equal(copy.headers.get('content-security-policy'), "default-src 'self'");
  assert.equal(copy.headers.get('cache-control'), 'no-store');
});

test('with no network the kept list page opens, with or without a query; any other page, another household and a list never seen get the offline page', async () => {
  let up = true;
  const worker = loadWorker({ network: shopNetwork({ up: () => up }) });
  await worker.dispatch('install', {});
  await (await worker.fetchEvent('/h/1/list', { mode: 'navigate' }));
  await worker.idle();
  up = false;
  const offline = async path => (await worker.fetchEvent(path, { mode: 'navigate' })).text();
  assert.equal(await offline('/h/1/list'), PAGE_HTML);
  assert.equal(await offline('/h/1/list?removed=3'), PAGE_HTML, 'the undo address shows the kept page without the undo line');
  for (const path of ['/h/2/list', '/h/1/more', '/h/1/list/extra', '/h/1/lists', '/']) assert.equal(await offline(path), `file ${BASE}offline.html`, path);
  // The page that was served from the copy can be read again and again.
  assert.equal(await offline('/h/1/list'), PAGE_HTML);
});

test('a copy is kept only of the app\'s own plain 200: not a redirect, not an error, not a login page answered in place, not another household\'s page, not one with a query', async () => {
  const html = { 'content-type': 'text/html' };
  const cases = {
    'an opaque redirect (the Access login)': () => answer('', { type: 'opaqueredirect' }),
    'a redirected answer': () => listPage(LISTED, '1.5', { redirected: true }),
    'a 404': () => listPage(LISTED, '1.5', { status: 404 }),
    'a 500': () => listPage(LISTED, '1.5', { status: 500 }),
    'a 204': () => answer(null, { status: 204, url: LISTED, headers: { ...html, 'x-hushaut-memberships': '1.5' } }),
    'a login page answered in place, with no header': () => answer('<form>sign in</form>', { url: LISTED, headers: html }),
    'a cors answer': () => listPage(LISTED, '1.5', { type: 'cors' }),
    'an answer from another address': () => listPage('https://login.example.com/h/1/list'),
    'an answer that is not HTML': () => answer('{}', { url: LISTED, headers: { 'content-type': 'application/json', 'x-hushaut-memberships': '1.5' } }),
    'a header for another household': () => listPage(LISTED, '2.5'),
    'a header that is not ids': () => listPage(LISTED, '1.5; drop table'),
    'an empty header': () => listPage(LISTED, ''),
    'a header with a sign-in address in it': () => listPage(LISTED, 'luca@example.com'),
  };
  for (const [name, page] of Object.entries(cases)) {
    const worker = loadWorker({ network: shopNetwork({ page }) });
    await (await worker.fetchEvent('/h/1/list', { mode: 'navigate' }));
    await worker.idle();
    assert.equal(kept(worker).includes(LISTED), false, name);
  }
  const worker = loadWorker({ network: shopNetwork({ page: url => listPage(url) }) });
  await (await worker.fetchEvent('/h/1/list?removed=3', { mode: 'navigate' }));
  await worker.idle();
  assert.equal(kept(worker).includes(LISTED), false, 'the page with the undo line is never the copy');
  assert.equal(kept(worker).some(k => k.includes('/list')), false);
});

test('a redirect, a 401, a 403 and a 404 reach the person as they came, and never the kept copy, even when there is one; a 401 or 403 takes the copy away, a 404 does not', async () => {
  for (const [name, reply] of Object.entries({
    redirect: () => answer('', { type: 'opaqueredirect' }),
    401: () => answer('no', { status: 401 }),
    403: () => answer('no', { status: 403 }),
    404: () => answer('no', { status: 404 }),
    500: () => answer('broken', { status: 500 }),
  })) {
    let page = () => listPage();
    const worker = loadWorker({ network: shopNetwork({ page: url => page(url) }) });
    await (await worker.fetchEvent('/h/1/list', { mode: 'navigate' }));
    await worker.idle();
    page = reply;
    const shown = await worker.fetchEvent('/h/1/list', { mode: 'navigate' });
    const result = await shown;
    assert.notEqual(await result.text?.().catch(() => ''), PAGE_HTML, name);
    await worker.idle();
    // A refusal of this household takes the copy away: the person is not let in any more. A 404 is also a mistyped id, so it keeps everything.
    assert.equal(kept(worker).includes(LISTED), !['401', '403'].includes(name), name);
  }
});

test('a 401 or 403 for one household deletes that household\'s copy and queue record only; a 404 for any list deletes nothing', async () => {
  const OTHER = `${ORIGIN}/h/2/list`;
  const queues = [['/h/1', { member: 5 }], ['/h/2', { member: 8 }]];
  const setup = async () => {
    let page = url => listPage(url, '1.5,2.8');
    const worker = loadWorker({ network: shopNetwork({ page: url => page(url) }) });
    for (const id of [1, 2]) await (await worker.fetchEvent(`/h/${id}/list`, { mode: 'navigate' }));
    await worker.idle();
    // The page's own database: one record per household.
    await new Promise(resolve => {
      const opening = worker.idb.open('hushaut-list-queue', 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore('queues');
      opening.onsuccess = () => {
        const tx = opening.result.transaction('queues', 'readwrite');
        for (const [key, value] of queues) tx.objectStore('queues').put(value, key);
        tx.oncomplete = resolve;
      };
    });
    return { worker, set: next => { page = next; } };
  };
  const records = worker => [...worker.idb.databases.get('hushaut-list-queue').get('queues').keys()];
  for (const status of [401, 403]) {
    const { worker, set } = await setup();
    assert.deepEqual(records(worker), ['/h/1', '/h/2']);
    set(() => answer('no', { status }));
    await worker.fetchEvent('/h/1/list', { mode: 'navigate' });
    await worker.idle();
    assert.equal(kept(worker).includes(LISTED), false, `${status}: the household's copy goes`);
    assert.equal(kept(worker).includes(OTHER), true, `${status}: another household's copy stays`);
    assert.deepEqual(records(worker), ['/h/2'], `${status}: only the household's queue record goes`);
    assert.deepEqual(worker.deleted, [], 'the database itself is never deleted for one household');
  }
  const { worker, set } = await setup();
  set(() => answer('no', { status: 404 }));
  for (const id of [1, 99]) await worker.fetchEvent(`/h/${id}/list`, { mode: 'navigate' });
  await worker.idle();
  assert.deepEqual([kept(worker).includes(LISTED), kept(worker).includes(OTHER), records(worker)], [true, true, ['/h/1', '/h/2']], 'a mistyped household id costs nothing');
  // No database yet: the worker makes the same empty one the page would, and the delete is a no-op.
  const fresh = loadWorker({ network: shopNetwork({ page: () => answer('no', { status: 403 }) }) });
  await fresh.fetchEvent('/h/3/list', { mode: 'navigate' });
  await fresh.idle();
  assert.deepEqual(records(fresh), []);
});

test('a gateway that says the app is down (502, 503, 504) shows the kept list page, and another error does not', async () => {
  let page = () => listPage();
  const worker = loadWorker({ network: shopNetwork({ page: url => page(url) }) });
  await (await worker.fetchEvent('/h/1/list', { mode: 'navigate' }));
  await worker.idle();
  for (const status of [502, 503, 504]) {
    page = () => answer('bad gateway', { status });
    assert.equal(await (await worker.fetchEvent('/h/1/list', { mode: 'navigate' })).text(), PAGE_HTML, String(status));
  }
  page = () => answer('boom', { status: 500 });
  assert.equal(await (await worker.fetchEvent('/h/1/list', { mode: 'navigate' })).text(), 'boom');
  const bare = loadWorker({ network: shopNetwork({ page: () => answer('bad gateway', { status: 502 }) }) });
  assert.equal(await (await bare.fetchEvent('/h/1/list', { mode: 'navigate' })).text(), 'bad gateway', 'nothing kept, so the gateway answer stands');
});

test('the network always wins: a newer page replaces the kept one, and what is served is what the network answered', async () => {
  let text = 'first';
  const worker = loadWorker({ network: shopNetwork({ page: url => answer(text, { url, headers: { 'content-type': 'text/html', 'x-hushaut-memberships': '1.5' } }) }) });
  assert.equal(await (await worker.fetchEvent('/h/1/list', { mode: 'navigate' })).text(), 'first');
  await worker.idle();
  text = 'second';
  assert.equal(await (await worker.fetchEvent('/h/1/list', { mode: 'navigate' })).text(), 'second');
  await worker.idle();
  assert.equal(await (await worker.caches.match(LISTED)).text(), 'second');
});

test('a copy of another person is deleted by the next page of the app the signed-in person gets: another member, another household, a household they left', async () => {
  const answerWith = pairs => async url => (/\/list$/.test(url) ? listPage(url, '1.5,2.8') : answer('page', { url, headers: { 'content-type': 'text/html', 'x-hushaut-memberships': pairs } }));
  const reload = async pairs => {
    const w = loadWorker({ network: answerWith(pairs) });
    const store = new Map();
    for (const url of [LISTED, `${ORIGIN}/h/2/list`]) store.set(url, listPage(url, '1.5,2.8'));
    w.stores.set(`hushaut-${VERSION}`, store);
    await (await w.fetchEvent('/h/2/more', { mode: 'navigate' }));
    await w.idle();
    return kept(w).filter(k => k.endsWith('/list')).sort();
  };
  assert.deepEqual(await reload('1.5,2.8'), [LISTED, `${ORIGIN}/h/2/list`], 'same person');
  assert.deepEqual(await reload('2.8'), [`${ORIGIN}/h/2/list`], 'a person who is not in household 1 (another person, or one who left)');
  assert.deepEqual(await reload('1.6,2.8'), [`${ORIGIN}/h/2/list`], 'another member of household 1 on the same device');
  assert.deepEqual(await reload('9.9'), [], 'a person of no household we kept');
});

test('signing out deletes the kept lists and the queue of unsent changes, and leaves the request to Access', async () => {
  const worker = loadWorker({ network: shopNetwork() });
  await worker.dispatch('install', {});
  await (await worker.fetchEvent('/h/1/list', { mode: 'navigate' }));
  await worker.idle();
  assert.ok(kept(worker).includes(LISTED));
  const reply = await worker.fetchEvent('/cdn-cgi/access/logout', { mode: 'navigate' });
  assert.equal(reply, undefined, 'the worker does not answer it: the request goes to the edge');
  await worker.idle();
  assert.equal(kept(worker).includes(LISTED), false);
  assert.ok(kept(worker).includes(`${ORIGIN}${BASE}app.css`), 'static files are no personal data and stay');
  assert.deepEqual(worker.deleted, ['hushaut-list-queue']);
  // With the page deleted, a page load with no network is the offline page again.
  const down = loadWorker({ network: async () => { throw new TypeError('offline'); } });
  assert.equal((await (await down.fetchEvent('/h/1/list', { mode: 'navigate' }))).type, 'error');
});

test('a cache the browser refuses costs no page: the network answer still goes out, and offline is the plain offline page', async () => {
  const worker = loadWorker({ refused: ['open', 'match', 'put'], network: shopNetwork() });
  assert.equal(await (await worker.fetchEvent('/h/1/list', { mode: 'navigate' })).text(), PAGE_HTML);
  await worker.idle();
  const dead = loadWorker({ refused: ['open'], network: async () => { throw new TypeError('offline'); } });
  assert.equal((await (await dead.fetchEvent('/h/1/list', { mode: 'navigate' }))).type, 'error');
});

test('Background Sync wakes every open page to send its queue, fails when no page is open so the browser tries again, and ignores other tags', async () => {
  const worker = loadWorker({ pages: ['a', 'b'] });
  await worker.dispatch('sync', { tag: 'hushaut-list-sync' });
  assert.deepEqual(JSON.parse(JSON.stringify(worker.posted.map(p => p.message))), [{ type: 'hushaut-flush' }, { type: 'hushaut-flush' }]);
  const none = loadWorker();
  await assert.rejects(() => none.dispatch('sync', { tag: 'hushaut-list-sync' }), /no page is open/);
  await none.dispatch('sync', { tag: 'something-else' });
  assert.deepEqual(none.posted, []);
});

test('the worker file touches no header of what it serves: it never builds a Response from a kept page or sets a header', () => {
  const listing = SOURCE.slice(SOURCE.indexOf('/** The address the list page of a household is kept under'));
  assert.doesNotMatch(listing, /new Response\(/, 'a kept page is returned as it was stored');
  assert.doesNotMatch(listing, /headers\.(?:set|append|delete)|new Headers/);
  // Only the ids go into a decision, and no address or name is read off a page.
  assert.doesNotMatch(listing, /document|localStorage|email|cookie/i);
});

// ---------------------------------------------------------------------------
// A page answer that is still being learned from when the person's state moves on.

/** A list page whose copy reads its body only once `gate` opens: the worker is then paused between the check and the write. */
function slowListPage(gate, pairs = '1.5') {
  const page = listPage(LISTED, pairs);
  const clone = page.clone;
  page.clone = () => {
    const copy = clone();
    const again = copy.clone;
    copy.clone = () => {
      const body = again();
      const text = body.text.bind(body);
      body.text = async () => { await gate; return text(); };
      return body;
    };
    return copy;
  };
  return page;
}

const pauseFor = ms => new Promise(resolve => setTimeout(resolve, ms));

test('a list page still being learned from when sign-out starts is not written afterwards, so another person never gets it', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const worker = loadWorker({ network: shopNetwork({ page: () => slowListPage(gate) }) });
  await (await worker.fetchEvent('/h/1/list', { mode: 'navigate' }));
  await pauseFor(10);
  assert.equal(await worker.fetchEvent('/cdn-cgi/access/logout', { mode: 'navigate' }), undefined);
  release();
  await worker.idle();
  assert.equal(kept(worker).includes(LISTED), false, 'the copy of the signed-out person did not come back');
  const down = loadWorker({ network: async () => { throw new TypeError('offline'); } });
  down.stores.set(`hushaut-${VERSION}`, new Map());
  assert.equal((await (await down.fetchEvent('/h/1/list', { mode: 'navigate' }))).type, 'error');
});

test('an older page answer cannot bring back a copy that a newer answer has taken away', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const network = async url => {
    if (url.endsWith('/h/1/list')) return slowListPage(gate, '1.5,2.8');
    return answer('page', { url, headers: { 'content-type': 'text/html', 'x-hushaut-memberships': '2.8' } });
  };
  const worker = loadWorker({ network });
  await (await worker.fetchEvent('/h/1/list', { mode: 'navigate' }));
  await pauseFor(10);
  // The person left household 1: the newer answer names household 2 only, and the older one (which still names 1.5) is overtaken.
  await (await worker.fetchEvent('/h/2/more', { mode: 'navigate' }));
  release();
  await worker.idle();
  assert.equal(kept(worker).includes(LISTED), false);
});

test('an older answer for a household the person still has is kept: only a state that dropped it makes an answer stale', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const network = async url => (url.endsWith('/h/1/list') ? slowListPage(gate, '1.5,2.8') : answer('page', { url, headers: { 'content-type': 'text/html', 'x-hushaut-memberships': '1.5,2.8' } }));
  const worker = loadWorker({ network });
  await (await worker.fetchEvent('/h/1/list', { mode: 'navigate' }));
  await pauseFor(10);
  await (await worker.fetchEvent('/h/2/more', { mode: 'navigate' }));
  release();
  await worker.idle();
  assert.ok(kept(worker).includes(LISTED));
});

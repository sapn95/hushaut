import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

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
function loadWorker({ network = async () => new Response('from the network'), version = VERSION, refused = [] } = {}) {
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
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting: () => { fetched.push('skipWaiting'); },
    clients: { claim: async () => { fetched.push('claim'); } },
  };
  const tracked = async request => {
    fetched.push(typeof request === 'string' ? request : request.url);
    return network(typeof request === 'string' ? request : request.url);
  };
  runInNewContext(`const VERSION = ${JSON.stringify(version)};\n${SOURCE}`, { self, caches, fetch: tracked, Response, URL, Date });

  /** Fires an event; resolves with what the worker answered, or `undefined` when it did not respond. */
  const dispatch = async (type, event) => {
    let answer;
    const waits = [];
    listeners[type]({ ...event, respondWith: p => { answer = p; }, waitUntil: p => { waits.push(p); } });
    await Promise.all(waits);
    return answer === undefined ? undefined : answer;
  };
  const fetchEvent = (path, { method = 'GET', mode = 'no-cors', origin = ORIGIN, formData, site } = {}) => dispatch('fetch', { request: { method, mode, url: `${origin}${path}`, formData, headers: { get: name => (name === 'sec-fetch-site' ? site ?? null : null) } } });
  return { stores, fetched, dispatch, fetchEvent, caches };
}

test('install keeps the offline page and the stylesheet under this version, and takes over at once', async () => {
  const worker = loadWorker();
  await worker.dispatch('install', {});
  assert.deepEqual([...worker.stores.keys()], [`hushaut-${VERSION}`]);
  assert.deepEqual([...worker.stores.get(`hushaut-${VERSION}`).keys()], [OFFLINE, `${ORIGIN}${BASE}app.css`]);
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
  assert.deepEqual([...worker.stores.get('hushaut-a+b/c').keys()], [`${ORIGIN}/static/a%2Bb%2Fc/offline.html`, `${ORIGIN}/static/a%2Bb%2Fc/app.css`]);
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

test('the worker file never answers a page load from the cache: its only cache lookup for one is the offline page', () => {
  const navigate = SOURCE.slice(SOURCE.indexOf("request.mode === 'navigate'"), SOURCE.indexOf('if (url.pathname.startsWith(BASE))'));
  assert.match(navigate, /caches\.match\(OFFLINE\)/);
  assert.equal([...navigate.matchAll(/caches\.match\(/g)].length, 1);
  assert.doesNotMatch(navigate, /match\(request\)/);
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

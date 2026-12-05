// The three scripts the pages load (public/install.js, welcome.js, home.js),
// run in a node:vm context with a fake document, fetch, navigator and
// location, the way sw.test.mjs runs the service worker. No browser is
// involved, so what is checked is the script's own logic: what it sends, and
// what it does with the answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(join(import.meta.dirname, '..', 'public', name), 'utf8');

/** An element with the few members the scripts touch. */
function element(extra = {}) {
  const listeners = {};
  return { listeners, textContent: '', children: [], addEventListener: (type, fn) => { listeners[type] = fn; }, append(child) { this.children.push(child); }, ...extra };
}

/**
 * Runs `source` as a page script. The import of install.js is replaced by a
 * spy, and `export` is dropped so that install.js itself can be run as well.
 */
function run(source, globals) {
  const calls = { registered: 0 };
  const code = source.replace(/^import .*$/m, '').replace(/^export /m, '');
  runInNewContext(code, { registerServiceWorker: () => { calls.registered += 1; }, ...globals });
  return calls;
}

/** Objects made inside the vm have another realm's prototypes; deepEqual compares plain copies. */
const plain = value => JSON.parse(JSON.stringify(value));

/** Rejects when `promise` has not settled after five seconds, so a missing reload fails the test instead of hanging it. */
function within(promise, what) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} did not happen within 5 s`)), 5000); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

/** A tick for the promises the script has not awaited itself. */
const settle = () => new Promise(resolve => setImmediate(resolve));

/** The welcome page's world: the form, the status line, fetch, location. */
function welcome({ answer }) {
  const fields = { name: { value: 'Luca' }, short: { value: 'lu' }, language: { value: 'de' } };
  const form = element({ ...fields, dataset: { expired: 'Session expired.', reload: 'Reload', network: 'No connection.' } });
  const status = element({ textContent: 'old text' });
  const sent = [];
  const location = { assigned: [], assign(url) { this.assigned.push(url); } };
  const elements = { welcome: form, status };
  const calls = run(read('welcome.js'), {
    document: { getElementById: id => elements[id], createElement: () => ({ href: 'x', textContent: '' }) },
    fetch: async (url, options) => { sent.push([url, options]); return answer(); },
    location,
  });
  const submit = async () => {
    let prevented = false;
    await form.listeners.submit({ preventDefault: () => { prevented = true; } });
    return prevented;
  };
  return { calls, form, status, sent, location, submit };
}

test('install.js registers /sw.js with the root scope, and does nothing without service workers or when refused', async () => {
  const registered = [];
  const withWorker = { serviceWorker: { register: (...args) => { registered.push(args); return Promise.resolve(); } } };
  const context = navigator => {
    const ctx = { navigator };
    runInNewContext(`${read('install.js').replace(/^export /m, '')}\nregisterServiceWorker();`, ctx);
  };
  context(withWorker);
  assert.deepEqual(plain(registered), [['/sw.js', { scope: '/' }]]);
  context({});
  assert.equal(registered.length, 1, 'no serviceWorker in navigator: nothing to register');
  context({ serviceWorker: { register: () => Promise.reject(new Error('refused')) } });
  await settle();
});

test('welcome.js sends the three fields as JSON with the headers Access needs, then goes to the home page on 201', async () => {
  const page = welcome({ answer: () => ({ status: 201 }) });
  assert.equal(page.calls.registered, 1, 'the service worker is registered');
  assert.equal(await page.submit(), true, 'the browser\'s own submit is stopped');
  assert.equal(page.sent.length, 1);
  const [url, options] = page.sent[0];
  assert.equal(url, '/api/members');
  assert.equal(options.method, 'POST');
  assert.equal(options.credentials, 'same-origin');
  assert.deepEqual(plain(options.headers), { 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' });
  assert.deepEqual(JSON.parse(options.body), { name: 'Luca', short: 'lu', language: 'de' });
  assert.deepEqual(page.location.assigned, ['/']);
  assert.equal(page.status.textContent, '', 'the old message is cleared');
});

test('welcome.js on 401 says the session expired and offers a reload link, and stays on the page', async () => {
  const page = welcome({ answer: () => ({ status: 401 }) });
  await page.submit();
  assert.equal(page.status.textContent, 'Session expired. ');
  assert.equal(page.status.children.length, 1);
  assert.equal(page.status.children[0].href, '', 'an empty href reloads the current page');
  assert.equal(page.status.children[0].textContent, 'Reload');
  assert.deepEqual(page.location.assigned, []);
});

test('welcome.js shows the server\'s own error text, and the network text when there is none or the call fails', async () => {
  const withError = welcome({ answer: () => ({ status: 400, json: async () => ({ error: 'The short code must be 2 or 3 letters.' }) }) });
  await withError.submit();
  assert.equal(withError.status.textContent, 'The short code must be 2 or 3 letters.');
  assert.deepEqual(withError.location.assigned, []);

  const noText = welcome({ answer: () => ({ status: 500, json: async () => ({}) }) });
  await noText.submit();
  assert.equal(noText.status.textContent, 'No connection.');

  const notJson = welcome({ answer: () => ({ status: 502, json: async () => { throw new SyntaxError('x'); } }) });
  await notJson.submit();
  assert.equal(notJson.status.textContent, 'No connection.');

  const offline = welcome({ answer: () => { throw new TypeError('network'); } });
  await offline.submit();
  assert.equal(offline.status.textContent, 'No connection.');
  assert.deepEqual(offline.location.assigned, []);
});

test('welcome.js goes to the home page when the member exists already, as after an answer that got lost', async () => {
  const exists = welcome({ answer: () => ({ status: 409, json: async () => ({ error: 'You are registered already.', field: 'email' }) }) });
  await exists.submit();
  assert.deepEqual(exists.location.assigned, ['/']);
  assert.equal(exists.status.textContent, '', 'no error is shown on the way');

  const shortTaken = welcome({ answer: () => ({ status: 409, json: async () => ({ error: 'This short code is taken.', field: 'short' }) }) });
  await shortTaken.submit();
  assert.equal(shortTaken.status.textContent, 'This short code is taken.');
  assert.deepEqual(shortTaken.location.assigned, [], 'a taken short code stays on the form');

  const invalid = welcome({ answer: () => ({ status: 400, json: async () => ({ error: 'Not valid.', field: 'email' }) }) });
  await invalid.submit();
  assert.equal(invalid.status.textContent, 'Not valid.');
  assert.deepEqual(invalid.location.assigned, [], 'only a conflict says that the member exists');
});

/**
 * The home page's world: the reset button, registrations, caches, location.
 * `refused` names the steps the browser rejects: 'registrations',
 * 'unregister', 'keys', 'delete'.
 */
function home({ registrations, cacheNames, serviceWorker = true, cacheStorage = true, refused = [] }) {
  const events = [];
  const button = element();
  let reloaded;
  const done = new Promise(resolve => { reloaded = resolve; });
  const refuse = step => { if (refused.includes(step)) throw new Error(`the browser refused ${step}`); };
  const caches = {
    keys: async () => { refuse('keys'); return cacheNames; },
    delete: async name => { refuse('delete'); events.push(`delete ${name}`); return true; },
  };
  const getRegistrations = async () => {
    refuse('registrations');
    return registrations.map(name => ({ unregister: async () => { refuse('unregister'); events.push(`unregister ${name}`); } }));
  };
  const calls = run(read('home.js'), {
    document: { getElementById: id => (id === 'reset' ? button : null) },
    navigator: serviceWorker ? { serviceWorker: { getRegistrations } } : {},
    window: cacheStorage ? { caches } : {},
    ...(cacheStorage ? { caches } : {}),
    location: { reload: () => { events.push('reload'); reloaded(); } },
  });
  return { calls, events, click: () => button.listeners.click(), done };
}

test('the reset button unregisters every worker, deletes every cache, and only then reloads', async () => {
  const page = home({ registrations: ['one', 'two'], cacheNames: ['a', 'b', 'c'] });
  assert.equal(page.calls.registered, 1);
  page.click();
  await within(page.done, 'the reload');
  assert.equal(page.events.at(-1), 'reload', 'reload comes last');
  assert.deepEqual([...page.events.slice(0, -1)].sort(), ['delete a', 'delete b', 'delete c', 'unregister one', 'unregister two']);
  assert.equal(page.events.filter(e => e === 'reload').length, 1);
});

test('the reset button still reloads in a browser without service workers or cache storage', async () => {
  const page = home({ registrations: [], cacheNames: [], serviceWorker: false, cacheStorage: false });
  page.click();
  await within(page.done, 'the reload');
  assert.deepEqual(page.events, ['reload']);
});

test('the reset button reloads even when the browser refuses a step, and still does the steps it can', async () => {
  const cases = [
    [['keys'], ['unregister one', 'reload']],
    [['delete'], ['unregister one', 'reload']],
    [['registrations'], ['delete a', 'reload']],
    [['unregister'], ['delete a', 'reload']],
    [['registrations', 'keys'], ['reload']],
  ];
  for (const [refused, expected] of cases) {
    const page = home({ registrations: ['one'], cacheNames: ['a'], refused });
    page.click();
    await within(page.done, `the reload with ${refused.join(' and ')} refused`);
    assert.deepEqual(page.events, expected, `${refused.join(' and ')} refused`);
  }
});

test('home.js does not fail on a page without the button', () => {
  const calls = run(read('home.js'), { document: { getElementById: () => null }, navigator: {}, window: {}, location: {} });
  assert.equal(calls.registered, 1);
});

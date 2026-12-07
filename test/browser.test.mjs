// The scripts the pages load (public/install.js, frame.js, welcome.js,
// more.js), run in a node:vm context with a fake document, fetch, navigator
// and location, the way sw.test.mjs runs the service worker. api.js and
// form.js have tests of their own (lib.test.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { element, fakeForm, plain, run, settle, source } from './fixtures/dom.mjs';

/** Rejects when `promise` has not settled after five seconds, so a missing reload fails the test instead of hanging it. */
function within(promise, what) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} did not happen within 5 s`)), 5000); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

/** The welcome page's world: the form, fetch, location. */
function welcome({ answer }) {
  const page = fakeForm({ names: ['name', 'short', 'language'], values: { name: 'Luca', short: 'lu', language: 'de' } });
  const sent = [];
  const location = { assigned: [], assign(url) { this.assigned.push(url); } };
  const calls = run(['lib/api.js', 'lib/form.js', 'people.js', 'welcome.js'], {
    document: page.document,
    fetch: async (url, options) => { sent.push([url, options]); return answer(); },
    location,
  });
  const fire = async () => {
    let prevented = false;
    await page.form.listeners.submit({ preventDefault: () => { prevented = true; } });
    return prevented;
  };
  return { calls, ...page, sent, location, fire };
}

test('install.js registers /sw.js with the root scope, and does nothing without service workers or when refused', async () => {
  const registered = [];
  const withWorker = { serviceWorker: { register: (...args) => { registered.push(args); return Promise.resolve(); } } };
  const context = navigator => {
    runInNewContext(`${source('install.js')}\nregisterServiceWorker();`, { navigator });
  };
  context(withWorker);
  assert.deepEqual(plain(registered), [['/sw.js', { scope: '/' }]]);
  context({});
  assert.equal(registered.length, 1, 'no serviceWorker in navigator: nothing to register');
  context({ serviceWorker: { register: () => Promise.reject(new Error('refused')) } });
  await settle();
});

test('welcome.js sends the three fields as JSON with the headers Access needs, then goes to the home page on 201', async () => {
  const page = welcome({ answer: () => ({ status: 201, json: async () => ({}) }) });
  assert.equal(page.calls.registered, 1, 'the service worker is registered');
  assert.equal(await page.fire(), true, 'the browser\'s own submit is stopped');
  assert.equal(page.sent.length, 1);
  const [url, options] = page.sent[0];
  assert.equal(url, '/api/members');
  assert.equal(options.method, 'POST');
  assert.equal(options.credentials, 'same-origin');
  assert.deepEqual(plain(options.headers), { 'x-requested-with': 'XMLHttpRequest', 'content-type': 'application/json' });
  assert.deepEqual(JSON.parse(options.body), { name: 'Luca', short: 'lu', language: 'de' });
  assert.deepEqual(page.location.assigned, ['/']);
  assert.equal(page.submit.disabled, false, 'the button is free again');
});

test('welcome.js on 401 says the session expired and offers a reload link, and stays on the page', async () => {
  const page = welcome({ answer: () => ({ status: 401, json: async () => ({}) }) });
  await page.fire();
  assert.equal(page.banner.textContent, 'Session expired.');
  assert.equal(page.banner.hidden, false);
  assert.equal(page.banner.children.length, 2, 'a space and the link');
  assert.equal(page.banner.children[1].href, '', 'an empty href reloads the current page');
  assert.equal(page.banner.children[1].textContent, 'Reload');
  assert.deepEqual(page.location.assigned, []);
});

test('welcome.js puts the server\'s text under the field it names, and the network text when there is none or the call fails', async () => {
  const withError = welcome({ answer: () => ({ status: 400, json: async () => ({ error: 'The short code must be 2 or 3 letters.', field: 'short' }) }) });
  await withError.fire();
  assert.equal(withError.slots['short-error'].textContent, 'The short code must be 2 or 3 letters.');
  assert.equal(withError.slots['short-error'].hidden, false);
  assert.equal(withError.fields.short.attributes['aria-invalid'], 'true');
  assert.deepEqual(withError.location.assigned, []);

  const noText = welcome({ answer: () => ({ status: 500, json: async () => ({}) }) });
  await noText.fire();
  assert.equal(noText.banner.textContent, 'Server error.');

  const notJson = welcome({ answer: () => ({ status: 502, json: async () => { throw new SyntaxError('x'); } }) });
  await notJson.fire();
  assert.equal(notJson.banner.textContent, 'Server error.');

  const offline = welcome({ answer: () => { throw new TypeError('network'); } });
  await offline.fire();
  assert.equal(offline.banner.textContent, 'No connection.');
  assert.deepEqual(offline.location.assigned, []);
});

test('welcome.js goes to the home page when the member exists already, as after an answer that got lost', async () => {
  const exists = welcome({ answer: () => ({ status: 409, json: async () => ({ error: 'You are registered already.', field: 'email' }) }) });
  await exists.fire();
  assert.deepEqual(exists.location.assigned, ['/']);
  assert.equal(exists.banner.hidden, true, 'no error is shown on the way');

  const shortTaken = welcome({ answer: () => ({ status: 409, json: async () => ({ error: 'This short code is taken.', field: 'short' }) }) });
  await shortTaken.fire();
  assert.equal(shortTaken.slots['short-error'].textContent, 'This short code is taken.');
  assert.deepEqual(shortTaken.location.assigned, [], 'a taken short code stays on the form');

  const invalid = welcome({ answer: () => ({ status: 400, json: async () => ({ error: 'Not valid.', field: 'email' }) }) });
  await invalid.fire();
  assert.equal(invalid.banner.textContent, 'Not valid.', 'a field the form does not have goes to the banner');
  assert.deepEqual(invalid.location.assigned, [], 'only a conflict says that the member exists');
});

test('frame.js registers the service worker, and nothing else', () => {
  assert.equal(run(['frame.js'], {}).registered, 1);
});

/**
 * The more page's world: the reset button, registrations, caches, location.
 * `refused` names the steps the browser rejects: 'registrations',
 * 'unregister', 'keys', 'delete'.
 */
function morePage({ registrations, cacheNames, serviceWorker = true, cacheStorage = true, refused = [] }) {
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
  const calls = run(['more.js'], {
    document: { getElementById: id => (id === 'reset' ? button : null) },
    navigator: serviceWorker ? { serviceWorker: { getRegistrations } } : {},
    window: cacheStorage ? { caches } : {},
    ...(cacheStorage ? { caches } : {}),
    location: { reload: () => { events.push('reload'); reloaded(); } },
  });
  return { calls, events, click: () => button.listeners.click(), done };
}

test('the reset button unregisters every worker, deletes every cache, and only then reloads', async () => {
  const page = morePage({ registrations: ['one', 'two'], cacheNames: ['a', 'b', 'c'] });
  page.click();
  await within(page.done, 'the reload');
  assert.equal(page.events.at(-1), 'reload', 'reload comes last');
  assert.deepEqual([...page.events.slice(0, -1)].sort(), ['delete a', 'delete b', 'delete c', 'unregister one', 'unregister two']);
  assert.equal(page.events.filter(e => e === 'reload').length, 1);
});

test('the reset button still reloads in a browser without service workers or cache storage', async () => {
  const page = morePage({ registrations: [], cacheNames: [], serviceWorker: false, cacheStorage: false });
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
    const page = morePage({ registrations: ['one'], cacheNames: ['a'], refused });
    page.click();
    await within(page.done, `the reload with ${refused.join(' and ')} refused`);
    assert.deepEqual(page.events, expected, `${refused.join(' and ')} refused`);
  }
});

test('more.js does not fail on a page without the button', () => {
  run(['more.js'], { document: { getElementById: () => null }, navigator: {}, window: {}, location: {} });
});

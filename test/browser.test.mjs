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

/** The page that starts a household: the form, fetch, location. */
function welcome({ answer }) {
  const page = fakeForm({ names: ['household', 'name', 'short', 'language'], values: { household: 'Example_Home', name: 'Luca', short: 'lu', language: 'de' } });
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

test('welcome.js sends the four fields as JSON with the headers Access needs, then goes to the new household on 201', async () => {
  const page = welcome({ answer: () => ({ status: 201, json: async () => ({ household: 7 }) }) });
  assert.equal(page.calls.registered, 1, 'the service worker is registered');
  assert.equal(await page.fire(), true, 'the browser\'s own submit is stopped');
  assert.equal(page.sent.length, 1);
  const [url, options] = page.sent[0];
  assert.equal(url, '/api/households', 'a call that belongs to no household has no prefix');
  assert.equal(options.method, 'POST');
  assert.equal(options.credentials, 'same-origin');
  assert.deepEqual(plain(options.headers), { 'x-requested-with': 'XMLHttpRequest', 'content-type': 'application/json' });
  assert.deepEqual(JSON.parse(options.body), { household: 'Example_Home', name: 'Luca', short: 'lu', language: 'de' });
  assert.deepEqual(page.location.assigned, ['/h/7/']);
  assert.equal(page.submit.disabled, false, 'the button is free again');
});

test('welcome.js goes to the root, which chooses, when the answer names no household', async () => {
  for (const data of [{}, { household: 'x' }, { household: 0 }, { household: 1.5 }, null]) {
    const page = welcome({ answer: () => ({ status: 201, json: async () => data }) });
    await page.fire();
    assert.deepEqual(page.location.assigned, ['/'], JSON.stringify(data));
  }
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

test('welcome.js stays on the form for every refusal, and shows a field it does not have in the banner', async () => {
  const refusals = [
    [403, { error: 'No.' }, 'banner'],
    [400, { error: 'Give the household a name of 1 to 40 characters.', field: 'household' }, 'household-error'],
    [409, { error: 'This short code is taken.', field: 'short' }, 'short-error'],
    [400, { error: 'Not valid.', field: 'email' }, 'banner'],
  ];
  for (const [status, data, where] of refusals) {
    const page = welcome({ answer: () => ({ status, json: async () => data }) });
    await page.fire();
    assert.equal((where === 'banner' ? page.banner : page.slots[where]).textContent, data.error, `${status} ${where}`);
    assert.deepEqual(page.location.assigned, [], `${status}: no way on`);
  }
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
    document: { getElementById: id => (id === 'reset' ? button : null), querySelector: () => null },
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
  run(['more.js'], { document: { getElementById: () => null, querySelector: () => null }, navigator: {}, window: {}, location: {} });
});

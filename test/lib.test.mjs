// public/lib/api.js and public/lib/form.js, run in a node:vm context with a
// fake fetch, fake timers and a fake form (see fixtures/dom.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeForm, plain, run } from './fixtures/dom.mjs';

/** Timers the test fires by hand: `fire()` runs the one that is pending. */
function timers() {
  const state = { pending: [], cleared: 0, delays: [] };
  return {
    state,
    setTimeout: (fn, delay) => { state.pending.push(fn); state.delays.push(delay); return state.pending.length; },
    clearTimeout: () => { state.cleared += 1; },
    fire: () => state.pending.shift()(),
  };
}

/** api.js with a fetch that `answer(url, options)` decides. */
function api(answer, clock = timers()) {
  const sent = [];
  const { context } = run(['lib/api.js'], {
    fetch: (url, options) => { sent.push([url, options]); return answer(url, options); },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
  });
  return { call: context.call, sent, clock };
}

const reply = (status, data) => ({ status, json: async () => { if (data === undefined) throw new SyntaxError('not json'); return data; } });

test('call sends JSON with the header Access needs, and returns the status and the data', async () => {
  const { call, sent, clock } = api(async () => reply(201, { id: 7 }));
  const result = await call('POST', '/api/things', { a: 1 });
  assert.deepEqual(plain(result), { status: 201, data: { id: 7 } });
  const [url, options] = sent[0];
  assert.equal(url, '/api/things');
  assert.equal(options.method, 'POST');
  assert.equal(options.credentials, 'same-origin');
  assert.deepEqual(plain(options.headers), { 'x-requested-with': 'XMLHttpRequest', 'content-type': 'application/json' });
  assert.equal(options.body, '{"a":1}');
  assert.ok(options.signal, 'a signal, for the timeout');
  assert.equal(clock.state.cleared, 1, 'the timer is gone once the answer is in');
});

/** api.js on a page whose body names `base`, with a location that records where the page goes. */
function onPage(base) {
  const sent = [];
  const assigned = [];
  const { context } = run(['lib/api.js'], {
    document: { body: { dataset: base === undefined ? {} : { base } } },
    fetch: async (url, options) => { sent.push([url, options]); return reply(200, {}); },
    location: { assign: url => assigned.push(url) },
    setTimeout: () => 1,
    clearTimeout: () => {},
  });
  return { context, sent, assigned };
}

test('a page of a household sends every call and every move under its prefix', async () => {
  const page = onPage('/h/2');
  await page.context.call('POST', '/api/expenses', {});
  await page.context.call('GET', '/export/hushaut.json');
  assert.deepEqual(page.sent.map(([url]) => url), ['/h/2/api/expenses', '/h/2/export/hushaut.json']);
  page.context.go('/expenses?saved=1');
  page.context.go('/');
  assert.deepEqual(page.assigned, ['/h/2/expenses?saved=1', '/h/2/']);
});

test('a path that names a household is not prefixed twice, and a call that belongs to no household has none', async () => {
  const page = onPage('/h/2');
  await page.context.call('GET', '/h/3/api/x');
  await page.context.call('POST', '/api/households', {});
  assert.deepEqual(page.sent.map(([url]) => url), ['/h/3/api/x', '/api/households']);
  page.context.go('/h/3/expenses');
  page.context.go('/h/2/expenses/5');
  assert.deepEqual(page.assigned, ['/h/3/expenses', '/h/2/expenses/5'], 'the server writes full addresses in data attributes, and they stay as written');
  // Only `/h/` and a digit is a household: a path of another name is still prefixed.
  page.context.go('/help');
  assert.equal(page.assigned.at(-1), '/h/2/help');
});

test('a page without a household (the welcome page, an error page) has no prefix', async () => {
  for (const base of [undefined, '']) {
    const page = onPage(base);
    await page.context.call('POST', '/api/households', {});
    await page.context.call('GET', '/api/x');
    page.context.go('/switch');
    assert.deepEqual(page.sent.map(([url]) => url), ['/api/households', '/api/x']);
    assert.deepEqual(page.assigned, ['/switch']);
  }
  // A document without a body, as a script under test may have, is a page without a household too.
  const { context } = run(['lib/api.js'], { document: {}, fetch: async () => reply(200, {}), setTimeout: () => 1, clearTimeout: () => {} });
  assert.equal(context.baseOf(), '');
  assert.equal(context.withBase('/x'), '/x');
});

test('call sends an empty object for a write without a body, and no body and no content type for a read', async () => {
  const { call, sent } = api(async () => reply(200, {}));
  await call('POST', '/api/x');
  assert.equal(sent[0][1].body, '{}');
  await call('GET', '/api/x');
  assert.equal(sent[1][1].body, undefined);
  assert.deepEqual(plain(sent[1][1].headers), { 'x-requested-with': 'XMLHttpRequest' });
});

test('call returns a 401 as it is, so the page can show the session notice, and null data for an answer that is not JSON', async () => {
  assert.deepEqual(plain(await api(async () => reply(401, { error: 'x' })).call('GET', '/api/x')), { status: 401, data: { error: 'x' } });
  assert.deepEqual(plain(await api(async () => reply(502)).call('GET', '/api/x')), { status: 502, data: null });
});

test('call gives status 0 and no timeout flag when there is no network', async () => {
  const result = await api(async () => { throw new TypeError('network'); }).call('GET', '/api/x');
  assert.deepEqual(plain(result), { status: 0, data: null });
});

test('call gives up after 15 seconds and says so', async () => {
  const clock = timers();
  const { call } = api((url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new Error('aborted')));
  }), clock);
  const pending = call('POST', '/api/x', {});
  assert.deepEqual(clock.state.delays, [15000]);
  clock.fire();
  assert.deepEqual(plain(await pending), { status: 0, data: null, timeout: true });
  assert.equal(clock.state.cleared, 1);
});

/** form.js and api.js together, with a fake form; `answer` is the server. */
function formPage({ answer, ...options } = {}) {
  const page = fakeForm(options);
  const sent = [];
  const { context } = run(['lib/api.js', 'lib/form.js'], {
    document: page.document,
    fetch: (url, init) => { sent.push([url, init]); return answer(url, init); },
    crypto: { randomUUID: (() => { let n = 0; return () => `00000000-0000-4000-8000-00000000000${(n += 1)}`; })() },
  });
  return { ...page, context, sent };
}

test('a server error that names a field goes under that field, and marks it invalid', async () => {
  const page = formPage({ answer: async () => reply(400, { error: 'Pick a name.', field: 'name' }) });
  const result = await page.context.send(page.form, 'POST', '/api/x', {});
  assert.equal(page.context.report(page.form, result), true);
  assert.equal(page.slots['name-error'].textContent, 'Pick a name.');
  assert.equal(page.slots['name-error'].hidden, false);
  assert.equal(page.fields.name.attributes['aria-invalid'], 'true');
  assert.equal(page.banner.hidden, true, 'no banner for an error with a field');
});

test('a new send clears the old errors first', async () => {
  const page = formPage({ answer: async () => reply(200, {}) });
  page.context.fieldError(page.form, 'name', 'Old.');
  page.context.showBanner(page.form, 'error', 'Old banner.');
  await page.context.send(page.form, 'POST', '/api/x', {});
  assert.equal(page.slots['name-error'].textContent, '');
  assert.equal(page.slots['name-error'].hidden, true);
  assert.equal(page.fields.name.attributes['aria-invalid'], undefined);
  assert.equal(page.banner.hidden, true);
  assert.equal(page.banner.textContent, '');
});

test('the submit button is busy while the call is in flight, and free again after it, also after a failure', async () => {
  let finish;
  let calls = 0;
  // A second call must fail the test, not replace `finish`: with no busy guard the
  // first promise would then never settle, and the run would hang and not fail.
  const page = formPage({ answer: () => (calls += 1) > 1 ? Promise.reject(new TypeError('a second call while one is in flight')) : new Promise(resolve => { finish = resolve; }) });
  const first = page.context.send(page.form, 'POST', '/api/x', {});
  assert.equal(page.submit.disabled, true);
  assert.equal(page.submit.attributes['aria-busy'], 'true');
  const second = await page.context.send(page.form, 'POST', '/api/x', {});
  assert.equal(second.busy, true, 'a second press while one is in flight sends nothing');
  assert.equal(page.sent.length, 1);
  finish(reply(200, {}));
  await first;
  assert.equal(page.submit.disabled, false);
  assert.equal(page.submit.attributes['aria-busy'], undefined);

  const failing = formPage({ answer: async () => { throw new TypeError('network'); } });
  await failing.context.send(failing.form, 'POST', '/api/x', {});
  assert.equal(failing.submit.disabled, false, 'free after a failed call');
  assert.equal(failing.form.dataset.busy, undefined);
});

test('the client id is made once and reused on a retry, and a new one comes after resetClientId', () => {
  const page = formPage({ answer: async () => reply(200, {}) });
  const first = page.context.clientId(page.form);
  assert.match(first, /^[A-Za-z0-9_-]{16,64}$/);
  assert.equal(page.context.clientId(page.form), first, 'the retry sends the same id');
  page.context.resetClientId(page.form);
  assert.notEqual(page.context.clientId(page.form), first);
});

test('report: the network, a timeout, a 5xx and an ended session each have their text, and a 2xx shows nothing', async () => {
  const page = formPage({ answer: async () => reply(200, {}) });
  const { report } = page.context;
  assert.equal(report(page.form, { status: 200, data: {} }), false);
  assert.equal(page.banner.hidden, true);
  assert.equal(report(page.form, { status: 0, data: null }), true);
  assert.equal(page.banner.textContent, 'No connection.');
  assert.equal(page.banner.className, 'banner banner-error');
  report(page.form, { status: 0, data: null, timeout: true });
  assert.equal(page.banner.textContent, 'No answer.');
  report(page.form, { status: 503, data: null });
  assert.equal(page.banner.textContent, 'Server error.');
  page.banner.children.length = 0;
  report(page.form, { status: 401, data: null });
  assert.equal(page.banner.textContent, 'Session expired.');
  assert.equal(page.banner.children[1].href, '');
  assert.equal(page.banner.children[1].textContent, 'Reload');
  report(page.form, { status: 403, data: { error: 'Not for you.' } });
  assert.equal(page.banner.textContent, 'Not for you.', 'another 4xx shows the server text');
  report(page.form, { status: 409, data: { error: 'Changed.', field: 'version', current: 3 } });
  assert.equal(page.banner.textContent, 'Changed.', 'a field the form lacks goes to the banner');
});

test('a form without a banner slot or an error slot does not break the helpers', () => {
  const page = formPage({ answer: async () => reply(200, {}), banner: false, names: ['name'] });
  assert.equal(page.context.showBanner(page.form, 'error', 'x'), false);
  assert.equal(page.context.fieldError(page.form, 'nope', 'x'), false);
  assert.equal(page.context.fieldError(page.form, 'Bad Name"]', 'x'), false, 'a name that is no field name is not put into a selector');
  assert.equal(page.context.report(page.form, { status: 0, data: null }), true);
});

test('showBanner adds a link to a page, a button that runs a function, or both', () => {
  const page = formPage({ answer: async () => reply(200, {}) });
  let clicks = 0;
  page.context.showBanner(page.form, 'error', 'Changed.', [{ href: '/', text: 'Reload' }, { onClick: () => { clicks += 1; }, text: 'Save anyway' }]);
  assert.equal(page.banner.textContent, 'Changed.');
  const [, reload, , anyway] = page.banner.children;
  assert.equal(reload.tag, 'a');
  assert.equal(reload.href, '/');
  assert.equal(anyway.tag, 'button');
  assert.equal(anyway.type, 'button', 'a button in a form must not submit it');
  assert.equal(anyway.className, 'banner-action');
  assert.equal(anyway.textContent, 'Save anyway');
  anyway.listeners.click();
  assert.equal(clicks, 1);
  assert.equal(page.banner.children.length, 4);
});

test('values reads the named fields', () => {
  const page = formPage({ answer: async () => reply(200, {}), values: { name: 'Luca', short: 'LU' } });
  assert.deepEqual(plain(page.context.values(page.form, ['name', 'short'])), { name: 'Luca', short: 'LU' });
});

test('focusFirstInvalid focuses the first field that is marked, and says false when none is', () => {
  const page = formPage({ answer: async () => reply(200, {}) });
  const focused = [];
  page.fields.name.focus = () => focused.push('name');
  page.fields.short.focus = () => focused.push('short');
  assert.equal(page.context.focusFirstInvalid(page.form), false);
  page.context.fieldError(page.form, 'short', 'Two or three letters.');
  page.context.fieldError(page.form, 'name', 'Pick a name.');
  assert.equal(page.context.focusFirstInvalid(page.form), true);
  assert.deepEqual(focused, ['name'], 'the first in the form, not the first one marked');
});

test('a refusal that names a field of the form moves the focus there, and one that does not leaves it alone', async () => {
  const focused = [];
  const named = formPage({ answer: async () => reply(400, { error: 'Pick a name.', field: 'name' }) });
  named.fields.name.focus = () => focused.push('name');
  await named.context.report(named.form, await named.context.send(named.form, 'POST', '/api/x', {}));
  assert.deepEqual(focused, ['name']);
  const general = formPage({ answer: async () => reply(400, { error: 'Not this.', field: 'client_id' }) });
  general.fields.name.focus = () => focused.push('wrong');
  await general.context.report(general.form, await general.context.send(general.form, 'POST', '/api/x', {}));
  assert.deepEqual(focused, ['name']);
});

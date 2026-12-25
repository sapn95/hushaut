// The offline queue of the shopping list: the pure module over a memory
// storage and a fake fetch, and the same replay against the real server to
// prove that sending an entry twice leaves the list as it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LUCA, MARA, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';
import { CLAIM_MS, QUEUE_DB, QUEUE_LIMIT, QUEUE_STORE, SYNC_TAG, WRITER_HEADER, clearQueue, droppedNames, enqueue, flush, makeEntry, memoryStorage, pendingOf } from '../public/lib/offline-queue.js';

const SCOPE = '/h/1';
const MARA_TOKEN = () => token({ email: MARA });
const ME = 7;

/** A fetch that answers from `handler(method, path, body)`: `{ status, data }`, a thrown error for no network, or `'redirect'`. Records every request. */
function fakeNetwork(handler) {
  const sent = [];
  const fetch = async (url, init) => {
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    sent.push({ method: init.method, url, body, redirect: init.redirect, headers: init.headers, credentials: init.credentials });
    const answer = await handler(init.method, url, body);
    if (answer === 'redirect') return { type: 'opaqueredirect', status: 0, json: async () => { throw new Error('no body'); } };
    return { type: 'basic', status: answer.status, json: async () => { if (answer.data === undefined) throw new Error('not json'); return answer.data; } };
  };
  return { sent, fetch };
}

/** Answers the read of the list that an add starts with (the list holds `items`), and everything else with `handler`. */
const withList = (items, handler) => (method, url, body) => (method === 'GET' ? { status: 200, data: { items, suggestions: [] } } : handler(method, url, body));

const item = (id, text, extra = {}) => ({ id, text, note: '', done: false, version: 1, removed: false, ...extra });

test('makeEntry: the three writes, trimmed and bounded like the server, and nothing else', () => {
  assert.deepEqual(makeEntry('add', { text: '  Example_Milk ', note: ' 2 l ' }), { op: 'add', text: 'Example_Milk', note: '2 l', base: null });
  assert.deepEqual(makeEntry('add', { text: 'Example_Milk', base: 4 }), { op: 'add', text: 'Example_Milk', note: '', base: 4 });
  assert.equal(makeEntry('add', { text: 'Example_Milk', base: 0 }), null);
  // The item goes with the version: without one it says nothing, and what is no id is left out, so an entry of an earlier version (none) stays valid.
  assert.deepEqual(makeEntry('add', { text: 'Example_Milk', base: 4, baseItem: 3 }), { op: 'add', text: 'Example_Milk', note: '', base: 4, baseItem: 3 });
  assert.deepEqual(makeEntry('add', { text: 'Example_Milk', baseItem: 3 }), { op: 'add', text: 'Example_Milk', note: '', base: null });
  assert.deepEqual(makeEntry('add', { text: 'Example_Milk', base: 4, baseItem: '../x' }), { op: 'add', text: 'Example_Milk', note: '', base: 4 });
  // The time of the addition is kept as an ISO time; anything else is left out, so an entry of an earlier version (none) stays valid.
  assert.deepEqual(makeEntry('add', { text: 'Example_Milk', at: '2026-12-11T13:00:00Z' }), { op: 'add', text: 'Example_Milk', note: '', base: null, at: '2026-12-11T13:00:00.000Z' });
  assert.deepEqual(makeEntry('add', { text: 'Example_Milk', at: 'yesterday' }), { op: 'add', text: 'Example_Milk', note: '', base: null });
  assert.deepEqual(makeEntry('check', { text: 'Example_Milk', at: '2026-12-11T13:00:00Z' }), { op: 'check', text: 'Example_Milk', itemId: null, version: null });
  assert.deepEqual(makeEntry('check', { text: 'Example_Milk', itemId: 3, version: 2 }), { op: 'check', text: 'Example_Milk', itemId: 3, version: 2 });
  assert.deepEqual(makeEntry('uncheck', { text: 'Example_Milk' }), { op: 'uncheck', text: 'Example_Milk', itemId: null, version: null });
  assert.equal(makeEntry('add', { text: '   ' }), null);
  assert.equal(makeEntry('add', { text: 'x'.repeat(81) }), null);
  assert.equal(makeEntry('add', { text: 'x'.repeat(80) }).text.length, 80);
  assert.equal(makeEntry('add', { text: 'Example_Milk', note: 'n'.repeat(81) }), null);
  assert.equal(makeEntry('add', { text: 7 }), null);
  assert.equal(makeEntry('remove', { text: 'Example_Milk' }), null, 'delete stays online-only');
  assert.equal(makeEntry('clear-done', {}), null);
  assert.equal(makeEntry('check', { text: 'a', itemId: 0, version: 1 }), null);
  assert.equal(makeEntry('check', { text: 'a', itemId: 3 }), null, 'an id needs the version that was seen');
  assert.equal(makeEntry('check', { text: 'a', itemId: 1.5, version: 1 }), null);
  assert.equal(makeEntry('add', null), null);
});

test('enqueue keeps the order, numbers the entries, refuses a bad household, a bad person and a full queue', async () => {
  const storage = memoryStorage();
  const first = await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Milk' });
  const second = await enqueue(storage, SCOPE, ME, 'check', { text: 'Example_Milk' });
  assert.deepEqual([first.ok, first.entry.id, first.size, second.entry.id, second.size], [true, 1, 1, 2, 2]);
  assert.deepEqual((await pendingOf(storage, SCOPE, ME)).map(e => [e.id, e.op]), [[1, 'add'], [2, 'check']]);
  for (const bad of ['/h/x', '/h/1/', 'https://other.example.com/h/1', '', '/h/1?x']) assert.equal((await enqueue(storage, bad, ME, 'add', { text: 'a' })).reason, 'scope', bad);
  assert.equal((await enqueue(storage, SCOPE, 0, 'add', { text: 'a' })).reason, 'scope');
  assert.equal((await enqueue(storage, SCOPE, ME, 'add', { text: '' })).reason, 'invalid');
  const full = memoryStorage();
  for (let n = 0; n < QUEUE_LIMIT; n += 1) assert.equal((await enqueue(full, SCOPE, ME, 'add', { text: `Example_${n}` })).ok, true);
  assert.deepEqual(await enqueue(full, SCOPE, ME, 'add', { text: 'one too many' }), { ok: false, reason: 'full' });
  assert.equal((await pendingOf(full, SCOPE, ME)).length, QUEUE_LIMIT);
});

test('the queue is per household and per person: another person finds nothing and replaces nothing they did not write', async () => {
  const storage = memoryStorage();
  await enqueue(storage, '/h/1', ME, 'add', { text: 'Example_Milk' });
  await enqueue(storage, '/h/2', ME, 'add', { text: 'Example_Bread' });
  assert.deepEqual((await pendingOf(storage, '/h/2', ME)).map(e => e.text), ['Example_Bread']);
  // Another person on the same device: nothing of the first person's is theirs, and it is deleted, not kept for later.
  assert.deepEqual(await pendingOf(storage, '/h/1', 8), []);
  assert.equal(storage.records.has('/h/1'), false);
  assert.equal(storage.records.has('/h/2'), true, 'the other household is untouched');
  // Writing as another person starts a queue of their own.
  await enqueue(storage, '/h/2', 9, 'add', { text: 'Example_Eggs' });
  assert.deepEqual((await pendingOf(storage, '/h/2', 9)).map(e => e.text), ['Example_Eggs']);
  assert.deepEqual(await pendingOf(storage, '/h/2', ME), []);
});

test('what the store holds is checked on the way out: a hand-edited record cannot send anything the queue would not make', async () => {
  const storage = memoryStorage();
  storage.records.set(SCOPE, { member: ME, next: 9, entries: [
    { id: 1, op: 'add', text: 'Example_Milk', note: '' },
    { id: 2, op: 'remove', text: 'Example_Milk', itemId: 1, version: 1 },
    { id: 3, op: 'add', text: '   ' },
    { id: 'x', op: 'add', text: 'Example_Bread', note: '' },
    { id: 4, op: 'check', text: 'Example_Milk', itemId: '../x', version: 1 },
    null,
  ] });
  assert.deepEqual((await pendingOf(storage, SCOPE, ME)).map(e => e.id), [1]);
  storage.records.set(SCOPE, { member: ME, entries: 'nonsense' });
  assert.deepEqual(await pendingOf(storage, SCOPE, ME), []);
  assert.deepEqual(await pendingOf(storage, 'https://other.example.com', ME), []);
  const net = fakeNetwork(() => ({ status: 200, data: item(1, 'x') }));
  assert.equal((await flush({ storage, fetch: net.fetch, scope: 'https://other.example.com/h/1', member: ME })).state, 'empty');
  assert.deepEqual(net.sent, [], 'a scope that is not a path of this site sends nothing');
  await clearQueue(storage, 'https://other.example.com');
});

test('flush sends the entries in order against this household only, each after the one before, and removes each after the answer', async () => {
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Milk', note: '2 l' });
  await enqueue(storage, SCOPE, ME, 'check', { text: 'Example_Milk' });
  await enqueue(storage, SCOPE, ME, 'check', { text: 'Example_Bread', itemId: 5, version: 3 });
  const stepped = [];
  const net = fakeNetwork(withList([], async (method, url, body) => {
    // While an entry is on its way it is still stored: it leaves only after the answer.
    stepped.push((await pendingOf(storage, SCOPE, ME)).length);
    if (url === '/h/1/api/list') return { status: 201, data: item(11, body.text, { note: body.note }) };
    if (url === '/h/1/api/list/11/check') return { status: 200, data: item(11, 'Example_Milk', { done: true, version: 2 }) };
    if (url === '/h/1/api/list/5/check') return { status: 200, data: item(5, 'Example_Bread', { done: true, version: 4 }) };
    return { status: 500, data: null };
  }));
  const result = await flush({ storage, fetch: net.fetch, scope: SCOPE, member: ME });
  assert.deepEqual([result.state, result.sent, result.dropped, result.left], ['done', 3, [], 0]);
  assert.deepEqual(stepped, [3, 2, 1]);
  assert.deepEqual(net.sent.map(r => [r.method, r.url, r.body]), [
    ['GET', '/h/1/api/list', undefined],
    ['POST', '/h/1/api/list', { text: 'Example_Milk', note: '2 l', reopen_version: 0 }],
    // An item added on the device has no id: the id the server gave it, and its version, are used.
    ['POST', '/h/1/api/list/11/check', { version: 1 }],
    ['POST', '/h/1/api/list/5/check', { version: 3 }],
  ]);
  for (const request of net.sent) {
    assert.match(request.url, /^\/h\/1\/api\/list/, 'a path of this site, under the household');
    assert.equal(request.redirect, 'manual', 'a redirect is never followed, so a body cannot reach another origin');
    assert.equal(request.credentials, 'same-origin');
    assert.equal(request.headers['x-requested-with'], 'XMLHttpRequest');
    assert.equal(request.headers['x-hushaut-writer'], String(ME), 'every request names the member who wrote the queue');
  }
  assert.equal(storage.records.has(SCOPE), false);
  assert.deepEqual(await flush({ storage, fetch: net.fetch, scope: SCOPE, member: ME }), { state: 'empty', sent: 0, dropped: [], left: 0 });
});

test('a later entry on an item quotes the version the earlier one produced', async () => {
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, ME, 'check', { text: 'Example_Milk', itemId: 3, version: 1 });
  await enqueue(storage, SCOPE, ME, 'uncheck', { text: 'Example_Milk', itemId: 3, version: 1 });
  const net = fakeNetwork((method, url) => ({ status: 200, data: item(3, 'Example_Milk', { done: url.endsWith('/check'), version: url.endsWith('/check') ? 2 : 3 }) }));
  await flush({ storage, fetch: net.fetch, scope: SCOPE, member: ME });
  assert.deepEqual(net.sent.map(r => r.body.version), [1, 2]);
});

test('a network error, a 5xx, a rate limit, a redirect and an answer that is not the app keep the entry and stop the replay', async () => {
  const cases = {
    'no network': () => { throw new TypeError('Failed to fetch'); },
    'a 503': () => ({ status: 503, data: null }),
    'a 429': () => ({ status: 429, data: null }),
    'a redirect to the sign-in': () => 'redirect',
    'a 200 that is not JSON (a login page answered in place)': () => ({ status: 200 }),
    'a 200 whose JSON is not an item': () => ({ status: 200, data: { ok: true } }),
  };
  for (const [name, handler] of Object.entries(cases)) {
    const storage = memoryStorage();
    await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Milk' });
    await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Bread' });
    const net = fakeNetwork(handler);
    const result = await flush({ storage, fetch: net.fetch, scope: SCOPE, member: ME });
    assert.deepEqual([result.state, result.sent, result.left], ['waiting', 0, 2], name);
    assert.equal(net.sent.length, 1, `${name}: the second entry waits behind the first`);
    assert.deepEqual((await pendingOf(storage, SCOPE, ME)).map(e => e.text), ['Example_Milk', 'Example_Bread'], name);
  }
});

test('a 401, 403 or 404 on the list clears that household\'s queue and nothing else, and sends no more', async () => {
  for (const status of [401, 403, 404]) {
    const storage = memoryStorage();
    await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Milk' });
    await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Bread' });
    await enqueue(storage, '/h/2', ME, 'add', { text: 'Example_Eggs' });
    const net = fakeNetwork(() => ({ status, data: { error: 'No access.' } }));
    const result = await flush({ storage, fetch: net.fetch, scope: SCOPE, member: ME });
    assert.deepEqual([result.state, result.left], ['denied', 0], String(status));
    assert.equal(net.sent.length, 1);
    assert.equal(storage.records.has(SCOPE), false);
    assert.equal(storage.records.has('/h/2'), true, 'another household keeps its queue');
  }
});

test('a refusal of the entry itself (a bad text, a full list) drops it, names it, and the replay goes on', async () => {
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Full' });
  await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Bread' });
  const net = fakeNetwork(withList([], (method, url, body) => (body.text === 'Example_Full' ? { status: 400, data: { field: 'text', error: 'The list is full.' } } : { status: 201, data: item(2, body.text) })));
  const result = await flush({ storage, fetch: net.fetch, scope: SCOPE, member: ME });
  assert.deepEqual([result.state, result.sent, result.dropped.map(d => d.text)], ['done', 1, ['Example_Full']]);
  assert.equal(storage.records.has(SCOPE), false);
  assert.deepEqual(droppedNames([{ text: 'Example_Milk' }, { text: 'example_milk' }, { text: 'Example_Bread' }]), ['Example_Milk', 'Example_Bread']);
});

test('a stale version: the item is read again; when it is in the wanted state that is the end, else the intent is sent with the current version', async () => {
  const run = async (stored, { second = 200 } = {}) => {
    const storage = memoryStorage();
    await enqueue(storage, SCOPE, ME, 'check', { text: 'Example_Milk', itemId: 3, version: 1 });
    let posts = 0;
    const net = fakeNetwork((method, url, body) => {
      if (method === 'GET') return { status: 200, data: { items: stored === null ? [] : [stored], suggestions: [] } };
      posts += 1;
      if (posts === 1 || second === 409) return { status: 409, data: { error: 'Stale.', field: 'version', current: 4 } };
      return { status: 200, data: { ...stored, done: true, version: body.version + 1 } };
    });
    return { result: await flush({ storage, fetch: net.fetch, scope: SCOPE, member: ME }), net };
  };
  // Somebody else checked it already: nothing more to do, and the entry is done.
  const same = await run(item(3, 'Example_Milk', { done: true, version: 4 }));
  assert.deepEqual([same.result.state, same.result.sent, same.result.dropped], ['done', 1, []]);
  assert.equal(same.net.sent.filter(r => r.method === 'POST').length, 1, 'no second write');
  // Somebody changed its text: the intent still makes sense, so it is sent once more with the current version.
  const open = await run(item(3, 'Example_Milk_Organic', { done: false, version: 4 }));
  assert.deepEqual([open.result.sent, open.net.sent.at(-1).body], [1, { version: 4 }]);
  // The item is gone (deleted): dropped, and named.
  const gone = await run(null);
  assert.deepEqual([gone.result.sent, gone.result.dropped], [0, [{ op: 'check', text: 'Example_Milk', reason: 'gone' }]]);
  // Changed again and again: dropped after one retry.
  const busy = await run(item(3, 'Example_Milk', { version: 4 }), { second: 409 });
  assert.deepEqual(busy.result.dropped.map(d => d.reason), ['changed']);
  assert.equal(busy.net.sent.filter(r => r.method === 'POST').length, 2);
});

test('an item that was deleted is a 404 or a conflict on the write, and either way the entry is dropped, unless the household itself is gone', async () => {
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, ME, 'uncheck', { text: 'Example_Milk', itemId: 3, version: 1 });
  const net = fakeNetwork(method => (method === 'GET' ? { status: 200, data: { items: [], suggestions: [] } } : { status: 404, data: { error: 'Not found.' } }));
  const result = await flush({ storage, fetch: net.fetch, scope: SCOPE, member: ME });
  assert.deepEqual(result.dropped.map(d => d.reason), ['gone']);
  const away = memoryStorage();
  await enqueue(away, SCOPE, ME, 'uncheck', { text: 'Example_Milk', itemId: 3, version: 1 });
  const none = fakeNetwork(() => ({ status: 404, data: { error: 'Not found.' } }));
  assert.equal((await flush({ storage: away, fetch: none.fetch, scope: SCOPE, member: ME })).state, 'denied');
  assert.equal(away.records.has(SCOPE), false);
});

test('a tick on an item made on the device finds it by its text in the list when this replay did not add it, and drops it when it is not there', async () => {
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, ME, 'check', { text: 'example_milk' });
  const net = fakeNetwork((method, url, body) => (method === 'GET'
    ? { status: 200, data: { items: [item(8, 'Example_Milk', { version: 5 })], suggestions: [] } }
    : { status: 200, data: item(8, 'Example_Milk', { done: true, version: body.version + 1 }) }));
  const result = await flush({ storage, fetch: net.fetch, scope: SCOPE, member: ME });
  assert.equal(result.sent, 1);
  assert.deepEqual(net.sent.at(-1), { ...net.sent.at(-1), url: '/h/1/api/list/8/check', body: { version: 5 } });
  await enqueue(storage, SCOPE, ME, 'check', { text: 'Example_Nothing' });
  const empty = fakeNetwork(() => ({ status: 200, data: { items: [], suggestions: [] } }));
  assert.equal((await flush({ storage, fetch: empty.fetch, scope: SCOPE, member: ME })).dropped[0].reason, 'gone');
  // A list that cannot be read (a 500) keeps the entry; one that is not the app's answer too.
  await enqueue(storage, SCOPE, ME, 'check', { text: 'Example_Nothing' });
  for (const answer of [{ status: 500, data: null }, { status: 200, data: { items: 'x' } }, { status: 403, data: { error: 'No access.' } }]) {
    const broken = fakeNetwork(() => answer);
    const outcome = await flush({ storage, fetch: broken.fetch, scope: SCOPE, member: ME });
    assert.equal(outcome.state, answer.status === 403 ? 'denied' : 'waiting');
    if (answer.status === 403) await enqueue(storage, SCOPE, ME, 'check', { text: 'Example_Nothing' });
  }
});

test('flush asks of the person on the page: a queue another person wrote is deleted unsent', async () => {
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Milk' });
  const net = fakeNetwork(() => ({ status: 201, data: item(1, 'Example_Milk') }));
  assert.equal((await flush({ storage, fetch: net.fetch, scope: SCOPE, member: ME + 1 })).state, 'empty');
  assert.deepEqual(net.sent, []);
  assert.equal(storage.records.has(SCOPE), false);
});

test('onStep is told how many entries are left after each one', async () => {
  const storage = memoryStorage();
  for (const text of ['Example_A', 'Example_B', 'Example_C']) await enqueue(storage, SCOPE, ME, 'add', { text });
  const left = [];
  const net = fakeNetwork(withList([], (method, url, body) => ({ status: 201, data: item(1, body.text) })));
  await flush({ storage, fetch: net.fetch, scope: SCOPE, member: ME, onStep: n => left.push(n) });
  assert.deepEqual(left, [2, 1, 0]);
});

// ---------------------------------------------------------------------------
// Against the real server: an entry replayed twice changes nothing the second time.

/** The fetch of the module, answered by the test server. A path under `/h/1` is the household's own. */
function serverFetch(call, jwt) {
  return async (url, init) => {
    const answer = await call(url.replace(/^\/h\/1/, ''), { method: init.method, ...(init.body === undefined ? {} : { body: JSON.parse(init.body) }), ...(jwt ? { jwt } : {}) });
    return { type: 'basic', status: answer.status, json: async () => JSON.parse(answer.body) };
  };
}

const state = db => ({
  items: db.all('SELECT id, text, note, done, done_by, done_at, removed, version FROM list_item ORDER BY id'),
  history: db.get('SELECT COUNT(*) AS n FROM op').n,
});

test('the API is idempotent for add, check and uncheck: the same queue sent twice leaves rows, versions and history as the first send left them', () => withHome(async ({ call, members, db }) => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
  const fetch = serverFetch(call);
  const known = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Eggs' } })).body);
  const other = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Rice' } })).body);
  await call(`/api/list/${other.id}/check`, { method: 'POST', body: { version: other.version } });
  const write = async storage => {
    await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Milk', note: '2 l' });
    await enqueue(storage, SCOPE, ME, 'add', { text: 'example_milk' });
    await enqueue(storage, SCOPE, ME, 'check', { text: 'Example_Milk' });
    await enqueue(storage, SCOPE, ME, 'check', { text: 'Example_Eggs', itemId: known.id, version: known.version });
    await enqueue(storage, SCOPE, ME, 'check', { text: 'Example_Eggs', itemId: known.id, version: known.version });
    await enqueue(storage, SCOPE, ME, 'uncheck', { text: 'Example_Rice', itemId: other.id, version: other.version });
    await enqueue(storage, SCOPE, ME, 'uncheck', { text: 'Example_Rice', itemId: other.id, version: other.version });
  };
  const first = memoryStorage();
  await write(first);
  const sent = await flush({ storage: first, fetch, scope: SCOPE, member: ME });
  assert.deepEqual([sent.state, sent.dropped], ['done', []]);
  const once = state(db);
  assert.deepEqual(once.items.map(i => [i.text, i.done, i.removed]), [['Example_Eggs', 1, 0], ['Example_Rice', 0, 0], ['Example_Milk', 1, 0]]);
  // The same entries once more, as after a replay that was cut off before it could remove them.
  const again = memoryStorage();
  await write(again);
  const resent = await flush({ storage: again, fetch, scope: SCOPE, member: ME });
  assert.equal(resent.state, 'done');
  assert.deepEqual(resent.dropped, [], 'a stale version after the first send is read as already applied, not as an error');
  assert.deepEqual(state(db).items.map(i => [i.text, i.done, i.removed]), once.items.map(i => [i.text, i.done, i.removed]), 'the same list');
  // An add of a text that is checked opens it again by design, so the replay of "add, check" moves the version of that one item; the list the person sees is the same.
  assert.equal(state(db).items.find(i => i.text === 'Example_Eggs').version, once.items.find(i => i.text === 'Example_Eggs').version, 'the items that were only ticked are not touched by a second send');
  assert.equal(state(db).items.find(i => i.text === 'Example_Rice').version, once.items.find(i => i.text === 'Example_Rice').version);
}));

test('a queue sent twice in a row writes nothing the second time', () => withHome(async ({ call, members, db }) => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' });
  const fetch = serverFetch(call);
  const item1 = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Eggs' } })).body);
  const entries = [['add', { text: 'Example_Milk' }], ['check', { text: 'Example_Eggs', itemId: item1.id, version: item1.version }]];
  const run = async () => {
    const storage = memoryStorage();
    for (const [op, input] of entries) await enqueue(storage, SCOPE, ME, op, input);
    return flush({ storage, fetch, scope: SCOPE, member: ME });
  };
  await run();
  const before = state(db);
  await run();
  const after = state(db);
  // The add of a listed open text and the check with a stale version write nothing: same rows, same versions, same history.
  assert.deepEqual(after, before);
}));

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const listOf = async call => JSON.parse((await call('/api/list')).body).items;

test('a replayed add does not undo a check somebody made since, and still reopens an item that was checked before it was written', () => withHome(async ({ call, members }) => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' });
  const fetch = serverFetch(call);
  const eggs = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Eggs' } })).body);
  const milk = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Milk' } })).body);
  await call(`/api/list/${milk.id}/check`, { method: 'POST', body: { version: milk.version } });
  // The adds are written while eggs is open and milk is checked: the page saw milk at version 2.
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Eggs' });
  await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Milk', base: 2 });
  // Eggs is checked afterwards, as by a second person, before the entries are sent (or sent a second time).
  await call(`/api/list/${eggs.id}/check`, { method: 'POST', body: { version: eggs.version } });
  const result = await flush({ storage, fetch, scope: SCOPE, member: ME });
  assert.equal(result.state, 'done');
  const byText = Object.fromEntries((await listOf(call)).map(i => [i.text, i.done]));
  assert.deepEqual(byText, { Example_Eggs: true, Example_Milk: false }, 'eggs stays checked; milk was checked before the add and is reopened');
}));

test('an add after a check of the same replay reopens the item, and an add that times out after the server took it is not sent again', () => withHome(async ({ call, members, db }) => {
  // The queue is written and sent by the member the session is: the server says who checked an item, and the module compares that with the writer.
  const me = members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' }).id;
  const base = serverFetch(call);
  const known = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Rice' } })).body);
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, me, 'check', { text: 'Example_Rice', itemId: known.id, version: known.version });
  await enqueue(storage, SCOPE, me, 'add', { text: 'Example_Rice' });
  await flush({ storage, fetch: base, scope: SCOPE, member: me });
  assert.deepEqual((await listOf(call)).map(i => [i.text, i.done]), [['Example_Rice', false]], 'the later add wins over the earlier check');
  // The request is answered by the server but the answer never reaches the page.
  const lost = memoryStorage();
  await enqueue(lost, SCOPE, ME, 'add', { text: 'Example_Pasta' });
  let drop = true;
  const flaky = async (url, init) => {
    const response = await base(url, init);
    if (drop && init.method === 'POST') { drop = false; throw new TypeError('timed out'); }
    return response;
  };
  assert.equal((await flush({ storage: lost, fetch: flaky, scope: SCOPE, member: ME })).state, 'waiting');
  const pasta = (await listOf(call)).find(i => i.text === 'Example_Pasta');
  await call(`/api/list/${pasta.id}/check`, { method: 'POST', body: { version: pasta.version } });
  assert.equal((await flush({ storage: lost, fetch: base, scope: SCOPE, member: ME })).state, 'done');
  assert.equal((await listOf(call)).find(i => i.text === 'Example_Pasta').done, true, 'the second send of the add left the check alone');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM list_item WHERE text = ?', 'Example_Pasta').n, 1);
}));

/** What the page queues when a person ticks a row and then adds the same thing again with no connection: the tick at the version the row shows, and the add with that same version as `base`, because the tick has no answer yet, and the row's item as `baseItem`. */
async function tickThenAdd(member, listed) {
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, member, 'check', { text: listed.text, itemId: listed.id, version: listed.version });
  await enqueue(storage, SCOPE, member, 'add', { text: listed.text, base: listed.version, baseItem: listed.id });
  return storage;
}

test('a tick and then an add of the same item: the add still reopens it when the replay is cut between the two', async () => {
  // An item that is made on the device has no id and no version on its row, so the add behind its tick names none: what it may reopen, it has from the tick alone.
  for (const [made, changed] of [['on the list', false], ['on the device', false], ['on the list', true], ['on the device', true]]) {
    await withHome(async ({ call, members }) => {
      const me = members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' }).id;
      members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
      const base = serverFetch(call);
      let storage = memoryStorage();
      if (made === 'on the list') {
        storage = await tickThenAdd(me, JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Rice' } })).body));
      } else {
        for (const op of ['add', 'check', 'add']) await enqueue(storage, SCOPE, me, op, { text: 'Example_Rice' });
      }
      // The tick is answered, then the connection is gone: the add waits for the next replay, which knows nothing of this one.
      let up = true;
      const cut = async (url, init) => {
        if (!up) throw new TypeError('offline');
        const response = await base(url, init);
        if (url.endsWith('/check')) up = false;
        return response;
      };
      const first = await flush({ storage, fetch: cut, scope: SCOPE, member: me });
      assert.deepEqual([first.state, first.left], ['waiting', 1], made);
      const [rice] = await listOf(call);
      assert.equal(rice.done, true, `${made}: the tick arrived`);
      // Mara changes the note before the rest is sent: the item is one change past the version the tick left, and the check is still this person's.
      if (changed) await call(`/api/list/${rice.id}`, { method: 'PUT', body: { text: 'Example_Rice', note: '1 kg', version: rice.version }, jwt: MARA_TOKEN() });
      const second = await flush({ storage, fetch: base, scope: SCOPE, member: me });
      assert.deepEqual([second.state, second.sent, second.dropped], ['done', 1, []], made);
      assert.deepEqual((await listOf(call)).map(i => i.done), [false], `${made}: the person's last word was the add (note changed since: ${changed})`);
    });
  }
});

test('a tick and then an add of the same item: the add still reopens it when the tick was applied by a request whose answer was lost', async () => {
  for (const changed of [false, true]) {
    await withHome(async ({ call, members }) => {
      const me = members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' }).id;
      members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
      const pasta = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Pasta' } })).body);
      // The tap reached the server and its answer never reached the page, so the page queued the tick, and then the add. The check stays this person's when Mara changes the note of the item after it.
      await call(`/api/list/${pasta.id}/check`, { method: 'POST', body: { version: pasta.version } });
      if (changed) await call(`/api/list/${pasta.id}`, { method: 'PUT', body: { text: 'Example_Pasta', note: '500 g', version: pasta.version + 1 }, jwt: MARA_TOKEN() });
      const storage = await tickThenAdd(me, pasta);
      const result = await flush({ storage, fetch: serverFetch(call), scope: SCOPE, member: me });
      assert.deepEqual([result.state, result.sent, result.dropped], ['done', 2, []]);
      assert.equal((await listOf(call))[0].done, false, `the check was this person's own, so the add behind it reopens the item (note changed since: ${changed})`);
    });
  }
});

test('a tick that finds the item checked by somebody else is not the queue\'s own: the add behind it leaves that check alone', () => withHome(async ({ call, members }) => {
  const me = members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' }).id;
  const mara = members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' }).id;
  const milk = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Milk' } })).body);
  // Mara checks the milk after this person's page was loaded and before their queue is sent.
  await call(`/api/list/${milk.id}/check`, { method: 'POST', body: { version: milk.version }, jwt: MARA_TOKEN() });
  for (const readFirst of [false, true]) {
    const storage = memoryStorage();
    // Without a read the tick quotes a stale version and finds the item checked. With an add of something else in front, the replay reads the list first and the tick quotes the version it read: the server answers it with the item as it is, and writes nothing. Either way the check is Mara's.
    if (readFirst) await enqueue(storage, SCOPE, me, 'add', { text: 'Example_Bread' });
    await enqueue(storage, SCOPE, me, 'check', { text: 'Example_Milk', itemId: milk.id, version: milk.version });
    await enqueue(storage, SCOPE, me, 'add', { text: 'Example_Milk', base: milk.version });
    const result = await flush({ storage, fetch: serverFetch(call), scope: SCOPE, member: me });
    assert.deepEqual([result.state, result.dropped], ['done', []], `read first: ${readFirst}`);
    const stored = (await listOf(call)).find(i => i.text === 'Example_Milk');
    assert.deepEqual([stored.done, stored.done_by, stored.version], [true, mara, 2], `read first: ${readFirst}`);
  }
}));

test('what a tick leaves is for the adds of that item only: an add of another text behind it reopens nothing', async () => {
  // Mara checks the bread, or this person does on another device: it is at version 2, the version the milk gets from the tick.
  for (const elsewhere of [{ jwt: MARA_TOKEN() }, {}]) {
    await withHome(async ({ call, members }) => {
      const me = members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' }).id;
      members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
      const milk = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Milk' } })).body);
      const bread = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Bread' } })).body);
      await call(`/api/list/${bread.id}/check`, { method: 'POST', body: { version: bread.version }, ...elsewhere });
      const storage = memoryStorage();
      await enqueue(storage, SCOPE, me, 'check', { text: 'Example_Milk', itemId: milk.id, version: milk.version });
      // The add of the bread was written on a page that still showed it open, so it names no version.
      await enqueue(storage, SCOPE, me, 'add', { text: 'Example_Bread' });
      const result = await flush({ storage, fetch: serverFetch(call), scope: SCOPE, member: me });
      assert.deepEqual([result.state, result.sent, result.dropped], ['done', 2, []]);
      assert.deepEqual(Object.fromEntries((await listOf(call)).map(i => [i.text, [i.done, i.version]])), { Example_Milk: [true, 2], Example_Bread: [true, 2] }, elsewhere.jwt ? 'checked by Mara' : 'checked by this person');
    });
  }
});

test('an add written while the replay that already sent the item\'s tick is still running reopens the item', async () => {
  // The page takes `base` from the row, and the row keeps the version from before the tick until the list is rebuilt after the replay. No tick waits any more to hand the add the new version, so the replay has to remember what its own tick left.
  for (const when of ['right after the tick left the queue', 'while a later entry is on its way']) {
    await withHome(async ({ call, members }) => {
      const me = members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' }).id;
      const milk = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Milk' } })).body);
      const bread = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Bread' } })).body);
      const storage = memoryStorage();
      await enqueue(storage, SCOPE, me, 'check', { text: 'Example_Milk', itemId: milk.id, version: milk.version });
      await enqueue(storage, SCOPE, me, 'check', { text: 'Example_Bread', itemId: bread.id, version: bread.version });
      let written = false;
      const addAgain = () => {
        if (written) return Promise.resolve();
        written = true;
        return enqueue(storage, SCOPE, me, 'add', { text: 'Example_Milk', base: milk.version });
      };
      const base = serverFetch(call);
      const fetch = async (url, init) => {
        if (when === 'while a later entry is on its way' && url.endsWith(`/api/list/${bread.id}/check`)) await addAgain();
        return base(url, init);
      };
      const onStep = when === 'right after the tick left the queue' ? () => { void addAgain(); } : undefined;
      const result = await flush({ storage, fetch, scope: SCOPE, member: me, onStep });
      assert.deepEqual([result.state, result.sent, result.dropped], ['done', 3, []], when);
      assert.deepEqual((await listOf(call)).map(i => [i.text, i.done]), [['Example_Milk', false], ['Example_Bread', true]], `${when}: the person's last word for the milk was the add`);
    });
  }
});

test('an add written while the replay is still running goes by who checked the item: a changed note does not keep it in the cart, somebody else\'s check does', async () => {
  const note = (call, id, version) => call(`/api/list/${id}`, { method: 'PUT', body: { text: 'Example_Milk', note: '3 l', version }, jwt: MARA_TOKEN() });
  const cases = [
    // Before the tick: the row is a change behind already, so the tick leaves the item two changes past the version the add holds.
    { what: 'Mara had changed the note before the tick', before: note, stored: [false, null, 4] },
    { what: 'Mara changes the note after the tick', after: note, stored: [false, null, 4] },
    {
      what: 'Mara opens the item again and checks it herself',
      after: async (call, id, version) => {
        await call(`/api/list/${id}/uncheck`, { method: 'POST', body: { version }, jwt: MARA_TOKEN() });
        await call(`/api/list/${id}/check`, { method: 'POST', body: { version: version + 1 }, jwt: MARA_TOKEN() });
      },
      stored: [true, 'mara', 4],
    },
  ];
  for (const { what, before, after, stored } of cases) {
    await withHome(async ({ call, members }) => {
      const me = members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' }).id;
      const mara = members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' }).id;
      const milk = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Milk' } })).body);
      const bread = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Bread' } })).body);
      await before?.(call, milk.id, milk.version);
      const storage = memoryStorage();
      await enqueue(storage, SCOPE, me, 'check', { text: 'Example_Milk', itemId: milk.id, version: milk.version });
      await enqueue(storage, SCOPE, me, 'check', { text: 'Example_Bread', itemId: bread.id, version: bread.version });
      const base = serverFetch(call);
      let written = false;
      const fetch = async (url, init) => {
        if (!written && url.endsWith(`/api/list/${bread.id}/check`)) {
          // The milk's tick was answered and has left the queue. The add is typed on the row as the page still shows it.
          written = true;
          await after?.(call, milk.id, milk.version + 1);
          await enqueue(storage, SCOPE, me, 'add', { text: 'Example_Milk', base: milk.version });
        }
        return base(url, init);
      };
      const result = await flush({ storage, fetch, scope: SCOPE, member: me });
      assert.deepEqual([result.state, result.dropped], ['done', []], what);
      const now = (await listOf(call)).find(i => i.id === milk.id);
      assert.deepEqual([now.done, now.done_by, now.version], stored.map(value => (value === 'mara' ? mara : value)), what);
    });
  }
});

test('an add written after the replay that sent the item\'s tick was cut off reopens the item, and a repeat of that add does not undo a later check', () => withHome(async ({ call, members }) => {
  const me = members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' }).id;
  const milk = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Milk' } })).body);
  const bread = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Bread' } })).body);
  const stateOf = async () => (await listOf(call)).filter(i => i.id === milk.id).map(i => [i.done, i.version])[0];
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, me, 'check', { text: 'Example_Milk', itemId: milk.id, version: milk.version });
  await enqueue(storage, SCOPE, me, 'check', { text: 'Example_Bread', itemId: bread.id, version: bread.version });
  const base = serverFetch(call);
  // The milk's tick is answered and the bread's is not. The page rebuilds its rows only after a whole replay, so the milk still stands in the cart at the version from before the tick when it is typed again.
  const cut = async (url, init) => {
    if (url.endsWith(`/api/list/${bread.id}/check`)) throw new TypeError('offline');
    return base(url, init);
  };
  assert.equal((await flush({ storage, fetch: cut, scope: SCOPE, member: me })).state, 'waiting');
  assert.deepEqual(await stateOf(), [true, 2]);
  await enqueue(storage, SCOPE, me, 'add', { text: 'Example_Milk', base: milk.version });
  // The next replay sends the rest. The server takes the add and its answer is lost.
  const lost = async (url, init) => {
    const response = await base(url, init);
    if (init.method === 'POST' && url.endsWith('/api/list')) throw new TypeError('timed out');
    return response;
  };
  assert.equal((await flush({ storage, fetch: lost, scope: SCOPE, member: me })).state, 'waiting');
  assert.deepEqual(await stateOf(), [false, 3], 'the person\'s last word was the add');
  // Now they buy the milk and tick it on another device. The add that is sent again is older than that check, although it is their own.
  await call(`/api/list/${milk.id}/check`, { method: 'POST', body: { version: 3 } });
  const last = await flush({ storage, fetch: base, scope: SCOPE, member: me });
  assert.deepEqual([last.state, last.dropped], ['done', []]);
  assert.deepEqual(await stateOf(), [true, 4], 'the repeat left the check alone');
}));

test('the version a tick left belongs to the item it ticked: another item of that text at the same version number is not reopened', async () => {
  // The add of an item that is made on the device has no item to name: it has it from the tick alone.
  for (const made of ['on the list', 'on the device']) {
    await withHome(async ({ call, members }) => {
      const me = members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' }).id;
      const mara = members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' }).id;
      const base = serverFetch(call);
      let storage = memoryStorage();
      if (made === 'on the list') storage = await tickThenAdd(me, JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Milk' } })).body));
      else for (const op of ['add', 'check', 'add']) await enqueue(storage, SCOPE, me, op, { text: 'Example_Milk' });
      // The tick is answered (the milk is at version 2), then the connection is gone and the add waits.
      let up = true;
      const cut = async (url, init) => {
        if (!up) throw new TypeError('offline');
        const response = await base(url, init);
        if (url.endsWith('/check')) up = false;
        return response;
      };
      assert.equal((await flush({ storage, fetch: cut, scope: SCOPE, member: me })).state, 'waiting', made);
      const [milk] = await listOf(call);
      assert.deepEqual([milk.done, milk.version], [true, 2], made);
      // Mara empties the cart, puts milk on the list again and buys it: her new item stands at version 2 as well.
      await call('/api/list/clear-done', { method: 'POST', body: {}, jwt: MARA_TOKEN() });
      const again = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Milk' }, jwt: MARA_TOKEN() })).body);
      await call(`/api/list/${again.id}/check`, { method: 'POST', body: { version: again.version }, jwt: MARA_TOKEN() });
      assert.notEqual(again.id, milk.id);
      const second = await flush({ storage, fetch: base, scope: SCOPE, member: me });
      assert.deepEqual([second.state, second.dropped], ['done', []], made);
      const stored = (await listOf(call)).find(i => i.text === 'Example_Milk');
      assert.deepEqual([stored.id, stored.done, stored.done_by, stored.version], [again.id, true, mara, 2], `${made}: Mara's check of her own item stays`);
    });
  }
});

test('an add reopens only the item it was typed on: another item of that text, put on the list and ticked by the same person since, stays in the cart', async () => {
  // Every item stands at version 2 after its first tick. That is exactly one change past a row the page showed as new, and the check is this person's own: the number cannot tell the two items apart.
  const emptied = who => async ({ call, milk }) => {
    await call(`/api/list/${milk.id}/check`, { method: 'POST', body: { version: milk.version }, ...who });
    await call('/api/list/clear-done', { method: 'POST', body: {}, ...who });
    return JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Milk' }, ...who })).body);
  };
  const sequences = [
    { what: 'this person emptied the cart and put milk on the list again, on a laptop', renew: emptied({}) },
    { what: 'Mara emptied the cart and put milk on the list again', renew: emptied({ jwt: MARA_TOKEN() }) },
    {
      what: 'the add itself made the new item, and its answer was lost',
      renew: async ({ call, milk, storage, me }) => {
        await call(`/api/list/${milk.id}/remove`, { method: 'POST', body: { version: milk.version }, jwt: MARA_TOKEN() });
        const base = serverFetch(call);
        const lost = async (url, init) => {
          const response = await base(url, init);
          if (init.method === 'POST' && url.endsWith('/api/list')) throw new TypeError('timed out');
          return response;
        };
        assert.equal((await flush({ storage, fetch: lost, scope: SCOPE, member: me })).state, 'waiting');
        return (await listOf(call))[0];
      },
    },
  ];
  for (const { what, renew } of sequences) {
    await withHome(async ({ call, members }) => {
      const me = members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' }).id;
      members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
      const milk = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Milk' } })).body);
      // The phone has no connection: the tick and the add wait on it, while the milk they were written on leaves the list and another one is put on it.
      const storage = await tickThenAdd(me, milk);
      const later = await renew({ call, milk, storage, me });
      assert.notEqual(later.id, milk.id, what);
      // This person buys that one and ticks it on the laptop. Then the phone has a connection again.
      await call(`/api/list/${later.id}/check`, { method: 'POST', body: { version: later.version } });
      assert.equal((await flush({ storage, fetch: serverFetch(call), scope: SCOPE, member: me })).state, 'done', what);
      assert.deepEqual((await listOf(call)).map(i => [i.id, i.done, i.done_by, i.version]), [[later.id, true, me, 2]], `${what}: what was bought is not on the list again`);
    });
  }
});

test('what a replay remembers of its own tick belongs to that item too: another item of the text, made and checked meanwhile, is not reopened', () => withHome(async ({ call, members }) => {
  const me = members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' }).id;
  const mara = members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' }).id;
  const base = serverFetch(call);
  const milk = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Milk' } })).body);
  const bread = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Bread' } })).body);
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, me, 'check', { text: 'Example_Milk', itemId: milk.id, version: milk.version });
  await enqueue(storage, SCOPE, me, 'check', { text: 'Example_Bread', itemId: bread.id, version: bread.version });
  let again = null;
  const fetch = async (url, init) => {
    if (again === null && url.endsWith(`/api/list/${bread.id}/check`)) {
      // The milk's tick is answered. While the bread's is on its way, Mara empties the cart, puts milk on the list again and buys it, and this person types milk once more.
      await call('/api/list/clear-done', { method: 'POST', body: {}, jwt: MARA_TOKEN() });
      again = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Milk' }, jwt: MARA_TOKEN() })).body);
      await call(`/api/list/${again.id}/check`, { method: 'POST', body: { version: again.version }, jwt: MARA_TOKEN() });
      await enqueue(storage, SCOPE, me, 'add', { text: 'Example_Milk', base: milk.version });
    }
    return base(url, init);
  };
  const result = await flush({ storage, fetch, scope: SCOPE, member: me });
  assert.deepEqual([result.state, result.dropped], ['done', []]);
  const stored = (await listOf(call)).find(i => i.text === 'Example_Milk');
  assert.deepEqual([stored.id, stored.done, stored.done_by, stored.version], [again.id, true, mara, 2], 'the item this replay ticked is gone, and Mara\'s check of hers stays');
}));

test('what a tick taught is written only by the tab that takes the tick out: a late answer does not replace what another tab learned since', async () => {
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, ME, 'check', { text: 'Example_Milk', itemId: 3, version: 1 });
  await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Milk', base: 1 });
  let up = true;
  const net = fakeNetwork(async (method, url) => {
    if (!up) throw new TypeError('offline');
    if (method === 'GET') return { status: 200, data: { items: [item(3, 'Example_Milk', { done: true, done_by: ME, version: 4 })], suggestions: [] } };
    if (url.endsWith('/check')) {
      up = false;
      // While this request is on its way, another tab took the queue over, sent the tick itself and more after it, and wrote the version it ended with into the add.
      await storage.update(SCOPE, record => ({ ...record, entries: record.entries.filter(e => e.op !== 'check').map(e => ({ ...e, base: 4 })) }));
      return { status: 200, data: item(3, 'Example_Milk', { done: true, done_by: ME, version: 2 }) };
    }
    return { status: 200, data: item(3, 'Example_Milk', { version: 5 }) };
  });
  // The connection is gone right after the late answer: the next replay has nothing but what is stored.
  assert.equal((await flush({ storage, fetch: net.fetch, scope: SCOPE, member: ME })).state, 'waiting');
  assert.deepEqual((await pendingOf(storage, SCOPE, ME)).map(e => [e.op, e.base]), [['add', 4]], 'what the other tab wrote is still there');
  up = true;
  assert.equal((await flush({ storage, fetch: net.fetch, scope: SCOPE, member: ME })).state, 'done');
  assert.deepEqual(net.sent.filter(r => r.method === 'POST' && r.url.endsWith('/api/list')).map(r => r.body.reopen_version), [4], 'the add quotes what the other tab wrote, not the older answer');
});

/** A stand-in for `navigator.locks`: requests with the same name run one after the other. */
function fakeLocks() {
  const tails = new Map();
  return {
    request: (name, task) => {
      const run = (tails.get(name) ?? Promise.resolve()).then(task);
      tails.set(name, run.catch(() => {}));
      return run;
    },
  };
}

for (const mode of ['a lock', 'a claim in the record']) {
  test(`two tabs sending one queue at once end with the last intent (${mode})`, () => withHome(async ({ call, members }) => {
    members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' });
    const base = serverFetch(call);
    const bread = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Bread' } })).body);
    const storage = memoryStorage();
    await enqueue(storage, SCOPE, ME, 'check', { text: 'Example_Bread', itemId: bread.id, version: bread.version });
    await enqueue(storage, SCOPE, ME, 'uncheck', { text: 'Example_Bread', itemId: bread.id, version: bread.version });
    const posts = [];
    const slow = async (url, init) => {
      await pause(40);
      if (init.method === 'POST') posts.push(url);
      return base(url, init);
    };
    const quick = async (url, init) => {
      if (init.method === 'POST') posts.push(url);
      return base(url, init);
    };
    const locks = mode === 'a lock' ? fakeLocks() : undefined;
    const [slowTab, quickTab] = await Promise.all([
      flush({ storage, fetch: slow, scope: SCOPE, member: ME, locks }),
      pause(1).then(() => flush({ storage, fetch: quick, scope: SCOPE, member: ME, locks })),
    ]);
    assert.equal((await listOf(call))[0].done, false, 'the last queued intent was uncheck');
    assert.equal(posts.length, 2, 'each entry went out once');
    assert.equal(storage.records.has(SCOPE), false);
    assert.deepEqual([slowTab.state, quickTab.state].sort(), mode === 'a lock' ? ['done', 'empty'] : ['busy', 'done']);
  }));
}

test('a claim that nobody renews goes stale, and a claim is gone when the replay ends', async () => {
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Milk' });
  await storage.update(SCOPE, record => ({ ...record, flushing: { token: 'dead-tab', at: Date.now() } }));
  const net = fakeNetwork(withList([], (method, url, body) => ({ status: 201, data: item(1, body.text) })));
  assert.equal((await flush({ storage, fetch: net.fetch, scope: SCOPE, member: ME })).state, 'busy');
  assert.deepEqual(net.sent, []);
  await storage.update(SCOPE, record => ({ ...record, flushing: { token: 'dead-tab', at: Date.now() - CLAIM_MS - 1 } }));
  assert.equal((await flush({ storage, fetch: net.fetch, scope: SCOPE, member: ME })).state, 'done');
  // A replay that stops half way (no network) lets go of the claim.
  await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Bread' });
  const down = fakeNetwork(() => { throw new TypeError('offline'); });
  assert.equal((await flush({ storage, fetch: down.fetch, scope: SCOPE, member: ME })).state, 'waiting');
  assert.equal('flushing' in storage.records.get(SCOPE), false);
});

test('a stale version is sent again only while the entry is still the head of the queue', async () => {
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, ME, 'check', { text: 'Example_Milk', itemId: 3, version: 1 });
  const net = fakeNetwork(async (method) => {
    if (method === 'GET') {
      // Another tab sends and drops the entry while this one reads the list.
      await storage.update(SCOPE, () => undefined);
      return { status: 200, data: { items: [item(3, 'Example_Milk', { done: false, version: 4 })], suggestions: [] } };
    }
    return { status: 409, data: { error: 'Stale.', field: 'version', current: 4 } };
  });
  const result = await flush({ storage, fetch: net.fetch, scope: SCOPE, member: ME });
  assert.deepEqual([result.state, result.sent, result.dropped], ['empty', 0, []]);
  assert.equal(net.sent.filter(r => r.method === 'POST').length, 1, 'no second send');
});

test('a person who is not in the household gets a 404 on the list API, and the queue is cleared, not sent on', () => withHome(async ({ call, members }) => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' });
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Milk' });
  const stranger = token({ email: 'nora@example.com' });
  const result = await flush({ storage, fetch: serverFetch(call, stranger), scope: SCOPE, member: ME });
  assert.deepEqual([result.state, result.left], ['denied', 0]);
  assert.equal(storage.records.has(SCOPE), false);
}));

test('the names the service worker repeats are the ones in the module', () => {
  const worker = readFileSync(join(import.meta.dirname, '..', 'public', 'sw.js'), 'utf8');
  assert.match(worker, new RegExp(`const QUEUE_DB = '${QUEUE_DB}';`));
  assert.match(worker, new RegExp(`const QUEUE_STORE = '${QUEUE_STORE}';`));
  assert.match(worker, new RegExp(`const SYNC_TAG = '${SYNC_TAG}';`));
});

test('ordering does not rest on device time: a phone that runs ahead cannot make an add undo a later check', () => withHome(async ({ call, members }) => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' });
  const fetch = serverFetch(call);
  const realNow = Date.now;
  Date.now = () => realNow() + 10 * 60 * 1000;
  const storage = memoryStorage();
  try {
    await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Eggs' });
  } finally {
    Date.now = realNow;
  }
  // Another member added and checked eggs after this add was written, by the server's clock.
  const eggs = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Eggs' } })).body);
  await call(`/api/list/${eggs.id}/check`, { method: 'POST', body: { version: eggs.version } });
  assert.equal((await flush({ storage, fetch, scope: SCOPE, member: ME })).state, 'done');
  assert.equal((await listOf(call))[0].done, true);
}));

test('the server reopens a checked item for an add only at the version the writer quotes; without the option it always does', () => withHome(async ({ call, members }) => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' });
  const made = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Eggs' } })).body);
  await call(`/api/list/${made.id}/check`, { method: 'POST', body: { version: made.version } });
  const add = body => call('/api/list', { method: 'POST', body: { text: 'example_eggs', ...body } });
  for (const reopen_version of [0, 1, 3]) {
    const kept = await add({ reopen_version });
    assert.deepEqual([kept.status, JSON.parse(kept.body).done, JSON.parse(kept.body).version], [200, true, 2], `reopen_version ${reopen_version}`);
  }
  assert.equal((await add({ reopen_version: -1 })).status, 400);
  assert.equal((await add({ reopen_version: '2' })).status, 400);
  const reopened = await add({ reopen_version: 2 });
  assert.deepEqual([reopened.status, JSON.parse(reopened.body).done, JSON.parse(reopened.body).version], [200, false, 3]);
  await call(`/api/list/${made.id}/check`, { method: 'POST', body: { version: 3 } });
  assert.equal(JSON.parse((await add({})).body).done, false, 'the default is unchanged');
}));

test('a request of a claim that ran out cannot reopen an item that the new owner checked: the server holds the version', () => withHome(async ({ call, members }) => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' });
  const made = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Eggs' } })).body);
  await call(`/api/list/${made.id}/check`, { method: 'POST', body: { version: made.version } });
  const base = serverFetch(call);
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Eggs', base: 2 });
  let release;
  const held = new Promise(resolve => { release = resolve; });
  // Tab A reads the list (checked at version 2), then its POST hangs.
  const slow = async (url, init) => {
    if (init.method === 'POST') await held;
    return base(url, init);
  };
  const realNow = Date.now;
  const a = flush({ storage, fetch: slow, scope: SCOPE, member: ME });
  await pause(20);
  // Its claim runs out. Tab B takes over, sends the add (which reopens the item) and then the check.
  await enqueue(storage, SCOPE, ME, 'check', { text: 'Example_Eggs' });
  Date.now = () => realNow() + CLAIM_MS + 1;
  try {
    assert.equal((await flush({ storage, fetch: base, scope: SCOPE, member: ME })).state, 'done');
  } finally {
    Date.now = realNow;
  }
  assert.equal((await listOf(call))[0].done, true);
  // Now the add of A, which was on its way all the time, arrives.
  release();
  await a;
  assert.equal((await listOf(call))[0].done, true, 'the late add of A found another version and left the check alone');
}));

test('a write whose session belongs to another member is refused with 412, kept in the queue, and the replay stops', () => withHome(async ({ call, members }) => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' });
  const mara = members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
  const luca = JSON.parse((await call('/api/list', { method: 'POST', body: { text: 'Example_Probe' } })).body).added_by;
  assert.notEqual(luca, mara.id);
  const writer = jwt => async (url, init) => {
    const answer = await call(url.replace(/^\/h\/1/, ''), { method: init.method, headers: init.headers, ...(init.body === undefined ? {} : { body: JSON.parse(init.body) }), jwt });
    return { type: 'basic', status: answer.status, json: async () => JSON.parse(answer.body) };
  };
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, luca, 'add', { text: 'Example_Milk' });
  // Luca's page, but the session is Mara's now.
  const asMara = await flush({ storage, fetch: writer(MARA_TOKEN()), scope: SCOPE, member: luca });
  assert.deepEqual([asMara.state, asMara.sent, asMara.left], ['foreign', 0, 1]);
  assert.deepEqual((await listOf(call)).map(i => i.text), ['Example_Probe'], 'nothing was written under Mara');
  const asLuca = await flush({ storage, fetch: writer(undefined), scope: SCOPE, member: luca });
  assert.deepEqual([asLuca.state, asLuca.sent], ['done', 1]);
  assert.equal((await listOf(call)).find(i => i.text === 'Example_Milk').added_by, luca);
}));

test('an answer that is not the app\'s (HTML, any status, 401 to 404 included) keeps the entry; the app\'s own refusal drops or clears', async () => {
  for (const status of [400, 401, 403, 404, 409, 410, 412, 418]) {
    for (const op of ['add', 'check']) {
      const storage = memoryStorage();
      await enqueue(storage, SCOPE, ME, op, op === 'add' ? { text: 'Example_Milk' } : { text: 'Example_Milk', itemId: 3, version: 1 });
      const net = fakeNetwork(() => ({ status }));
      const result = await flush({ storage, fetch: net.fetch, scope: SCOPE, member: ME });
      assert.deepEqual([result.state, result.left, result.dropped], ['waiting', 1, []], `${op} ${status}`);
    }
  }
  // JSON that has no error text is not the app either.
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Milk' });
  const other = fakeNetwork(() => ({ status: 400, data: { message: 'bad gateway' } }));
  assert.equal((await flush({ storage, fetch: other.fetch, scope: SCOPE, member: ME })).state, 'waiting');
});

test('the head is read again once the claim is won: an entry another tab finished meanwhile is not sent', async () => {
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, ME, 'check', { text: 'Example_Milk', itemId: 3, version: 1 });
  await enqueue(storage, SCOPE, ME, 'uncheck', { text: 'Example_Milk', itemId: 3, version: 1 });
  const net = fakeNetwork(() => ({ status: 200, data: item(3, 'Example_Milk', { version: 9 }) }));
  // The record changes between this tab's first read of the queue and its claim: the check and the uncheck are gone, a newer entry is the head.
  let first = true;
  const racing = {
    get: scope => storage.get(scope),
    update: async (scope, change) => {
      if (first) {
        first = false;
        await storage.update(scope, record => ({ ...record, entries: [{ id: 9, op: 'check', text: 'Example_Bread', itemId: 5, version: 1 }] }));
      }
      return storage.update(scope, change);
    },
  };
  await flush({ storage: racing, fetch: net.fetch, scope: SCOPE, member: ME });
  assert.deepEqual(net.sent.map(r => r.url), ['/h/1/api/list/5/check'], 'only what is the head after the claim');
});

test('a tab whose claim is gone does not write: the claim is checked right before each request', async () => {
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Milk' });
  const net = fakeNetwork(async method => {
    if (method === 'GET') {
      // While the list is read, another tab takes the claim over.
      await storage.update(SCOPE, record => ({ ...record, flushing: { token: 'other-tab', at: Date.now() + CLAIM_MS } }));
      return { status: 200, data: { items: [], suggestions: [] } };
    }
    return { status: 201, data: item(1, 'Example_Milk') };
  });
  const result = await flush({ storage, fetch: net.fetch, scope: SCOPE, member: ME });
  assert.equal(result.state, 'busy');
  assert.equal(net.sent.filter(r => r.method === 'POST').length, 0);
});

test('an add that was written on a state the server has left is not sent: a checked item changed since the page saw it', async () => {
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Milk', base: 2 });
  const net = fakeNetwork(withList([item(4, 'Example_Milk', { done: true, version: 5 })], () => ({ status: 500, data: null })));
  const result = await flush({ storage, fetch: net.fetch, scope: SCOPE, member: ME });
  assert.deepEqual([result.state, result.sent, net.sent.length], ['done', 1, 1], 'read only, no write');
});

test('the request of an add quotes the version it read, and 0 when the text is not on the list', async () => {
  const storage = memoryStorage();
  await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Milk', base: 2 });
  await enqueue(storage, SCOPE, ME, 'add', { text: 'Example_Bread' });
  const net = fakeNetwork(withList([item(4, 'Example_Milk', { done: true, version: 2 })], (method, url, body) => ({ status: 200, data: item(body.text === 'Example_Milk' ? 4 : 5, body.text, { version: 3 }) })));
  await flush({ storage, fetch: net.fetch, scope: SCOPE, member: ME });
  assert.deepEqual(net.sent.filter(r => r.method === 'POST').map(r => r.body.reopen_version), [2, 0]);
});

test('the writer header is the same name on the server and in the module', () => {
  const server = readFileSync(join(import.meta.dirname, '..', 'src', 'web', 'server.mjs'), 'utf8');
  assert.match(server, new RegExp(`export const WRITER_HEADER = '${WRITER_HEADER}';`));
});

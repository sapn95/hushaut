// public/lib/queue-store.js: the IndexedDB side of the offline queue, run on a
// small fake. The logic of the queue is tested in offline-queue.test.mjs; here
// it is the storage contract: one record per household, read-change-write in
// one step, and no database as a plain "nothing is kept".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeIndexedDb } from './fixtures/idb.mjs';
import { QUEUE_DB, QUEUE_STORE, enqueue, flush, pendingOf } from '../public/lib/offline-queue.js';
import { indexedStorage } from '../public/lib/queue-store.js';

test('without IndexedDB there is no storage, so the page keeps nothing and says so', () => {
  assert.equal(indexedStorage(undefined), null);
  assert.equal(indexedStorage(null), null);
});

test('the queue works over it: enqueue, read back, send, and the record is gone after the last entry', async () => {
  const factory = fakeIndexedDb();
  const storage = indexedStorage(factory);
  assert.deepEqual(await pendingOf(storage, '/h/1', 7), []);
  await enqueue(storage, '/h/1', 7, 'add', { text: 'Example_Milk' });
  await enqueue(storage, '/h/1', 7, 'add', { text: 'Example_Bread' });
  assert.deepEqual([...factory.databases.get(QUEUE_DB).keys()], [QUEUE_STORE]);
  assert.deepEqual([...factory.databases.get(QUEUE_DB).get(QUEUE_STORE).keys()], ['/h/1']);
  // A second adapter on the same database (another tab) sees the same entries.
  const other = indexedStorage(factory);
  assert.deepEqual((await pendingOf(other, '/h/1', 7)).map(e => e.text), ['Example_Milk', 'Example_Bread']);
  // An add starts with a read of the list (items and suggestions), then posts the item.
  const posted = [];
  const fetch = async (url, init) => {
    if (init.method === 'GET') return { type: 'basic', status: 200, json: async () => ({ items: [], suggestions: [] }) };
    const { text } = JSON.parse(init.body);
    posted.push(text);
    return { type: 'basic', status: 201, json: async () => ({ id: posted.length, text, note: '', done: false, version: 1, removed: false }) };
  };
  const result = await flush({ storage, fetch, scope: '/h/1', member: 7 });
  assert.deepEqual([result.state, result.sent, result.dropped], ['done', 2, []], 'both adds were sent, none dropped');
  assert.deepEqual(posted, ['Example_Milk', 'Example_Bread']);
  assert.equal(factory.databases.get(QUEUE_DB).get(QUEUE_STORE).has('/h/1'), false);
});

test('two writes at once lose neither: each change reads the record the other left', async () => {
  const storage = indexedStorage(fakeIndexedDb());
  await Promise.all(['Example_A', 'Example_B', 'Example_C'].map(text => enqueue(storage, '/h/1', 7, 'add', { text })));
  assert.deepEqual((await pendingOf(storage, '/h/1', 7)).map(e => e.text).sort(), ['Example_A', 'Example_B', 'Example_C']);
});

test('a database that cannot be opened is an error to the caller, which then keeps nothing', async () => {
  for (const options of [{ failOpen: true }, { throwOpen: true }, { blocked: true }]) {
    const storage = indexedStorage(fakeIndexedDb(options));
    await assert.rejects(() => storage.get('/h/1'), /no database/, JSON.stringify(options));
    await assert.rejects(() => enqueue(storage, '/h/1', 7, 'add', { text: 'Example_Milk' }), /no database/);
  }
});

test('the database lets go when the worker deletes it at sign-out, and is opened once per page', async () => {
  const factory = fakeIndexedDb();
  const storage = indexedStorage(factory);
  await storage.get('/h/1');
  await storage.update('/h/1', () => undefined);
  assert.equal(factory.connections.length, 1);
  const [handle] = factory.connections;
  assert.equal(typeof handle.onversionchange, 'function');
  handle.onversionchange();
  assert.equal(handle.closed, true, 'a held connection would stall the delete');
});

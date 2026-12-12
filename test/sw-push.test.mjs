// The push and notificationclick handlers of the service worker, run in a vm
// with a fake registration and fake windows. The rest of the worker is
// untouched by them and has its own tests in sw.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const ORIGIN = 'https://hushaut.example.com';
const SOURCE = readFileSync(join(import.meta.dirname, '..', 'public', 'sw.js'), 'utf8');

/** `windows` are `{ url }`; the fakes record what was done to them. */
function loadWorker({ windows = [] } = {}) {
  const listeners = {};
  const shown = [];
  const opened = [];
  const done = [];
  const clients = windows.map(w => {
    const client = {
      url: w.url,
      focus: async () => { done.push(`focus ${w.url}`); return client; },
      navigate: async url => {
        done.push(`navigate ${w.url} -> ${url}`);
        return client;
      },
    };
    return client;
  });
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    registration: { showNotification: async (title, options) => { shown.push({ title, options }); } },
    clients: { matchAll: async () => clients, openWindow: async url => { opened.push(url); return null; } },
  };
  runInNewContext(`const VERSION = '1.2.3';\n${SOURCE}`, { self, caches: {}, fetch: async () => new Response(''), Response, URL, Date, indexedDB: {} });
  /** Fires an event and waits for what the worker passed to waitUntil. */
  const fire = async (type, event) => {
    const waits = [];
    listeners[type]({ ...event, waitUntil: p => waits.push(p) });
    await Promise.all(waits);
  };
  return { listeners, shown, opened, done, fire };
}

const payload = value => ({ data: { json: () => value } });

test('the worker listens to push and to a tap on a notification, and still to everything it did before', () => {
  const { listeners } = loadWorker();
  for (const type of ['install', 'activate', 'fetch', 'sync', 'push', 'notificationclick']) assert.equal(typeof listeners[type], 'function', type);
});

test('a push shows a notification with the title, the line and the tag, and keeps the path for the tap', async () => {
  const worker = loadWorker();
  await worker.fire('push', payload({ title: 'Neue Ausgabe', body: 'Luca: Example_Shop', path: '/h/2/expenses/7', tag: 'expense-7' }));
  assert.equal(worker.shown.length, 1);
  const [{ title, options }] = worker.shown;
  assert.equal(title, 'Neue Ausgabe');
  assert.equal(options.body, 'Luca: Example_Shop');
  assert.equal(options.tag, 'expense-7');
  assert.equal(options.renotify, true, 'a newer message with the same tag draws attention again');
  assert.deepEqual({ ...options.data }, { path: '/h/2/expenses/7' });
  assert.equal(options.icon, '/static/1.2.3/icons/icon-192.png');
  assert.equal(options.badge, '/static/1.2.3/icons/icon-48.png');
});

test('every push shows something, even one that cannot be read, because a browser requires it', async () => {
  for (const event of [{}, { data: null }, { data: { json: () => { throw new SyntaxError('not json'); } } }, payload(null), payload('text'), payload(42), payload([]), payload({})]) {
    const worker = loadWorker();
    await worker.fire('push', event);
    assert.equal(worker.shown.length, 1);
    assert.equal(worker.shown[0].title, 'hushaut');
    assert.equal(worker.shown[0].options.body, '');
    assert.equal(worker.shown[0].options.tag, undefined);
    assert.equal(worker.shown[0].options.renotify, false);
    assert.deepEqual({ ...worker.shown[0].options.data }, { path: '/' });
  }
});

test('what a payload carries is cut and checked: long texts, a tag with odd characters and a path that leaves the household are not trusted', async () => {
  const worker = loadWorker();
  await worker.fire('push', payload({ title: 'T'.repeat(500), body: 'B'.repeat(5000), path: 'https://evil.example.com/h/1/list', tag: 'a tag with spaces' }));
  const { title, options } = worker.shown[0];
  assert.equal(title.length, 80);
  assert.equal(options.body.length, 160);
  const emoji = loadWorker();
  await emoji.fire('push', payload({ title: `${'T'.repeat(79)}\u{1F600}x`, body: `${'B'.repeat(159)}\u{1F600}x` }));
  assert.equal(emoji.shown[0].title, `${'T'.repeat(79)}\u{1F600}`, 'cut by characters, not in a surrogate pair');
  assert.equal(emoji.shown[0].options.body, `${'B'.repeat(159)}\u{1F600}`);
  assert.equal(options.tag, undefined);
  assert.equal(options.data.path, '/');
  for (const path of ['//evil.example.com/h/1/list', '/h/1/../../admin', '/h/x/list', '/h/1/list?x=1', '/h/1/a/b/c/d', '/other', 42, null, '/h/1/list#x', '/h/1/%2e%2e']) {
    const again = loadWorker();
    await again.fire('push', payload({ title: 'x', path }));
    assert.equal(again.shown[0].options.data.path, '/', String(path));
  }
  for (const path of ['/h/1', '/h/12/list', '/h/3/expenses/99', '/h/3/settle', '/h/3/chores']) {
    const again = loadWorker();
    await again.fire('push', payload({ title: 'x', path }));
    assert.equal(again.shown[0].options.data.path, path);
  }
  const notText = loadWorker();
  await notText.fire('push', payload({ title: { a: 1 }, body: ['x'] }));
  assert.equal(notText.shown[0].title, 'hushaut');
  assert.equal(notText.shown[0].options.body, '');
});

/** A notification the tap is on. */
const tapped = path => ({ notification: { data: { path }, close() { tapped.closed = true; } } });

test('a tap closes the notification and opens the page when no window is open', async () => {
  const worker = loadWorker();
  tapped.closed = false;
  await worker.fire('notificationclick', tapped('/h/2/expenses/7'));
  assert.equal(tapped.closed, true);
  assert.deepEqual(worker.opened, [`${ORIGIN}/h/2/expenses/7`]);
  assert.deepEqual(worker.done, []);
});

test('a tap focuses the window that already shows that page, and opens a new one for any other: a form in an open window is never navigated away', async () => {
  const there = loadWorker({ windows: [{ url: `${ORIGIN}/h/2/expenses/new` }, { url: `${ORIGIN}/h/2/expenses/7` }] });
  await there.fire('notificationclick', tapped('/h/2/expenses/7'));
  assert.deepEqual(there.done, [`focus ${ORIGIN}/h/2/expenses/7`]);
  assert.deepEqual(there.opened, []);
  const form = loadWorker({ windows: [{ url: `${ORIGIN}/h/2/expenses/new` }, { url: `${ORIGIN}/h/2/more` }] });
  await form.fire('notificationclick', tapped('/h/2/list'));
  assert.deepEqual(form.done, [], 'no window is focused or moved');
  assert.deepEqual(form.opened, [`${ORIGIN}/h/2/list`]);
});

test('a tap never takes over a window of another household or of another site: a new window opens', async () => {
  const worker = loadWorker({ windows: [{ url: `${ORIGIN}/h/1/expenses/new` }, { url: 'https://other.example.com/h/2/list' }, { url: `${ORIGIN}/h/22/list` }, { url: `${ORIGIN}/` }] });
  await worker.fire('notificationclick', tapped('/h/2/list'));
  assert.deepEqual(worker.done, []);
  assert.deepEqual(worker.opened, [`${ORIGIN}/h/2/list`]);
});

test('a tap with a bad path opens the start page', async () => {
  const bad = loadWorker();
  await bad.fire('notificationclick', tapped('https://evil.example.com/'));
  assert.deepEqual(bad.opened, [`${ORIGIN}/`]);
  const none = loadWorker();
  await none.fire('notificationclick', { notification: { close() {} } });
  assert.deepEqual(none.opened, [`${ORIGIN}/`]);
});

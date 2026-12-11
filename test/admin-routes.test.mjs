// The administration routes against a fake store that records what it was
// asked: which fields reach the store, which answer leaves, and that no answer
// repeats an address even when the store hands one back. The same routes
// against the real stores and a real server are in admin-server.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routes } from '../src/web/routes/admin.mjs';
import { navFor } from '../src/web/nav.mjs';

const SENTINEL = 'mara@example.com';
const find = (method, path) => routes.find(route => route.method === method && route.path === path);
const NOW = new Date('2026-12-05T14:05:09Z');

/** A members store that records every call, and answers with an address in every object it returns. */
function fakeStores() {
  const calls = [];
  const leaky = extra => ({ email: SENTINEL, address: SENTINEL, signIns: [{ id: 9, address: SENTINEL }], ...extra });
  const record = (name, result) => (...args) => { calls.push([name, ...args]); return typeof result === 'function' ? result(...args) : result; };
  const stored = { id: 2, name: 'Mara', short: 'MA', language: 'en', active: 1, role: 'admin', version: 4 };
  return {
    calls,
    stores: {
      members: {
        add: record('add', leaky({ id: 6, name: 'Olga', short: 'OL', language: 'de', role: 'member', version: 1 })),
        remove: record('remove', leaky({ id: 3 })),
        invite: record('invite', leaky({ id: 5, name: 'Noah', short: 'NO', language: 'de', role: 'member', version: 1 })),
        update: record('update', leaky({ name: 'Mara', short: 'MR', language: 'en', version: 2 })),
        attach: record('attach', leaky({ id: 2 })),
        detach: record('detach', leaky({ id: 12 })),
        setRole: record('setRole', leaky({ role: 'member', version: 99 })),
        setActive: record('setActive', leaky({ active: false, version: 99 })),
        get: record('get', () => leaky(stored)),
        adminList: record('adminList', [{ id: 1, name: 'Luca', short: 'LU', language: 'de', active: 1, role: 'admin', version: 1, signIns: [{ id: 11, address: SENTINEL }] }]),
      },
      household: {
        rename: record('rename', undefined),
        get: record('get', () => ({ id: 2, name: 'Example_Flat', start_month: '2026-12', open_month: '2026-12' })),
      },
      exporter: { data: record('data', () => ({ start: { balances: [] }, carry: [], expenses: [], settlements: [] })) },
    },
  };
}

function context(stores, extra = {}) {
  return {
    member: { id: 1, name: 'Luca', short: 'LU', language: 'en', role: 'admin' },
    language: 'en', version: '0.0.0-test', nav: navFor(['/more']), base: '/h/2', household: { id: 2, name: 'Example_Flat' },
    query: new URLSearchParams(), params: {}, body: {}, now: NOW, stores, t: key => key, ...extra,
  };
}

const run = (method, path, extra) => {
  const { stores, calls } = fakeStores();
  const answer = find(method, path).handler(context(stores, extra));
  return { answer, calls };
};

test('every route of the file is for administrators only, in household scope', () => {
  assert.equal(routes.length, 10);
  for (const route of routes) {
    assert.equal(route.admin, true, `${route.method} ${route.path}`);
    assert.equal(route.scope, undefined, 'household scope is the default');
    assert.ok(!route.path.startsWith('/h/') && !route.path.startsWith('/cal/'));
    assert.deepEqual(Object.keys(route).filter(key => !['method', 'path', 'handler', 'admin'].includes(key)), []);
  }
  assert.deepEqual(routes.map(r => `${r.method} ${r.path}`).sort(), [
    'GET /more/admin',
    'POST /api/members/:id/active',
    'POST /api/members/:id/attach',
    'POST /api/members/:id/remove',
    'POST /api/members/:id/role',
    'POST /api/members/add',
    'POST /api/members/invite',
    'POST /api/signins/:id/remove',
    'PUT /api/household',
    'PUT /api/members/:id',
  ]);
});

test('the page reads the list through the acting administrator and renders it, with the notice only when asked', () => {
  const { answer, calls } = run('GET', '/more/admin', { query: new URLSearchParams('saved=1') });
  assert.equal(answer.kind, 'page');
  assert.equal(answer.status, 200);
  assert.deepEqual(calls.find(c => c[0] === 'adminList'), ['adminList', { by: 1, now: NOW }]);
  assert.match(answer.html, new RegExp(SENTINEL.replace('.', '\\.')));
  assert.match(answer.html, /Example_Flat/);
  assert.match(answer.html, /Saved\./);
  assert.doesNotMatch(run('GET', '/more/admin').answer.html, /Saved\./);
});

test('invite passes exactly six fields to the store and answers without an address', () => {
  const body = { email: 'noah@example.com', name: 'Noah', short: 'NO', language: 'de', role: 'member', admin: true, household_id: 9 };
  const { answer, calls } = run('POST', '/api/members/invite', { body });
  assert.deepEqual(calls[0], ['invite', { email: 'noah@example.com', name: 'Noah', short: 'NO', language: 'de', role: 'member', moved_in: undefined }, { by: 1, now: NOW }]);
  assert.equal(answer.status, 201);
  assert.deepEqual(answer.value, { id: 5, name: 'Noah', short: 'NO', language: 'de', role: 'member' });
});

test('add and remove answer with the person or the id and never an address', () => {
  const add = run('POST', '/api/members/add', { body: { name: 'Olga', short: 'OL', language: 'de', role: 'admin' } });
  assert.deepEqual(add.calls[0], ['add', { name: 'Olga', short: 'OL', language: 'de', moved_in: undefined, moved_out: undefined }, { by: 1, now: NOW }]);
  assert.equal(add.answer.status, 201);
  assert.deepEqual(add.answer.value, { id: 6, name: 'Olga', short: 'OL', language: 'de', moved_in: undefined, moved_out: undefined });
  // A stay in the body goes to the store as it was typed, as for an edit.
  const stay = run('POST', '/api/members/add', { body: { name: 'Olga', short: 'OL', language: 'de', moved_in: '2026-01-05', moved_out: '2026-06-30' } });
  assert.deepEqual(stay.calls[0][1], { name: 'Olga', short: 'OL', language: 'de', moved_in: '2026-01-05', moved_out: '2026-06-30' });
  const remove = run('POST', '/api/members/:id/remove', { params: { id: 3 } });
  assert.deepEqual(remove.calls[0], ['remove', 3, { by: 1, now: NOW }]);
  assert.deepEqual(remove.answer.value, { id: 3 });
});

test('update, attach and remove sign-in answer with the id or the saved fields and never an address', () => {
  const update = run('PUT', '/api/members/:id', { params: { id: 2 }, body: { name: 'Mara', short: 'MR', language: 'en', version: 1, role: 'admin' } });
  assert.deepEqual(update.calls[0], ['update', 2, { name: 'Mara', short: 'MR', language: 'en', version: 1, moved_in: undefined, moved_out: undefined }, { by: 1, now: NOW }]);
  assert.deepEqual(update.answer.value, { name: 'Mara', short: 'MR', language: 'en', version: 2, moved_in: undefined, moved_out: undefined });
  // A stay in the body goes to the store as it was typed: a day sets it, an empty text clears it.
  const stay = run('PUT', '/api/members/:id', { params: { id: 2 }, body: { name: 'Mara', short: 'MR', language: 'en', version: 1, moved_in: '2026-01-05', moved_out: '' } });
  assert.deepEqual(stay.calls[0][2], { name: 'Mara', short: 'MR', language: 'en', version: 1, moved_in: '2026-01-05', moved_out: '' });
  const attach = run('POST', '/api/members/:id/attach', { params: { id: 2 }, body: { email: SENTINEL } });
  assert.deepEqual(attach.calls[0], ['attach', 2, SENTINEL, { by: 1, now: NOW }]);
  assert.deepEqual(attach.answer.value, { id: 2 });
  const detach = run('POST', '/api/signins/:id/remove', { params: { id: 12 } });
  assert.deepEqual(detach.calls[0], ['detach', 12, { by: 1, now: NOW }]);
  assert.deepEqual(detach.answer.value, { id: 12 });
  for (const { answer } of [update, attach, detach]) {
    assert.equal(answer.status, 200);
    assert.doesNotMatch(JSON.stringify(answer.value), /@/);
  }
});

test('role and active answer with what is stored afterwards, so the new version is the stored one', () => {
  const role = run('POST', '/api/members/:id/role', { params: { id: 2 }, body: { role: 'member', version: 3, extra: 1 } });
  assert.deepEqual(role.calls[0], ['setRole', 2, { role: 'member', version: 3 }, { by: 1, now: NOW }]);
  assert.deepEqual(role.answer.value, { role: 'admin', version: 4 }, 'read back, not the return of the store');
  const active = run('POST', '/api/members/:id/active', { params: { id: 2 }, body: { active: false, version: 3 } });
  assert.deepEqual(active.calls[0], ['setActive', 2, { active: false, version: 3 }, { by: 1, now: NOW }]);
  assert.deepEqual(active.answer.value, { active: true, version: 4 });
  for (const { answer } of [role, active]) assert.doesNotMatch(JSON.stringify(answer.value), /@/);
});

test('renaming the household answers with the stored name', () => {
  const { answer, calls } = run('PUT', '/api/household', { body: { name: '  Example_Flat ', other: 1 } });
  assert.deepEqual(calls[0], ['rename', '  Example_Flat ', { by: 1, now: NOW }]);
  assert.deepEqual(answer.value, { name: 'Example_Flat' });
});

test('a store that refuses stops the handler: the refusal reaches the dispatcher unchanged', () => {
  const { stores } = fakeStores();
  stores.members.setRole = () => { throw Object.assign(new Error('x'), { marker: 'refused' }); };
  assert.throws(() => find('POST', '/api/members/:id/role').handler(context(stores, { params: { id: 1 }, body: { role: 'member', version: 1 } })), { marker: 'refused' });
});

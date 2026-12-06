import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTable, lookup } from '../src/web/router.mjs';
import { ROUTES } from '../src/web/routes/index.mjs';

const handler = () => null;

/** A table of GET and POST routes with ids in them. */
const table = buildTable([
  { method: 'GET', path: '/', handler },
  { method: 'GET', path: '/expenses', handler },
  { method: 'GET', path: '/expenses/new', handler },
  { method: 'GET', path: '/expenses/:id', handler },
  { method: 'PUT', path: '/api/expenses/:id', handler },
  { method: 'POST', path: '/api/expenses/:id/remove', handler },
  { method: 'GET', path: '/export/hushaut.json', handler },
]);

test('a path matches on the raw text: no decoding, no trailing slash, no leading zero, no sign, no exponent', () => {
  const hit = path => lookup(table, 'GET', path)?.route?.pattern ?? null;
  assert.equal(hit('/'), '/');
  assert.equal(hit('/expenses'), '/expenses');
  assert.equal(hit('/expenses/new'), '/expenses/new');
  assert.equal(hit('/expenses/1'), '/expenses/:id');
  assert.equal(hit('/expenses/999999999999999'), '/expenses/:id', 'fifteen digits are the longest id');
  assert.equal(hit('/export/hushaut.json'), '/export/hushaut.json');
  for (const path of [
    '/expenses/01', '/expenses/0', '/expenses/1/', '/expenses/%31', '/expenses/1e3', '/expenses/-1', '/expenses/+1', '/expenses/1.5',
    '/expenses/1234567890123456', '/expenses/ 1', '/expenses/1%20', '/expenses/new/', '/expenses/New', '/Expenses/1', '/expenses/', '/expenses//1',
    '/expenses/./1', '/expenses/../expenses/1', '/expenses/1/edit', '//', '/expenses/%2e', '/export/hushaut.json/', '/export/hushaut%2ejson',
  ]) assert.equal(hit(path), null, path);
});

test('a name segment hands over the id as a number, and several ids keep their names', () => {
  const two = buildTable([{ method: 'GET', path: '/a/:one/b/:two', handler }]);
  assert.deepEqual(lookup(two, 'GET', '/a/12/b/345').params, { one: 12, two: 345 });
  assert.deepEqual(lookup(table, 'PUT', '/api/expenses/7').params, { id: 7 });
});

test('a path with another method is a 405 with the methods it has, and HEAD takes the GET route', () => {
  assert.deepEqual(lookup(table, 'DELETE', '/api/expenses/7'), { allowed: ['PUT'] });
  assert.deepEqual(lookup(table, 'POST', '/expenses/3'), { allowed: ['GET', 'HEAD'] });
  assert.equal(lookup(table, 'POST', '/nope'), null);
  assert.equal(lookup(table, 'OPTIONS', '/nope'), null);
  assert.equal(lookup(table, 'HEAD', '/expenses').route.method, 'GET');
  assert.equal(lookup(table, 'HEAD', '/api/expenses/7').allowed.join(), 'PUT');
});

test('a route that does not fit the rules stops the start', () => {
  const route = extra => buildTable([{ method: 'POST', path: '/api/x', handler, ...extra }]);
  assert.ok(route({}));
  assert.throws(() => route({ sameOrigin: false }), /unknown key "sameOrigin"/);
  assert.throws(() => route({ csrf: false }), /unknown key "csrf"/);
  assert.throws(() => route({ method: 'HEAD' }), /unsupported method/);
  assert.throws(() => route({ method: 'TRACE' }), /unsupported method/);
  assert.throws(() => route({ handler: 'no' }), /no handler/);
  assert.throws(() => route({ member: 'yes' }), /member must be/);
  assert.throws(() => route({ body: 'none' }), /body must be json/);
  assert.throws(() => buildTable([{ method: 'GET', path: '/x', handler, body: 'json' }]), /body must be none/);
  assert.ok(route({ body: 'json', member: false }));
  for (const path of ['x', '', '/x/', '/x//y', '/x/:', '/x/:Bad', '/x/a b', '/x/%41', '/x/:a/:a', '/x/..', '/x/.', '/x?y', '/x/*']) {
    assert.throws(() => route({ path }), /route path|segment|slash|parameter/, JSON.stringify(path));
  }
});

test('/healthz and /cal/ are decided before the dispatcher, so a route there stops the start, whatever its method', () => {
  for (const path of ['/healthz', '/cal/test.ics', '/cal/x', '/cal/:id']) {
    for (const method of ['GET', 'POST']) {
      assert.throws(() => buildTable([{ method, path, handler }]), /decided before the dispatcher/, `${method} ${path}`);
    }
  }
  // Only those paths: a name that merely starts alike is an ordinary route.
  assert.equal(buildTable([{ method: 'GET', path: '/calendar', handler }, { method: 'GET', path: '/healthz-x', handler }, { method: 'GET', path: '/cal', handler }]).length, 3);
});

test('a second route with the same method and shape throws, whatever the name of the id', () => {
  assert.throws(() => buildTable([{ method: 'GET', path: '/a/:x', handler }, { method: 'GET', path: '/a/:y', handler }]), /defined twice/);
  assert.throws(() => buildTable([{ method: 'GET', path: '/', handler }, { method: 'GET', path: '/', handler }]), /defined twice/);
  assert.ok(buildTable([{ method: 'GET', path: '/a', handler }, { method: 'POST', path: '/a', handler }]));
});

test('the table the app starts with builds, and holds the pages part B shows', () => {
  const built = buildTable(ROUTES);
  const have = built.map(r => `${r.method} ${r.pattern}`);
  for (const wanted of ['GET /', 'GET /more', 'GET /welcome', 'POST /api/members']) assert.ok(have.includes(wanted), wanted);
  for (const route of built) assert.equal(route.body, route.method === 'GET' ? 'none' : 'json');
  assert.equal(built.find(r => r.pattern === '/welcome').member, false);
  assert.equal(built.find(r => r.pattern === '/').member, true);
  assert.ok(Object.isFrozen(built[0]));
});

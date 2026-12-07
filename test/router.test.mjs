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
  assert.throws(() => route({ member: true }), /unknown key "member"/, 'the member flag is gone: a household route always needs a member');
  assert.throws(() => route({ scope: 'installation' }), /scope must be/);
  assert.throws(() => route({ admin: 'yes' }), /admin and founder must be/);
  assert.throws(() => route({ founder: 1 }), /admin and founder must be/);
  assert.throws(() => route({ admin: true, scope: 'person' }), /admin belongs to a household route/);
  assert.throws(() => route({ founder: true }), /founder belongs to a person route/);
  assert.throws(() => route({ body: 'none' }), /body must be json/);
  assert.throws(() => buildTable([{ method: 'GET', path: '/x', handler, body: 'json' }]), /body must be none/);
  assert.ok(route({ body: 'json', scope: 'person', founder: true }));
  assert.ok(route({ admin: true }));
  // A body limit of its own: a size, on a route that reads a body, up to a mebibyte.
  assert.equal(buildTable([{ method: 'PUT', path: '/x', handler, limit: 5000 }])[0].limit, 5000);
  assert.equal(buildTable([{ method: 'PUT', path: '/x', handler }])[0].limit, undefined);
  for (const limit of [0, -1, 1.5, '5', 1024 * 1024 + 1]) assert.throws(() => route({ method: 'PUT', limit }), /limit must be a size/, String(limit));
  assert.throws(() => route({ method: 'GET', limit: 10 }), /limit must be a size/, 'a GET reads no body');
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

test('a route path written with the household prefix stops the start', () => {
  for (const path of ['/h/1/expenses', '/h/:id/expenses', '/h/x', '/h']) {
    assert.throws(() => buildTable([{ method: 'GET', path, handler }]), /without the \/h\/<id> prefix/, path);
  }
  // Only that prefix: a name that starts with the letter is an ordinary route.
  assert.ok(buildTable([{ method: 'GET', path: '/help', handler }, { method: 'GET', path: '/hx/1', handler }]));
});

test('person and household routes are matched apart, so one path can be both', () => {
  const both = buildTable([
    { method: 'GET', path: '/', handler, scope: 'person' },
    { method: 'GET', path: '/', handler },
    { method: 'GET', path: '/switch', handler, scope: 'person' },
    { method: 'POST', path: '/api/households', handler, scope: 'person', founder: true },
    { method: 'GET', path: '/more/admin', handler, admin: true },
  ]);
  assert.equal(lookup(both, 'GET', '/', 'person').route.scope, 'person');
  assert.equal(lookup(both, 'GET', '/', 'household').route.scope, 'household');
  assert.equal(lookup(both, 'GET', '/').route.scope, 'household', 'household is the default scope of a lookup');
  assert.equal(lookup(both, 'GET', '/switch'), null, 'a person route is not a household route');
  assert.equal(lookup(both, 'GET', '/switch', 'person').route.pattern, '/switch');
  assert.equal(lookup(both, 'POST', '/api/households', 'household'), null);
  assert.equal(lookup(both, 'POST', '/api/households', 'person').route.founder, true);
  assert.equal(lookup(both, 'GET', '/more/admin').route.admin, true);
  assert.deepEqual(lookup(both, 'POST', '/switch', 'person'), { allowed: ['GET', 'HEAD'] });
  assert.equal(lookup(both, 'POST', '/switch', 'household'), null, 'a 405 is for the scope asked');
});

test('a second route with the same method and shape throws, whatever the name of the id', () => {
  assert.throws(() => buildTable([{ method: 'GET', path: '/a/:x', handler }, { method: 'GET', path: '/a/:y', handler }]), /defined twice/);
  assert.throws(() => buildTable([{ method: 'GET', path: '/', handler }, { method: 'GET', path: '/', handler }]), /defined twice/);
  assert.ok(buildTable([{ method: 'GET', path: '/a', handler }, { method: 'POST', path: '/a', handler }]));
});

test('the table the app starts with builds, and holds the pages part B shows', () => {
  const built = buildTable(ROUTES);
  const have = built.map(r => `${r.method} ${r.pattern}`);
  for (const wanted of ['GET /', 'GET /more', 'GET /welcome', 'GET /switch', 'POST /api/households', 'PUT /api/members/me']) assert.ok(have.includes(wanted), wanted);
  for (const route of built) assert.equal(route.body, route.method === 'GET' ? 'none' : 'json');
  const one = (method, pattern, scope) => built.find(r => r.method === method && r.pattern === pattern && r.scope === scope);
  // The sign-in routes belong to a person with no household in the path, and only a founder may use them.
  assert.equal(one('GET', '/welcome', 'person').founder, true);
  assert.equal(one('POST', '/api/households', 'person').founder, true);
  assert.equal(one('GET', '/switch', 'person').founder, false);
  // The root is the choice of household, and the overview of a household is the same path in the other scope.
  assert.ok(one('GET', '/', 'person'));
  assert.ok(one('GET', '/', 'household'));
  // The old sign-up routes are gone with the claim of a member.
  for (const gone of ['POST /api/members', 'POST /api/members/claim', 'POST /api/members/detach']) assert.ok(!have.includes(gone), gone);
  assert.ok(Object.isFrozen(built[0]));
});

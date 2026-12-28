// Workload tokens: who gets in with one, what such a caller may do, and that
// it is all off without the settings. The API server is a function here,
// except in the last tests of the verifier, which talk TLS to a real server.
// Nothing waits on the clock: the verifier's `now` is the test's own.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigError, loadConfig } from '../src/config.mjs';
import { ROUTES } from '../src/web/routes/index.mjs';
import { WORKLOAD_ROUTES, createWorkloadVerifier, postJson } from '../src/web/workload.mjs';
import { LUCA, MARA, withApp } from './fixtures/app.mjs';
import { token as accessToken } from './fixtures/access.mjs';

const dir = mkdtempSync(join(tmpdir(), 'hushaut-workload-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const tokenFile = join(dir, 'token');
const caFile = join(dir, 'ca.crt');
writeFileSync(tokenFile, 'own-token\n');
writeFileSync(caFile, 'Example_CA');

const USER = 'system:serviceaccount:example:example';
const NOW = Date.parse('2026-12-05T14:05:09Z');
const ACCOUNT = { user: USER, email: LUCA, households: [1], via: 'crew' };

/** A token with the shape of a JWT. `n` makes tokens differ; `exp` is in seconds. */
const jwt = (n = 1, exp = NOW / 1000 + 600) => `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify({ exp, n })).toString('base64url')}.c2ln`;

const yes = (over = {}) => ({ status: 201, body: JSON.stringify({ status: { authenticated: true, audiences: ['hushaut'], user: { username: USER }, ...over } }) });

/** A verifier over a fake API server. `answer` is what it says (or throws); `calls` what it was asked; `clock.now` is the time. */
async function verifier(answer = () => yes(), { accounts = [ACCOUNT] } = {}) {
  const calls = [];
  const clock = { now: NOW };
  const verify = await createWorkloadVerifier({
    audience: 'hushaut', accounts, apiUrl: 'https://kubernetes.default.svc', tokenFile, caFile,
    now: () => clock.now,
    post: async (url, options) => {
      calls.push({ url: String(url), ...options });
      return answer(calls.length);
    },
  });
  return { verify, calls, clock };
}

test('a yes from the API server for a listed account answers with its member, households and label', async () => {
  const { verify, calls } = await verifier();
  assert.deepEqual(await verify(jwt()), { email: LUCA, households: [1], via: 'crew' });
  const [call] = calls;
  assert.equal(call.url, 'https://kubernetes.default.svc/apis/authentication.k8s.io/v1/tokenreviews');
  assert.equal(call.headers.authorization, 'Bearer own-token');
  assert.equal(call.ca, 'Example_CA');
  assert.ok(call.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(call.body).spec, { token: jwt(), audiences: ['hushaut'] });
});

const REFUSALS = {
  'another audience in the status': () => yes({ audiences: ['byge'] }),
  'no audience in the status': () => yes({ audiences: undefined }),
  'authenticated false': () => yes({ authenticated: false }),
  'authenticated as a string': () => yes({ authenticated: 'true' }),
  'audiences as a string': () => yes({ audiences: 'hushaut' }),
  'an account that is not listed': () => yes({ user: { username: 'system:serviceaccount:example:other' } }),
  'no user': () => yes({ user: undefined }),
  'the API server down': () => { throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }); },
  'a status of 500': () => ({ status: 500, body: yes().body }),
  'an answer that is not JSON': () => ({ status: 201, body: '<html>' }),
  'an answer without a status': () => ({ status: 201, body: '{}' }),
  'an answer of null': () => ({ status: 201, body: 'null' }),
};

for (const [name, answer] of Object.entries(REFUSALS)) {
  test(`refused: ${name}`, async () => {
    const { verify } = await verifier(answer);
    const unavailable = ['the API server down', 'a status of 500'].includes(name);
    await assert.rejects(verify(jwt()), err => err.constructor.name === (unavailable ? 'WorkloadUnavailable' : 'WorkloadError') && !err.message.includes(jwt()) && !err.message.includes(LUCA));
  });
}

test('the app’s own token is read again for every review, because it is rotated', async () => {
  const { verify, calls } = await verifier();
  await verify(jwt(1));
  writeFileSync(tokenFile, 'rotated-token\n');
  try {
    await verify(jwt(2));
    assert.deepEqual(calls.map(c => c.headers.authorization), ['Bearer own-token', 'Bearer rotated-token']);
  } finally {
    writeFileSync(tokenFile, 'own-token\n');
  }
});

test('a token that is no JWT, has no expiry, is too long or has expired is refused without asking', async () => {
  const { verify, calls } = await verifier();
  const noExp = `a.${Buffer.from('{}').toString('base64url')}.b`;
  for (const bad of ['', 'junk', 'a.b.c', noExp, `${jwt()}, ${jwt()}`, `${jwt()}${'x'.repeat(9000)}`, jwt(1, NOW / 1000), undefined, [jwt()]]) await assert.rejects(verify(bad));
  assert.equal(calls.length, 0);
});

test('a yes is kept for 30 seconds and a no too', async () => {
  const good = await verifier();
  await good.verify(jwt());
  good.clock.now += 29_999;
  await good.verify(jwt());
  assert.equal(good.calls.length, 1);
  good.clock.now += 1;
  await good.verify(jwt());
  assert.equal(good.calls.length, 2);
  const bad = await verifier(() => yes({ authenticated: false }));
  await assert.rejects(bad.verify(jwt()));
  await assert.rejects(bad.verify(jwt()));
  assert.equal(bad.calls.length, 1);
});

test('a kept yes does not outlive the exp of its token', async () => {
  const { verify, calls, clock } = await verifier();
  const short = jwt(1, NOW / 1000 + 10);
  await verify(short);
  clock.now += 10_000;
  await assert.rejects(verify(short), /expired/);
  assert.equal(calls.length, 1);
});

test('unknown tokens are reviewed in a burst of ten and then one a second; a known one is not held back', async () => {
  const { verify, calls, clock } = await verifier(() => yes({ authenticated: false }));
  for (let n = 0; n < 50; n += 1) await assert.rejects(verify(jwt(n)));
  assert.equal(calls.length, 10);
  clock.now += 1000;
  for (let n = 100; n < 150; n += 1) await assert.rejects(verify(jwt(n)));
  assert.equal(calls.length, 11);
  const mixed = await verifier(n => (n === 1 ? yes() : yes({ authenticated: false })));
  await mixed.verify(jwt(0));
  for (let n = 1; n < 30; n += 1) await assert.rejects(mixed.verify(jwt(n)));
  await mixed.verify(jwt(0));
});

test('one peer flooding junk locks out neither another peer nor the API server', async () => {
  const { verify, calls, clock } = await verifier(() => (calls.at(-1).body.includes(jwt(0)) ? yes() : yes({ authenticated: false })));
  let junk = 1;
  for (let second = 0; second < 60; second += 1) {
    clock.now += 1000;
    // The flood has just used what this second gave.
    for (let i = 0; i < 5; i += 1) await assert.rejects(verify(jwt(junk++), '10.0.0.1'));
  }
  assert.ok(calls.length <= 70, `the noisy peer got ${calls.length} reviews in a minute`);
  assert.deepEqual((await verify(jwt(0), '10.0.0.2')).via, 'crew');
});

test('all peers together are bounded too', async () => {
  const { verify, calls } = await verifier(() => yes({ authenticated: false }));
  for (let n = 0; n < 500; n += 1) await assert.rejects(verify(jwt(n), `10.0.${n >> 8}.${n & 255}`));
  assert.equal(calls.length, 50);
});

test('the table of peers is bounded: one pushed out starts again', async () => {
  const { verify, calls, clock } = await verifier(() => yes({ authenticated: false }));
  for (let n = 0; n < 10; n += 1) await assert.rejects(verify(jwt(n), 'first'));
  for (let n = 0; n < 100; n += 1) await assert.rejects(verify(jwt(100 + n), `peer-${n}`));
  // One second on, the peer that was dropped has a full burst again; a kept one would have a single review.
  clock.now += 1000;
  const before = calls.length;
  for (let n = 0; n < 10; n += 1) await assert.rejects(verify(jwt(500 + n), 'first'));
  assert.equal(calls.length - before, 10);
});

test('twenty requests with one fresh token at once, from several peers, share one review', async () => {
  let answer;
  const { verify, calls } = await verifier(() => new Promise(resolve => { answer = resolve; }));
  const all = Array.from({ length: 20 }, (_, i) => verify(jwt(), `peer-${i % 3}`));
  while (!answer) await new Promise(resolve => setImmediate(resolve));
  answer(yes());
  assert.equal((await Promise.all(all)).length, 20);
  assert.equal(calls.length, 1);
});

test('the review is given three seconds and ends when they are over', async () => {
  const over = new AbortController();
  const asked = [];
  let reached;
  const posted = new Promise(resolve => { reached = resolve; });
  const verify = await createWorkloadVerifier({
    audience: 'hushaut', accounts: [ACCOUNT], apiUrl: 'https://kubernetes.default.svc', tokenFile, caFile, now: () => NOW,
    timeout: ms => { asked.push(ms); return over.signal; },
    // An API server that never answers: only the signal ends this.
    post: (url, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
      reached();
    }),
  });
  const result = assert.rejects(verify(jwt()), { name: 'WorkloadUnavailable' });
  await posted;
  over.abort(Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' }));
  await result;
  assert.deepEqual(asked, [3000]);
});

test('the same token asked for twice at once is reviewed once, and the oldest of more than 100 is forgotten', async () => {
  const one = await verifier();
  await Promise.all([one.verify(jwt()), one.verify(jwt())]);
  assert.equal(one.calls.length, 1);
  const many = await verifier();
  for (let n = 0; n <= 100; n += 1) {
    await many.verify(jwt(n));
    many.clock.now += 100;
    if (n >= 9) many.clock.now += 900;
  }
  const asked = many.calls.length;
  await many.verify(jwt(100));
  assert.equal(many.calls.length, asked);
});

test('a token file or CA file that cannot be read stops the start', async () => {
  const options = { audience: 'hushaut', accounts: [ACCOUNT], apiUrl: 'https://kubernetes.default.svc', tokenFile, caFile };
  await assert.rejects(createWorkloadVerifier({ ...options, tokenFile: join(dir, 'none') }), /cannot be read \(ENOENT\)/);
  await assert.rejects(createWorkloadVerifier({ ...options, caFile: join(dir, 'none') }), /cannot be read/);
});

test('TLS is verified against the given CA, and a long answer is cut off', async () => {
  const make = name => {
    const key = join(dir, `${name}.key`);
    const cert = join(dir, `${name}.pem`);
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', `/CN=${name}`, '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
    return { key: readFileSync(key), cert: readFileSync(cert) };
  };
  const mine = make('mine');
  const other = make('other');
  let size = 2;
  const server = createServer(mine, (req, res) => res.writeHead(201).end('x'.repeat(size)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `https://127.0.0.1:${server.address().port}/`;
    const send = ca => postJson(url, { headers: {}, body: '{}', ca, signal: AbortSignal.timeout(3000) });
    assert.deepEqual(await send(mine.cert), { status: 201, body: 'xx' });
    await assert.rejects(send(other.cert), /self.signed|verify/i);
    const before = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    try {
      await assert.rejects(send(other.cert), /self.signed|verify/i, 'the environment cannot switch the check off');
    } finally {
      if (before === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = before;
    }
    size = 200 * 1024;
    await assert.rejects(send(mine.cert), /too large/);
    await assert.rejects(postJson(url, { headers: {}, body: '{}', ca: mine.cert, signal: AbortSignal.abort() }), { name: 'AbortError' });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

const BASE = { PUBLIC_ORIGIN: 'https://hushaut.example.com', CF_ACCESS_TEAM_DOMAIN: 'team.example.com', CF_ACCESS_AUD: 'aud', ALLOWED_EMAILS: LUCA };
const ON = { WORKLOAD_AUDIENCE: 'hushaut', WORKLOAD_ACCOUNTS: JSON.stringify([{ ...ACCOUNT, email: 'Luca@Example.com' }]) };

test('workload tokens are off without settings, and complete settings have the in-cluster defaults', () => {
  assert.equal(loadConfig(BASE).workload, null);
  assert.deepEqual(loadConfig({ ...BASE, ...ON }).workload, {
    audience: 'hushaut',
    accounts: [ACCOUNT],
    apiUrl: 'https://kubernetes.default.svc',
    tokenFile: '/var/run/secrets/kubernetes.io/serviceaccount/token',
    caFile: '/var/run/secrets/kubernetes.io/serviceaccount/ca.crt',
  });
});

test('half a setup or a wrong one stops the start, and no message repeats the address', () => {
  const bad = accounts => ({ ...ON, WORKLOAD_ACCOUNTS: typeof accounts === 'string' ? accounts : JSON.stringify(accounts) });
  const cases = [
    { WORKLOAD_AUDIENCE: 'hushaut' },
    { WORKLOAD_ACCOUNTS: ON.WORKLOAD_ACCOUNTS },
    { WORKLOAD_API_URL: 'https://kubernetes.default.svc' },
    { WORKLOAD_API_TOKEN_FILE: '/x' },
    { WORKLOAD_API_CA_FILE: '/x' },
    { ...ON, WORKLOAD_API_URL: 'http://kubernetes.default.svc' },
    { ...ON, WORKLOAD_API_URL: 'nonsense' },
    ...['username', 'password'].map(part => ({ ...ON, WORKLOAD_API_URL: Object.assign(new URL('https://kubernetes.default.svc'), { [part]: 'example' }).href })),
    bad('{'), bad([]), bad({}), bad([null]),
    bad([{ user: USER, email: LUCA, households: [1] }]),
    bad([{ ...ACCOUNT, admin: true }]),
    bad([ACCOUNT, ACCOUNT]),
    bad([{ ...ACCOUNT, user: '' }]),
    bad([{ ...ACCOUNT, email: 'nobody' }]),
    bad([{ ...ACCOUNT, households: [] }]),
    bad([{ ...ACCOUNT, households: ['1'] }]),
    bad([{ ...ACCOUNT, via: '<b>' }]),
  ];
  for (const env of cases) assert.throws(() => loadConfig({ ...BASE, ...env }), err => err instanceof ConfigError && !err.message.includes(LUCA), JSON.stringify(env));
  assert.throws(() => loadConfig({ AUTH_MODE: 'none', ...ON }), /AUTH_MODE=access/);
});

/**
 * The app with workload tokens on: Luca and Mara in household 1, and Luca
 * alone in household 2, which the account is not configured for. `ask` sends a
 * request as the workload does: the token, and none of the browser's headers.
 */
async function withWorkload(body, { answer, routes } = {}) {
  const { verify, calls } = await verifier(answer);
  await withApp(async env => {
    const now = new Date(NOW);
    const one = env.stores.access.createHousehold({ email: LUCA, household: 'Example_Home', name: 'Luca', short: 'LU', language: 'en' }, now);
    env.stores.forHousehold(1).members.invite({ email: MARA, name: 'Mara', short: 'MA', language: 'en', role: 'member' }, { by: one.member, now });
    env.stores.access.createHousehold({ email: LUCA, household: 'Example_Other', name: 'Luca', short: 'LU', language: 'en' }, now);
    const ask = (path, { method = 'GET', token = jwt(), headers = {}, body: sent } = {}) => env.call(path, {
      method, jwt: null, site: null, body: sent,
      headers: { 'x-workload-token': token, ...(sent === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    });
    await body({ ...env, ask, calls });
  }, { verifyWorkload: verify, routes });
}

const EXPENSE = { client_id: '00000000-0000-4000-8000-000000000001', amount: 1250, purpose: 'Example bread', day: '2026-12-05', category: 'groceries', paid_by: 1, split: { mode: 'equal', members: [1, 2] } };
const EVENT = { client_id: '00000000-0000-4000-8000-000000000002', title: 'Example dinner', start_day: '2026-12-06', end_day: '2026-12-06' };

const rows = db => db.get('SELECT total_changes() AS n').n;

test('every allowed read answers, changes nothing and holds no address and no secret', () => withWorkload(async ({ ask, db, stores, lines }) => {
  stores.forHousehold(1).feeds.issue({ by: 1, now: new Date(NOW) });
  const added = await ask('/h/1/api/expenses', { method: 'POST', body: EXPENSE });
  assert.equal(added.status, 201, added.body);
  const before = rows(db);
  for (const path of ['/api/households', '/h/1/api/household', '/h/1/api/balance', '/h/1/api/expenses', '/h/1/api/expenses/1', '/h/1/api/list', '/h/1/api/chores', '/h/1/api/events?from=2026-12-01&to=2026-12-31']) {
    const res = await ask(path);
    assert.equal(res.status, 200, `${path} ${res.body}`);
    assert.doesNotMatch(res.body, /@|token|feed|cookie|session/i, path);
    assert.equal(res.headers['set-cookie'], undefined);
    assert.doesNotMatch(lines.join('\n'), /eyJ|@/);
  }
  assert.equal(rows(db), before);
}));

test('only the households of the account are there', () => withWorkload(async ({ ask }) => {
  assert.deepEqual(JSON.parse((await ask('/api/households')).body).households.map(h => h.id), [1]);
  assert.equal((await ask('/h/2/api/list')).status, 404);
  assert.equal((await ask('/h/2/api/list', { method: 'POST', body: { text: 'Milk' } })).status, 404);
}));

test('every other method and route is refused, new ones included', () => {
  const extra = { method: 'GET', path: '/api/brand-new', handler: () => assert.fail('reached') };
  return withWorkload(async ({ ask, db }) => {
    const before = rows(db);
    const all = [...ROUTES, extra].map(route => {
      const scope = route.scope ?? 'household';
      return { key: `${route.method} ${scope} ${route.path}`, method: route.method, path: `${scope === 'household' ? '/h/1' : ''}${route.path.replace(/:\w+/g, '1')}` };
    });
    const closed = all.filter(route => !WORKLOAD_ROUTES.has(route.key));
    assert.equal(all.length - closed.length, WORKLOAD_ROUTES.size, 'every entry of the allow list is a route');
    const others = ['/h/1/', '/', '/static/app.css', '/manifest.webmanifest', '/sw.js', '/favicon.ico', '/list', '/h/1/nothing'].map(path => ({ method: 'GET', path }));
    for (const method of ['HEAD', 'OPTIONS', 'PUT', 'PATCH', 'DELETE']) others.push({ method, path: '/h/1/api/list' });
    others.push({ method: 'POST', path: '/share' }, { method: 'POST', path: '/h/1/api/balance' });
    for (const { method, path } of [...closed, ...others]) {
      const res = await ask(path, { method, ...(['GET', 'HEAD', 'OPTIONS'].includes(method) ? {} : { body: {} }) });
      assert.equal(res.status, 403, `${method} ${path}`);
    }
    assert.equal(rows(db), before);
  }, { routes: [...ROUTES, extra] });
});

test('the three adds work, stay the member’s own, and say through whom they came', () => withWorkload(async ({ ask, call, db, stores }) => {
  const listed = await ask('/h/1/api/list', { method: 'POST', body: { text: 'Milk' } });
  assert.equal(listed.status, 201);
  assert.equal(JSON.parse(listed.body).via, 'crew');
  assert.equal((await ask('/h/1/api/expenses', { method: 'POST', body: EXPENSE })).status, 201);
  const event = await ask('/h/1/api/events', { method: 'POST', body: EVENT });
  assert.equal(event.status, 201, event.body);
  assert.deepEqual(db.all("SELECT entity, member_id, via FROM op WHERE via IS NOT NULL ORDER BY id").map(r => ({ ...r })), [
    { entity: 'list', member_id: 1, via: 'crew' }, { entity: 'expense', member_id: 1, via: 'crew' }, { entity: 'event', member_id: 1, via: 'crew' },
  ]);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member').n, 3, 'no member was made for the program');
  assert.equal(stores.forHousehold(1).expenses.get(1).created_by, 1);
  assert.equal(stores.forHousehold(1).list.get(1).via, 'crew');
  for (const [path, text] of [
    ['/h/1/list', 'Luca (via crew)'], ['/h/1/expenses/1', '(via crew)'], ['/h/1/calendar/1', '(via crew)'], ['/h/1/', '(via crew)'],
  ]) {
    const res = await call(path);
    assert.equal(res.status, 200, path);
    assert.ok(res.body.includes(text), `${path} shows ${text}`);
  }
  // By hand: nothing says "via".
  await call('/h/1/api/list', { method: 'POST', body: { text: 'Bread' } });
  assert.equal('via' in stores.forHousehold(1).list.get(2), false);
}));

test('a booking that would also take items off the list is refused', () => withWorkload(async ({ ask, db }) => {
  await ask('/h/1/api/list', { method: 'POST', body: { text: 'Milk' } });
  const res = await ask('/h/1/api/expenses', { method: 'POST', body: { ...EXPENSE, finish_list: [1] } });
  assert.equal(res.status, 403);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM expense').n, 0);
}));

test('a token together with an Access assertion is refused, whether either is good or not', () => withWorkload(async ({ ask, calls }) => {
  for (const assertion of [accessToken(), 'junk']) {
    assert.equal((await ask('/h/1/api/list', { headers: { 'cf-access-jwt-assertion': assertion } })).status, 403);
  }
  assert.equal(calls.length, 0);
}));

test('a header that does not verify opens nothing and skips no check, with or without the browser headers', () => withWorkload(async ({ ask, call, db, lines }) => {
  for (const token of ['', 'junk', jwt()]) {
    assert.equal((await ask('/h/1/api/list', { token })).status, 403);
    assert.equal((await ask('/h/1/api/list', { token, method: 'POST', body: { text: 'Milk' } })).status, 403);
    assert.equal((await call('/h/1/api/list', { method: 'POST', jwt: null, site: null, headers: { 'x-workload-token': token, 'content-type': 'application/json' }, body: { text: 'Milk' } })).status, 403);
  }
  assert.equal(db.get('SELECT COUNT(*) AS n FROM list_item').n, 0);
  assert.doesNotMatch(lines.join('\n'), /eyJ/);
}, { answer: () => yes({ authenticated: false }) }));

test('no answer from the API server, or too many unknown tokens, is a 503 that says when to come back, and no other way in', () => withWorkload(async ({ ask, db }) => {
  const res = await ask('/h/1/api/list', { method: 'POST', body: { text: 'Milk' } });
  assert.equal(res.status, 503);
  assert.equal(res.headers['retry-after'], '5');
  assert.equal(typeof JSON.parse(res.body).error, 'string');
  for (let n = 0; n < 12; n += 1) await ask('/h/1/api/list', { token: jwt(n + 10) });
  const limited = await ask('/h/1/api/list', { token: jwt(99) });
  assert.equal(limited.status, 503);
  assert.equal(limited.headers['retry-after'], '1');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM list_item').n, 0);
}, { answer: () => { throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' }); } }));

test('a status of 500 or 429 from the API server is a 503, a clear no stays a 403', async () => {
  for (const [answer, status] of [[{ status: 500, body: '' }, 503], [{ status: 429, body: '' }, 503], [{ status: 403, body: '' }, 403], [yes({ authenticated: false }), 403]]) {
    await withWorkload(async ({ ask }) => assert.equal((await ask('/h/1/api/list')).status, status), { answer: () => answer });
  }
});

test('adding what somebody checked off opens it again, as a person’s add does, and the history says who did it', () => withWorkload(async ({ ask, call, db }) => {
  await call('/h/1/api/list', { method: 'POST', body: { text: 'Milk' } });
  await call('/h/1/api/list/1/check', { method: 'POST', body: { version: 1 } });
  const res = await ask('/h/1/api/list', { method: 'POST', body: { text: 'Milk' } });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).done, false);
  assert.deepEqual({ ...db.get('SELECT action, member_id, via FROM op ORDER BY id DESC LIMIT 1') }, { action: 'uncheck', member_id: 1, via: 'crew' });
}));

// 4: the export
test('the JSON export says which entries a program made', () => withWorkload(async ({ ask, call }) => {
  await ask('/h/1/api/list', { method: 'POST', body: { text: 'Milk' } });
  await ask('/h/1/api/expenses', { method: 'POST', body: EXPENSE });
  await ask('/h/1/api/events', { method: 'POST', body: EVENT });
  await call('/h/1/api/list', { method: 'POST', body: { text: 'Bread' } });
  const data = JSON.parse((await call('/h/1/export/hushaut.json')).body);
  assert.deepEqual([data.expenses[0].via, data.events[0].via, data.list[0].via], ['crew', 'crew', 'crew']);
  assert.equal('via' in data.list[1], false);
}));

test('without the settings the header is nothing: Access decides, and the origin check stays', () => withApp(async ({ call, stores }) => {
  stores.access.createHousehold({ email: LUCA, household: 'Example_Home', name: 'Luca', short: 'LU', language: 'en' }, new Date(NOW));
  const headers = { 'x-workload-token': jwt() };
  assert.equal((await call('/h/1/api/list', { jwt: null, headers })).status, 403);
  assert.equal((await call('/h/1/api/list', { headers })).status, 200);
  assert.equal((await call('/h/1/api/list', { method: 'POST', site: null, headers: { ...headers, 'content-type': 'application/json' }, body: { text: 'Milk' } })).status, 403);
}));

test('a founder’s account without a household of its own gets nothing, and no right to start one', async () => {
  const { verify } = await verifier(undefined, { accounts: [{ ...ACCOUNT, households: [9] }] });
  await withApp(async ({ call, stores }) => {
    stores.access.createHousehold({ email: LUCA, household: 'Example_Home', name: 'Luca', short: 'LU', language: 'en' }, new Date(NOW));
    assert.equal((await call('/api/households', { jwt: null, headers: { 'x-workload-token': jwt() } })).status, 403);
  }, { verifyWorkload: verify });
});

test('an account whose address is no member gets nothing', async () => {
  const { verify } = await verifier(undefined, { accounts: [{ ...ACCOUNT, email: 'nora@example.com' }] });
  await withApp(async ({ call, stores }) => {
    stores.access.createHousehold({ email: LUCA, household: 'Example_Home', name: 'Luca', short: 'LU', language: 'en' }, new Date(NOW));
    const as = { jwt: null, headers: { 'x-workload-token': jwt() } };
    assert.equal((await call('/api/households', as)).status, 403);
    assert.equal((await call('/h/1/api/list', as)).status, 404);
  }, { verifyWorkload: verify });
});

test('the others are told that a program added it in the member’s name', async () => {
  const { verify } = await verifier();
  const seen = [];
  await withApp(async ({ call, stores }) => {
    stores.access.createHousehold({ email: LUCA, household: 'Example_Home', name: 'Luca', short: 'LU', language: 'en' }, new Date(NOW));
    const res = await call('/h/1/api/list', { method: 'POST', jwt: null, site: null, headers: { 'x-workload-token': jwt(), 'content-type': 'application/json' }, body: { text: 'Milk' } });
    assert.equal(res.status, 201);
    assert.deepEqual(seen, ['Luca (via crew)']);
  }, { verifyWorkload: verify, push: () => ({ publicKey: 'Example_Key', notifier: { afterWrite: ({ member }) => seen.push(member.name) } }) });
});

// The HTTP client: one origin, no redirect, limits, headers, and the token
// that is renewed once when the app refuses it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient, MAX_ANSWER_BYTES } from '../src/client.mjs';
import { loadConfig } from '../src/config.mjs';
import { createTokens } from '../src/token.mjs';
import { PROFILE, stubApp, tempDir, tokenScript } from './harness.mjs';

const clientFor = (url, env = {}, tokens = null) => createClient({ config: loadConfig({ HUSHAUT_URL: url, ...env }), tokens });
const tokenOf = n => `Example${String(n).padStart(12, 'x')}Token`;

test('a read sends the headers of an API call and none of a write; a write adds the origin and a JSON body', async () => {
  const stub = await stubApp(() => ({ json: { ok: true } }));
  try {
    const client = clientFor(stub.url);
    assert.deepEqual((await client.request('GET', '/h/1/api/household')).data, { ok: true });
    await client.request('POST', '/h/1/api/list', { text: 'Example_Milk' });
    const [read, write] = stub.seen;
    assert.equal(read.headers['x-requested-with'], 'hushaut-mcp');
    assert.match(read.headers['user-agent'], /^hushaut-mcp\/\d/);
    assert.equal(read.headers.origin, undefined);
    assert.equal(write.headers.origin, stub.url);
    assert.equal(write.headers['content-type'], 'application/json');
    assert.deepEqual(write.body, { text: 'Example_Milk' });
    assert.equal(read.headers['cf-access-token'], undefined, 'no token without a token command');
  } finally {
    await stub.close();
  }
});

test('a redirect is not followed, not even to the same origin, and counts as a refused sign-in', async () => {
  const other = await stubApp(() => ({ json: { reached: true } }));
  const stub = await stubApp(() => ({ status: 302, headers: { location: `${other.url}/login` }, text: '' }));
  try {
    const res = await clientFor(stub.url).request('GET', '/h/1/api/balance');
    assert.equal(res.status, 302);
    assert.equal(other.seen.length, 0, 'the other host was never called');
    assert.equal(stub.seen.length, 1);
  } finally {
    await stub.close();
    await other.close();
  }
});

test('only the configured origin is called: a path that would leave it is refused before any request', async () => {
  const stub = await stubApp(() => ({ json: {} }));
  try {
    const client = clientFor(stub.url);
    await assert.rejects(client.request('GET', 'http://127.0.0.1:9/h/1/api/x'), TypeError);
    await assert.rejects(client.request('GET', '//evil.example.com/h/1'), TypeError);
    assert.equal(stub.seen.length, 0);
  } finally {
    await stub.close();
  }
});

test('an answer over the limit is dropped, a hanging one times out, and a closed port is a network problem', async () => {
  const big = await stubApp(() => ({ text: `{"a":"${'x'.repeat(MAX_ANSWER_BYTES)}"}` }));
  const hang = await stubApp(() => ({ hang: true }));
  const html = await stubApp(() => ({ status: 200, text: '<html>not json</html>' }));
  const closed = await stubApp(() => ({}));
  const closedUrl = closed.url;
  await closed.close();
  // The timer of AbortSignal.timeout does not hold the event loop: this one does.
  const hold = setTimeout(() => {}, 10_000);
  try {
    assert.deepEqual(await clientFor(big.url).request('GET', '/h/1/api/x'), { status: 0, data: null, problem: 'too_large' });
    const slow = await clientFor(hang.url, { HUSHAUT_REQUEST_TIMEOUT_MS: '500' }).request('GET', '/h/1/api/x');
    assert.deepEqual([slow.status, slow.problem], [0, 'timeout']);
    assert.deepEqual((await clientFor(closedUrl).request('GET', '/h/1/api/x')).problem, 'network');
    assert.deepEqual((await clientFor(html.url).request('GET', '/h/1/api/x')).problem, 'unreadable');
  } finally {
    clearTimeout(hold);
    await Promise.all([big.close(), hang.close(), html.close()]);
  }
});

test('the token goes in the named header; a 401 or 403 renews it once and asks again, and a second refusal is passed on', async () => {
  const dir = tempDir();
  const stub = await stubApp((req, body, n) => ({ status: req.headers['cf-access-token'] === tokenOf(2) ? 200 : 401, json: n ? { n } : {} }));
  try {
    const script = tokenScript(dir.path, [tokenOf(1), tokenOf(2)]);
    const config = loadConfig({ HUSHAUT_URL: stub.url });
    const client = createClient({ config, tokens: createTokens({ command: script.argv, timeoutMs: 5000 }) });
    const res = await client.request('POST', '/h/1/api/list', { text: 'Example_Milk' });
    assert.equal(res.status, 200);
    assert.deepEqual(stub.seen.map(s => s.headers['cf-access-token']), [tokenOf(1), tokenOf(2)]);
    assert.equal(script.runs(), 2);
    // The renewed token is kept: the next request does not run the command.
    await client.request('GET', '/h/1/api/balance');
    assert.equal(script.runs(), 2);

    // A refusal that stays is passed on after one renewal, not a loop.
    const refusing = await stubApp(() => ({ status: 403, text: '<html>Access denied</html>' }));
    try {
      const again = tokenScript(dir.path, [tokenOf(3)], 'again.mjs');
      const second = createClient({ config: loadConfig({ HUSHAUT_URL: refusing.url }), tokens: createTokens({ command: again.argv, timeoutMs: 5000 }) });
      assert.equal((await second.request('GET', '/h/1/api/balance')).status, 403);
      assert.equal(refusing.seen.length, 2);
      assert.equal(again.runs(), 2);
    } finally {
      await refusing.close();
    }

    // A 403 in the app's own JSON is an answer (a person in no household), not an ended token: no second command run.
    const answering = await stubApp(() => ({ status: 403, json: { error: 'no household' } }));
    try {
      const once = tokenScript(dir.path, [tokenOf(4)], 'once.mjs');
      const third = createClient({ config: loadConfig({ HUSHAUT_URL: answering.url }), tokens: createTokens({ command: once.argv, timeoutMs: 5000 }) });
      assert.equal((await third.request('GET', '/api/households')).status, 403);
      assert.equal(answering.seen.length, 1);
      assert.equal(once.runs(), 1);
    } finally {
      await answering.close();
    }
  } finally {
    await stub.close();
    dir.remove();
  }
});

test('a write the app did not carry out is repeated once with the new token, with the same body', async () => {
  const dir = tempDir();
  const stub = await stubApp(req => ({ status: req.headers['my-token'] === tokenOf(2) ? 201 : 403, json: { id: 1 } }));
  try {
    const script = tokenScript(dir.path, [tokenOf(1), tokenOf(2)]);
    const client = createClient({ config: loadConfig({ HUSHAUT_URL: stub.url, HUSHAUT_TOKEN_HEADER: 'my-token' }), tokens: createTokens({ command: script.argv, timeoutMs: 5000 }) });
    const res = await client.request('POST', '/h/1/api/expenses', { client_id: 'example-client-id-0001', amount: 100 });
    assert.equal(res.status, 201);
    assert.deepEqual(stub.seen.map(s => s.body), [{ client_id: 'example-client-id-0001', amount: 100 }, { client_id: 'example-client-id-0001', amount: 100 }]);
  } finally {
    await stub.close();
    dir.remove();
  }
});

test('a token command that fails rejects the request without sending it', async () => {
  const dir = tempDir();
  const stub = await stubApp(() => ({ json: PROFILE }));
  try {
    const script = tokenScript(dir.path, [{ exit: 2 }]);
    const client = createClient({ config: loadConfig({ HUSHAUT_URL: stub.url }), tokens: createTokens({ command: script.argv, timeoutMs: 5000 }) });
    await assert.rejects(client.request('GET', '/h/1/api/household'), /failed \(exit 2\)/);
    assert.equal(stub.seen.length, 0);
  } finally {
    await stub.close();
    dir.remove();
  }
});

test('a refused request invalidates the token it sent, not whatever is cached by then', async () => {
  const stub = await stubApp((req) => ({ status: req.headers['cf-access-token'] === tokenOf(2) ? 200 : 401, json: {} }));
  try {
    const dropped = [];
    const tokens = { get: async () => (dropped.length === 0 ? tokenOf(1) : tokenOf(2)), invalidate: token => dropped.push(token) };
    assert.equal((await clientFor(stub.url, {}, tokens).request('GET', '/h/1/api/balance')).status, 200);
    assert.deepEqual(dropped, [tokenOf(1)]);
  } finally {
    await stub.close();
  }
});

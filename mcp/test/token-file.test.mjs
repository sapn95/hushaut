// HUSHAUT_TOKEN_FILE: which addresses it accepts, that the file is read for
// every request, and that the token goes nowhere but to the configured origin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClient } from '../src/client.mjs';
import { ConfigError, loadConfig } from '../src/config.mjs';
import { createFileTokens } from '../src/token.mjs';
import { session, stubApp, tempDir, wordsOf } from './harness.mjs';

const load = env => loadConfig({ HUSHAUT_URL: 'http://hushaut.example.svc:8080', HUSHAUT_TOKEN_FILE: '/x/token', ...env });

test('with a token file, http is accepted for cluster names and the header is fixed', () => {
  for (const url of ['http://hushaut.example.svc', 'http://hushaut.example.svc.cluster.local:8080', 'http://127.0.0.1:8080', 'https://hushaut.example.com']) {
    const config = load({ HUSHAUT_URL: url });
    assert.equal(config.tokenHeader, 'x-workload-token');
    assert.equal(config.tokenFile, '/x/token');
  }
});

test('any other http address is refused, and a cluster name without a token file too', () => {
  for (const url of ['http://hushaut.example.com', 'http://svc.example.com', 'http://hushaut.svc.example.com', 'http://evilsvc', 'http://hushaut.cluster.local', 'http://a.svc.cluster.local.example.com']) {
    assert.throws(() => load({ HUSHAUT_URL: url }), ConfigError, url);
  }
  assert.throws(() => loadConfig({ HUSHAUT_URL: 'http://hushaut.example.svc' }), ConfigError);
});

test('a token file with a token command or a token header stops the start', () => {
  assert.throws(() => load({ HUSHAUT_TOKEN_COMMAND: 'tool' }), /not both/);
  assert.throws(() => load({ HUSHAUT_TOKEN_HEADER: 'cf-access-token' }), ConfigError);
});

test('the file is read for every request, and a redirect is not followed', async () => {
  const dir = tempDir();
  try {
    const file = join(dir.path, 'token');
    const tokens = createFileTokens({ file });
    const sent = [];
    const client = createClient({
      config: load({ HUSHAUT_TOKEN_FILE: file }),
      tokens,
      fetchImpl: async (url, options) => {
        sent.push({ host: url.host, token: options.headers['x-workload-token'], redirect: options.redirect });
        return new Response('', { status: 302, headers: { location: 'http://other.example.com/' } });
      },
    });
    writeFileSync(file, 'first-token-000000\n');
    assert.equal((await client.request('GET', '/api/households')).status, 302);
    writeFileSync(file, 'second-token-00000\n');
    await client.request('GET', '/api/households');
    assert.deepEqual(sent.map(s => s.token), ['first-token-000000', 'first-token-000000', 'second-token-00000', 'second-token-00000']);
    assert.ok(sent.every(s => s.host === 'hushaut.example.svc:8080' && s.redirect === 'manual'));
  } finally {
    dir.remove();
  }
});

test('a missing, empty or oversized file is a fixed message without the path', async () => {
  const dir = tempDir();
  try {
    const file = join(dir.path, 'token');
    const tokens = createFileTokens({ file });
    await assert.rejects(tokens.get(), { message: 'the token file cannot be read' });
    for (const text of ['', 'x'.repeat(9000), 'two words that are long', `${'x'.repeat(8192)}\nsecond`]) {
      writeFileSync(file, text);
      await assert.rejects(tokens.get(), { message: 'the token file holds no usable token' });
    }
  } finally {
    dir.remove();
  }
});

test('a 503 of the app says try again, never that there is no household, and a write was not saved', async () => {
  const stub = await stubApp(() => ({ status: 503, json: { error: 'x' } }));
  const dir = tempDir();
  try {
    const file = join(dir.path, 'token');
    writeFileSync(file, 'first-token-000000');
    const s = await session({ HUSHAUT_URL: stub.url, HUSHAUT_TOKEN_FILE: file });
    for (const [name, args] of [['hushaut_households', {}], ['hushaut_list', {}], ['hushaut_list_add', { name: 'Example_Tea', household: 1 }]]) {
      const result = await s.tool(name, args);
      assert.equal(result.isError, true, name);
      assert.match(wordsOf(result), /try again/i, name);
      assert.doesNotMatch(wordsOf(result), /no household|may or may not/i, name);
    }
  } finally {
    dir.remove();
    await stub.close();
  }
});

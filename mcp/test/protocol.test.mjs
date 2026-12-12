// The protocol: framing, version negotiation, errors, and the rule that
// nothing but protocol messages goes to the output. The last tests start the
// real command as a child process and read its standard output byte by byte.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { MAX_LINE_BYTES, SUPPORTED_VERSIONS, createProtocol, serve } from '../src/protocol.mjs';
import { TOOLS } from '../src/tools.mjs';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, tokenScript } from './harness.mjs';

const BIN = fileURLToPath(new URL('../bin/hushaut-mcp.mjs', import.meta.url));

/** A protocol over a fake tool, with what it sent and logged. */
function fake(run = async () => ({ content: [{ type: 'text', text: 'ok' }], structuredContent: { a: 1 } })) {
  const sent = [];
  const logs = [];
  const tool = { name: 'fake_tool', title: 'Fake', description: 'A fake tool for the test.', inputSchema: { type: 'object', properties: { n: { type: 'integer' } }, additionalProperties: false }, annotations: { readOnlyHint: true }, run };
  const protocol = createProtocol({ tools: [tool], ctx: {}, send: m => sent.push(m), log: line => logs.push(line) });
  const say = message => protocol.handle(typeof message === 'string' ? message : JSON.stringify(message));
  return { sent, logs, say, protocol };
}
const init = (version = '2025-06-18') => ({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: version, capabilities: {}, clientInfo: { name: 'test', version: '1' } } });

test('initialize answers with the client\'s revision when it is one of ours, and with our newest when it is not', async () => {
  assert.deepEqual(SUPPORTED_VERSIONS, ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']);
  for (const version of SUPPORTED_VERSIONS) {
    const { sent, say } = fake();
    await say(init(version));
    assert.equal(sent[0].result.protocolVersion, version);
    assert.deepEqual(sent[0].result.capabilities, { tools: { listChanged: false } });
    assert.equal(sent[0].result.serverInfo.name, 'hushaut-mcp');
    assert.equal(sent[0].id, 'init');
  }
  for (const odd of ['2030-01-01', '1999-01-01', 'latest']) {
    const { sent, say } = fake();
    await say(init(odd));
    assert.equal(sent[0].result.protocolVersion, SUPPORTED_VERSIONS[0], odd);
  }
  const { sent, say } = fake();
  await say({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(sent[0].error.code, -32602);
});

test('the fields of a revision: title and structuredContent from 2025-06-18, annotations from 2025-03-26, instructions from 2025-03-26', async () => {
  const shape = async version => {
    const { sent, say } = fake();
    await say(init(version));
    await say({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    await say({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'fake_tool', arguments: {} } });
    return { init: sent[0].result, tool: sent[1].result.tools[0], call: sent[2].result };
  };
  const newest = await shape('2025-11-25');
  assert.deepEqual([newest.tool.title, typeof newest.tool.annotations, typeof newest.init.instructions, newest.call.structuredContent], ['Fake', 'object', 'string', { a: 1 }]);
  const mid = await shape('2025-03-26');
  assert.deepEqual([mid.tool.title, typeof mid.tool.annotations, typeof mid.init.instructions, mid.call.structuredContent], [undefined, 'object', 'string', undefined]);
  const oldest = await shape('2024-11-05');
  assert.deepEqual([oldest.tool.title, oldest.tool.annotations, oldest.init.instructions, oldest.call.structuredContent], [undefined, undefined, undefined, undefined]);
  assert.deepEqual(Object.keys(oldest.tool).sort(), ['description', 'inputSchema', 'name']);
});

test('malformed JSON is -32700, a non-request is -32600, an unknown method is -32601, a notification is never answered', async () => {
  const { sent, say } = fake();
  await say('{not json');
  await say('"a string"');
  await say('42');
  await say('null');
  await say('[{"jsonrpc":"2.0","id":1,"method":"ping"}]');
  await say({ id: 1, method: 'ping' });
  await say({ jsonrpc: '2.0', id: null, method: 'ping' });
  await say({ jsonrpc: '2.0', id: { a: 1 }, method: 'ping' });
  await say({ jsonrpc: '2.0', id: 4 });
  await say({ jsonrpc: '2.0', id: 5, method: 7 });
  assert.deepEqual(sent.map(m => [m.id, m.error.code]), [[null, -32700], [null, -32600], [null, -32600], [null, -32600], [null, -32600], [1, -32600], [null, -32600], [null, -32600], [4, -32600], [5, -32600]]);
  sent.length = 0;
  await say(init());
  await say({ jsonrpc: '2.0', id: 'a', method: 'resources/list' });
  await say({ jsonrpc: '2.0', id: 'b', method: 'prompts/list' });
  await say({ jsonrpc: '2.0', id: 'c', method: 'logging/setLevel', params: { level: 'info' } });
  assert.deepEqual(sent.slice(1).map(m => [m.id, m.error.code]), [['a', -32601], ['b', -32601], ['c', -32601]]);
  sent.length = 0;
  await say({ jsonrpc: '2.0', method: 'notifications/initialized' });
  await say({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } });
  await say({ jsonrpc: '2.0', method: 'no/such/notification' });
  await say({ jsonrpc: '2.0', id: 9, result: {} });
  await say({ jsonrpc: '2.0', id: 9, error: { code: 1, message: 'x' } });
  assert.deepEqual(sent, []);
});

test('ping works at any time; tools are not served before initialize', async () => {
  const { sent, say } = fake();
  await say({ jsonrpc: '2.0', id: 1, method: 'ping' });
  await say({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  await say({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'fake_tool' } });
  assert.deepEqual(sent.map(m => m.result ?? m.error.code), [{}, -32600, -32600]);
});

test('tools/call: an unknown tool and bad params are protocol errors; bad arguments and a throwing tool are tool results', async () => {
  const { sent, logs, say } = fake(async () => { throw new TypeError('secret detail Example_Typed_Text'); });
  await say(init());
  sent.length = 0;
  await say({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'nope', arguments: {} } });
  await say({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: {} });
  await say({ jsonrpc: '2.0', id: 3, method: 'tools/call' });
  await say({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'fake_tool', arguments: [] } });
  await say({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'fake_tool', arguments: { n: 'x' } } });
  await say({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'fake_tool', arguments: { n: 1 } } });
  await say({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'fake_tool' } });
  assert.deepEqual(sent.slice(0, 4).map(m => m.error.code), [-32602, -32602, -32602, -32602]);
  assert.equal(sent[4].result.isError, true);
  assert.match(sent[4].result.content[0].text, /n: must be integer/);
  assert.equal(sent[5].result.isError, true);
  assert.doesNotMatch(JSON.stringify(sent), /Example_Typed_Text|secret detail/, 'the message of a failure is not passed on');
  assert.deepEqual(logs, ['hushaut-mcp: tool fake_tool failed (TypeError)', 'hushaut-mcp: tool fake_tool failed (TypeError)']);
});

test('serve: one message per line, answers as lines, CRLF and blank lines are fine, an over-long line is answered and skipped', async () => {
  const { sent, protocol } = fake();
  const input = new Readable({ read() {} });
  const done = serve({ input, send: m => sent.push(m), protocol, log: () => {} });
  input.push(`${JSON.stringify(init())}\r\n\n  \n{"jsonrpc":"2.0","id":2,"method":"ping"}\n{"jsonrpc":"2.0","id":3,`);
  input.push('"method":"ping"}\n');
  input.push(`${'x'.repeat(MAX_LINE_BYTES + 10)}\n`);
  input.push('{"jsonrpc":"2.0","id":4,"method":"ping"}\n');
  input.push('{"jsonrpc":"2.0","id":5,"method":"ping"}');
  input.push(null);
  await done;
  assert.deepEqual(sent.map(m => String(m.id)).sort(), ['2', '3', '4', '5', 'init', 'null']);
  assert.equal(sent.find(m => m.id === null).error.message, 'line too long');
});

test('serve: a line that never ends is answered once and dropped, and the next line still works', async () => {
  const { sent, protocol } = fake();
  const input = new Readable({ read() {} });
  const done = serve({ input, send: m => sent.push(m), protocol, log: () => {} });
  const chunk = 'y'.repeat(MAX_LINE_BYTES / 4);
  for (let i = 0; i < 6; i += 1) input.push(chunk);
  input.push('\n{"jsonrpc":"2.0","id":8,"method":"ping"}\n');
  input.push(null);
  await done;
  assert.deepEqual(sent.map(m => m.id), [null, 8]);
});

/** Starts the command as a child process and speaks to it line by line. */
function child(env, args = []) {
  const proc = spawn(process.execPath, [BIN, ...args], { env: { PATH: process.env.PATH, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const out = [];
  const err = [];
  let raw = '';
  proc.stdout.on('data', c => { raw += c; });
  proc.stderr.on('data', c => err.push(String(c)));
  const exited = new Promise(resolve => proc.on('close', code => resolve(code)));
  return {
    proc,
    exited,
    write: text => proc.stdin.write(text),
    end: () => proc.stdin.end(),
    raw: () => raw,
    lines: () => raw.split('\n').filter(Boolean),
    stderr: () => err.join(''),
    out,
  };
}

test('the command: stdout holds protocol messages and nothing else, the log goes to stderr, and the process ends when the input does', async () => {
  const c = child({ HUSHAUT_URL: 'http://127.0.0.1:9' });
  c.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}\n');
  c.write('garbage\n');
  c.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  c.write('{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n');
  c.write('{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"hushaut_balance","arguments":{}}}\n');
  c.end();
  assert.equal(await c.exited, 0);
  const messages = c.lines().map(line => JSON.parse(line));
  assert.ok(messages.every(m => m.jsonrpc === '2.0'), 'every stdout line is a JSON-RPC message');
  assert.equal(c.raw().endsWith('\n'), true);
  assert.deepEqual(messages.map(m => m.id).sort(), [1, 2, 3, null]);
  assert.equal(messages.find(m => m.id === 2).result.tools.length, TOOLS.length);
  // Nothing listens on port 9: a tool that needs the app says so and holds no address.
  const unreachable = messages.find(m => m.id === 3).result;
  assert.equal(unreachable.isError, true);
  assert.match(unreachable.content[0].text, /could not be reached/);
  assert.doesNotMatch(JSON.stringify(unreachable), /127\.0\.0\.1/);
  assert.equal(c.stderr(), 'hushaut-mcp: ready (no token command)\nhushaut-mcp: input closed\n');
});

test('the command refuses a bad setup before it speaks: exit 2, the setting named, nothing on stdout, no value repeated', async () => {
  for (const [env, named, leak] of [[{}, 'HUSHAUT_URL', /^$/], [{ HUSHAUT_URL: 'http://hushaut-Example.example.com' }, 'HUSHAUT_URL', /hushaut-Example/], [{ HUSHAUT_URL: 'https://hushaut.example.com', HUSHAUT_TOKEN_COMMAND: 'cloudflared "SecretWord' }, 'HUSHAUT_TOKEN_COMMAND', /SecretWord|cloudflared/]]) {
    const c = child(env);
    assert.equal(await c.exited, 2);
    assert.equal(c.raw(), '');
    assert.match(c.stderr(), new RegExp(`configuration error: ${named}`));
    assert.doesNotMatch(c.stderr(), leak);
  }
});

test('the command with a token command: the token reaches the app and appears nowhere on stdout or stderr', async () => {
  const { stubApp, PROFILE } = await import('./harness.mjs');
  const dir = tempDir();
  const secret = `Example${'t'.repeat(30)}Secret`;
  const stub = await stubApp(req => ({ json: req.url.endsWith('/api/household') ? PROFILE : { month: '2026-12', balances: [{ member: 1, balance: 0 }, { member: 2, balance: 0 }], transfers: [] } }));
  try {
    const script = tokenScript(dir.path, [`Log in first\n${secret}`]);
    const c = child({ HUSHAUT_URL: stub.url, HUSHAUT_HOUSEHOLD: '1', HUSHAUT_TOKEN_COMMAND: JSON.stringify(script.argv) });
    c.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}\n');
    c.write('{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"hushaut_balance","arguments":{}}}\n');
    c.end();
    assert.equal(await c.exited, 0);
    assert.equal(stub.seen[0].headers['cf-access-token'], secret);
    assert.equal(JSON.parse(c.lines().at(-1)).result?.isError ?? JSON.parse(c.lines()[0]).result.isError, undefined);
    assert.ok(!c.raw().includes(secret) && !c.stderr().includes(secret), 'the token is in no output');
    assert.ok(!c.raw().includes(stub.url) && !c.stderr().includes(stub.url), 'the address is in no output');
    assert.equal(c.stderr(), 'hushaut-mcp: ready (token command set)\nhushaut-mcp: input closed\n');
  } finally {
    await stub.close();
    dir.remove();
  }
});

test('serve: after the input ends, a request that is still running gets the grace time and is then left behind', async () => {
  const input = new Readable({ read() {} });
  // A timer holds the loop while the request hangs: the grace period is what is under test.
  const hold = setTimeout(() => {}, 8000);
  const protocol = { handle: () => new Promise(() => {}) };
  const started = Date.now();
  const done = serve({ input, send: () => {}, protocol, log: () => {}, graceMs: 150 });
  input.push('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  input.push(null);
  const outcome = await done;
  clearTimeout(hold);
  assert.deepEqual(outcome, { abandoned: 1 });
  assert.ok(Date.now() - started < 3000);
});

test('the command: closing the input stops a running token command and ends the process', async () => {
  const dir = tempDir();
  try {
    const pidFile = join(dir.path, 'token.pid');
    const script = join(dir.path, 'slow-token.mjs');
    writeFileSync(script, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetTimeout(() => {}, 30000);\n`);
    const c = child({ HUSHAUT_URL: 'http://127.0.0.1:9', HUSHAUT_HOUSEHOLD: '1', HUSHAUT_TOKEN_COMMAND: JSON.stringify([process.execPath, script]), HUSHAUT_TOKEN_TIMEOUT_MS: '9000' });
    c.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}\n');
    c.write('{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"hushaut_balance","arguments":{}}}\n');
    for (let i = 0; i < 50 && !existsSync(pidFile); i += 1) await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(existsSync(pidFile), 'the token command started');
    const started = Date.now();
    c.end();
    assert.equal(await c.exited, 0);
    assert.ok(Date.now() - started < 6000, `took ${Date.now() - started} ms`);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    for (let i = 0; i < 20; i += 1) {
      try { process.kill(pid, 0); } catch { break; }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  } finally {
    dir.remove();
  }
});

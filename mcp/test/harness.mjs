// Shared helpers of the MCP tests: the real app started in-process on a port
// the test chose (the app compares the Origin header of a write with its own
// address, so the client has to know the address before the app starts), and
// a session that speaks the protocol to the server without a process in
// between.
import { createServer } from 'node:net';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEV_EMAIL } from '../../src/config.mjs';
import { LUCA, MARA, withApp } from '../../test/fixtures/app.mjs';
import { token } from '../../test/fixtures/access.mjs';
import { createClient } from '../src/client.mjs';
import { loadConfig } from '../src/config.mjs';
import { createProtocol } from '../src/protocol.mjs';
import { createFileTokens, createTokens } from '../src/token.mjs';
import { TOOLS } from '../src/tools.mjs';

export { LUCA, MARA, token };

/** A port that is free now. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/**
 * Runs `body` against the app with a household of two (Luca and Mara) and
 * the address of the app. `auth: 'none'` is AUTH_MODE=none (the one person is
 * Luca); the default is the fixture's Access, where Luca signs in with a token.
 * `body` gets `{ url, port, stores, lines, call }` (`call` is the fixture's
 * raw HTTP call, for checks of what the app holds).
 */
export async function withAppAt(body, { auth = 'access', now = '2026-12-05T14:05:09Z' } = {}) {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  await withApp(async env => {
    const nowDate = new Date(now);
    const made = env.stores.access.createHousehold({ email: auth === 'none' ? DEV_EMAIL : LUCA, household: 'Example_Home', name: 'Luca', short: 'LU', language: 'en' }, nowDate);
    env.stores.forHousehold(1).members.invite({ email: MARA, name: 'Mara', short: 'MA', language: 'en', role: 'member' }, { by: made.member, now: nowDate });
    await body({ ...env, url, port });
  }, { auth, origin: url, port, now });
}

/** A temporary directory that the test removes by its full path. */
export function tempDir(prefix = 'hushaut-mcp-test-') {
  const path = mkdtempSync(join(tmpdir(), prefix));
  return { path, remove: () => rmSync(path, { recursive: true, force: true }) };
}

/**
 * Whether a process is still running. A killed process keeps its id until its
 * parent has collected it, and a signal still reaches such a zombie without an
 * error. An orphan is collected by whichever process adopts it: at once on
 * most machines, a second later on some, and never in a container whose first
 * process does not wait for children. A zombie runs nothing, so it counts as
 * gone: on Linux its state in /proc is `Z`. Without /proc the signal decides.
 */
export function running(pid) {
  // An empty pid file reads as 0, and a signal to 0 goes to the caller's own group: the answer would be about no process at all.
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new TypeError(`not a process id: ${pid}`);
  try {
    process.kill(pid, 0);
  } catch (err) {
    // No such process. Any other refusal (not ours to signal) means it is there.
    return err.code !== 'ESRCH';
  }
  let stat;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  } catch (err) {
    // Without a /proc the signal was the answer.
    if (!existsSync('/proc/self/stat')) return true;
    // With one, the process was collected between the two looks. Any other failure to read says nothing about it, so it counts as still there.
    return err.code !== 'ENOENT' && err.code !== 'ESRCH';
  }
  // `<pid> (<name>) <state> ...`: the name may hold spaces and brackets, so the state is the letter after the last one.
  return stat[stat.lastIndexOf(')') + 2] !== 'Z';
}

/**
 * A token command as a tiny node script in `dir`. It prints the token that is
 * next in `outputs` (a list of lines to print, the last one the token), counts
 * its runs in a file, and can fail, hang or print noise. Returns the argv.
 *
 * `outputs[i]` is a string (printed with a newline) or `{ exit, stderr }` or
 * `{ sleepMs }`. After the list is used up the last entry repeats.
 */
export function tokenScript(dir, outputs, name = 'token.mjs') {
  const script = join(dir, name);
  const counter = join(dir, `${name}.count`);
  writeFileSync(counter, '0');
  writeFileSync(script, `
import { readFileSync, writeFileSync } from 'node:fs';
const outputs = ${JSON.stringify(outputs)};
const n = Number(readFileSync(${JSON.stringify(counter)}, 'utf8'));
writeFileSync(${JSON.stringify(counter)}, String(n + 1));
const step = outputs[Math.min(n, outputs.length - 1)];
if (typeof step === 'string') { process.stdout.write(step + '\\n'); }
else if (step.sleepMs) { setTimeout(() => {}, step.sleepMs); }
else { process.stderr.write(step.stderr ?? ''); process.exit(step.exit ?? 1); }
`);
  return { argv: [process.execPath, script], runs: () => Number(readFileSync(counter, 'utf8')) };
}

/**
 * A protocol session over `env`. Everything the server sends is kept in
 * `sent`, every log line in `logs`. `tool(name, args)` is a tools/call and
 * resolves with its result; `rpc(method, params)` any request.
 */
export async function session(env, { tokenArgv, version = '2025-06-18' } = {}) {
  const config = loadConfig({ ...env, ...(tokenArgv ? { HUSHAUT_TOKEN_COMMAND: JSON.stringify(tokenArgv) } : {}) });
  let tokens = config.tokenFile ? createFileTokens({ file: config.tokenFile }) : null;
  if (config.tokenCommand) tokens = createTokens({ command: config.tokenCommand, timeoutMs: config.tokenTimeoutMs });
  const client = createClient({ config, tokens });
  const sent = [];
  const logs = [];
  const protocol = createProtocol({ tools: TOOLS, ctx: { client, config }, send: m => sent.push(m), log: line => logs.push(line) });
  let id = 0;
  const rpc = async (method, params) => {
    id += 1;
    await protocol.handle(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    return sent.find(m => m.id === id);
  };
  await rpc('initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  await protocol.handle(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  const tool = async (name, args = {}) => (await rpc('tools/call', { name, arguments: args })).result;
  return { rpc, tool, sent, logs, protocol, config };
}

/** The data block of a tool result: what follows the marker line in the text. */
export function dataOf(result) {
  const lines = result.content[0].text.split('\n');
  const at = lines.findIndex(line => line.startsWith('Data ('));
  return at < 0 ? undefined : JSON.parse(lines[at + 1]);
}

/** The tool's own words: the text before the data block. */
export const wordsOf = result => result.content[0].text.split('\nData (')[0];

/**
 * A stand-in for the app: a real HTTP server whose answers the test writes.
 * `answer(req, body)` returns `{ status, json, text, headers, hang }`. Every
 * request is kept in `seen` (method, path, headers, parsed body).
 */
export async function stubApp(answer) {
  const { createServer: createHttp } = await import('node:http');
  const seen = [];
  const server = createHttp((req, res) => {
    const parts = [];
    req.on('data', c => parts.push(c));
    req.on('end', async () => {
      const raw = Buffer.concat(parts).toString('utf8');
      let parsed = null;
      try { parsed = raw ? JSON.parse(raw) : null; } catch { /* not JSON */ }
      seen.push({ method: req.method, path: req.url, headers: req.headers, body: parsed });
      const out = await answer(req, parsed, seen.length);
      if (out.hang) return;
      res.writeHead(out.status ?? 200, { 'content-type': 'application/json', ...(out.headers ?? {}) });
      res.end(out.text ?? JSON.stringify(out.json ?? {}));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }),
  };
}

/** The answers of a household with a profile and a list, for a stub that only has to say yes. */
export const PROFILE = { household: { id: 1, name: 'Example_Home', start_month: '2026-12', open_month: '2026-12' }, currency: 'CHF', time_zone: 'Europe/Zurich', today: '2026-12-05', me: 1, members: [{ id: 1, name: 'Luca', short: 'LU', active: true }, { id: 2, name: 'Mara', short: 'MA', active: true }] };

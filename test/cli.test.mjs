import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { generateVapidKeys, importVapidKeys } from '../src/push/crypto.mjs';
import { openDatabase } from '../src/store/db.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BIN = join(import.meta.dirname, '..', 'bin', 'hushaut.mjs');
const NODE = ['--disable-warning=ExperimentalWarning', BIN];
const VERSION = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')).version;

/** The environment of a child: the minimum, so nothing from this machine leaks in. */
const envFor = extra => ({ PATH: process.env.PATH, ...(process.env.NODE_V8_COVERAGE ? { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE } : {}), ...extra });

/** A TCP port nobody listens on right now. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** Starts `hushaut web`; resolves with the child, its output so far and the two ports once it says it listens. */
async function start(env) {
  const child = spawn('node', [...NODE, 'web'], { env: envFor(env), stdio: ['ignore', 'pipe', 'pipe'] });
  const state = { out: '', err: '' };
  child.stderr.on('data', c => { state.err += c; });
  const listening = new Promise((resolve, reject) => {
    child.stdout.on('data', chunk => {
      state.out += chunk;
      const m = /listening on 127\.0\.0\.1:(\d+), internal (?:127\.0\.0\.1:(\d+)|off)/.exec(state.out);
      if (m) resolve({ port: Number(m[1]), internal: m[2] ? Number(m[2]) : null });
    });
    child.once('exit', code => reject(new Error(`exited ${code}: ${state.out}${state.err}`)));
  });
  const ports = await listening;
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  return { child, state, exited, ...ports };
}

/**
 * Starts `hushaut web` with INTERNAL_PORT on a port that was free a moment
 * ago. Another process may take it before the child binds it, so a start that
 * ends with EADDRINUSE is tried once more with a new port.
 */
async function startOnFreePort(env) {
  for (let attempt = 1; ; attempt += 1) {
    const internalPort = await freePort();
    try {
      return { internalPort, app: await start({ ...env, INTERNAL_PORT: String(internalPort) }) };
    } catch (err) {
      if (attempt === 2 || !/EADDRINUSE/.test(err.message)) throw err;
    }
  }
}

test('no command or --help prints the usage and exits 0, an unknown command exits 2', () => {
  for (const [args, code] of [[[], 0], [['--help'], 0], [['bogus'], 2], [['web2'], 2]]) {
    const run = spawnSync('node', [...NODE, ...args], { env: envFor({}), encoding: 'utf8' });
    assert.equal(run.status, code, args.join(' '));
    assert.match(run.stdout, new RegExp(`^hushaut ${VERSION.replaceAll('.', '\\.')}\\n`));
    assert.match(run.stdout, /hushaut web/);
  }
});

test('a missing or wrong setting names itself on stderr and exits 2', () => {
  const run = (env) => spawnSync('node', [...NODE, 'web'], { env: envFor(env), encoding: 'utf8' });
  const cases = [
    [{}, 'PUBLIC_ORIGIN must be set'],
    [{ PUBLIC_ORIGIN: 'https://hushaut.example.com' }, 'CF_ACCESS_TEAM_DOMAIN must be set'],
    [{ PUBLIC_ORIGIN: 'https://hushaut.example.com', CF_ACCESS_TEAM_DOMAIN: 'team.example.com' }, 'CF_ACCESS_AUD must be set'],
    [{ PUBLIC_ORIGIN: 'https://hushaut.example.com', CF_ACCESS_TEAM_DOMAIN: 'team.example.com', CF_ACCESS_AUD: 'aud' }, 'ALLOWED_EMAILS must be set'],
    [{ AUTH_MODE: 'maybe' }, 'AUTH_MODE must be "access" or "none"'],
    [{ AUTH_MODE: 'none', PORT: 'x' }, 'PORT must be a port number'],
    [{ AUTH_MODE: 'none', HOST: '0.0.0.0' }, 'HOST 0.0.0.0 is not a loopback address'],
    [{ AUTH_MODE: 'none', DUMP_TOKEN: 'much-too-short' }, 'DUMP_TOKEN must be 32 to 256 characters'],
  ];
  for (const [env, message] of cases) {
    const result = run(env);
    assert.equal(result.status, 2, message);
    assert.ok(result.stderr.startsWith(message), `${message} / ${result.stderr}`);
    assert.equal(result.stdout, '');
    assert.ok(!result.stderr.includes('much-too-short'), 'a refused token is not printed');
  }
});

test('web serves both ports, starts clean, and on SIGTERM closes the database and exits 0', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-cli-'));
  const { internalPort, app } = await startOnFreePort({ AUTH_MODE: 'none', HOST: '127.0.0.1', PORT: '0', DATA_DIR: dir, HUSHAUT_COMMIT: 'abc1234' });
  try {
    assert.equal(app.internal, internalPort);
    assert.match(app.state.out, /^\S+ hushaut \S+ listening on /, 'a timestamp first');
    // The line follows the listening line at once; five seconds is only a ceiling.
    for (let i = 0; i < 500 && !/auth none: /.test(app.state.out); i += 1) await new Promise(resolve => setTimeout(resolve, 10));
    assert.match(app.state.out, /auth none: every request is one made-up member; for a laptop only/);
    // No address in the start-up lines, not even the made-up one.
    assert.doesNotMatch(app.state.out, /@/);
    assert.equal(await (await fetch(`http://127.0.0.1:${app.port}/healthz`)).text(), 'ok');
    assert.equal(await (await fetch(`http://127.0.0.1:${app.internal}/version`)).text(), `hushaut v${VERSION} (commit abc1234)`);
    assert.match(app.state.out, /^\S+ internal: there is no \/dump, because DUMP_TOKEN is not set or empty$/m);
    assert.equal((await fetch(`http://127.0.0.1:${app.internal}/dump`)).status, 404, 'no token set, no /dump');
    const start = (path, init) => fetch(`http://127.0.0.1:${app.port}${path}`, { redirect: 'manual', ...init });
    // The made-up address is the one founder and has no household yet: the root sends it to the form.
    const root = await start('/');
    assert.equal(root.status, 303);
    assert.equal(root.headers.get('location'), '/welcome');
    const created = await start('/api/households', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({ household: 'Example_Home', name: 'Luca', short: 'lu', language: 'en' }),
    });
    assert.equal(created.status, 201);
    const { household } = await created.json();
    assert.equal(household, 1);
    assert.equal((await start('/')).headers.get('location'), '/h/1/', 'one household: the root goes there');
    assert.match(await (await start('/h/1/')).text(), /Hello Luca/);
    assert.ok(existsSync(join(dir, 'hushaut.db-wal')), 'the log is there while the database is open');
    assert.equal(app.state.err, '', 'no experimental warning on stderr');
    app.child.kill('SIGTERM');
    const { code } = await app.exited;
    assert.equal(code, 0);
    assert.ok(!existsSync(join(dir, 'hushaut.db-wal')), 'closed: the log was folded back in');
    assert.ok(existsSync(join(dir, 'hushaut.db')));
  } finally {
    app.child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('with DUMP_TOKEN the internal port gives the database to the token alone, and never prints it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-cli-'));
  const dumpToken = 'cli-test-dump-token-'.repeat(2);
  const { app } = await startOnFreePort({ AUTH_MODE: 'none', HOST: '127.0.0.1', PORT: '0', DATA_DIR: dir, DUMP_TOKEN: dumpToken });
  try {
    for (let i = 0; i < 500 && !/auth none: /.test(app.state.out); i += 1) await new Promise(resolve => setTimeout(resolve, 10));
    assert.match(app.state.out, /^\S+ internal: \/dump asks for the token in DUMP_TOKEN$/m);
    const url = `http://127.0.0.1:${app.internal}/dump`;
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: { authorization: `Bearer ${dumpToken}x` } })).status, 401);
    const res = await fetch(url, { headers: { authorization: `Bearer ${dumpToken}` } });
    assert.equal(res.status, 200);
    assert.equal(Buffer.from(await res.arrayBuffer()).subarray(0, 15).toString('latin1'), 'SQLite format 3');
    for (let i = 0; i < 500 && !/dump: sent \d+ bytes/.test(app.state.out); i += 1) await new Promise(resolve => setTimeout(resolve, 10));
    assert.match(app.state.out, /^\S+ dump refused: no valid token$/m);
    assert.match(app.state.out, /^\S+ dump: sent \d+ bytes/m);
    assert.ok(!app.state.out.includes(dumpToken) && !app.state.err.includes(dumpToken), 'the token is in no line');
    app.child.kill('SIGTERM');
    assert.equal((await app.exited).code, 0);
  } finally {
    app.child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('INTERNAL_PORT=0 turns the internal server off, and access mode without a token answers 403', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-cli-'));
  const app = await start({
    HOST: '127.0.0.1', PORT: '0', INTERNAL_PORT: '0', DATA_DIR: dir,
    PUBLIC_ORIGIN: 'https://hushaut.example.com', CF_ACCESS_TEAM_DOMAIN: 'team.example.com', CF_ACCESS_AUD: 'aud', ALLOWED_EMAILS: 'luca@example.com',
  });
  try {
    assert.equal(app.internal, null);
    assert.equal((await fetch(`http://127.0.0.1:${app.port}/`)).status, 403);
    assert.equal((await fetch(`http://127.0.0.1:${app.port}/healthz`)).status, 200);
    app.child.kill('SIGINT');
    assert.equal((await app.exited).code, 0);
    // A line that must not be there can only be ruled out once the process
    // has written everything: right after the listening line it may still be
    // on its way.
    if (!app.child.stdout.closed) await new Promise(resolve => app.child.stdout.once('close', resolve));
    assert.ok(!/internal: /.test(app.state.out), 'no word about /dump where there is no internal server');
    assert.ok(!/auth none: /.test(app.state.out));
  } finally {
    app.child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Runs `hushaut web` to its end and returns what it printed. */
const failing = env => spawnSync('node', [...NODE, 'web'], { env: envFor({ AUTH_MODE: 'none', HOST: '127.0.0.1', PORT: '0', INTERNAL_PORT: '0', ...env }), encoding: 'utf8', timeout: 20_000 });

/** The failure of a start: one line on stderr, exit code 1, nothing on stdout. */
function assertOneLine(run, pattern) {
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, pattern);
  assert.equal(run.stderr.trim().split('\n').length, 1, `one line, no stack: ${run.stderr}`);
  assert.doesNotMatch(run.stderr, /\n\s+at /);
  assert.equal(run.stdout, '');
}

test('a data directory that cannot be written ends the start with one line and exit 1', { skip: process.getuid?.() === 0 && 'root can write anywhere' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-cli-'));
  try {
    chmodSync(dir, 0o500);
    assertOneLine(failing({ DATA_DIR: join(dir, 'data') }), /^hushaut: EACCES/);
  } finally {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a port in use ends the start with one line and exit 1, and the database is closed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-cli-'));
  const taken = createServer();
  await new Promise(resolve => taken.listen(0, '127.0.0.1', resolve));
  const { port } = taken.address();
  try {
    // The public port is taken: the database was opened and must be closed again.
    assertOneLine(failing({ DATA_DIR: dir, PORT: String(port) }), /^hushaut: listen EADDRINUSE/);
    assert.ok(existsSync(join(dir, 'hushaut.db')));
    assert.ok(!existsSync(join(dir, 'hushaut.db-wal')), 'closed: the log was folded back in');
    // The internal port is taken: the first server went down with the process, and the database is closed.
    assertOneLine(failing({ DATA_DIR: dir, INTERNAL_PORT: String(port) }), /^hushaut: listen EADDRINUSE/);
    assert.ok(!existsSync(join(dir, 'hushaut.db-wal')), 'closed after the internal server failed');
  } finally {
    await new Promise(resolve => taken.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a database from a newer program ends the start with one line and exit 1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-cli-'));
  try {
    openDatabase(dir, [{ version: 99, sql: 'SELECT 1' }]).close();
    assertOneLine(failing({ DATA_DIR: dir }), /^hushaut: database is at version 99, newer than this program/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('"hushaut vapid" prints a fresh pair for the operator, writes nothing, and the pair belongs together', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-cli-'));
  try {
    const run = () => spawnSync('node', [...NODE, 'vapid'], { env: envFor({ DATA_DIR: dir }), cwd: dir, encoding: 'utf8' });
    const one = run();
    const two = run();
    assert.equal(one.status, 0);
    const lines = one.stdout.trim().split('\n');
    assert.equal(lines.length, 2);
    const [, publicKey] = /^VAPID_PUBLIC_KEY=([A-Za-z0-9_-]{87})$/.exec(lines[0]);
    const [, privateKey] = /^VAPID_PRIVATE_KEY=([A-Za-z0-9_-]{43})$/.exec(lines[1]);
    assert.doesNotThrow(() => importVapidKeys(publicKey, privateKey));
    assert.notEqual(two.stdout, one.stdout, 'a new pair every time');
    assert.match(one.stderr, /Keep the private key secret/);
    assert.ok(!one.stderr.includes(privateKey), 'the private key is on standard output only');
    assert.deepEqual(readdirSync(dir), [], 'nothing was written, neither a file nor a database');
    assert.match(spawnSync('node', [...NODE], { env: envFor({}), encoding: 'utf8' }).stdout, /hushaut vapid +print a new key pair/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('with the three VAPID settings the start says push is on, with none it says nothing, with some it names the ones missing, and no key is ever printed', async () => {
  const pair = generateVapidKeys();
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-cli-'));
  const base = { AUTH_MODE: 'none', HOST: '127.0.0.1', PORT: '0', DATA_DIR: dir };
  const run = async env => {
    const { app } = await startOnFreePort({ ...base, ...env });
    try {
      for (let i = 0; i < 500 && !/auth none: /.test(app.state.out); i += 1) await new Promise(resolve => setTimeout(resolve, 10));
      app.child.kill('SIGTERM');
      await app.exited;
      return app.state.out + app.state.err;
    } finally {
      app.child.kill('SIGKILL');
    }
  };
  try {
    const on = await run({ VAPID_PUBLIC_KEY: pair.publicKey, VAPID_PRIVATE_KEY: pair.privateKey, VAPID_SUBJECT: 'mailto:admin@example.com' });
    assert.match(on, /^\S+ push: on, chore notifications at Monday 08:00 and Thursday 18:00 of the household zone, checked every 5 minutes$/m);
    for (const secret of [pair.privateKey, pair.publicKey, 'admin@example.com']) assert.ok(!on.includes(secret), 'no setting is printed');
    assert.doesNotMatch(await run({}), /push:/);
    assert.match(await run({ VAPID_PUBLIC_KEY: pair.publicKey }), /^\S+ push: off, VAPID_PRIVATE_KEY, VAPID_SUBJECT not set$/m);
    const bad = spawnSync('node', [...NODE, 'web'], { env: envFor({ ...base, VAPID_PUBLIC_KEY: pair.publicKey, VAPID_PRIVATE_KEY: generateVapidKeys().privateKey, VAPID_SUBJECT: 'mailto:admin@example.com' }), encoding: 'utf8' });
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /^VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY: the private key does not belong to the public key/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The token command: run without a shell, with limits, and kept only in memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EARLY_MS, MAX_KEEP_MS, SETTLE_AFTER_KILL_MS, TokenError, UNKNOWN_EXPIRY_KEEP_MS, createTokens, runTokenCommand } from '../src/token.mjs';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, tokenScript } from './harness.mjs';

/** Builds a token string at run time: a JWT-shaped value with the given expiry (seconds), or one with none. */
const jwt = exp => ['h', exp === undefined ? 'e30' : Buffer.from(JSON.stringify({ exp })).toString('base64url'), 's'].map(p => (p.length < 5 ? p.padEnd(5, 'x') : p)).join('.');
const stamp = (label, i) => `${label}${String(i).padStart(10, 'x')}Example`;

test('the last line of the output is the token; earlier lines are ignored', async () => {
  const dir = tempDir();
  try {
    const script = tokenScript(dir.path, ['Please log in at the browser\nnoise\n\n' + stamp('last', 1) + '\n'], 'b.mjs');
    assert.equal(await runTokenCommand(script.argv, { timeoutMs: 5000 }), stamp('last', 1));
  } finally {
    dir.remove();
  }
});

test('a failing, silent, hanging or chatty command is a TokenError with a fixed message that holds none of its output', async () => {
  const dir = tempDir();
  try {
    const leak = stamp('leak', 7);
    const failing = tokenScript(dir.path, [{ exit: 3, stderr: `secret ${leak}` }], 'fail.mjs');
    await assert.rejects(runTokenCommand(failing.argv, { timeoutMs: 5000 }), err => err instanceof TokenError && err.message === 'the token command failed (exit 3)');
    const silent = tokenScript(dir.path, [''], 'silent.mjs');
    await assert.rejects(runTokenCommand(silent.argv, { timeoutMs: 5000 }), /printed no usable token/);
    const bad = tokenScript(dir.path, ['not a token because of spaces'], 'bad.mjs');
    await assert.rejects(runTokenCommand(bad.argv, { timeoutMs: 5000 }), err => /no usable token/.test(err.message) && !err.message.includes('spaces'));
    // A timer holds the loop: the child's own timeout is what is under test.
    const hang = tokenScript(dir.path, [{ sleepMs: 30_000 }], 'hang.mjs');
    const started = Date.now();
    await assert.rejects(runTokenCommand(hang.argv, { timeoutMs: 300 }), /timed out/);
    assert.ok(Date.now() - started < 5000);
    await assert.rejects(runTokenCommand(['/nonexistent/Example/program'], { timeoutMs: 1000 }), err => err.message === 'the token command could not be started');
    const flood = tokenScript(dir.path, ['x'.repeat(200_000)], 'flood.mjs');
    await assert.rejects(runTokenCommand(flood.argv, { timeoutMs: 5000 }), /printed too much/);
    for (const script of [failing]) assert.equal(script.runs(), 1);
  } finally {
    dir.remove();
  }
});

test('no shell: a command line with operators is passed as plain arguments', async () => {
  const dir = tempDir();
  try {
    const script = tokenScript(dir.path, [stamp('arg', 2)], 'argv.mjs');
    // The shell would run the second command; without one it is just more arguments.
    const token = await runTokenCommand([...script.argv, ';', 'echo', 'injected'], { timeoutMs: 5000 });
    assert.equal(token, stamp('arg', 2));
  } finally {
    dir.remove();
  }
});

test('the cache keeps a token until a minute before it expires, never longer than an hour, and runs the command once for parallel calls', async () => {
  let clock = 1_000_000_000_000;
  const now = () => clock;
  const runs = [];
  const run = async () => {
    runs.push(clock);
    return jwt(Math.floor(clock / 1000) + 600) + String(runs.length);
  };
  const tokens = createTokens({ command: ['x'], timeoutMs: 1, run, now });
  const [a, b] = await Promise.all([tokens.get(), tokens.get()]);
  assert.equal(a, b);
  assert.equal(runs.length, 1);
  clock += 600_000 - EARLY_MS - 1;
  assert.equal(await tokens.get(), a);
  clock += 2;
  assert.notEqual(await tokens.get(), a);
  assert.equal(runs.length, 2);
  tokens.invalidate();
  await tokens.get();
  assert.equal(runs.length, 3);

  // A token without an expiry is kept for five minutes.
  const plain = createTokens({ command: ['x'], timeoutMs: 1, run: async () => stamp('plain', runs.length += 1), now });
  const before = runs.length;
  await plain.get();
  clock += UNKNOWN_EXPIRY_KEEP_MS - 1;
  await plain.get();
  assert.equal(runs.length, before + 1);
  clock += 2;
  await plain.get();
  assert.equal(runs.length, before + 2);

  // A token that claims a week is kept an hour at most.
  const long = createTokens({ command: ['x'], timeoutMs: 1, run: async () => jwt(Math.floor(clock / 1000) + 7 * 86_400) + (runs.length += 1), now });
  const mark = runs.length;
  await long.get();
  clock += MAX_KEEP_MS - 1;
  await long.get();
  assert.equal(runs.length, mark + 1);
  clock += 2;
  await long.get();
  assert.equal(runs.length, mark + 2);

  // A token that is nearly out is used once and not kept.
  const nearly = createTokens({ command: ['x'], timeoutMs: 1, run: async () => jwt(Math.floor(clock / 1000) + 30) + (runs.length += 1), now });
  const spent = runs.length;
  await nearly.get();
  await nearly.get();
  assert.equal(runs.length, spent + 2);
});

test('a failed run is not kept: the next call runs the command again', async () => {
  let n = 0;
  const tokens = createTokens({ command: ['x'], timeoutMs: 1, run: async () => { n += 1; if (n === 1) throw new TokenError('the token command failed (exit 1)'); return stamp('ok', n); } });
  await assert.rejects(tokens.get(), TokenError);
  assert.equal(await tokens.get(), stamp('ok', 2));
});

/** Whether a process is alive. */
const alive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('a command that ignores SIGTERM and leaves a child behind is killed with its group at the time limit', async () => {
  const dir = tempDir();
  try {
    const script = join(dir.path, 'stubborn.mjs');
    const pidFile = join(dir.path, 'kid.pid');
    writeFileSync(script, `
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
process.on('SIGTERM', () => {});
const kid = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setTimeout(() => {}, 15000)'], { stdio: 'inherit' });
writeFileSync(${JSON.stringify(pidFile)}, String(kid.pid));
setTimeout(() => {}, 15000);
`);
    const started = Date.now();
    await assert.rejects(runTokenCommand([process.execPath, script], { timeoutMs: 1500 }), /timed out/);
    assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
    const kid = Number(readFileSync(pidFile, 'utf8'));
    for (let i = 0; i < 20 && alive(kid); i += 1) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(alive(kid), false, 'the child of the command is gone too');
  } finally {
    dir.remove();
  }
});

test('abort() kills a running command and ends the wait; a later call is stopped at once', async () => {
  const dir = tempDir();
  try {
    const script = tokenScript(dir.path, [{ sleepMs: 20_000 }], 'slow.mjs');
    const tokens = createTokens({ command: script.argv, timeoutMs: 30_000 });
    const waiting = tokens.get();
    await new Promise(resolve => setTimeout(resolve, 300));
    const started = Date.now();
    tokens.abort();
    await assert.rejects(waiting, err => err instanceof TokenError && /was stopped/.test(err.message));
    await assert.rejects(tokens.get(), /was stopped/);
    assert.ok(Date.now() - started < 3000);
  } finally {
    dir.remove();
  }
});

test('invalidate(token) forgets only that token: a newer one that a concurrent call got stays, and no second command runs', async () => {
  let runs = 0;
  const tokens = createTokens({ command: ['x'], timeoutMs: 1, run: async () => stamp('tok', (runs += 1)) });
  const first = await tokens.get();
  // The first request is refused and renews; the second was refused for the same old token a moment later.
  tokens.invalidate(first);
  const second = await tokens.get();
  tokens.invalidate(first);
  assert.equal(await tokens.get(), second);
  assert.equal(runs, 2);
  // Without an argument the cache is dropped, and a token that is not cached drops nothing.
  tokens.invalidate();
  assert.notEqual(await tokens.get(), second);
  assert.equal(runs, 3);
});

test('a descendant that left the process group and holds stdout cannot keep the command pending after the time-out', async () => {
  const dir = tempDir();
  const pidFile = join(dir.path, 'grandchild.pid');
  const script = join(dir.path, 'wrapper.mjs');
  // The grandchild has a group of its own, so the kill of the wrapper's group misses it, and it inherits stdout.
  // It ends by itself after 8 s, so a failing test leaves nothing behind for long.
  writeFileSync(script, `
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const grandchild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], { detached: true, stdio: ['ignore', 'inherit', 'ignore'] });
writeFileSync(${JSON.stringify(pidFile)}, String(grandchild.pid));
setTimeout(() => {}, 30000);
`);
  try {
    const started = Date.now();
    await assert.rejects(runTokenCommand([process.execPath, script], { timeoutMs: 400 }), err => err instanceof TokenError && err.message === 'the token command timed out');
    assert.ok(Date.now() - started < 400 + SETTLE_AFTER_KILL_MS + 2000, 'settled within the bound');
  } finally {
    try {
      process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL');
    } catch {
      // Already gone, or never started.
    }
    dir.remove();
  }
});

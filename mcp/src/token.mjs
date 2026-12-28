// The token of the signed-in person, from a command the person chose. With
// Cloudflare Access that is `cloudflared access token -app=<url>`: it prints
// the token of the person's own session. The command is run without a shell,
// with a time limit and a size limit, and what it prints (or writes to its
// error stream) is never logged and never part of an answer: only the last
// line of its output is used, as the token, and nothing else of it leaves
// this file.
import { spawn } from 'node:child_process';
import { open } from 'node:fs/promises';

/** A token that could not be had. The message is fixed text, safe for the model and the log. */
export class TokenError extends Error {}

/** How long a token that tells no expiry is kept, in milliseconds. */
export const UNKNOWN_EXPIRY_KEEP_MS = 5 * 60_000;
/** The longest a token is kept, whatever it says. */
export const MAX_KEEP_MS = 60 * 60_000;
/** A token is dropped this long before the time it expires. */
export const EARLY_MS = 60_000;

/** What a token looks like: the characters of a JWT, and a sane length. */
const TOKEN = /^[A-Za-z0-9._~+/=-]{16,8192}$/;

/**
 * How long after the kill the promise still waits for the command to close
 * its pipes. A descendant that left the process group (or, on Windows, that
 * outlives the one process that is killed) can keep the pipe open, and
 * `close` would then never come.
 */
export const SETTLE_AFTER_KILL_MS = 1000;

/** The most the command may print: 64 KiB. */
const MAX_OUTPUT_BYTES = 64 * 1024;

/**
 * Runs the command once and resolves with its token, or rejects with a
 * TokenError. The command runs in a process group of its own and is killed
 * with SIGKILL, group and all, when the time is up, when it prints too much,
 * and when `signal` aborts: a command that ignores SIGTERM, or leaves a child
 * that holds the pipes, cannot hold a tool call longer than `timeoutMs`. The
 * promise does not wait for the pipes to close after the kill: it destroys
 * them and settles within `SETTLE_AFTER_KILL_MS` on every platform, even when
 * a descendant that escaped the group still holds them.
 */
export function runTokenCommand(argv, { timeoutMs, env = process.env, signal }) {
  return new Promise((resolve, reject) => {
    // The first reason wins: what ends the command decides the message.
    let reason = null;
    let chunks = [];
    let size = 0;
    const child = spawn(argv[0], argv.slice(1), { shell: false, detached: true, windowsHide: true, env, stdio: ['pipe', 'pipe', 'ignore'] });
    let settled = false;
    let backstop = null;
    const timer = setTimeout(() => stop('timed out'), timeoutMs);
    const finish = settle => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(backstop);
      signal?.removeEventListener('abort', onAbort);
      settle();
    };
    /** The failure for the reason the command was ended, or null when it ended by itself. */
    const ended = () => {
      if (reason === 'timed out') return new TokenError('the token command timed out');
      if (reason === 'was stopped') return new TokenError('the token command was stopped');
      if (reason === 'printed too much') return new TokenError('the token command printed too much');
      return null;
    };
    function stop(why) {
      reason ??= why;
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      }
      // Do not wait for a descendant to let go of the pipe.
      child.stdout.destroy();
      backstop ??= setTimeout(() => finish(() => reject(ended())), SETTLE_AFTER_KILL_MS);
    }
    function onAbort() {
      stop('was stopped');
    }
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) {
        stop('printed too much');
        chunks = [];
      } else {
        chunks.push(chunk);
      }
    });
    // Nothing of an error is passed on: its message quotes the command line.
    child.on('error', () => finish(() => reject(new TokenError('the token command could not be started'))));
    child.on('close', code => finish(() => {
      const failed = ended();
      if (failed) return reject(failed);
      if (code !== 0) return reject(new TokenError(`the token command failed (exit ${code ?? 'by signal'})`));
      const lines = Buffer.concat(chunks).toString('utf8').split('\n').map(line => line.trim()).filter(Boolean);
      const last = lines.at(-1);
      if (last === undefined || !TOKEN.test(last)) return reject(new TokenError('the token command printed no usable token'));
      return resolve(last);
    }));
    // The command gets no input.
    child.stdin.on('error', () => {});
    child.stdin.end();
  });
}

/** The `exp` claim of a JWT in milliseconds, or null. Only read to know how long to keep it: nothing is verified here, the app does that. */
function expiryOf(token) {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return Number.isFinite(claims?.exp) ? claims.exp * 1000 : null;
  } catch {
    return null;
  }
}

/**
 * The token cache. `get()` gives a token, running the command when there is
 * none or it is about to expire; `invalidate(token)` forgets it (the app said 401
 * or 403 to that token). `abort()` ends a running command for good. The token is kept in memory only, never written anywhere. Calls
 * that arrive while the command runs share its run.
 * `run` and `now` are injectable for tests.
 */
export function createTokens({ command, timeoutMs, run = runTokenCommand, now = Date.now }) {
  const stop = new AbortController();
  let cached = null;
  let until = 0;
  let inFlight = null;

  async function fetchToken() {
    const token = await run(command, { timeoutMs, signal: stop.signal });
    const expiry = expiryOf(token);
    const at = now();
    const keepUntil = expiry === null ? at + UNKNOWN_EXPIRY_KEEP_MS : Math.min(expiry - EARLY_MS, at + MAX_KEEP_MS);
    // A token that is nearly out is used once and not kept.
    cached = keepUntil > at ? token : null;
    until = keepUntil;
    return token;
  }

  return {
    get() {
      if (cached !== null && now() < until) return Promise.resolve(cached);
      inFlight ??= fetchToken().finally(() => { inFlight = null; });
      return inFlight;
    },
    /** Forgets the cached token, or only `rejected` when given: a newer token that a concurrent call got meanwhile stays. */
    invalidate(rejected) {
      if (rejected !== undefined && cached !== rejected) return;
      cached = null;
      until = 0;
    },
    /** Kills a command that is running and stops any later one: the server is going away. */
    abort() {
      stop.abort();
    },
  };
}

/**
 * The token of a file, such as a projected Kubernetes service account token.
 * Read for every request and kept nowhere, because whoever writes the file
 * replaces it before it expires. The same face as `createTokens`.
 */
export function createFileTokens({ file }) {
  return {
    async get() {
      let text;
      try {
        const handle = await open(file, 'r');
        try {
          const { buffer, bytesRead } = await handle.read(Buffer.alloc(8193), 0, 8193, 0);
          // One byte more than a token may have: a longer file is refused, not cut.
          text = bytesRead > 8192 ? '' : buffer.toString('utf8', 0, bytesRead).trim();
        } finally {
          await handle.close();
        }
      } catch {
        // The message of the error names the path.
        throw new TokenError('the token file cannot be read');
      }
      if (!TOKEN.test(text)) throw new TokenError('the token file holds no usable token');
      return text;
    },
    invalidate() {},
    abort() {},
  };
}

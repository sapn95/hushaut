// The second way in, off unless it is configured: a program in the same
// Kubernetes cluster that proves who it is with a short-lived service account
// token in X-Workload-Token. The API server is asked whether the token is
// genuine and meant for this app (TokenReview), and a configured list says for
// which member of which households such an account acts. Everything that is
// not a clear yes is a no.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';

/** The header the token comes in, raw, without "Bearer". */
export const WORKLOAD_HEADER = 'x-workload-token';

/**
 * What a workload may call, as `METHOD scope pattern` of the route table: the
 * reads of the MCP server and the three adds. An allow list, so a new route is
 * closed until somebody writes it here. HEAD is not on it.
 */
export const WORKLOAD_ROUTES = new Set([
  'GET person /api/households',
  'GET household /api/household',
  'GET household /api/balance',
  'GET household /api/expenses',
  'GET household /api/expenses/:id',
  'GET household /api/list',
  'GET household /api/chores',
  'GET household /api/events',
  'POST household /api/list',
  'POST household /api/expenses',
  'POST household /api/events',
]);

/** Why a token was refused. The message is fixed text, safe for the log: it never carries a piece of a token or an address. */
export class WorkloadError extends Error {}

const TIMEOUT_MS = 3000;
const MAX_TOKEN = 8192;
const MAX_ANSWER_BYTES = 64 * 1024;
/** How long a yes or a no is remembered. */
const KEEP_MS = 30_000;
const MAX_KEPT = 100;
/** Reviews of tokens not remembered: a burst of this many, then one a second. */
const BURST = 10;
const REFILL_MS = 1000;
const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/** One POST over TLS that is verified against `ca` alone. Resolves with `{ status, body }`; the body is cut off past the limit. */
export function postJson(url, { headers, body, ca, signal }) {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(url, { method: 'POST', ca, agent: false, signal, headers: { ...headers, 'content-length': Buffer.byteLength(body) } }, res => {
      const chunks = [];
      let size = 0;
      res.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_ANSWER_BYTES) {
          req.destroy();
          reject(new WorkloadError('the token review answer is too large'));
        } else {
          chunks.push(chunk);
        }
      });
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

/** The `exp` of the token in milliseconds. Read only to refuse early and to bound the cache: nothing is believed because of it. */
function expiryOf(token) {
  try {
    const { exp } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    if (Number.isFinite(exp)) return exp * 1000;
  } catch {
    // Falls through: the parser's message would quote the token.
  }
  throw new WorkloadError('malformed workload token');
}

/**
 * Creates the verifier from `config.workload`. It resolves with
 * `{ email, households, via }` of the account, or rejects with a WorkloadError.
 * It reads the app's own token and the CA once before it resolves, so a wrong
 * path stops the start, and again for every review, because both are rotated.
 * `post` and `now` are injectable for tests.
 */
export async function createWorkloadVerifier({ audience, accounts, apiUrl, tokenFile, caFile, post = postJson, now = Date.now }) {
  const url = new URL('/apis/authentication.k8s.io/v1/tokenreviews', apiUrl);
  const credentials = () => Promise.all([readFile(tokenFile, 'utf8'), readFile(caFile, 'utf8')]);
  try {
    await credentials();
  } catch (err) {
    throw new Error(`workload tokens: the token file or the CA file cannot be read (${err.code ?? err.name})`, { cause: err });
  }

  const byUser = new Map(accounts.map(account => [account.user, account]));
  const kept = new Map();
  const pending = new Map();
  let allowance = BURST;
  let filledAt = now();

  function take() {
    const t = now();
    allowance = Math.min(BURST, allowance + Math.max(0, t - filledAt) / REFILL_MS);
    filledAt = t;
    if (allowance < 1) throw new WorkloadError('too many unknown tokens');
    allowance -= 1;
  }

  /** Asks the API server. Resolves with the account, or null for a clear no; rejects when there is no usable answer. */
  async function review(token) {
    let answer;
    try {
      const [own, ca] = await credentials();
      answer = await post(url, {
        ca,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { authorization: `Bearer ${own.trim()}`, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ apiVersion: 'authentication.k8s.io/v1', kind: 'TokenReview', spec: { token, audiences: [audience] } }),
      });
    } catch (err) {
      // The class only: a message could quote a header.
      throw err instanceof WorkloadError ? err : new WorkloadError(`the token review failed (${err.code ?? err.name})`, { cause: err });
    }
    if (answer.status !== 200 && answer.status !== 201) throw new WorkloadError(`the token review answered ${Number(answer.status)}`);
    if (answer.body.length > MAX_ANSWER_BYTES) throw new WorkloadError('the token review answer is too large');
    let status;
    try {
      status = JSON.parse(answer.body)?.status;
    } catch {
      status = undefined;
    }
    if (!status || typeof status !== 'object') throw new WorkloadError('the token review answer is malformed');
    // An authenticator that ignores audiences returns none, so the audience has to be named back.
    if (status.authenticated !== true || !Array.isArray(status.audiences) || !status.audiences.includes(audience)) return null;
    return byUser.get(status.user?.username) ?? null;
  }

  function remember(key, account, until) {
    kept.delete(key);
    if (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value);
    kept.set(key, { account, until });
  }

  const granted = account => {
    if (!account) throw new WorkloadError('workload token refused');
    return { email: account.email, households: account.households, via: account.via };
  };

  return async function verifyWorkload(token) {
    if (typeof token !== 'string' || token.length > MAX_TOKEN || !JWT.test(token)) throw new WorkloadError('malformed workload token');
    const expires = expiryOf(token);
    if (expires <= now()) throw new WorkloadError('workload token expired');
    const key = createHash('sha256').update(token).digest('base64');
    const hit = kept.get(key);
    if (hit && now() < hit.until) return granted(hit.account);
    let running = pending.get(key);
    if (!running) {
      take();
      running = review(token).then(account => {
        remember(key, account, Math.min(now() + KEEP_MS, expires));
        return account;
      }).finally(() => pending.delete(key));
      pending.set(key, running);
    }
    return granted(await running);
  };
}

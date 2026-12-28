// The public server on a port of its own, with a real database in a temporary
// directory and a verifier that fetches its keys from a fake Access.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { DEV_EMAIL } from '../../src/config.mjs';
import { openDatabase } from '../../src/store/db.mjs';
import { createStores } from '../../src/store/index.mjs';
import { createAccessVerifier } from '../../src/web/auth.mjs';
import { startServer } from '../../src/web/server.mjs';
import { AUD, TEAM, startCerts, token } from './access.mjs';

export const ORIGIN = 'https://hushaut.example.com';
export const LUCA = 'luca@example.com';
export const MARA = 'mara@example.com';
/** A valid token for an address that is nowhere: no membership, and not a founder. */
export const NORA = 'nora@example.com';

/**
 * Runs `body` against a running app. `body` gets `call(path, options)`, the
 * log lines, the database, the port and `stores`, what createStores made:
 * `access` and `forHousehold(id)`. No household exists yet; the test makes
 * its own (see `withHome` for the usual one). `options.jwt` is the token a
 * call sends (default: one for Luca), or null for none; `auth: 'none'` starts
 * without Access, as AUTH_MODE=none does. `port` fixes the port the app listens on
 * (default: a free one), for a client that must know its own address first. `routes` replaces the route table,
 * for a test that needs a handler of its own. `founders` are the addresses
 * that may start a household: Luca and Mara, as ALLOWED_EMAILS would say, or
 * the made-up address of AUTH_MODE=none. `signInPictures({ log })` builds the
 * fetcher of the sign-in picture for the app (with a fetch of the test's own),
 * and the option is off without it. `push({ stores, log })` builds the Web Push
 * service for the app, `{ publicKey, notifier }`, the same way (off without it).
 * `receiptReader({ log })` builds the receipt reader (over a fake `fetch`), off without it.
 */
export async function withApp(body, { auth = 'access', now = '2026-12-05T14:05:09Z', origin = ORIGIN, port: listenPort = 0, version = '0.0.0-test', routes, founders, verifyWorkload, signInPictures, push, receiptReader } = {}) {
  // Without Access every request is the one made-up address, and that is the founder.
  const lines = [];
  founders ??= auth === 'none' ? [DEV_EMAIL] : [LUCA, MARA];
  // The factory is the test's own code and may throw: run it before any resource exists, so nothing can leak.
  const signIn = signInPictures ? signInPictures({ log: line => lines.push(line) }) : null;
  const reader = receiptReader ? receiptReader({ log: line => lines.push(line) }) : null;
  const root = mkdtempSync(join(tmpdir(), 'hushaut-test-'));
  // Everything that is opened lives inside the try, so a start that fails (a port that is taken) releases what was opened before it.
  let db;
  let certs;
  let server;
  try {
    db = openDatabase(root);
    const stores = createStores(db, { timeZone: 'Europe/Zurich' });
    const pushService = push ? push({ stores, log: line => lines.push(line) }) : null;
    certs = await startCerts();
    const verify = auth === 'none' ? null : createAccessVerifier({
      teamDomain: TEAM,
      audience: AUD,
      fetchImpl: certs.fetchImpl,
    });
    server = await startServer({
      verify,
      stores,
      founders,
      ...(verifyWorkload ? { verifyWorkload } : {}),
      ...(routes ? { routes } : {}),
      ...(signIn ? { signInPictures: signIn } : {}),
      ...(pushService ? { push: pushService } : {}),
      ...(reader ? { receiptReader: reader } : {}),
      allowedOrigin: origin,
      version,
      timeZone: 'Europe/Zurich',
      log: line => lines.push(line),
      now: () => new Date(now),
    }, { port: listenPort, host: '127.0.0.1' });
    const { port } = server.address();

    /**
     * One request. `headers` are added. A method that is not GET or HEAD sends
     * the same-origin headers and `x-requested-with` unless `site` says
     * otherwise (`site: null` sends none of the three) or `xhr: false` leaves
     * out the last one.
     */
    const call = (path, { method = 'GET', jwt = token(), headers = {}, body: sent, site = 'same-origin', xhr = true, language } = {}) => new Promise((resolve, reject) => {
      const writes = method !== 'GET' && method !== 'HEAD';
      const sentHeaders = Object.fromEntries(Object.entries({
        ...(jwt ? { 'cf-access-jwt-assertion': jwt } : {}),
        ...(writes && site ? { 'sec-fetch-site': site, origin: origin ?? undefined, 'content-type': 'application/json' } : {}),
        ...(writes && site && xhr ? { 'x-requested-with': 'XMLHttpRequest' } : {}),
        ...(language ? { 'accept-language': language } : {}),
        ...headers,
      }).filter(([, value]) => value !== undefined));
      const payload = typeof sent === 'string' || Buffer.isBuffer(sent) ? sent : sent === undefined ? undefined : JSON.stringify(sent);
      // Node frames a body only for the methods it expects one on. A DELETE or
      // OPTIONS with a body would arrive unframed, as the start of the next request.
      if (payload !== undefined && !('content-length' in sentHeaders)) sentHeaders['content-length'] = Buffer.byteLength(payload);
      const req = request({ host: '127.0.0.1', port, path, method, headers: sentHeaders }, res => {
        const parts = [];
        res.on('data', c => parts.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts).toString('utf8'), raw: Buffer.concat(parts) }));
        res.on('error', reject);
      });
      req.on('error', reject);
      // An answer that never ends, such as one whose length header promises
      // more than was sent, fails the test instead of hanging the run.
      req.setTimeout(10_000, () => req.destroy(new Error(`no complete answer to ${method} ${path} within 10 s`)));
      req.end(payload);
    });
    await body({ call, lines, db, port, stores, push: pushService });
  } finally {
    if (server) await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
    await certs?.close();
    // A test may have closed it to make a handler fail.
    try { db?.close(); } catch { /* already closed */ }
    rmSync(root, { recursive: true, force: true });
  }
}

/** Paths that are not a household's: the app answers them without a prefix. */
const UNPREFIXED = /^\/(h\/|static\/|switch|welcome|manifest\.webmanifest|favicon\.ico|sw\.js|share|healthz|cal\/|api\/households)/;

/**
 * `withApp` for the tests of the household features: the first household is
 * made on demand, and a path written the way 0.2.1 wrote it (`/expenses`,
 * `/api/expenses`, `/`) is sent under `/h/1`, so that a test says what it
 * tests and not where the household is. A path that names a household, or
 * that belongs to none (`/static/`, `/switch`, `/welcome`, `/api/households`),
 * is sent as it is. `bare(path, options)` sends any path exactly as written.
 *
 * `members.create({ email, name, short, language })` makes household 1 with
 * its first person as administrator, then invites everybody else into it, and
 * answers the member. `members.add` adds a person without a sign-in. Everything
 * else on `members` and on `stores` is the bound store of household 1.
 */
export function withHome(body, options = {}) {
  const now = new Date(options.now ?? '2026-12-05T14:05:09Z');
  return withApp(async env => {
    const bound = () => env.stores.forHousehold(1);
    let admin = null;
    const members = new Proxy({}, {
      get(_, name) {
        if (name === 'create') {
          return ({ email, name: person, short, language }) => {
            // A household made through the API before this call counts: its administrator invites.
            admin ??= env.db.get("SELECT id FROM member WHERE household_id = 1 AND role = 'admin' ORDER BY id LIMIT 1")?.id ?? null;
            if (admin === null) {
              const made = env.stores.access.createHousehold({ email, household: 'Home', name: person, short, language }, now);
              admin = made.member;
              return bound().members.get(made.member);
            }
            return bound().members.invite({ email, name: person, short, language, role: 'member' }, { by: admin, now });
          };
        }
        if (name === 'add') return input => bound().members.add(input, { by: admin, now });
        return (...args) => bound().members[name](...args);
      },
    });
    const stores = new Proxy(env.stores, { get: (target, name) => (name in target ? target[name] : bound()[name]) });
    const call = (path, init) => env.call(path === '/' ? '/h/1/' : UNPREFIXED.test(path) ? path : `/h/1${path}`, init);
    // `bare` sends a path exactly as written, `/` included, which `call` would send to household 1.
    await body({ ...env, call, bare: env.call, members, stores });
  }, options);
}

/** A valid body for the form that starts a household. */
export const startBody = (overrides = {}) => ({ household: 'Example_Home', name: 'Luca', short: 'LU', language: 'de', ...overrides });

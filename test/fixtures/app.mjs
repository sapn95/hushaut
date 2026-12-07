// The public server on a port of its own, with a real database in a temporary
// directory and a verifier that fetches its keys from a fake Access.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { openDatabase } from '../../src/store/db.mjs';
import { createStores } from '../../src/store/index.mjs';
import { createAccessVerifier } from '../../src/web/auth.mjs';
import { startServer } from '../../src/web/server.mjs';
import { AUD, TEAM, startCerts, token } from './access.mjs';

export const ORIGIN = 'https://hushaut.example.com';
export const LUCA = 'luca@example.com';
export const MARA = 'mara@example.com';

/**
 * Runs `body` against a running app. `body` gets `call(path, options)`, the
 * log lines, the members store and the database. `options.jwt` is the token
 * a call sends (default: one for Luca), or null for none; `auth: 'none'`
 * starts without Access, as AUTH_MODE=none does. `routes` replaces the route
 * table, for a test that needs a handler of its own.
 */
export async function withApp(body, { auth = 'access', now = '2026-12-05T14:05:09Z', origin = ORIGIN, version = '0.0.0-test', routes } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'hushaut-test-'));
  const db = openDatabase(root);
  const stores = createStores(db, { timeZone: 'Europe/Zurich' });
  stores.household.init(new Date(now));
  const { members } = stores;
  const certs = await startCerts();
  const lines = [];
  const verify = auth === 'none' ? null : createAccessVerifier({
    teamDomain: TEAM,
    audience: AUD,
    allowedEmails: [LUCA, MARA],
    fetchImpl: certs.fetchImpl,
  });
  const server = await startServer({
    verify,
    stores,
    ...(routes ? { routes } : {}),
    allowedOrigin: origin,
    version,
    timeZone: 'Europe/Zurich',
    log: line => lines.push(line),
    now: () => new Date(now),
  }, { port: 0, host: '127.0.0.1' });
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
  try {
    await body({ call, lines, members, db, port, stores });
  } finally {
    await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
    await certs.close();
    // A test may have closed it to make a handler fail.
    try { db.close(); } catch { /* already closed */ }
    rmSync(root, { recursive: true, force: true });
  }
}

/** A valid sign-up body for the welcome form. */
export const signUp = (overrides = {}) => ({ name: 'Luca', short: 'lu', language: 'de', ...overrides });

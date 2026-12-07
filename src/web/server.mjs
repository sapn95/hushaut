// The public server, the one behind the tunnel. Every route needs a valid
// Cloudflare Access token for an address on the allow list, except two:
// /healthz, for the probes, and /cal/, because Google Calendar and Outlook
// cannot sign in. Under /cal/ the app is its own gatekeeper (see calendar()).
//
// Everything else goes through one dispatcher (handle()), in a fixed order,
// and the rules for a request that changes something are part of that order,
// not of a route: no route can opt out of them. ADR 7 has the reasons.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEV_EMAIL } from '../config.mjs';
import { pickLanguage, t } from '../i18n/index.mjs';
import { testFeed } from '../cal/testfeed.mjs';
import { isAnswer } from './answers.mjs';
import { iconPng } from './icon.mjs';
import { manifest } from './manifest.mjs';
import { navFor } from './nav.mjs';
import { errorPage, offlinePage } from './pages/errors.mjs';
import { buildTable, lookup } from './router.mjs';
import { ROUTES } from './routes/index.mjs';
import { PUBLIC, cacheFor, listPublic, resolveStatic } from './static.mjs';
import { className, mapStoreError } from './store-errors.mjs';

/** How much of a calendar client's name goes into a log line. */
const CLIENT_NAME_MAX = 120;

/** The largest body of a request that changes something: 16 KiB. */
export const BODY_LIMIT = 16 * 1024;

/**
 * The path as a log line may show it: cut short, and not at all when it looks
 * like a calendar link gone wrong. /CAL/... or /cal%2f... is not under /cal/,
 * so it is refused like any other path, but it may carry a feed's secret.
 */
const shownPath = path => (/^\/cal(?:\/|%2f|%5c)/i.test(path) ? '(a calendar path)' : path.slice(0, 200));

/** A request target is an absolute path: no host, no backslash (some parsers read it as a slash), no controls. */
const SAFE_PATH = /^\/[\u0021-\u005b\u005d-\u007e\u0080-\uffff]*$/;

/** What a failed request says, by status: the JSON text and the kind of error page. */
const FAILURES = {
  // A refused body is always an answer to an API call, so it has no page.
  400: { key: 'error.body', kind: null },
  403: { key: 'error.forbidden', kind: 'forbidden' },
  404: { key: 'error.not_found', kind: 'not_found' },
  405: { key: 'error.method', kind: 'method' },
  413: { key: 'error.too_large', kind: null },
  415: { key: 'error.media_type', kind: null },
  500: { key: 'error.server', kind: 'server' },
};

/** Sends a complete response with the headers every response carries. */
function send(res, status, type, body, extra = {}) {
  const payload = body ?? '';
  res.writeHead(status, {
    'content-type': type.startsWith('font/') || type === 'image/png' ? type : `${type}; charset=utf-8`,
    // Named for every answer, so that HEAD and GET carry the same fields and
    // a client can tell a cut-off body from a whole one.
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    // Nothing of this app is meant to be embedded or read by another site.
    'cross-origin-resource-policy': 'same-origin',
    // manifest-src and worker-src are named although default-src covers
    // them: the app's manifest and service worker are meant, nothing else.
    'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    ...extra,
  });
  res.end(payload);
}

/** Writes what a handler returned (see answers.mjs). Anything else is a bug in the handler. */
function deliver(res, answer) {
  if (!isAnswer(answer)) throw new TypeError('a handler must return page(), json(), redirect() or download()');
  switch (answer.kind) {
    case 'page': return send(res, answer.status, 'text/html', answer.html);
    case 'json': return send(res, answer.status, 'application/json', JSON.stringify(answer.value));
    case 'redirect': return send(res, answer.status, 'text/plain', '', { location: answer.location });
    default: return send(res, 200, answer.type, answer.body, { 'content-disposition': `attachment; filename="${answer.name}"` });
  }
}

/**
 * Reads the body of a request that changes something. Resolves with
 * `{ value }`, the JSON object, or `{ status, key, close }`: the status and
 * text key of the refusal, and whether the connection must be closed because
 * the rest of the body is not going to be read.
 */
function readJson(req) {
  // The content type is read as a media type: parameters (charset) do not count.
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') return Promise.resolve({ status: 415, key: 'error.media_type' });
  // A length above the limit is answered before a byte is read.
  if (Number(req.headers['content-length']) > BODY_LIMIT) return Promise.resolve({ status: 413, key: 'error.too_large', close: true });
  return new Promise(resolve => {
    let size = 0;
    const chunks = [];
    const onData = chunk => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        // A body that grows past the limit without announcing its size ends
        // the same way. Reading stops here; the connection is closed.
        req.off('data', onData);
        resolve({ status: 413, key: 'error.too_large', close: true });
        return;
      }
      chunks.push(chunk);
    };
    req.on('data', onData);
    req.on('end', () => {
      if (size > BODY_LIMIT) return;
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(value && typeof value === 'object' && !Array.isArray(value) ? { value } : { status: 400, key: 'error.body' });
      } catch {
        resolve({ status: 400, key: 'error.body' });
      }
    });
    req.on('error', () => resolve({ status: 400, key: 'error.body' }));
  });
}

/**
 * Builds the request handler. `deps`: verify (the Access verifier, or null
 * for AUTH_MODE=none), stores (the stores, `{ members }` and what else the
 * routes need), allowedOrigin (PUBLIC_ORIGIN for the same-origin check),
 * version, timeZone (for showing dates and for the test calendar), log, now,
 * and routes (the route list, the one of routes/ by default; a test may pass
 * its own).
 */
export function createApp(deps) {
  const { verify, stores, allowedOrigin, version, timeZone, log = console.log, now = () => new Date(), routes = ROUTES } = deps;
  const table = buildTable(routes);
  // The navigation shows an item only for a page that exists.
  const nav = navFor(table.filter(route => route.method === 'GET').map(route => route.pattern));
  const files = listPublic(PUBLIC);
  /** Names under /static/ that are made in code, not read from public/. */
  const generated = name => (name.startsWith('icons/') && iconPng(name.slice('icons/'.length)) !== null) || name === 'offline.html';

  /** `{ email }` for a request that may pass, `{ reason }` (fit for the log) for one that may not. */
  async function identify(req) {
    if (!verify) return { email: DEV_EMAIL };
    try {
      return await verify(req.headers['cf-access-jwt-assertion']);
    } catch (err) {
      return { reason: err.message };
    }
  }

  /**
   * A request that changes something must come from this site's own pages. A
   * same-origin check stands in for a CSRF token: the browser sets
   * Sec-Fetch-Site and Origin itself, and another site's form cannot fake
   * either. The custom header is the second lock: a plain cross-site form or
   * a no-cors fetch cannot add it, and a cross-site XHR that adds it needs a
   * CORS preflight, which this server never answers.
   */
  function sameOrigin(req) {
    const site = req.headers['sec-fetch-site'];
    // Neither header to go by (no PUBLIC_ORIGIN, and a client that does not
    // say where it posts from): refused, since nothing shows it is this page.
    if (!site && !allowedOrigin) return false;
    if ((site && site !== 'same-origin') || (allowedOrigin && req.headers.origin !== allowedOrigin)) return false;
    return req.headers['x-requested-with'] !== undefined;
  }

  /**
   * /cal/ is reachable without sign-in, so the app decides alone and tells
   * nothing: the one file there is served, and everything else is a plain 404,
   * never a 403 or a redirect, which a calendar client could not make sense
   * of. The log gets a fixed label and never the URL: the real feed will put a
   * secret in the path.
   *
   * The log does say how the file was asked for and by whom. The test file
   * is there to learn how Google Calendar and Outlook fetch a subscription,
   * and they fetch from their own servers under a name of their own. That
   * name comes from the client, so only printable ASCII is kept, and not much
   * of it.
   */
  function calendar(req, res, path) {
    // An empty name counts as none.
    const client = String(req.headers['user-agent'] || '-').replace(/[^\x20-\x7e]/g, '?').slice(0, CLIENT_NAME_MAX);
    if ((req.method === 'GET' || req.method === 'HEAD') && path === '/cal/test.ics') {
      log(`cal: test feed served (${req.method}) to ${client}`);
      return send(res, 200, 'text/calendar', testFeed({ now: now(), timeZone }));
    }
    log(`cal: unknown path (${req.method}) from ${client}`);
    return send(res, 404, 'text/plain', 'not found');
  }

  /** GET /static/<rest>. */
  function staticFile(req, res, rest) {
    const hit = resolveStatic(files, version, rest, generated);
    if (!hit) return send(res, 404, 'text/plain', 'not found');
    const { name, pinned } = hit;
    // The app icons are drawn in code (icon.mjs), under a fixed list of names.
    if (name.startsWith('icons/')) return send(res, 200, 'image/png', iconPng(name.slice('icons/'.length)), { 'cache-control': cacheFor({ pinned, type: 'image/png' }) });
    if (name === 'offline.html') {
      // The language is the visitor's, so the answer varies with it.
      return send(res, 200, 'text/html', offlinePage(version, pickLanguage(req.headers['accept-language'])), { 'cache-control': cacheFor({ pinned, type: 'text/html' }), vary: 'accept-language' });
    }
    const { type, path } = files.get(name);
    return send(res, 200, type, readFileSync(path), { 'cache-control': cacheFor({ pinned, type }) });
  }

  /** The 403, 404, 405 and 500 answers: JSON under /api/, a page elsewhere. */
  function fail(res, { status, api, language, key, extra, frame }) {
    const { key: defaultKey, kind } = FAILURES[status];
    if (api || !kind) return send(res, status, 'application/json', JSON.stringify({ error: t(language, key ?? defaultKey) }), extra);
    return send(res, status, 'text/html', errorPage({ language, version, kind, ...frame }), extra);
  }

  /**
   * Answers a store error as plan 5.3 says. `current` is only there for a
   * stale version. `asPage` is a page being read: a person who followed a link
   * with a value the store refuses (a bad `?month=`) gets a page, not raw JSON.
   */
  function answerStoreError(res, mapped, { api, language, asPage, frame }) {
    if (mapped.missing) return fail(res, { status: 404, api, language, frame });
    if (asPage) return send(res, mapped.status, 'text/html', errorPage({ language, version, kind: 'bad_request', ...frame }));
    const body = { error: t(language, mapped.key), field: mapped.field };
    if (mapped.current !== undefined) body.current = mapped.current;
    return send(res, mapped.status, 'application/json', JSON.stringify(body));
  }

  /** Runs one request that has passed the sign-in check. `at` carries what the log needs if it fails. */
  async function dispatch(req, res, who, path, query, at) {
    const accept = pickLanguage(req.headers['accept-language']);
    const api = path.startsWith('/api/');
    let found;
    /** The member behind the address, looked up once and only when something needs it. */
    const member = () => {
      if (found === undefined) found = { value: stores.members.findByEmail(who.email) ?? null };
      return found.value;
    };
    /** The language of the person, or the browser's when there is no person or the lookup fails: an error page must not depend on the database. */
    const languageForFailure = () => {
      try { return member()?.language ?? accept; } catch { return accept; }
    };
    /**
     * A member who mistypes a path keeps the navigation: the error page sits
     * in the app frame for them. Anybody else, and a member who was set
     * inactive, gets the bare page. Like the language, it must not depend on
     * the database answering.
     */
    const frameForFailure = () => {
      try {
        const person = member();
        return person && person.active !== 0 ? { member: person, nav } : undefined;
      } catch { return undefined; }
    };
    const refuse = (status, key, extra) => fail(res, { status, api, language: languageForFailure(), key, extra, frame: frameForFailure() });
    // The 500 answer is made outside this function and needs the same language.
    at.language = languageForFailure;

    // 2. Static files, the manifest and the worker. GET only.
    if (req.method === 'GET') {
      if (path.startsWith('/static/')) return staticFile(req, res, path.slice('/static/'.length));
      // What makes hushaut an app on a phone's home screen. Both sit behind
      // Access like everything else; the page asks for the manifest with its
      // cookie (crossorigin="use-credentials" in the layout).
      if (path === '/manifest.webmanifest') return send(res, 200, 'application/manifest+json', JSON.stringify(manifest(version)));
      // A browser that does not take the SVG icon, or shows a page without
      // the links (an error page of its own, a bookmark), asks for this path
      // without being told to. It gets the small PNG: every browser reads a
      // PNG under this name. A day, so a new drawing arrives without a new
      // address.
      if (path === '/favicon.ico') return send(res, 200, 'image/png', iconPng('icon-48.png'), { 'cache-control': 'private, max-age=86400' });
      // At the root, not under /static/: a worker's scope is the path it was
      // served from. no-cache, so a release reaches the browser at once.
      if (path === '/sw.js') {
        return send(res, 200, 'text/javascript', `const VERSION = ${JSON.stringify(version)};\n${readFileSync(join(PUBLIC, 'sw.js'), 'utf8')}`, { 'cache-control': 'no-cache' });
      }
    }

    // 3. A request that changes something must come from this site. This sits
    // before the lookup and applies to every path, so no route can opt out.
    const reads = req.method === 'GET' || req.method === 'HEAD';
    if (!reads && !sameOrigin(req)) return refuse(403, 'error.cross_site');

    // 4. The route.
    const hit = lookup(table, req.method, path);
    if (!hit) return refuse(404);
    if (hit.allowed) return refuse(405, undefined, { allow: hit.allowed.join(', ') });
    const { route, params } = hit;
    at.pattern = route.pattern;

    // 5. The member. A person who was set inactive may do nothing at all.
    const me = member();
    if (me && me.active === 0) return refuse(403);
    if (!me && route.member) {
      // A page sends a stranger to the form; the API says no.
      return reads && !api ? send(res, 303, 'text/plain', '', { location: '/welcome' }) : refuse(403);
    }

    // 6. The body.
    let body = null;
    if (!reads) {
      const read = await readJson(req);
      if (read.status) return refuse(read.status, read.key, read.close ? { connection: 'close' } : undefined);
      body = read.value;
    }

    // 7. The handler. A store error is an answer; anything else is a bug.
    const language = me?.language ?? accept;
    const context = { req, member: me, email: who.email, language, params, query, body, stores, now: now(), version, timeZone, t: (key, values) => t(language, key, values), nav };
    try {
      return deliver(res, await route.handler(context));
    } catch (err) {
      const mapped = mapStoreError(err);
      if (!mapped) throw err;
      return answerStoreError(res, mapped, { api, language, asPage: reads && !api, frame: me ? { member: me, nav } : undefined });
    }
  }

  return {
    /** The 'request' handler. */
    async handle(req, res) {
      const target = req.url ?? '';
      const at = target.indexOf('?');
      const path = at < 0 ? target : target.slice(0, at);
      if (!SAFE_PATH.test(path) || path.startsWith('//')) return send(res, 400, 'text/plain', 'bad request');
      if (req.method === 'GET' && path === '/healthz') return send(res, 200, 'text/plain', 'ok');
      if (path.startsWith('/cal/')) return calendar(req, res, path);
      const where = { pattern: null, language: null };
      try {
        const who = await identify(req);
        if (!who.email) {
          // Method, path without the query, and the reason: enough to find the
          // cause, and no address and no token.
          log(`refused ${req.method} ${shownPath(path)}: ${who.reason}`);
          return fail(res, { status: 403, api: path.startsWith('/api/'), language: pickLanguage(req.headers['accept-language']) });
        }
        await dispatch(req, res, who, path, new URLSearchParams(at < 0 ? '' : target.slice(at + 1)), where);
      } catch (err) {
        // The route pattern and the class of the error, and never its
        // message: a message can quote what a person typed.
        log(`error on ${req.method} ${where.pattern ?? '(no route)'}: ${className(err)}`);
        if (!res.headersSent) {
          // The person's own language when a member was found, like every other failure answer.
          fail(res, { status: 500, api: path.startsWith('/api/'), language: where.language?.() ?? pickLanguage(req.headers['accept-language']) });
        }
      }
    },
  };
}

/** Starts the public server. Resolves once it listens. */
export function startServer(deps, { port = 8080, host = '0.0.0.0' } = {}) {
  const app = createApp(deps);
  const log = deps.log ?? console.log;
  // The handler may not take the process down: whatever escapes it ends this
  // one request, and the line says what it was.
  const server = createServer((req, res) => {
    app.handle(req, res).catch(err => {
      log(`unhandled on ${req.method}: ${className(err)}`);
      if (!res.headersSent) res.writeHead(500).end();
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

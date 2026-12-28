// The public server, the one behind the tunnel. Every route needs a valid
// Cloudflare Access token, except two: /healthz, for the probes, and /cal/,
// because Google Calendar and Outlook cannot sign in. Under /cal/ the app is
// its own gatekeeper (see calendar()).
//
// A valid token is not yet a way in. The address needs an active membership
// in a household, or it must be a founder (ALLOWED_EMAILS), who may start
// one. A household's pages and API live under /h/<id>/ and are answered only
// to a member of that household: for anybody else it does not exist (404).

// Everything else goes through one dispatcher (handle()), in a fixed order,
// and the rules for a request that changes something are part of that order,
// not of a route: no route can opt out of them. ADR 7 has the reasons.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEV_EMAIL } from '../config.mjs';
import { pickLanguage, t } from '../i18n/index.mjs';
import { memberCalendar } from '../cal/feed.mjs';
import { testFeed } from '../cal/testfeed.mjs';
import { isAnswer, redirect } from './answers.mjs';
import { HINT_COOKIE, chosen, hintFrom, landing } from './choice.mjs';
import { iconPng } from './icon.mjs';
import { manifest } from './manifest.mjs';
import { navFor } from './nav.mjs';
import { errorPage, offlinePage } from './pages/errors.mjs';
import { buildTable, lookup } from './router.mjs';
import { ROUTES } from './routes/index.mjs';
import { PUBLIC, cacheFor, listPublic, resolveStatic } from './static.mjs';
import { className, mapStoreError } from './store-errors.mjs';
import { WORKLOAD_HEADER, WORKLOAD_ROUTES, WorkloadUnavailable } from './workload.mjs';
import { viaNote } from '../../public/lib/list-meta.js';

/** How much of a calendar client's name goes into a log line. */
const CLIENT_NAME_MAX = 120;

/** The largest body of a request that changes something: 16 KiB. A route may ask for more with `limit` (a picture does). */
export const BODY_LIMIT = 16 * 1024;

/**
 * The path as a log line may show it: cut short, and not at all when it looks
 * like a calendar link gone wrong. /CAL/... or /cal%2f... is not under /cal/,
 * so it is refused like any other path, but it may carry a feed's secret.
 */
const shownPath = path => (/^\/cal(?:\/|%2f|%5c)/i.test(path) ? '(a calendar path)' : path.slice(0, 200));

/**
 * A member's feed, on the raw path: 43 characters of the token alphabet and
 * `.ics`, nothing before or after. Matched with one exact expression and
 * before anything is looked up, so a path of any other shape never reaches the
 * database.
 */
const FEED_PATH = /^\/cal\/([A-Za-z0-9_-]{43})\.ics$/;

/**
 * The path of the share target, the one write that is no write. A browser
 * that shares to the installed app POSTs a multipart form here, and it cannot
 * add the X-Requested-With header the other writes need. The route changes
 * nothing and never reads the body: the answer is a redirect, sent with
 * `connection: close`, so a shared file is neither buffered nor kept. The
 * sign-in is still checked first. Only this path has the exception, and it is
 * the dispatcher's, not a flag a route can set.
 */
export const SHARE_PATH = '/share';

/** A request target is an absolute path: no host, no backslash (some parsers read it as a slash), no controls. */
const SAFE_PATH = /^\/[\u0021-\u005b\u005d-\u007e\u0080-\uffff]*$/;

/**
 * The household in a path, on the raw path: `/h/<id>` and what follows. A
 * leading zero or an escape (`/h/03/`, `/h/%33/`) does not match and falls to
 * the routes without a household, which have no such path (404).
 */
const HOUSEHOLD_PATH = /^\/h\/([1-9][0-9]{0,14})(\/.*)?$/;

/** Whether the path asks for the API: /api/..., or /h/<id>/api/... inside a household. The answer to a failure is JSON then. */
const isApi = path => (HOUSEHOLD_PATH.exec(path)?.[2] ?? path).startsWith('/api/');

/** What a failed request says, by status: the JSON text and the kind of error page. */
const FAILURES = {
  // A refused body is always an answer to an API call, so it has no page.
  400: { key: 'error.body', kind: null },
  403: { key: 'error.forbidden', kind: 'forbidden' },
  404: { key: 'error.not_found', kind: 'not_found' },
  405: { key: 'error.method', kind: 'method' },
  // An old tab of 0.2 writing to a path that moved under /h/<id>/.
  410: { key: 'error.updated', kind: null },
  // A queued write of one member that reaches the server under another member's session (see WRITER_HEADER).
  412: { key: 'error.writer_changed', kind: null },
  413: { key: 'error.too_large', kind: null },
  415: { key: 'error.media_type', kind: null },
  500: { key: 'error.server', kind: 'server' },
  // A workload token that could not be checked. Only programs see it.
  503: { key: 'error.unavailable', kind: null },
};

/** The header that names the household and member ids of the person who asked, for the service worker (public/sw.js reads the same name). */
export const MEMBERSHIPS_HEADER = 'x-hushaut-memberships';

/** Sent by the page with a write it replays from its queue: the member who wrote it. A session that belongs to another member refuses the write, so one person's queued change is never recorded as somebody else's. */
export const WRITER_HEADER = 'x-hushaut-writer';

/** Sends a complete response with the headers every response carries. */
function send(res, status, type, body, extra = {}) {
  const payload = body ?? '';
  res.writeHead(status, {
    'content-type': type.startsWith('font/') || type.startsWith('image/') ? type : `${type}; charset=utf-8`,
    // Named for every answer, so that HEAD and GET carry the same fields and
    // a client can tell a cut-off body from a whole one. A 304 has no body
    // and a length of 0 would claim the picture is empty, so it names none.
    ...(status === 304 ? {} : { 'content-length': Buffer.byteLength(payload) }),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    // Nothing of this app is meant to be embedded or read by another site.
    'cross-origin-resource-policy': 'same-origin',
    // manifest-src and worker-src are named although default-src covers
    // them: the app's manifest and service worker are meant, nothing else.
    'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    // The camera is for this site's own pages (the bill scanner) and nothing
    // else. The header is one for every answer, not per page, so it names the
    // camera for 'self' and switches off what the app never uses. The pages
    // cannot be framed (frame-ancestors), so 'self' means the top-level page.
    'permissions-policy': 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()',
    ...extra,
  });
  res.end(payload);
}

/** Writes what a handler returned (see answers.mjs). Anything else is a bug in the handler. */
function deliver(res, answer, extra = {}) {
  if (!isAnswer(answer)) throw new TypeError('a handler must return page(), json(), redirect() or download()');
  switch (answer.kind) {
    case 'page': return send(res, answer.status, 'text/html', answer.html, extra);
    case 'json': return send(res, answer.status, 'application/json', JSON.stringify(answer.value));
    case 'redirect': return send(res, answer.status, 'text/plain', '', { location: answer.location, ...extra });
    // A member's picture is private to the household and shown only to its members. The address carries the digest, so a kept copy is never stale; without it the browser asks every time and gets a 304.
    case 'image': return send(res, answer.status, answer.type, answer.bytes, {
      etag: `"${answer.etag}"`,
      'cache-control': answer.immutable ? 'private, max-age=31536000, immutable' : 'private, no-cache',
      // An <img> ignores both of these. They matter when somebody opens the address itself: the file is saved, not shown as a page, and if a browser showed it anyway it could run nothing.
      'content-disposition': 'attachment; filename="picture"',
      'content-security-policy': "default-src 'none'; sandbox",
    });
    default: return send(res, 200, answer.type, answer.body, { 'content-disposition': `attachment; filename="${answer.name}"` });
  }
}

/**
 * Reads the body of a request that changes something. Resolves with
 * `{ value }`, the JSON object, or `{ status, key, close }`: the status and
 * text key of the refusal, and whether the connection must be closed because
 * the rest of the body is not going to be read.
 */
function readJson(req, limit = BODY_LIMIT) {
  // The content type is read as a media type: parameters (charset) do not count.
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') return Promise.resolve({ status: 415, key: 'error.media_type' });
  // A length above the limit is answered before a byte is read.
  if (Number(req.headers['content-length']) > limit) return Promise.resolve({ status: 413, key: 'error.too_large', close: true });
  return new Promise(resolve => {
    let size = 0;
    const chunks = [];
    const onData = chunk => {
      size += chunk.length;
      if (size > limit) {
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
      if (size > limit) return;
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
 * for AUTH_MODE=none), verifyWorkload (what `createWorkloadVerifier` made, or
 * null when workload tokens are off), stores (what createStores made: `access`, which looks
 * across households, and `forHousehold(id)`, which binds the stores a handler
 * gets), founders (the addresses that may start a household), allowedOrigin
 * (PUBLIC_ORIGIN for the same-origin check, and for the Secure flag of the
 * hint cookie), version, timeZone (for showing dates and for the test
 * calendar), signInPictures (the fetcher of the sign-in picture, or null when
 * the option is off), push (`{ publicKey, notifier }` when Web Push is set up,
 * else null), receiptReader (what `createReader` made, or null when reading
 * receipts is off), log, now, and routes (the route list, the one of routes/ by
 * default; a test may pass its own).
 */
export function createApp(deps) {
  const { verify, verifyWorkload = null, stores, allowedOrigin, version, timeZone, log = console.log, now = () => new Date(), routes = ROUTES, signInPictures = null, push = null, receiptReader = null } = deps;
  const founders = new Set([...(deps.founders ?? [])].map(address => String(address).trim().toLowerCase()));
  const table = buildTable(routes);
  // The navigation shows an item only for a page that exists in a household.
  const nav = navFor(table.filter(route => route.method === 'GET' && route.scope === 'household').map(route => route.pattern));
  // The host ends every UID in a feed. The origin is configuration, not a request path, so parsing it is safe.
  const feedHost = allowedOrigin ? new URL(allowedOrigin).host : undefined;
  // The hint cookie says which household the person looked at last. It is a
  // hint and holds no address and no name; HttpOnly because no script reads it.
  const hintCookie = id => `${HINT_COOKIE}=${id}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly${allowedOrigin?.startsWith('https:') ? '; Secure' : ''}`;
  const files = listPublic(PUBLIC);
  /** Names under /static/ that are made in code, not read from public/. */
  const generated = name => (name.startsWith('icons/') && iconPng(name.slice('icons/'.length)) !== null) || name === 'offline.html';

  /** `{ email }` for a request that may pass, `{ reason }` (fit for the log) for one that may not. */
  async function identify(req) {
    // With workload tokens on, a request that carries the header is a workload's and nothing else: a bad token is not helped by an Access assertion, and a request with both is nobody's.
    const token = req.headers[WORKLOAD_HEADER];
    if (verifyWorkload && token !== undefined) {
      if (req.headers['cf-access-jwt-assertion'] !== undefined) return { reason: 'both a workload token and an Access assertion' };
      try {
        // The peer of the connection itself: a forwarded header is whatever the client says it is.
        const { email, households, via } = await verifyWorkload(token, req.socket.remoteAddress);
        return { email, workload: { households, via } };
      } catch (err) {
        // No answer is not a no: say when to come back. No other way in either way.
        return { reason: err.message, ...(err instanceof WorkloadUnavailable ? { retryAfter: err.retryAfter } : {}) };
      }
    }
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
   * nothing: the test file and a member's own feed are served, and everything
   * else is a plain 404, never a 403 or a redirect, which a calendar client
   * could not make sense of. A wrong token, a path that is no token and a
   * failed lookup all answer with the same bytes. The log gets a fixed label
   * and never the URL: the path holds the feed's secret.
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
    const reads = req.method === 'GET' || req.method === 'HEAD';
    if (reads && path === '/cal/test.ics') {
      log(`cal: test feed served (${req.method}) to ${client}`);
      return send(res, 200, 'text/calendar', testFeed({ now: now(), timeZone }));
    }
    const token = reads ? FEED_PATH.exec(path)?.[1] : undefined;
    if (token) {
      let body = null;
      try {
        const found = stores.feeds.lookup(token);
        if (found) body = memberCalendar({ stores, found, now: now(), timeZone, host: feedHost });
      } catch (err) {
        // The class only: a message could quote a row.
        log(`cal: lookup failed (${className(err)})`);
      }
      if (body !== null) {
        log(`cal: feed served (${req.method}) to ${client}`);
        // One person's calendar: the default no-store stays, so no copy
        // outlives a link that was turned off or renewed.
        return send(res, 200, 'text/calendar', body);
      }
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
  function fail(res, { status, api, language, key, extra, frame, as }) {
    const { key: defaultKey, kind: defaultKind } = FAILURES[status];
    // `as` names a more exact page for the same status (a member on an administrators' page).
    const kind = as ?? defaultKind;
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

  /**
   * Runs one request that has passed the sign-in check. `target` is the raw
   * request target (path and query), `at` carries what the log needs if it
   * fails.
   */
  async function dispatch(req, res, who, path, query, target, at) {
    const accept = pickLanguage(req.headers['accept-language']);
    const prefix = HOUSEHOLD_PATH.exec(path);
    // What the route table is asked: the path without the household.
    const rest = prefix ? prefix[2] ?? '/' : path;
    const api = isApi(path);
    // A workload starts no household, whatever its member may.
    const founder = !who.workload && founders.has(who.email);
    /** Who is asking and for which household, once the path has named one and the address has a place in it. */
    let inside = null;
    let found;
    /** The households this address belongs to, looked up once. */
    const memberships = () => {
      if (found === undefined) {
        const all = stores.access.memberships(who.email);
        // A workload sees only the households its configuration names.
        found = who.workload ? all.filter(m => who.workload.households.includes(m.household)) : all;
      }
      return found;
    };
    /** The language of the person in this household, or the browser's: an error page must not depend on the database. */
    const languageForFailure = () => inside?.member.language ?? accept;
    /** A member who mistypes a path keeps the navigation: the error page sits in the frame for them. Anybody else gets the bare page. */
    const frameForFailure = () => (inside ? { member: inside.member, nav: inside.nav } : undefined);
    // The share target's body is never read, so every answer to it, a refusal too, must end the connection.
    const refuse = (status, key, extra, as) => fail(res, { status, api, language: languageForFailure(), key, extra: sharing ? { ...extra, connection: 'close' } : extra, frame: frameForFailure(), as });
    // The 500 answer is made outside this function and needs the same language.
    at.language = languageForFailure;

    const reads = req.method === 'GET' || req.method === 'HEAD';
    const sharing = req.method === 'POST' && path === SHARE_PATH;

    // 1b. A workload gets the routes on the allow list in the households named for it, and nothing else: no page, no file, no other method.
    if (who.workload) {
      const scope = prefix ? 'household' : 'person';
      const pattern = lookup(table, req.method, prefix ? rest : path, scope)?.route?.pattern;
      if (!WORKLOAD_ROUTES.has(`${req.method} ${scope} ${pattern}`)) {
        log(`refused ${req.method} ${shownPath(path)}: not allowed for a workload`);
        return refuse(403);
      }
      if (prefix && !who.workload.households.includes(Number(prefix[1]))) return refuse(404);
    }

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
    // A verified workload is no browser and sends no cookie, so there is nothing another site could make it send. Only the verification counts, never the header.
    if (!reads && !sharing && !who.workload && !sameOrigin(req)) return refuse(403, 'error.cross_site');

    // 3b. A valid token is not a way in. An address with no household and no
    // right to start one gets the 403 page, and the log line says why without
    // the address. A path that names a household is left to step 4: there that
    // address is a stranger like any other, and gets the 404 of a household
    // that does not exist.
    const mine = memberships();
    if (!prefix && !mine.length && !founder) {
      log(`refused ${req.method} ${shownPath(path)}: no household`);
      return refuse(403);
    }

    // 4. The route. A path with a household is answered to a member of that
    // household, and for anybody else that household does not exist.
    let hit;
    let base = '';
    if (prefix) {
      const id = Number(prefix[1]);
      const membership = stores.access.membership(who.email, id);
      if (!membership) return refuse(404);
      if (!reads && req.headers[WRITER_HEADER] !== undefined && req.headers[WRITER_HEADER] !== String(membership.member.id)) return refuse(412);
      base = `/h/${id}`;
      inside = { member: membership.member, household: membership.household, nav: { ...nav, base, household: membership.household, memberships: mine } };
      hit = lookup(table, req.method, rest, 'household');
    } else {
      hit = lookup(table, req.method, path, 'person');
      if (!hit) {
        // A household page asked for without its prefix: an old bookmark, or
        // the installed app's own address. A GET is sent to the household the
        // person belongs in; anything else has no such route.
        const old = reads && !api ? lookup(table, req.method, path, 'household') : null;
        if (!old?.route) {
          // A write to a path that only exists under /h/<id>/ comes from a tab
          // of 0.2 that was open during the upgrade. It is refused with a text
          // that says so, and never redirected: a redirect would let a stale
          // tab write into a household chosen by cookie.
          if (!reads && lookup(table, req.method, path, 'household')?.route) return refuse(410);
          return refuse(404);
        }
        const hint = hintFrom(req.headers.cookie);
        const id = chosen(mine, hint);
        // The query goes along as it came. Node's parser has refused a target with a control or non-ASCII byte before this point, so the Location header holds plain text.
        const carried = target.indexOf('?') < 0 ? '' : target.slice(target.indexOf('?'));
        return deliver(res, redirect(id === null ? landing({ memberships: mine, hint, founder }) : `/h/${id}${path}${carried}`));
      }
    }
    if (!hit) return refuse(404);
    if (hit.allowed) return refuse(405, undefined, { allow: hit.allowed.join(', ') });
    const { route, params } = hit;
    at.pattern = route.pattern;

    // 5. Who may use the route. An administrator's route is for the
    // administrators of this household; a founder's route is for a founder.
    if (route.admin && inside.member.role !== 'admin') return refuse(403, undefined, undefined, 'admin_only');
    if (route.founder && !founder) return refuse(403);

    // 6. The body.
    let body = null;
    if (!reads && !sharing) {
      const read = await readJson(req, route.limit);
      if (read.status) {
        if (read.close) lingerClose(req, res);
        return refuse(read.status, read.key, read.close ? { connection: 'close' } : undefined);
      }
      body = read.value;
      // Booking can also take checked items off the shopping list, which is more than an add.
      if (who.workload && body.finish_list !== undefined) return refuse(403);
      // The body may take a while, and an administrator may deactivate the
      // person, or take their address away, in that time. The member row is
      // still there, so the store would accept it. Look again, and keep the
      // answer: the role may have changed too.
      if (inside) {
        const again = stores.access.membership(who.email, inside.household.id);
        if (again?.member.id !== inside.member.id) return refuse(404);
        inside = { ...inside, member: again.member, household: again.household };
        if (route.admin && inside.member.role !== 'admin') return refuse(403, undefined, undefined, 'admin_only');
      }
    }

    // 7. The handler. A store error is an answer; anything else is a bug. A
    // household handler gets the bound stores and never the address: only a
    // handler of a route without a household can read it.
    const language = languageForFailure();
    const common = { req, ...(who.workload ? { via: who.workload.via } : {}), language, params, query, body, now: now(), version, timeZone, log, signOut: Boolean(verify), signInPicture: signInPictures !== null, push: push ? { on: true, publicKey: push.publicKey } : { on: false }, receiptReader, t: (key, values) => t(language, key, values) };
    const context = inside
      ? { ...common, member: inside.member, household: inside.household, base, memberships: mine, stores: stores.forHousehold(inside.household.id), nav: inside.nav }
      : { ...common, email: who.email, founder, memberships: mine, hint: hintFrom(req.headers.cookie), stores, nav };
    // The sign-in picture is fetched in the background after a page of a
    // member: nothing waits for it and nothing in it can fail the request.
    if (inside && signInPictures && reads && !api) signInPictures.refresh({ stores: context.stores, member: inside.member.id, cookie: req.headers.cookie, now: context.now }).catch(() => {});
    try {
      const answer = await route.handler(context);
      // A write that was answered may tell somebody. The notifier only queues a job and is written never to throw, but the write is committed here: whatever it does, the answer stays the answer, and a failure is one fixed line.
      if (inside && push && !reads) {
        try {
          // The others are told that a program did it in the member's name.
          const actor = { ...inside.member, name: `${inside.member.name}${viaNote(who.workload?.via)}` };
          push.notifier.afterWrite({ method: req.method, pattern: route.pattern, answer, member: actor, household: inside.household });
        } catch {
          log('push: after-write failed');
        }
      }
      // A page of a household that was shown is the one to come back to.
      // Only a page read with GET sets it: an API answer or a redirect says
      // nothing about where the person was.
      const cookie = inside && req.method === 'GET' && isAnswer(answer) && answer.kind === 'page' && answer.status === 200;
      // The share target's body was not read, so the connection must not be reused.
      // The service worker reads the memberships off a page it has just fetched: it keeps the shopping list page of a household for use without a connection, and drops a copy that does not belong to the person who is signed in now. Ids only, the same ones the page carries in its links.
      const headers = cookie ? { 'set-cookie': hintCookie(inside.household.id), [MEMBERSHIPS_HEADER]: mine.map(m => `${m.household}.${m.member}`).join(',') } : sharing ? { connection: 'close' } : {};
      return deliver(res, answer, headers);
    } catch (err) {
      const mapped = mapStoreError(err);
      if (!mapped) throw err;
      return answerStoreError(res, mapped, { api, language, asPage: reads && !api, frame: frameForFailure() });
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
          const unread = req.method === 'POST' && path === SHARE_PATH;
          const extra = { ...(unread ? { connection: 'close' } : {}), ...(who.retryAfter ? { 'retry-after': String(who.retryAfter) } : {}) };
          return fail(res, { status: who.retryAfter ? 503 : 403, api: isApi(path), language: pickLanguage(req.headers['accept-language']), extra });
        }
        await dispatch(req, res, who, path, new URLSearchParams(at < 0 ? '' : target.slice(at + 1)), target, where);
      } catch (err) {
        // The route pattern and the class of the error, and never its
        // message: a message can quote what a person typed.
        log(`error on ${req.method} ${where.pattern ?? '(no route)'}: ${className(err)}`);
        if (!res.headersSent) {
          // The person's own language when a member was found, like every other failure answer.
          fail(res, { status: 500, api: isApi(path), language: where.language?.() ?? pickLanguage(req.headers['accept-language']) });
        }
      }
    },
  };
}

/** How long a refused connection may stay open after the answer while the client finishes sending: 5 seconds. */
const LINGER_MS = 5000;

/**
 * Closes the connection after the answer without a reset. A server that closes
 * while the client's body is still arriving makes the kernel send a reset, and
 * a reset can discard the answer that was just written. So the rest of the body
 * is thrown away as it comes, the answer is flushed with a FIN, and the socket
 * is destroyed when the client ends its side, or after `LINGER_MS`.
 */
function lingerClose(req, res) {
  const { socket } = req;
  if (!socket || socket.destroyed) return;
  // Node would destroy the socket right after the answer. This takes that over.
  socket.destroySoon = () => {};
  req.resume();
  const timer = setTimeout(() => socket.destroy(), LINGER_MS);
  timer.unref();
  socket.once('close', () => clearTimeout(timer));
  socket.once('end', () => socket.destroy());
  res.once('finish', () => socket.end());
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

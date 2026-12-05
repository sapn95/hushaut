// The public server, the one behind the tunnel. Every route needs a valid
// Cloudflare Access token for an address on the allow list, except two:
// /healthz, for the probes, and /cal/, because Google Calendar and Outlook
// cannot sign in. Under /cal/ the app is its own gatekeeper (see calendar()).
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEV_EMAIL } from '../config.mjs';
import { pickLanguage, t } from '../i18n/index.mjs';
import { ConflictError, validateMember } from '../store/members.mjs';
import { testFeed } from '../cal/testfeed.mjs';
import { homePage, welcomePage, manifest, offlinePage } from './pages.mjs';
import { iconPng } from './icon.mjs';

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');

/** The files under /static/, by name. A name that is not a key here is a 404, which is also what stops path tricks. */
const STATIC = {
  'icon.svg': 'image/svg+xml',
  'app.css': 'text/css',
  'install.js': 'text/javascript',
  'home.js': 'text/javascript',
  'welcome.js': 'text/javascript',
  'fonts/schibsted-grotesk.woff2': 'font/woff2',
  'fonts/ibm-plex-mono-400.woff2': 'font/woff2',
  'fonts/ibm-plex-mono-600.woff2': 'font/woff2',
  'fonts/OFL-schibsted-grotesk.txt': 'text/plain',
  'fonts/OFL-ibm-plex-mono.txt': 'text/plain',
};

/** How much of a calendar client's name goes into a log line. */
const CLIENT_NAME_MAX = 120;

/**
 * The path as a log line may show it: cut short, and not at all when it looks
 * like a calendar link gone wrong. /CAL/... or /cal%2f... is not under /cal/,
 * so it is refused like any other path, but it may carry a feed's secret.
 */
const shownPath = path => (/^\/cal(?:\/|%2f|%5c)/i.test(path) ? '(a calendar path)' : path.slice(0, 200));

/** A request target is an absolute path: no host, no backslash (some parsers read it as a slash), no controls. */
const SAFE_PATH = /^\/[\u0021-\u005b\u005d-\u007e\u0080-\uffff]*$/;

/** Sends a complete response with the headers every response carries. */
function send(res, status, type, body, extra = {}) {
  res.writeHead(status, {
    'content-type': type.startsWith('font/') || type === 'image/png' ? type : `${type}; charset=utf-8`,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    // manifest-src and worker-src are named although default-src covers
    // them: the app's manifest and service worker are meant, nothing else.
    'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    ...extra,
  });
  res.end(body);
}

/**
 * Builds the request handler. `deps`: verify (the Access verifier, or null
 * for AUTH_MODE=none), members (the member store), allowedOrigin (PUBLIC_ORIGIN
 * for the same-origin check), version, timeZone (for showing dates and for the
 * test calendar), log, now.
 */
export function createApp(deps) {
  const { verify, members, allowedOrigin, version, timeZone, log = console.log, now = () => new Date() } = deps;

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
   * A POST must come from this site's own pages. A same-origin check stands in
   * for a CSRF token: the browser sets Sec-Fetch-Site and Origin itself, and
   * another site's form cannot fake either.
   */
  function sameOrigin(req) {
    const site = req.headers['sec-fetch-site'];
    // Neither header to go by (no PUBLIC_ORIGIN, and a client that does not
    // say where it posts from): refused, since nothing shows it is this page.
    if (!site && !allowedOrigin) return false;
    return !((site && site !== 'same-origin') || (allowedOrigin && req.headers.origin !== allowedOrigin));
  }

  const sendJson = (res, status, body) => send(res, status, 'application/json', JSON.stringify(body));

  /** A JSON object body of at most `limit` bytes, or null. */
  function jsonBody(req, limit = 4096) {
    return new Promise(resolve => {
      let size = 0;
      const chunks = [];
      req.on('data', c => { size += c.length; if (size <= limit) chunks.push(c); });
      req.on('end', () => {
        if (size > limit) return resolve(null);
        try {
          const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          resolve(value && typeof value === 'object' && !Array.isArray(value) ? value : null);
        } catch {
          resolve(null);
        }
      });
      req.on('error', () => resolve(null));
    });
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
      const feed = testFeed({ now: now(), timeZone });
      // HEAD is GET without the body; node leaves the body out by itself. The
      // length is named, so that both answers carry the same header fields.
      return send(res, 200, 'text/calendar', feed, { 'content-length': Buffer.byteLength(feed) });
    }
    log(`cal: unknown path (${req.method}) from ${client}`);
    return send(res, 404, 'text/plain', 'not found');
  }

  /** GET /static/<name>. */
  function staticFile(req, res, file, query) {
    // The pages ask for ?v=<version>, so a release is a new URL and the old
    // file can be cached for good; anything else for five minutes. A script a
    // page script imports (install.js) comes without the version and is asked
    // for again each time, so a stale one never sits beside a new page script.
    const pinned = query.get('v') === version;
    const unpinned = STATIC[file] === 'text/javascript' ? 'no-cache' : 'max-age=300';
    const cache = { 'cache-control': pinned ? 'public, max-age=31536000, immutable' : unpinned };
    // The app icons are drawn in code (icon.mjs), under a fixed list of names.
    if (file.startsWith('icons/')) {
      const png = iconPng(file.slice('icons/'.length));
      return png ? send(res, 200, 'image/png', png, cache) : send(res, 404, 'text/plain', 'not found');
    }
    if (file === 'offline.html') return send(res, 200, 'text/html', offlinePage(version, pickLanguage(req.headers['accept-language'])), cache);
    if (!Object.hasOwn(STATIC, file)) return send(res, 404, 'text/plain', 'not found');
    return send(res, 200, STATIC[file], readFileSync(join(PUBLIC, file)), cache);
  }

  /** POST /api/members: the signed-in address becomes a member. */
  async function createMember(req, res, email, language) {
    if (!sameOrigin(req)) return sendJson(res, 403, { error: 'cross-site request refused' });
    const body = await jsonBody(req);
    if (!body) return sendJson(res, 400, { error: t(language, 'error.body') });
    const checked = validateMember(body);
    if (!checked.ok) return sendJson(res, 400, { error: t(language, checked.error), field: checked.field });
    try {
      const member = members.create({ email, ...checked.value }, now());
      log('member created');
      return sendJson(res, 201, { name: member.name, short: member.short, language: member.language });
    } catch (err) {
      if (!(err instanceof ConflictError)) throw err;
      const key = err.field === 'short' ? 'error.short_taken' : 'error.member_exists';
      return sendJson(res, 409, { error: t(language, key), field: err.field });
    }
  }

  /** Routes one request that has passed the sign-in check. */
  function route(req, res, email, path, query) {
    if (req.method === 'GET' && path.startsWith('/static/')) return staticFile(req, res, path.slice('/static/'.length), query);
    // What makes hushaut an app on a phone's home screen. Both sit behind
    // Access like everything else; the page asks for the manifest with its
    // cookie (crossorigin="use-credentials" in the layout).
    if (req.method === 'GET' && path === '/manifest.webmanifest') {
      return send(res, 200, 'application/manifest+json', JSON.stringify(manifest(version)));
    }
    // At the root, not under /static/: a worker's scope is the path it was
    // served from. no-cache, so a release reaches the browser at once.
    if (req.method === 'GET' && path === '/sw.js') {
      return send(res, 200, 'text/javascript', `const VERSION = ${JSON.stringify(version)};\n${readFileSync(join(PUBLIC, 'sw.js'), 'utf8')}`, { 'cache-control': 'no-cache' });
    }
    const member = members.findByEmail(email);
    const language = member?.language ?? pickLanguage(req.headers['accept-language']);
    if (req.method === 'GET' && path === '/') {
      if (!member) return send(res, 303, 'text/plain', '', { location: '/welcome' });
      return send(res, 200, 'text/html', homePage({ member, version, timeZone, now: now() }));
    }
    if (req.method === 'GET' && path === '/welcome') {
      if (member) return send(res, 303, 'text/plain', '', { location: '/' });
      return send(res, 200, 'text/html', welcomePage({ language, version }));
    }
    if (req.method === 'POST' && path === '/api/members') return createMember(req, res, email, language);
    return send(res, 404, 'text/plain', 'not found');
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
      const who = await identify(req);
      if (!who.email) {
        // Method, path without the query, and the reason: enough to find the
        // cause, and no address and no token.
        log(`refused ${req.method} ${shownPath(path)}: ${who.reason}`);
        return send(res, 403, 'text/plain', 'forbidden');
      }
      try {
        await route(req, res, who.email, path, new URLSearchParams(at < 0 ? '' : target.slice(at + 1)));
      } catch (err) {
        log(`error on ${req.method} ${shownPath(path)}: ${err.message}`);
        if (!res.headersSent) send(res, 500, 'text/plain', 'something went wrong; see the log');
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
      log(`unhandled on ${req.method}: ${err.message}`);
      if (!res.headersSent) res.writeHead(500).end();
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

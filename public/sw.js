// The service worker, served at /sw.js so that its scope is the whole site.
// The server puts `const VERSION = "<version>";` in front of this file, so a
// release is a new worker, and the new worker drops the caches of the old.
//
// It keeps as little as it can. Pages and everything under /api/ hold personal
// data and are sent no-store, so it never caches them. What it keeps is the
// files under /static/<VERSION>/, which never change under their URL, and one
// small page to show when a page cannot be fetched.
//
// It must never answer a page load from the cache while the network answers.
// Once the Access session has expired, a page served from the cache would
// mean no request reaches Access, and nobody could sign in again. The one
// exception is the shopping list, which has to open in a shop without
// reception: its page is kept, per household, and served only when the
// network gives no answer at all (see "The shopping list without a
// connection" below).

const CACHE = `hushaut-${VERSION}`;
// The server writes the version into a URL with encodeURIComponent, so the
// worker does the same, or a version with a character a URL does not allow
// would never match.
const BASE = `/static/${encodeURIComponent(VERSION)}/`;
const OFFLINE = `${BASE}offline.html`;
// /api/ and /h/<id>/api/. The household's pages need nothing else: a page is
// always fetched from the network, and /static/ is the same for every household.
const API = /^\/(h\/[0-9]+\/)?api\//;

// The shopping list without a connection. These names are the same as in
// public/lib/offline-queue.js (the worker cannot import it); a test compares them.
const QUEUE_DB = 'hushaut-list-queue';
const QUEUE_STORE = 'queues';
const SYNC_TAG = 'hushaut-list-sync';
// The household page of the list, with the household's id in it.
const LIST_PAGE = /^\/h\/([0-9]{1,15})\/list$/;
// Written by the server on every page of a household: the household and member ids of the person who asked, `2.5,7.9`. Ids only.
const MEMBERSHIPS = 'x-hushaut-memberships';
const PAIR = /^[0-9]{1,15}\.[0-9]{1,15}$/;
// Cloudflare Access answers this path on its own edge; the worker only sees the request go by.
const SIGN_OUT = '/cdn-cgi/access/logout';
// How many files of one page the worker fetches ahead (scripts, styles, fonts, icons and what the scripts import).
const PRECACHE_MAX = 60;

// Sharing to the app (the share_target of the manifest). The worker takes the
// POST on the device: it reads the form, keeps one picture or PDF and the
// shared words in a cache of its own for the page to collect, and answers 303.
// The server never receives the file. These names are the same as in
// public/lib/handover.js, which reads the entry and deletes it; a test
// compares the two, because a worker cannot import.
const SHARE = '/share';
const HANDOVER = 'handover-share';
const HANDOVER_META = 'https://handover.invalid/meta';
const HANDOVER_FILE = 'https://handover.invalid/file';
const HANDOVER_MAX_AGE_MS = 10 * 60 * 1000;
// More than this is not kept, so a huge file cannot fill the device's storage for a hand-over of ten minutes.
const SHARE_FILE_MAX = 25 * 1024 * 1024;
const SHARE_TEXT_MAX = 500;
const SHARE_TYPE = /^(?:image\/[a-z0-9.+-]+|application\/pdf)$/i;

/** A form value as short text; a file or nothing is an empty text. */
const shortText = value => (typeof value === 'string' ? value.slice(0, SHARE_TEXT_MAX) : '');

// Changes to the hand-over cache run one after the other. Otherwise a sweep that read the metadata of the old entry could delete the entry a share has just written.
let handoverQueue = Promise.resolve();
const exclusive = task => {
  const run = handoverQueue.then(task);
  handoverQueue = run.catch(() => {});
  return run;
};

/** Deletes a hand-over nobody collected within ten minutes. Runs when the worker starts and when a new version takes over. */
const sweepHandover = () => exclusive(sweepNow);
async function sweepNow() {
  try {
    if (!(await caches.has(HANDOVER))) return;
    const answer = await (await caches.open(HANDOVER)).match(HANDOVER_META);
    const meta = answer ? await answer.json() : null;
    const age = Date.now() - (meta?.at ?? Number.NEGATIVE_INFINITY);
    if (!(age >= 0 && age <= HANDOVER_MAX_AGE_MS)) await caches.delete(HANDOVER);
  } catch {
    // An entry that cannot be read is no use to anybody. When the browser refuses the cache itself, nothing is kept and the delete fails too.
    await caches.delete(HANDOVER).catch(() => {});
  }
}
sweepHandover();

/**
 * Takes a shared item and sends the person on. Any failure still ends in the
 * redirect: the page then finds no hand-over and says so, which is better
 * than an error page for something that was shared from another app.
 */
async function takeShare(request) {
  // A real share is started by the browser or the system, which sends `none` (or no header at all in an old browser). A page of another site that posts a form here is refused before anything is stored, so it cannot plant data in the form.
  const origin = request.headers?.get?.('sec-fetch-site');
  if (origin === 'cross-site' || origin === 'same-site') return Response.redirect(new URL(`${SHARE}?shared=none`, self.location.origin).href, 303);
  try {
    const form = await request.formData();
    await exclusive(() => keepShare(form));
  } catch {
    await caches.delete(HANDOVER).catch(() => {});
  }
  return Response.redirect(new URL(`${SHARE}?shared=1`, self.location.origin).href, 303);
}

/** Replaces the hand-over with the shared form. Runs inside `exclusive`; a failure leaves nothing behind. */
async function keepShare(form) {
  try {
    const meta = { at: Date.now(), title: shortText(form.get('title')), text: shortText(form.get('text')), file: null };
    // The first picture or PDF; the browser filters by `accept`, the worker does not rely on it.
    const shared = form.getAll('files').find(item => item && typeof item === 'object' && typeof item.size === 'number' && SHARE_TYPE.test(item.type) && item.size <= SHARE_FILE_MAX);
    // Only one hand-over exists at a time: a new share replaces the old one.
    await caches.delete(HANDOVER);
    const cache = await caches.open(HANDOVER);
    if (shared) {
      await cache.put(HANDOVER_FILE, new Response(shared, { headers: { 'content-type': shared.type } }));
      meta.file = { name: shortText(shared.name) || 'shared', type: shared.type, size: shared.size };
    }
    // The description goes in last: an entry without it counts as nothing.
    await cache.put(HANDOVER_META, new Response(JSON.stringify(meta), { headers: { 'content-type': 'application/json' } }));
  } catch {
    await caches.delete(HANDOVER).catch(() => {});
  }
}

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll([OFFLINE, `${BASE}app.css`, `${BASE}offline.js`])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('hushaut-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => sweepHandover())
    .then(() => self.clients.claim()));
});

/**
 * A versioned static file: from the cache when it is there, else from the
 * network, and kept for the next time. The cache is a convenience. A browser
 * can refuse it at any step, with storage switched off or a full quota, and
 * the answer the network gives must still go out.
 */
async function versioned(request) {
  let cache = null;
  try {
    cache = await caches.open(CACHE);
    const kept = await cache.match(request);
    if (kept) return kept;
  } catch {
    // Nothing to read from: the network answers.
  }
  const fresh = await fetch(request);
  if (cache && fresh.ok) await cache.put(request, fresh.clone()).catch(() => {});
  return fresh;
}

/** The address the list page of a household is kept under: no query, no fragment. */
const listKey = id => `${self.location.origin}/h/${id}/list`;

/** The `<household>.<member>` pairs a header names, or null when it is not a well-formed list of at most 50. */
function pairsOf(header) {
  if (typeof header !== 'string') return null;
  const pairs = header.split(',').map(part => part.trim());
  return pairs.length >= 1 && pairs.length <= 50 && pairs.every(pair => PAIR.test(pair)) ? pairs : null;
}

/** The pair of household `id` in a header, or null. */
const pairFor = (header, id) => pairsOf(header)?.find(pair => pair.startsWith(`${id}.`)) ?? null;

/**
 * True for an answer that is the app's own list page for `url`: a plain 200
 * of this site that was not redirected, HTML, and carrying the header only
 * the app writes, with a member of the household in the address. A redirect
 * (the Access login), an error, a login page answered in place, or a page of
 * another host is none of that, and is never kept.
 */
function isOwnListPage(response, url) {
  if (!response || response.status !== 200 || response.type !== 'basic' || response.redirected) return false;
  if (response.url && response.url !== url.href) return false;
  if (!String(response.headers.get('content-type') ?? '').toLowerCase().startsWith('text/html')) return false;
  return pairFor(response.headers.get(MEMBERSHIPS), LIST_PAGE.exec(url.pathname)?.[1]) !== null;
}

/** Deletes every kept list page the person who is signed in now has no membership for: another person's, or one of a household they left. */
async function dropForeignLists(allowed) {
  const cache = await caches.open(CACHE);
  for (const request of await cache.keys()) {
    const match = LIST_PAGE.exec(new URL(request.url).pathname);
    if (!match) continue;
    const kept = await cache.match(request);
    const pair = pairFor(kept?.headers.get(MEMBERSHIPS), match[1]);
    if (!pair || !allowed.includes(pair)) await cache.delete(request);
  }
}

// Which sign-in state a page answer belongs to. Every page request takes a number when it starts; the newest number seen, and the memberships it allowed, say what the person's state is now. An answer that belongs to an older state must neither delete nor write a copy: a slow answer for the household a person left would bring its copy back, and one that finishes after sign-out began would bring back a signed-out person's list.
let issued = 0;
let newest = { ticket: 0, allowed: null };
/** Cache changes run one after the other, so that a write cannot land between the check that it is current and the end of a sign-out clean-up. */
let cacheQueue = Promise.resolve();
const inCacheOrder = task => {
  const run = cacheQueue.then(task);
  cacheQueue = run.catch(() => {});
  return run;
};

/** True when a newer state than the request's `ticket` has been seen and `pair` (the request's own membership of the household, or null) is not part of it. */
const outdated = (ticket, pair) => ticket < newest.ticket && !(pair !== null && newest.allowed?.includes(pair));

/** Deletes every kept list page and the queue of unsent changes: the person signed out. */
async function forgetLists() {
  // Marked at once, before anything is deleted: a page answer still on its way is older than this and is not kept.
  newest = { ticket: ++issued, allowed: [] };
  try {
    await inCacheOrder(async () => {
      const cache = await caches.open(CACHE);
      for (const request of await cache.keys()) if (LIST_PAGE.test(new URL(request.url).pathname)) await cache.delete(request);
    });
  } catch {
    // A cache the browser refuses holds nothing to forget.
  }
  try {
    // The page closes its connection when it hears of this (`onversionchange`), so the delete is not held up.
    if (typeof indexedDB !== 'undefined') indexedDB.deleteDatabase(QUEUE_DB);
  } catch {
    // No IndexedDB, no queue.
  }
}

/**
 * Deletes the kept list page and the queue record of one household: the
 * server refused this person that household (401 or 403). The other
 * households' copies and unsent changes are not touched, so a mistyped
 * address or a link to a household the person left costs nothing else.
 */
async function forgetHousehold(id) {
  try {
    await (await caches.open(CACHE)).delete(listKey(id));
  } catch {
    // A cache the browser refuses holds nothing to forget.
  }
  await new Promise(resolve => {
    try {
      if (typeof indexedDB === 'undefined') return resolve();
      // The same version and store as the page opens (public/lib/queue-store.js), so a database made here is the one the page expects.
      const opening = indexedDB.open(QUEUE_DB, 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore(QUEUE_STORE);
      opening.onerror = () => resolve();
      opening.onblocked = () => resolve();
      opening.onsuccess = () => {
        const db = opening.result;
        const finish = () => { try { db.close(); } catch { /* Already closed. */ } resolve(); };
        try {
          const tx = db.transaction(QUEUE_STORE, 'readwrite');
          tx.oncomplete = finish;
          tx.onerror = finish;
          tx.onabort = finish;
          tx.objectStore(QUEUE_STORE).delete(`/h/${id}`);
        } catch {
          finish();
        }
      };
    } catch {
      resolve();
    }
  });
}

/** The scripts, styles, fonts and icons under this version that a page names, and what those scripts import. Same origin and this version's folder only. */
function staticFilesOf(html) {
  const found = new Set();
  for (const [, path] of html.matchAll(/(?:src|href)="(\/static\/[^"#?]*)"/g)) if (path.startsWith(BASE)) found.add(path);
  return [...found];
}

/** The files a script imports by a relative path, resolved against the script's own address. */
function importsOf(path, source) {
  const found = new Set();
  for (const [, specifier] of source.matchAll(/(?:from|import)\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const target = new URL(specifier, `${self.location.origin}${path}`);
    if (target.origin === self.location.origin && target.pathname.startsWith(BASE)) found.add(target.pathname);
  }
  return [...found];
}

/** Fetches and keeps the files the kept page needs, so that it opens with its script and style. A failure is no loss: the files are also kept the first time a page asks for them. */
async function keepPageFiles(html) {
  const cache = await caches.open(CACHE);
  const queue = staticFilesOf(html);
  const seen = new Set(queue);
  for (let at = 0; at < queue.length && at < PRECACHE_MAX; at += 1) {
    const path = queue[at];
    try {
      let answer = await cache.match(`${self.location.origin}${path}`);
      if (!answer) {
        answer = await fetch(`${self.location.origin}${path}`);
        if (!answer.ok) continue;
        await cache.put(`${self.location.origin}${path}`, answer.clone());
      }
      if (path.endsWith('.js')) {
        for (const next of importsOf(path, await answer.text())) if (!seen.has(next)) { seen.add(next); queue.push(next); }
      }
    } catch {
      // The next file.
    }
  }
}

/** Learns from a page the network has just answered: drops copies that are not this person's and keeps this one when it is a list page. `ticket` is the number the request took when it started. */
async function learnFromPage(url, copy, ticket) {
  const allowed = pairsOf(copy.headers.get(MEMBERSHIPS));
  if (!allowed) return;
  const own = LIST_PAGE.exec(url.pathname);
  const pair = own ? pairFor(copy.headers.get(MEMBERSHIPS), own[1]) : null;
  // An answer older than the newest state seen (a sign-out, or a response that overtook this one) teaches nothing.
  if (outdated(ticket, pair)) return;
  if (ticket > newest.ticket) newest = { ticket, allowed };
  await inCacheOrder(() => dropForeignLists(allowed));
  if (!own || url.search !== '' || !isOwnListPage(copy, url)) return;
  const html = await copy.clone().text();
  // Checked again where the write happens, after the body was read and in the order of the other cache changes: a sign-out or a newer answer may have come in between.
  const kept = await inCacheOrder(async () => {
    if (outdated(ticket, pair)) return false;
    await (await caches.open(CACHE)).put(listKey(own[1]), copy);
    return true;
  });
  if (kept) await keepPageFiles(html);
}

/** The kept list page of the household in `url`, or null. */
async function keptList(url) {
  const match = LIST_PAGE.exec(url.pathname);
  if (!match) return null;
  try {
    return (await (await caches.open(CACHE)).match(listKey(match[1]))) ?? null;
  } catch {
    // Nothing to read from.
    return null;
  }
}

/** What a page load answers when the network gives none: the kept list page of that household, else the offline page, else a plain failure. */
async function whenOffline(url) {
  return (await keptList(url)) ?? (await caches.match(OFFLINE)) ?? Response.error();
}

/**
 * A page load: the network always. Only when it gives no answer (or a gateway
 * says the app is down) does the kept list page of the household stand in. A
 * redirect to the Access login, a 401, 403 or 404 and everything else passes
 * through as it came. A 401 or 403 for a list also deletes that household's
 * kept copy and queue record: the person is not let in any more. A 404 does
 * not: it is also what a mistyped household id or a passing fault gives, and
 * it must not cost the unsent changes of anything else.
 */
async function pageLoad(event, request, url) {
  const ticket = ++issued;
  let answer;
  try {
    answer = await fetch(request);
  } catch {
    return whenOffline(url);
  }
  const isList = LIST_PAGE.test(url.pathname);
  if (isList && answer.status >= 502 && answer.status <= 504) {
    const kept = await keptList(url);
    if (kept) return kept;
  }
  if (isList && (answer.status === 401 || answer.status === 403)) event.waitUntil(forgetHousehold(LIST_PAGE.exec(url.pathname)[1]).catch(() => {}));
  // The copy is taken now, before the body is handed to the page.
  if (answer.status === 200 && answer.type === 'basic' && !answer.redirected && answer.headers.get(MEMBERSHIPS)) {
    const copy = answer.clone();
    event.waitUntil(learnFromPage(url, copy, ticket).catch(() => {}));
  }
  return answer;
}

// Background Sync, where the browser has it: the page registers the tag when it keeps a change. The worker cannot send the queue itself (it cannot import the shared module), so it wakes an open page, which does. With no page open the event fails, and the browser tries again later.
self.addEventListener('sync', event => {
  if (event.tag !== SYNC_TAG) return;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(pages => {
    if (!pages.length) throw new Error('no page is open to send the queue');
    for (const page of pages) page.postMessage({ type: 'hushaut-flush' });
  }));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method === 'POST') {
    const target = new URL(request.url);
    if (target.origin === self.location.origin && target.pathname === SHARE) event.respondWith(takeShare(request));
    return;
  }
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // The API of a household sits under /h/<id>/api/: personal data, never kept.
  if (url.origin !== self.location.origin || API.test(url.pathname)) return;
  // Signing out: what was kept for the person goes, and the request itself goes on to Access.
  if (url.pathname.startsWith(SIGN_OUT)) {
    event.waitUntil(forgetLists());
    return;
  }
  if (request.mode === 'navigate') {
    event.respondWith(pageLoad(event, request, url));
    return;
  }
  if (url.pathname.startsWith(BASE)) {
    event.respondWith(versioned(request));
  }
});

// Web Push (0.14.0). The payload is made by the server in the person's own
// language and holds only a title, a short line, a tag and a path, which is
// everything a notification shows. A browser requires that every push shows
// a notification, so a payload that cannot be read still shows the app's name
// and nothing else. The worker never fetches anything for a push.
const PUSH_PATH = /^\/h\/([0-9]{1,15})(?:\/[A-Za-z0-9_-]{1,40}){0,3}$/;
const PUSH_TAG = /^[A-Za-z0-9_-]{1,64}$/;
const PUSH_TITLE_MAX = 80;
const PUSH_BODY_MAX = 160;

/** The text of `value` cut to `max` code points (never inside a surrogate pair), or an empty text when it is not text. */
const pushText = (value, max) => (typeof value === 'string' ? Array.from(value).slice(0, max).join('') : '');

/** A path of a household's page, or the start page for anything else: a tap never leaves the app. */
const pushPath = value => (typeof value === 'string' && PUSH_PATH.test(value) ? value : '/');

self.addEventListener('push', event => {
  let parsed = null;
  try {
    parsed = event.data ? event.data.json() : null;
  } catch {
    // Not JSON: the notification below says only the app's name.
  }
  const data = parsed && typeof parsed === 'object' ? parsed : {};
  const tag = typeof data.tag === 'string' && PUSH_TAG.test(data.tag) ? data.tag : undefined;
  event.waitUntil(self.registration.showNotification(pushText(data.title, PUSH_TITLE_MAX) || 'hushaut', {
    body: pushText(data.body, PUSH_BODY_MAX),
    tag,
    // A newer message with the same tag replaces the shown one, and draws attention again.
    renotify: tag !== undefined,
    data: { path: pushPath(data.path) },
    icon: `${BASE}icons/icon-192.png`,
    badge: `${BASE}icons/icon-48.png`,
  }));
});

/**
 * Brings the person to `path`. A window that already shows exactly that page
 * is focused. Any other window, of the same household or not, is left as it
 * is, because it may hold a form that is half filled in and the worker cannot
 * know; the page opens in a window of its own.
 */
async function openPath(path) {
  const target = new URL(path, self.location.origin);
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const same = windows.find(w => {
    const url = new URL(w.url);
    return url.origin === target.origin && url.pathname === target.pathname;
  });
  if (!same) return self.clients.openWindow(target.href);
  return (await same.focus()) ?? same;
}

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(openPath(pushPath(event.notification.data?.path)));
});

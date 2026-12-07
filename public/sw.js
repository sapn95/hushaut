// The service worker, served at /sw.js so that its scope is the whole site.
// The server puts `const VERSION = "<version>";` in front of this file, so a
// release is a new worker, and the new worker drops the caches of the old.
//
// It keeps as little as it can. Pages and everything under /api/ hold personal
// data and are sent no-store, so it never caches them. What it keeps is the
// files under /static/<VERSION>/, which never change under their URL, and one
// small page to show when a page cannot be fetched.
//
// It must never answer a page load from the cache. Once the Access session
// has expired, a page served from the cache would mean no request reaches
// Access, and nobody could sign in again.

const CACHE = `hushaut-${VERSION}`;
// The server writes the version into a URL with encodeURIComponent, so the
// worker does the same, or a version with a character a URL does not allow
// would never match.
const BASE = `/static/${encodeURIComponent(VERSION)}/`;
const OFFLINE = `${BASE}offline.html`;
// /api/ and /h/<id>/api/. The household's pages need nothing else: a page is
// always fetched from the network, and /static/ is the same for every household.
const API = /^\/(h\/[0-9]+\/)?api\//;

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
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll([OFFLINE, `${BASE}app.css`])).then(() => self.skipWaiting()));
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
  if (request.mode === 'navigate') {
    // The network always; the offline page only when there is none. A
    // redirect to the Access login passes through as it came.
    event.respondWith(fetch(request).catch(() => caches.match(OFFLINE).then(page => page ?? Response.error())));
    return;
  }
  if (url.pathname.startsWith(BASE)) {
    event.respondWith(versioned(request));
  }
});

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

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll([OFFLINE, `${BASE}app.css`])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('hushaut-') && k !== CACHE).map(k => caches.delete(k))))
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

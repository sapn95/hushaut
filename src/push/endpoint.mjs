// Which addresses a push message may be sent to.
//
// A subscription's address comes from a browser, so it is a value somebody
// else wrote. The server sends a request to it, so it is held to the rules of
// the sign-in picture fetch (src/web/signin-picture.mjs): https only, no
// credentials, no port, and a host out of a short fixed list that belongs to
// the vendors of the browsers. A name in that list cannot be made to point at
// a private or loopback address by anybody who can write a subscription, which
// is why the resolved address is not looked at a second time: a check of it
// would only add a race between the lookup and the connection.
//
// The list is the push services of the browsers that implement Web Push today:
//
// - `fcm.googleapis.com`: Chrome, Chromium based browsers, Android browsers.
// - `updates.push.services.mozilla.com`: Firefox.
// - `<one label>.push.apple.com`: Safari and the home screen apps on iOS and
//   macOS (`web.push.apple.com`; the label is one DNS label, nothing deeper).
// - `<one label>.notify.windows.com`: the Windows push service, used by Edge
//   (`wns2-par02p.notify.windows.com` and its siblings).
//
// A new service goes in here and in the test that names it, and nowhere else.

/** The hosts that are named in full. */
export const PUSH_HOSTS = Object.freeze(['fcm.googleapis.com', 'updates.push.services.mozilla.com']);

/** The domains, written with their leading dot, of which exactly one more label is accepted in front. */
export const PUSH_DOMAINS = Object.freeze(['.push.apple.com', '.notify.windows.com']);

/** The longest address kept: the services use 150 to 500 characters. */
export const ENDPOINT_MAX = 1024;

/** One DNS label. */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** True when `host` (already lower case, as URL gives it) is on the list. */
export function isPushHost(host) {
  if (PUSH_HOSTS.includes(host)) return true;
  return PUSH_DOMAINS.some(domain => host.endsWith(domain) && LABEL.test(host.slice(0, -domain.length)));
}

/**
 * The address in its one written form, or null when it is not one we send to:
 * https, a host on the list, no credentials, no port, no fragment, not longer
 * than ENDPOINT_MAX. The result is `URL.href`, so that the same address from
 * the browser and from the database compares equal as text.
 */
export function checkedEndpoint(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > ENDPOINT_MAX) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null;
  if (!isPushHost(url.hostname)) return null;
  return url.href.length <= ENDPOINT_MAX ? url.href : null;
}

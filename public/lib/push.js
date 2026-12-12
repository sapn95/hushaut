// What the page needs of the browser for Web Push: whether it can do it, the
// subscription of this device, and the way out of it. Shared by the
// notifications page (push.js) and the More page (more.js), which turns this
// device off on sign-out and on "Reset session". Nothing here asks for the
// permission: that is the page's, and only after a tap.
import { call } from './api.js';

/** How long the page waits for the service worker to be ready. A worker that never registers would leave `ready` pending for ever. */
export const READY_MS = 5000;

/** The bytes of a base64url text (the VAPID public key), as `applicationServerKey` wants them. */
export function keyBytes(text) {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=');
  return Uint8Array.from(atob(padded), c => c.charCodeAt(0));
}

/** True on an iPhone, an iPad (which says it is a Mac) or an iPod. */
function onIos(win) {
  const nav = win.navigator;
  return /iPhone|iPad|iPod/.test(nav.userAgent ?? '') || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
}

/** True when the page runs as an app from the home screen, not in a browser tab. */
function standalone(win) {
  return win.navigator.standalone === true || win.matchMedia?.('(display-mode: standalone)')?.matches === true;
}

/**
 * `null` when this browser can do Web Push, else the name of the reason, which
 * is also the name of the state block the page shows: `ios_install` (iOS gives
 * push only to an app on the home screen), `no_service_worker`, `no_push`.
 */
export function unsupportedReason(win = window) {
  if (onIos(win) && !standalone(win)) return 'ios_install';
  if (!('serviceWorker' in win.navigator)) return 'no_service_worker';
  if (!('PushManager' in win) || !('Notification' in win)) return 'no_push';
  return null;
}

/** The registration of the service worker, or null when none is ready within `ms`. */
export async function readyRegistration(win = window, ms = READY_MS) {
  let timer;
  const late = new Promise(resolve => { timer = setTimeout(() => resolve(null), ms); });
  try {
    return await Promise.race([win.navigator.serviceWorker.ready, late]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The push subscription of this browser, or null. */
export async function currentSubscription(win = window) {
  const registration = await readyRegistration(win);
  return registration ? registration.pushManager.getSubscription() : null;
}

/**
 * Turns this device off: drops the browser's subscription and tells the server
 * to forget it, both at once. The browser's side is what stops the messages, so
 * it must not wait for the server: a slow answer would keep this device
 * subscribed past the sign-out that is waiting for it. Each step is tried alone
 * and a failure never throws, because it runs on the way out (sign-out, reset)
 * where nothing may block. The server's own cleanup (a 410 from the push
 * service) catches what a failed call leaves behind. Returns true when a
 * subscription was found.
 */
export async function turnOffThisDevice(win = window) {
  const subscription = await currentSubscription(win).catch(() => null);
  if (!subscription) return false;
  // Both are started before either is awaited; the address is read first, because the browser forgets it with the subscription.
  const { endpoint } = subscription;
  const browser = (async () => {
    try {
      await subscription.unsubscribe();
    } catch {
      // The browser keeps it; the server no longer sends to it.
    }
  })();
  const server = (async () => {
    try {
      await call('DELETE', '/api/push/subscription', { endpoint });
    } catch {
      // Not reached, the server forgets a dead address by itself.
    }
  })();
  await Promise.all([browser, server]);
  return true;
}

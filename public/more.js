// The "more" page: wires the button that throws away everything the browser
// keeps for this app. The service worker itself is registered by frame.js.
import { turnOffThisDevice } from './lib/push.js';

/**
 * "Reset session": unregisters the service worker, deletes its caches and
 * loads the page again. It is the way out when a stale worker or cache keeps
 * the app from loading, without clearing the whole browser.
 */
async function resetSession() {
  // A browser can have the interface and still refuse its use. Each step is
  // tried on its own, and the page loads again whatever was refused: the
  // reload is the part that always helps.
  const attempt = async step => {
    try {
      await step();
    } catch {
      // Refused: go on with the next step.
    }
  };
  // The worker's push subscription goes with the worker: tell the server first, which the worker's removal would make impossible.
  await attempt(() => turnOffThisDevice());
  await attempt(async () => {
    const registrations = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistrations() : [];
    await Promise.all(registrations.map(r => r.unregister()));
  });
  await attempt(async () => {
    if ('caches' in window) await Promise.all((await caches.keys()).map(key => caches.delete(key)));
  });
  location.reload();
}

document.getElementById('reset')?.addEventListener('click', () => { resetSession(); });

// Signing out ends the Access session at its own address, which this app does not serve. Before the page leaves, this device stops receiving this person's messages, so a shared device does not keep showing them to the next one. It waits for two seconds at most and then goes on.
const signOut = document.querySelector('a[href="/cdn-cgi/access/logout"]');
signOut?.addEventListener('click', async event => {
  if (event.defaultPrevented || event.button > 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
  event.preventDefault();
  await Promise.race([turnOffThisDevice(), new Promise(resolve => setTimeout(resolve, 2000))]);
  location.assign(signOut.href);
});

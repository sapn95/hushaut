// The home page: registers the service worker, and wires the button that
// throws away everything the browser keeps for this app.
import { registerServiceWorker } from './install.js';

registerServiceWorker();

/**
 * "Reset session": unregisters the service worker, deletes its caches and
 * loads the page again. It is the way out when a stale worker or cache keeps
 * the app from loading, without clearing the whole browser.
 */
async function resetSession() {
  const registrations = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistrations() : [];
  await Promise.all(registrations.map(r => r.unregister()));
  if ('caches' in window) await Promise.all((await caches.keys()).map(key => caches.delete(key)));
  location.reload();
}

document.getElementById('reset')?.addEventListener('click', () => { resetSession(); });

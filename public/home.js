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

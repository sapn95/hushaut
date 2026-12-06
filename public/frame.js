// Loaded by every page of the app frame: registers the service worker, so
// that the app can be installed whichever page the person opens first. A
// page's own script need not do it.
import { registerServiceWorker } from './install.js';

registerServiceWorker();

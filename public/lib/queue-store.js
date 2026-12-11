// The IndexedDB side of the offline queue (see offline-queue.js, which holds
// the logic and knows nothing of the browser). One database, one store, one
// record per household, keyed by its prefix (`/h/2`). A change is read and
// written in one readwrite transaction, so two tabs cannot lose each other's
// entries. The record holds list texts, ids and versions, never a secret.
import { QUEUE_DB, QUEUE_STORE } from './offline-queue.js';

/** Opens the database, or resolves with null where the browser has none (or refuses it, as in some private modes). */
function openDb(factory) {
  return new Promise(resolve => {
    try {
      const request = factory.open(QUEUE_DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(QUEUE_STORE);
      request.onsuccess = () => {
        const db = request.result;
        // The service worker deletes the database at sign-out; it must not be held open then.
        db.onversionchange = () => db.close();
        resolve(db);
      };
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * A storage for offline-queue.js backed by IndexedDB, or null when there is
 * none: the page then has no offline writes and says nothing is kept. `get`
 * and `update` reject when the database fails; the caller treats that as
 * "not kept".
 */
export function indexedStorage(factory = typeof indexedDB === 'undefined' ? undefined : indexedDB) {
  if (!factory) return null;
  let opened = null;
  const db = () => (opened ??= openDb(factory));
  const run = async (mode, work) => {
    const handle = await db();
    if (!handle) throw new Error('no database');
    return new Promise((resolve, reject) => {
      const tx = handle.transaction(QUEUE_STORE, mode);
      let value;
      tx.oncomplete = () => resolve(value);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
      work(tx.objectStore(QUEUE_STORE), result => { value = result; });
    });
  };
  return {
    get: scope => run('readonly', (store, done) => {
      const request = store.get(scope);
      request.onsuccess = () => done(request.result);
    }),
    update: (scope, change) => run('readwrite', (store, done) => {
      const request = store.get(scope);
      request.onsuccess = () => {
        const next = change(request.result);
        if (next === undefined) store.delete(scope);
        else store.put(next, scope);
        done(next);
      };
    }),
  };
}

// Just enough of IndexedDB for public/lib/queue-store.js: one database whose
// object stores are maps, requests that answer on a later tick, and a
// transaction that completes when its requests have. Values are copied the way
// the structured clone would, so a test cannot share an object with the store.
const copy = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

/** A fake `indexedDB`. `failOpen` makes `open` fail with an error event, `throwOpen` makes it throw, `blocked` fires `onblocked`. `databases` holds what is stored, by name. */
export function fakeIndexedDb({ failOpen = false, throwOpen = false, blocked = false } = {}) {
  const databases = new Map();
  const log = [];
  const connections = [];
  return {
    databases,
    connections,
    log,
    deleteDatabase: name => { log.push(`delete ${name}`); databases.delete(name); },
    open(name, version) {
      log.push(`open ${name} ${version}`);
      if (throwOpen) throw new Error('indexedDB is not allowed here');
      const request = {};
      setImmediate(() => {
        if (failOpen) return request.onerror?.();
        if (blocked) return request.onblocked?.();
        const fresh = !databases.has(name);
        if (fresh) databases.set(name, new Map());
        const stores = databases.get(name);
        const db = {
          closed: false,
          close() { this.closed = true; },
          createObjectStore: store => { stores.set(store, new Map()); },
          // Transactions run one after the other, as IndexedDB runs two that touch the same store.
          last: Promise.resolve(),
          transaction(store) {
            const records = stores.get(store);
            const tx = {};
            let open = 0;
            let started = false;
            let finish;
            const ready = this.last;
            this.last = new Promise(resolve => { finish = resolve; });
            const settle = () => {
              if (started && open === 0) setImmediate(() => { if (open === 0) { tx.oncomplete?.(); finish(); } });
            };
            const ask = work => {
              const req = {};
              open += 1;
              ready.then(() => setImmediate(() => {
                started = true;
                req.result = work();
                req.onsuccess?.();
                open -= 1;
                settle();
              }));
              return req;
            };
            tx.objectStore = () => ({
              get: key => ask(() => copy(records.get(key))),
              put: (value, key) => ask(() => { records.set(key, copy(value)); }),
              delete: key => ask(() => { records.delete(key); }),
            });
            return tx;
          },
        };
        connections.push(db);
        request.result = db;
        if (fresh) request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  };
}

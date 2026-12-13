(function (root) {
  'use strict';
  // Where rows and loading progress live: IndexedDB in the browser, or memory for tests and
  // the demo. Both stores have the same API and the same rule: rows are add-only by `id`,
  // so a row already stored is never overwritten.
  //
  // Store:
  //   allRows() → Promise<Row[]>
  //   addRows(rows) → Promise<number>   how many were new
  //   count() → Promise<number>
  //   getState(key) → Promise<value | null>
  //   setState(key, value) → Promise<void>
  //   clear() → Promise<void>           rows and state
  //
  // Schema: rows are schema 1 (docs/data-format.md). A later schema needs a migration here,
  // run from `upgrade` below when DB_VERSION goes up.

  const DB_VERSION = 1;
  const ROWS = 'rows';
  const STATE = 'state';

  const hasId = row => row && typeof row === 'object' && typeof row.id === 'string' && row.id !== '';
  const copy = value => value === undefined ? null : structuredClone(value);

  function memory() {
    const rows = new Map();
    const state = new Map();
    return {
      async allRows() { return [...rows.values()].map(copy); },
      async addRows(list) {
        let added = 0;
        for (const row of Array.isArray(list) ? list : []) {
          if (!hasId(row) || rows.has(row.id)) continue;
          rows.set(row.id, copy(row));
          added++;
        }
        return added;
      },
      async count() { return rows.size; },
      async getState(key) { return state.has(key) ? copy(state.get(key)) : null; },
      async setState(key, value) { state.set(key, copy(value)); },
      async clear() { rows.clear(); state.clear(); }
    };
  }

  const done = request => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const finished = tx => new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });

  function upgrade(db) {
    if (!db.objectStoreNames.contains(ROWS)) db.createObjectStore(ROWS, {keyPath: 'id'});
    if (!db.objectStoreNames.contains(STATE)) db.createObjectStore(STATE);
  }

  async function open(name = 'meridian-stats') {
    const idb = root.indexedDB;
    if (!idb) throw new Error('IndexedDB is not available here');
    const request = idb.open(name, DB_VERSION);
    request.onupgradeneeded = () => upgrade(request.result);
    const db = await done(request);

    async function run(storeName, mode, work) {
      const tx = db.transaction(storeName, mode);
      work(tx.objectStore(storeName));
      await finished(tx);
    }

    return {
      async allRows() {
        const tx = db.transaction(ROWS, 'readonly');
        return done(tx.objectStore(ROWS).getAll());
      },
      async addRows(list) {
        const rows = (Array.isArray(list) ? list : []).filter(hasId);
        if (!rows.length) return 0;
        let added = 0;
        await run(ROWS, 'readwrite', store => {
          for (const row of rows) {
            // add() fails with ConstraintError when the id exists: that is the add-only rule,
            // so the error is swallowed instead of aborting the whole transaction.
            const req = store.add(row);
            req.onsuccess = () => { added++; };
            req.onerror = event => {
              if (req.error?.name === 'ConstraintError') { event.preventDefault(); event.stopPropagation(); }
            };
          }
        });
        return added;
      },
      async count() {
        return done(db.transaction(ROWS, 'readonly').objectStore(ROWS).count());
      },
      async getState(key) {
        const value = await done(db.transaction(STATE, 'readonly').objectStore(STATE).get(key));
        return value === undefined ? null : value;
      },
      async setState(key, value) {
        await run(STATE, 'readwrite', store => { store.put(value, key); });
      },
      async clear() {
        const tx = db.transaction([ROWS, STATE], 'readwrite');
        tx.objectStore(ROWS).clear();
        tx.objectStore(STATE).clear();
        await finished(tx);
      },
      close() { db.close(); }
    };
  }

  const api = {open, memory, DB_VERSION};
  (root.MeridianStats = root.MeridianStats || {}).store = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

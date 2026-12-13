'use strict';
const nodeTest = require('node:test');
const assert = require('node:assert/strict');
const store = require('../core/store.js');

const row = (id, score = 1000) => ({schema: 1, id, gameId: id.split('_')[0], roundNumber: 1, actualCoordinates: {lat: 1, lng: 2}, actualCode: 'AU', score});

// The same behaviour for both Store implementations. Node has no IndexedDB, so those
// tests are skipped there and run where one exists (a browser test runner, a shim).
const hasIDB = typeof globalThis.indexedDB !== 'undefined';
let n = 0;
const kinds = [
  ['memory', async () => store.memory(), false],
  ['indexeddb', async () => { const s = await store.open(`meridian-stats-test-${Date.now()}-${n++}`); await s.clear(); return s; },
    !hasIDB && 'no IndexedDB in this runtime']
];

for (const [name, make, skip] of kinds) {
  const test = (title, fn) => nodeTest(title, {skip}, fn);
  test(`${name}: rows are add-only by id`, async () => {
    const s = await make();
    assert.equal(await s.count(), 0);
    assert.equal(await s.addRows([row('a_1'), row('b_1')]), 2);
    assert.equal(await s.addRows([row('a_1', 5000), row('c_1')]), 1, 'only the new id is added');
    assert.equal(await s.count(), 3);
    const all = await s.allRows();
    assert.equal(all.find(r => r.id === 'a_1').score, 1000, 'the stored row is never overwritten');
    assert.deepEqual(all.map(r => r.id).sort(), ['a_1', 'b_1', 'c_1']);
  });

  test(`${name}: duplicates within one call and rows without an id`, async () => {
    const s = await make();
    assert.equal(await s.addRows([row('a_1'), row('a_1', 5), {score: 1}, null, {...row('x'), id: ''}]), 1);
    assert.equal(await s.addRows([]), 0);
    assert.equal(await s.addRows(undefined), 0);
    assert.equal((await s.allRows())[0].score, 1000);
  });

  test(`${name}: state, copies and clear`, async () => {
    const s = await make();
    assert.equal(await s.getState('missing'), null);
    const value = {games: [{kind: 'classic', id: 'abc123'}], token: 't', complete: false};
    await s.setState('feed', value);
    value.token = 'changed';
    assert.deepEqual(await s.getState('feed'), {games: [{kind: 'classic', id: 'abc123'}], token: 't', complete: false});
    await s.setState('feed', 7);
    assert.equal(await s.getState('feed'), 7);

    const original = row('a_1');
    await s.addRows([original]);
    original.score = 1;
    (await s.allRows())[0].score = 2;
    assert.equal((await s.allRows())[0].score, 1000, 'stored rows are copies');

    await s.clear();
    assert.equal(await s.count(), 0);
    assert.equal(await s.getState('feed'), null);
  });
}

nodeTest('open() needs IndexedDB', {skip: hasIDB && 'IndexedDB available'}, async () => {
  await assert.rejects(store.open(), /IndexedDB is not available/);
});

nodeTest('IndexedDB tolerates duplicate keys only, never a quota failure', async t => {
  const old = globalThis.indexedDB;
  t.after(() => { if (old) globalThis.indexedDB = old; else delete globalThis.indexedDB; });
  let failure;
  globalThis.indexedDB = {open() {
    const req = {result: {transaction() {
      const tx = {objectStore: () => ({add() {
        const add = {error: new Error('write failed')};
        add.error.name = failure;
        queueMicrotask(() => {
          let prevented = false;
          add.onerror({preventDefault() { prevented = true; }, stopPropagation() {}});
          if (prevented) tx.oncomplete();
          else { tx.error = add.error; tx.onabort(); }
        });
        return add;
      }})};
      return tx;
    }}};
    queueMicrotask(() => req.onsuccess());
    return req;
  }};
  const s = await store.open();
  failure = 'ConstraintError';
  assert.equal(await s.addRows([row('a_1')]), 0);
  failure = 'QuotaExceededError';
  await assert.rejects(s.addRows([row('a_1')]), {name: failure});
});

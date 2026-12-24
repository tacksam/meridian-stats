'use strict';
// Mounts the real app (app/app.js) on the small test DOM and uses it as a player would.
const test = require('node:test');
const assert = require('node:assert/strict');
const {createDocument} = require('./helpers/dom.js');
require('../core/stats-core.js');
require('../app/app-logic.js');
require('../app/app-map.js');
const app = require('../app/app.js');
const stores = require('../core/store.js');
const history = require('../core/history.js');
const {fakeGeoGuessr, response} = require('./fixtures/fake-geoguessr.js');
const sampleRows = require('../demo/sample-rounds.json');

const until = async (check, what) => {
  for (let i = 0; i < 400; i++) { const v = check(); if (v) return v; await new Promise(r => setTimeout(r, 5)); }
  assert.fail(`timed out waiting for ${what}`);
};

async function open(t, {rows = [], load = null} = {}) {
  const document = createDocument();
  const before = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {value: document, configurable: true, writable: true});
  const store = stores.memory();
  if (rows.length) await store.addRows(rows);
  const host = {
    rows: () => store.allRows(), load: load && (options => load(store, options)), sample: async () => sampleRows,
    boundaries: async () => ({features: []}), clear: () => store.clear()
  };
  const mounted = app.mount(document.body, host);
  t.after(() => {
    mounted.unmount();
    if (before) Object.defineProperty(globalThis, 'document', before); else delete globalThis.document;
  });
  const body = document.body;
  const act = (name, value) => body.querySelector(`[data-act="${name}"]${value === undefined ? '' : `[data-value="${value}"]`}`);
  const part = name => body.querySelector(`[data-part="${name}"]`);
  await until(() => !body.querySelector('.ms-opening'), 'the first screen');
  return {body, act, part, store, mounted, text: () => body.textContent.replace(/\s+/g, ' ')};
}

test('app: Welcome opens the sample, and every tab renders', async t => {
  const {act, part, text} = await open(t);
  assert.match(text(), /See where your points go\./);
  act('sample').click();
  await until(() => act('tab', 'overview'), 'the dashboard');
  assert.match(text(), /You are looking at sample data/);
  for (const label of ['Average score', 'Right country', 'Median distance', 'Weakest against your usual', 'Best against your usual', 'Over time'])
    assert.ok(text().includes(label), label);
  assert.ok(text().includes(`${sampleRows.length.toLocaleString('en')} rounds`));

  act('tab', 'mistakes').click();
  assert.match(part('mk-count').textContent, /rounds chosen/);
  assert.ok(act('finding', '0'), 'findings are listed');
  act('finding', '0').click();
  assert.ok(act('drill-close'), 'a finding opens its rounds');

  act('tab', 'rounds').click();
  assert.ok(part('rd-results').querySelectorAll('tr').length > 10);

  act('tab', 'settings').click();
  assert.match(text(), /How the numbers work/);
});

test('app: Overview and Settings say which Duel rounds are left out', async t => {
  const note = /Duel rounds where GeoGuessr has no score for you are not counted\./;
  const {act, text} = await open(t, {rows: sampleRows});
  assert.match(text(), note);
  const single = act('ov-mode', 'single');
  assert.ok(single);
  single.click();
  assert.doesNotMatch(text(), note, 'not shown when no Duels are counted');
  act('tab', 'settings').click();
  assert.match(text(), /Missed Duel rounds/);
});

test('app: no Duel note for a player without Duels', async t => {
  const {text} = await open(t, {rows: sampleRows.filter(r => r.kind !== 'duel')});
  assert.match(text(), /Average score/);
  assert.doesNotMatch(text(), /Duel rounds/);
});

test('app: search narrows the rounds, and player text stays text', async t => {
  const row = {...sampleRows[0], id: 'hostileMap01_1', gameId: 'hostileMap01', mapName: '<img src=x onerror=alert(1)>'};
  const {body, act, part} = await open(t, {rows: [...sampleRows.slice(1, 200), row]});
  act('tab', 'rounds').click();
  const input = part('rd-search');
  input.value = 'onerror';
  input.fire('input');
  await until(() => /^1 of 200/.test(part('rd-count').textContent.trim()), 'one match');
  assert.equal(body.querySelector('img'), null);
  assert.ok(part('rd-results').textContent.includes('<img src=x onerror=alert(1)>'));
});

test('app: deleting asks first, then clears the store', async t => {
  const {act, store, text} = await open(t, {rows: sampleRows.slice(0, 50)});
  act('tab', 'settings').click();
  act('delete').click();
  assert.equal(await store.count(), 50);
  act('delete-yes').click();
  await until(() => /See where your points go\./.test(text()), 'Welcome');
  assert.equal(await store.count(), 0);
});

// The real loader feeding the real Loading screen: they must agree on what Progress means.
const loader = (server, extra = {}) => (store, {onProgress}) => {
  const stop = new AbortController();
  history.run({
    request: server.request, store, resolve: async (point, code) => ({countryCode: code || 'AU', region: ''}),
    report: onProgress, signal: stop.signal, paceMs: 0, wait: async () => {}, ...extra
  }).then(onProgress);
  return {cancel: () => stop.abort()};
};
const twoGames = () => fakeGeoGuessr({games: [{kind: 'classic', id: 'clsR000001'}, {kind: 'classic', id: 'clsR000002'}]});

test('app + history: a 429 counts down in seconds, not in milliseconds since 1970', async t => {
  const server = twoGames();
  server.respond = url => url.endsWith('clsR000002') ? response(429, {}, {'Retry-After': '45'}) : undefined;
  const {act, part} = await open(t, {load: loader(server)});
  act('load').click();
  const resume = await until(() => part('resume'), 'the slow-down notice');
  assert.match(part('load-title').textContent, /asked us to slow down/);
  const seconds = Number(resume.textContent.match(/^Continue in (\d+) s$/)?.[1]);
  assert.ok(seconds >= 40 && seconds <= 45, `got "${resume.textContent}"`);
  assert.equal(resume.disabled, true);
});

test('app + history: a run that was stopped can continue at once', async t => {
  const server = twoGames();
  const gate = new AbortController();
  server.respond = url => { if (url.endsWith('clsR000002')) gate.abort(); };
  const {act, part} = await open(t, {load: loader(server, {signal: gate.signal})});
  act('load').click();
  await until(() => part('load-title').textContent === 'Paused', 'the paused screen');
  assert.equal(part('resume'), null);
  assert.equal(act('load').disabled, false);
  assert.doesNotMatch(part('load-detail').textContent, /slow down/);
});

test('app + history: a full load ends on the dashboard', async t => {
  const {act, text, store} = await open(t, {load: loader(twoGames())});
  act('load').click();
  await until(() => act('stop-load')?.textContent === 'Show my stats', 'the end of loading');
  act('stop-load').click();
  await until(() => act('tab', 'overview'), 'the dashboard');
  assert.ok(await store.count() > 0);
  assert.match(text(), /Average score/);
});

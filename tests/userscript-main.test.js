'use strict';
// Loads userscript/main.js in a vm context with a tiny fake DOM, fake
// GM_xmlhttpRequest and fake MeridianStats.app/store/history/resolver.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '../userscript/main.js'), 'utf8');

// ---- fake DOM ---------------------------------------------------------------

class Emitter {
  constructor() { this.listeners = {}; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(f => f !== fn); }
  dispatch(type, event = {}) { for (const fn of [...(this.listeners[type] || [])]) fn({type, stopPropagation() {}, ...event}); }
}
class El extends Emitter {
  constructor(tag) { super(); this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.parent = null; this.textContent = ''; this.className = ''; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  appendChild(c) { c.parent = this; this.children.push(c); return c; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null; }
  attachShadow() { this.shadowRoot = new El('#shadow'); return this.shadowRoot; }
  click() { this.dispatch('click'); }
  *walk() { yield this; for (const c of this.shadowRoot ? [...this.children, this.shadowRoot] : this.children) yield* c.walk(); }
  find(pred) { for (const n of this.walk()) if (pred(n)) return n; return null; }
}

function makeWindow(pathname = '/') {
  const win = new Emitter(), doc = new Emitter();
  doc.body = new El('body'); doc.documentElement = new El('html');
  doc.createElement = tag => new El(tag);
  doc.gameDom = false;
  doc.querySelector = () => (doc.gameDom ? {} : null);
  const timers = [];
  Object.assign(win, {
    document: doc,
    location: {pathname},
    history: {
      pushState(state, title, url) { win.location.pathname = url; },
      replaceState(state, title, url) { win.location.pathname = url; }
    },
    setTimeout: fn => { timers.push(fn); return timers.length; },
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    flush() { while (timers.length) timers.shift()(); },
    AbortController, Promise, Error, JSON, Set, Map, RegExp, String, Boolean, Object, Array
  });
  return win;
}

function fakeStore() {
  const state = new Map(), rows = [];
  return {
    state, rows,
    allRows: async () => [...rows], addRows: async r => { rows.push(...r); return r.length; }, count: async () => rows.length,
    getState: async k => state.get(k), setState: async (k, v) => { state.set(k, v); }, clear: async () => { rows.length = 0; state.clear(); }
  };
}

function load({pathname = '/', MeridianStats = {}, xhr, fetch} = {}) {
  const win = makeWindow(pathname);
  win.MeridianStats = MeridianStats;
  win.globalThis = win;
  win.GM_xmlhttpRequest = xhr;
  win.fetch = fetch || (async () => ({ok: true, status: 200, json: async () => ({})}));
  win.REPO_OWNER = 'owner-x';
  win.DATA_TAG = '9.9.9';
  vm.createContext(win);
  vm.runInContext(SOURCE, win, {filename: 'main.js'});
  return {win, shell: win.MeridianStats.shellInstance, api: win.MeridianStats.shell};
}

const launcher = win => win.document.body.children.find(c => c.attrs.id === 'meridian-stats-launcher');
const overlay = win => win.document.body.children.find(c => c.attrs.id === 'meridian-stats-overlay');
const tick = () => new Promise(r => setImmediate(r));

// ---- tests -------------------------------------------------------------------

test('game routes are recognised, other pages are not', () => {
  const {api} = load();
  for (const p of ['/game/abc', '/challenge/xyz', '/duels/1', '/team-duels/1', '/battle-royale/1', '/live-challenge/1',
    '/party', '/party/abc', '/multiplayer', '/competitive-streak', '/de/game/abc', '/pt-br/duels/1', '/game'])
    assert.equal(api.isGameRoute(p), true, p);
  for (const p of ['/', '/me/profile', '/maps/world', '/me/activities', '/settings', '/gamesettings', '/challenges-list', '/de/maps'])
    assert.equal(api.isGameRoute(p), false, p);
});

test('button shows on a normal page and not on a game page', () => {
  assert.ok(launcher(load({pathname: '/maps/world'}).win));
  assert.equal(launcher(load({pathname: '/game/abc'}).win), undefined);
});

test('button hides when the page shows a guess map, even on an unknown route', () => {
  const {win, shell} = load({pathname: '/something-new'});
  assert.ok(launcher(win));
  win.document.gameDom = true;
  shell.check();
  assert.equal(launcher(win), undefined);
});

test('the button opens an overlay in a shadow root, with the CSS, and mounts the app', () => {
  const mounts = [];
  const MeridianStats = {css: '.ms-root{color:red}', app: {mount(el, host) { mounts.push({el, host}); return {refresh() {}, unmount() { mounts.unmounted = true; }}; }}};
  const {win} = load({MeridianStats});
  launcher(win).shadowRoot.find(n => n.className === 'ms-launch').click();
  const ov = overlay(win);
  assert.ok(ov && ov.shadowRoot);
  const style = ov.shadowRoot.find(n => n.tagName === 'STYLE');
  assert.match(style.textContent, /\.ms-root\{color:red\}/);
  assert.equal(mounts.length, 1);
  assert.equal(mounts[0].el.className, 'ms-mount');
  for (const k of ['rows', 'load', 'sample', 'boundaries', 'clear', 'close']) assert.equal(typeof mounts[0].host[k], 'function', k);
  assert.equal(launcher(win), undefined, 'button hidden while open');
});

test('Escape closes the overlay and unmounts the app', () => {
  let unmounted = false;
  const {win, shell} = load({MeridianStats: {app: {mount: () => ({unmount() { unmounted = true; }})}}});
  assert.equal(shell.open(), true);
  win.document.dispatch('keydown', {key: 'Enter'});
  assert.equal(shell.isOpen(), true);
  win.document.dispatch('keydown', {key: 'Escape'});
  assert.equal(shell.isOpen(), false);
  assert.equal(unmounted, true);
  assert.equal(overlay(win), undefined);
  assert.ok(launcher(win), 'button back');
});

test('without the app bundled, the overlay still opens with a plain message', () => {
  const {win, shell} = load();
  shell.open();
  assert.ok(overlay(win).shadowRoot.find(n => /not included/.test(n.textContent)));
});

test('cannot open on a game page', () => {
  const {shell} = load({pathname: '/duels/abc'});
  assert.equal(shell.open(), false);
});

test('opening a game route via pushState closes the overlay and aborts loading', async () => {
  let signal = null, request = null, reports = [];
  const store = fakeStore();
  const MeridianStats = {
    app: {mount: (el, host) => ({unmount() {}})},
    store: {open: async () => store},
    resolver: {create: ({load}) => ({resolve: async () => ({countryCode: 'AU', region: ''}), load})},
    history: {run: opts => { signal = opts.signal; request = opts.request; return new Promise(() => {}); }}
  };
  const fetches = [];
  const {win, shell} = load({MeridianStats, fetch: async (url, init) => { fetches.push({url, init}); return {ok: true}; }});
  shell.open();
  shell.host().load({onProgress: p => reports.push(p)});
  await tick(); await tick();
  assert.ok(signal, 'history.run called');
  await request('https://www.geoguessr.com/api/v3/profiles');
  assert.equal(fetches[0].init.credentials, 'include');
  assert.equal(fetches[0].init.signal, signal);

  win.history.pushState(null, '', '/game/abc');
  win.flush();
  assert.equal(signal.aborted, true);
  assert.equal(shell.isOpen(), false);
  assert.equal(launcher(win), undefined);

  win.history.replaceState(null, '', '/maps/world');
  win.flush();
  assert.ok(launcher(win), 'button returns after the game');
});

test('popstate into a game also closes the overlay', () => {
  const {win, shell} = load({MeridianStats: {app: {mount: () => ({})}}});
  shell.open();
  win.location.pathname = '/challenge/abc';
  win.dispatch('popstate');
  win.flush();
  assert.equal(shell.isOpen(), false);
});

test('load reports a clear error when modules are missing', async () => {
  const {shell} = load();
  shell.open();
  const reports = [];
  shell.host().load({onProgress: p => reports.push(p)});
  await tick(); await tick();
  assert.equal(reports.at(-1).phase, 'error');
  assert.match(reports.at(-1).error, /missing/i);
});

test('boundaries come from jsDelivr via GM_xmlhttpRequest once, then from the store', async () => {
  const store = fakeStore(), calls = [];
  const xhr = req => { calls.push(req); setImmediate(() => req.onload({status: 200, responseText: '{"type":"FeatureCollection","features":[]}'})); };
  const MeridianStats = {store: {open: async () => store}};
  const {shell, win} = load({MeridianStats, xhr});
  const host = win.MeridianStats.shell.createHost({MS: win.MeridianStats, xhr, fetch: async () => ({}), win});
  const a = await host.boundaries('countries');
  assert.equal(a.type, 'FeatureCollection');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].url, 'https://cdn.jsdelivr.net/gh/owner-x/meridian-stats@9.9.9/data/countries.geojson');
  assert.ok(store.state.get('boundaries:countries@9.9.9'), 'cached in store state');

  // A fresh host (new page load) reads the store, not the network.
  const host2 = win.MeridianStats.shell.createHost({MS: win.MeridianStats, xhr, fetch: async () => ({}), win});
  await host2.boundaries('countries');
  assert.equal(calls.length, 1);
  await assert.rejects(host.boundaries('../secret'), /Unknown boundaries/);
  assert.ok(shell);
});

test('without a manager API, boundaries come with a plain fetch: no cookies, no redirects', async () => {
  const store = fakeStore(), calls = [];
  const fetch = async (url, init) => { calls.push([url, init]); return {status: 200, text: async () => '{"type":"FeatureCollection","features":[]}'}; };
  const {win} = load({MeridianStats: {store: {open: async () => store}}});
  const host = win.MeridianStats.shell.createHost({MS: win.MeridianStats, xhr: win.MeridianStats.shell.fetchXhr(fetch), fetch: async () => ({}), win});
  assert.equal((await host.boundaries('countries')).type, 'FeatureCollection');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'https://cdn.jsdelivr.net/gh/owner-x/meridian-stats@9.9.9/data/countries.geojson');
  assert.equal(calls[0][1].credentials, 'omit');
  assert.equal(calls[0][1].redirect, 'error');
  const failing = win.MeridianStats.shell.createHost({MS: win.MeridianStats, xhr: win.MeridianStats.shell.fetchXhr(async () => { throw new Error('offline'); }), fetch: async () => ({}), win});
  await assert.rejects(failing.boundaries('regions'), /Network error/);
});

test('a failed boundaries download is retried next time', async () => {
  const store = fakeStore();
  let fail = true;
  const xhr = req => setImmediate(() => fail ? req.onload({status: 503, responseText: ''}) : req.onload({status: 200, responseText: '{"ok":1}'}));
  const {win} = load({MeridianStats: {store: {open: async () => store}}, xhr});
  const host = win.MeridianStats.shell.createHost({MS: win.MeridianStats, xhr, fetch: async () => ({}), win});
  await assert.rejects(host.boundaries('regions'), /HTTP 503/);
  fail = false;
  assert.deepEqual({...(await host.boundaries('regions'))}, {ok: 1});
});

test('resolver gets the boundaries loader, and history gets store, resolve and report', async () => {
  const store = fakeStore();
  let created = null, runOpts = null;
  const xhr = req => setImmediate(() => req.onload({status: 200, responseText: '{"n":1}'}));
  const MeridianStats = {
    store: {open: async () => store},
    resolver: {create: opts => { created = opts; return {resolve: async (p, c) => ({countryCode: c || 'FR', region: ''})}; }},
    history: {run: async opts => { runOpts = opts; opts.report({phase: 'done', roundsAdded: 3}); return {phase: 'done'}; }}
  };
  const {win} = load({MeridianStats, xhr});
  const host = win.MeridianStats.shell.createHost({MS: win.MeridianStats, xhr, fetch: async () => ({}), win});
  const reports = [];
  host.load({onProgress: p => reports.push(p)});
  await tick(); await tick(); await tick();
  assert.equal(runOpts.store, store);
  assert.deepEqual({...(await runOpts.resolve({lat: 0, lng: 0}, 'DE'))}, {countryCode: 'DE', region: ''});
  assert.deepEqual({...(await created.load('countries'))}, {n: 1});
  assert.equal(reports[0].phase, 'done');
});

test('clear cancels loading and empties the store', async () => {
  const store = fakeStore();
  store.rows.push({id: 'g_1'});
  let signal = null;
  const MeridianStats = {
    store: {open: async () => store},
    resolver: {create: () => ({resolve: async () => ({})})},
    history: {run: opts => { signal = opts.signal; return new Promise(() => {}); }}
  };
  const {win} = load({MeridianStats});
  const host = win.MeridianStats.shell.createHost({MS: win.MeridianStats, fetch: async () => ({}), win});
  host.load({});
  await tick(); await tick();
  assert.deepEqual([...(await host.rows())].length, 1);
  await host.clear();
  assert.equal(signal.aborted, true);
  assert.equal((await host.rows()).length, 0);
});

test('nested and encoded routes close synchronously, and stopped hooks stay stopped', () => {
  const {win, shell, api} = load();
  for (const route of ['/zh-Hant//%67ame/a', '/en/play/x', '/daily-challenge/x', '/ranked/duels/a', '/country-streak/x'])
    assert.ok(api.isGameRoute(route), route);
  shell.open();
  win.history.replaceState({}, '', '/play/a');
  assert.equal(overlay(win), undefined);
  shell.stop();
  win.history.pushState({}, '', '/');
  win.flush();
  assert.equal(launcher(win), undefined);
});

test('DOM-only rounds remove the overlay at mutation delivery', () => {
  const {win, shell, api} = load();
  shell.stop();
  let notify;
  win.MutationObserver = class { constructor(cb) { notify = cb; } observe() {} disconnect() {} };
  const next = api.createShell(win);
  next.start();
  next.open();
  win.document.gameDom = true;
  notify();
  assert.equal(overlay(win), undefined);
  assert.equal(launcher(win), undefined);
});

test('navigation cancels anonymous CDN downloads and late cache reads', async () => {
  const store = fakeStore(), calls = [];
  let aborted = 0;
  const {win, shell} = load({MeridianStats: {store: {open: async () => store}},
    xhr: req => { calls.push(req); return {abort() { aborted++; }}; }});
  shell.open();
  const host = shell.host();
  const pending = [host.sample(), host.boundaries('regions')];
  await tick();
  pending.push(host.boundaries('countries'));
  win.history.pushState({}, '', '/game/a');
  await Promise.all(pending.map(p => assert.rejects(p, {name: 'AbortError'})));
  assert.equal(aborted, 2);
  assert.equal(calls.length, 2);
  for (const req of calls) {
    assert.ok(req.anonymous && req.redirect === 'error');
    assert.equal(new URL(req.url).host, 'cdn.jsdelivr.net');
    req.onload({status: 200, responseText: '{}'});
  }
  assert.equal(store.state.size, 0);
});

test('duplicate loads share a job and a missed route hook cannot send the next request', async () => {
  let runs = 0, opts, sent = 0;
  const {win, shell} = load({fetch: () => sent++, MeridianStats: {store: {open: fakeStore}, resolver: {create: () => ({})},
    history: {run(o) { runs++; opts = o; return new Promise(() => {}); }}}});
  shell.open();
  const host = shell.host();
  host.load(); host.load();
  await tick();
  assert.equal(runs, 1);
  win.location.pathname = '/duels/a';
  await assert.rejects(opts.request('https://www.geoguessr.com/api/v3/profiles'), {name: 'AbortError'});
  assert.equal(sent, 0);
});

test('region cache stores wire text and a cache quota failure is nonfatal', async () => {
  const store = fakeStore();
  const raw = fs.readFileSync(path.join(__dirname, '../data/regions.geojson'), 'utf8');
  const {shell} = load({MeridianStats: {store: {open: async () => store}}, xhr: req => req.onload({status: 200, responseText: raw})});
  shell.open();
  const regions = await shell.host().boundaries('regions');
  assert.equal(store.state.get('boundaries:regions@9.9.9'), raw);
  store.setState = async () => { throw new Error('quota'); };
  assert.equal((await shell.host().boundaries('countries')).features.length, regions.features.length);
});

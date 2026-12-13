(function () {
  'use strict';
  // The demo host: the app with a memory store (empty, so it opens on
  // Welcome), the sample rounds from sample-rounds.json, and the boundaries
  // from data/. Loading real history needs the userscript, so load is null.
  //
  // Sample dates are shifted so the newest round is from yesterday; that
  // keeps "Last 30 days" meaningful whenever the demo is opened.
  //
  // ?simulate-load turns on a fake loader that walks through every Progress
  // phase and stores the sample rows, to check the Loading screen.

  const MS = window.MeridianStats;
  const store = MS.store && typeof MS.store.memory === 'function' ? MS.store.memory() : memoryStore();
  const cache = new Map();
  const json = url => fetch(url).then(r => { if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`); return r.json(); });

  let sampleRows = null;
  async function sample() {
    if (sampleRows) return sampleRows;
    const rows = await json('sample-rounds.json');
    const newest = Math.max(...rows.map(r => r.playedAt || 0));
    const shift = Math.floor((Date.now() - 864e5 - newest) / 864e5) * 864e5;
    sampleRows = rows.map(r => r.playedAt ? {...r, playedAt: r.playedAt + shift} : r);
    return sampleRows;
  }

  const host = {
    rows: () => store.allRows(),
    load: null,
    sample,
    boundaries(name) {
      if (!cache.has(name)) cache.set(name, json(`../data/${name}.geojson`));
      return cache.get(name);
    },
    clear: () => store.clear()
  };
  if (new URLSearchParams(location.search).has('simulate-load')) host.load = simulatedLoad;

  const appEl = document.getElementById('app');
  MS.app.mount(appEl, host);
  openView(new URLSearchParams(location.search));

  // ?view=overview|mistakes|rounds|settings opens the sample on that tab, for
  // screenshots. Optional: maps=<filter value> on Mistakes, q=<search> on
  // Rounds. It only clicks the app's own controls.
  async function openView(params) {
    const view = params.get('view');
    if (!view) return;
    const until = async (sel, tries = 100) => {
      for (let i = 0; i < tries; i++) { const e = appEl.querySelector(sel); if (e) return e; await new Promise(r => setTimeout(r, 50)); }
      throw new Error(`demo: ${sel} not found`);
    };
    (await until('[data-act="sample"]')).click();
    (await until(`[data-act="tab"][data-value="${CSS.escape(view)}"]`)).click();
    if (view === 'mistakes' && params.get('maps')) {
      const sel = await until('[data-filter="maps"]');
      sel.value = params.get('maps');
      sel.dispatchEvent(new Event('change', {bubbles: true}));
    }
    if (view === 'rounds' && params.get('q')) {
      const input = await until('[data-part="rd-search"]');
      input.value = params.get('q');
      input.dispatchEvent(new Event('input', {bubbles: true}));
    }
  }

  // Same API as store.memory() in docs/CONTRACTS.md, used until core/store.js is merged.
  function memoryStore() {
    const rows = new Map(), state = new Map();
    return {
      async allRows() { return [...rows.values()]; },
      async addRows(list) { let n = 0; for (const r of list || []) if (r && r.id && !rows.has(r.id)) { rows.set(r.id, r); n++; } return n; },
      async count() { return rows.size; },
      async getState(key) { return state.get(key); },
      async setState(key, value) { state.set(key, value); },
      async clear() { rows.clear(); state.clear(); }
    };
  }

  function simulatedLoad({onProgress}) {
    let stopped = false, timer = null;
    const p = {phase: 'profile', gamesFound: 0, gamesChecked: 0, roundsAdded: 0, skipped: 0, failed: 0, retryAfter: null, error: null};
    const report = () => onProgress({...p});
    (async () => {
      const rows = await sample();
      const games = [...new Set(rows.map(r => r.gameId))];
      const step = ms => new Promise(res => { timer = setTimeout(res, ms); });
      report(); await step(500);
      p.phase = 'feed';
      while (!stopped && p.gamesFound < games.length) { p.gamesFound = Math.min(games.length, p.gamesFound + 50); report(); await step(120); }
      p.phase = 'games';
      for (let i = 0; i < games.length && !stopped; i += 8) {
        const batch = rows.filter(r => games.slice(i, i + 8).includes(r.gameId));
        p.roundsAdded += await store.addRows(batch);
        p.gamesChecked = Math.min(games.length, i + 8);
        report(); await step(25);
      }
      if (!stopped) { p.phase = 'done'; report(); }
    })();
    return {cancel() { stopped = true; clearTimeout(timer); }};
  }
})();

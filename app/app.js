(function (root) {
  'use strict';
  // Meridian Stats app: Welcome, Loading, and the dashboard (Overview,
  // Mistakes, Rounds, Settings), rendered inside one element. Vanilla DOM,
  // every class prefixed ms-, every number from MeridianStatsCore. It shows
  // evidence with round counts and never says what to practise.

  const ICONS = {
    logo: '<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="13" fill="none" stroke="currentColor" stroke-width="2"/><ellipse cx="16" cy="16" rx="5.5" ry="13" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3 16h26" stroke="currentColor" stroke-width="2"/><circle cx="21.5" cy="9.5" r="3" style="fill:var(--ms-accent)"/></svg>',
    lock: '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="4" y="9" width="12" height="8" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M7 9V6.5a3 3 0 0 1 6 0V9" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
    close: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    out: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M8 4H4v12h12v-4M11 3h6v6M17 3l-8 8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    down: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3v10M5.5 8.5L10 13l4.5-4.5M4 17h12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    search: '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="9" cy="9" r="5.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M13 13l4 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
    chart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19h16M7 15l4-5 3 3 5-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="10" r="2.3" fill="currentColor"/></svg>',
    list: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>'
  };
  const TABS = [
    {key: 'overview', label: 'Overview'},
    {key: 'mistakes', label: 'Mistakes'},
    {key: 'rounds', label: 'Rounds'},
    {key: 'settings', label: 'Settings'}
  ];
  const MIN_FINDINGS = 20;   // fewer rounds than this in the chosen set: no findings
  const DRILL_ROWS = 30, ROUND_ROWS = 50;
  let instances = 0;

  function mount(element, host) {
    const S = root.MeridianStatsCore, L = root.MeridianStats && root.MeridianStats.appLogic, M = root.MeridianStats && root.MeridianStats.appMap;
    if (!S || !L || !M) throw new Error('Meridian Stats: load core/stats-core.js and app/*.js before mounting.');
    const {esc, fmt, pct, signed} = L;
    const uid = `ms${++instances}`;
    const el = document.createElement('div');
    el.className = 'ms-root';
    element.appendChild(el);

    const st = {
      screen: 'opening', tab: 'overview', rows: [], stored: 0, sample: false, dataset: null, byId: new Map(),
      overview: {mode: 'all', metric: 'score'},
      mistakes: {mode: null, maps: 'all', pace: 'any', period: 'all', style: 'areas'},
      drill: null, drillLimit: DRILL_ROWS,
      rounds: {query: '', mode: 'all', sort: 'at', dir: 'desc', limit: ROUND_ROWS, ids: null, idsLabel: ''},
      progress: null, loader: null, confirmDelete: false, busy: false
    };
    let map = null, view = null, searchTimer = null, toastTimer = null, resizeTimer = null, destroyed = false;
    const $ = sel => el.querySelector(sel);
    const part = name => el.querySelector(`[data-part="${name}"]`);

    // ---- Data -------------------------------------------------------------
    function setRows(rows, sample) {
      st.rows = Array.isArray(rows) ? rows : [];
      st.sample = Boolean(sample);
      st.dataset = st.rows.length ? S.prepare(st.rows) : null;
      st.byId = new Map(st.dataset ? st.dataset.rounds.map(r => [r.id, r]) : []);
      st.drill = null;
      st.rounds.ids = null;
      const modes = st.dataset ? L.choices(st.dataset.rounds).modes : [];
      if (!modes.some(m => m.key === st.mistakes.mode)) st.mistakes.mode = modes[0]?.key || 'single';
      st.mistakes.maps = 'all';
    }
    async function readStored() {
      const rows = await host.rows();
      st.stored = Array.isArray(rows) ? rows.length : 0;
      return rows || [];
    }
    async function start() {
      shell();
      try {
        const rows = await readStored();
        if (destroyed) return;
        if (rows.length) { setRows(rows, false); go('dashboard'); } else go('welcome');
      } catch (error) {
        go('welcome');
        toast(`Couldn't read saved rounds: ${error.message || error}`);
      }
    }

    // ---- Shell ------------------------------------------------------------
    function shell() {
      el.innerHTML = `<div class="ms-app">
        <header class="ms-bar">
          <div class="ms-brand">${ICONS.logo}<span>Meridian <b>Stats</b></span></div>
          <div class="ms-tabs" role="tablist" aria-label="Sections" data-part="tabs"></div>
          <div class="ms-bar-end" data-part="bar-end"></div>
        </header>
        <div data-part="banner"></div>
        <main class="ms-main" data-part="main" tabindex="-1"><p class="ms-opening">Opening…</p></main>
        <div class="ms-toast" role="status" aria-live="polite" data-part="toast"></div>
      </div>`;
    }
    function go(screen, tab) {
      clearTimeout(searchTimer);
      if (destroyed) return;
      st.screen = screen;
      if (tab) st.tab = tab;
      if (map) { map.destroy(); map = null; }
      renderBar();
      const main = part('main');
      if (screen === 'welcome') main.innerHTML = welcomeHTML();
      else if (screen === 'loading') renderLoading(true);
      else if (screen === 'dashboard') renderTab();
    }
    function renderBar() {
      const dash = st.screen === 'dashboard';
      part('tabs').innerHTML = dash ? TABS.map(t => `<button type="button" role="tab" class="ms-tab" id="${uid}-tab-${t.key}"
        aria-controls="${uid}-panel" aria-selected="${t.key === st.tab}" tabindex="${t.key === st.tab ? 0 : -1}" data-act="tab" data-value="${t.key}">${t.label}</button>`).join('') : '';
      part('tabs').hidden = !dash;
      const n = st.dataset ? st.dataset.rounds.length : 0;
      part('bar-end').innerHTML = (dash ? `<span class="ms-pill${st.sample ? ' ms-pill-sample' : ''}">${st.sample ? 'Sample data · ' : ''}${L.plural(n, 'round')}</span>` : '') +
        (host.close ? `<button type="button" class="ms-icon-btn" data-act="close" aria-label="Close Meridian Stats">${ICONS.close}</button>` : '');
      part('banner').innerHTML = dash && st.sample ? `<div class="ms-banner"><span>You are looking at <b>sample data</b> from an invented player. Nothing here is yours.</span>
        <span class="ms-banner-actions">${host.load ? '<button type="button" class="ms-btn ms-btn-small ms-btn-primary" data-act="load">Load my history</button>' : ''}
        <button type="button" class="ms-btn ms-btn-small" data-act="exit-sample">Leave sample</button></span></div>` : '';
    }

    // ---- Welcome ----------------------------------------------------------
    function welcomeHTML() {
      const canLoad = typeof host.load === 'function';
      return `<section class="ms-welcome" aria-labelledby="${uid}-welcome">
        <div class="ms-hero">
          <p class="ms-eyebrow">Your GeoGuessr history, measured</p>
          <h1 id="${uid}-welcome">See where your points go.</h1>
          <p class="ms-lede">Meridian Stats reads the games you have played and shows the countries, regions and mix-ups that cost you points, compared with your own usual results.</p>
          <div class="ms-actions">
            <button type="button" class="ms-btn ms-btn-primary ms-btn-large" data-act="load" ${canLoad ? '' : `aria-disabled="true" aria-describedby="${uid}-noload"`}>Load my history</button>
            <button type="button" class="ms-btn ms-btn-large" data-act="sample">Try with sample data</button>
          </div>
          ${canLoad ? '' : `<p class="ms-note" id="${uid}-noload">This is the demo. Loading your own history works in the userscript on geoguessr.com.</p>`}
          <p class="ms-privacy">${ICONS.lock}<span>Everything stays in this browser. Nothing is uploaded, and no account details are kept.</span></p>
        </div>
        <ul class="ms-features">
          <li>${ICONS.chart}<b>Overview</b><span>Your key numbers, your strongest and weakest places, and how you have changed over time.</span></li>
          <li>${ICONS.pin}<b>Mistakes</b><span>A map of where you lose more than usual, and the mix-ups behind it, with the rounds to prove it.</span></li>
          <li>${ICONS.list}<b>Rounds</b><span>Every round, searchable, with a Street View link. Export to JSON or CSV any time.</span></li>
        </ul>
      </section>`;
    }

    // ---- Loading ----------------------------------------------------------
    function startLoad() {
      if (typeof host.load !== 'function') { toast('Loading your own history works in the userscript on geoguessr.com. Try the sample here.'); return; }
      st.progress = null;
      go('loading');
      try {
        st.loader = host.load({onProgress: p => { if (!destroyed) { st.progress = {...p}; renderLoading(false); } }});
      } catch (error) {
        st.progress = {phase: 'error', error: error.message || String(error)};
        renderLoading(false);
      }
    }
    let countdown = null, finishTimer = null;
    function renderLoading(full) {
      if (st.screen !== 'loading') return;
      const t = L.progressText(st.progress);
      const main = part('main');
      if (full || !main.querySelector('.ms-loading')) {
        main.innerHTML = `<section class="ms-loading ms-card" aria-labelledby="${uid}-load-title">
          <h2 id="${uid}-load-title" data-part="load-title"></h2>
          <p class="ms-load-detail" data-part="load-detail" aria-live="polite"></p>
          <div class="ms-progress" role="progressbar" aria-labelledby="${uid}-load-title" aria-valuemin="0" aria-valuemax="100" data-part="load-bar"><span></span></div>
          <p class="ms-muted ms-small">One request at a time, with pauses, so GeoGuessr is not overloaded. You can stop whenever you like: next time it picks up where it left off, and games already read stay saved.</p>
          <div class="ms-actions" data-part="load-actions"></div>
        </section>`;
      }
      part('load-title').textContent = t.title;
      part('load-detail').textContent = t.detail;
      const bar = part('load-bar');
      bar.classList.toggle('ms-indeterminate', t.fraction == null);
      if (t.fraction == null) bar.removeAttribute('aria-valuenow'); else bar.setAttribute('aria-valuenow', String(Math.round(t.fraction * 100)));
      bar.firstElementChild.style.width = t.fraction == null ? '' : `${Math.round(t.fraction * 100)}%`;
      const actions = part('load-actions');
      if (actions.dataset.state !== t.state) {
        actions.dataset.state = t.state;
        clearInterval(countdown);
        actions.innerHTML =
          t.state === 'busy' ? `<button type="button" class="ms-btn" data-act="stop-load">Stop for now</button>` :
          t.state === 'paused' ? `<button type="button" class="ms-btn ms-btn-primary" data-act="load" disabled data-part="resume">Continue in ${t.retryAfter} s</button><button type="button" class="ms-btn" data-act="stop-load">Show what's loaded</button>` :
          t.state === 'stopped' ? `<button type="button" class="ms-btn ms-btn-primary" data-act="load">Continue</button><button type="button" class="ms-btn" data-act="stop-load">Show what's loaded</button>` :
          t.state === 'error' ? `<button type="button" class="ms-btn ms-btn-primary" data-act="load">Try again</button><button type="button" class="ms-btn" data-act="stop-load">Back</button>` :
          `<button type="button" class="ms-btn ms-btn-primary" data-act="stop-load">Show my stats</button>`;
        if (t.state === 'paused') {
          let left = t.retryAfter;
          countdown = setInterval(() => {
            const b = part('resume');
            if (!b || destroyed) { clearInterval(countdown); return; }
            if (--left <= 0) { clearInterval(countdown); b.disabled = false; b.textContent = 'Continue'; } else b.textContent = `Continue in ${left} s`;
          }, 1000);
        }
        if (t.state === 'done') finishTimer = setTimeout(() => { if (st.screen === 'loading' && st.progress?.phase === 'done') finishLoad(); }, 1200);
      }
    }
    async function finishLoad() {
      clearTimeout(finishTimer);
      if (destroyed || st.screen !== 'loading') return;
      if (st.loader) {
        try { st.loader.cancel(); } catch { /* already stopped */ }
      }
      st.loader = null;
      clearInterval(countdown);
      const added = st.progress?.roundsAdded || 0;
      const rows = await readStored();
      if (destroyed) return;
      if (rows.length) {
        setRows(rows, false);
        go('dashboard', 'overview');
        if (added) toast(`${L.plural(added, 'new round')} added.`);
      } else go('welcome');
    }

    // ---- Dashboard --------------------------------------------------------
    function renderTab() {
      const main = part('main');
      main.innerHTML = `<div id="${uid}-panel" role="tabpanel" aria-labelledby="${uid}-tab-${st.tab}" class="ms-panel" data-part="panel"></div>`;
      if (!st.dataset && st.tab !== 'settings') {
        part('panel').innerHTML = `<div class="ms-empty"><p>No rounds yet.</p></div>`;
        return;
      }
      ({overview: renderOverview, mistakes: renderMistakes, rounds: renderRounds, settings: renderSettings})[st.tab]();
    }
    function switchTab(key, focus) {
      if (!TABS.some(t => t.key === key)) return;
      st.tab = key;
      st.confirmDelete = false;
      go('dashboard');
      if (focus) el.querySelector(`#${uid}-tab-${key}`)?.focus();
    }

    // Overview
    function renderOverview() {
      const o = st.overview, modes = L.choices(st.dataset.rounds).modes;
      if (o.mode !== 'all' && !modes.some(m => m.key === o.mode)) o.mode = 'all';
      const data = o.mode === 'all' ? st.dataset : S.select(st.dataset, {mode: o.mode});
      const rounds = data.rounds, m = S.measure(rounds);
      const games = new Set(rounds.map(r => r.row.gameId || r.id)).size;
      const at = rounds.map(r => r.at).filter(Number.isFinite);
      const span = at.length ? `${L.date(Math.min(...at))} – ${L.date(Math.max(...at))}` : '';
      const perfect = rounds.filter(r => r.score === 5000).length;
      const bw = L.bestAndWeakest(S, data);
      const segs = [{key: 'all', label: 'All modes'}, ...modes.map(x => ({key: x.key, label: x.label}))];
      const tiles = [
        {label: 'Average score', value: fmt(m.n ? 5000 - m.meanLost : null), note: `out of 5,000 · ${L.plural(m.n, 'round')}`},
        {label: 'Right country', value: pct(m.rightCountryRate), note: m.rightCountryKnown ? `${fmt(Math.round((m.rightCountryRate || 0) * m.rightCountryKnown))} of ${L.plural(m.rightCountryKnown, 'round')}` : 'no guesses yet'},
        {label: 'Median distance', value: L.distance(m.medianDistance), note: 'from your guess to the answer'},
        m.gettable ? {label: 'Opponent right, you not', value: fmt(m.gettable.n), note: `country, in ${L.plural(m.gettable.known, 'Duel round')}`}
          : {label: 'Perfect rounds', value: fmt(perfect), note: `5,000 points · ${pct(m.n ? perfect / m.n : null)} of rounds`}
      ];
      part('panel').innerHTML = `
        <div class="ms-head">
          <div><h2>Overview</h2><p class="ms-sub">${L.plural(rounds.length, 'round')} in ${L.plural(games, 'game')}${span ? ` · ${esc(span)}` : ''}</p></div>
          ${segs.length > 2 ? segmented('ov-mode', segs, o.mode, 'Mode') : ''}
        </div>
        <div class="ms-tiles">${tiles.map(t => `<div class="ms-tile"><span class="ms-tile-label">${esc(t.label)}</span><span class="ms-tile-value">${esc(t.value)}</span><span class="ms-tile-note">${esc(t.note)}</span></div>`).join('')}</div>
        <div class="ms-grid2">
          <section class="ms-card" aria-labelledby="${uid}-weak"><h3 id="${uid}-weak">Weakest against your usual</h3>${placeList(bw.weakest, bw, 'weak')}</section>
          <section class="ms-card" aria-labelledby="${uid}-best"><h3 id="${uid}-best">Best against your usual</h3>${placeList(bw.best, bw, 'best')}</section>
        </div>
        <section class="ms-card" aria-labelledby="${uid}-trend">
          <div class="ms-card-head"><h3 id="${uid}-trend">Over time</h3>${segmented('ov-metric', [{key: 'score', label: 'Average score'}, {key: 'right', label: 'Right country'}], o.metric, 'Measure')}</div>
          <div data-part="trend" class="ms-trend"></div>
        </section>
        <p class="ms-footnote">“Usual” is your own average in the same mode, type of map and time limit. A place is listed once it has ${fmt(data.thresholds.placeMinRounds)} rounds. Click a place to see its rounds.${modes.some(x => x.key === 'duel') && o.mode !== 'single' ? ' Duel rounds where GeoGuessr has no score for you are not counted.' : ''}</p>`;
      st.bw = bw;
      renderTrend(data);
    }
    function placeList(list, bw, kind) {
      if (!list.length) {
        const msg = bw.considered ? (kind === 'weak' ? 'No place costs you more than your usual yet.' : 'No place beats your usual yet.')
          : `Not enough rounds per place yet. A place needs ${fmt(st.dataset.thresholds.placeMinRounds)} rounds.`;
        return `<p class="ms-empty-line">${msg}</p>`;
      }
      const maxAbs = Math.max(...list.map(p => Math.abs(p.excessPerRound)), 1);
      return `<ol class="ms-places">${list.map((p, i) => `<li><button type="button" class="ms-place" data-act="place" data-value="${kind}:${i}">
        <span class="ms-place-name">${esc(L.placeName(S, p.place))}</span>
        <span class="ms-place-bar ms-${kind}"><span style="width:${Math.max(4, Math.round(Math.abs(p.excessPerRound) / maxAbs * 100))}%"></span></span>
        <span class="ms-place-num ms-${kind}-text">${signed(-p.excessPerRound)}<small> pts/round</small></span>
        <span class="ms-place-meta">avg ${fmt(5000 - p.meanLost)} vs usual ${fmt(5000 - p.expectedLost)} · ${L.plural(p.n, 'round')}</span>
      </button></li>`).join('')}</ol>`;
    }
    function renderTrend(data) {
      const box = part('trend');
      if (!box) return;
      st.trendData = data;
      const points = L.trend(S, data), metric = st.overview.metric;
      const value = p => metric === 'score' ? p.meanScore : p.rightCountryRate;
      const shown = points.filter(p => p.n > 0 && value(p) != null);
      if (shown.length < 2) { box.innerHTML = `<p class="ms-empty-line">Not enough history for a trend yet (${L.plural(shown.length, 'period')} with rounds).</p>`; return; }
      const W = Math.max(300, box.clientWidth || 700), H = W < 500 ? 190 : 220;
      const pad = {l: metric === 'score' ? 44 : 38, r: 10, t: 14, b: 48};
      const vals = shown.map(value);
      let lo = Math.min(...vals), hi = Math.max(...vals);
      const step = metric === 'score' ? 250 : 0.05;
      lo = Math.max(0, Math.floor((lo - step / 2) / step) * step); hi = Math.min(metric === 'score' ? 5000 : 1, Math.ceil((hi + step / 2) / step) * step);
      if (hi - lo < step * 2) hi = lo + step * 2;
      const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
      const x = i => pad.l + (points.length === 1 ? iw / 2 : (i + 0.5) * iw / points.length);
      const y = v => pad.t + ih - (v - lo) / (hi - lo) * ih;
      const maxN = Math.max(...points.map(p => p.n), 1), barW = Math.max(2, Math.min(28, iw / points.length * 0.55));
      const ticks = [];
      const tickStep = (hi - lo) / 4;
      for (let k = 0; k <= 4; k++) ticks.push(lo + k * tickStep);
      const show = v => metric === 'score' ? fmt(v) : pct(v);
      const every = Math.ceil(points.length / Math.max(2, Math.floor(iw / 56)));
      let path = '', open = false;
      points.forEach((p, i) => {
        const v = value(p);
        if (p.n === 0 || v == null) { open = false; return; }
        path += `${open ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`; open = true;
      });
      const first = shown[0], lastP = shown[shown.length - 1];
      const label = `${metric === 'score' ? 'Average score' : 'Right country rate'} per ${points.length && points[0].label.startsWith('Week') ? 'week' : 'month'}: ${show(value(first))} in ${first.label} (${L.plural(first.n, 'round')}), ${show(value(lastP))} in ${lastP.label} (${L.plural(lastP.n, 'round')}).`;
      box.innerHTML = `<svg class="ms-chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">
        ${ticks.map(v => `<g><line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" class="ms-grid-line"/><text x="${pad.l - 8}" y="${y(v) + 4}" text-anchor="end" class="ms-axis">${show(v)}</text></g>`).join('')}
        ${points.map((p, i) => p.n ? `<rect x="${(x(i) - barW / 2).toFixed(1)}" y="${(H - pad.b + 22 - Math.max(1, p.n / maxN * 18)).toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, p.n / maxN * 18).toFixed(1)}" class="ms-count-bar"><title>${esc(p.label)}: ${L.plural(p.n, 'round')}</title></rect>` : '').join('')}
        <path d="${path}" class="ms-line"/>
        ${points.map((p, i) => p.n && value(p) != null ? `<circle cx="${x(i).toFixed(1)}" cy="${y(value(p)).toFixed(1)}" r="${p.n < 10 ? 3 : 3.8}" class="ms-dot${p.n < 10 ? ' ms-dot-few' : ''}"><title>${esc(p.label)}: ${show(value(p))} (${L.plural(p.n, 'round')})</title></circle>` : '').join('')}
        ${points.map((p, i) => i % every === 0 ? `<text x="${x(i).toFixed(1)}" y="${H - 6}" text-anchor="middle" class="ms-axis">${esc(p.short)}</text>` : '').join('')}
      </svg>
      <p class="ms-chart-key"><span class="ms-key-line"></span>${metric === 'score' ? 'Average score' : 'Right country'}<span class="ms-key-bar"></span>Rounds played<span class="ms-key-few"></span>Fewer than 10 rounds</p>
      <details class="ms-details"><summary>Show as a table</summary><div class="ms-table-wrap"><table class="ms-table"><thead><tr><th scope="col">Period</th><th scope="col" class="ms-num">Rounds</th><th scope="col" class="ms-num">Average score</th><th scope="col" class="ms-num">Right country</th></tr></thead>
        <tbody>${points.map(p => `<tr><td>${esc(p.label)}</td><td class="ms-num">${fmt(p.n)}</td><td class="ms-num">${fmt(p.meanScore)}</td><td class="ms-num">${pct(p.rightCountryRate)}</td></tr>`).join('')}</tbody></table></div></details>`;
    }

    // Mistakes
    function renderMistakes() {
      const s = st.mistakes;
      part('panel').innerHTML = `
        <div class="ms-head"><div><h2>Mistakes</h2><p class="ms-sub" data-part="mk-count"></p></div></div>
        <div class="ms-filters" role="group" aria-label="Which rounds">
          <label><span>Mode</span><select class="ms-select" data-filter="mode"></select></label>
          <label><span>Maps</span><select class="ms-select" data-filter="maps"></select></label>
          <label><span>Pace</span><select class="ms-select" data-filter="pace">${L.PACES.map(p => `<option value="${p.value}">${esc(p.label)}</option>`).join('')}</select></label>
          <label><span>Period</span><select class="ms-select" data-filter="period">${L.PERIODS.map(p => `<option value="${p.value}">${esc(p.label)}</option>`).join('')}</select></label>
        </div>
        <section class="ms-card ms-map-card" aria-labelledby="${uid}-map-title">
          <div class="ms-card-head"><h3 id="${uid}-map-title">Where you lose points</h3>
            ${segmented('mk-style', [{key: 'areas', label: 'Against usual'}, {key: 'dots', label: 'Every round'}], s.style, 'Map style')}</div>
          <canvas class="ms-map" tabindex="0" aria-describedby="${uid}-map-hint" aria-label="Map of your rounds. Click a spot, or use the arrow keys and Enter, to list your rounds near it.">Map of your rounds.</canvas>
          <div class="ms-legend" data-part="legend"></div>
          <p class="ms-hint" id="${uid}-map-hint" data-part="map-hint"></p>
        </section>
        <div data-part="drill"></div>
        <section class="ms-card" aria-labelledby="${uid}-find"><h3 id="${uid}-find">Costing you the most beyond your usual</h3><ol class="ms-findings" data-part="findings"></ol></section>
        <div class="ms-grid2">
          <section class="ms-card" aria-labelledby="${uid}-costly"><h3 id="${uid}-costly">Costliest places</h3><div class="ms-table-wrap" data-part="places"></div></section>
          <section class="ms-card" aria-labelledby="${uid}-mix"><h3 id="${uid}-mix">Mix-ups</h3><div class="ms-table-wrap" data-part="mixups"></div></section>
        </div>`;
      map = M.create({canvas: $('.ms-map'), boundaries: host.boundaries ? name => host.boundaries(name) : null,
        onSpot: spot => openDrill({spot, ids: []}, false), onHint: text => { const h = part('map-hint'); if (h && h.textContent !== text) h.textContent = text; }});
      fillMistakeFilters();
      updateMistakes();
    }
    function fillMistakeFilters() {
      const s = st.mistakes, c = L.choices(st.dataset.rounds, s.mode);
      const valid = ['all', ...c.families.map(f => `family:${f.key}`), ...c.maps.map(m => `map:${m.key}`)];
      if (!valid.includes(s.maps)) s.maps = 'all';
      el.querySelector('[data-filter="mode"]').innerHTML = c.modes.map(m => `<option value="${esc(m.key)}">${esc(m.label)} (${fmt(m.n)})</option>`).join('');
      el.querySelector('[data-filter="maps"]').innerHTML = `<option value="all">All maps</option>` +
        (c.families.length ? `<optgroup label="Types of map">${c.families.map(f => `<option value="family:${esc(f.key)}">${esc(L.capitalize(f.label))} (${fmt(f.n)})</option>`).join('')}</optgroup>` : '') +
        (c.maps.length > 1 ? `<optgroup label="Maps">${c.maps.map(m => `<option value="map:${esc(m.key)}">${esc(m.label)} (${fmt(m.n)})</option>`).join('')}</optgroup>` : '');
      for (const sel of el.querySelectorAll('[data-filter]')) sel.value = s[sel.dataset.filter];
    }
    function updateMistakes() {
      const s = st.mistakes;
      view = S.select(st.dataset, L.filterFor(s, st.dataset.now));
      const n = view.rounds.length;
      part('mk-count').textContent = `${L.plural(n, 'round')} chosen`;
      renderLegend();
      renderFindings();
      renderMistakeTables();
      renderDrill();
      drawMap();
    }
    function drawMap() {
      if (!map || !view) return;
      map.draw({rounds: view.rounds, byId: st.byId, highlight: st.drill ? new Set(st.drill.ids) : null,
        spot: st.drill && st.drill.spot, radiusKm: st.drill && st.drill.radiusKm, style: st.mistakes.style});
    }
    function renderLegend() {
      const areas = st.mistakes.style === 'areas';
      part('legend').innerHTML = areas
        ? `<span>Better than usual</span><span class="ms-scale ms-scale-diverging" aria-hidden="true"></span><span>Worse</span><span class="ms-muted">(full colour at ±1,000 points per round)</span>`
        : `<span>0</span><span class="ms-scale ms-scale-loss" aria-hidden="true"></span><span>5,000 points lost</span>`;
    }
    function renderFindings() {
      const list = part('findings'), n = view.rounds.length;
      st.found = [];
      if (n < MIN_FINDINGS) { list.innerHTML = `<li class="ms-empty-line">Not enough rounds here yet (n = ${fmt(n)}). Findings start at ${MIN_FINDINGS} rounds.</li>`; return; }
      const found = S.findings(view, {thresholds: {findingsLimit: 8}});
      st.found = found;
      if (!found.length) { list.innerHTML = `<li class="ms-empty-line">Nothing here costs you clearly more than your usual (${L.plural(n, 'round')}).</li>`; return; }
      list.innerHTML = found.map((f, i) => {
        const isPlace = f.kind === 'place';
        const title = isPlace ? esc(L.placeName(S, f.place, multiCountry())) : `${esc(L.placeName(S, f.answer, multiCountry()))} <span class="ms-arrow" aria-label="guessed as">→</span> ${esc(f.guess.key === 'none' ? 'no guess' : L.placeName(S, f.guess, multiCountry() && f.guess.country !== f.answer.country))}`;
        const right = isPlace ? (f.place.level === 'region' ? ['right region', f.measures?.rightRegionRate] : ['right country', f.measures?.rightCountryRate]) : null;
        const line = isPlace
          ? `${fmt(f.perRound)} lost per round vs ${fmt(f.usualPerRound)} usual · ${L.plural(f.n, 'round')} · ${right[0]} ${pct(right[1])}`
          : `${fmt(f.n)} of ${L.plural(f.of, 'round')} (${pct(f.rate)}) · ${fmt(f.pointsLost)} points lost${f.nearMisses ? ` · ${fmt(f.nearMisses)} within ${fmt(st.dataset.thresholds.nearMissKm)} km` : ''}${f.opponent ? ` · opponent right in ${fmt(f.opponent.n)} of ${fmt(f.opponent.known)}` : ''}`;
        const instead = isPlace && f.measures?.wrongAnswers?.length
          ? `<span class="ms-finding-extra">Guessed instead: ${f.measures.wrongAnswers.slice(0, 3).map(w => `${esc(w.guess.label)} ${fmt(w.n)}`).join(' · ')}</span>` : '';
        const splits = (f.splits || []).map(sp => `<span class="ms-finding-split">${esc(sp.summary)}</span>`).join('');
        return `<li><button type="button" class="ms-finding" data-act="finding" data-value="${i}">
          <span class="ms-finding-kind ms-kind-${f.kind}">${isPlace ? 'Place' : 'Mix-up'}</span>
          <span class="ms-finding-body"><span class="ms-finding-title">${title}</span><span class="ms-finding-line">${line}</span>${instead}${splits}</span>
          <span class="ms-finding-cost"><b>${signed(-f.excess)}</b><small>points vs usual</small></span>
        </button></li>`;
      }).join('');
    }
    const multiCountry = () => view.rounds.some(r => r.country !== view.rounds[0].country);
    function renderMistakeTables() {
      const places = S.places(view).slice(0, 12), mix = S.mixups(view).filter(m => m.n >= 2).slice(0, 15);
      st.mkPlaces = places; st.mkMix = mix;
      const multi = multiCountry();
      part('places').innerHTML = places.length ? `<table class="ms-table ms-cards-sm"><thead><tr><th scope="col">Place</th><th scope="col" class="ms-num">Rounds</th><th scope="col" class="ms-num">Lost per round</th><th scope="col" class="ms-num" title="Points per round compared with your usual; negative is worse">vs usual</th><th scope="col" class="ms-num">Right</th></tr></thead><tbody>
        ${places.map((p, i) => `<tr><td data-label="Place"><button type="button" class="ms-link-btn" data-act="mk-place" data-value="${i}">${esc(L.placeName(S, p.place, multi))}</button></td>
          <td class="ms-num" data-label="Rounds">${fmt(p.n)}</td><td class="ms-num" data-label="Lost per round">${fmt(p.meanLost)}</td>
          <td class="ms-num ${p.excessPerRound > 0 ? 'ms-worse-text' : 'ms-better-text'}" data-label="Points vs usual">${signed(-p.excessPerRound)}</td>
          <td class="ms-num" data-label="Right">${pct(p.place.level === 'region' ? p.rightRegionRate : p.rightCountryRate)}</td></tr>`).join('')}</tbody></table>`
        : `<p class="ms-empty-line">No rounds here.</p>`;
      part('mixups').innerHTML = mix.length ? `<table class="ms-table ms-cards-sm"><thead><tr><th scope="col">Answer → your guess</th><th scope="col" class="ms-num">Rounds</th><th scope="col" class="ms-num">Share</th><th scope="col" class="ms-num">Points lost</th></tr></thead><tbody>
        ${mix.map((m, i) => `<tr><td data-label="Answer → guess"><button type="button" class="ms-link-btn" data-act="mk-mix" data-value="${i}">${esc(L.placeName(S, m.answer, multi))} → ${esc(m.guess.key === 'none' ? 'no guess' : L.placeName(S, m.guess, multi && m.guess.country !== m.answer.country))}</button></td>
          <td class="ms-num" data-label="Rounds">${fmt(m.n)} of ${fmt(m.of)}</td><td class="ms-num" data-label="Share">${pct(m.rate)}</td><td class="ms-num" data-label="Points lost">${fmt(m.pointsLost)}</td></tr>`).join('')}</tbody></table>`
        : `<p class="ms-empty-line">No mix-ups with 2 or more rounds here yet.</p>`;
    }
    function openDrill(next, scroll = true) {
      st.drill = next; st.drillLimit = DRILL_ROWS;
      renderDrill(); drawMap();
      const box = part('drill');
      if (box && scroll) box.scrollIntoView({block: 'nearest', behavior: 'smooth'});
      if (box && scroll) box.querySelector('[data-act="drill-close"]')?.focus({preventScroll: true});
    }
    function renderDrill() {
      const box = part('drill');
      if (!box) return;
      const d = st.drill;
      if (!d) { box.innerHTML = ''; return; }
      let near = null;
      if (d.spot) {
        near = S.nearby(view, d.spot);
        d.ids = near ? near.rounds.map(x => x.id) : [];
        d.radiusKm = near?.radiusKm || 0;
        d.title = d.ids.length ? `Your ${L.plural(d.ids.length, 'round')} nearest this spot` : 'No rounds near this spot';
        d.note = d.ids.length ? `within ${fmt(Math.ceil(d.radiusKm))} km of ${d.spot.lat.toFixed(2)}, ${d.spot.lng.toFixed(2)}` : `None of the chosen rounds is within ${fmt(st.dataset.thresholds.nearbyMaxKm)} km.`;
      }
      const rounds = d.ids.map(id => st.byId.get(id)).filter(Boolean).sort((a, b) => (b.at || 0) - (a.at || 0));
      const lv = near ? null : S.levels(view.rounds, st.dataset.thresholds);
      const m = rounds.length ? (near ? near.measures : S.measure(rounds, {levels: lv})) : null;
      const regionLevel = near ? near.level === 'region' : rounds.length && S.placeOf(rounds[0], lv).level === 'region';
      const wrong = m ? m.wrongAnswers.filter(w => w.guess.key !== 'none').slice(0, 3) : [];
      const facts = m ? [
        `${regionLevel ? 'Right region' : 'Right country'} ${pct(regionLevel ? m.rightRegionRate : m.rightCountryRate)}`,
        `${fmt(m.meanLost)} lost per round${m.expectedLost != null ? ` (usual ${fmt(m.expectedLost)})` : ''}`,
        wrong.length ? `guessed instead: ${wrong.map(w => `${esc(w.guess.label)} ${fmt(w.n)}`).join(', ')}` : ''
      ].filter(Boolean) : [];
      box.innerHTML = `<section class="ms-card ms-drill" aria-labelledby="${uid}-drill" tabindex="-1">
        <div class="ms-card-head"><div><h3 id="${uid}-drill">${esc(d.title)}</h3>${d.note ? `<p class="ms-sub">${esc(d.note)}</p>` : ''}</div>
          <button type="button" class="ms-icon-btn" data-act="drill-close" aria-label="Close this list">${ICONS.close}</button></div>
        ${facts.length ? `<p class="ms-facts">${facts.map(f => `<span>${f}</span>`).join('')}</p>` : ''}
        ${rounds.length ? roundsTable(rounds.slice(0, st.drillLimit), true) : ''}
        ${rounds.length > st.drillLimit ? `<div class="ms-actions"><button type="button" class="ms-btn ms-btn-small" data-act="drill-more">Show more (${fmt(rounds.length - st.drillLimit)} left)</button></div>` : ''}
      </section>`;
    }

    // Rounds
    function roundsTable(rounds, compact) {
      const multi = new Set(rounds.map(r => r.country)).size > 1;
      const place = (cc, region) => region && !multi ? esc(region) : `${region ? `${esc(region)}, ` : ''}${esc(S.countryName(cc) || '–')}`;
      return `<div class="ms-table-wrap"><table class="ms-table ms-rounds-table ms-cards-sm"><thead><tr>
        <th scope="col">Played</th>${compact ? '' : '<th scope="col">Mode</th>'}<th scope="col">Map</th><th scope="col">Answer</th><th scope="col">Your guess</th>
        <th scope="col" class="ms-num">Off by</th><th scope="col" class="ms-num">Score</th><th scope="col"><span class="ms-sr">Location</span></th></tr></thead><tbody>
        ${rounds.map(r => {
          const url = L.streetViewUrl(r.lat, r.lng);
          const wrong = r.rightCountry === false ? ' ms-wrong' : r.rightRegion === false ? ' ms-wrong-region' : '';
          return `<tr>
            <td data-label="Played" class="ms-nowrap">${esc(L.date(r.at))}</td>
            ${compact ? '' : `<td data-label="Mode">${esc(L.modeLabel(r.mode))}</td>`}
            <td data-label="Map" class="ms-map-name">${esc(r.mapName || '–')}</td>
            <td data-label="Answer">${place(r.country, r.region)}</td>
            <td data-label="Your guess" class="${wrong}">${r.noGuess ? '<span class="ms-muted">no guess</span>' : r.guessCountry ? place(r.guessCountry, r.guessRegion) : '<span class="ms-muted">at sea</span>'}</td>
            <td data-label="Off by" class="ms-num ms-nowrap">${esc(L.distance(r.distance))}</td>
            <td data-label="Score" class="ms-num"><span class="ms-score" style="--ms-s:${(r.score / 5000).toFixed(3)}">${fmt(r.score)}</span>${r.mode === 'duel' && r.row.damage ? `<small class="${r.row.damage < 0 ? 'ms-worse-text' : 'ms-better-text'}">${signed(r.row.damage)} vs opp.</small>` : ''}</td>
            <td data-label="Location">${url ? `<a class="ms-sv" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Street View${ICONS.out}<span class="ms-sr"> (opens in a new tab)</span></a>` : ''}</td>
          </tr>`;
        }).join('')}</tbody></table></div>`;
    }
    function renderRounds() {
      const s = st.rounds, modes = L.choices(st.dataset.rounds).modes;
      part('panel').innerHTML = `
        <div class="ms-head"><div><h2>Rounds</h2><p class="ms-sub" data-part="rd-count"></p></div>
          <div class="ms-actions ms-export"><button type="button" class="ms-btn ms-btn-small" data-act="export" data-value="json">${ICONS.down}Export JSON</button><button type="button" class="ms-btn ms-btn-small" data-act="export" data-value="csv">${ICONS.down}Export CSV</button></div></div>
        <div class="ms-toolbar">
          <label class="ms-search">${ICONS.search}<span class="ms-sr">Search rounds</span><input type="search" class="ms-input" data-part="rd-search" placeholder="Search country, region, map… or Queensland > Victoria" title="Search by country, region, map or date. Use > for a mix-up: Queensland > New South Wales" value="${esc(s.query)}" autocomplete="off" spellcheck="false"></label>
          <label><span>Mode</span><select class="ms-select" data-rounds="mode"><option value="all">All modes</option>${modes.map(m => `<option value="${esc(m.key)}">${esc(m.label)}</option>`).join('')}</select></label>
          <label><span>Sort</span><select class="ms-select" data-rounds="sort"><option value="at:desc">Newest first</option><option value="at:asc">Oldest first</option><option value="score:asc">Lowest score</option><option value="score:desc">Highest score</option><option value="distance:desc">Furthest off</option></select></label>
        </div>
        <div data-part="rd-chip"></div>
        <div data-part="rd-results" aria-live="polite" aria-busy="false"></div>`;
      el.querySelector('[data-rounds="mode"]').value = s.mode;
      el.querySelector('[data-rounds="sort"]').value = `${s.sort}:${s.dir}`;
      updateRounds();
    }
    function chosenRounds() {
      const s = st.rounds;
      let rounds = st.dataset.rounds;
      if (s.ids) { const ids = new Set(s.ids); rounds = rounds.filter(r => ids.has(r.id)); }
      if (s.mode !== 'all') rounds = rounds.filter(r => r.mode === s.mode);
      rounds = L.search(rounds, s.query, S.countryName);
      return L.sortRounds(rounds, s.sort, s.dir);
    }
    function updateRounds() {
      const s = st.rounds, rounds = chosenRounds(), total = st.dataset.rounds.length;
      part('rd-count').textContent = rounds.length === total ? `${L.plural(total, 'round')}` : `${fmt(rounds.length)} of ${L.plural(total, 'round')} match`;
      part('rd-chip').innerHTML = s.ids ? `<p class="ms-chip">Showing ${esc(s.idsLabel)} <button type="button" class="ms-chip-x" data-act="clear-ids" aria-label="Show all rounds">${ICONS.close}</button></p>` : '';
      for (const b of el.querySelectorAll('[data-act="export"]')) b.lastChild.textContent = `Export ${b.dataset.value.toUpperCase()}${rounds.length === total ? '' : ` (${fmt(rounds.length)})`}`;
      const shown = rounds.slice(0, s.limit);
      part('rd-results').innerHTML = rounds.length ? roundsTable(shown, false) +
        `<div class="ms-actions ms-more"><span class="ms-muted">Showing ${fmt(shown.length)} of ${fmt(rounds.length)}</span>${rounds.length > shown.length ? `<button type="button" class="ms-btn ms-btn-small" data-act="rounds-more">Show ${fmt(Math.min(ROUND_ROWS, rounds.length - shown.length))} more</button>` : ''}</div>`
        : `<div class="ms-empty"><p>No rounds match${s.query ? ` “${esc(s.query)}”` : ''}.</p>${s.query || s.ids || s.mode !== 'all' ? '<button type="button" class="ms-btn ms-btn-small" data-act="reset-rounds">Clear search and filters</button>' : ''}</div>`;
    }
    function download(kind) {
      const rows = chosenRounds().map(r => r.row);
      const text = kind === 'csv' ? L.toCSV(rows) : L.toJSON(rows);
      const blob = new Blob([kind === 'csv' ? '﻿' + text : text], {type: kind === 'csv' ? 'text/csv;charset=utf-8' : 'application/json'});
      const url = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = url; a.download = L.exportName(kind); a.rel = 'noopener';
      el.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast(`Exported ${L.plural(rows.length, 'round')} as ${kind.toUpperCase()}.`);
    }

    // Settings
    function renderSettings() {
      const t = st.dataset ? st.dataset.thresholds : S.THRESHOLDS;
      part('panel').innerHTML = `
        <div class="ms-head"><div><h2>Settings</h2><p class="ms-sub">Your data and how the numbers work</p></div></div>
        <section class="ms-card" aria-labelledby="${uid}-data"><h3 id="${uid}-data">Your data</h3>
          <p>${st.stored ? `${L.plural(st.stored, 'round')} saved in this browser.` : 'No rounds of yours are saved in this browser.'}${st.sample ? ' You are looking at sample data, which is never saved.' : ''}</p>
          <p class="ms-muted">Rounds are kept only in this browser's storage. Nothing is uploaded, and no account details (name, id, email) are kept.</p>
          ${host.load ? `<div class="ms-actions"><button type="button" class="ms-btn" data-act="load">${st.stored ? 'Load new games' : 'Load my history'}</button></div>` : ''}
        </section>
        <section class="ms-card ms-danger" aria-labelledby="${uid}-del"><h3 id="${uid}-del">Delete my data</h3>
          <p>Removes every saved round from this browser. Export first if you want a copy. This cannot be undone.</p>
          <div class="ms-actions" data-part="delete">${st.confirmDelete
            ? `<span class="ms-confirm" role="alert">Delete ${st.stored ? L.plural(st.stored, 'round') : 'all saved data'} for good?</span><button type="button" class="ms-btn ms-btn-danger" data-act="delete-yes">Yes, delete</button><button type="button" class="ms-btn" data-act="delete-no">Cancel</button>`
            : `<button type="button" class="ms-btn ms-btn-danger-outline" data-act="delete" ${st.stored || st.sample ? '' : 'disabled'}>Delete my data</button>`}</div>
        </section>
        <section class="ms-card" aria-labelledby="${uid}-how"><h3 id="${uid}-how">How the numbers work</h3>
          <dl class="ms-defs">
            <div><dt>Your usual</dt><dd>Your own average points lost in the same mode, type of map (world, one country) and time limit. With fewer than ${fmt(t.baselineMinRounds)} rounds in that group, it widens step by step.</dd></div>
            <div><dt>Against usual</dt><dd>Points lost per round minus your usual for those rounds. Negative is better than usual.</dd></div>
            <div><dt>Places</dt><dd>Countries, or regions for a country with ${fmt(t.regionLevelMinRounds)}+ rounds in the chosen set. A place is listed from ${fmt(t.placeMinRounds)} rounds.</dd></div>
            <div><dt>Findings</dt><dd>Shown when a place costs at least ${fmt(t.placeMinExcess)} points per round more than usual, clearly beyond chance, or a mix-up happens ${fmt(t.mixupMinRounds)}+ times. Every finding lists its round count and opens the rounds behind it.</dd></div>
            <div><dt>Missed Duel rounds</dt><dd>When GeoGuessr has no guess or score from you for a Duel round, that round is left out, so your Duel averages can look a little better than your games did. Classic rounds you missed count as 0 points.</dd></div>
            <div><dt>Short time limits</dt><dd>${fmt(t.rushedSeconds)} seconds or less per round.</dd></div>
          </dl>
          <p class="ms-muted">Meridian Stats shows evidence from your own rounds. It does not tell you what to study.</p>
        </section>`;
    }

    // ---- Small parts ------------------------------------------------------
    function segmented(name, items, value, label) {
      return `<div class="ms-seg" role="group" aria-label="${esc(label)}">${items.map(i => `<button type="button" class="ms-seg-btn" data-act="${name}" data-value="${esc(i.key)}" aria-pressed="${i.key === value}">${esc(i.label)}</button>`).join('')}</div>`;
    }
    function toast(text) {
      const t = part('toast');
      if (!t) return;
      t.textContent = text; t.classList.add('ms-show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => t.classList.remove('ms-show'), 3200);
    }
    // Re-render and put keyboard focus back on the same control.
    function keepFocus(fn) {
      const active = el.getRootNode().activeElement;
      const key = active && el.contains(active) && active.dataset.act ? `[data-act="${active.dataset.act}"][data-value="${active.dataset.value}"]` : null;
      fn();
      if (key) el.querySelector(key)?.focus();
    }

    // ---- Events -----------------------------------------------------------
    async function onClick(event) {
      const t = event.target.closest('[data-act]');
      if (!t || !el.contains(t) || t.disabled) return;
      const v = t.dataset.value;
      switch (t.dataset.act) {
        case 'tab': switchTab(v, false); break;
        case 'close': host.close && host.close(); break;
        case 'load': startLoad(); break;
        case 'stop-load': await finishLoad(); break;
        case 'sample': {
          if (st.busy) return;
          st.busy = true; t.setAttribute('aria-busy', 'true'); t.textContent = 'Opening sample…';
          try {
            const rows = await host.sample();
            if (destroyed || st.screen !== 'welcome') return;
            setRows(rows, true); go('dashboard', 'overview'); part('main').focus({preventScroll: true});
          }
          catch (error) { if (destroyed) return; toast(`Couldn't open the sample: ${error.message || error}`); t.textContent = 'Try with sample data'; }
          finally { st.busy = false; }
          break;
        }
        case 'exit-sample': {
          const rows = await readStored();
          if (destroyed || !st.sample || st.screen !== 'dashboard') return;
          if (rows.length) { setRows(rows, false); go('dashboard', 'overview'); } else { setRows([], false); go('welcome'); }
          break;
        }
        case 'ov-mode': st.overview.mode = v; keepFocus(renderOverview); break;
        case 'ov-metric': st.overview.metric = v; keepFocus(() => { for (const b of el.querySelectorAll('[data-act="ov-metric"]')) b.setAttribute('aria-pressed', String(b.dataset.value === v)); renderTrend(st.trendData); }); break;
        case 'place': {
          const [kind, i] = v.split(':'), p = st.bw[kind === 'weak' ? 'weakest' : 'best'][Number(i)];
          if (!p) return;
          st.rounds = {...st.rounds, ids: p.ids, idsLabel: `${L.placeName(S, p.place)} · ${L.plural(p.n, 'round')}${st.overview.mode !== 'all' ? ` · ${L.modeLabel(st.overview.mode)}` : ''}`, query: '', mode: 'all', limit: ROUND_ROWS};
          switchTab('rounds', true);
          break;
        }
        case 'mk-style':
          st.mistakes.style = v;
          for (const b of el.querySelectorAll('[data-act="mk-style"]')) b.setAttribute('aria-pressed', String(b.dataset.value === v));
          renderLegend(); drawMap();
          break;
        case 'finding': {
          const f = st.found[Number(v)];
          if (!f) return;
          const multi = multiCountry();
          const title = f.kind === 'place' ? `${L.placeName(S, f.place, multi)}: all ${L.plural(f.n, 'round')}`
            : `${L.placeName(S, f.answer, multi)} guessed as ${f.guess.key === 'none' ? 'no guess' : L.placeName(S, f.guess, multi && f.guess.country !== f.answer.country)}`;
          openDrill({title, note: f.splitSummary || '', ids: f.ids || []});
          break;
        }
        case 'mk-place': {
          const p = st.mkPlaces[Number(v)];
          if (p) openDrill({title: `${L.placeName(S, p.place, multiCountry())}: all ${L.plural(p.n, 'round')}`, ids: p.ids});
          break;
        }
        case 'mk-mix': {
          const m = st.mkMix[Number(v)];
          if (m) openDrill({title: `${L.placeName(S, m.answer, multiCountry())} guessed as ${m.guess.key === 'none' ? 'no guess' : L.placeName(S, m.guess, multiCountry() && m.guess.country !== m.answer.country)}`, ids: m.ids});
          break;
        }
        case 'drill-close': st.drill = null; map && map.resetCursor(); renderDrill(); drawMap(); $('.ms-map')?.focus({preventScroll: true}); break;
        case 'drill-more': st.drillLimit += DRILL_ROWS; renderDrill(); break;
        case 'rounds-more': st.rounds.limit += ROUND_ROWS; updateRounds(); el.querySelector('[data-act="rounds-more"]')?.focus(); break;
        case 'clear-ids': st.rounds.ids = null; updateRounds(); part('rd-search')?.focus(); break;
        case 'reset-rounds':
          st.rounds = {...st.rounds, query: '', ids: null, mode: 'all', limit: ROUND_ROWS};
          renderRounds(); part('rd-search')?.focus();
          break;
        case 'export': download(v); break;
        case 'delete': st.confirmDelete = true; renderSettings(); el.querySelector('[data-act="delete-no"]')?.focus(); break;
        case 'delete-no': st.confirmDelete = false; renderSettings(); el.querySelector('[data-act="delete"]')?.focus(); break;
        case 'delete-yes': {
          t.disabled = true;
          try {
            await host.clear();
            if (destroyed) return;
            st.stored = 0; st.confirmDelete = false;
            setRows([], false);
            go('welcome');
            toast('Your data was deleted from this browser.');
          } catch (error) { t.disabled = false; toast(`Couldn't delete: ${error.message || error}`); }
          break;
        }
      }
    }
    function onChange(event) {
      const t = event.target;
      if (t.dataset.filter) {
        st.mistakes[t.dataset.filter] = t.value;
        if (t.dataset.filter === 'mode') fillMistakeFilters();
        if (!(st.drill && st.drill.spot)) st.drill = null;
        updateMistakes();
      } else if (t.dataset.rounds === 'mode') { st.rounds.mode = t.value; st.rounds.limit = ROUND_ROWS; updateRounds(); }
      else if (t.dataset.rounds === 'sort') { const [k, d] = t.value.split(':'); st.rounds.sort = k; st.rounds.dir = d; updateRounds(); }
    }
    function onInput(event) {
      if (event.target.dataset.part !== 'rd-search') return;
      st.rounds.query = event.target.value;
      st.rounds.limit = ROUND_ROWS;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(updateRounds, 140);
    }
    function onKeydown(event) {
      const t = event.target;
      if (t.getAttribute && t.getAttribute('role') === 'tab') {
        const i = TABS.findIndex(x => x.key === t.dataset.value);
        const next = {ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: TABS.length - 1}[event.key];
        if (next == null) return;
        event.preventDefault();
        switchTab(TABS[(next + TABS.length) % TABS.length].key, true);
      } else if (event.key === 'Escape' && st.drill && el.contains(t) && t.closest('.ms-drill, .ms-map')) {
        st.drill = null; renderDrill(); drawMap(); $('.ms-map')?.focus({preventScroll: true});
      }
    }
    function onResize() {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { if (st.screen === 'dashboard' && st.tab === 'overview' && st.trendData) renderTrend(st.trendData); }, 150);
    }
    el.addEventListener('click', onClick);
    el.addEventListener('change', onChange);
    el.addEventListener('input', onInput);
    el.addEventListener('keydown', onKeydown);
    root.addEventListener && root.addEventListener('resize', onResize);
    start();

    return {
      async refresh() {
        if (st.sample) return;
        const rows = await readStored();
        if (destroyed) return;
        if (rows.length) { setRows(rows, false); go('dashboard'); } else if (st.screen === 'dashboard') { setRows([], false); go('welcome'); }
      },
      unmount() {
        destroyed = true;
        clearTimeout(finishTimer);
        if (st.loader) { try { st.loader.cancel(); } catch { /* already stopped */ } }
        clearTimeout(searchTimer); clearTimeout(toastTimer); clearTimeout(resizeTimer); clearInterval(countdown);
        if (map) map.destroy();
        el.removeEventListener('click', onClick);
        el.removeEventListener('change', onChange);
        el.removeEventListener('input', onInput);
        el.removeEventListener('keydown', onKeydown);
        root.removeEventListener && root.removeEventListener('resize', onResize);
        el.remove();
      }
    };
  }

  const api = {mount};
  (root.MeridianStats = root.MeridianStats || {}).app = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

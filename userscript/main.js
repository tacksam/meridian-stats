(function (root) {
  'use strict';
  // The userscript shell: a small Meridian button on GeoGuessr pages that are
  // not a game, and a full-screen overlay (in a Shadow DOM) that mounts the
  // app with a real host. Nothing here runs during a round: the button is
  // hidden on game routes, and opening one closes the overlay and aborts any
  // history loading.

  const MS = (root.MeridianStats = root.MeridianStats || {});
  // Build-time constants (scripts/build.js); defaults for tests and stubs.
  const OWNER = typeof REPO_OWNER !== 'undefined' ? REPO_OWNER : 'tacksam';
  const TAG = typeof DATA_TAG !== 'undefined' ? DATA_TAG : 'main';
  const DATA_BASE = `https://cdn.jsdelivr.net/gh/${OWNER}/meridian-stats@${TAG}/`;
  const BOUNDARY_NAMES = ['countries', 'regions'];
  const POLL_MS = 500;

  // ---- Routes -------------------------------------------------------------

  // Match whole segments, including localized and nested mode routes.
  const GAME_SEGMENTS = ['game', 'challenge', 'duels', 'team-duels', 'battle-royale', 'live-challenge',
    'party', 'multiplayer', 'competitive-streak', 'streak', 'streaks', 'bullseye', 'quiz',
    'play', 'daily-challenge', 'country-streak', 'map-streak', 'singleplayer', 'competitive', 'team-duel', 'duel',
    'classic', 'explorer', 'city-streaks', 'quickplay', 'challenge-game'];
  const GAME_ROUTE = new RegExp(`(?:^|/)(?:${GAME_SEGMENTS.join('|')})(?:[/?#]|$)`, 'i');
  // Belt and braces for routes we do not know: a guess map or a panorama on
  // the page means a round is on.
  const GAME_DOM = '[data-qa="guess-map"], [class*="guess-map_"], [data-qa="panorama"], [class*="game-layout_"]';

  function isGameRoute(pathname) {
    const path = String(pathname || '/').split(/[?#]/, 1)[0];
    try { return GAME_ROUTE.test(decodeURIComponent(path)); }
    catch { return true; }
  }
  function inGame(win = root) {
    if (isGameRoute(win.location && win.location.pathname)) return true;
    try { return Boolean(win.document && win.document.querySelector && win.document.querySelector(GAME_DOM)); }
    catch { return false; }
  }

  // ---- Boundaries (from jsDelivr, cached in the store) ----

  // The script runs in the page (@grant none), the same in every browser and
  // manager, so public files come with a plain cross-origin fetch: no cookies,
  // no redirects. It answers like GM_xmlhttpRequest (onload/onerror/ontimeout).
  function fetchXhr(fetchFn) {
    return req => {
      const ctrl = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, req.timeout || 60000);
      Promise.resolve().then(() => fetchFn(req.url, {method: 'GET', credentials: 'omit', redirect: 'error', signal: ctrl.signal}))
        .then(async res => { const text = await res.text(); clearTimeout(timer); req.onload({status: res.status, responseText: text}); })
        .catch(() => { clearTimeout(timer); if (timedOut) req.ontimeout?.(); else if (!ctrl.signal.aborted) req.onerror?.(); });
      return {abort: () => { clearTimeout(timer); ctrl.abort(); }};
    };
  }

  async function gmGetJson(url, xhr, signal, cache) {
    signal.throwIfAborted();
    let handle, cancel;
    return new Promise((resolve, reject) => {
      cancel = () => { reject(signal.reason); handle?.abort?.(); };
      signal.addEventListener('abort', cancel, {once: true});
      if (typeof xhr !== 'function') { reject(new Error('No way to download files')); return; }
      handle = xhr({method: 'GET', anonymous: true, redirect: 'error', url, responseType: 'text', timeout: 60000,
        onload: res => {
          if (signal.aborted) return;
          if (res.status < 200 || res.status >= 300) { reject(new Error(`HTTP ${res.status} for ${url}`)); return; }
          try {
            const data = JSON.parse(res.responseText);
            resolve(cache ? cache(res.responseText).then(() => data) : data);
          } catch (e) { reject(new Error(`Bad JSON from ${url}`)); }
        },
        onerror: () => reject(new Error(`Network error for ${url}`)),
        ontimeout: () => reject(new Error(`Timed out: ${url}`))});
    }).finally(() => signal.removeEventListener('abort', cancel));
  }

  // ---- Host -------------------------------------------------------------

  // deps: {MS, fetch, xhr, onClose}. Everything else is read from MS lazily,
  // so the shell works with stubs before the real modules are bundled.
  function createHost(deps) {
    const ms = deps.MS, loads = new Set(), memo = new Map();
    const win = deps.win || root;
    let storeP = null, resolver = null, downloads = new AbortController();

    function guard(signal) {
      if (inGame(win)) cancelAll();
      signal.throwIfAborted();
    }

    const store = () => (storeP ||= Promise.resolve().then(() => {
      if (!ms.store || typeof ms.store.open !== 'function') throw new Error('Storage module is missing from this build');
      return ms.store.open();
    }));

    function boundaries(name) {
      if (!BOUNDARY_NAMES.includes(name)) return Promise.reject(new Error(`Unknown boundaries: ${name}`));
      const {signal} = downloads;
      if (!memo.has(name)) {
        const key = `boundaries:${name}@${TAG}`;
        const p = store().then(async s => {
          guard(signal);
          const cached = await s.getState(key);
          guard(signal);
          // Keep the wire text, avoiding structured clones of millions of coordinates.
          if (typeof cached === 'string') return JSON.parse(cached);
          if (cached && typeof cached === 'object') return cached;
          return gmGetJson(`${DATA_BASE}data/${name}.geojson`, deps.xhr, signal, async raw => {
            guard(signal);
            try { await s.setState(key, raw); } catch { /* Optional cache: keep using the in-memory copy. */ }
            guard(signal);
          });
        });
        memo.set(name, p);
        p.catch(() => { if (memo.get(name) === p) memo.delete(name); }); // retry next time
      }
      return memo.get(name);
    }

    function getResolver() {
      if (!resolver) {
        if (!ms.resolver || typeof ms.resolver.create !== 'function') throw new Error('Resolver module is missing from this build');
        resolver = ms.resolver.create({load: boundaries});
      }
      return resolver;
    }

    function load({onProgress} = {}) {
      for (const active of loads) if (!active.signal.aborted) return active;
      const ctrl = new AbortController(), report = p => { if (!ctrl.signal.aborted && onProgress) onProgress(p); };
      const job = {signal: ctrl.signal, cancel: () => ctrl.abort()};
      loads.add(job);
      if (downloads.signal.aborted || inGame(win)) ctrl.abort();
      const request = async (url, init = {}) => {
        guard(ctrl.signal);
        return deps.fetch(url, {...init, credentials: 'include', redirect: 'error', signal: ctrl.signal});
      };
      Promise.resolve().then(async () => {
        if (ctrl.signal.aborted) return;
        if (!ms.history || typeof ms.history.run !== 'function') throw new Error('History module is missing from this build');
        const s = await store(), r = getResolver();
        const run = () => {
          guard(ctrl.signal);
          const resolve = (point, reported) => { guard(ctrl.signal); return r.resolve(point, reported); };
          return ms.history.run({request, store: s, resolve, report, signal: ctrl.signal});
        };
        // One importer per origin, including quick reopen and multiple tabs.
        return win.navigator?.locks ? win.navigator.locks.request('meridian-stats-history', {signal: ctrl.signal}, run) : run();
      }).catch(err => {
        if (ctrl.signal.aborted) return;
        report({phase: 'error', gamesFound: 0, gamesChecked: 0, roundsAdded: 0, skipped: 0, failed: 0, retryAfter: null,
          error: String(err && err.message || err)});
      }).finally(() => loads.delete(job));
      return job;
    }

    return {
      rows: () => store().then(s => s.allRows()),
      load,
      sample: async () => {
        guard(downloads.signal);
        return gmGetJson(`${DATA_BASE}demo/sample-rounds.json`, deps.xhr, downloads.signal);
      },
      boundaries,
      clear: async () => {
        cancelAll();
        downloads = new AbortController();
        memo.clear(); resolver = null;
        await (await store()).clear();
      },
      close: () => deps.onClose && deps.onClose(),
      cancelAll
    };
    function cancelAll() { downloads.abort(); for (const job of [...loads]) job.cancel(); loads.clear(); }
  }

  // ---- DOM: button and overlay -------------------------------------------

  const SHELL_CSS = `
:host { all: initial; }
.ms-launch { position: fixed; left: 16px; bottom: 16px; z-index: 2147483000; font: 600 13px/1 system-ui, sans-serif;
  padding: 8px 12px; border-radius: 999px; border: 1px solid rgba(255,255,255,.25); background: #1d1b3a; color: #fff;
  cursor: pointer; box-shadow: 0 2px 8px rgba(0,0,0,.35); }
.ms-launch:hover { background: #2c2960; }
.ms-overlay { position: fixed; inset: 0; z-index: 2147483001; overflow: auto; background: #10101c; color: #eee; }
.ms-shell-close { position: fixed; top: 12px; right: 16px; z-index: 2147483002; font: 600 20px/1 system-ui, sans-serif;
  width: 36px; height: 36px; border-radius: 50%; border: 0; background: rgba(255,255,255,.12); color: #fff; cursor: pointer; }
.ms-shell-missing { font: 15px/1.5 system-ui, sans-serif; padding: 48px; }
`;

  function createShell(win = root, options = {}) {
    const doc = win.document, ms = options.MS || MS;
    let button = null, overlay = null, mounted = null, host = null, timer = null, observer = null, stopped = false;
    const restore = [];

    function makeHost() {
      return createHost({MS: ms, win, fetch: options.fetch || ((...a) => win.fetch(...a)),
        xhr: options.xhr || (typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : fetchXhr((...a) => win.fetch(...a))), onClose: close});
    }

    function showButton() {
      if (button) return;
      button = doc.createElement('div');
      button.setAttribute('id', 'meridian-stats-launcher');
      const shadow = button.attachShadow({mode: 'open'}), style = doc.createElement('style'), b = doc.createElement('button');
      style.textContent = SHELL_CSS;
      b.className = 'ms-launch';
      b.setAttribute('type', 'button');
      b.setAttribute('title', 'Meridian Stats: your GeoGuessr history');
      b.textContent = 'Meridian';
      b.addEventListener('click', open);
      shadow.appendChild(style); shadow.appendChild(b);
      (doc.body || doc.documentElement).appendChild(button);
    }
    function hideButton() { if (button) { button.remove(); button = null; } }

    function open() {
      if (stopped || overlay || inGame(win)) return false;
      hideButton();
      host = makeHost();
      overlay = doc.createElement('div');
      overlay.setAttribute('id', 'meridian-stats-overlay');
      const shadow = overlay.attachShadow({mode: 'open'});
      const style = doc.createElement('style');
      style.textContent = SHELL_CSS + '\n' + (typeof ms.css === 'string' ? ms.css : '');
      const frame = doc.createElement('div'), mount = doc.createElement('div'), x = doc.createElement('button');
      frame.className = 'ms-overlay';
      frame.setAttribute('role', 'dialog'); frame.setAttribute('aria-modal', 'true'); frame.setAttribute('aria-label', 'Meridian Stats');
      mount.className = 'ms-mount';
      x.className = 'ms-shell-close'; x.setAttribute('type', 'button'); x.setAttribute('aria-label', 'Close'); x.textContent = '×';
      x.addEventListener('click', close);
      frame.appendChild(mount); shadow.appendChild(style); shadow.appendChild(frame); shadow.appendChild(x);
      (doc.body || doc.documentElement).appendChild(overlay);
      if (ms.app && typeof ms.app.mount === 'function') {
        try { mounted = ms.app.mount(mount, host); }
        catch (err) { mount.textContent = `Meridian Stats could not start: ${err && err.message || err}`; }
      } else {
        const p = doc.createElement('p');
        p.className = 'ms-shell-missing';
        p.textContent = 'Meridian Stats: the app is not included in this build.';
        mount.appendChild(p);
      }
      return true;
    }

    function close() {
      if (!overlay) return false;
      if (host) host.cancelAll();
      try { if (mounted && mounted.unmount) mounted.unmount(); } catch { /* the page must close anyway */ }
      overlay.remove();
      overlay = null; mounted = null; host = null;
      check();
      return true;
    }

    // Called on every navigation and on a slow poll: in a game, close and hide.
    function check() {
      if (stopped) return;
      if (inGame(win)) { close(); hideButton(); }
      else if (!overlay) showButton();
    }

    function onKey(e) {
      if (overlay && (e.key === 'Escape' || e.key === 'Esc')) { e.stopPropagation(); close(); }
    }

    function watchNavigation() {
      const h = win.history;
      for (const name of ['pushState', 'replaceState']) {
        const orig = h && h[name];
        if (typeof orig !== 'function' || orig.__meridian) continue;
        const wrapped = function (...args) { const out = orig.apply(this, args); check(); return out; };
        wrapped.__meridian = true;
        try {
          h[name] = wrapped;
          restore.push(() => { if (h[name] === wrapped) h[name] = orig; });
        } catch { /* the poll below still catches it */ }
      }
      win.addEventListener('popstate', check);
      win.navigation?.addEventListener('currententrychange', check);
      if (win.MutationObserver) {
        observer = new win.MutationObserver(() => { if (button || overlay) check(); });
        observer.observe(doc.documentElement, {subtree: true, childList: true, attributeFilter: ['class', 'data-qa']});
      }
      // Sandboxed userscript managers may not see the page's own pushState,
      // and some rounds have routes we do not know: a cheap poll of the path
      // and the page keeps the rule anyway.
      timer = win.setInterval(check, POLL_MS);
    }

    function start() {
      stopped = false;
      doc.addEventListener('keydown', onKey, true);
      watchNavigation();
      check();
    }
    function stop() {
      stopped = true;
      observer?.disconnect();
      for (const undo of restore.splice(0)) undo();
      close(); hideButton();
      doc.removeEventListener('keydown', onKey, true);
      win.removeEventListener('popstate', check);
      win.navigation?.removeEventListener('currententrychange', check);
      if (timer) win.clearInterval(timer);
    }

    return {start, stop, open, close, check, isOpen: () => Boolean(overlay), hasButton: () => Boolean(button),
      host: () => host, mounted: () => mounted};
  }

  const api = {isGameRoute, inGame, createHost, createShell, fetchXhr, GAME_SEGMENTS, DATA_BASE};
  MS.shell = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  // Start only in a page (the header's @noframes keeps it to the top frame),
  // not in Node.
  if (root.document && root.location && root.history && !MS.shellStarted) {
    MS.shellStarted = true;
    MS.shellInstance = createShell(root);
    MS.shellInstance.start();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);

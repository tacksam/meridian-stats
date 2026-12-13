(function (root) {
  'use strict';
  // Loads the player's game history from GeoGuessr into the store.
  //
  //   1. profile  GET /api/v3/profiles: the viewer's id, kept in memory only (it picks the
  //               player's own guesses in Duels).
  //   2. feed     GET /api/v4/feed/private, newest first, 50 entries a page. The list of games
  //               is saved after every page, so a closed tab continues where reading stopped,
  //               and later runs read only the pages with new games at the top.
  //   3. games    each listed game not done yet: its rows are added (add-only) and a finished
  //               game is marked done so it is never requested again.
  //
  // Polite by design: one request at a time with `paceMs` between requests; HTTP 429 stops
  // the run and returns `retryAfter`; the next run will not send anything before that time.
  // The caller aborts `signal` when a game page opens, and the run pauses.
  //
  // Progress: {phase, gamesFound, gamesChecked, roundsAdded, skipped, failed, retryAfter, error}
  //   gamesChecked  games handled so far, including those done in earlier runs
  //   skipped       rounds dropped by the row rules, plus games GeoGuessr no longer serves
  //   failed        games that could not be read this time (tried again next run)
  //   retryAfter    ms since 1970 before which GeoGuessr should not be asked again; 0 if none

  const SITE = 'https://www.geoguessr.com';
  const GAME_SERVER = 'https://game-server.geoguessr.com';
  const ID = /^[A-Za-z0-9_-]{6,64}$/;
  const PAGE_SIZE = 50;
  const MAX_FEED_PAGES = 1000;
  const DEFAULT_RETRY_MS = 60000;
  const STATE = {feed: 'history.feed', done: 'history.done', retryAfter: 'history.retryAfter'};
  const SIGN_IN = 'Sign in to GeoGuessr in this browser, then try again.';

  const rowsApi = () => root.MeridianStats?.rows ||
    (typeof require === 'function' ? require('./rows.js') : null);

  function parse(value) {
    if (typeof value !== 'string') return value;
    try { return JSON.parse(value); } catch { return null; }
  }

  // The games a feed page lists, in feed order: [{kind, id}]. Grouped entries (type 7) carry
  // their activities as an array payload, sometimes as a JSON string. Other modes are ignored.
  function feedGames(entries) {
    const out = [];
    const seen = new Set();
    const add = (kind, id) => {
      if (!ID.test(id ?? '') || seen.has(`${kind}:${id}`)) return;
      seen.add(`${kind}:${id}`);
      out.push({kind, id});
    };
    const visit = (entry, depth) => {
      if (!entry || typeof entry !== 'object' || depth > 3) return;
      const payload = parse(entry.payload);
      if (Array.isArray(payload)) { for (const inner of payload) visit(inner, depth + 1); return; }
      if (!payload || typeof payload !== 'object') return;
      const type = Number(entry.type);
      if (type === 1 && payload.gameMode === 'Standard') add('classic', payload.gameToken);
      else if (type === 2 && (payload.gameMode === undefined || payload.gameMode === 'Standard')) add('challenge', payload.challengeToken);
      else if ((type === 6 || type === 9 || type === 11) && payload.gameMode === 'Duels') add('duel', payload.gameId);
    };
    for (const entry of Array.isArray(entries) ? entries : []) visit(entry, 0);
    return out;
  }

  // Retry-After as seconds or an HTTP date → ms since 1970.
  function retryAt(header, nowMs) {
    const value = typeof header === 'string' ? header.trim() : '';
    if (/^\d+$/.test(value)) return nowMs + Number(value) * 1000;
    const at = value ? Date.parse(value) : NaN;
    return Number.isFinite(at) ? Math.max(nowMs, at) : nowMs + DEFAULT_RETRY_MS;
  }

  function defaultWait(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
      function onAbort() { clearTimeout(timer); reject(signal.reason); }
      signal?.addEventListener('abort', onAbort, {once: true});
    });
  }

  class Stop extends Error {
    constructor(phase, message, retryAfter = 0) { super(message); this.phase = phase; this.retryAfter = retryAfter; }
  }

  function gameUrl({kind, id}) {
    const safe = encodeURIComponent(id);
    if (kind === 'classic') return `${SITE}/api/v3/games/${safe}`;
    if (kind === 'challenge') return `${SITE}/api/v3/challenges/${safe}/game`;
    return `${GAME_SERVER}/api/duels/${safe}`;
  }

  async function run({request, store, resolve, report, signal, paceMs = 400, now = Date.now, wait = defaultWait} = {}) {
    const R = rowsApi();
    const progress = {phase: 'profile', gamesFound: 0, gamesChecked: 0, roundsAdded: 0, skipped: 0, failed: 0, retryAfter: 0, error: ''};
    const emit = () => { if (typeof report === 'function') report({...progress}); };
    const finish = phase => { progress.phase = phase; emit(); return {...progress}; };
    const checkAbort = () => { if (signal?.aborted) throw new Stop('paused', ''); };

    let sent = false;
    async function get(url) {
      checkAbort();
      if (sent) await wait(paceMs, signal);
      checkAbort();
      sent = true;
      const response = await request(url, {method: 'GET', credentials: 'include', headers: {Accept: 'application/json'}, signal});
      if (response.status === 429) {
        const at = retryAt(response.headers?.get?.('Retry-After'), now());
        await store.setState(STATE.retryAfter, at);
        throw new Stop('paused', 'GeoGuessr asked to slow down. Loading will continue later.', at);
      }
      if (response.status === 401) throw new Stop('error', SIGN_IN);
      return response;
    }
    async function json(response) {
      try { return await response.json(); } catch { return null; }
    }

    try {
      const cooldown = Number(await store.getState(STATE.retryAfter)) || 0;
      if (cooldown > now()) { progress.retryAfter = cooldown; return finish('paused'); }
      emit();

      // 1. Who is signed in.
      const profile = await get(`${SITE}/api/v3/profiles`);
      if (!profile.ok) throw new Stop('error', `Could not read your GeoGuessr profile (HTTP ${profile.status}).`);
      const me = await json(profile);
      const viewerId = me?.user?.id ?? me?.user?.userId ?? me?.id ?? me?.userId;
      if (typeof viewerId !== 'string' || !viewerId) throw new Stop('error', SIGN_IN);

      // 2. The feed.
      progress.phase = 'feed';
      emit();
      const saved = await store.getState(STATE.feed) || {};
      const known = Array.isArray(saved.games) ? saved.games.filter(g => g && typeof g.kind === 'string' && ID.test(g.id ?? '')) : [];
      const seen = new Set(known.map(g => `${g.kind}:${g.id}`));
      const before = new Set(seen);
      progress.gamesFound = known.length;

      async function page(token) {
        const query = `count=${PAGE_SIZE}${token ? `&paginationToken=${encodeURIComponent(token)}` : ''}`;
        const response = await get(`${SITE}/api/v4/feed/private?${query}`);
        if (!response.ok) throw new Stop('error', `GeoGuessr's activity feed returned HTTP ${response.status}.`);
        const body = await json(response);
        if (!body || typeof body !== 'object') throw new Stop('error', 'GeoGuessr\'s activity feed could not be read.');
        const entries = Array.isArray(body.entries) ? body.entries : [];
        const next = typeof body.paginationToken === 'string' && entries.length ? body.paginationToken : '';
        return {games: feedGames(entries), next};
      }

      // New games at the top, read until a page reaches a game listed before. They are saved
      // only once that point is reached, so an interrupted read is simply read again.
      let games = known;
      if (known.length) {
        const fresh = [];
        let token = '';
        for (let n = 0; n < MAX_FEED_PAGES; n++) {
          const {games: listed, next} = await page(token);
          let reached = false;
          for (const game of listed) {
            const key = `${game.kind}:${game.id}`;
            if (before.has(key)) reached = true;
            else if (!seen.has(key)) { seen.add(key); fresh.push(game); }
          }
          progress.gamesFound = known.length + fresh.length;
          emit();
          if (reached || !next) break;
          token = next;
        }
        games = [...fresh, ...known];
        await store.setState(STATE.feed, {games, token: saved.token || '', complete: saved.complete === true});
      }

      // The rest of a first read, from where it stopped. Saved after every page.
      if (saved.complete !== true) {
        let token = known.length ? saved.token || '' : '';
        for (let n = 0; n < MAX_FEED_PAGES; n++) {
          const {games: listed, next} = await page(token);
          for (const game of listed) {
            const key = `${game.kind}:${game.id}`;
            if (!seen.has(key)) { seen.add(key); games.push(game); }
          }
          token = next;
          await store.setState(STATE.feed, {games, token, complete: !token});
          progress.gamesFound = games.length;
          emit();
          if (!token) break;
        }
      }
      progress.gamesFound = games.length;

      // 3. The games, newest first.
      progress.phase = 'games';
      const done = {...(await store.getState(STATE.done) || {})};
      progress.gamesChecked = games.filter(g => done[`${g.kind}:${g.id}`]).length;
      emit();
      for (const game of games) {
        const key = `${game.kind}:${game.id}`;
        if (done[key]) continue;
        const response = await get(gameUrl(game));
        let finished = false;
        if ([403, 404, 410].includes(response.status)) {
          progress.skipped++;
          finished = true;
        } else if (!response.ok) {
          progress.failed++;
          progress.error = progress.error || `GeoGuessr returned HTTP ${response.status} for a game.`;
        } else {
          try {
            const body = await json(response);
            const onDrop = () => { progress.skipped++; };
            let rows;
            if (game.kind === 'duel') {
              if (body?.gameId !== game.id) throw new Error('GeoGuessr returned a different Duel.');
              rows = await R.duelRows(body, viewerId, {resolve, onDrop});
              finished = String(body.status).toLowerCase() === 'finished';
            } else {
              if (!body || !ID.test(body.token ?? '') || (game.kind === 'classic' && body.token !== game.id))
                throw new Error('GeoGuessr returned a different game.');
              rows = await R.classicRows(body, {kind: game.kind, challengeId: game.kind === 'challenge' ? game.id : null, resolve, onDrop});
              finished = String(body.state).toLowerCase() === 'finished';
            }
            const good = rows.filter(R.valid);
            progress.skipped += rows.length - good.length;
            progress.roundsAdded += await store.addRows(good);
          } catch (error) {
            checkAbort();
            progress.failed++;
            progress.error = progress.error || error.message;
          }
        }
        if (finished) {
          done[key] = true;
          await store.setState(STATE.done, done);
        }
        progress.gamesChecked++;
        emit();
      }
      return finish('done');
    } catch (error) {
      if (signal?.aborted) { progress.error = ''; return finish('paused'); }
      if (error instanceof Stop) {
        if (error.retryAfter) progress.retryAfter = error.retryAfter;
        progress.error = error.message;
        return finish(error.phase);
      }
      progress.error = error?.message || String(error);
      return finish('error');
    }
  }

  const api = {run, feedGames, retryAt, STATE};
  (root.MeridianStats = root.MeridianStats || {}).history = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

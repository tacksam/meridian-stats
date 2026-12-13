(function (root) {
  'use strict';
  // Pure helpers for the app: formatting, filters, search, time buckets,
  // export and progress text. No DOM, so Node tests can load this file.
  // Every number shown is computed by MeridianStatsCore; this file only
  // chooses which rounds to ask about and how to write the answer.

  const DAY = 864e5;
  const MAX = 5000;
  const num = v => typeof v === 'number' && Number.isFinite(v);

  // ---- Formatting ---------------------------------------------------------

  const ESC = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'};
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ESC[c]);
  const fmt = v => num(v) ? Math.round(v).toLocaleString('en-US') : '–';
  const pct = v => num(v) ? `${Math.round(v * 100)}%` : '–';
  // A signed whole number with a real minus sign: +412, −1,020, 0.
  const signed = v => !num(v) ? '–' : Math.round(v) === 0 ? '0' : (v > 0 ? '+' : '−') + fmt(Math.abs(v));
  // Metres to a short distance: 850 m, 12.4 km, 1,234 km.
  function distance(m) {
    if (!num(m)) return '–';
    if (m < 1000) return `${Math.round(m)} m`;
    const k = m / 1000;
    return k < 100 ? `${k.toFixed(1)} km` : `${fmt(k)} km`;
  }
  const plural = (n, one, many = one + 's') => `${fmt(n)} ${n === 1 ? one : many}`;
  const sep = s => s.replace('Sept', 'Sep'); // en-GB writes "Sept"; every other month has three letters
  // Dates are written day-month-year with a short month, so they read the same everywhere.
  const dayFormat = new Intl.DateTimeFormat('en-GB', {day: 'numeric', month: 'short', year: 'numeric'});
  function date(ms, opts) {
    if (!num(ms) || Math.abs(ms) > 8640000000000000) return '–';
    if (!opts) return sep(dayFormat.format(ms));
    return sep(new Date(ms).toLocaleDateString('en-GB', {day: 'numeric', month: 'short', year: 'numeric', ...opts}));
  }
  function duration(ms) {
    if (!num(ms) || ms < 0) return '–';
    const s = Math.round(ms / 1000);
    return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
  }
  const capitalize = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
  // Street View at the answer: the contract's location link.
  function streetViewUrl(lat, lng) {
    if (!num(lat) || !num(lng)) return null;
    return `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat.toFixed(6)},${lng.toFixed(6)}`;
  }
  const modeLabel = m => m === 'duel' ? 'Duels' : m === 'streak' ? 'Streak' : 'Singleplayer';

  // ---- Filters ------------------------------------------------------------

  const PERIODS = [
    {value: 'all', label: 'All time'},
    {value: '365', label: 'Last 12 months'},
    {value: '90', label: 'Last 90 days'},
    {value: '30', label: 'Last 30 days'}
  ];
  const PACES = [
    {value: 'any', label: 'Any time limit'},
    {value: 'normal', label: 'Longer or no limit'},
    {value: 'rushed', label: '15 s or less'}
  ];
  // Filter state ({mode, maps, pace, period}) to a stats-core select() filter.
  // maps: 'all', 'family:<family key>' or 'map:<map key>'.
  function filterFor(state = {}, now = Date.now()) {
    const f = {};
    if (state.mode && state.mode !== 'all') f.mode = state.mode;
    if (state.maps && state.maps !== 'all') {
      const i = state.maps.indexOf(':'), kind = state.maps.slice(0, i), value = state.maps.slice(i + 1);
      if (kind === 'family') f.family = value;
      else if (kind === 'map') f.mapKey = value;
    }
    if (state.pace && state.pace !== 'any') f.pace = state.pace;
    if (state.period && state.period !== 'all' && Number(state.period) > 0) f.since = now - Number(state.period) * DAY;
    return f;
  }
  // The modes, map families and maps present in prepared rounds, biggest first.
  function choices(rounds, mode) {
    const modes = new Map(), families = new Map(), maps = new Map();
    for (const r of rounds) {
      modes.set(r.mode, (modes.get(r.mode) || 0) + 1);
      if (mode && mode !== 'all' && r.mode !== mode) continue;
      if (r.family !== 'unknown') {
        const f = families.get(r.family) || {key: r.family, label: r.familyLabel, n: 0};
        f.n++; families.set(r.family, f);
      }
      if (r.mapKey) {
        const m = maps.get(r.mapKey) || {key: r.mapKey, label: r.mapName || r.mapKey, family: r.family, n: 0};
        m.n++; maps.set(r.mapKey, m);
      }
    }
    const order = (a, b) => b.n - a.n || String(a.label).localeCompare(String(b.label));
    return {
      modes: [...modes].map(([key, n]) => ({key, label: modeLabel(key), n})).sort(order),
      families: [...families.values()].sort(order),
      maps: [...maps.values()].sort(order)
    };
  }

  // ---- Search -------------------------------------------------------------

  const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  // Text a round can be found by: places, guesses, map, mode, date and id.
  function searchText(r, countryName = c => c) {
    return fold([
      r.country, countryName(r.country), r.region, r.guessCountry, countryName(r.guessCountry), r.guessRegion,
      r.mapName, modeLabel(r.mode), r.noGuess ? 'no guess' : '', r.at ? date(r.at) : '', r.id
    ].filter(Boolean).join(' | '));
  }
  // Every word must match somewhere. "→" or ">" splits answer and guess:
  // "queensland > new south wales" finds that mix-up.
  // Prepared rounds are immutable for the life of a dataset.
  const searchCache = new WeakMap();
  const identity = c => c;
  function search(rounds, query, countryName = identity) {
    const q = fold(query).trim();
    if (!q) return rounds;
    const arrow = q.split(/\s*(?:→|->|>)\s*/);
    if (arrow.length === 2 && arrow[0] && arrow[1]) {
      const [a, g] = arrow.map(s => s.split(/\s+/));
      return rounds.filter(r => {
        const answer = fold([r.country, countryName(r.country), r.region].join(' '));
        const guess = fold(r.noGuess ? 'no guess' : [r.guessCountry, countryName(r.guessCountry), r.guessRegion].join(' '));
        return a.every(w => answer.includes(w)) && g.every(w => guess.includes(w));
      });
    }
    const words = q.split(/\s+/);
    return rounds.filter(r => {
      let entry = searchCache.get(r);
      if (entry?.countryName !== countryName) {
        entry = {countryName, text: searchText(r, countryName)};
        searchCache.set(r, entry);
      }
      return words.every(w => entry.text.includes(w));
    });
  }
  // Sort prepared rounds by a column; ties go newest first.
  function sortRounds(rounds, key = 'at', dir = 'desc') {
    const val = r => key === 'score' ? r.score : key === 'distance' ? (r.distance ?? (dir === 'asc' ? Infinity : -Infinity)) : (r.at ?? 0);
    const s = dir === 'asc' ? 1 : -1;
    return [...rounds].sort((a, b) => (val(a) - val(b)) * s || (b.at ?? 0) - (a.at ?? 0));
  }

  // ---- Time buckets for the trend ---------------------------------------

  // Months for spans over about four months, weeks (from Monday, UTC) below that.
  function timeBuckets(from, to) {
    if (!num(from) || !num(to) || to < from || Math.abs(from) > 8640000000000000 || Math.abs(to) > 8640000000000000) return [];
    const out = [];
    if (to - from > 120 * DAY) {
      const d = new Date(from);
      let y = d.getUTCFullYear(), m = d.getUTCMonth();
      for (;;) {
        const start = Date.UTC(y, m, 1), end = Date.UTC(y, m + 1, 1);
        if (!num(start) || start > to) break;
        out.push({start, end, label: sep(new Date(start).toLocaleDateString('en-GB', {month: 'short', year: 'numeric', timeZone: 'UTC'})),
          short: sep(new Date(start).toLocaleDateString('en-GB', {month: 'short', timeZone: 'UTC'}))});
        if (++m > 11) { m = 0; y++; }
      }
    } else {
      const d = new Date(from), day = (d.getUTCDay() + 6) % 7;
      let start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
      while (start <= to) {
        const label = sep(new Date(start).toLocaleDateString('en-GB', {day: 'numeric', month: 'short', timeZone: 'UTC'}));
        out.push({start, end: start + 7 * DAY, label: `Week of ${label}`, short: label});
        start += 7 * DAY;
      }
    }
    return out;
  }
  // Trend points: per bucket, the core's measures for the rounds in it.
  function trend(S, dataset) {
    const at = dataset.rounds.map(r => r.at).filter(num);
    if (!at.length) return [];
    return timeBuckets(Math.min(...at), Math.max(...at)).map(b => {
      const m = S.measure(S.select(dataset, {since: b.start, until: b.end}).rounds);
      return {...b, n: m.n, meanScore: m.n ? MAX - m.meanLost : null, rightCountryRate: m.rightCountryRate};
    });
  }

  // ---- Overview -----------------------------------------------------------

  // Places with enough rounds, sorted against the player's own usual:
  // weakest lose the most points above usual, best the most below.
  function bestAndWeakest(S, dataset, {min, limit = 5} = {}) {
    const minRounds = min ?? dataset.thresholds?.placeMinRounds ?? 10;
    const places = S.places(dataset).filter(p => p.n >= minRounds && num(p.excessPerRound));
    const weakest = places.filter(p => p.excessPerRound > 0).sort((a, b) => b.excessPerRound - a.excessPerRound).slice(0, limit);
    const best = places.filter(p => p.excessPerRound < 0).sort((a, b) => a.excessPerRound - b.excessPerRound).slice(0, limit);
    return {best, weakest, considered: places.length};
  }
  function placeName(S, place, withCountry = true) {
    if (!place) return '';
    return place.region && withCountry ? `${place.label}, ${S.countryName(place.country)}` : place.label;
  }

  // ---- Export -------------------------------------------------------------

  // Field order of docs/data-format.md; anything else follows, sorted.
  const FIELDS = ['schema', 'id', 'gameId', 'roundNumber', 'kind', 'mode', 'mapId', 'mapName', 'rules',
    'actualCoordinates', 'guessedCoordinates', 'actualCode', 'guessedCode', 'actualRegion', 'guessedRegion',
    'distance', 'score', 'scoreObserved', 'noGuess', 'playedAt', 'timeSpentMs', 'panoramaId', 'heading', 'pitch', 'zoom',
    'challengeId', 'damage', 'opponent', 'source'];
  // Also protect exports from unexpected account fields on older or imported rows.
  const privateField = /^(?:(?:account|user|player|viewer|opponent|team)(?:id|name|nick|nickname)?|nick(?:name)?|email|avatar)$/i;
  const exportField = (key, value) => (key !== 'opponent' && privateField.test(key)) ? undefined : value;
  // One level of objects or more, flattened with dots: actualCoordinates.lat.
  function flatten(value, prefix = '', out = {}) {
    for (const [k, v] of Object.entries(value || {})) {
      if (exportField(k, v) === undefined) continue;
      const key = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out);
      else out[key] = v;
    }
    return out;
  }
  function csvColumns(flat) {
    const seen = new Set();
    for (const f of flat) for (const k of Object.keys(f)) seen.add(k);
    // A null object (guessedCoordinates: null) leaves its dotted columns empty rather than adding its own.
    for (const k of [...seen]) if ([...seen].some(o => o.startsWith(k + '.'))) seen.delete(k);
    const rank = k => { const i = FIELDS.indexOf(k.split('.')[0]); return i < 0 ? FIELDS.length : i; };
    return [...seen].sort((a, b) => rank(a) - rank(b) || (rank(a) === FIELDS.length ? a.localeCompare(b) : 0));
  }
  // A CSV cell: quoted when needed; text that a spreadsheet would run as a
  // formula (=, +, -, @ at the start) gets a leading apostrophe.
  function csvCell(v) {
    if (v == null) return '';
    if (Array.isArray(v)) v = JSON.stringify(v, exportField);
    let s = typeof v === 'string' ? v : String(v);
    if (typeof v === 'string') {
      if (/^[\s\x00-\x1f\u200b]*[=+\-@＝＋－＠\t\r\n]/.test(s)) s = `'${s}`;
    }
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }
  function toCSV(rows) {
    const flat = (rows || []).map(r => flatten(r));
    const columns = flat.length ? csvColumns(flat) : FIELDS.filter(f => !['rules', 'actualCoordinates', 'guessedCoordinates', 'opponent'].includes(f));
    const lines = [columns.map(csvCell).join(',')];
    for (const f of flat) lines.push(columns.map(c => csvCell(f[c])).join(','));
    return lines.join('\r\n') + '\r\n';
  }
  // Unicode escapes round-trip as the original text, even for closing script tags.
  const toJSON = rows => JSON.stringify(rows || [], exportField, 2)
    .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026') + '\n';
  function exportName(ext, now = Date.now()) {
    return `meridian-stats-${new Date(now).toISOString().slice(0, 10)}.${ext}`;
  }

  // ---- Loading progress ---------------------------------------------------

  // Progress (from history.run) to plain words and a bar fraction (null = still counting).
  function progressText(p, now = Date.now()) {
    if (!p) return {title: 'Starting…', detail: '', fraction: null, state: 'busy'};
    const found = p.gamesFound || 0, checked = p.gamesChecked || 0;
    const counts = `${plural(checked, 'game')} of ${fmt(found)} read · ${plural(p.roundsAdded || 0, 'new round')}` +
      (p.skipped ? ` · ${fmt(p.skipped)} skipped` : '') + (p.failed ? ` · ${fmt(p.failed)} failed` : '');
    switch (p.phase) {
      case 'profile': return {title: 'Checking that you are signed in…', detail: '', fraction: null, state: 'busy'};
      case 'feed': return {title: 'Finding your games…', detail: `${plural(found, 'game')} found so far`, fraction: null, state: 'busy'};
      case 'games': return {title: 'Reading your games…', detail: counts, fraction: found ? Math.min(1, checked / found) : null, state: 'busy'};
      case 'done': return {title: p.roundsAdded ? `Done: ${plural(p.roundsAdded, 'new round')} added` : 'Done: you are up to date',
        detail: counts, fraction: 1, state: 'done'};
      case 'paused': {
        // retryAfter is a time (ms since 1970) from core/history.js; 0 or past means the
        // run was stopped by the player and can continue at once.
        const left = num(p.retryAfter) && p.retryAfter > 0 ? Math.ceil((p.retryAfter - now) / 1000) : 0;
        if (left <= 0) return {title: 'Paused', detail: `${counts}. Nothing read so far is lost; continue any time.`,
          fraction: found ? checked / found : null, state: 'stopped', retryAfter: 0};
        return {title: 'Paused: GeoGuessr asked us to slow down', detail: `${counts}. You can continue in ${left} s; nothing read so far is lost.`,
          fraction: found ? checked / found : null, state: 'paused', retryAfter: left};
      }
      case 'error': {
        const msg = String(p.error || 'Something went wrong');
        const signIn = /sign|401|auth/i.test(msg);
        return {title: signIn ? 'Please sign in to GeoGuessr' : 'Loading stopped',
          detail: signIn ? 'Sign in on geoguessr.com in this browser, then try again.' : msg, fraction: null, state: 'error'};
      }
      default: return {title: 'Working…', detail: counts, fraction: null, state: 'busy'};
    }
  }

  const api = {DAY, esc, fmt, pct, signed, distance, plural, date, duration, capitalize, streetViewUrl, modeLabel,
    PERIODS, PACES, filterFor, choices, fold, searchText, search, sortRounds, timeBuckets, trend,
    bestAndWeakest, placeName, FIELDS, flatten, csvCell, toCSV, toJSON, exportName, progressText};
  (root.MeridianStats = root.MeridianStats || {}).appLogic = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

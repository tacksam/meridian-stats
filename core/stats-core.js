(function (root) {
  'use strict';
  // Pure stats over Meridian's saved rounds: the context of a round, measures
  // per place, mix-ups ranked by points lost, the player's own baseline, Duel
  // rounds the opponent got right, and which splits change a finding. No DOM,
  // no chrome APIs. Every number carries its round count and round ids, so a
  // page can open the real rounds. The stats only show things: they never
  // say what to practise.

  // Every threshold in one place. Loose by default; a split is reported only
  // when both sides are big enough and the difference is large.
  const THRESHOLDS = {
    rushedSeconds: 15,          // a time limit at or under this is "rushed"
    mapCountryShare: 0.9,       // a map is single-country when this share of its rounds is in one country...
    mapCountryMinRounds: 5,     // ...and it has at least this many rounds
    regionLevelMinRounds: 100,  // a country is studied by region with this many rounds in the chosen set...
    regionLevelMinPerRegion: 15,//  ...and this many rounds per region on average
    baselineMinRounds: 30,      // a baseline cell needs this many rounds, else it widens
    placeMinRounds: 10,         // a place needs this many rounds to be a finding
    placeMinExcess: 250,        // and to lose this many points per round more than usual
    placeMinZ: 2,               // and that excess must be this many standard errors from zero
    mixupMinRounds: 3,          // a mix-up needs this many rounds to be a finding
    splitMinSide: 15,           // each side of a split needs this many rounds
    splitMinPoints: 400,        // a points split must differ by this many points per round
    splitMinRate: 0.08,         // a rate split must differ by this much (0.08 = 8 percentage points)
    splitMinZ: 2,               // and either must be this many standard errors apart
    recentDays: 30,             // "recent" = the last this many days
    findingsLimit: 12,
    maxFindingsPerPlace: 2,     // at most this many findings about the same answer place
    maxFindingsPerCountry: 6,   // and about places in the same country, so one big country cannot fill the list
    wrongAnswersShown: 3,
    nearbyRounds: 25,           // "rounds near here" = this many closest past rounds...
    nearbyMaxKm: 300,           // ...no further away than this
    nearMissKm: 150             // a wrong region or country guessed within this distance is a near miss (often just over a border).
                                // Not shown: a check that border near-misses aren't what drives a mix-up (on the real data they are rare).
  };
  // Training maps are told by name (LearnableMeta and its ALM maps).
  const TRAINING_NAMES = [/learnable/i, /^alm\b/i];
  const MAX = 5000, DAY = 864e5;

  const num = v => typeof v === 'number' && Number.isFinite(v);
  const code = v => typeof v === 'string' && /^[A-Za-z]{2}$/.test(v.trim()) ? v.trim().toUpperCase() : null;
  const str = v => typeof v === 'string' && v.trim() ? v.trim() : null;
  const sum = a => a.reduce((s, v) => s + v, 0);
  const mean = a => a.length ? sum(a) / a.length : null;
  function median(a) {
    if (!a.length) return null;
    const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function variance(a) {
    if (a.length < 2) return 0;
    const m = mean(a);
    return sum(a.map(v => (v - m) ** 2)) / (a.length - 1);
  }
  const rate = (hits, n) => n ? hits / n : null;
  const fmt = v => Math.round(v).toLocaleString('en-US');
  const pct = v => `${Math.round(v * 100)}%`;
  const signed = v => (v >= 0 ? '+' : '−') + fmt(Math.abs(v));

  let names = null;
  const countryNames = new Map();
  function countryName(cc) {
    if (!cc) return '';
    if (countryNames.has(cc)) return countryNames.get(cc);
    try {
      names ||= new Intl.DisplayNames(['en'], {type: 'region'});
      countryNames.set(cc, names.of(cc) || cc);
      return countryNames.get(cc);
    } catch { return cc; }
  }

  // ---- Context ----------------------------------------------------------

  const mapKey = row => str(row.mapId) || (str(row.mapName) ? `name:${str(row.mapName)}` : null);
  const isTraining = name => TRAINING_NAMES.some(re => re.test(name || ''));

  // Map family per map, detected from all rows: training by name, single-
  // country when most rounds of the map are in one country, otherwise world.
  function mapFamilies(rows, thresholds = {}) {
    const t = {...THRESHOLDS, ...thresholds}, maps = new Map();
    for (const row of rows || []) {
      const key = row && mapKey(row);
      if (!key) continue;
      const m = maps.get(key) || {n: 0, names: new Map(), countries: new Map()};
      m.n++;
      const name = str(row.mapName), cc = code(row.actualCode);
      if (name) m.names.set(name, (m.names.get(name) || 0) + 1);
      if (cc) m.countries.set(cc, (m.countries.get(cc) || 0) + 1);
      maps.set(key, m);
    }
    const out = new Map();
    for (const [key, m] of maps) {
      const name = [...m.names].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
      const [top, topN] = [...m.countries].sort((a, b) => b[1] - a[1])[0] || [null, 0];
      const placed = sum([...m.countries.values()]);
      let family;
      if (isTraining(name)) family = {kind: 'training', key: 'training', label: 'training maps'};
      else if (top && placed >= t.mapCountryMinRounds && topN / placed >= t.mapCountryShare)
        family = {kind: 'country', country: top, key: `country:${top}`, label: `${countryName(top)} maps`};
      else if (m.countries.size > 1) family = {kind: 'world', key: 'world', label: 'world maps'};
      else family = {kind: 'unknown', key: 'unknown', label: 'unknown maps'};
      out.set(key, {...family, mapKey: key, mapName: name, rounds: m.n});
    }
    return out;
  }

  function movementOf(rules) {
    if (!rules || typeof rules.forbidMoving !== 'boolean') return null;
    if (!rules.forbidMoving) return 'moving';
    return rules.forbidRotating && rules.forbidZooming ? 'NMPZ' : 'NM';
  }
  function paceOf(rules, t = THRESHOLDS) {
    const limit = rules && num(rules.timeLimit) ? rules.timeLimit : null;
    if (limit === null) return null;
    return limit > 0 && limit <= t.rushedSeconds ? 'rushed' : 'normal';
  }
  function modeOf(row) {
    return row.mode === 'duel' ? 'duel' : row.mode === 'streak' ? 'streak' : 'single';
  }
  const UNKNOWN_FAMILY = {kind: 'unknown', key: 'unknown', label: 'unknown maps'};
  function contextOf(row, families = new Map(), thresholds = {}) {
    const t = {...THRESHOLDS, ...thresholds}, key = mapKey(row || {});
    const family = (key && families.get(key)) || UNKNOWN_FAMILY;
    return {mode: modeOf(row || {}), movement: movementOf(row?.rules), pace: paceOf(row?.rules, t),
      timeLimit: num(row?.rules?.timeLimit) ? row.rules.timeLimit : null, family: family.key, familyKind: family.kind, familyLabel: family.label};
  }

  // ---- Prepared rounds and baselines ------------------------------------

  const BASELINE_KEYS = [r => `${r.mode}|${r.family}|${r.pace}`, r => `${r.mode}|${r.family}`, r => r.family, () => '*'];
  function baselineLabel(level, r) {
    const fam = r.familyLabel, pace = r.pace === 'rushed' ? ' at short time limits' : r.pace === 'normal' ? ' at longer time limits' : '';
    const mode = r.mode === 'duel' ? 'Duels on ' : '';
    return ['usual for ' + mode + fam + pace, 'usual for ' + mode + fam, 'usual for ' + fam, 'usual overall'][level];
  }
  function baselineTable(rounds) {
    const table = new Map();
    for (const r of rounds) for (const k of BASELINE_KEYS) {
      const key = k(r), cell = table.get(key) || {n: 0, lost: 0, right: 0, known: 0};
      cell.n++; cell.lost += r.lost;
      if (r.rightCountry !== null) { cell.known++; if (r.rightCountry) cell.right++; }
      table.set(key, cell);
    }
    return table;
  }
  // The player's own usual result for the round's context: same mode, map
  // family and pace; widened when that cell is too small.
  function baselineFor(round, table, thresholds = {}) {
    const t = {...THRESHOLDS, ...thresholds};
    for (let level = 0; level < BASELINE_KEYS.length; level++) {
      const key = BASELINE_KEYS[level](round), cell = table.get(key);
      if (cell && (cell.n >= t.baselineMinRounds || level === BASELINE_KEYS.length - 1))
        return {key, n: cell.n, meanLost: cell.lost / cell.n, rightCountryRate: rate(cell.right, cell.known), label: baselineLabel(level, round)};
    }
    return null;
  }

  function prepareRound(row, families, t) {
    const ctx = contextOf(row, families, t);
    const country = code(row.actualCode), guessCountry = row.noGuess === true ? null : code(row.guessedCode);
    const score = num(row.score) ? Math.max(0, Math.min(MAX, row.score)) : 0;
    const op = row.opponent && typeof row.opponent === 'object' ? row.opponent : null;
    const opCountry = op ? code(op.countryCode) : null;
    const rightCountry = guessCountry ? guessCountry === country : (row.noGuess === true ? false : null);
    const region = str(row.actualRegion), guessRegion = str(row.guessedRegion);
    const actual = point(row.actualCoordinates), guess = point(row.guessedCoordinates);
    // Capture also writes zero when neither a distance nor two pins were available.
    const distance = num(row.distance) && (row.distance > 0 || (row.distance === 0 && row.distanceSource === 'reported'))
      ? row.distance : actual && guess ? km(actual, guess) * 1000 : null;
    return {
      id: str(row.id) || (row.gameId && row.roundNumber != null ? `${row.gameId}_${row.roundNumber}` : null),
      row, at: num(row.playedAt) ? row.playedAt : num(row.timestamp) ? row.timestamp : null,
      ...ctx, mapKey: mapKey(row), mapName: str(row.mapName),
      country, region, guessCountry, guessRegion, noGuess: row.noGuess === true,
      score, lost: MAX - score, distance: row.noGuess === true ? null : distance,
      timeSpentMs: num(row.timeSpentMs) ? row.timeSpentMs : null,
      lat: actual?.lat ?? null, lng: actual?.lng ?? null,
      guessLat: guess?.lat ?? null, guessLng: guess?.lng ?? null,
      rightCountry, rightRegion: rightCountry === false ? false : rightCountry && region && guessRegion ? region === guessRegion : null,
      opponentCountry: opCountry, opponentRight: opCountry ? opCountry === country : null,
      // Gettable: the opponent got the country right and the player did not.
      gettable: ctx.mode === 'duel' && opCountry && rightCountry !== null ? opCountry === country && !rightCountry : null
    };
  }

  // Prepare all of the player's rows once: map families and baselines come
  // from every row; the returned dataset can then be narrowed with select().
  function prepare(rows, options = {}) {
    const t = {...THRESHOLDS, ...(options.thresholds || {})};
    const list = (rows || []).filter(r => r && typeof r === 'object' && code(r.actualCode) && num(r.score) && r.scoreObserved !== false);
    const families = mapFamilies(list, t);
    const rounds = list.map(r => prepareRound(r, families, t));
    const table = baselineTable(rounds);
    for (const r of rounds) { const b = baselineFor(r, table, t); r.expected = b.meanLost; r.baselineKey = b.key; r.baselineLabel = b.label; }
    const now = num(options.now) ? options.now : Date.now();
    return {rounds, all: rounds, families, baselines: table, thresholds: t, now};
  }

  // Narrow a dataset: {mode, family, familyKind, pace, movement, country, mapKey, since, until, ids, where}.
  function select(dataset, filter = {}) {
    const ids = filter.ids ? new Set(filter.ids) : null;
    const pick = (want, v) => want == null || (Array.isArray(want) ? want.includes(v) : want === v);
    const rounds = dataset.rounds.filter(r => pick(filter.mode, r.mode) && pick(filter.family, r.family) &&
      pick(filter.familyKind, r.familyKind) && pick(filter.pace, r.pace) && pick(filter.movement, r.movement) &&
      pick(filter.country, r.country) && pick(filter.mapKey, r.mapKey) &&
      (filter.since == null || (r.at != null && r.at >= filter.since)) && (filter.until == null || (r.at != null && r.at < filter.until)) &&
      (!ids || ids.has(r.id)) && (!filter.where || filter.where(r)));
    return {...dataset, rounds};
  }

  // ---- Places -----------------------------------------------------------

  // Region level for a country with enough rounds in the chosen set (and
  // enough per region); otherwise country level.
  function levels(rounds, thresholds = {}) {
    const t = {...THRESHOLDS, ...thresholds}, by = new Map();
    for (const r of rounds) {
      const c = by.get(r.country) || {n: 0, regions: new Set()};
      c.n++; if (r.region) c.regions.add(r.region);
      by.set(r.country, c);
    }
    const out = new Map();
    for (const [cc, c] of by) out.set(cc, c.n >= t.regionLevelMinRounds && c.regions.size > 1 &&
      c.n / c.regions.size >= t.regionLevelMinPerRegion ? 'region' : 'country');
    return out;
  }
  function placeOf(r, lv) {
    if (lv.get(r.country) === 'region' && r.region)
      return {key: `${r.country}/${r.region}`, label: r.region, country: r.country, region: r.region, level: 'region'};
    return {key: r.country, label: countryName(r.country), country: r.country, region: null, level: 'country'};
  }
  // What the player answered, at the same level as the place. null when the
  // guess could not be placed (a guess at sea with no country).
  function guessOf(r, lv) {
    if (!r.guessCountry) return r.noGuess ? {key: 'none', label: 'no guess', country: null, region: null} : null;
    if (r.guessCountry === r.country && lv.get(r.country) === 'region' && r.region) {
      if (!r.guessRegion) return null;
      return {key: `${r.guessCountry}/${r.guessRegion}`, label: r.guessRegion, country: r.guessCountry, region: r.guessRegion};
    }
    return {key: r.guessCountry, label: countryName(r.guessCountry), country: r.guessCountry, region: null};
  }

  // Measures for any set of rounds.
  // A wrong place guessed close to the answer: usually just over a border. Counted apart, never hidden.
  const isNearMiss = (r, m) => !r.noGuess && num(r.distance) && r.distance <= m;
  function measure(rounds, options = {}) {
    const lv = options.levels || levels(rounds, options.thresholds);
    const nearM = ({...THRESHOLDS, ...(options.thresholds || {})}).nearMissKm * 1000;
    const lost = rounds.map(r => r.lost), dist = rounds.map(r => r.distance).filter(num);
    const rc = rounds.filter(r => r.rightCountry !== null), rr = rounds.filter(r => r.rightRegion !== null);
    const excess = rounds.filter(r => num(r.expected)).map(r => r.lost - r.expected);
    const wrong = new Map();
    for (const r of rounds) {
      const p = placeOf(r, lv), g = guessOf(r, lv);
      if (!g || g.key === p.key) continue;
      const w = wrong.get(g.key) || {guess: g, n: 0, near: 0, pointsLost: 0, ids: []};
      w.n++; w.pointsLost += r.lost; w.ids.push(r.id);
      if (isNearMiss(r, nearM)) w.near++;
      wrong.set(g.key, w);
    }
    const duel = rounds.filter(r => r.gettable !== null);
    return {
      n: rounds.length, ids: rounds.map(r => r.id),
      rightCountryRate: rate(rc.filter(r => r.rightCountry).length, rc.length), rightCountryKnown: rc.length,
      rightRegionRate: rate(rr.filter(r => r.rightRegion).length, rr.length), rightRegionKnown: rr.length,
      meanLost: mean(lost), medianLost: median(lost), pointsLost: sum(lost), medianDistance: median(dist),
      expectedLost: excess.length ? mean(rounds.filter(r => num(r.expected)).map(r => r.expected)) : null,
      excessPerRound: excess.length ? mean(excess) : null, excess: sum(excess),
      excessSE: excess.length > 1 ? Math.sqrt(variance(excess) / excess.length) : null,
      wrongAnswers: [...wrong.values()].sort((a, b) => b.n - a.n || b.pointsLost - a.pointsLost),
      nearMisses: sum([...wrong.values()].map(w => w.near)),
      gettable: duel.length ? {n: duel.filter(r => r.gettable).length, known: duel.length, ids: duel.filter(r => r.gettable).map(r => r.id)} : null
    };
  }

  // Measures per place in the chosen rounds, most points lost first.
  function places(dataset, options = {}) {
    const rounds = dataset.rounds, lv = options.levels || levels(rounds, dataset.thresholds), by = new Map();
    for (const r of rounds) {
      const p = placeOf(r, lv), g = by.get(p.key) || {place: p, rounds: []};
      g.rounds.push(r); by.set(p.key, g);
    }
    return [...by.values()].map(g => ({place: g.place, ...measure(g.rounds, {levels: lv, thresholds: dataset.thresholds})}))
      .sort((a, b) => b.pointsLost - a.pointsLost);
  }

  // Mix-up pairs (answer -> guess), ranked by total points lost.
  function mixups(dataset, options = {}) {
    const rounds = dataset.rounds, lv = options.levels || levels(rounds, dataset.thresholds);
    const totals = new Map(), pairs = new Map();
    for (const r of rounds) {
      const p = placeOf(r, lv);
      totals.set(p.key, (totals.get(p.key) || 0) + 1);
      const g = guessOf(r, lv);
      if (!g || g.key === p.key) continue;
      const key = `${p.key}>${g.key}`, m = pairs.get(key) || {key, answer: p, guess: g, rounds: []};
      m.rounds.push(r); pairs.set(key, m);
    }
    return [...pairs.values()].map(m => {
      const duel = m.rounds.filter(r => r.gettable !== null), lost = m.rounds.map(r => r.lost);
      return {key: m.key, answer: m.answer, guess: m.guess, n: m.rounds.length, ids: m.rounds.map(r => r.id),
        of: totals.get(m.answer.key), rate: m.rounds.length / totals.get(m.answer.key),
        pointsLost: sum(lost), meanLost: mean(lost), medianLost: median(lost),
        nearMisses: m.rounds.filter(r => isNearMiss(r, (dataset.thresholds || THRESHOLDS).nearMissKm * 1000)).length,
        excess: sum(m.rounds.map(r => r.lost - (r.expected ?? 0))),
        medianDistance: median(m.rounds.map(r => r.distance).filter(num)),
        // A region mix-up can still be a correct country for both players.
        opponent: duel.length ? {n: duel.filter(r => r.opponentRight).length, known: duel.length} : null,
        gettable: duel.length ? {n: duel.filter(r => r.gettable).length, known: duel.length, rate: duel.filter(r => r.gettable).length / duel.length,
          ids: duel.filter(r => r.gettable).map(r => r.id)} : null};
    }).sort((a, b) => b.pointsLost - a.pointsLost || b.n - a.n);
  }

  // ---- Does a split matter ----------------------------------------------

  const DIMENSIONS = {
    pace: {label: 'Pace', of: r => r.pace, name: v => v === 'rushed' ? 'at short time limits' : 'at longer time limits'},
    family: {label: 'Map family', of: r => r.family, name: (v, rs) => 'on ' + (rs.find(r => r.family === v)?.familyLabel || v)},
    movement: {label: 'Movement', of: r => r.movement, name: v => v === 'moving' ? 'when moving' : `in ${v}`},
    recency: {label: 'When', of: (r, now, t) => r.at == null ? null : r.at >= now - t.recentDays * DAY ? 'recent' : 'older',
      name: (v, rs, t) => v === 'recent' ? `in the last ${t.recentDays} days` : `before the last ${t.recentDays} days`}
  };
  // metric: {kind: 'points', value: r => number} (mean per round) or
  // {kind: 'rate', hit: r => boolean} (share of rounds).
  function compare(a, b, metric) {
    if (metric.kind === 'rate') {
      const ha = a.filter(metric.hit).length, hb = b.filter(metric.hit).length, pa = ha / a.length, pb = hb / b.length;
      const p = (ha + hb) / (a.length + b.length), se = Math.sqrt(p * (1 - p) * (1 / a.length + 1 / b.length));
      return {a: pa, b: pb, diff: pa - pb, z: se ? (pa - pb) / se : 0, aHits: ha, bHits: hb};
    }
    const va = a.map(metric.value), vb = b.map(metric.value), ma = mean(va), mb = mean(vb);
    const se = Math.sqrt(variance(va) / va.length + variance(vb) / vb.length);
    return {a: ma, b: mb, diff: ma - mb, z: se ? (ma - mb) / se : 0};
  }
  // For each dimension, the largest "this value vs the rest" difference that
  // passes the thresholds. Splits that pass none are not reported.
  function splits(rounds, metric, options = {}) {
    const t = {...THRESHOLDS, ...(options.thresholds || {})}, now = num(options.now) ? options.now : Date.now();
    const dims = options.dimensions || Object.keys(DIMENSIONS), out = [];
    for (const dim of dims) {
      const d = DIMENSIONS[dim], groups = new Map();
      for (const r of rounds) {
        const v = d.of(r, now, t);
        if (v == null) continue;
        if (!groups.has(v)) groups.set(v, []);
        groups.get(v).push(r);
      }
      if (groups.size < 2) continue;
      const values = [...groups.keys()];
      let best = null;
      for (const v of values) {
        const a = groups.get(v), b = values.filter(x => x !== v).flatMap(x => groups.get(x));
        if (a.length < t.splitMinSide || b.length < t.splitMinSide) continue;
        const c = compare(a, b, metric);
        const big = metric.kind === 'rate' ? Math.abs(c.diff) >= t.splitMinRate : Math.abs(c.diff) >= t.splitMinPoints;
        if (!big || Math.abs(c.z) < t.splitMinZ) continue;
        // With two groups both orders give the same |z|: name the higher side first.
        const better = !best || Math.abs(c.z) > Math.abs(best.c.z) + 1e-9 || (Math.abs(Math.abs(c.z) - Math.abs(best.c.z)) <= 1e-9 && c.diff > 0);
        if (better) best = {v, a, b, c, rest: groups.size === 2 ? values.find(x => x !== v) : null};
      }
      if (!best) continue;
      const {v, a, b, c} = best, show = metric.kind === 'rate' ? pct : signed;
      const restName = best.rest != null ? d.name(best.rest, rounds, t) : 'elsewhere';
      const unit = metric.kind === 'rate' ? '' : ' per round';
      out.push({by: dim, value: v, label: d.name(v, rounds, t), rest: best.rest, restLabel: restName,
        inside: {n: a.length, value: c.a, ids: a.map(r => r.id)}, outside: {n: b.length, value: c.b, ids: b.map(r => r.id)},
        diff: c.diff, z: c.z,
        summary: `${d.label}: ${show(c.a)}${unit} ${d.name(v, rounds, t)} (${a.length} rounds) vs ${show(c.b)} ${restName} (${b.length})`});
    }
    return out.sort((x, y) => Math.abs(y.z) - Math.abs(x.z));
  }

  // ---- Findings ---------------------------------------------------------

  // The most useful findings for the chosen rounds: places that cost more
  // points than usual and the costliest mix-ups, ranked by points lost above
  // the player's own usual result, each with the splits that matter.
  function findings(dataset, options = {}) {
    const t = {...dataset.thresholds, ...(options.thresholds || {})}, now = num(options.now) ? options.now : dataset.now;
    const rounds = dataset.rounds, lv = levels(rounds, t);
    // Name the country after a region only when the rounds are not almost all in one country.
    const perCountry0 = new Map();
    for (const r of rounds) perCountry0.set(r.country, (perCountry0.get(r.country) || 0) + 1);
    const multiCountry = rounds.length > 0 && Math.max(0, ...perCountry0.values()) / rounds.length < t.mapCountryShare;
    const placeName = p => p.region && multiCountry ? `${p.label} (${countryName(p.country)})` : p.label;
    const candidates = [];

    const byPlace = new Map();
    for (const r of rounds) { const k = placeOf(r, lv).key; if (!byPlace.has(k)) byPlace.set(k, []); byPlace.get(k).push(r); }

    for (const p of places(dataset, {levels: lv})) {
      if (p.n < t.placeMinRounds || p.excessPerRound == null || p.excessPerRound < t.placeMinExcess) continue;
      if (!p.excessSE || p.excessPerRound / p.excessSE < t.placeMinZ) continue;
      const top = p.wrongAnswers[0];
      const right = p.place.level === 'region' && p.rightRegionRate != null ? `right region ${pct(p.rightRegionRate)}` :
        p.rightCountryRate != null ? `right country ${pct(p.rightCountryRate)}` : '';
      const usual = baselineSummary(byPlace.get(p.place.key));
      candidates.push({kind: 'place', key: `place:${p.place.key}`, answerKey: p.place.key, score: p.excess, place: p.place,
        n: p.n, ids: p.ids, pointsLost: p.pointsLost, excess: p.excess, perRound: p.meanLost, usualPerRound: p.expectedLost,
        measures: p, rounds: byPlace.get(p.place.key),
        summary: `${placeName(p.place)}: ${fmt(p.meanLost)} points lost per round vs ${fmt(p.expectedLost)} ${usual} (${p.n} rounds${right ? ', ' + right : ''})` +
          (top && top.n >= 2 ? `. Most often guessed as ${top.guess.label} (${top.n}).` : '.')});
    }
    for (const m of mixups(dataset, {levels: lv})) {
      if (m.n < t.mixupMinRounds || m.excess <= 0) continue;
      const g = m.guess.key === 'none' ? 'left without a guess' : `guessed as ${m.guess.region && multiCountry && m.guess.country !== m.answer.country ? placeName(m.guess) : m.guess.label}`;
      const opponent = m.opponent ? ` The opponent got the country right in ${m.opponent.n} of ${m.opponent.known}.` : '';
      candidates.push({kind: 'mixup', key: `mixup:${m.key}`, answerKey: m.answer.key, score: m.excess, answer: m.answer, guess: m.guess,
        n: m.n, ids: m.ids, of: m.of, rate: m.rate, pointsLost: m.pointsLost, excess: m.excess, perRound: m.meanLost,
        medianDistance: m.medianDistance, gettable: m.gettable, opponent: m.opponent, rounds: byPlace.get(m.answer.key), nearMisses: m.nearMisses,
        summary: `${placeName(m.answer)} ${g}: ${m.n} of ${m.of} rounds (${pct(m.rate)}), ${fmt(m.pointsLost)} points lost.${opponent}`});
    }

    candidates.sort((a, b) => b.score - a.score);
    // Two passes: the country cap only keeps room for other countries, so a
    // set of rounds from one country still gets a full list.
    const limit = options.limit || t.findingsLimit, perPlace = new Map(), perCountry = new Map(), chosen = [];
    for (const capCountry of [true, false]) for (const c of candidates) {
      if (chosen.length >= limit) break;
      if (chosen.includes(c)) continue;
      const k = perPlace.get(c.answerKey) || 0, cc = (c.place || c.answer).country, kc = perCountry.get(cc) || 0;
      if (k >= t.maxFindingsPerPlace || (capCountry && kc >= t.maxFindingsPerCountry)) continue;
      perPlace.set(c.answerKey, k + 1); perCountry.set(cc, kc + 1);
      chosen.push(c);
    }
    chosen.sort((a, b) => b.score - a.score);
    return chosen.map(c => {
      const metric = c.kind === 'place' ? {kind: 'points', value: r => r.lost - r.expected} : (() => {
        const answer = c.answer.key, guess = c.guess.key;
        return {kind: 'rate', hit: r => { const g = guessOf(r, lv); return Boolean(g) && g.key === guess && placeOf(r, lv).key === answer; }};
      })();
      const found = splits(c.rounds, metric, {thresholds: t, now});
      const {rounds: _drop, measures, ...rest} = c;
      return {...rest, ...(measures ? {measures: (({ids, ...m}) => m)(measures)} : {}), splits: found,
        splitSummary: found.length ? found.map(s => s.summary).join('; ') : ''};
    });
  }
  // ---- Nearby -----------------------------------------------------------

  // A place is a box drawn by people; a spot is where you actually were. The
  // k past rounds closest to a spot (within maxKm), with the same measures as
  // any set of rounds. exclude: a round id to leave out (the round itself).
  function point(p) {
    return p && num(p.lat) && num(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180 ? {lat: p.lat, lng: p.lng} : null;
  }
  function km(a, b) {
    if (!point(a) || !point(b)) return null;
    const rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function nearby(dataset, spot, options = {}) {
    const at = point(spot);
    if (!at) return null;
    const t = dataset.thresholds || THRESHOLDS;
    const k = Number.isInteger(options.k) ? Math.max(0, options.k) : t.nearbyRounds;
    const maxKm = num(options.maxKm) ? options.maxKm : t.nearbyMaxKm;
    const near = [];
    for (const r of dataset.rounds) {
      if (r.lat == null || r.id === options.exclude) continue;
      const d = km(at, r);
      if (d != null && d <= maxKm) near.push({r, d});
    }
    near.sort((a, b) => a.d - b.d);
    const chosen = near.slice(0, k), rounds = chosen.map(x => x.r);
    // Across borders or with missing regions, compare countries consistently
    // for both the hit rate and the list of wrong answers.
    const lv = options.levels || levels(options.exclude ? dataset.rounds.filter(r => r.id !== options.exclude) : dataset.rounds, t);
    const regional = rounds.length > 0 && lv.get(rounds[0].country) === 'region' &&
      rounds.every(r => r.region && r.country === rounds[0].country);
    return {n: rounds.length, level: regional ? 'region' : 'country', radiusKm: chosen.length ? chosen[chosen.length - 1].d : 0,
      rounds: chosen.map(x => ({id: x.r.id, km: x.d})),
      measures: measure(rounds, {levels: regional ? lv : new Map(), thresholds: t})};
  }

  // What the between-round panel shows for a round just played: your past
  // rounds near this spot and in the whole place (region or country), in the
  // same mode. Small and plain so it can be posted to the page.
  function roundInsight(dataset, row, options = {}) {
    const t = dataset.thresholds || THRESHOLDS;
    if (!row || !code(row.actualCode)) return null;
    const me = prepareRound(row, dataset.families, t), mode = me.mode;
    const pool = select(dataset, {mode, where: r => !me.id || r.id !== me.id});
    const lv = levels(pool.rounds, t), place = placeOf(me, lv);
    const brief = (m, level) => ({n: m.n,
      rightRate: level === 'region' ? m.rightRegionRate : m.rightCountryRate,
      meanLost: m.meanLost, expectedLost: m.expectedLost,
      wrong: m.wrongAnswers.filter(w => w.guess.key !== 'none').slice(0, t.wrongAnswersShown).map(w => ({label: w.guess.label, n: w.n, near: w.near})),
      nearMisses: m.nearMisses});
    const inPlace = pool.rounds.filter(r => r.country === me.country && (!place.region || r.region === place.region));
    const near = nearby(pool, row.actualCoordinates, {k: options.k, maxKm: options.maxKm, levels: lv});
    return {mode, level: place.level, place: {label: place.label, ...brief(measure(inPlace, {levels: place.region ? lv : new Map(), thresholds: t}), place.level)},
      near: near ? {level: near.level, ...brief(near.measures, near.level), radiusKm: Math.ceil(near.radiusKm)} : null,
      spot: point(row.actualCoordinates)};
  }

  function baselineSummary(rounds) {
    const labels = new Map();
    for (const r of rounds) labels.set(r.baselineLabel, (labels.get(r.baselineLabel) || 0) + 1);
    const sorted = [...labels].sort((a, b) => b[1] - a[1]);
    return sorted.length === 1 || sorted[0][1] / rounds.length >= 0.8 ? sorted[0][0] : 'usual for the same maps and pace';
  }

  const api = {THRESHOLDS, TRAINING_NAMES, DIMENSIONS, countryName, mapFamilies, movementOf, paceOf, modeOf, contextOf,
    baselineTable, baselineFor, prepare, select, levels, placeOf, guessOf, measure, places, mixups, splits, findings, nearby, km, roundInsight};
  root.MeridianStatsCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

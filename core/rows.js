(function (root) {
  'use strict';
  // Builds round rows (docs/data-format.md, schema 1) from GeoGuessr game payloads.
  //
  // One row is one round as the player played it. Nothing is invented: a value the
  // payload does not carry is null or "" as the format says. A round without its
  // answer coordinates, answer country or a numeric score is dropped; callers can
  // count drops through the optional `onDrop(reason)` callback.
  //
  // No account data is copied into a row: the viewer's id only picks their own
  // guesses in a Duel and is never stored.

  const SCHEMA = 1;
  const ID = /^[A-Za-z0-9_-]{6,64}$/;
  const CODE = /^[A-Z]{2}$/;
  const EARTH_M = 6371008.8;

  const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const finite = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
  const numeric = value => {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string' && value.trim() !== '') { const n = Number(value); return Number.isFinite(n) ? n : null; }
    return null;
  };
  const text = value => typeof value === 'string' && value.trim() ? value.trim() : null;
  const code = value => {
    const c = typeof value === 'string' ? value.trim().toUpperCase() : '';
    return CODE.test(c) ? c : '';
  };
  const validId = value => typeof value === 'string' && ID.test(value);

  // Milliseconds since 1970 from a number or an ISO string; null when unusable.
  function time(value) {
    const t = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
    return Number.isFinite(t) && t > 0 && t <= 8640000000000000 ? Math.round(t) : null;
  }

  // {lat, lng} from an object carrying lat/lng, or null when either is missing or out of range.
  function point(source) {
    if (!isObject(source)) return null;
    const lat = numeric(source.lat), lng = numeric(source.lng);
    if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return {lat, lng};
  }

  // Great-circle distance in metres.
  function metersBetween(a, b) {
    const rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  // Map and rules for a game. GeoGuessr puts them at the top level of classic games and
  // under `options` (Duels), sometimes `gameOptions`, with movement flags possibly under
  // `movementOptions`. The first place that has a value wins; missing rules are left out.
  function context(game) {
    const g = isObject(game) ? game : {};
    const layers = [g, g.options, g.gameOptions].filter(isObject);
    const places = [];
    for (const layer of layers) places.push(layer, layer.movementOptions);
    const sources = places.filter(isObject);
    const first = pick => { for (const s of sources) { const v = pick(s); if (v !== null && v !== undefined) return v; } return null; };

    const mapOf = s => isObject(s.map) ? s.map : null;
    let mapId = first(s => text(mapOf(s)?.slug) ?? text(mapOf(s)?.id) ?? text(typeof s.map === 'string' ? s.map : null) ?? text(s.mapId) ?? text(s.mapSlug));
    const gameIds = [g.token, g.gameId, g.id].filter(v => typeof v === 'string');
    if (mapId && gameIds.includes(mapId)) mapId = null; // never a game id
    const mapName = first(s => text(mapOf(s)?.name) ?? text(s.mapName));

    const rules = {};
    for (const key of ['forbidMoving', 'forbidRotating', 'forbidZooming']) {
      const value = first(s => typeof s[key] === 'boolean' ? s[key] : null);
      if (value !== null) rules[key] = value;
    }
    const limit = first(s => { const n = numeric(s.timeLimit); return n !== null && n >= 0 ? n : null; });
    if (limit !== null) rules.timeLimit = limit;
    return {mapId, mapName, rules: Object.keys(rules).length ? rules : null};
  }

  const key = row => `${row?.gameId}_${row?.roundNumber}`;

  // A row can be stored: it has an id, the answer point and country, and a score 0–5000.
  function valid(row) {
    if (!isObject(row) || typeof row.id !== 'string' || !row.id) return false;
    if (!point(row.actualCoordinates) || !CODE.test(row.actualCode ?? '')) return false;
    const score = row.score;
    return typeof score === 'number' && Number.isInteger(score) && score >= 0 && score <= 5000;
  }

  // Lays out a row in the documented field order.
  function makeRow(f) {
    const row = {
      schema: SCHEMA,
      id: `${f.gameId}_${f.roundNumber}`,
      gameId: f.gameId,
      roundNumber: f.roundNumber,
      kind: f.kind,
      mode: f.kind === 'duel' ? 'duel' : 'standard',
      mapId: f.context.mapId,
      mapName: f.context.mapName,
      rules: f.context.rules,
      actualCoordinates: f.actualPoint,
      guessedCoordinates: f.guessedPoint,
      actualCode: f.actualCode,
      guessedCode: f.guessedCode,
      actualRegion: f.actualRegion,
      guessedRegion: f.guessedRegion,
      distance: f.distance,
      score: f.score,
      scoreObserved: true,
      noGuess: f.noGuess,
      playedAt: f.playedAt,
      timeSpentMs: f.timeSpentMs,
      panoramaId: text(f.panorama?.panoId ?? f.panorama?.panoramaId),
      heading: numeric(f.panorama?.heading),
      pitch: numeric(f.panorama?.pitch),
      zoom: numeric(f.panorama?.zoom),
      challengeId: f.challengeId,
      damage: f.damage
    };
    if (f.opponent) row.opponent = f.opponent;
    row.source = 'history';
    return row;
  }

  // Score as an integer 0–5000, or null.
  function scoreOf(value) {
    const n = numeric(value);
    return n !== null && n >= 0 && n <= 5000 ? Math.round(n) : null;
  }

  const NONE = Object.freeze({countryCode: '', region: ''});
  async function lookup(resolve, p, reported) {
    if (!p || typeof resolve !== 'function') return NONE;
    const out = await resolve(p, reported);
    return {countryCode: code(out?.countryCode), region: typeof out?.region === 'string' ? out.region : ''};
  }

  // Discard placeholder coordinates on timeouts without a pin.
  function guessPoint(guess) {
    if (guess.noGuess === true || guess.skippedRound === true || (guess.timedOut && !guess.timedOutWithGuess)) return null;
    return point(guess);
  }

  // Rows for a Classic game (GET /api/v3/games/{token}) or the player's own game in a
  // Challenge (GET /api/v3/challenges/{token}/game).
  async function classicRows(game, {kind = 'classic', challengeId = null, resolve, onDrop} = {}) {
    const drop = reason => { if (typeof onDrop === 'function') onDrop(reason); };
    const token = game?.token;
    if (!validId(token) || !Array.isArray(game.rounds)) return [];
    const guesses = Array.isArray(game.player?.guesses) ? game.player.guesses : [];
    const ctx = context(game);
    const challenge = kind === 'challenge' && validId(challengeId) ? challengeId : null;
    const rows = [];
    for (let index = 0; index < guesses.length; index++) {
      const round = game.rounds[index], guess = guesses[index];
      if (!isObject(round) || !isObject(guess)) { drop('round'); continue; }
      const actualPoint = point(round);
      if (!actualPoint) { drop('coordinates'); continue; }
      const score = scoreOf(guess.roundScoreInPoints ?? guess.roundScore?.amount);
      if (score === null) { drop('score'); continue; }

      const guessedPoint = guessPoint(guess);
      const noGuess = !guessedPoint;
      const actualReported = code(round.streakLocationCode);
      const actualMeta = await lookup(resolve, actualPoint, actualReported);
      const actualCode = actualReported || actualMeta.countryCode;
      if (!actualCode) { drop('country'); continue; }
      const guessedReported = code(guess.streakLocationCode);
      const guessedMeta = await lookup(resolve, guessedPoint, guessedReported);

      const reported = finite(guess.distanceInMeters) ?? numeric(guess.distance?.meters?.amount);
      const seconds = finite(guess.time);
      rows.push(makeRow({
        kind: kind === 'challenge' ? 'challenge' : 'classic',
        gameId: token, roundNumber: index + 1, context: ctx,
        actualPoint, guessedPoint,
        actualCode, guessedCode: guessedPoint ? guessedReported || guessedMeta.countryCode : '',
        actualRegion: actualMeta.region, guessedRegion: guessedPoint ? guessedMeta.region : '',
        distance: guessedPoint ? reported ?? metersBetween(actualPoint, guessedPoint) : null,
        score, noGuess,
        playedAt: time(round.startTime),
        timeSpentMs: seconds !== null && seconds >= 0 ? Math.round(seconds * 1000) : null,
        panorama: round, challengeId: challenge, damage: 0
      }));
    }
    return rows;
  }

  // The one guess a player made in a round, or null.
  function guessFor(player, roundNumber) {
    const list = (Array.isArray(player?.guesses) ? player.guesses : []).filter(g => g?.roundNumber === roundNumber);
    return list.length === 1 ? list[0] : null;
  }

  // Rows for a solo Duel (GET game-server /api/duels/{id}). The viewer's own guess in each
  // round is chosen by `viewerId`; team duels and games without exactly two one-player
  // teams return no rows.
  async function duelRows(game, viewerId, {resolve, onDrop} = {}) {
    const drop = reason => { if (typeof onDrop === 'function') onDrop(reason); };
    const id = game?.gameId;
    if (!validId(id) || !text(viewerId)) return [];
    if ([game, game.options, game.gameOptions].some(o => o?.isTeamDuels === true || o?.gameMode === 'TeamDuels')) return [];
    if (!Array.isArray(game.rounds) || !Array.isArray(game.teams) || game.teams.length !== 2) return [];
    if (game.teams.some(team => !Array.isArray(team?.players) || team.players.length !== 1)) return [];
    const mine = game.teams.find(team => team.players[0]?.playerId === viewerId);
    if (!mine || game.teams.every(team => team.players[0]?.playerId === viewerId)) return [];
    const me = mine.players[0];
    const them = game.teams.find(team => team !== mine).players[0];
    const ctx = context(game);
    const rows = [];
    for (const round of game.rounds) {
      const n = round?.roundNumber;
      if (!Number.isInteger(n) || n < 1 || game.rounds.filter(r => r?.roundNumber === n).length !== 1) { drop('round'); continue; }
      const panorama = isObject(round.panorama) ? round.panorama : {};
      const actualPoint = point(panorama);
      if (!actualPoint) { drop('coordinates'); continue; }
      const guess = guessFor(me, n);
      const score = guess ? scoreOf(guess.score) : null;
      if (score === null) { drop('score'); continue; }
      const actualReported = code(panorama.countryCode);
      const actualMeta = await lookup(resolve, actualPoint, actualReported);
      const actualCode = actualReported || actualMeta.countryCode;
      if (!actualCode) { drop('country'); continue; }

      const guessedPoint = guessPoint(guess);
      const guessedMeta = await lookup(resolve, guessedPoint, '');
      const reported = finite(guess.distance);
      const playedAt = time(round.startTime), guessedAt = time(guess.created);

      const theirs = guessFor(them, n);
      const theirScore = theirs ? scoreOf(theirs.score) : null;
      let opponent = null;
      if (theirs && theirScore !== null) {
        const theirPoint = guessPoint(theirs);
        opponent = {
          countryCode: (await lookup(resolve, theirPoint, '')).countryCode,
          score: theirScore,
          distance: theirPoint ? finite(theirs.distance) ?? metersBetween(actualPoint, theirPoint) : null
        };
      }
      rows.push(makeRow({
        kind: 'duel', gameId: id, roundNumber: n, context: ctx,
        actualPoint, guessedPoint,
        actualCode, guessedCode: guessedMeta.countryCode,
        actualRegion: actualMeta.region, guessedRegion: guessedMeta.region,
        distance: guessedPoint ? reported ?? metersBetween(actualPoint, guessedPoint) : null,
        score, noGuess: !guessedPoint,
        playedAt,
        timeSpentMs: playedAt !== null && guessedAt !== null && guessedAt >= playedAt ? guessedAt - playedAt : null,
        panorama, challengeId: null,
        damage: theirScore !== null ? score - theirScore : 0,
        opponent
      }));
    }
    return rows;
  }

  const api = {SCHEMA, classicRows, duelRows, key, valid, context, point, metersBetween, time};
  (root.MeridianStats = root.MeridianStats || {}).rows = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

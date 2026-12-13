'use strict';
// An in-memory GeoGuessr for history tests: a fetch-compatible `request` that serves the
// profile, a paginated private feed built from `games`, and game payloads cloned from the
// synthetic fixtures. All ids are invented.

const classic = require('./classic-game.json');
const challenge = require('./challenge-game.json');
const duel = require('./duel-game.json');

const VIEWER = 'viewer-0001';

function response(status, body, headers = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {get: name => lower[String(name).toLowerCase()] ?? null},
    json: async () => structuredClone(body)
  };
}

// The payload GeoGuessr would return for a listed game.
function payloadFor({kind, id}) {
  if (kind === 'classic') return {...structuredClone(classic), token: id};
  if (kind === 'challenge') return {...structuredClone(challenge), token: `${id}G`};
  return {...structuredClone(duel), gameId: id};
}

function feedEntry({kind, id}) {
  if (kind === 'classic') return {type: 1, payload: JSON.stringify({gameToken: id, gameMode: 'Standard'})};
  if (kind === 'challenge') return {type: 2, payload: {challengeToken: id, gameMode: 'Standard'}};
  return {type: 6, payload: {gameId: id, gameMode: 'Duels'}};
}

// games: newest first. Tests may unshift new games between runs.
function fakeGeoGuessr({games = [], pageSize = 2} = {}) {
  const server = {
    games,
    calls: [],
    respond: null, // (url, n) → response to override the normal one
    request: async (url, init = {}) => {
      if (init.signal?.aborted) throw init.signal.reason;
      server.calls.push(url);
      const override = server.respond && server.respond(url, server.calls.length);
      if (override) return override;
      const u = new URL(url);
      if (u.pathname === '/api/v3/profiles') return response(200, {user: {id: VIEWER, nick: 'synthetic'}});
      if (u.pathname === '/api/v4/feed/private') {
        const offset = Number((u.searchParams.get('paginationToken') || 't0').slice(1));
        const slice = server.games.slice(offset, offset + pageSize);
        const more = offset + pageSize < server.games.length;
        return response(200, {entries: slice.map(feedEntry), paginationToken: more ? `t${offset + pageSize}` : null});
      }
      let m;
      if ((m = u.pathname.match(/^\/api\/v3\/games\/([^/]+)$/))) return find('classic', m[1]);
      if ((m = u.pathname.match(/^\/api\/v3\/challenges\/([^/]+)\/game$/))) return find('challenge', m[1]);
      if ((m = u.pathname.match(/^\/api\/duels\/([^/]+)$/)) && u.host === 'game-server.geoguessr.com') return find('duel', m[1]);
      return response(404, {});
    }
  };
  function find(kind, id) {
    const game = server.games.find(g => g.kind === kind && g.id === decodeURIComponent(id));
    return game ? response(200, payloadFor(game)) : response(404, {});
  }
  server.gameCalls = () => server.calls.filter(url => !url.includes('/profiles') && !url.includes('/feed/'));
  server.feedCalls = () => server.calls.filter(url => url.includes('/feed/'));
  return server;
}

module.exports = {fakeGeoGuessr, response, payloadFor, VIEWER};

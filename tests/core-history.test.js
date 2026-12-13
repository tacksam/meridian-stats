'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const history = require('../core/history.js');
const store = require('../core/store.js');
const resolver = require('../core/resolver.js');
const {fakeGeoGuessr, response} = require('./fixtures/fake-geoguessr.js');

const load = async name => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', `${name}.geojson`), 'utf8'));
const {resolve} = resolver.create({load});
const page = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', `${name}.json`), 'utf8'));

const NOW = Date.UTC(2026, 5, 1);
const noWait = async () => {};
const games = (...ids) => ids.map(id => ({kind: id.startsWith('cls') ? 'classic' : id.startsWith('chg') ? 'challenge' : 'duel', id}));
// Rows each fixture game gives (classic 3 of 5, challenge 2 of 2, duel 2 of 3) and rounds it drops.
const ROWS = {classic: 3, challenge: 2, duel: 2};
const DROPS = {classic: 2, challenge: 0, duel: 1};

function setup(list, options = {}) {
  const server = fakeGeoGuessr({games: list, pageSize: 2, ...options});
  const s = store.memory();
  const reports = [];
  const go = (extra = {}) => history.run({request: server.request, store: s, resolve, report: p => reports.push(p),
    paceMs: 0, now: () => NOW, wait: noWait, ...extra});
  return {server, store: s, reports, go};
}

test('feed parsing: classic, challenge, duels, grouped entries; other modes ignored', () => {
  assert.deepEqual(history.feedGames(page('feed-page-1').entries), [
    {kind: 'classic', id: 'clsFeed0001'},
    {kind: 'classic', id: 'clsFeed0002'},
    {kind: 'challenge', id: 'chgFeed0001'},
    {kind: 'duel', id: 'duelFeed0001'}
  ]);
  assert.deepEqual(history.feedGames(page('feed-page-2').entries), [
    {kind: 'duel', id: 'duelFeed0002'},
    {kind: 'duel', id: 'duelFeed0003'},
    {kind: 'challenge', id: 'chgFeed0002'}
  ]);
  assert.deepEqual(history.feedGames([
    {type: 1, payload: {gameToken: '../etc', gameMode: 'Standard'}},
    {type: 1, payload: 'not json'},
    {type: 7, payload: '[{"type":7,"payload":[{"type":11,"payload":{"gameId":"nestedDuel01","gameMode":"Duels"}}]}]'},
    null
  ]), [{kind: 'duel', id: 'nestedDuel01'}]);
  assert.deepEqual(history.feedGames(undefined), []);
});

test('a full run: profile, paginated feed, every game, rows added', async () => {
  const list = games('clsA000001', 'chgA000001', 'duelA00001', 'clsA000002', 'duelA00002');
  const {server, store: s, reports, go} = setup(list);
  const result = await go();
  assert.equal(result.phase, 'done', result.error);
  assert.equal(result.gamesFound, 5);
  assert.equal(result.gamesChecked, 5);
  const expected = list.reduce((n, g) => n + ROWS[g.kind], 0);
  assert.equal(result.roundsAdded, expected);
  assert.equal(await s.count(), expected);
  assert.equal(result.skipped, list.reduce((n, g) => n + DROPS[g.kind], 0));
  assert.equal(result.failed, 0);
  assert.equal(result.retryAfter, 0);

  // Feed: 5 games at 2 per page is 3 pages, always count=50 on the wire.
  assert.deepEqual(server.feedCalls().map(u => new URL(u).searchParams.get('paginationToken')), [null, 't2', 't4']);
  assert.ok(server.feedCalls().every(u => new URL(u).searchParams.get('count') === '50'));
  assert.equal(server.calls[0], 'https://www.geoguessr.com/api/v3/profiles');
  assert.deepEqual(server.gameCalls(), [
    'https://www.geoguessr.com/api/v3/games/clsA000001',
    'https://www.geoguessr.com/api/v3/challenges/chgA000001/game',
    'https://game-server.geoguessr.com/api/duels/duelA00001',
    'https://www.geoguessr.com/api/v3/games/clsA000002',
    'https://game-server.geoguessr.com/api/duels/duelA00002'
  ]);

  // Rows carry the game they came from; challenge rows the challenge token.
  const rows = await s.allRows();
  assert.ok(rows.filter(r => r.kind === 'challenge').every(r => r.challengeId === 'chgA000001' && r.gameId === 'chgA000001G'));
  assert.ok(rows.every(r => r.source === 'history' && !JSON.stringify(r).includes('viewer-0001')));

  // Progress is reported after each step, in phase order, and ends with the result.
  const phases = [...new Set(reports.map(p => p.phase))];
  assert.deepEqual(phases, ['profile', 'feed', 'games', 'done']);
  assert.deepEqual(reports.at(-1), result);
  assert.deepEqual(Object.keys(result).sort(),
    ['error', 'failed', 'gamesChecked', 'gamesFound', 'phase', 'retryAfter', 'roundsAdded', 'skipped']);
});

test('grouped feed entries end to end', async () => {
  const listed = [...history.feedGames(page('feed-page-1').entries), ...history.feedGames(page('feed-page-2').entries)];
  const {server, go} = setup(listed);
  server.respond = url => {
    if (!url.includes('/feed/')) return undefined;
    return response(200, new URL(url).searchParams.get('paginationToken') === 'page-token-2' ? page('feed-page-2') : page('feed-page-1'));
  };
  const result = await go();
  assert.equal(result.phase, 'done', result.error);
  assert.equal(result.gamesFound, 7);
  assert.equal(server.feedCalls().length, 2);
  assert.equal(server.gameCalls().length, 7);
  assert.ok(!server.calls.some(u => u.includes('clsStreak001') || u.includes('teamFeed0001')));
});

test('a second run reads only new games', async () => {
  const {server, store: s, go} = setup(games('clsB000001', 'clsB000002', 'clsB000003', 'clsB000004'));
  assert.equal((await go()).phase, 'done');
  const before = await s.count();
  server.calls.length = 0;

  server.games.unshift(...games('duelB00001', 'chgB000001'));
  const result = await go();
  assert.equal(result.phase, 'done', result.error);
  assert.equal(result.gamesFound, 6);
  assert.equal(result.gamesChecked, 6);
  assert.equal(result.roundsAdded, ROWS.duel + ROWS.challenge);
  assert.equal(await s.count(), before + ROWS.duel + ROWS.challenge);
  // The first page holds only new games, the second reaches a known one: stop there.
  assert.equal(server.feedCalls().length, 2);
  assert.deepEqual(server.gameCalls().map(u => u.split('/').filter(Boolean).at(-1) === 'game' ? u.split('/').at(-2) : u.split('/').at(-1)),
    ['duelB00001', 'chgB000001']);

  // Nothing new: one feed page, no game requests.
  server.calls.length = 0;
  const idle = await go();
  assert.equal(idle.phase, 'done');
  assert.equal(idle.roundsAdded, 0);
  assert.equal(server.feedCalls().length, 1);
  assert.equal(server.gameCalls().length, 0);
});

test('resume after an abort while reading games', async () => {
  const list = games('clsC000001', 'chgC000001', 'duelC00001', 'clsC000002');
  const {server, store: s, go} = setup(list);
  const controller = new AbortController();
  server.respond = url => { if (server.gameCalls().length === 2 && url.includes('/api/')) controller.abort(); };
  const paused = await go({signal: controller.signal});
  assert.equal(paused.phase, 'paused');
  assert.equal(paused.error, '');
  assert.equal(paused.gamesChecked, 2);

  server.respond = null;
  const resumed = await go({signal: new AbortController().signal});
  assert.equal(resumed.phase, 'done', resumed.error);
  assert.equal(resumed.gamesChecked, 4);
  // Every game was requested exactly once over both runs; all rows are there.
  const calls = server.gameCalls();
  assert.equal(calls.length, 4);
  assert.equal(new Set(calls).size, 4);
  assert.equal(await s.count(), list.reduce((n, g) => n + ROWS[g.kind], 0));
});

test('resume after an abort while reading the feed continues from the saved page', async () => {
  const list = games('clsD000001', 'clsD000002', 'clsD000003', 'clsD000004', 'clsD000005', 'clsD000006');
  const {server, go} = setup(list);
  const controller = new AbortController();
  server.respond = () => { if (server.feedCalls().length === 2) controller.abort(); };
  const paused = await go({signal: controller.signal});
  assert.equal(paused.phase, 'paused');
  assert.equal(paused.gamesFound, 4);
  assert.equal(server.gameCalls().length, 0);

  server.calls.length = 0;
  server.respond = null;
  const resumed = await go();
  assert.equal(resumed.phase, 'done', resumed.error);
  assert.equal(resumed.gamesFound, 6);
  // The top page (checking for new games, reaching a known one), then the saved page.
  assert.deepEqual(server.feedCalls().map(u => new URL(u).searchParams.get('paginationToken')), [null, 't4']);
  assert.equal(server.gameCalls().length, 6);
});

test('HTTP 429 stops, returns Retry-After, and the next run waits for it', async () => {
  const {server, store: s, go} = setup(games('clsE000001', 'clsE000002', 'clsE000003'));
  server.respond = url => url.endsWith('clsE000002') ? response(429, {}, {'Retry-After': '120'}) : undefined;
  const limited = await go();
  assert.equal(limited.phase, 'paused');
  assert.equal(limited.retryAfter, NOW + 120000);
  assert.match(limited.error, /slow down/);
  assert.equal(limited.gamesChecked, 1);
  assert.equal(server.gameCalls().length, 2, 'nothing is sent after the 429');

  // Before the time: no request at all.
  server.calls.length = 0;
  const early = await go({now: () => NOW + 60000});
  assert.equal(early.phase, 'paused');
  assert.equal(early.retryAfter, NOW + 120000);
  assert.equal(server.calls.length, 0);

  // After it: carries on with the games left.
  server.respond = null;
  const later = await go({now: () => NOW + 121000});
  assert.equal(later.phase, 'done', later.error);
  assert.equal(later.gamesChecked, 3);
  assert.deepEqual(server.gameCalls().map(u => u.split('/').at(-1)), ['clsE000002', 'clsE000003']);
  assert.equal(await s.count(), 3 * ROWS.classic);
});

test('Retry-After forms: seconds, HTTP date, missing (60 s)', async () => {
  assert.equal(history.retryAt('30', NOW), NOW + 30000);
  assert.equal(history.retryAt(new Date(NOW + 90000).toUTCString(), NOW), NOW + 90000);
  assert.equal(history.retryAt(null, NOW), NOW + 60000);
  assert.equal(history.retryAt('soon', NOW), NOW + 60000);

  const {server, go} = setup(games('clsF000001'));
  server.respond = url => url.includes('/feed/') ? response(429, {}) : undefined;
  const result = await go();
  assert.equal(result.phase, 'paused');
  assert.equal(result.retryAfter, NOW + 60000);
});

test('HTTP 401 returns a sign-in error, on the profile or later', async () => {
  const first = setup(games('clsG000001'));
  first.server.respond = url => url.includes('/profiles') ? response(401, {}) : undefined;
  const signedOut = await first.go();
  assert.equal(signedOut.phase, 'error');
  assert.match(signedOut.error, /Sign in/);
  assert.equal(first.server.calls.length, 1);

  const second = setup(games('clsG000001', 'clsG000002'));
  second.server.respond = url => url.endsWith('clsG000002') ? response(401, {}) : undefined;
  const expired = await second.go();
  assert.equal(expired.phase, 'error');
  assert.match(expired.error, /Sign in/);
  assert.equal(expired.roundsAdded, ROWS.classic, 'rows read before the 401 are kept');
  assert.equal(await second.store.count(), ROWS.classic);
});

test('pacing: one request at a time with paceMs between requests, through the injected wait', async () => {
  const waits = [];
  let inFlight = 0, maxInFlight = 0;
  const {server, go} = setup(games('clsH000001', 'duelH00001', 'chgH000001'));
  const request = async (url, init) => {
    inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise(r => setImmediate(r));
    try { return await server.request(url, init); } finally { inFlight--; }
  };
  const result = await go({request, paceMs: 250, wait: async (ms, signal) => { waits.push(ms); assert.ok(!signal || !signal.aborted); }});
  assert.equal(result.phase, 'done', result.error);
  assert.equal(maxInFlight, 1);
  assert.equal(waits.length, server.calls.length - 1);
  assert.ok(waits.every(ms => ms === 250));
  for (const url of server.calls) {
    assert.match(url, /^https:\/\/(www\.geoguessr\.com\/api\/(v3\/profiles|v4\/feed\/private\?|v3\/games\/|v3\/challenges\/)|game-server\.geoguessr\.com\/api\/duels\/)/);
  }
});

test('the default wait is a real, abortable pause', async () => {
  const {go} = setup(games('clsI000001'));
  const started = Date.now();
  const result = await go({paceMs: 30, wait: undefined});
  assert.equal(result.phase, 'done');
  assert.ok(Date.now() - started >= 30 * 2 - 5, 'two pauses for three requests');

  const controller = new AbortController();
  const slow = setup(games('clsI000001'));
  setTimeout(() => controller.abort(), 20);
  const paused = await slow.go({paceMs: 5000, wait: undefined, signal: controller.signal});
  assert.equal(paused.phase, 'paused');
});

test('unavailable games are skipped for good; failed games are tried again', async () => {
  const {server, go} = setup(games('clsJ000001', 'clsJ000002', 'clsJ000003'));
  server.respond = url => url.endsWith('clsJ000001') ? response(404, {}) : url.endsWith('clsJ000002') ? response(500, {}) : undefined;
  const first = await go();
  assert.equal(first.phase, 'done');
  assert.equal(first.failed, 1);
  assert.match(first.error, /HTTP 500/);
  assert.equal(first.skipped, 1 + DROPS.classic);
  assert.equal(first.roundsAdded, ROWS.classic);

  server.calls.length = 0;
  server.respond = null;
  const second = await go();
  assert.equal(second.phase, 'done');
  assert.equal(second.failed, 0);
  assert.deepEqual(server.gameCalls().map(u => u.split('/').at(-1)), ['clsJ000002']);
  assert.equal(second.gamesChecked, 3);
});

test('unfinished games are read again later without duplicating rows', async () => {
  const {server, store: s, go} = setup(games('clsK000001'));
  server.respond = (url) => {
    if (!url.endsWith('clsK000001')) return undefined;
    const game = {...page('classic-game'), token: 'clsK000001', state: 'started'};
    return response(200, game);
  };
  assert.equal((await go()).roundsAdded, ROWS.classic);
  server.respond = null;
  const again = await go();
  assert.equal(again.roundsAdded, 0);
  assert.equal(server.gameCalls().length, 2);
  assert.equal(await s.count(), ROWS.classic);
  // Now finished: never requested again.
  await go();
  assert.equal(server.gameCalls().length, 2);
});

test('a payload for another game counts as failed', async () => {
  const {server, go} = setup(games('clsL000001', 'duelL00001'));
  server.respond = url => url.endsWith('clsL000001') ? response(200, {...page('classic-game'), token: 'otherGame01'})
    : url.endsWith('duelL00001') ? response(200, {...page('duel-game'), gameId: 'otherDuel01'}) : undefined;
  const result = await go();
  assert.equal(result.phase, 'done');
  assert.equal(result.failed, 2);
  assert.equal(result.roundsAdded, 0);
});

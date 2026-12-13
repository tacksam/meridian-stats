'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const rows = require('../core/rows.js');
const resolver = require('../core/resolver.js');
const S = require('../core/stats-core.js');

const load = async name => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', `${name}.geojson`), 'utf8'));
const {resolve} = resolver.create({load});
const fixture = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', `${name}.json`), 'utf8'));

const FIELDS = ['schema', 'id', 'gameId', 'roundNumber', 'kind', 'mode', 'mapId', 'mapName', 'rules',
  'actualCoordinates', 'guessedCoordinates', 'actualCode', 'guessedCode', 'actualRegion', 'guessedRegion',
  'distance', 'score', 'scoreObserved', 'noGuess', 'playedAt', 'timeSpentMs',
  'panoramaId', 'heading', 'pitch', 'zoom', 'challengeId', 'damage', 'source'];

test('classic rows: fields, context and the documented layout', async () => {
  const drops = [];
  const list = await rows.classicRows(fixture('classic-game'), {kind: 'classic', resolve, onDrop: r => drops.push(r)});
  assert.equal(list.length, 3);
  const [first] = list;
  assert.deepEqual(Object.keys(first), FIELDS);
  assert.deepEqual(first, {
    schema: 1, id: 'clsGameA0001_1', gameId: 'clsGameA0001', roundNumber: 1, kind: 'classic', mode: 'standard',
    mapId: 'map-aus-0001', mapName: 'Synthetic Australia',
    rules: {forbidMoving: false, forbidRotating: false, forbidZooming: true, timeLimit: 60},
    actualCoordinates: {lat: -27.47, lng: 153.02}, guessedCoordinates: {lat: -27.9, lng: 153.3},
    actualCode: 'AU', guessedCode: 'AU', actualRegion: 'Queensland', guessedRegion: 'Queensland',
    distance: 52000, score: 4800, scoreObserved: true, noGuess: false,
    playedAt: Date.parse('2026-01-05T10:00:00.000Z'), timeSpentMs: 21000,
    panoramaId: 'pano-a-0001', heading: 90, pitch: 0, zoom: 0, challengeId: null, damage: 0, source: 'history'
  });
  assert.ok(list.every(rows.valid));
});

test('classic rows: a timeout without a guess keeps the round with no pin', async () => {
  const list = await rows.classicRows(fixture('classic-game'), {resolve});
  const timeout = list.find(r => r.roundNumber === 2);
  assert.equal(timeout.noGuess, true);
  assert.equal(timeout.guessedCoordinates, null);
  assert.equal(timeout.guessedCode, '');
  assert.equal(timeout.guessedRegion, '');
  assert.equal(timeout.distance, null);
  assert.equal(timeout.score, 0);
  // GeoGuessr gave no code for this round: it comes from the boundaries.
  assert.equal(timeout.actualCode, 'AU');
  assert.equal(timeout.actualRegion, 'New South Wales');
});

test('classic rows: missing coordinates or score are dropped and reported', async () => {
  const drops = [];
  const list = await rows.classicRows(fixture('classic-game'), {resolve, onDrop: r => drops.push(r)});
  assert.deepEqual(list.map(r => r.roundNumber), [1, 2, 5]);
  assert.deepEqual(drops, ['coordinates', 'score']);
});

test('classic rows: a pin far out at sea has no country and a computed distance', async () => {
  const list = await rows.classicRows(fixture('classic-game'), {resolve});
  const sea = list.find(r => r.roundNumber === 5);
  assert.equal(sea.guessedCode, '');
  assert.equal(sea.actualCode, 'AU');
  assert.equal(sea.actualRegion, 'Northern Territory');
  const expected = rows.metersBetween({lat: -12.46, lng: 130.84}, {lat: -20, lng: 160});
  assert.equal(sea.distance, expected);
  assert.ok(sea.distance > 3e6 && sea.distance < 3.5e6);
});

test('challenge rows: context under gameOptions/movementOptions, challenge id, holes', async () => {
  const list = await rows.classicRows(fixture('challenge-game'), {kind: 'challenge', challengeId: 'chgTokenB001', resolve});
  assert.equal(list.length, 2);
  for (const row of list) {
    assert.equal(row.kind, 'challenge');
    assert.equal(row.mode, 'standard');
    assert.equal(row.gameId, 'chgGameB0001');
    assert.equal(row.challengeId, 'chgTokenB001');
    assert.equal(row.mapId, 'map-world-0001');
    assert.equal(row.mapName, 'Synthetic World');
    assert.deepEqual(row.rules, {forbidMoving: true, forbidRotating: true, forbidZooming: true, timeLimit: 0});
  }
  const [paris, maseru] = list;
  assert.equal(paris.actualCode, 'FR');
  assert.equal(paris.guessedCode, 'BE');
  assert.equal(paris.timeSpentMs, 12500);
  assert.equal(paris.playedAt, 1767607200000);
  // Lesotho is a hole in South Africa's polygon; the guess in Johannesburg is South Africa.
  assert.equal(maseru.actualCode, 'LS');
  assert.equal(maseru.guessedCode, 'ZA');
  // timedOutWithGuess: the pin counts as a guess.
  assert.equal(maseru.noGuess, false);
  assert.ok(maseru.distance > 300000 && maseru.distance < 400000);
});

test('classic rows: a non-challenge kind never carries a challenge id; bad payloads give no rows', async () => {
  const list = await rows.classicRows(fixture('classic-game'), {challengeId: 'chgTokenB001', resolve});
  assert.ok(list.every(r => r.challengeId === null && r.kind === 'classic'));
  assert.deepEqual(await rows.classicRows(null, {resolve}), []);
  assert.deepEqual(await rows.classicRows({token: 'x', rounds: []}, {resolve}), []);
  assert.deepEqual(await rows.classicRows({...fixture('classic-game'), player: null}, {resolve}), []);
});

test('duel rows: own guesses by viewer id, damage, opponent, no account data', async () => {
  const drops = [];
  const list = await rows.duelRows(fixture('duel-game'), 'viewer-0001', {resolve, onDrop: r => drops.push(r)});
  assert.equal(list.length, 2);
  assert.deepEqual(drops, ['score']); // round 3: the viewer made no guess
  const [iceland, fiji] = list;
  assert.deepEqual(Object.keys(iceland), [...FIELDS.slice(0, -1), 'opponent', 'source']);
  assert.equal(iceland.id, 'duelGameC0001_1');
  assert.equal(iceland.kind, 'duel');
  assert.equal(iceland.mode, 'duel');
  assert.equal(iceland.mapId, 'map-world-duels-0001');
  assert.equal(iceland.mapName, 'Synthetic Duels');
  assert.deepEqual(iceland.rules, {forbidMoving: true, forbidRotating: false, forbidZooming: false});
  assert.equal(iceland.actualCode, 'IS');
  assert.equal(iceland.guessedCode, 'IS');
  assert.equal(iceland.score, 4600);
  assert.equal(iceland.distance, 60000);
  assert.equal(iceland.damage, 3800);
  assert.equal(iceland.timeSpentMs, 25000);
  assert.equal(iceland.panoramaId, 'pano-c-0001');
  assert.deepEqual(iceland.opponent, {countryCode: 'FI', score: 800, distance: 2300000});
  // No code from GeoGuessr: Fiji from the boundaries, across the antimeridian. Pin in the open sea.
  assert.equal(fiji.actualCode, 'FJ');
  assert.equal(fiji.guessedCode, '');
  assert.equal(fiji.damage, -37);
  assert.deepEqual(fiji.opponent, {countryCode: 'US', score: 40, distance: 7000000});
  const text = JSON.stringify(list);
  assert.ok(!text.includes('viewer-0001') && !text.includes('opponent-0001') && !text.includes('team-'));
});

test('duel rows: the opponent\'s view, team duels and strangers give the right rows', async () => {
  const theirs = await rows.duelRows(fixture('duel-game'), 'opponent-0001', {resolve});
  assert.deepEqual(theirs.map(r => [r.roundNumber, r.score, r.damage]), [[1, 800, -3800], [2, 40, 37], [3, 4990, 0]]);
  assert.equal(theirs[2].opponent, undefined);
  const team = fixture('duel-game');
  team.options.isTeamDuels = true;
  assert.deepEqual(await rows.duelRows(team, 'viewer-0001', {resolve}), []);
  const crowded = fixture('duel-game');
  crowded.teams[0].players.push({playerId: 'third-0001', guesses: []});
  assert.deepEqual(await rows.duelRows(crowded, 'viewer-0001', {resolve}), []);
  assert.deepEqual(await rows.duelRows(fixture('duel-game'), 'someone-else', {resolve}), []);
  assert.deepEqual(await rows.duelRows(fixture('duel-game'), '', {resolve}), []);
});

test('context: map forms, game ids never become map ids, missing rules left out', () => {
  assert.deepEqual(rows.context({token: 'abcdef1', map: 'abcdef1', mapName: 'X'}), {mapId: null, mapName: 'X', rules: null});
  assert.deepEqual(rows.context({mapId: 'm-1', options: {timeLimit: 120}}), {mapId: 'm-1', mapName: null, rules: {timeLimit: 120}});
  assert.deepEqual(rows.context({options: {map: {id: 'id-1', name: 'N'}, forbidZooming: false}}),
    {mapId: 'id-1', mapName: 'N', rules: {forbidZooming: false}});
  assert.deepEqual(rows.context(undefined), {mapId: null, mapName: null, rules: null});
});

test('key and valid', () => {
  const good = {id: 'g_1', gameId: 'g', roundNumber: 1, actualCoordinates: {lat: 1, lng: 2}, actualCode: 'AU', score: 0};
  assert.equal(rows.key(good), 'g_1');
  assert.equal(rows.valid(good), true);
  assert.equal(rows.valid({...good, id: ''}), false);
  assert.equal(rows.valid({...good, actualCoordinates: null}), false);
  assert.equal(rows.valid({...good, actualCode: ''}), false);
  assert.equal(rows.valid({...good, score: null}), false);
  assert.equal(rows.valid({...good, score: 5001}), false);
  assert.equal(rows.valid({...good, score: 12.5}), false);
});

test('stats-core accepts the rows as they are', async () => {
  const all = [
    ...await rows.classicRows(fixture('classic-game'), {resolve}),
    ...await rows.classicRows(fixture('challenge-game'), {kind: 'challenge', challengeId: 'chgTokenB001', resolve}),
    ...await rows.duelRows(fixture('duel-game'), 'viewer-0001', {resolve})
  ];
  const prepared = S.prepare(all);
  assert.equal(prepared.rounds.length, all.length, 'no row is filtered out by stats-core');
  assert.equal(S.modeOf(all.at(-1)), S.modeOf({mode: 'duel'}));
});

test('missing pins and timeout placeholders are not sea guesses or distances', async () => {
  const classic = fixture('classic-game');
  classic.player.guesses[0].lng = null;
  assert.equal((await rows.classicRows(classic, {resolve}))[0].noGuess, true);
  const duel = fixture('duel-game');
  for (const team of duel.teams) {
    const [first, second] = team.players[0].guesses;
    Object.assign(first, {timedOut: true, lat: 0, lng: 0, score: 0});
    Object.assign(second, {timedOut: true, timedOutWithGuess: true});
  }
  const [a, b] = await rows.duelRows(duel, 'viewer-0001', {resolve});
  assert.equal(a.noGuess, true);
  assert.equal(a.distance, null);
  assert.equal(a.guessedCoordinates, null);
  assert.deepEqual(a.opponent, {countryCode: '', score: 0, distance: null});
  assert.equal(b.noGuess, false);
});

test('reject ambiguous viewer and alternate team flags, match by round not list position', async () => {
  const duel = fixture('duel-game');
  duel.teams.reverse();
  duel.teams[1].players[0].guesses.reverse();
  assert.equal((await rows.duelRows(duel, 'viewer-0001', {resolve}))[0].score, 4600);
  for (const extra of [{isTeamDuels: true}, {gameOptions: {isTeamDuels: true}}, {gameMode: 'TeamDuels'}])
    assert.deepEqual(await rows.duelRows({...duel, ...extra}, 'viewer-0001', {resolve}), []);
  duel.teams[0].players[0].playerId = 'viewer-0001';
  assert.deepEqual(await rows.duelRows(duel, 'viewer-0001', {resolve}), []);
});

test('panorama and token fields cannot smuggle structured account data into rows', async () => {
  const game = fixture('classic-game');
  const account = {playerId: 'player-example', nick: 'private'};
  for (const key of ['panoId', 'heading', 'pitch', 'zoom']) game.rounds[0][key] = account;
  const [first] = await rows.classicRows(game, {resolve});
  assert.doesNotMatch(JSON.stringify(first), /player-example|private/);
  assert.deepEqual(await rows.classicRows({...game, token: ['abc123']}, {resolve}), []);
});

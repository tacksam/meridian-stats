const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../core/stats-core.js');

const row = (i, extra = {}) => ({
  schema: 1, id: `g${i}_1`, gameId: `g${i}`, roundNumber: 1, kind: 'classic', mode: 'standard',
  mapId: 'map-au', mapName: 'Australia', rules: {forbidMoving: false, forbidRotating: false, forbidZooming: false, timeLimit: 0},
  actualCoordinates: {lat: -27.5, lng: 153}, guessedCoordinates: {lat: -33.9, lng: 151.2},
  actualCode: 'AU', guessedCode: 'AU', actualRegion: 'Queensland', guessedRegion: 'New South Wales',
  distance: 730000, score: 3100, scoreObserved: true, noGuess: false, playedAt: Date.UTC(2026, 0, 1) + i * 60000,
  timeSpentMs: 40000, damage: 0, source: 'sample', ...extra
});

test('stats-core reads schema-1 rows', () => {
  const data = S.prepare(Array.from({length: 12}, (_, i) => row(i)));
  assert.equal(data.rounds.length, 12);
  const r = data.rounds[0];
  assert.equal(r.mode, 'single');
  assert.equal(r.country, 'AU');
  assert.equal(r.rightCountry, true);
  assert.equal(r.rightRegion, false);
  assert.equal(r.lat, -27.5);
});

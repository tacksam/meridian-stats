const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../core/stats-core.js');
const rows = require('../demo/sample-rounds.json');

test('sample rows follow the row format', () => {
  assert.ok(rows.length >= 2500 && rows.length <= 3500, `about 3,000 rows (${rows.length})`);
  const ids = new Set();
  for (const r of rows) {
    assert.equal(r.schema, 1);
    assert.equal(r.id, `${r.gameId}_${r.roundNumber}`);
    assert.ok(!ids.has(r.id), `unique id ${r.id}`); ids.add(r.id);
    assert.ok(['classic', 'challenge', 'duel'].includes(r.kind));
    assert.equal(r.mode, r.kind === 'duel' ? 'duel' : 'standard');
    assert.match(r.actualCode, /^[A-Z]{2}$/);
    assert.ok(Number.isInteger(r.score) && r.score >= 0 && r.score <= 5000);
    assert.equal(r.scoreObserved, true);
    assert.equal(r.source, 'sample');
    assert.equal(typeof r.actualRegion, 'string');
    if (r.noGuess) assert.equal(r.guessedCoordinates, null);
    else assert.ok(Number.isFinite(r.guessedCoordinates.lat) && Number.isFinite(r.distance));
    if (r.kind === 'duel') assert.equal(r.damage, r.score - r.opponent.score);
    else assert.equal(r.damage, 0);
    if (r.kind === 'challenge') assert.ok(r.challengeId); else assert.equal(r.challengeId, null);
  }
});

test('sample has the variety the demo needs', () => {
  const data = S.prepare(rows);
  assert.equal(data.rounds.length, rows.length, 'stats-core accepts every row');
  const families = new Set([...data.families.values()].map(f => f.key));
  for (const f of ['world', 'country:AU', 'country:US', 'country:BR']) assert.ok(families.has(f), f);
  assert.ok(new Set(rows.map(r => r.actualCode)).size >= 30, 'many countries');
  assert.ok(data.rounds.some(r => r.pace === 'rushed') && data.rounds.some(r => r.pace === 'normal'), 'time limits');
  const au = S.select(data, {family: 'country:AU'});
  assert.equal(S.mixups(au)[0].key, 'AU/Queensland>AU/New South Wales', 'Queensland → New South Wales leads the Australian mix-ups');
  const lookalikes = S.mixups(S.select(data, {family: 'world'})).map(m => m.key);
  for (const k of ['SK>CZ', 'KH>TH', 'EC>PE']) assert.ok(lookalikes.includes(k), `look-alike mix-up ${k}`);
});

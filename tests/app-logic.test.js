const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../core/stats-core.js');
const L = require('../app/app-logic.js');
const M = require('../app/app-map.js');

const DAY = 864e5;
const T0 = Date.UTC(2026, 0, 5); // a Monday

// Synthetic schema-1 rows (invented ids and places).
let n = 0;
function row(extra = {}) {
  n++;
  return {
    schema: 1, id: `g${n}_1`, gameId: `g${n}`, roundNumber: 1, kind: 'classic', mode: 'standard',
    mapId: 'map-au', mapName: 'Australia Test', rules: {forbidMoving: false, forbidRotating: false, forbidZooming: false, timeLimit: 0},
    actualCoordinates: {lat: -27.5, lng: 153}, guessedCoordinates: {lat: -27.6, lng: 152.9},
    actualCode: 'AU', guessedCode: 'AU', actualRegion: 'Queensland', guessedRegion: 'Queensland',
    distance: 14000, score: 4800, scoreObserved: true, noGuess: false, playedAt: T0 + n * 3600e3,
    timeSpentMs: 30000, panoramaId: null, heading: null, pitch: null, zoom: null, challengeId: null,
    damage: 0, source: 'sample', ...extra
  };
}

test('numbers are formatted the same everywhere', () => {
  assert.equal(L.fmt(1234.6), '1,235');
  assert.equal(L.fmt(null), '–');
  assert.equal(L.fmt(NaN), '–');
  assert.equal(L.pct(0.456), '46%');
  assert.equal(L.pct(null), '–');
  assert.equal(L.signed(412.2), '+412');
  assert.equal(L.signed(-1020), '−1,020');
  assert.equal(L.signed(0.3), '0');
  assert.equal(L.plural(1, 'round'), '1 round');
  assert.equal(L.plural(2400, 'round'), '2,400 rounds');
  assert.equal(L.plural(0, 'mix-up'), '0 mix-ups');
});

test('distances, dates and durations', () => {
  assert.equal(L.distance(850), '850 m');
  assert.equal(L.distance(12400), '12.4 km');
  assert.equal(L.distance(1234000), '1,234 km');
  assert.equal(L.distance(null), '–');
  assert.equal(L.date(Date.UTC(2026, 2, 3, 12)), '3 Mar 2026');
  assert.equal(L.date(null), '–');
  assert.equal(L.date(Date.UTC(2026, 8, 30, 12)), '30 Sep 2026');
  assert.equal(L.duration(9400), '9 s');
  assert.equal(L.duration(125000), '2 min 05 s');
  assert.equal(L.duration(-1), '–');
});

test('HTML is escaped', () => {
  assert.equal(L.esc(`<b a="1">'&'</b>`), '&lt;b a=&quot;1&quot;&gt;&#39;&amp;&#39;&lt;/b&gt;');
  assert.equal(L.esc(null), '');
});

test('the location link is the contract Street View URL', () => {
  assert.equal(L.streetViewUrl(-27.5, 153), 'https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=-27.500000,153.000000');
  assert.equal(L.streetViewUrl(null, 153), null);
});

test('filter state becomes a stats-core select filter', () => {
  const now = Date.UTC(2026, 5, 1);
  assert.deepEqual(L.filterFor({mode: 'single', maps: 'all', pace: 'any', period: 'all'}, now), {mode: 'single'});
  assert.deepEqual(L.filterFor({mode: 'duel', maps: 'family:country:AU', pace: 'rushed', period: '30'}, now),
    {mode: 'duel', family: 'country:AU', pace: 'rushed', since: now - 30 * DAY});
  assert.deepEqual(L.filterFor({maps: 'map:name:My: Map'}, now), {mapKey: 'name:My: Map'});
  assert.deepEqual(L.filterFor({mode: 'all', period: 'nonsense'}, now), {});
});

test('filters narrow the rounds through stats-core', () => {
  const rows = [
    ...Array.from({length: 6}, () => row()),
    ...Array.from({length: 4}, () => row({mode: 'duel', kind: 'duel', mapId: 'duels', mapName: 'Duels', actualCode: 'FR', guessedCode: 'BE', actualRegion: '', guessedRegion: '',
      rules: {forbidMoving: true, forbidRotating: true, forbidZooming: true, timeLimit: 10}}))
  ];
  const data = S.prepare(rows, {now: T0 + 30 * DAY});
  const c = L.choices(data.rounds);
  assert.deepEqual(c.modes.map(m => [m.key, m.n]), [['single', 6], ['duel', 4]]);
  assert.equal(S.select(data, L.filterFor({mode: 'duel'})).rounds.length, 4);
  assert.equal(S.select(data, L.filterFor({pace: 'rushed'})).rounds.length, 4);
  assert.equal(S.select(data, L.filterFor({maps: 'family:country:AU'})).rounds.length, 6);
  assert.equal(S.select(data, L.filterFor({maps: 'map:map-au'})).rounds.length, 6);
  // Only the chosen mode's maps are offered.
  assert.deepEqual(L.choices(data.rounds, 'duel').maps.map(m => m.key), ['duels']);
});

test('search finds places, maps and mix-ups, ignoring case and accents', () => {
  const rows = [
    row({actualRegion: 'Queensland', guessedRegion: 'New South Wales'}),
    row({actualRegion: 'New South Wales', guessedRegion: 'Queensland'}),
    row({actualCode: 'BR', guessedCode: 'BR', actualRegion: 'São Paulo', guessedRegion: 'Paraná', mapName: 'Brazil Test'}),
    row({noGuess: true, guessedCoordinates: null, guessedCode: '', guessedRegion: '', score: 0})
  ];
  const rounds = S.prepare(rows).rounds;
  const name = S.countryName;
  assert.equal(L.search(rounds, '', name).length, 4);
  assert.equal(L.search(rounds, 'sao paulo', name).length, 1);
  assert.equal(L.search(rounds, 'BRAZIL test', name).length, 1);
  assert.equal(L.search(rounds, 'australia', name).length, 3);
  assert.equal(L.search(rounds, 'queensland > new south wales', name).length, 1);
  assert.equal(L.search(rounds, 'new south wales → queensland', name).length, 1);
  assert.equal(L.search(rounds, 'no guess', name).length, 1);
  assert.equal(L.search(rounds, 'nothing like this', name).length, 0);
});

test('rounds sort by date, score or distance', () => {
  const rounds = S.prepare([row({score: 100, distance: 5e6}), row({score: 5000, distance: 10}), row({score: 2500, distance: null, noGuess: true})]).rounds;
  assert.deepEqual(L.sortRounds(rounds).map(r => r.score), [2500, 5000, 100]);
  assert.deepEqual(L.sortRounds(rounds, 'score', 'asc').map(r => r.score), [100, 2500, 5000]);
  assert.deepEqual(L.sortRounds(rounds, 'distance', 'desc').map(r => r.score), [100, 5000, 2500]);
});

test('time buckets: months for long spans, weeks from Monday for short ones', () => {
  const months = L.timeBuckets(Date.UTC(2025, 10, 20), Date.UTC(2026, 2, 28));
  assert.deepEqual(months.map(b => b.label), ['Nov 2025', 'Dec 2025', 'Jan 2026', 'Feb 2026', 'Mar 2026']);
  assert.equal(months[1].end, Date.UTC(2026, 0, 1));
  const weeks = L.timeBuckets(Date.UTC(2026, 0, 7), Date.UTC(2026, 0, 20));
  assert.deepEqual(weeks.map(b => b.start), [Date.UTC(2026, 0, 5), Date.UTC(2026, 0, 12), Date.UTC(2026, 0, 19)]);
  assert.match(weeks[0].label, /^Week of 5 Jan$/);
  assert.deepEqual(L.timeBuckets(5, 1), []);
});

test('trend points come from stats-core measures per period', () => {
  const rows = [row({playedAt: T0, score: 4000}), row({playedAt: T0 + DAY, score: 2000}), row({playedAt: T0 + 9 * DAY, score: 5000})];
  const t = L.trend(S, S.prepare(rows));
  assert.equal(t.length, 2);
  assert.deepEqual(t.map(p => [p.n, p.meanScore]), [[2, 3000], [1, 5000]]);
  assert.deepEqual(L.trend(S, S.prepare([])), []);
});

test('best and weakest places compare with the player\'s usual', () => {
  const rows = [
    ...Array.from({length: 12}, () => row({actualCode: 'SE', guessedCode: 'NO', actualRegion: '', guessedRegion: '', score: 1000, mapId: 'w', mapName: 'World'})),
    ...Array.from({length: 12}, () => row({actualCode: 'JP', guessedCode: 'JP', actualRegion: '', guessedRegion: '', score: 4900, mapId: 'w', mapName: 'World'})),
    ...Array.from({length: 12}, () => row({actualCode: 'FR', guessedCode: 'FR', actualRegion: '', guessedRegion: '', score: 3500, mapId: 'w', mapName: 'World'})),
    ...Array.from({length: 3}, () => row({actualCode: 'PE', guessedCode: 'CO', actualRegion: '', guessedRegion: '', score: 0, mapId: 'w', mapName: 'World'}))
  ];
  const bw = L.bestAndWeakest(S, S.prepare(rows));
  assert.deepEqual(bw.weakest.map(p => p.place.key), ['SE']);
  assert.deepEqual(bw.best.map(p => p.place.key), ['JP', 'FR']);
  assert.equal(bw.considered, 3); // Peru has too few rounds to be listed
  assert.equal(L.placeName(S, {label: 'Queensland', region: 'Queensland', country: 'AU'}), 'Queensland, Australia');
  assert.equal(L.placeName(S, {label: 'Queensland', region: 'Queensland', country: 'AU'}, false), 'Queensland');
});

test('progress turns into plain words', () => {
  assert.equal(L.progressText(null).fraction, null);
  assert.equal(L.progressText({phase: 'feed', gamesFound: 120}).detail, '120 games found so far');
  const games = L.progressText({phase: 'games', gamesFound: 200, gamesChecked: 50, roundsAdded: 240, skipped: 2, failed: 0});
  assert.equal(games.fraction, 0.25);
  assert.equal(games.detail, '50 games of 200 read · 240 new rounds · 2 skipped');
  const now = Date.UTC(2026, 0, 1);
  const paused = L.progressText({phase: 'paused', gamesFound: 10, gamesChecked: 4, retryAfter: now + 29200}, now);
  assert.equal(paused.state, 'paused');
  assert.equal(paused.retryAfter, 30);
  const stopped = L.progressText({phase: 'paused', retryAfter: 0}, now);
  assert.equal(stopped.state, 'stopped');
  assert.equal(stopped.retryAfter, 0);
  assert.equal(L.progressText({phase: 'paused', retryAfter: now - 5000}, now).state, 'stopped');
  assert.equal(L.progressText({phase: 'error', error: 'HTTP 401: sign in'}).title, 'Please sign in to GeoGuessr');
  assert.equal(L.progressText({phase: 'done', roundsAdded: 0}).title, 'Done: you are up to date');
  assert.equal(L.progressText({phase: 'done', roundsAdded: 1}).title, 'Done: 1 new round added');
});

test('map helpers: bounds with margin and diverging colours', () => {
  assert.deepEqual(M.bounds([]), {s: -58, n: 78, w: -180, e: 180});
  const b = M.bounds([{lat: -30, lng: 140}, {lat: -20, lng: 150}]);
  assert.ok(b.s < -30 && b.n > -20 && b.w < 140 && b.e > 150);
  assert.equal(M.excessColor(-5000, 1), 'rgba(56,189,148,1)');
  assert.equal(M.excessColor(5000, 1), 'rgba(240,102,86,1)');
  assert.equal(M.excessColor(0, 0.5), 'rgba(104,112,124,0.5)');
  assert.equal(M.lossColor(0, 1), 'rgba(56,189,148,1)');
});

test('20k prepared rounds reuse search text and respect a different name provider', () => {
  const data = S.prepare(Array.from({length: 20000}, () => row()));
  let calls = 0;
  const name = () => { calls++; return 'Example'; };
  assert.equal(L.search(data.rounds, 'example', name).length, 20000);
  const initial = calls;
  assert.equal(L.search(data.rounds, 'example queensland', name).length, 20000);
  assert.equal(calls, initial);
  assert.equal(L.search(data.rounds, 'example', S.countryName).length, 0);
  assert.equal(L.sortRounds(data.rounds)[0].id, data.rounds.at(-1).id);
});

test('invalid finite dates cannot trap the monthly trend in an endless loop', () => {
  assert.deepEqual(L.timeBuckets(1, 1e20), []);
  assert.equal(L.date(1e20), '–');
});

test('map ignores partial points, fits polar pins and cancels queued loads on destroy', async () => {
  const b = M.bounds([{lat: 89, lng: 1}, {lat: -40}]);
  assert.ok(b.n >= 89 && b.s < 89 && b.w < 1 && b.e > 1);
  let loads = 0, dots = 0;
  const ctx = {setTransform() {}, fillRect() {}, beginPath() {}, arc() { dots++; }, fill() {}};
  const canvas = {isConnected: true, style: {}, getContext: () => ctx, addEventListener() {}, removeEventListener() {}};
  const map = M.create({canvas, boundaries() { loads++; }});
  map.draw({style: 'dots', rounds: [...Array(20000).fill({lat: 89, lng: 1, lost: 500}), {lat: -40}]});
  map.destroy();
  await Promise.resolve();
  assert.equal(loads, 0);
  assert.equal(dots, 20000);
});

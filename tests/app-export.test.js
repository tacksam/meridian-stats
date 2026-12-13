const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../app/app-logic.js');

const base = {
  schema: 1, id: 'g1_1', gameId: 'g1', roundNumber: 1, kind: 'classic', mode: 'standard', mapId: 'm', mapName: 'Test, "quoted" map',
  rules: {forbidMoving: false, forbidRotating: false, forbidZooming: false, timeLimit: 0},
  actualCoordinates: {lat: -27.5, lng: 153}, guessedCoordinates: {lat: -33.9, lng: 151.2},
  actualCode: 'AU', guessedCode: 'AU', actualRegion: 'Queensland', guessedRegion: 'New South Wales',
  distance: 730000, score: 3100, scoreObserved: true, noGuess: false, playedAt: 1767225600000, timeSpentMs: 40000,
  panoramaId: null, heading: null, pitch: null, zoom: null, challengeId: null, damage: 0, source: 'sample'
};
// A tiny CSV reader for the checks (quoted cells, "" escapes, CRLF).
function parse(csv) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i];
    if (q) { if (c === '"' && csv[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\r' && csv[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; }
    else cell += c;
  }
  return rows;
}

test('JSON export writes the rows unchanged', () => {
  const rows = [base, {...base, id: 'g1_2', roundNumber: 2, extra: {nested: [1, 2]}}];
  assert.deepEqual(JSON.parse(L.toJSON(rows)), rows);
  assert.equal(L.toJSON([]), '[]\n');
});

test('CSV flattens nested fields with dots, in data-format order', () => {
  const [header, first] = parse(L.toCSV([base]));
  assert.deepEqual(header.slice(0, 12), ['schema', 'id', 'gameId', 'roundNumber', 'kind', 'mode', 'mapId', 'mapName',
    'rules.forbidMoving', 'rules.forbidRotating', 'rules.forbidZooming', 'rules.timeLimit']);
  assert.ok(header.includes('actualCoordinates.lat') && header.includes('guessedCoordinates.lng'));
  assert.equal(header[header.length - 1], 'source');
  const get = k => first[header.indexOf(k)];
  assert.equal(get('actualCoordinates.lat'), '-27.5');
  assert.equal(get('mapName'), 'Test, "quoted" map');
  assert.equal(get('panoramaId'), '');
  assert.equal(get('noGuess'), 'false');
});

test('CSV handles missing objects, extra fields and Duels opponents', () => {
  const noGuess = {...base, id: 'g2_1', guessedCoordinates: null, guessedCode: '', noGuess: true, score: 0, distance: null};
  const duel = {...base, id: 'd1_1', mode: 'duel', kind: 'duel', damage: -1200, opponent: {countryCode: 'NZ', score: 4300, distance: 90000}, custom: 'x'};
  const [header, ...lines] = parse(L.toCSV([base, noGuess, duel]));
  assert.ok(!header.includes('guessedCoordinates'), 'a null object adds no bare column');
  assert.ok(header.includes('opponent.countryCode'));
  assert.equal(header[header.length - 1], 'custom', 'unknown fields come last');
  const at = (line, k) => line[header.indexOf(k)];
  assert.equal(at(lines[1], 'guessedCoordinates.lat'), '');
  assert.equal(at(lines[0], 'opponent.score'), '');
  assert.equal(at(lines[2], 'opponent.score'), '4300');
  assert.equal(at(lines[2], 'damage'), '-1200', 'numbers are not treated as formulas');
  assert.equal(lines.length, 3);
});

test('CSV cells: quoting, newlines and formula-looking text', () => {
  assert.equal(L.csvCell(null), '');
  assert.equal(L.csvCell(undefined), '');
  assert.equal(L.csvCell(12.5), '12.5');
  assert.equal(L.csvCell('a,b'), '"a,b"');
  assert.equal(L.csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(L.csvCell('two\nlines'), '"two\nlines"');
  assert.equal(L.csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(L.csvCell('+1'), "'+1");
  assert.equal(L.csvCell('@map'), "'@map");
  assert.equal(L.csvCell([1, 2]), '"[1,2]"');
});

test('CSV of no rows still has a header; file names carry the date', () => {
  assert.match(L.toCSV([]), /^schema,id,gameId,/);
  assert.equal(L.exportName('csv', Date.UTC(2026, 11, 13, 10)), 'meridian-stats-2026-12-13.csv');
});

test('hostile map and region strings stay inert in exports and JSON round-trips', () => {
  const row = {...base, mapName: '</script><img src=x onerror="bad()">', actualRegion: '<svg/onload=bad()>'};
  assert.doesNotMatch(L.toJSON([row]), /[<>]/);
  // CSV keeps the text as it is: spreadsheets do not run HTML, only formulas are neutralised.
  assert.match(L.toCSV([row]), /<\/script>/);
  assert.deepEqual(JSON.parse(L.toJSON([row])), [row]);
});

test('formula guards handle whitespace, control prefixes, fullwidth operators and headers', () => {
  for (const s of ['  =123', '\n+1', '\uFEFF@foo', '\0-1', '＝1', '\ttext']) {
    const [header, line] = parse(L.toCSV([{[s]: s}]));
    assert.deepEqual(header, ["'" + s]);
    assert.deepEqual(line, header);
  }
});

test('unexpected account fields stay out of JSON and CSV', () => {
  const row = {...base, nick: 'private', userId: 'private', opponent: {score: 500, playerId: 'private', nickname: 'private'}};
  for (const out of [L.toCSV([row]), L.toJSON([row])]) assert.doesNotMatch(out, /private/);
  assert.deepEqual(JSON.parse(L.toJSON([row]))[0].opponent, {score: 500});
});

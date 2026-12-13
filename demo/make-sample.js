#!/usr/bin/env node
'use strict';
// Writes demo/sample-rounds.json: about 3,000 synthetic rounds in the row
// format of docs/data-format.md, for the demo page and screenshots. Nothing
// here comes from a real account. A fixed seed makes the file reproducible.
//
// The invented player is strong on big, distinctive countries and weaker on
// look-alikes (Slovakia/Slovenia, the Baltics, Cambodia/Thailand, ...), mixes
// up neighbouring regions (Queensland -> New South Wales, Ohio -> Indiana),
// does worse at short time limits, and slowly improves over the year.
// Every point is drawn inside the right country (and region) with a small
// point-in-polygon test over data/countries.geojson and data/regions.geojson.

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(__dirname, 'sample-rounds.json');
const SEED = 20261213;
const START = Date.UTC(2025, 9, 1);   // 1 Oct 2025
const END = Date.UTC(2026, 11, 1);    // 1 Dec 2026 (the demo shifts dates to end near today)

// ---- Random numbers (mulberry32) -----------------------------------------
let seed = SEED >>> 0;
function rand() {
  seed = (seed + 0x6D2B79F5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (a, b) => a + (b - a) * rand();
const chance = p => rand() < p;
function weighted(entries) { // [[value, weight], ...]
  const total = entries.reduce((s, e) => s + e[1], 0);
  let x = rand() * total;
  for (const [v, w] of entries) if ((x -= w) < 0) return v;
  return entries[entries.length - 1][0];
}
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const token = (n = 16) => Array.from({length: n}, () => ALNUM[Math.floor(rand() * ALNUM.length)]).join('');
const hex = n => Array.from({length: n}, () => '0123456789abcdef'[Math.floor(rand() * 16)]).join('');
const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-${'89ab'[Math.floor(rand() * 4)]}${hex(3)}-${hex(12)}`;

// ---- Geometry: our own small point-in-polygon ----------------------------
function inRing(lng, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lng < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function inPolygon(lng, lat, rings) { // first ring is the outline, the rest are holes
  if (!inRing(lng, lat, rings[0])) return false;
  for (let k = 1; k < rings.length; k++) if (inRing(lng, lat, rings[k])) return false;
  return true;
}
function bboxOf(geometry) {
  let w = 180, s = 90, e = -180, n = -90;
  const walk = c => {
    if (typeof c[0] === 'number') { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); }
    else c.forEach(walk);
  };
  walk(geometry.coordinates);
  return [w, s, e, n];
}
function contains(feature, lng, lat) {
  const b = feature.bbox;
  if (lng < b[0] || lng > b[2] || lat < b[1] || lat > b[3]) return false;
  const g = feature.geometry;
  if (g.type === 'Polygon') return inPolygon(lng, lat, g.coordinates);
  if (g.type === 'MultiPolygon') return g.coordinates.some(p => inPolygon(lng, lat, p));
  return false;
}
function km(a, b) {
  const rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
const round6 = v => Math.round(v * 1e6) / 1e6;

// ---- Boundaries ------------------------------------------------------------
const read = name => JSON.parse(fs.readFileSync(path.join(ROOT, 'data', `${name}.geojson`), 'utf8'));
const countryFeatures = new Map(); // code -> [feature]
for (const f of read('countries').features) {
  const p = f.properties, cc = /^[A-Z]{2}$/.test(p.ISO_A2_EH) ? p.ISO_A2_EH : /^[A-Z]{2}$/.test(p.ISO_A2) ? p.ISO_A2 : null;
  if (!cc || !f.geometry) continue;
  f.bbox ||= bboxOf(f.geometry);
  if (!countryFeatures.has(cc)) countryFeatures.set(cc, []);
  countryFeatures.get(cc).push(f);
}
const regionFeatures = new Map(); // code -> [feature]
for (const f of read('regions').features) {
  const cc = f.properties.country;
  if (!/^[A-Z]{2}$/.test(cc || '') || !f.geometry) continue;
  f.bbox ||= bboxOf(f.geometry);
  if (!regionFeatures.has(cc)) regionFeatures.set(cc, []);
  regionFeatures.get(cc).push(f);
}
const countryAt = (lng, lat, hint) => {
  if (hint && (countryFeatures.get(hint) || []).some(f => contains(f, lng, lat))) return hint;
  for (const [cc, fs_] of countryFeatures) if (fs_.some(f => contains(f, lng, lat))) return cc;
  return '';
};
const regionAt = (lng, lat, cc) => (regionFeatures.get(cc) || []).find(f => contains(f, lng, lat))?.properties.name || '';

// The main feature of a country (its largest bbox), so samples stay on the mainland.
function mainFeature(cc) {
  const list = countryFeatures.get(cc);
  if (!list) throw new Error(`No boundary for ${cc}`);
  return list.slice().sort((a, b) => area(b.bbox) - area(a.bbox))[0];
}
const area = b => (b[2] - b[0]) * (b[3] - b[1]);
function pointIn(feature, check = () => true) {
  const [w, s, e, n] = feature.bbox;
  for (let i = 0; i < 20000; i++) {
    const lng = between(w, e), lat = between(s, n);
    if (contains(feature, lng, lat) && check(lng, lat)) return {lat, lng};
  }
  throw new Error(`Could not sample a point in ${feature.properties.name || feature.properties.NAME}`);
}

// ---- Where rounds happen ---------------------------------------------------
// Region weights for the single-country maps (roughly where coverage is dense).
const SKIP_REGIONS = new Set(['Macquarie Island', 'Lord Howe Island', 'Ashmore and Cartier Islands', 'Jervis Bay Territory', 'Alaska', 'Hawaii']);
const REGION_WEIGHTS = {
  AU: {'New South Wales': 26, 'Victoria': 20, 'Queensland': 22, 'Western Australia': 12, 'South Australia': 9,
    'Tasmania': 5, 'Northern Territory': 4, 'Australian Capital Territory': 2},
  US: {'California': 10, 'Texas': 9, 'Florida': 6, 'New York': 5, 'Pennsylvania': 5, 'Ohio': 6, 'Indiana': 4, 'Illinois': 4,
    'Michigan': 4, 'Georgia': 5, 'Alabama': 3, 'North Carolina': 5, 'Virginia': 4, 'Oregon': 4, 'Washington': 4,
    'Colorado': 4, 'Utah': 3, 'Kansas': 4, 'Nebraska': 3, 'Oklahoma': 3, 'Arizona': 4, 'Montana': 2, 'Tennessee': 3,
    'Kentucky': 3, 'Missouri': 3, 'Minnesota': 3, 'Wisconsin': 3, 'Iowa': 3, 'Maine': 2, 'New Mexico': 2, 'Idaho': 2},
  BR: {'São Paulo': 15, 'Minas Gerais': 12, 'Paraná': 9, 'Santa Catarina': 8, 'Rio Grande do Sul': 8, 'Bahia': 8,
    'Goiás': 6, 'Rio de Janeiro': 6, 'Pernambuco': 4, 'Ceará': 4, 'Mato Grosso do Sul': 3, 'Mato Grosso': 3,
    'Espírito Santo': 3, 'Maranhão': 2, 'Pará': 2, 'Paraíba': 2, 'Piauí': 2, 'Tocantins': 2, 'Alagoas': 2, 'Sergipe': 1}
};
// Neighbouring regions this player confuses, and how often.
const REGION_MIXUPS = {
  AU: {'Queensland': [['New South Wales', 0.34]], 'New South Wales': [['Victoria', 0.16], ['Queensland', 0.06]],
    'Victoria': [['New South Wales', 0.12]], 'Western Australia': [['South Australia', 0.14], ['Northern Territory', 0.06]],
    'South Australia': [['Victoria', 0.18], ['Western Australia', 0.06]], 'Tasmania': [['Victoria', 0.16]],
    'Northern Territory': [['Western Australia', 0.22], ['Queensland', 0.1]]},
  US: {'Oregon': [['Washington', 0.26]], 'Kansas': [['Nebraska', 0.3]], 'Ohio': [['Indiana', 0.3]], 'Indiana': [['Ohio', 0.2]],
    'Georgia': [['Alabama', 0.26]], 'North Carolina': [['Virginia', 0.24]], 'Colorado': [['Utah', 0.18]],
    'Texas': [['Oklahoma', 0.1]], 'Kentucky': [['Tennessee', 0.25]], 'Iowa': [['Missouri', 0.2]]},
  BR: {'Paraná': [['Santa Catarina', 0.3]], 'Goiás': [['Minas Gerais', 0.26]], 'Bahia': [['Minas Gerais', 0.2]],
    'Santa Catarina': [['Rio Grande do Sul', 0.18]], 'Pernambuco': [['Paraíba', 0.25]]}
};
// World pool: [code, weight, chance of the right country at a relaxed pace].
const WORLD = [
  ['US', 8, 0.95], ['BR', 6, 0.93], ['RU', 6, 0.9], ['CA', 4, 0.85], ['AU', 4, 0.93], ['FR', 4, 0.88], ['JP', 4, 0.97],
  ['ES', 3, 0.8], ['PT', 1.5, 0.7], ['IT', 3, 0.85], ['DE', 3, 0.85], ['GB', 3, 0.9], ['SE', 2, 0.72], ['NO', 2, 0.78],
  ['FI', 2, 0.8], ['PL', 2.5, 0.82], ['CZ', 1.5, 0.7], ['SK', 1.5, 0.42], ['SI', 1, 0.48], ['HR', 1, 0.75], ['RO', 2, 0.62],
  ['BG', 1.5, 0.5], ['HU', 1.2, 0.6], ['ZA', 2.5, 0.88], ['BW', 1.2, 0.52], ['KE', 1.2, 0.66], ['UG', 1, 0.5],
  ['TH', 2.5, 0.82], ['KH', 1.2, 0.5], ['MY', 1.5, 0.6], ['ID', 3, 0.85], ['PH', 2, 0.85], ['MX', 3, 0.85],
  ['GT', 1, 0.5], ['CO', 1.5, 0.62], ['PE', 1.5, 0.66], ['EC', 1, 0.52], ['AR', 3, 0.85], ['CL', 2, 0.85],
  ['UY', 1, 0.45], ['IN', 2, 0.92], ['TR', 2, 0.85], ['NZ', 1.5, 0.78], ['EE', 0.8, 0.5], ['LV', 0.8, 0.42], ['LT', 0.8, 0.55]
];
const SKILL = new Map(WORLD.map(([cc, , p]) => [cc, p]));
// Look-alike countries this player guesses instead.
const LOOKALIKES = {
  SK: ['CZ', 'SI', 'HU'], SI: ['SK', 'HR'], CZ: ['SK', 'PL'], EE: ['LV', 'FI'], LV: ['LT', 'EE'], LT: ['LV', 'PL'],
  SE: ['NO', 'FI'], NO: ['SE'], FI: ['SE', 'EE'], BG: ['RO', 'RS'], RO: ['BG', 'HU'], HU: ['RO', 'SK'], HR: ['SI', 'RS'],
  KH: ['TH'], TH: ['KH', 'MY'], MY: ['ID', 'TH'], ID: ['MY', 'PH'], PH: ['ID'], GT: ['MX'], MX: ['GT', 'US'],
  CO: ['PE', 'EC'], PE: ['CO', 'EC', 'BO'], EC: ['PE', 'CO'], AR: ['UY', 'CL'], UY: ['AR'], CL: ['AR'],
  BW: ['ZA'], ZA: ['BW', 'LS'], KE: ['UG', 'TZ'], UG: ['KE', 'TZ'], PT: ['ES'], ES: ['PT'], IT: ['FR', 'HR'],
  FR: ['BE', 'ES'], DE: ['AT', 'CZ'], PL: ['CZ', 'LT'], GB: ['IE'], CA: ['US'], US: ['CA'], RU: ['UA', 'KZ'],
  AU: ['NZ', 'ZA'], NZ: ['AU'], BR: ['AR', 'UY'], JP: ['KR'], IN: ['BD', 'LK'], TR: ['GR', 'BG']
};

// Sample a point in a country, weighted by region when we know regions.
function pointInCountry(cc, weights) {
  const regions = (regionFeatures.get(cc) || []).filter(f => !SKIP_REGIONS.has(f.properties.name));
  const main = mainFeature(cc);
  const inCountry = (lng, lat) => (countryFeatures.get(cc) || []).some(f => contains(f, lng, lat));
  if (regions.length) {
    const entries = regions.map(f => [f, weights ? (weights[f.properties.name] || 0.5) : 1]);
    for (let i = 0; i < 50; i++) {
      const region = weighted(entries);
      try { return {...pointIn(region, inCountry), region: region.properties.name}; } catch { /* region outside the country file: try another */ }
    }
  }
  const p = pointIn(main);
  return {...p, region: regionAt(p.lng, p.lat, cc)};
}
function pointInRegion(cc, name) {
  const f = (regionFeatures.get(cc) || []).find(x => x.properties.name === name);
  if (!f) return null;
  const inCountry = (lng, lat) => (countryFeatures.get(cc) || []).some(g => contains(g, lng, lat));
  return {...pointIn(f, inCountry), region: name};
}

// A guess inside the right country: somewhere between the answer and a random
// point of the country, closer to the answer when the player knows it well.
function nearGuess(cc, actual, skill, weights) {
  for (let i = 0; i < 30; i++) {
    const far = pointInCountry(cc, weights), t = Math.pow(rand(), 1.6) * (1.15 - skill);
    const g = {lat: actual.lat + (far.lat - actual.lat) * t, lng: actual.lng + (far.lng - actual.lng) * t};
    if (countryAt(g.lng, g.lat, cc) === cc) return {...g, region: regionAt(g.lng, g.lat, cc)};
  }
  return actual;
}

// ---- Maps -------------------------------------------------------------------
const rules = (moving, timeLimit) => moving === 'moving'
  ? {forbidMoving: false, forbidRotating: false, forbidZooming: false, timeLimit}
  : moving === 'NM' ? {forbidMoving: true, forbidRotating: false, forbidZooming: false, timeLimit}
    : {forbidMoving: true, forbidRotating: true, forbidZooming: true, timeLimit};
const MAPS = [
  {mapId: 'sample-world-tour', mapName: 'World Tour', games: 150, scale: 14916.862, world: true, rules: () => rules('moving', 0)},
  {mapId: 'sample-rapid-world', mapName: 'Rapid World', games: 50, scale: 14916.862, world: true, rules: () => rules('NMPZ', 10)},
  {mapId: 'sample-australia-road-trip', mapName: 'Australia Road Trip', games: 110, scale: 4600, country: 'AU',
    rules: () => chance(0.25) ? rules('NM', 15) : rules('moving', 120)},
  {mapId: 'sample-usa-backroads', mapName: 'USA Backroads', games: 70, scale: 5200, country: 'US', rules: () => rules('NM', 60)},
  {mapId: 'sample-brazil-interior', mapName: 'Brazil Interior', games: 50, scale: 4900, country: 'BR', rules: () => rules('moving', 0)},
  {mapId: 'sample-ranked-world', mapName: 'Ranked World', games: 130, scale: 14916.862, world: true, duel: true,
    rules: () => chance(0.35) ? rules('NMPZ', 15) : rules('moving', 0)}
];

const scoreFor = (dKm, scale) => dKm < 0.025 ? 5000 : Math.round(5000 * Math.exp(-10 * dKm / scale));

function playRound(map, gameRules, progress) {
  const rushed = gameRules.timeLimit > 0 && gameRules.timeLimit <= 15;
  // Improves by about eight points of accuracy over the year; worse when rushed.
  const lift = 0.08 * progress - (rushed ? 0.16 : 0);
  const cc = map.country || weighted(WORLD.map(([c, w]) => [c, w]));
  const actual = pointInCountry(cc, REGION_WEIGHTS[cc]);
  const timeLimit = gameRules.timeLimit;
  const noGuess = rushed && chance(0.04);
  const timeSpentMs = noGuess ? timeLimit * 1000 : Math.round(Math.min(timeLimit ? timeLimit * 1000 - 200 : 1e9,
    rushed ? between(3000, timeLimit * 1000) : Math.exp(between(Math.log(12000), Math.log(110000)))));
  let guess = null;
  if (!noGuess) {
    const skill = Math.max(0.15, Math.min(0.99, (SKILL.get(cc) ?? 0.8) + lift + (map.country ? 0.05 : 0)));
    if (!chance(skill)) {
      const options = (LOOKALIKES[cc] || []).filter(c => countryFeatures.has(c));
      const other = options.length && chance(0.85) ? options[Math.floor(rand() * options.length)]
        : weighted(WORLD.filter(([c]) => c !== cc).map(([c, w]) => [c, w]));
      guess = pointInCountry(other, REGION_WEIGHTS[other]);
    } else {
      const mix = (REGION_MIXUPS[cc] || {})[actual.region];
      const mixedTo = mix && mix.find(([, p]) => chance(Math.max(0, p - lift * 0.5)));
      guess = (mixedTo && pointInRegion(cc, mixedTo[0])) || nearGuess(cc, actual, Math.min(0.97, skill), REGION_WEIGHTS[cc]);
    }
  }
  const dKm = guess ? km(actual, guess) : null;
  const score = guess ? scoreFor(dKm, map.scale) : 0;
  const guessedCode = guess ? countryAt(guess.lng, guess.lat) : '';
  return {cc, actual, guess, dKm, score, noGuess, timeSpentMs,
    guessedCode, guessedRegion: guess && guessedCode ? regionAt(guess.lng, guess.lat, guessedCode) : ''};
}

function opponentFor(round) {
  const right = chance(0.74);
  const others = LOOKALIKES[round.cc] || [];
  const countryCode = right ? round.cc : others.length && chance(0.6) ? others[Math.floor(rand() * others.length)]
    : weighted(WORLD.filter(([c]) => c !== round.cc).map(([c, w]) => [c, w]));
  const dKm = right ? Math.exp(between(Math.log(30), Math.log(900))) : between(700, 5000);
  return {countryCode, score: scoreFor(dKm, 14916.862), distance: Math.round(dKm * 1000)};
}

// ---- Games -------------------------------------------------------------------
const games = [];
for (const map of MAPS) for (let g = 0; g < map.games; g++) games.push({map, at: Math.round(between(START, END))});
games.sort((a, b) => a.at - b.at);

const rows = [];
for (const {map, at} of games) {
  const gameRules = map.rules();
  const duel = Boolean(map.duel);
  const challenge = !duel && chance(0.2);
  const gameId = duel ? uuid() : token();
  const n = duel ? 4 + Math.floor(rand() * 6) : 5;
  let clock = at;
  const progress = (at - START) / (END - START);
  for (let i = 1; i <= n; i++) {
    const r = playRound(map, gameRules, progress);
    const row = {
      schema: 1, id: `${gameId}_${i}`, gameId, roundNumber: i,
      kind: duel ? 'duel' : challenge ? 'challenge' : 'classic', mode: duel ? 'duel' : 'standard',
      mapId: map.mapId, mapName: map.mapName, rules: {...gameRules},
      actualCoordinates: {lat: round6(r.actual.lat), lng: round6(r.actual.lng)},
      guessedCoordinates: r.guess ? {lat: round6(r.guess.lat), lng: round6(r.guess.lng)} : null,
      actualCode: r.cc, guessedCode: r.guessedCode,
      actualRegion: r.actual.region || '', guessedRegion: r.guessedRegion || '',
      distance: r.dKm == null ? null : Math.round(r.dKm * 1000), score: r.score, scoreObserved: true, noGuess: r.noGuess,
      playedAt: clock, timeSpentMs: r.timeSpentMs,
      panoramaId: null, heading: null, pitch: null, zoom: null,
      challengeId: challenge ? token() : null,
      damage: 0, source: 'sample'
    };
    if (duel) {
      const op = opponentFor(r);
      row.opponent = op;
      row.damage = row.score - op.score;
    }
    rows.push(row);
    clock += r.timeSpentMs + Math.round(between(6000, 20000));
  }
}

fs.writeFileSync(OUT, '[\n' + rows.map(r => JSON.stringify(r)).join(',\n') + '\n]\n');
const countries = new Set(rows.map(r => r.actualCode));
console.log(`Wrote ${rows.length} rounds (${games.length} games, ${countries.size} countries) to ${path.relative(ROOT, OUT)}`);

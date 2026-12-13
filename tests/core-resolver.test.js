'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const resolver = require('../core/resolver.js');
const {metersBetween} = require('../core/rows.js');

const files = {};
const loads = [];
const load = async name => {
  loads.push(name);
  files[name] ??= JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', `${name}.geojson`), 'utf8'));
  return files[name];
};

test('regions are loaded only when first needed, and each file once', async () => {
  loads.length = 0;
  const r = resolver.create({load});
  assert.deepEqual(loads, []);
  await r.countryAt({lat: -27.47, lng: 153.02});
  await r.countryAt({lat: 48.85, lng: 2.35});
  assert.deepEqual(loads, ['countries']);
  await r.regionAt({lat: -27.47, lng: 153.02}, 'AU');
  await r.resolve({lat: 48.85, lng: 2.35}, '');
  assert.deepEqual(loads, ['countries', 'regions']);
});

test('countries and regions on land', async () => {
  const r = resolver.create({load});
  assert.deepEqual(await r.resolve({lat: -27.47, lng: 153.02}), {countryCode: 'AU', region: 'Queensland'});
  assert.deepEqual(await r.resolve({lat: -33.87, lng: 151.21}), {countryCode: 'AU', region: 'New South Wales'});
  assert.equal(await r.countryAt({lat: 48.85, lng: 2.35}), 'FR');
  assert.equal(await r.countryAt({lat: 64.1, lng: -21.9}), 'IS');
  // Norway's ISO_A2 is "-99" in Natural Earth: the ISO_A2_EH code is used.
  assert.equal(await r.countryAt({lat: 59.91, lng: 10.75}), 'NO');
  // Fiji and Chukotka cross the antimeridian.
  assert.equal(await r.countryAt({lat: -17.8, lng: 178.0}), 'FJ');
  assert.equal(await r.countryAt({lat: 65.5, lng: -179.5}), 'RU');
});

test('holes: enclaves are not their surrounding country', async () => {
  const r = resolver.create({load});
  assert.equal(await r.countryAt({lat: -29.31, lng: 27.48}), 'LS'); // Lesotho inside South Africa
  assert.equal(await r.countryAt({lat: -26.2, lng: 28.05}), 'ZA');
  assert.equal(await r.countryAt({lat: 43.94, lng: 12.45}), 'SM'); // San Marino inside Italy
  assert.equal(await r.countryAt({lat: 43.77, lng: 11.25}), 'IT');
  // Deep inside Lesotho, more than 25 km from South Africa: no South African region.
  assert.equal(await r.regionAt({lat: -29.6, lng: 28.4}, 'ZA'), '');
});

test('a reported code wins over the boundaries; the region is still looked up in it', async () => {
  const r = resolver.create({load});
  assert.deepEqual(await r.resolve({lat: -27.47, lng: 153.02}, 'au'), {countryCode: 'AU', region: 'Queensland'});
  assert.deepEqual(await r.resolve({lat: -27.47, lng: 153.02}, 'NZ'), {countryCode: 'NZ', region: ''});
  assert.deepEqual(await r.resolve({lat: -27.47, lng: 153.02}, 'not a code'), {countryCode: 'AU', region: 'Queensland'});
});

test('sea pins: the nearest country within 25 km, else none', async () => {
  const r = resolver.create({load});
  const near = {lat: -33.87, lng: 151.4};   // off Sydney, about 10 km out
  const far = {lat: -33.87, lng: 152.2};    // about 85 km out
  const coast = {lat: -33.87, lng: 151.29};
  assert.ok(metersBetween(near, coast) < 25000 && metersBetween(far, coast) > 25000);
  assert.deepEqual(await r.resolve(near), {countryCode: 'AU', region: 'New South Wales'});
  assert.deepEqual(await r.resolve(far), {countryCode: '', region: ''});
  assert.equal(await r.countryAt({lat: 0, lng: -150}), '');
  assert.equal(await r.countryAt({lat: -20, lng: 160}), '');
});

test('the 25 km limit is measured, not guessed: walking out from the coast', async () => {
  const r = resolver.create({load});
  // Due east from Sydney's coast; the first point without a country lies between 20 and 30 km out.
  const start = {lat: -33.87, lng: 151.29};
  const kmEast = km => ({lat: start.lat, lng: start.lng + km / (111.32 * Math.cos(start.lat * Math.PI / 180))});
  assert.equal(await r.countryAt(kmEast(15)), 'AU');
  assert.equal(await r.countryAt(kmEast(40)), '');
  let edge = null;
  for (let km = 15; km <= 40; km++) if (!(await r.countryAt(kmEast(km)))) { edge = km; break; }
  assert.ok(edge >= 20 && edge <= 30, `edge at ${edge} km`);
});

test('bad input gives empty answers; a failed load can be retried', async () => {
  const r = resolver.create({load});
  assert.equal(await r.countryAt(null), '');
  assert.equal(await r.countryAt({lat: 91, lng: 0}), '');
  assert.equal(await r.regionAt({lat: -27.47, lng: 153.02}, ''), '');
  assert.equal(await r.regionAt({lat: -27.47, lng: 153.02}, 'XX'), '');
  assert.throws(() => resolver.create({}), TypeError);

  let tries = 0;
  const flaky = resolver.create({load: async name => { if (tries++ === 0) throw new Error('offline'); return load(name); }});
  await assert.rejects(flaky.countryAt({lat: 48.85, lng: 2.35}), /offline/);
  assert.equal(await flaky.countryAt({lat: 48.85, lng: 2.35}), 'FR');
});

test('point-in-polygon on a synthetic square with a hole', async () => {
  const square = {type: 'FeatureCollection', features: [{
    type: 'Feature', properties: {ISO_A2_EH: '-99', ISO_A2: 'qq'},
    geometry: {type: 'Polygon', coordinates: [
      [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]],
      [[4.95, 4.95], [5.05, 4.95], [5.05, 5.05], [4.95, 5.05], [4.95, 4.95]]
    ]}
  }]};
  const r = resolver.create({load: async () => square});
  assert.equal(await r.countryAt({lat: 2, lng: 2}), 'QQ');
  assert.equal(await r.countryAt({lat: 5, lng: 5}), 'QQ', 'inside the hole, but its edge is within 25 km');
  assert.equal(await r.countryAt({lat: 5, lng: 15}), '');
  const big = {...square, features: [{...square.features[0], geometry: {type: 'Polygon', coordinates: [
    [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], [[2, 2], [8, 2], [8, 8], [2, 8], [2, 2]]
  ]}}]};
  const r2 = resolver.create({load: async () => big});
  assert.equal(await r2.countryAt({lat: 5, lng: 5}), '', 'deep inside a hole is outside');
  assert.equal(await r2.countryAt({lat: 1, lng: 5}), 'QQ');
});

test('unsplit dateline polygons with wrapped bounds and holes work on both sides', async () => {
  const ring = n => [[n,-3],[-n,-3],[-n,3],[n,3],[n,-3]];
  const feature = {properties: {ISO_A2: 'QQ', country: 'QQ', name: 'East'}, bbox: [178,-3,-178,3],
    geometry: {type: 'Polygon', coordinates: [ring(178), ring(179).map(([x,y]) => [x,y/3])]}};
  const r = resolver.create({load: async () => ({features: [feature]})});
  for (const lng of [178.5, -178.5]) assert.deepEqual(await r.resolve({lat: 0, lng}), {countryCode: 'QQ', region: 'East'});
  assert.equal(await r.countryAt({lat: 0, lng: 180}), '');
  assert.equal(await r.countryAt({lat: 0, lng: 0}), '');
  assert.equal(await r.countryAt({lat: 0, lng: -177.9}), 'QQ');
});

test('a remote island cannot create a phantom coast through an ocean', async () => {
  const square = x => [[[x,0],[x+2,0],[x+2,2],[x,2],[x,0]]];
  const r = resolver.create({load: async () => ({features: [{properties: {ISO_A2: 'QQ'},
    geometry: {type: 'MultiPolygon', coordinates: [square(-101), square(90)]}}]})});
  assert.equal(await r.countryAt({lat: 0, lng: 80}), '');
  for (const lat of [null, '', ' ', false]) assert.equal(await r.countryAt({lat, lng: 91}), '');
});

test('an enclave does not inherit the nearest region across a national border', async () => {
  const r = resolver.create({load});
  assert.equal(await r.regionAt({lat: 43.94, lng: 12.45}, 'IT'), '');
});

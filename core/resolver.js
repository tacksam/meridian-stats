(function (root) {
  'use strict';
  // Country and first-level region for a point, from the Natural Earth boundaries in data/.
  //
  // Point-in-polygon is a ray cast over each ring: a point is inside a polygon when it is
  // inside the outer ring and inside none of its holes (so Lesotho is not South Africa).
  // Bounding boxes skip almost every polygon before the ray cast. A pin in the sea takes the
  // nearest country whose border is within 25 km, so a guess just off the coast still counts
  // for that country; farther out it has no country ("").

  const CODE = /^[A-Z]{2}$/;
  const COAST_KM = 25;
  const KM_PER_DEG_LAT = 110.574;
  const KM_PER_DEG_LNG = 111.32;

  const code = value => {
    const c = typeof value === 'string' ? value.trim().toUpperCase() : '';
    return CODE.test(c) ? c : '';
  };

  function ringBox(ring) {
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
    for (const [x, y] of ring) {
      if (x < w) w = x; if (x > e) e = x;
      if (y < s) s = y; if (y > n) n = y;
    }
    return [w, s, e, n];
  }

  // Features as [{value, box, polygons: [{box, rings}]}], rings as arrays of [lng, lat].
  function index(geojson, valueOf) {
    const out = [];
    for (const feature of geojson?.features || []) {
      const geometry = feature?.geometry;
      const value = valueOf(feature?.properties || {});
      if (!geometry || !value) continue;
      const polygons = geometry.type === 'Polygon' ? [geometry.coordinates]
        : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
      const list = polygons.filter(rings => Array.isArray(rings) && rings.length && rings[0].length >= 4)
        .map(rings => {
          const box = ringBox(rings[0]);
          // Unsplit dateline rings and their holes share a continuous longitude axis.
          if (box[2] - box[0] > 180 && rings[0].some(([x, y], i) =>
            i && Math.abs(y) < 90 && Math.abs(x - rings[0][i - 1][0]) > 180)) {
            rings = rings.map(r => r.map(([x, y]) => [x < 0 ? x + 360 : x, y]));
            return {box: ringBox(rings[0]), rings, wrapped: true};
          }
          return {box, rings};
        });
      if (!list.length) continue;
      const box = Array.isArray(feature.bbox) && feature.bbox.length === 4 && feature.bbox[0] <= feature.bbox[2] && !list.some(p => p.wrapped) ? feature.bbox
        : list.reduce((b, p) => [Math.min(b[0], p.box[0]), Math.min(b[1], p.box[1]), Math.max(b[2], p.box[2]), Math.max(b[3], p.box[3])],
          [Infinity, Infinity, -Infinity, -Infinity]);
      out.push({value, box, polygons: list});
    }
    return out;
  }

  const inBox = (box, x, y, padX = 0, padY = 0) =>
    x >= box[0] - padX && x <= box[2] + padX && y >= box[1] - padY && y <= box[3] + padY;

  // Ray cast: count edges crossed by a ray from (x, y) towards +x.
  function inRing(ring, x, y) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function inPolygon(polygon, x, y) {
    if (polygon.wrapped && x < 0) x += 360;
    if (!inBox(polygon.box, x, y) || !inRing(polygon.rings[0], x, y)) return false;
    for (let h = 1; h < polygon.rings.length; h++) if (inRing(polygon.rings[h], x, y)) return false;
    return true;
  }

  const contains = (feature, x, y) =>
    (inBox(feature.box, x, y) || (feature.box[2] > 180 && inBox(feature.box, x + 360, y))) &&
    feature.polygons.some(p => inPolygon(p, x, y));

  // Kilometres from (x, y) to the nearest edge of a feature, on a flat projection centred on
  // the point (accurate enough at a 25 km scale). Longitudes are wrapped across 180°.
  function kmToFeature(feature, x, y) {
    const kx = KM_PER_DEG_LNG * Math.max(Math.cos(y * Math.PI / 180), 0.01);
    const ky = KM_PER_DEG_LAT;
    const px = lng => { let d = lng - x; if (d > 180) d -= 360; else if (d < -180) d += 360; return d * kx; };
    let best = Infinity;
    for (const polygon of feature.polygons) {
      for (const ring of polygon.rings) {
        for (let i = 1; i < ring.length; i++) {
          const ax = px(ring[i - 1][0]), ay = (ring[i - 1][1] - y) * ky;
          const bx = px(ring[i][0]), by = (ring[i][1] - y) * ky;
          const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
          // Independently wrapped endpoints can form a fictitious edge
          // across the query point on the opposite side of the globe.
          if (Math.abs(dx) > 180 * kx) continue;
          const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
          const d = Math.hypot(ax + t * dx, ay + t * dy);
          if (d < best) best = d;
        }
      }
    }
    return best;
  }

  // The value of the feature containing the point, else of the nearest one within COAST_KM, else "".
  function locate(features, x, y) {
    for (const feature of features) if (contains(feature, x, y)) return feature.value;
    const padY = COAST_KM / KM_PER_DEG_LAT;
    const padX = Math.min(360, COAST_KM / (KM_PER_DEG_LNG * Math.max(Math.cos(y * Math.PI / 180), 0.01)));
    let best = '', bestKm = COAST_KM;
    for (const feature of features) {
      const box = feature.box;
      const near = inBox(box, x, y, padX, padY) || inBox(box, x + 360, y, padX, padY) || inBox(box, x - 360, y, padX, padY);
      if (!near) continue;
      const km = kmToFeature(feature, x, y);
      if (km <= bestKm) { bestKm = km; best = feature.value; }
    }
    return best;
  }

  const countryCodeOf = props => code(props.ISO_A2_EH) || code(props.ISO_A2);

  function validPoint(p) {
    const coordinate = v => typeof v === 'string' && v.trim() ? Number(v) : v;
    const lat = coordinate(p?.lat), lng = coordinate(p?.lng);
    return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? {lat, lng} : null;
  }

  // load(name) → Promise<GeoJSON> for "countries" or "regions". Each file is loaded once, on first use.
  function create({load} = {}) {
    if (typeof load !== 'function') throw new TypeError('resolver.create needs a load(name) function');
    let countries = null, regions = null;
    const countryIndex = () => countries || (countries = Promise.resolve(load('countries')).then(g => index(g, countryCodeOf))
      .catch(error => { countries = null; throw error; }));
    const regionIndex = () => regions || (regions = Promise.resolve(load('regions')).then(g => {
      const byCountry = new Map();
      for (const f of g?.features || []) {
        const cc = code(f?.properties?.country), name = f?.properties?.name;
        if (!cc || typeof name !== 'string' || !name) continue;
        if (!byCountry.has(cc)) byCountry.set(cc, []);
        byCountry.get(cc).push(f);
      }
      const out = new Map();
      for (const [cc, list] of byCountry) out.set(cc, index({features: list}, props => props.name));
      return out;
    }).catch(error => { regions = null; throw error; }));

    // ISO alpha-2 code of the country at the point, "" when none within 25 km.
    async function countryAt(point) {
      const p = validPoint(point);
      if (!p) return '';
      return locate(await countryIndex(), p.lng, p.lat);
    }

    // First-level region name inside the given country at the point (nearest within 25 km), "" when unknown.
    async function regionAt(point, countryCode) {
      const p = validPoint(point), cc = code(countryCode);
      if (!p || !cc) return '';
      const list = (await regionIndex()).get(cc);
      if (!list) return '';
      const region = locate(list, p.lng, p.lat);
      // A neighbouring country's enclave is not a sea pin near the coast.
      if (region && !list.some(f => contains(f, p.lng, p.lat)) &&
          (await countryIndex()).some(f => f.value !== cc && contains(f, p.lng, p.lat))) return '';
      return region;
    }

    // {countryCode, region}. GeoGuessr's own code wins when it gives one.
    async function resolve(point, reportedCode) {
      const countryCode = code(reportedCode) || await countryAt(point);
      const region = countryCode ? await regionAt(point, countryCode) : '';
      return {countryCode, region};
    }

    return {resolve, countryAt, regionAt};
  }

  const api = {create, COAST_KM};
  (root.MeridianStats = root.MeridianStats || {}).resolver = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

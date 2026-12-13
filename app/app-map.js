(function (root) {
  'use strict';
  // The Mistakes map: an equirectangular canvas (longitudes scaled by the
  // cosine of the middle latitude) fitted to the chosen rounds. "Areas" colours
  // grid squares by points lost against the player's usual (diverging, full
  // colour at ±1,000 per round); "Every round" draws one dot per round by
  // points lost. Region borders appear when the view is no wider than a big
  // country. Click, or move the crosshair with the arrow keys and press Enter,
  // to pick a spot. Adapted from Meridian's own Mistakes page.

  const COLORS = {
    sea: '#0c1117', land: '#18202a', border: '#2f3a48', region: 'rgba(214,224,238,.22)',
    mark: '#f4f6fa', better: [56, 189, 148], mid: [104, 112, 124], worse: [240, 102, 86]
  };
  const LOSS_STOPS = [[56, 189, 148], [236, 180, 72], [240, 102, 86]];

  function lossColor(lost, alpha) { // green (0) → amber (2,500) → coral (5,000)
    const t = Math.max(0, Math.min(1, lost / 5000));
    const [a, b, u] = t < 0.5 ? [LOSS_STOPS[0], LOSS_STOPS[1], t * 2] : [LOSS_STOPS[1], LOSS_STOPS[2], (t - 0.5) * 2];
    return `rgba(${a.map((v, i) => Math.round(v + (b[i] - v) * u)).join(',')},${alpha})`;
  }
  function excessColor(excess, alpha) { // better than usual → mid grey → worse
    const t = Math.max(-1, Math.min(1, excess / 1000)), to = t < 0 ? COLORS.better : COLORS.worse, u = Math.abs(t);
    return `rgba(${COLORS.mid.map((v, i) => Math.round(v + (to[i] - v) * u)).join(',')},${alpha})`;
  }
  function bboxOf(f) {
    if (f.bbox) return f.bbox;
    let w = 180, s = 90, e = -180, n = -90;
    const walk = c => { if (typeof c[0] === 'number') { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); } else c.forEach(walk); };
    try { walk(f.geometry.coordinates); } catch { return null; }
    return (f.bbox = [w, s, e, n]);
  }
  // Bounds of the rounds with a margin; the world when there are none.
  function bounds(rounds) {
    let s = 90, n = -90, w = 180, e = -180;
    for (const r of rounds) if (Number.isFinite(r.lat) && Number.isFinite(r.lng)) {
      s = Math.min(s, r.lat); n = Math.max(n, r.lat); w = Math.min(w, r.lng); e = Math.max(e, r.lng);
    }
    if (s > n) return {s: -58, n: 78, w: -180, e: 180};
    const padLat = Math.max(1.5, (n - s) * 0.08), padLng = Math.max(1.5, (e - w) * 0.08);
    return {s: Math.max(-90, s - padLat), n: Math.min(90, n + padLat), w: Math.max(-180, w - padLng), e: Math.min(180, e + padLng)};
  }

  // create({canvas, boundaries(name) → Promise<GeoJSON>, onSpot(spot), onHint(text)})
  function create({canvas, boundaries, onSpot, onHint}) {
    let geo = {countries: null, regions: null}, loading = {};
    let last = null, frame = null, cursor = null;

    function load(name) {
      if (geo[name] || loading[name] || !boundaries) return;
      loading[name] = Promise.resolve().then(() => last && boundaries(name))
        .then(g => { geo[name] = (g && g.features) || []; if (last) draw(last); })
        .catch(() => { geo[name] = []; });
    }

    // opts: {rounds, byId, highlight: Set|null, spot, radiusKm, style: 'areas'|'dots'}
    function draw(opts) {
      last = opts;
      if (!canvas.isConnected) return;
      load('countries');
      const dpr = root.devicePixelRatio || 1;
      const W = Math.max(280, canvas.clientWidth || 720), H = Math.round(W * (W < 560 ? 0.72 : 0.5));
      if (canvas.width !== Math.round(W * dpr)) canvas.width = Math.round(W * dpr);
      if (canvas.height !== Math.round(H * dpr)) canvas.height = Math.round(H * dpr);
      canvas.style.height = `${H}px`;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = COLORS.sea; ctx.fillRect(0, 0, W, H);

      const b = bounds(opts.rounds);
      const k = Math.cos(((b.n + b.s) / 2) * Math.PI / 180);
      const scale = Math.min(W / ((b.e - b.w) * k), H / (b.n - b.s));
      const cx = (b.w + b.e) / 2, cy = (b.n + b.s) / 2;
      const x = lng => W / 2 + (lng - cx) * k * scale, y = lat => H / 2 - (lat - cy) * scale;
      frame = {W, H, scale, x, y, toLatLng: (px, py) => ({lat: cy - (py - H / 2) / scale, lng: cx + (px - W / 2) / (k * scale)})};
      const vis = {w: cx - W / 2 / (k * scale), e: cx + W / 2 / (k * scale), s: cy - H / 2 / scale, n: cy + H / 2 / scale};
      const inView = bb => !bb || !(bb[2] < vis.w || bb[0] > vis.e || bb[3] < vis.s || bb[1] > vis.n);
      const ring = coords => { coords.forEach(([lng, lat], i) => i ? ctx.lineTo(x(lng), y(lat)) : ctx.moveTo(x(lng), y(lat))); ctx.closePath(); };
      const shape = g => { if (!g) return; if (g.type === 'Polygon') g.coordinates.forEach(ring); else if (g.type === 'MultiPolygon') g.coordinates.forEach(p => p.forEach(ring)); };

      if (geo.countries) {
        ctx.beginPath();
        for (const f of geo.countries) if (inView(bboxOf(f))) shape(f.geometry);
        ctx.fillStyle = COLORS.land; ctx.fill('evenodd');
        ctx.strokeStyle = COLORS.border; ctx.lineWidth = 0.8; ctx.stroke();
      }
      const regional = vis.e - vis.w <= 110;
      if (regional) load('regions');

      const pts = opts.rounds.filter(r => Number.isFinite(r.lat) && Number.isFinite(r.lng));
      const highlight = opts.highlight && opts.highlight.size ? opts.highlight : null;
      const rad = pts.length > 3000 ? 2 : pts.length > 800 ? 2.6 : 3.4;
      if (opts.style === 'dots') {
        for (const r of pts) {
          if (highlight && highlight.has(r.id)) continue;
          ctx.fillStyle = lossColor(r.lost, highlight ? 0.16 : 0.72);
          ctx.beginPath(); ctx.arc(x(r.lng), y(r.lat), rad, 0, 7); ctx.fill();
        }
        onHint && onHint('Each dot is one round, coloured by the points it cost. Click anywhere for your rounds near that spot.');
      } else {
        // Points lost against usual, per grid square with 3 or more rounds; fainter squares have fewer.
        const cellPx = Math.round((pts.length > 2000 ? 16 : pts.length > 500 ? 22 : 30) * Math.max(0.6, Math.min(1, W / 900))), cells = new Map();
        for (const r of pts) {
          const key = `${Math.floor(x(r.lng) / cellPx)}:${Math.floor(y(r.lat) / cellPx)}`;
          const c = cells.get(key) || {n: 0, excess: 0};
          c.n++; c.excess += r.lost - (r.expected ?? r.lost); cells.set(key, c);
        }
        for (const [key, c] of cells) {
          if (c.n < 3) continue;
          const [i, j] = key.split(':').map(Number);
          ctx.fillStyle = excessColor(c.excess / c.n, Math.min(0.92, 0.38 + c.n / 30) * (highlight ? 0.5 : 1));
          ctx.fillRect(i * cellPx + 1, j * cellPx + 1, cellPx - 2, cellPx - 2);
        }
        onHint && onHint('Each square: your rounds there (3 or more) against your usual result. Fainter squares have fewer rounds. Click anywhere for your rounds near that spot.');
      }
      if (regional && geo.regions) {
        ctx.beginPath();
        for (const f of geo.regions) if (inView(bboxOf(f))) shape(f.geometry);
        ctx.strokeStyle = COLORS.region; ctx.lineWidth = 0.8; ctx.setLineDash([3, 3]); ctx.stroke(); ctx.setLineDash([]);
      }
      if (highlight) for (const id of highlight) {
        const r = opts.byId.get(id);
        if (!Number.isFinite(r?.lat) || !Number.isFinite(r.lng)) continue;
        ctx.fillStyle = lossColor(r.lost, 1);
        ctx.beginPath(); ctx.arc(x(r.lng), y(r.lat), rad + 1.6, 0, 7); ctx.fill();
        ctx.strokeStyle = COLORS.mark; ctx.lineWidth = 1; ctx.stroke();
      }
      if (opts.spot) cross(ctx, x(opts.spot.lng), y(opts.spot.lat), opts.radiusKm ? (opts.radiusKm / 111) * scale : 0);
      if (cursor && canvas.getRootNode().activeElement === canvas) {
        ctx.globalAlpha = 0.85; cross(ctx, x(cursor.lng), y(cursor.lat), 0, 10); ctx.globalAlpha = 1;
      }
    }
    function cross(ctx, px, py, r, size = 7) {
      ctx.strokeStyle = COLORS.mark; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(px - size, py); ctx.lineTo(px + size, py); ctx.moveTo(px, py - size); ctx.lineTo(px, py + size); ctx.stroke();
      if (r) { ctx.beginPath(); ctx.arc(px, py, r, 0, 7); ctx.setLineDash([4, 4]); ctx.stroke(); ctx.setLineDash([]); }
    }
    const valid = s => s && Math.abs(s.lat) <= 90 && Math.abs(s.lng) <= 180;

    function onClick(event) {
      if (!frame) return;
      const rect = canvas.getBoundingClientRect();
      const spot = frame.toLatLng((event.clientX - rect.left) * frame.W / rect.width, (event.clientY - rect.top) * frame.H / rect.height);
      if (valid(spot)) { cursor = spot; onSpot && onSpot(spot); }
    }
    // Keyboard: arrows move the crosshair (Shift for bigger steps), Enter or Space picks the spot.
    function onKey(event) {
      if (!frame) return;
      const step = (event.shiftKey ? 60 : 16) / frame.scale;
      const move = {ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [1, 0], ArrowDown: [-1, 0]}[event.key];
      if (move) {
        event.preventDefault();
        cursor ||= frame.toLatLng(frame.W / 2, frame.H / 2);
        cursor = {lat: Math.max(-85, Math.min(85, cursor.lat + move[0] * step)), lng: Math.max(-180, Math.min(180, cursor.lng + move[1] * step))};
        if (last) draw(last);
      } else if ((event.key === 'Enter' || event.key === ' ') && valid(cursor || frame.toLatLng(frame.W / 2, frame.H / 2))) {
        event.preventDefault();
        cursor ||= frame.toLatLng(frame.W / 2, frame.H / 2);
        onSpot && onSpot(cursor);
      }
    }
    const redraw = () => { if (last) draw(last); };
    let timer = null;
    const onResize = () => { clearTimeout(timer); timer = setTimeout(redraw, 120); };
    canvas.addEventListener('click', onClick);
    canvas.addEventListener('keydown', onKey);
    canvas.addEventListener('focus', redraw);
    canvas.addEventListener('blur', redraw);
    root.addEventListener && root.addEventListener('resize', onResize);
    return {
      draw, redraw,
      resetCursor() { cursor = null; },
      destroy() {
        last = null;
        clearTimeout(timer);
        canvas.removeEventListener('click', onClick);
        canvas.removeEventListener('keydown', onKey);
        canvas.removeEventListener('focus', redraw);
        canvas.removeEventListener('blur', redraw);
        root.removeEventListener && root.removeEventListener('resize', onResize);
      }
    };
  }

  const api = {create, bounds, lossColor, excessColor};
  (root.MeridianStats = root.MeridianStats || {}).appMap = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

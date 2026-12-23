/* L-Tech Waypoint — fuel.js
 * "Add fuel stop": pure helpers (no DOM, no network; storage only through a store handed in, for the one-time station
 * clean-up). The app owns every call; this file owns the maths:
 * where to look for stations along the remaining route, which legs may take a fuel stop, how many Places searches
 * are allowed, the permanent station memory merge, and the choice of the lowest-detour insertion.
 *
 * Points are {lat, lng, ...}. Distances are straight-line (haversine) km. Travel times handed to pickInsertion are minutes.
 * A "route" is {origin:{lat,lng,id?}, stops:[{id, lat, lng, status?, urgent?}], end:{lat,lng,id?,urgent?}}:
 * stops in visit order, status 'done' / 'skipped' = no longer ahead, urgent = an urgent delivery is still pending there.
 * Exports via module.exports (node) or window.Fuel.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Fuel = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const R_KM = 6371;
  const rad = Math.PI / 180;
  const DAILY_GUARD = 140;
  const REUSE_MS = 10 * 60000;
  const FUEL_ID = '__fuel__';
  const MAX_FUEL_ROWS = 10;       // item 76: stations priced with real TomTom times per search
  const FUEL_EXTRA_REQUESTS = 20; // item 76: a search may make (legs of the remaining route) + 20 TomTom requests

  function haversineKm(a, b) {
    const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(x)));
  }

  // Extra distance of going A -> S -> B instead of A -> B (straight line, km).
  function corridorDetourKm(A, S, B) {
    return haversineKm(A, S) + haversineKm(S, B) - haversineKm(A, B);
  }

  // n indices spread evenly over 0..len-1 (always the first and the last when n >= 2). n === 1: the middle one.
  function evenIndices(len, n) {
    if (n >= len) return Array.from({ length: len }, (_, i) => i);
    if (n <= 0) return [];
    if (n === 1) return [Math.floor((len - 1) / 2)];
    const out = [];
    for (let i = 0; i < n; i++) out.push(Math.round(i * (len - 1) / (n - 1)));
    return out.filter((v, i) => i === 0 || v !== out[i - 1]);
  }
  const thinEvenly = (arr, n) => evenIndices(arr.length, n).map((i) => arr[i]);

  // Points along the remaining route: every route point (origin, stops, end) plus points every spacingKm along the straight
  // line of each leg. No two kept points are closer than spacingKm / 2 (route points win over interpolated ones). Over the cap,
  // the list is thinned evenly along the route (not cut off at the end).
  // Item 76: shapes[i] (optional) = the road shape of leg i (point i -> i + 1); a leg with a shape gets its points along the road
  // (every spacingKm, Fuel.alongPoints), a leg without one along the straight line as before.
  function samplePoints(routePoints, spacingKm, max, shapes) {
    spacingKm = spacingKm || 4;
    max = max == null ? 50 : max;
    const all = routePoints || [];
    const pts = all.filter((p) => p && isFinite(p.lat) && isFinite(p.lng));
    const raw = []; // {lat, lng, own: route point?}
    pts.forEach((p, i) => {
      raw.push({ lat: p.lat, lng: p.lng, own: true });
      const q = pts[i + 1];
      if (!q) return;
      const sh = shapes && pts.length === all.length ? shapes[i] : null;
      if (Array.isArray(sh) && sh.length >= 2) { alongPoints(sh, spacingKm).forEach((r) => raw.push({ lat: r.lat, lng: r.lng, own: false })); return; }
      const L = haversineKm(p, q);
      for (let k = 1; k * spacingKm < L - 1e-9; k++) {
        const f = (k * spacingKm) / L;
        raw.push({ lat: p.lat + (q.lat - p.lat) * f, lng: p.lng + (q.lng - p.lng) * f, own: false });
      }
    });
    const keep = new Array(raw.length).fill(false);
    const kept = [];
    const far = (p) => kept.every((k) => haversineKm(k, p) >= spacingKm / 2 - 1e-9);
    [true, false].forEach((own) => raw.forEach((p, i) => {
      if (p.own === own && far(p)) { keep[i] = true; kept.push(p); }
    }));
    const out = raw.filter((p, i) => keep[i]).map((p) => ({ lat: p.lat, lng: p.lng }));
    return out.length > max ? thinEvenly(out, max) : out;
  }

  // ---------- item 76 (11 Dec 2026): the real road ----------
  // A road shape is [{lat, lng}] along the road TomTom drives for one leg (Providers.routeLeg with {shape: true}).
  // Distances on a shape use a flat local projection (km); at Klang Valley distances the error is well under 1%.
  function xy(p, lat0) { return { x: p.lng * rad * R_KM * Math.cos(lat0 * rad), y: p.lat * rad * R_KM }; }
  // km from point p to the segment a-b
  function pointSegKm(p, a, b) {
    const lat0 = (a.lat + b.lat) / 2, P = xy(p, lat0), A = xy(a, lat0), B = xy(b, lat0);
    const dx = B.x - A.x, dy = B.y - A.y, L2 = dx * dx + dy * dy;
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((P.x - A.x) * dx + (P.y - A.y) * dy) / L2)) : 0;
    return Math.hypot(P.x - (A.x + t * dx), P.y - (A.y + t * dy));
  }
  // km from p to the nearest point of the road (null without a usable shape)
  function offRoadKm(p, shape) {
    if (!p || !Array.isArray(shape) || !shape.length) return null;
    if (shape.length === 1) return haversineKm(p, shape[0]);
    let best = Infinity;
    for (let i = 0; i + 1 < shape.length; i++) { const d = pointSegKm(p, shape[i], shape[i + 1]); if (d < best) best = d; }
    return best;
  }
  // points every spacingKm along a shape, its first and last point excluded (the route points stand there)
  function alongPoints(shape, spacingKm) {
    const out = [];
    if (!Array.isArray(shape) || shape.length < 2 || !(spacingKm > 0)) return out;
    let next = spacingKm, run = 0;
    for (let i = 0; i + 1 < shape.length; i++) {
      const a = shape[i], b = shape[i + 1], L = haversineKm(a, b);
      while (L > 0 && run + L >= next - 1e-9) {
        const f = (next - run) / L;
        out.push({ lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f });
        next += spacingKm;
      }
      run += L;
    }
    if (out.length && haversineKm(out[out.length - 1], shape[shape.length - 1]) < spacingKm / 2 - 1e-9) out.pop();
    return out;
  }
  // TomTom's points thinned: the first, the last, and in between only points at least minM metres from the last one kept
  function thinShape(points, minM) {
    const pts = (points || []).filter((p) => p && isFinite(p.lat) && isFinite(p.lng));
    if (pts.length <= 2) return pts.map((p) => ({ lat: p.lat, lng: p.lng }));
    const km = (minM == null ? 30 : minM) / 1000, out = [{ lat: pts[0].lat, lng: pts[0].lng }];
    for (let i = 1; i < pts.length - 1; i++) if (haversineKm(out[out.length - 1], pts[i]) >= km) out.push({ lat: pts[i].lat, lng: pts[i].lng });
    out.push({ lat: pts[pts.length - 1].lat, lng: pts[pts.length - 1].lng });
    return out;
  }
  // The road shapes PLAN fetched (its live check of the chosen order), in memory until the app closes. Key: saved place ids
  // "a>b" (a point that is not a saved place is never stored). At most max entries; the oldest goes first.
  function roadStore(max) {
    max = max || 200;
    const map = new Map();
    const k = (a, b) => (a == null || b == null || a === b ? null : String(a) + '>' + String(b));
    return {
      get(a, b) { const key = k(a, b); return key && map.has(key) ? map.get(key) : null; },
      put(a, b, shape) {
        const key = k(a, b);
        if (!key || !Array.isArray(shape) || shape.length < 2) return;
        map.delete(key); map.set(key, shape);
        while (map.size > max) map.delete(map.keys().next().value);
      },
      size() { return map.size; },
    };
  }
  // How far a candidate's station is from its leg's road, in km. With the leg's shape: the distance to that road. Without (the
  // fallback, or a leg that has none): the distance to the straight line A -> B, as if it were the road, so stations on legs
  // with and without a road are compared in the same unit (km off the way).
  // shapes[legIndex] = the shape of route leg legIndex (point legIndex -> legIndex + 1) or null.
  function offKmOf(c, shapes) {
    const sh = shapes && shapes[c.legIndex];
    const d = Array.isArray(sh) && sh.length >= 2 ? offRoadKm(c.station, sh) : null;
    return d != null ? d : offRoadKm(c.station, [c.a, c.b]);
  }
  // the estimated added minutes from that distance: in and back out (2 x off), road factor, at the leg's speed
  function estAddedOff(offKm, a, b, speedOf, roadFactor) {
    const rf = roadFactor || 1.3, v = Math.max(1, Number(speedOf ? speedOf(haversineKm(a, b)) : 40) || 40);
    return 2 * Math.max(0, offKm) * rf / v * 60;
  }

  // ---------- road note 79 (block AD): which side of the road, how far ahead, and what Google was already asked ----------
  const ON_SIDE_KM = 0.2;   // "On your side": the pin is at most this far from the leg's road,
  const ON_SIDE_MIN = 4;    // kept for older records only: since road notes 103 / 104 (17 Dec, his option A) the minutes no longer decide
  // "On your side" - a highway-side pin costs TomTom 8-12 extra minutes through the interchanges though he simply turns in. The
  // row still shows TomTom's "+N min". On-side = it stands LEFT of the direction of travel (Malaysia drives on the left: in and back out with no U-turn).
  // Where a point stands against a road shape: {offKm, alongKm (distance along the road to the nearest point), side 'left' |
  // 'right', behind (before the road's first point)}. null without a usable shape (2+ points).
  function sideOf(p, shape) {
    if (!p || !Array.isArray(shape) || shape.length < 2) return null;
    let best = null, run = 0;
    for (let i = 0; i + 1 < shape.length; i++) {
      const a = shape[i], b = shape[i + 1], lat0 = (a.lat + b.lat) / 2, P = xy(p, lat0), A = xy(a, lat0), B = xy(b, lat0);
      const dx = B.x - A.x, dy = B.y - A.y, L2 = dx * dx + dy * dy, L = Math.sqrt(L2);
      if (L2 > 0) {
        const raw = ((P.x - A.x) * dx + (P.y - A.y) * dy) / L2, t = Math.max(0, Math.min(1, raw));
        const d = Math.hypot(P.x - (A.x + t * dx), P.y - (A.y + t * dy));
        if (!best || d < best.offKm - 1e-12) best = { offKm: d, alongKm: run + t * L, side: dx * (P.y - A.y) - dy * (P.x - A.x) >= 0 ? 'left' : 'right', behind: i === 0 && raw < 0 };
      }
      run += L;
    }
    return best;
  }
  // Left of travel, not behind, within ON_SIDE_KM of the road: only such a station can be "on your side" (road note 120: it must
  // also have a yes, info.ok, from one of the three sources below).
  const leftNear = (info) => !!(info && !info.behind && info.side === 'left' && info.offKm <= ON_SIDE_KM + 1e-9);
  // Is a priced row "on your side"? info = sideOf(station, its leg's road) with .ok (true / false / null = not known) from sideVerdict.
  function onSide(row, info) { return !!(row && leftNear(info) && info.ok === true); } // whatever the minutes (road notes 103 / 104)

  // ---------- road note 120 (23 Dec): can he turn in from his own road and drive straight back out onto it? ----------
  // One short trip start > station > end against the same stretch of road without it. Start HOP_BEFORE_KM before the station on the
  // leg's own road (a rest area's slip road begins well before it), end HOP_AFTER_KM after it, both cut at the leg's ends; the trip
  // may be at most HOP_MAX_KM longer. A trip more than HOP_SHORT_KM SHORTER than the road took another road: not trusted.
  // Checked 23 Dec against his own answers: 15 of 16 stations, then 6 of 6 he had not judged before.
  const HOP_BEFORE_KM = 1.5, HOP_AFTER_KM = 0.7, HOP_MAX_KM = 0.3, HOP_SHORT_KM = 0.05;
  const MAX_HOPS = 12; // hop requests per search, beside the (legs + 20) of the rest of the search
  function shapeKm(shape) { let k = 0; for (let i = 0; i + 1 < (shape || []).length; i++) k += haversineKm(shape[i], shape[i + 1]); return k; }
  function pointAt(shape, km) { // the point km along a shape (its first / last point outside it)
    let run = 0;
    for (let i = 0; i + 1 < shape.length; i++) {
      const a = shape[i], b = shape[i + 1], L = haversineKm(a, b);
      if (L > 0 && run + L >= km) { const f = Math.max(0, (km - run) / L); return { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f }; }
      run += L;
    }
    const z = shape[shape.length - 1];
    return { lat: z.lat, lng: z.lng };
  }
  function bearing(a, b) { // whole degrees, 0 = north, 90 = east
    const y = Math.sin((b.lng - a.lng) * rad) * Math.cos(b.lat * rad);
    const x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) - Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((b.lng - a.lng) * rad);
    return Math.round((Math.atan2(y, x) / rad + 360) % 360) % 360;
  }
  const turnOf = (a, b) => Math.abs((((a - b) % 360) + 540) % 360 - 180);
  // the driving direction on the road just before the station
  function dirAt(shape, info) { const k = Math.max(0, info.alongKm - 0.1); return bearing(pointAt(shape, k), pointAt(shape, k + 0.04)); }
  // -> {from, to, heading (at from), roadKm, full (neither end was cut)} or null without a road
  function hopOf(info, shape) {
    if (!info || !Array.isArray(shape) || shape.length < 2) return null;
    const len = shapeKm(shape), a = Math.max(0, info.alongKm - HOP_BEFORE_KM), b = Math.min(len, info.alongKm + HOP_AFTER_KM);
    if (!(b > a)) return null;
    const from = pointAt(shape, a);
    return { from, to: pointAt(shape, b), heading: bearing(from, pointAt(shape, a + 0.04)), roadKm: b - a, full: info.alongKm >= HOP_BEFORE_KM && len - info.alongKm >= HOP_AFTER_KM };
  }
  // metres = the length of the trip through the station -> {ok: true / false / null (no answer, or not trusted), extraKm}
  function hopVerdict(hop, metres) {
    if (!hop || metres == null || !isFinite(metres)) return { ok: null, extraKm: null };
    const x = metres / 1000 - hop.roadKm;
    return { ok: x < -HOP_SHORT_KM - 1e-9 ? null : x <= HOP_MAX_KM + 1e-9, extraKm: x };
  }
  // His own answers (22 - 23 Dec): "listId, driving direction, metres from that road, 1 = on my side / 0 = not". An answer holds for
  // that station, that direction and that road, and wins over TomTom. The distance tells two roads apart that run the same way
  // (4291: his road 12 m, the highway next to it 23 m), so it must match within 8 m; otherwise TomTom decides. Left out: 4076 (a no),
  // which stands on the right, never on his side. Updated by a block only.
  const HIS_SIDE = '71587,177,40,1;71587,2,132,0;4274,131,43,0;4352,357,134,0;70220,330,136,0;4071,353,41,1;4291,271,12,1;70988,165,96,1;4078,266,29,0;4396,190,13,1;4020,0,25,1;4328,174,37,1;4342,332,171,1;4218,17,59,0;9380,127,4,1;4194,336,134,1;4007,149,104,1;4335,136,71,1;4125,244,33,1;4047,269,70,1;4212,89,52,1'
    .split(';').map((x) => { const p = x.split(',').map(Number); return { id: p[0], dir: p[1], offM: p[2], ok: p[3] === 1 }; });
  function hisAnswer(station, dir, offKm) {
    if (!station || station.listId == null) return null;
    const e = HIS_SIDE.find((x) => x.id === station.listId && turnOf(x.dir, dir) <= 45 && Math.abs(x.offM - offKm * 1000) <= 8);
    return e ? e.ok : null;
  }
  // TomTom's answers kept on the phone: [{k (station), dir, offM, ok, x (extra km), at (ms)}], one per station, direction and road,
  // for SIDE_DAYS (roads change). Only a full hop is kept: a start or end cut short may read differently from further back.
  const SIDE_DAYS = 180, SIDE_MAX = 400;
  const sideKey = (st) => (st.listId != null ? 'L' + st.listId : Number(st.lat).toFixed(4) + ',' + Number(st.lng).toFixed(4));
  const sameSide = (e, k, dir, offKm) => !!e && e.k === k && turnOf(e.dir, dir) <= 30 && Math.abs(e.offM - offKm * 1000) <= 5;
  function keptSide(log, station, dir, offKm, nowMs) {
    const k = sideKey(station);
    return (log || []).find((e) => sameSide(e, k, dir, offKm) && nowMs - e.at <= SIDE_DAYS * 86400000 && e.at <= nowMs + 60000) || null;
  }
  function addSide(log, station, dir, offKm, ok, extraKm, nowMs) {
    const k = sideKey(station);
    const out = (log || []).filter((e) => e && nowMs - e.at <= SIDE_DAYS * 86400000 && !sameSide(e, k, dir, offKm));
    out.push({ k, dir, offM: Math.round(offKm * 1000), ok: !!ok, x: Math.round(extraKm * 100) / 100, at: nowMs });
    return out.slice(-SIDE_MAX);
  }
  // The verdict of every left-and-near candidate of one search, in driving order: his own answer, else a kept one, else one hop
  // request (askHop(hop, station) -> metres, or null / a throw = no answer) while maxHops last. No answer, or not trusted: not on
  // his side (the row goes to "Other stations"), nothing kept. An error of kind 'limit' (TomTom refused) stops the asking.
  // -> {verdicts: Map "placeId|legIndex" -> {ok, by: 'own' | 'kept' | 'tomtom' | 'none', extraKm}, log, asked, unasked}
  async function sideVerdicts(cands, shapes, log, askHop, nowMs, maxHops) {
    const verdicts = new Map(), todo = [];
    let out = log || [], asked = 0, unasked = 0, down = false;
    (cands || []).map((c) => ({ c, shape: shapes && shapes[c.legIndex], info: sideOf(c.station, shapes && shapes[c.legIndex]) }))
      .filter((x) => leftNear(x.info)).sort((x, y) => (x.c.legIndex - y.c.legIndex) || (x.info.alongKm - y.info.alongKm))
      .forEach((x) => {
        const st = x.c.station, id = st.placeId + '|' + x.c.legIndex;
        if (verdicts.has(id)) return;
        x.dir = dirAt(x.shape, x.info);
        const his = hisAnswer(st, x.dir, x.info.offKm);
        if (his != null) { verdicts.set(id, { ok: his, by: 'own', extraKm: null }); return; }
        const kept = keptSide(out, st, x.dir, x.info.offKm, nowMs);
        if (kept) { verdicts.set(id, { ok: kept.ok, by: 'kept', extraKm: kept.x }); return; }
        verdicts.set(id, { ok: null, by: 'none', extraKm: null });
        x.hop = hopOf(x.info, x.shape);
        if (!x.hop) return;
        if (todo.length < (maxHops == null ? MAX_HOPS : maxHops)) todo.push(Object.assign(x, { id })); else unasked++;
      });
    await mapLimit(todo, 4, async (x) => {
      if (down) return;
      asked++;
      let m = null;
      try { m = await askHop(x.hop, x.c.station); } catch (e) { if (e && e.kind === 'limit') down = true; }
      const v = hopVerdict(x.hop, m);
      if (m != null) verdicts.set(x.id, { ok: v.ok, by: 'tomtom', extraKm: v.extraKm });
      if (v.ok != null && x.hop.full) out = addSide(out, x.c.station, x.dir, x.info.offKm, v.ok, v.extraKm, nowMs);
    });
    return { verdicts, log: out, asked, unasked };
  }
  // The sheet's two lists from the priced rows. infoOf(row) -> sideOf(...) or null.
  // on: on-side rows in DRIVING order (leg, then distance along that leg's road). other: the rest by added minutes (rows with
  // no figure last, in their old order). Each row gets .info.
  function groupRows(rows, infoOf) {
    const on = [], other = [];
    (rows || []).forEach((r) => { const info = infoOf ? infoOf(r) : null; const x = Object.assign({}, r, { info: info || null }); (onSide(r, info) ? on : other).push(x); });
    on.sort((x, y) => (x.legIndex - y.legIndex) || (x.info.alongKm - y.info.alongKm) || (x.order - y.order));
    other.sort((x, y) => {
      if ((x.detourMin == null) !== (y.detourMin == null)) return x.detourMin == null ? 1 : -1;
      if (x.detourMin != null && Math.abs(x.detourMin - y.detourMin) > 1e-9) return x.detourMin - y.detourMin;
      return (x.legIndex - y.legIndex) || (x.order - y.order);
    });
    return { on, other };
  }
  // The ranking key that prices the on-side stations first, in driving order: left, near and with a yes (okOf(c) === true) ->
  // (leg, distance along it); every other candidate after them, by distance off the road as before.
  function sideRankKey(c, shapes, okOf) {
    const sh = shapes && shapes[c.legIndex], info = sideOf(c.station, sh);
    if (leftNear(info) && okOf && okOf(c) === true) return c.legIndex * 1000 + Math.min(999, info.alongKm);
    return 1e6 + offKmOf(c, shapes);
  }
  // What Google was already asked: [{lat, lng, at (ms)}]. A search point within SEARCHED_KM of one asked in the last
  // SEARCHED_DAYS is not asked again (its stations are in the station memory).
  const SEARCHED_KM = 2, SEARCHED_DAYS = 60, SEARCHED_MAX = 600;
  function unsearched(points, log, nowMs) {
    const live = (log || []).filter((e) => e && isFinite(e.lat) && isFinite(e.lng) && nowMs - e.at <= SEARCHED_DAYS * 86400000 && e.at <= nowMs + 60000);
    return (points || []).filter((p) => !live.some((e) => haversineKm(e, p) <= SEARCHED_KM + 1e-9));
  }
  // the log after a search: entries older than SEARCHED_DAYS dropped, the new points added, at most SEARCHED_MAX (newest kept)
  function addSearched(log, points, nowMs) {
    const out = (log || []).filter((e) => e && isFinite(e.lat) && isFinite(e.lng) && nowMs - e.at <= SEARCHED_DAYS * 86400000);
    (points || []).forEach((p) => out.push({ lat: Math.round(p.lat * 1e5) / 1e5, lng: Math.round(p.lng * 1e5) / 1e5, at: nowMs }));
    return out.slice(-SEARCHED_MAX);
  }

  // The points still ahead: the origin, each stop not done / skipped, the end point.
  function remainingPoints(route) {
    const pts = [Object.assign({ role: 'origin' }, route.origin)];
    // a fuel stop already in the route is never part of the route a fuel stop is planned around (Change compares without it)
    (route.stops || []).forEach((s) => { if (s.status !== 'done' && s.status !== 'skipped' && !s.fuel) pts.push(Object.assign({ role: 'stop' }, s)); });
    pts.push(Object.assign({ role: 'end' }, route.end));
    return pts;
  }

  // Legs (between consecutive remaining points) a fuel stop may be inserted into. Leg i = point i -> point i+1.
  // Never before an urgent delivery: a leg is out if an urgent delivery is still pending at or after its destination.
  // If that leaves nothing: only the legs after the last urgent stop; if there are none, the final leg.
  function allowedLegs(route) {
    const pts = remainingPoints(route);
    const all = [];
    for (let i = 0; i + 1 < pts.length; i++) all.push({ index: i, from: i, to: i + 1 });
    if (!all.length) return [];
    let lastUrgent = -1;
    pts.forEach((p, i) => { if (p.urgent) lastUrgent = i; });
    let legs = all.filter((l) => lastUrgent < l.to);
    if (!legs.length) legs = all.filter((l) => l.from >= lastUrgent);
    if (!legs.length) legs = [all[all.length - 1]];
    return legs;
  }

  // Best n DISTINCT stations (by placeId) by smallest straight-line detour over the allowed legs, each with its best 2 legs.
  // -> [{station, legs:[{index, from, to, detourKm}], bestKm}] sorted by bestKm.
  function shortlist(routePoints, stations, legs, n, perStation) {
    n = n == null ? 5 : n;
    perStation = perStation == null ? 2 : perStation;
    const seen = new Set();
    const rows = [];
    (stations || []).forEach((st) => {
      if (!st || seen.has(st.placeId)) return;
      seen.add(st.placeId);
      const scored = (legs || []).map((l) => ({ index: l.index, from: l.from, to: l.to, detourKm: corridorDetourKm(routePoints[l.from], st, routePoints[l.to]) }))
        .sort((a, b) => (a.detourKm - b.detourKm) || (a.index - b.index));
      if (!scored.length) return;
      const best = scored.slice(0, perStation);
      rows.push({ station: st, legs: best, bestKm: best[0].detourKm });
    });
    rows.sort((a, b) => a.bestKm - b.bestKm);
    return rows.slice(0, n);
  }

  // candidates: [{station, a, b, legIndex}] ; travelTime(p, q) -> minutes (or null when unknown; such a candidate is dropped).
  // detourMin = t(A,S) + t(S,B) - t(A,B). Sorted by detourMin; ties: earlier leg first (then the given order).
  function pickInsertion(candidates, travelTime) {
    const out = [];
    (candidates || []).forEach((c, order) => {
      const ta = travelTime(c.a, c.station), tb = travelTime(c.station, c.b), tab = travelTime(c.a, c.b);
      if (ta == null || tb == null || tab == null || !isFinite(ta + tb + tab)) return;
      out.push(Object.assign({}, c, { detourMin: ta + tb - tab, order }));
    });
    out.sort((x, y) => {
      const d = x.detourMin - y.detourMin;
      if (Math.abs(d) > 1e-9) return d;
      return (x.legIndex - y.legIndex) || (x.order - y.order);
    });
    return out;
  }

  // Every (station, allowed leg) pair as a pickInsertion candidate: [{station, a, b, legIndex}].
  function allCandidates(routePoints, stations, legs) {
    const out = [], seen = new Set();
    (stations || []).forEach((st) => {
      if (!st || seen.has(st.placeId)) return;
      seen.add(st.placeId);
      (legs || []).forEach((l) => out.push({ station: st, a: routePoints[l.from], b: routePoints[l.to], legIndex: l.index }));
    });
    return out;
  }
  // Rank every candidate with the estimator (estMin(p, q) -> minutes), then walk that ranking and take up to n candidates
  // (default 8) whose THREE legs fit in maxRequests distinct requests (default 2n = 16, the design's cap since 24 Nov): the leg
  // into the station A -> S, the leg out S -> B, and the direct leg A -> B it replaces. All three come from the same source
  // (fetchMin(p, q) -> Promise<minutes>, the live service, now), each distinct leg once. Added minutes = t(A,S) + t(S,B) - t(A,B).
  // A candidate missing any of the three has detourMin null ("time not available") and ranks after every real figure.
  // Points carry .key. Returns {sorted, requests, times: Map "a>b" -> minutes, estimated (TomTom out part-way)}.
  // opts.addedMin(c) -> estimated added minutes of candidate c (estAddedMin): the ranking uses it instead of estMin(a, S) +
  // estMin(S, b) - estMin(a, b), and each station is shortlisted once (its best leg), so stations next to one stop cannot fill
  // every place. Without opts the old ranking stays (kept for the regression test).
  async function realTimeShortlist(candidates, estMin, fetchMin, n, maxRequests, opts) {
    n = n == null ? 8 : n;
    maxRequests = maxRequests == null ? 2 * n : maxRequests;
    opts = opts || {};
    const lk = (p, q) => p.key + '>' + q.key;
    const rank = typeof opts.rankKey === 'function' ? opts.rankKey : opts.addedMin;
    let ranked = typeof rank === 'function' ? rankByAdded(candidates, rank) : pickInsertion(candidates, estMin);
    if (rank) { const one = new Set(); ranked = ranked.filter((c) => { const id = c.station.placeId; if (one.has(id)) return false; one.add(id); return true; }); }
    // opts.known (Map "a>b" -> minutes, item 76): legs already fetched now (the direct legs whose road was just fetched) are
    // used as they are and never requested again
    const known = opts.known instanceof Map ? opts.known : new Map();
    const picked = [], seen = new Set(known.keys()), need = [];
    for (const c of ranked) {
      if (picked.length >= n) break;
      const fresh = [[c.a, c.station], [c.station, c.b], [c.a, c.b]].filter(([p, q], i, arr) => p.key !== q.key && !seen.has(lk(p, q)) && arr.findIndex(([x, y]) => lk(x, y) === lk(p, q)) === i);
      if (need.length + fresh.length > maxRequests) continue; // would go over the cap: a cheaper candidate further down may still fit
      fresh.forEach(([p, q]) => { seen.add(lk(p, q)); need.push([p, q, lk(p, q), c]); });
      picked.push(c);
    }
    const times = new Map(known);
    let down = false, requests = 0;
    await mapLimit(need, 4, async ([p, q, k, c]) => {
      if (down) return;
      requests++;
      try { const v = await fetchMin(p, q, c); if (v != null && isFinite(v)) times.set(k, v); } catch (e) { if (e && e.kind === 'limit') down = true; }
    });
    const tt = (p, q) => (p.key === q.key ? 0 : times.has(lk(p, q)) ? times.get(lk(p, q)) : null);
    const rows = picked.map((c, order) => {
      const ta = tt(c.a, c.station), tb = tt(c.station, c.b), tab = tt(c.a, c.b);
      const real = ta != null && tb != null && tab != null && isFinite(ta + tb + tab);
      return { station: c.station, a: c.a, b: c.b, legIndex: c.legIndex, detourMin: real ? ta + tb - tab : null, order };
    });
    rows.sort((x, y) => {
      if ((x.detourMin == null) !== (y.detourMin == null)) return x.detourMin == null ? 1 : -1; // real figures first
      if (x.detourMin != null) { const d = x.detourMin - y.detourMin; if (Math.abs(d) > 1e-9) return d; return (x.legIndex - y.legIndex) || (x.order - y.order); }
      return x.order - y.order; // no figure: the estimate ranking
    });
    return { sorted: rows, requests, times, estimated: down };
  }
  // The estimated added minutes of a stop at station S on the leg A -> B, before any real time: the extra road distance
  // (straight-line detour x roadFactor) at the speed of the leg it sits on (speedOf(km of A -> B)). The older ranking estimated
  // A -> S and S -> B each with the speed band of their OWN length, so a station halfway along a 40 km leg (two 20 km halves at
  // 40 km/h instead of one 40 km leg at 75 km/h) looked about 30 minutes worse than a station 300 m from a stop and was never
  // shortlisted, though on the road it adds about 0 min.
  function estAddedMin(a, s, b, speedOf, roadFactor) {
    const rf = roadFactor || 1.3, direct = haversineKm(a, b);
    const v = Math.max(1, Number(speedOf ? speedOf(direct) : 40) || 40);
    return Math.max(0, corridorDetourKm(a, s, b)) * rf / v * 60;
  }
  // candidates sorted by addedMin(c) (ties: earlier leg, then the given order)
  function rankByAdded(candidates, addedMin) {
    return (candidates || []).map((c, order) => Object.assign({}, c, { estAdded: addedMin(c), order }))
      .filter((c) => c.estAdded != null && isFinite(c.estAdded))
      .sort((x, y) => (Math.abs(x.estAdded - y.estAdded) > 1e-9 ? x.estAdded - y.estAdded : (x.legIndex - y.legIndex) || (x.order - y.order)));
  }
  // The added-minutes text on the sheet: "+N min", or "time not available" when any of the three legs is missing (never "+0").
  const detourText = (c) => (c && c.detourMin != null && isFinite(c.detourMin) ? '+' + Math.max(0, Math.round(c.detourMin)) + ' min' : 'time not available');

  // Item 59 (7 Dec 2026): the record of ONE fuel search, kept in that day's record (day.fuelSearches, DayLog.recordFuelSearch) so
  // a past search can be checked from Export JSON. Nothing on screen reads it. o: {at, brand, change (the sheet was "Change fuel
  // stop"), reused (the 10-minute reuse), pts (the remaining route, keyed points), legs (allowed legs), stages (the stage counts),
  // sorted (realTimeShortlist rows, in the order the sheet shows them), times (Map "a>b" -> minutes), estAdded(c) -> minutes}.
  // Minutes rounded to 0.1. shortlist[k].from / .to are indices into route (the leg the station sits on). outcome / addedRank /
  // nextBestTaps / note / endedAt are filled when the sheet closes (DayLog.recordFuelSearch); actual at the fuel stop's DONE.
  const r2 = (v) => (v == null || !isFinite(v) ? null : Math.round(v * 100) / 100);
  const r1 = (v) => (v == null || !isFinite(v) ? null : Math.round(v * 10) / 10);
  function searchRecord(o) {
    const pts = o.pts || [], times = o.times || new Map();
    const tm = (p, q) => (!p || !q ? null : p.key === q.key ? 0 : times.has(p.key + '>' + q.key) ? times.get(p.key + '>' + q.key) : null);
    const ix = (p) => pts.findIndex((x) => p && x.key === p.key);
    return {
      v: 1, at: o.at, brand: o.brand || '', change: !!o.change, reused: !!o.reused,
      route: pts.map((p) => ({ role: p.role || null, id: p.id || null, name: p.name || '', lat: p.lat, lng: p.lng, urgent: !!p.urgent })),
      legs: (o.legs || []).map((l) => l.index),
      stages: Object.assign({}, o.stages || {}),
      shortlist: (o.sorted || []).map((c, k) => ({
        rank: k + 1, name: (c.station && c.station.name) || '', placeId: (c.station && c.station.placeId) || null,
        address: (c.station && c.station.address) || '', lat: c.station && c.station.lat, lng: c.station && c.station.lng,
        listId: c.station && c.station.listId !== undefined ? c.station.listId : undefined, // Caltex's list: its id, null = not on it
        from: ix(c.a), to: ix(c.b), between: [(c.a && c.a.name) || '', (c.b && c.b.name) || ''],
        inMin: r1(tm(c.a, c.station)), outMin: r1(tm(c.station, c.b)), directMin: r1(tm(c.a, c.b)),
        addedMin: r1(c.detourMin), estAddedMin: r1(typeof o.estAdded === 'function' ? o.estAdded(c) : null),
        offRoadKm: typeof o.offKm === 'function' ? r2(o.offKm(c)) : undefined,
        side: typeof o.side === 'function' ? ((x) => (x ? { side: x.side, alongKm: r2(x.alongKm), on: !!x.on, by: x.by || undefined, extraKm: x.extraKm == null ? undefined : r2(x.extraKm) } : null))(o.side(c)) : undefined, // block AD; by / extraKm: road note 120
      })),
      roads: Array.isArray(o.roads) ? o.roads.map((r) => ({ leg: r.leg, src: r.src, points: r.points || 0 })) : undefined,
      outcome: null, addedRank: null, nextBestTaps: 0, note: '', endedAt: null, actual: null,
    };
  }

  // How many Places searches this tap may make.
  function searchBudget(needed, maxPerTap, callsToday, dailyGuard) {
    dailyGuard = dailyGuard == null ? DAILY_GUARD : dailyGuard;
    return Math.max(0, Math.min(needed, maxPerTap, Math.max(0, dailyGuard - callsToday)));
  }

  // The permanent station memory: union by placeId. A re-found station updates name / address (and brand), keeps savedAt and
  // everything else; nothing is ever dropped. Inputs are not mutated.
  function mergeStations(remembered, found, nowIso) {
    nowIso = nowIso || new Date().toISOString();
    const out = (remembered || []).map((s) => Object.assign({}, s));
    const byId = new Map(out.map((s, i) => [s.placeId, i]));
    (found || []).forEach((f) => {
      if (!f || f.placeId == null) return;
      if (byId.has(f.placeId)) {
        const cur = out[byId.get(f.placeId)];
        if (f.name != null) cur.name = f.name;
        if (f.address != null) cur.address = f.address;
        if (f.brand != null) cur.brand = f.brand;
      } else {
        byId.set(f.placeId, out.length);
        out.push({ placeId: f.placeId, name: f.name || '', address: f.address || '', lat: f.lat, lng: f.lng, brand: f.brand || '', savedAt: f.savedAt || nowIso });
      }
    });
    return out;
  }

  // A stable key for the remaining route (coordinates rounded to ~110 m, in order).
  function sameRouteKey(routePoints) {
    return (routePoints || []).map((p) => Number(p.lat).toFixed(3) + ',' + Number(p.lng).toFixed(3)).join('|');
  }

  // Does a result name carry the brand (case-insensitive)?
  const nameHasBrand = (name, brand) => !!brand && String(name || '').toLowerCase().includes(String(brand).trim().toLowerCase());

  // Is this search result the fuel station itself (not a shop inside it)? The Places request carries no place type (adding
  // one to the field mask was not checked against the billing SKU), so the name decides: kept when it starts with the brand,
  // or when the only words before the brand are station words ("Stesen Minyak Caltex ..."); dropped when another business
  // name comes before the brand ("ZUS Coffee - Caltex Pajam", "FamilyMart @ Caltex ..."). A name without the brand is kept
  // only when it says Stesen / Station / Petrol / Minyak.
  const STATION_WORDS = new Set(['stesen', 'station', 'petrol', 'minyak']);
  // Road note 111: a name holding one of these whole words is the company or a workshop, not a station ("Caltex Oil Malaysia Ltd",
  // "Caltex Havoline Bike Pro - …"). Never "Sdn Bhd", "Berhad" or "Trading": real dealer stations carry them; never "Office" or "HQ":
  // a road can carry them.
  const NOT_STATION_WORDS = new Set(['ltd', 'limited', 'havoline', 'lubricant', 'lubricants']);
  function isStationName(name, brand) {
    const low = String(name || '').trim().toLowerCase(), b = String(brand || '').trim().toLowerCase();
    if (!low) return false;
    if (low.split(/[^a-z0-9]+/).some((w) => NOT_STATION_WORDS.has(w))) return false;
    const i = b ? low.indexOf(b) : -1;
    if (i === 0) return true;
    if (i > 0) return low.slice(0, i).split(/[^a-z0-9]+/).filter(Boolean).every((w) => STATION_WORDS.has(w));
    return low.split(/[^a-z0-9]+/).some((w) => STATION_WORDS.has(w));
  }
  const DUP_M = 150;
  const DUP_NEAR_M = 40;
  // Names compared for the de-dup: lower-cased, trimmed, every run of spaces / punctuation collapsed to one space.
  const dupName = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  // Two remembered entries are the same station when within 40 m, or within 150 m with equal names (dupName). Highway R&R
  // stations on each side of the road (Northbound / Southbound) are within 150 m but keep their own entries.
  function isDupStation(a, b) {
    if (!a || !b || !isFinite(a.lat) || !isFinite(b.lat)) return false;
    const m = haversineKm(a, b) * 1000;
    if (m <= DUP_NEAR_M) return true;
    return m <= DUP_M && dupName(a.name) !== '' && dupName(a.name) === dupName(b.name);
  }
  // Caltex's own station list (caltex.com find-us, getStations.json, read 21 Dec 2026): 499 stations as "id,lat*1e5,lng*1e5" (one
  // "coming soon" entry with a pin in the sea left out). It is the truth for the Caltex brand: a Google result within 150 m of a
  // listed station IS that station and takes the list's pin (Google's name and address stay: the list names the dealer company);
  // a Google result near no listed station stays only if its name passes isStationName, and keeps listId null so Claude sees it in
  // the Export JSON and adds it at the next list refresh. Another brand: the list is not used. Updated by a block, never by the app.
  const LIST_AT = '2026-12-21';
  const LIST_KM = 0.15;
  const LIST_CALTEX = '4000,236480,10220863;4001,188391,10339896;4003,539969,10040045;4004,607432,10050988;4006,607377,10220782;4007,239518,10222361;4010,313594,10160834;4011,148227,10377179;4012,538768,10027700;4013,541160,10054406;4014,208929,10394347;4015,220752,10226820;4016,301761,10177705;4017,595890,10224989;4019,477202,10092307;4020,306432,10164136;4021,576334,10222135;4024,613417,10226179;4025,164806,10362525;4028,248978,10285056;4029,602896,10048248;4031,205361,10335287;4032,422962,10342030;4033,224910,10304001;4034,411217,10128755;4035,321255,10163261;4036,154535,10365440;4040,511541,10048508;4041,305334,10146591;4042,310986,10159651;4043,584764,10252553;4044,494183,10063676;4045,581182,10189742;4046,568352,10185022;4047,477272,10076136;4049,223886,10223413;4050,460383,10111115;4052,404167,10095268;4053,601900,10197816;4058,532753,10313251;4059,350488,10110288;4062,545859,10021554;4064,501633,10043030;4065,548105,10050380;4066,639992,10029694;4067,565231,10050700;4068,307414,10150992;4071,319313,10161869;4072,644335,10020241;4074,521881,10049531;4075,457933,10105504;4076,307385,10165840;4077,177942,10330845;4078,307281,10158717;4079,578618,10215025;4080,464451,10112987;4081,273985,10192528;4082,535102,10045364;4083,183036,10295221;4084,420314,10066106;4086,543347,10053530;4087,272774,10195067;4088,630152,10025419;4089,396179,10097749;4090,221476,10270125;4092,281071,10241397;4093,484510,10073246;4094,200508,10260412;4095,553227,10054606;4097,321104,10175218;4098,522808,10310587;4099,559293,10219532;4100,536825,10044568;4102,614102,10066544;4103,246286,10223019;4104,317762,10173733;4107,203797,10333412;4108,482400,10196373;4109,568628,10043545;4110,401671,10102813;4111,567373,10091559;4112,527708,10047743;4113,221055,10224301;4114,202381,10268372;4115,481729,10107670;4116,535506,10047358;4117,564566,10049258;4119,634330,10018921;4120,528324,10025708;4121,603932,10231526;4122,302857,10157549;4124,151354,10365686;4125,460728,10112919;4126,180721,10348394;4127,615124,10045590;4128,640531,10020031;4129,526617,10317801;4131,585773,10041305;4132,227062,10238394;4136,227106,10254171;4137,408285,10114855;4138,536788,10042598;4140,540503,10028432;4142,182371,10331336;4143,616590,10050121;4144,562266,10050086;4145,647296,10028688;4146,152355,10367827;4147,462505,10111960;4149,422284,10069385;4151,536420,10045260;4153,563648,10049667;4154,271431,10194889;4155,392197,10238399;4158,144381,10391342;4160,641455,10042813;4161,465604,10332322;4163,609651,10037531;4164,475291,10341725;4165,577980,10255787;4166,323660,10153921;4167,282362,10189169;4169,199078,10325617;4171,530891,10228016;4173,552202,10042667;4175,566439,10050340;4176,221765,10354256;4177,512847,10099139;4182,152973,10375711;4183,534991,10301245;4187,317642,10169986;4188,459240,10106530;4190,299413,10166310;4191,532834,10314423;4192,532537,10075034;4193,447495,10104156;4194,239812,10221953;4195,415789,10117910;4196,542729,10046806;4197,321203,10343984;4199,504373,10057800;4200,294756,10147055;4201,458327,10108202;4203,149065,10376662;4204,225656,10223907;4205,543003,10038445;4206,312615,10172437;4207,590800,10246985;4209,299082,10180017;4210,584132,10237234;4211,521843,10060985;4212,477382,10075542;4213,532875,10044893;4214,608308,10223882;4215,423840,10068329;4216,153883,10362809;4217,393715,10236675;4218,315325,10155311;4219,586931,10216960;4221,559901,10047269;4222,464578,10109972;4224,596740,10219372;4225,561468,10048257;4226,532205,10047716;4227,632929,10036658;4228,315732,10172045;4229,416480,10071389;4232,611942,10228743;4233,613918,10229640;4235,311123,10162971;4236,307459,10160655;4237,665453,10030136;4238,258134,10261246;4239,465137,10107018;4242,300844,10159879;4244,504375,10065468;4246,513448,10058317;4247,468983,10200400;4248,552914,10273918;4250,533496,10029697;4251,573238,10051193;4252,320725,10172708;4253,432287,10115374;4254,544617,10030484;4255,597381,10050943;4256,370616,10237060;4257,154562,10368361;4258,611125,10036217;4259,538171,10039417;4260,396093,10336736;4261,324303,10166056;4266,614533,10031686;4268,320116,10155628;4269,222071,10229844;4270,309424,10158570;4271,554313,10220040;4272,581262,10204355;4273,575193,10207204;4274,302676,10171032;4275,156982,10380044;4276,460212,10106870;4277,596746,10057115;4278,583397,10048671;4279,629290,10064952;4280,459532,10112731;4281,330358,10129663;4285,549256,10042702;4286,191789,10318062;4287,243338,10383421;4289,570807,10174219;4290,314823,10176582;4291,308140,10165365;4292,540516,10041535;4294,219293,10264344;4295,613043,10225491;4297,514649,10042812;4298,615036,10040461;4299,545392,10044017;4301,376669,10098226;4303,149290,10391921;4305,286880,10150453;4308,517756,10048160;4309,625493,10060928;4312,458507,10108757;4313,527445,10310509;4314,281384,10150425;4316,668068,10018652;4317,326095,10243480;4318,225802,10222146;4319,320071,10159994;4320,472230,10112160;4321,507587,10039521;4323,324558,10241234;4325,575711,10228311;4326,531966,10028464;4327,614354,10032870;4328,308594,10174220;4330,358881,10337380;4331,156491,10361487;4332,206775,10336559;4333,162856,10363736;4334,158892,10381875;4335,453728,10112676;4336,462244,10108064;4337,319754,10167938;4338,154281,10379265;4339,154705,10379639;4340,576546,10254315;4341,264570,10362764;4342,291039,10160871;4345,148704,10376047;4347,459621,10108688;4349,522463,10068772;4351,501553,10053300;4352,304744,10170407;4353,538909,10031273;4354,604149,10214229;4355,370745,10312180;4357,645245,10020597;4358,300495,10140229;4360,561760,10046512;4364,529897,10310478;4367,551153,10055785;4368,487950,10196350;4371,608660,10211541;4376,374979,10319195;4377,223571,10228650;4379,545169,10038300;4380,547920,10038390;4382,237288,10267042;4384,542120,10033108;4385,543534,10055471;4387,149962,10386421;4388,622635,10210153;4389,618942,10216843;4391,149623,10353037;4392,537490,10031538;4394,601672,10224135;4395,584008,10211929;4396,298868,10146587;4398,150043,10374670;4399,611930,10219045;4401,525771,10303431;4403,583815,10053328;4405,258503,10276611;4406,491829,10200738;4407,527715,10046660;4409,200995,10306236;4411,593726,10036479;4413,446962,10090268;4414,315286,10177451;4415,374475,10097661;9039,518139,10048497;9052,516669,10323063;9053,221563,10220594;9054,305371,10165560;9380,313699,10171116;9381,270473,10195787;9382,308717,10139658;9383,508076,10308425;9431,598064,10229425;9432,577587,10218380;9772,315945,10151326;9773,568106,10049104;9774,555055,10049450;9775,613869,10233834;9904,325088,10147110;9905,308989,10164536;9906,200599,10304949;9907,469860,10112203;9908,513766,10049301;9909,546504,10029334;9910,584509,10222600;9911,585609,10045857;9913,540612,10224765;9914,389711,10093805;9915,183828,10332887;9916,340805,10119860;9917,618402,10040751;9918,159094,10380192;9919,637143,10032474;9920,507427,10050198;9921,651436,10024297;9922,154411,10376258;9923,563444,10046697;9924,281018,10180388;9925,651953,10023000;9926,165027,10357870;9928,237808,10302524;9933,583342,10212588;9935,563045,10048122;10074,485577,10073176;10075,281821,10344550;10076,558478,10044085;10077,626908,10041245;10093,401451,10195970;10097,148728,10374607;10098,563766,10056620;10099,387868,10249489;10100,395975,10243144;10101,611032,10035022;10102,613108,10034248;10103,495072,10062450;10105,268322,10257327;10107,428989,10074981;10111,379624,10186010;10112,563459,10053917;10113,563930,10274582;10114,445313,10099645;10119,528462,10048589;10120,482720,10107990;10124,337056,10161031;10132,158765,10364882;10133,567562,10257475;10134,571980,10043521;10135,535762,10288664;10137,338021,10141317;10138,604498,10239487;10174,204596,10256503;10175,650795,10020954;10176,533857,10311251;10178,299814,10142057;10179,335738,10157398;10180,300498,10169073;10181,580523,10061971;10200,611334,10230956;10201,553653,10038034;10202,535569,10041728;10203,306016,10161463;10221,607911,10224576;10222,564347,10051808;10223,298718,10162539;10224,139659,10363136;10225,573921,10248869;10226,379350,10324830;10227,152604,10366508;10243,290864,10146787;10244,535423,10041681;10245,301545,10143255;10247,331220,10153683;10254,613286,10036829;10262,313016,10174260;10263,604809,10215063;10264,252158,10182039;10265,314086,10175194;10266,539527,10030285;10267,403143,10339770;10268,536187,10054693;10269,469517,10339270;10270,644151,10042908;10271,537619,10055409;10272,348425,10235086;10288,488414,10073029;10289,228537,10220438;10290,559568,10063970;10291,597801,10045046;10504,607833,10234306;10549,147611,10367931;10550,571884,10048526;10551,331478,10127646;10552,562550,10052856;10553,528135,10027384;69037,153420,10368044;69038,381100,10333217;69039,542320,10041328;69040,250512,10281894;69041,312348,10146655;69042,151063,10383242;69043,259650,10271805;69044,255189,10276827;69048,207984,10256831;69049,212914,10270924;69050,184775,10293412;70198,516072,10047667;70203,602665,10038136;70218,545400,10041958;70219,281906,10145504;70220,308308,10169609;70224,314530,10153860;70225,606888,10036538;70226,627071,10041081;70227,551982,10048444;70258,158998,10363486;70260,377208,10088605;70406,345259,10166396;70503,292855,10167963;70850,418739,10205910;70851,367228,10098366;70852,311267,10162666;70853,502960,10043912;70854,230096,10221620;70855,218871,10237144;70856,559404,10282597;70857,570682,10054446;70859,609672,10223084;70860,533857,10311251;70882,608686,10228097;70883,643324,10043605;70884,323097,10145077;70890,271168,10188905;70892,313992,10136578;70894,143582,10361855;70895,420343,10067227;70896,151276,10382051;70897,274835,10194307;70932,286935,10168487;70933,343910,10163158;70953,208929,10394346;70957,229707,10224835;70985,320553,10147193;70988,309932,10164770;70991,565993,10046498;70992,526573,10045107;71038,317004,10146934;71052,548302,10045716;71055,308785,10143301;71056,297894,10160839;71079,571834,10051651;71080,625332,10041942;71087,149903,10363760;71088,268830,10191253;71096,331903,10154066;71103,303375,10157806;71179,535045,10052596;71203,308999,10147731;71213,313677,10140405;71304,306541,10166063;71312,267821,10192599;71315,147139,10358226;71316,146539,10362327;71516,321380,10164488;71517,367482,10153094;71522,291622,10162806;71523,523979,10043887;71531,289534,10146868;71532,295207,10172959;71556,248626,10218200;71557,357840,10107355;71559,280666,10173384;71560,280084,10168523;71586,151622,10363403;71587,305008,10170566;71588,297333,10140563;71601,224796,10230521;71605,576655,10242842;71608,144588,10360238;71613,311742,10158780;71631,394635,10222085;71807,284492,10183409;71814,603072,10216845;71815,273503,10209442;71816,311938,10174607;71819,535044,10043383;71832,522069,10049559;71833,319185,10150794;71838,150310,10362163;71839,343213,10239079;71841,295540,10154340;71845,377875,10099230';
  // three Google pins 250-850 m from their station (checked 19 Dec against the list and OpenStreetMap): matched by place id
  const LIST_BY_PLACE = { 'ChIJww_WzUDLzTERBJIW3mh-Zcc': 4016, 'ChIJb7kK4TFQzDER2KP0NmaRPeo': 9772, 'ChIJD_7QPEOlzTERtHSuMoH1uPc': 4305 };
  let listPts = null;
  function officialList(brand) {
    if (String(brand || '').trim().toLowerCase() !== 'caltex') return null;
    if (!listPts) listPts = LIST_CALTEX.split(';').map((x) => { const p = x.split(','); return { id: +p[0], lat: +p[1] / 1e5, lng: +p[2] / 1e5 }; });
    return listPts;
  }
  // -> {id, lat, lng} of the listed station this entry is, or null (not on the list, or no list for this brand)
  function listMatch(s, brand) {
    const pts = officialList(brand);
    if (!pts || !s) return null;
    if (LIST_BY_PLACE[s.placeId] != null) { const p = pts.find((x) => x.id === LIST_BY_PLACE[s.placeId]); if (p) return p; }
    if (!isFinite(s.lat) || !isFinite(s.lng)) return null;
    let best = null, bd = Infinity;
    pts.forEach((p) => { const d = haversineKm(s, p); if (d < bd) { bd = d; best = p; } });
    return bd <= LIST_KM ? best : null;
  }
  // Road note 121: Google names four listed stations only "Caltex"; they read with their place (his yes 23 Dec). By list id, the last
  // one by its address. A station Google names in full keeps that name.
  const LIST_NAMES = { 9380: 'Caltex Jalan Pudu', 4236: 'Caltex PJS 10', 9054: 'Caltex Bandar Kinrara 9' };
  function bareName(s, id, brandLow) {
    if (String(s.name || '').trim().toLowerCase() !== brandLow) return s.name;
    return LIST_NAMES[id] || (/\busj\s*16\b/i.test(String(s.address || '')) ? 'Caltex USJ 16' : s.name);
  }
  // Each entry marked against the list: on it -> the list's pin and listId; not on it -> listId null. No list: unchanged.
  function onList(list, brand) {
    if (!officialList(brand)) return (list || []).slice();
    const b0 = String(brand || '').trim().toLowerCase();
    return (list || []).map((s) => {
      if (!s) return s;
      if (s.brand && String(s.brand).trim().toLowerCase() !== b0) return s; // another brand's entry is never matched to this list
      const m = listMatch(s, brand);
      return m ? Object.assign({}, s, { lat: m.lat, lng: m.lng, listId: m.id, name: bareName(s, m.id, b0) }) : Object.assign({}, s, { listId: null });
    });
  }
  // The station memory cleaned: entries that are not stations (isStationName with their own brand, else `brand`) go; of two
  // duplicate entries (isDupStation) one stays: the one whose name starts with the brand, else the one remembered first.
  // Inputs untouched.
  function cleanStations(list, brand) {
    list = onList(list, brand);
    const startsBrand = (s) => { const b = String(s.brand || brand || '').trim().toLowerCase(); return !!b && String(s.name || '').trim().toLowerCase().startsWith(b); };
    const out = [];
    // a listed station stays whatever its Google name (the list says it is one); an unlisted entry only when its name passes
    const nameOk = (s) => isStationName(s.name, s.brand || brand);
    const better = (s, k) => (nameOk(s) && !nameOk(k)) || (nameOk(s) === nameOk(k) && !startsBrand(k) && startsBrand(s));
    (list || []).forEach((s) => {
      if (!s || (s.listId == null && !nameOk(s))) return;
      // one entry per listed station; two different listed stations are never folded, however close
      const bOf = (x) => String(x.brand || brand || '').trim().toLowerCase();
      const j = out.findIndex((k) => bOf(k) === bOf(s) && (k.listId != null && s.listId != null ? k.listId === s.listId : isDupStation(k, s))); // never across brands
      if (j < 0) { out.push(Object.assign({}, s)); return; }
      if (better(s, out[j])) out[j] = Object.assign({}, s);
    });
    return out;
  }
  const CLEAN_FLAG = 'fuelStationsClean2026_11_26';
  // Once per device (flag meta/migrations.<CLEAN_FLAG>): cleanStations over the stored memory (meta/fuelStations) only. The store
  // is handed in (get / set, as WPStore); nothing else in it is read or written. -> null (already done) | {before, after, list}.
  async function cleanStationsOnce(store, brand) {
    const rec = (await store.get('meta', 'migrations')) || { done: [] };
    if (rec[CLEAN_FLAG]) return null;
    const fm = await store.get('meta', 'fuelStations');
    const list = fm && Array.isArray(fm.list) ? fm.list : [];
    const out = cleanStations(list, brand);
    if (JSON.stringify(out) !== JSON.stringify(list)) await store.set('meta', 'fuelStations', Object.assign({}, fm, { list: out }));
    rec[CLEAN_FLAG] = true;
    await store.set('meta', 'migrations', rec);
    return { before: list.length, after: out.length, list: out };
  }

  // Road notes 110 / 111 + the station list (21 Dec): a one-time clean of the memory (flag meta/migrations.<CLEAN_FLAG_LIST>):
  // cleanStations again — the stricter isStationName drops offices and workshops, each entry is marked against the list and takes
  // its pin, two entries of one listed station become one. cleanStations runs after every search and stationsOfBrand marks every
  // offer, so Forget stations or an Import of an older export cannot bring the old pins back.
  const CLEAN_FLAG_LIST = 'fuelStationsList2026_12_21';
  async function cleanStationsOnceList(store, brand) {
    const rec = (await store.get('meta', 'migrations')) || { done: [] };
    if (rec[CLEAN_FLAG_LIST]) return null;
    const fm = await store.get('meta', 'fuelStations');
    const list = fm && Array.isArray(fm.list) ? fm.list : [];
    const out = cleanStations(list, brand);
    if (JSON.stringify(out) !== JSON.stringify(list)) await store.set('meta', 'fuelStations', Object.assign({}, fm, { list: out }));
    rec[CLEAN_FLAG_LIST] = true;
    await store.set('meta', 'migrations', rec);
    return { before: list.length, after: out.length, list: out };
  }

  // Remembered stations of the current brand (never a shop inside a station).
  const stationsOfBrand = (list, brand) => onList(list, brand).filter((s) => s.listId != null || ((nameHasBrand(s.name, brand) || (s.brand && String(s.brand).trim().toLowerCase() === String(brand || '').trim().toLowerCase())) && isStationName(s.name, s.brand || brand)));

  // Run fn over items, at most `limit` at a time. fn(item, index) never throws into the pool (errors are collected).
  // onProgress(doneCount, total) after each. Returns {results, errors}. cancelled() true = stop starting new ones.
  async function mapLimit(items, limit, fn, onProgress, cancelled) {
    const results = new Array(items.length), errors = [];
    let next = 0, done = 0;
    async function worker() {
      while (next < items.length) {
        if (cancelled && cancelled()) return;
        const i = next++;
        try { results[i] = await fn(items[i], i); } catch (e) { errors.push(e); }
        done++;
        if (onProgress) onProgress(done, items.length);
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return { results, errors };
  }

  // 21 Dec: a station's Google name as shown on screen - a dealer company after " - " or in brackets at the end goes ("Caltex SS14
  // Subang Jaya - Contoh Terkini Sdn Bhd" -> "Caltex SS14 Subang Jaya"); the stored name and the records keep it whole. Only when
  // the cut part names a company (Sdn Bhd, Bhd, Berhad, S/B, PLT, Trading, Enterprise(s), Filling / Service Station) and something stays.
  const DEALER_RE = /\b(?:sdn\.?\s*bhd\.?|bhd\.?|berhad|s\/b|plt|trading|enterprises?|(?:filling|service|petrol)\s+station)\b/i;
  function shortStationName(name) {
    const n = String(name || '').trim();
    const m = n.match(/^(.+?)\s+-\s+(.+)$/) || n.match(/^(.+?)\s*\(([^()]+)\)$/);
    return m && DEALER_RE.test(m[2]) && m[1].trim().length >= 3 ? m[1].trim() : n;
  }
  // Road note 82: a station's Google address, shortened for one line. Drops the trailing "Malaysia", the state when a
  // "NNNNN City" part names the city, and leading parts that are the station's name or a bare number. Never returns empty when the
  // address had a part: the last part stays.
  // Road note 110 (block 6): a comma between two digits does not split ("4,5 Mile"); every part holding the brand goes, wherever it
  // sits in front, and a part that repeats an earlier one goes ("Caltex, 5906, Batu 6 1/2, Caltex, 5906, …"); a plus code ("H3HF+8C") goes;
  // a stray "<place>. NNNNN <state>" part goes (the full stop is needed); a part that is only a road word ("Jalan") goes. A later
  // part goes for the brand only when it starts with it ("Caltex, 5906" again), never "Jalan Caltex". When every part would go, the
  // old rules run on the whole address.
  const STATE_RE = /^(wilayah persekutuan( kuala lumpur| putrajaya| labuan)?|federal territory of (kuala lumpur|putrajaya|labuan)|kuala lumpur|putrajaya|labuan|selangor|selangor darul ehsan|johor|johor darul ta'zim|kedah|kelantan|melaka|malacca|negeri sembilan|pahang|perak|perlis|pulau pinang|penang|sabah|sarawak|terengganu)$/i;
  const PLUS_RE = /^[23456789cfghjmpqrvwx]{4,8}\+[23456789cfghjmpqrvwx]{2,3}(\s+|$)/i;
  const ROAD_WORD_RE = /^(jalan|jln|lorong|persiaran|lebuh|lebuhraya)$/i;
  // Commas split parts, except in "4,5 Mile" (a digit, a comma, then one or two digits and a non-digit).
  function splitParts(addr) {
    const raw = String(addr || '').split(',');
    const out = [];
    raw.forEach((x) => {
      if (out.length && /\d$/.test(out[out.length - 1]) && /^\d{1,2}(\D|$)/.test(x)) out[out.length - 1] += ',' + x;
      else out.push(x);
    });
    return out.map((x) => x.trim()).filter(Boolean);
  }
  function cleanAddress(addr, name, brand) {
    let parts = splitParts(addr);
    if (parts.length > 1 && /^malaysia$/i.test(parts[parts.length - 1])) parts.pop();
    const nm = String(name || '').trim().toLowerCase(), br = String(brand || '').trim().toLowerCase();
    const brandWord = br ? new RegExp('^' + br.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\b|$)', 'i') : null;
    const seen = new Set();
    let lead = true;
    const kept = [];
    parts.forEach((x0) => {
      const x = x0.replace(PLUS_RE, '').trim(); // a plus code in front of a place keeps the place
      const lx = x.toLowerCase();
      if (!x || ROAD_WORD_RE.test(x)) return;
      const m = x.match(/\.\s+\d{5}\s+(.+)$/); // "Petaling. 47000 Selangor Darul Ehsan"
      if (m && STATE_RE.test(m[1].trim())) return;
      if (br && (lead ? lx.includes(br) : brandWord.test(x))) return; // in front: any part holding the brand; later: one starting with it
      if (seen.has(lx)) return;
      seen.add(lx); kept.push(x); lead = false;
    });
    if (kept.length) parts = kept;
    const pc = parts.findIndex((x) => /^\d{5}\s+\S/.test(x));
    if (pc >= 0) parts = parts.slice(0, pc + 1).concat(parts.slice(pc + 1).filter((x) => !STATE_RE.test(x)));
    while (parts.length > 1) {
      const x = parts[0], lx = x.toLowerCase();
      if (/^\d+[a-z]?$/i.test(x) || lx === nm || (br && lx.includes(br))) parts.shift(); else break;
    }
    return parts.join(', ');
  }

  return {
    DAILY_GUARD, REUSE_MS, FUEL_ID, cleanAddress,
    ON_SIDE_KM, ON_SIDE_MIN, sideOf, onSide, leftNear, HOP_BEFORE_KM, HOP_AFTER_KM, HOP_MAX_KM, HOP_SHORT_KM, MAX_HOPS, shapeKm, pointAt, dirAt, hopOf, hopVerdict, HIS_SIDE, hisAnswer, keptSide, addSide, sideVerdicts, LIST_NAMES, groupRows, sideRankKey, SEARCHED_KM, SEARCHED_DAYS, unsearched, addSearched,
    pointSegKm, offRoadKm, alongPoints, thinShape, roadStore, offKmOf, estAddedOff, MAX_FUEL_ROWS, FUEL_EXTRA_REQUESTS,
    haversineKm, corridorDetourKm, evenIndices, thinEvenly, samplePoints, remainingPoints, allowedLegs, shortlist, pickInsertion, allCandidates, realTimeShortlist, detourText, estAddedMin, rankByAdded,
    searchBudget, searchRecord, mergeStations, sameRouteKey, nameHasBrand, isStationName, cleanStations, CLEAN_FLAG, cleanStationsOnce, LIST_AT, LIST_KM, LIST_BY_PLACE, shortStationName, officialList, listMatch, onList, CLEAN_FLAG_LIST, cleanStationsOnceList, stationsOfBrand, mapLimit,
  };
});

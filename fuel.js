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
  // Is a priced row "on your side"? info = sideOf(station, its leg's road); a leg with no road is never on-side.
  function onSide(row, info) {
    return !!(info && !info.behind && info.side === 'left' && info.offKm <= ON_SIDE_KM + 1e-9 && row); // road notes 103 / 104: whatever the minutes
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
  // The ranking key that prices likely on-side stations first, in driving order: left of travel and within ON_SIDE_KM of the
  // road -> (leg, distance along it); every other candidate after them, by distance off the road as before.
  function sideRankKey(c, shapes) {
    const sh = shapes && shapes[c.legIndex], info = sideOf(c.station, sh);
    if (info && !info.behind && info.side === 'left' && info.offKm <= ON_SIDE_KM + 1e-9) return c.legIndex * 1000 + Math.min(999, info.alongKm);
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
        from: ix(c.a), to: ix(c.b), between: [(c.a && c.a.name) || '', (c.b && c.b.name) || ''],
        inMin: r1(tm(c.a, c.station)), outMin: r1(tm(c.station, c.b)), directMin: r1(tm(c.a, c.b)),
        addedMin: r1(c.detourMin), estAddedMin: r1(typeof o.estAdded === 'function' ? o.estAdded(c) : null),
        offRoadKm: typeof o.offKm === 'function' ? r2(o.offKm(c)) : undefined,
        side: typeof o.side === 'function' ? ((x) => (x ? { side: x.side, alongKm: r2(x.alongKm), on: !!x.on } : null))(o.side(c)) : undefined, // block AD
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
  function isStationName(name, brand) {
    const low = String(name || '').trim().toLowerCase(), b = String(brand || '').trim().toLowerCase();
    if (!low) return false;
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
  // The station memory cleaned: entries that are not stations (isStationName with their own brand, else `brand`) go; of two
  // duplicate entries (isDupStation) one stays: the one whose name starts with the brand, else the one remembered first.
  // Inputs untouched.
  function cleanStations(list, brand) {
    const startsBrand = (s) => { const b = String(s.brand || brand || '').trim().toLowerCase(); return !!b && String(s.name || '').trim().toLowerCase().startsWith(b); };
    const out = [];
    (list || []).forEach((s) => {
      if (!s || !isStationName(s.name, s.brand || brand)) return;
      const j = out.findIndex((k) => isDupStation(k, s));
      if (j < 0) { out.push(Object.assign({}, s)); return; }
      if (!startsBrand(out[j]) && startsBrand(s)) out[j] = Object.assign({}, s);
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

  // Remembered stations of the current brand (never a shop inside a station).
  const stationsOfBrand = (list, brand) => (list || []).filter((s) => (nameHasBrand(s.name, brand) || (s.brand && String(s.brand).trim().toLowerCase() === String(brand || '').trim().toLowerCase())) && isStationName(s.name, s.brand || brand));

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

  // Road note 82: a station's Google address, shortened for one line. Drops the trailing "Malaysia", the state when a
  // "NNNNN City" part names the city, and leading parts that are the station's name, hold the brand or are a bare number.
  // Never returns empty when the address had a part: the last part stays.
  const STATE_RE = /^(wilayah persekutuan( kuala lumpur| putrajaya| labuan)?|federal territory of (kuala lumpur|putrajaya|labuan)|kuala lumpur|putrajaya|labuan|selangor|selangor darul ehsan|johor|johor darul ta'zim|kedah|kelantan|melaka|malacca|negeri sembilan|pahang|perak|perlis|pulau pinang|penang|sabah|sarawak|terengganu)$/i;
  function cleanAddress(addr, name, brand) {
    let parts = String(addr || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (parts.length > 1 && /^malaysia$/i.test(parts[parts.length - 1])) parts.pop();
    const pc = parts.findIndex((x) => /^\d{5}\s+\S/.test(x));
    if (pc >= 0) parts = parts.slice(0, pc + 1).concat(parts.slice(pc + 1).filter((x) => !STATE_RE.test(x)));
    const nm = String(name || '').trim().toLowerCase(), br = String(brand || '').trim().toLowerCase();
    while (parts.length > 1) {
      const x = parts[0], lx = x.toLowerCase();
      if (/^\d+[a-z]?$/i.test(x) || lx === nm || (br && lx.includes(br))) parts.shift(); else break;
    }
    return parts.join(', ');
  }

  return {
    DAILY_GUARD, REUSE_MS, FUEL_ID, cleanAddress,
    ON_SIDE_KM, ON_SIDE_MIN, sideOf, onSide, groupRows, sideRankKey, SEARCHED_KM, SEARCHED_DAYS, unsearched, addSearched,
    pointSegKm, offRoadKm, alongPoints, thinShape, roadStore, offKmOf, estAddedOff, MAX_FUEL_ROWS, FUEL_EXTRA_REQUESTS,
    haversineKm, corridorDetourKm, evenIndices, thinEvenly, samplePoints, remainingPoints, allowedLegs, shortlist, pickInsertion, allCandidates, realTimeShortlist, detourText, estAddedMin, rankByAdded,
    searchBudget, searchRecord, mergeStations, sameRouteKey, nameHasBrand, isStationName, cleanStations, CLEAN_FLAG, cleanStationsOnce, stationsOfBrand, mapLimit,
  };
});

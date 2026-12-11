'use strict';
// Block AB (item 76, 11 Dec 2026): the fuel shortlist on the real road.
// Run as its own node script: node test/blockab.test.js
// Worked numbers (R = 6371 km, so 1 degree = 111.1949 km; on the equator 0.01 degree = 1.11195 km):
//   pointSegKm: p (0.009, 0.01) beside the segment (0, 0) -> (0, 0.02): 0.009 x 111.1949 = 1.00075 km;
//               p (0, 0.03) past its end: the distance to (0, 0.02) = 1.11195 km.
//   alongPoints of (0, 0) -> (0, 0.1) (11.1195 km): every 4 km -> lng 0.035973 and 0.071946 (3.12 km left >= 2: both kept);
//               every 5 km -> only lng 0.044966 (the 10 km point is 1.12 km from the end, under 2.5: dropped).
//   thinShape: 11 points 10.0 m apart (0.00009 degree of lng), 30 m -> points 0, 3, 6, 9 and the last (10): 5 points.
//   offKmOf: station (0.009, 0.05) on the leg (0, 0) -> (0, 0.1): 1.00075 km from the road [a, b] and from the straight line
//               (the fallback) alike; with a road bending through (0.05, 0.05): the diagonal is |0.009 - 0.05| / sqrt 2 = 0.02899 degree = 3.224 km.
//   estAddedOff: 1 km off, leg 11.1195 km (Budget.speedFor 40 km/h), road factor 1.3: 2 x 1 x 1.3 / 40 x 60 = 3.9 min.
//   realTimeShortlist with the direct leg known: two stations x (in + out) = 4 requests, the direct leg never fetched;
//               a cap of 2 prices one station only.
const Fuel = require('../fuel.js');
const Providers = require('../providers.js');
const TT = require('../traveltimes.js');
const Budget = require('../budget.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const near = (x, y, eps) => x != null && Math.abs(x - y) <= (eps == null ? 1e-3 : eps);
const P = (lat, lng) => ({ lat, lng });
const key = (p) => p.lat.toFixed(5) + ',' + p.lng.toFixed(5);
const kd = (p, extra) => Object.assign({}, p, { key: key(p) }, extra || {});

(async () => {
  console.log('1. constants');
  ok(Fuel.MAX_FUEL_ROWS === 10, 'ten stations priced per search');
  ok(Fuel.FUEL_EXTRA_REQUESTS === 20, 'a search may make legs + 20 TomTom requests');

  console.log('2. distance to the road');
  ok(near(Fuel.pointSegKm(P(0.009, 0.01), P(0, 0), P(0, 0.02)), 1.00075), 'beside a segment: 1.00075 km', Fuel.pointSegKm(P(0.009, 0.01), P(0, 0), P(0, 0.02)));
  ok(near(Fuel.pointSegKm(P(0, 0.03), P(0, 0), P(0, 0.02)), 1.11195), 'past its end: the distance to the end point, 1.11195 km');
  ok(near(Fuel.offRoadKm(P(0.009, 0.01), [P(0, 0), P(0, 0.02), P(0.02, 0.02)]), 1.00075), 'offRoadKm: the nearest segment of a bending road');
  ok(near(Fuel.offRoadKm(P(0, 0.01), [P(0, 0)]), 1.11195), 'a one-point shape: the distance to that point');
  ok(Fuel.offRoadKm(P(0, 0), []) === null && Fuel.offRoadKm(P(0, 0), null) === null, 'no shape: null');

  console.log('3. points along the road');
  const L = [P(0, 0), P(0, 0.1)];
  const a4 = Fuel.alongPoints(L, 4);
  ok(a4.length === 2 && near(a4[0].lng, 0.035973, 1e-6) && near(a4[1].lng, 0.071946, 1e-6), 'every 4 km on 11.12 km: two points (0.035973, 0.071946)', a4);
  const a5 = Fuel.alongPoints(L, 5);
  ok(a5.length === 1 && near(a5[0].lng, 0.044966, 1e-6), 'every 5 km: one point (the 10 km one is 1.12 km from the end, dropped)', a5);
  const bend = [P(0, 0), P(0.05, 0.05), P(0, 0.1)];
  ok(Fuel.alongPoints(bend, 4).some((p) => p.lat > 0.03), 'on a bending road the points follow the bend');
  ok(Fuel.alongPoints([P(0, 0)], 4).length === 0 && Fuel.alongPoints(L, 0).length === 0, 'no points from a one-point shape or a zero spacing');

  console.log('4. samplePoints with roads');
  const rp = [P(0, 0), P(0, 0.1)];
  const old = Fuel.samplePoints(rp, 4, 50);
  ok(JSON.stringify(Fuel.samplePoints(rp, 4, 50, null)) === JSON.stringify(old) && JSON.stringify(Fuel.samplePoints(rp, 4, 50, [])) === JSON.stringify(old), 'no roads: exactly the old straight-line points');
  ok(old.every((p) => p.lat === 0), 'the old points sit on the straight line');
  const withRoad = Fuel.samplePoints(rp, 4, 50, [bend]);
  ok(withRoad.length > old.length && withRoad.some((p) => p.lat > 0.03), 'with the bending road: more points, along the bend', withRoad.length);
  ok(near(withRoad[0].lat, 0) && near(withRoad[0].lng, 0) && withRoad.some((p) => near(p.lat, 0) && near(p.lng, 0.1)), 'the route points stay in');
  ok(Fuel.samplePoints(rp, 4, 3, [bend]).length === 3, 'the cap still holds (thinned evenly)');

  console.log('5. thinning TomTom\'s points');
  const dense = Array.from({ length: 11 }, (_, i) => P(0, i * 0.00009));
  const th = Fuel.thinShape(dense, 30);
  ok(th.length === 5 && near(th[1].lng, 0.00027, 1e-9) && near(th[4].lng, 0.0009, 1e-9), 'every 10 m, thinned to 30 m: 5 points (0, 3, 6, 9, last)', th);
  const route = { legs: [{ points: dense.slice(0, 6).map((p) => ({ latitude: p.lat, longitude: p.lng })) }, { points: dense.slice(5).map((p) => ({ latitude: p.lat, longitude: p.lng })) }] };
  const so = Providers.shapeOf(route);
  ok(Array.isArray(so) && so.length === 5 && near(so[so.length - 1].lng, 0.0009, 1e-9), 'Providers.shapeOf joins the legs\' points and thins them the same way', so);
  ok(Providers.shapeOf({ legs: [{ points: [{ latitude: 1, longitude: 2 }] }] }) === null && Providers.shapeOf({}) === null, 'fewer than 2 points: null');

  console.log('6. the TomTom request');
  const A = P(3.10, 101.74), B = P(3.05, 101.56);
  const u1 = Providers.routeUrl(A, B, null, 'KEY', Date.now());
  const u2 = Providers.routeUrl(A, B, null, 'KEY', Date.now(), true);
  ok(/routeRepresentation=summaryOnly/.test(u1) && !/polyline/.test(u1), 'no shape asked: summaryOnly as before');
  ok(/routeRepresentation=polyline/.test(u2) && u2.replace('polyline', 'summaryOnly') === u1, 'shape asked: the same request with routeRepresentation=polyline');
  const realFetch = global.fetch;
  const seen = [];
  global.fetch = async (url) => {
    seen.push(String(url));
    const poly = /polyline/.test(url);
    return { ok: true, status: 200, json: async () => ({ routes: [{ summary: { travelTimeInSeconds: 1800, lengthInMeters: 25000, historicTrafficTravelTimeInSeconds: 1700 }, legs: poly ? [{ points: [{ latitude: 3.10, longitude: 101.74 }, { latitude: 3.08, longitude: 101.74 }, { latitude: 3.05, longitude: 101.56 }] }] : undefined }] }) };
  };
  try {
    const r1 = await Providers.routeLeg(A, B, null, 'KEY');
    ok(r1.seconds === 1800 && !('shape' in r1), 'routeLeg without opts: no shape key (unchanged answer)', r1);
    const r2 = await Providers.routeLeg(A, B, null, 'KEY', null, { shape: true });
    ok(r2.seconds === 1800 && r2.typicalSeconds === 1700 && Array.isArray(r2.shape) && r2.shape.length === 3, 'routeLeg with {shape: true}: the times plus a 3-point road', r2);
    ok(/summaryOnly/.test(seen[0]) && /polyline/.test(seen[1]), 'the two requests asked summaryOnly, then polyline');
  } finally { global.fetch = realFetch; }

  console.log('7. the road memory');
  const rs = Fuel.roadStore(2);
  rs.put('a', 'b', [P(0, 0), P(0, 1)]);
  ok(rs.get('a', 'b') && rs.get('a', 'b').length === 2 && rs.get('b', 'a') === null, 'kept by direction (a>b), not the reverse');
  rs.put(null, 'b', [P(0, 0), P(0, 1)]); rs.put('a', 'a', [P(0, 0), P(0, 1)]); rs.put('c', 'd', [P(0, 0)]);
  ok(rs.size() === 1, 'not kept: a point that is not a saved place, the same place twice, a one-point road');
  rs.put('c', 'd', [P(0, 0), P(0, 1)]); rs.put('e', 'f', [P(0, 0), P(0, 1)]);
  ok(rs.size() === 2 && rs.get('a', 'b') === null && rs.get('e', 'f'), 'over its size the oldest goes first');
  ok(rs.get(null, 'b') === null && rs.get('x', 'y') === null, 'unknown pairs: null');

  console.log('8. how far off the way (the ranking)');
  const a = kd(P(0, 0)), b = kd(P(0, 0.1)), st = kd(P(0.009, 0.05), { placeId: 's1', name: 'S1' });
  const c = { station: st, a, b, legIndex: 0 };
  ok(near(Fuel.offKmOf(c, [[a, b]]), 1.00075), 'with the road [a, b]: 1.00075 km');
  ok(near(Fuel.offKmOf(c, null), 1.00075) && near(Fuel.offKmOf(c, [null]), 1.00075), 'fallback (no road): the distance to the straight line a -> b, the same unit');
  ok(near(Fuel.offKmOf(c, [bend]), 3.224, 1e-3), 'with a road bending away through (0.05, 0.05): 3.224 km', Fuel.offKmOf(c, [bend]));
  ok(near(Fuel.estAddedOff(1, a, b, Budget.speedFor, Budget.ROAD_FACTOR), 3.9, 1e-9), 'estimated added minutes: 2 x 1 km x 1.3 / 40 km/h x 60 = 3.9 min');

  console.log('9. realTimeShortlist: rank by the road, known legs never fetched, the cap');
  const s1 = kd(P(0.001, 0.05), { placeId: 'near', name: 'Near' }), s2 = kd(P(0.02, 0.05), { placeId: 'far', name: 'Far' });
  const cands = Fuel.allCandidates([a, b], [s2, s1], [{ index: 0, from: 0, to: 1 }]);
  const asked = [];
  const fetchMin = async (p, q) => { asked.push(p.key + '>' + q.key); return 10; };
  const knownLegs = new Map([[a.key + '>' + b.key, 20]]);
  const rank = (x) => Fuel.offKmOf(x, [[a, b]]);
  const r = await Fuel.realTimeShortlist(cands, () => 0, fetchMin, 10, 22, { rankKey: rank, known: knownLegs });
  ok(r.requests === 4 && !asked.includes(a.key + '>' + b.key), 'two stations: 4 requests (in + out each); the known direct leg not fetched', asked);
  ok(r.sorted.length === 2 && r.sorted.every((x) => x.detourMin === 0), 'both priced with the known direct leg: 10 + 10 - 20 = 0');
  ok(r.times.get(a.key + '>' + b.key) === 20, 'the known leg is in the times handed back (the record reads it)');
  asked.length = 0;
  const r2 = await Fuel.realTimeShortlist(cands, () => 0, fetchMin, 10, 2, { rankKey: rank, known: knownLegs });
  ok(r2.sorted.length === 1 && r2.sorted[0].station.placeId === 'near' && r2.requests === 2, 'a cap of 2: only the station closest to the road is priced (Near)', r2.sorted.map((x) => x.station.placeId));
  const rOld = await Fuel.realTimeShortlist(cands, () => 0, fetchMin, 10, 22, { addedMin: (x) => (x.station.placeId === 'far' ? 0 : 5) });
  ok(rOld.requests === 5, 'without known legs the direct leg is fetched as before (1 + 2 x 2 = 5)', rOld.requests);

  console.log('10. the search record');
  const rec = Fuel.searchRecord({ at: 'x', brand: 'Caltex', pts: [a, b], legs: [{ index: 0 }], sorted: r.sorted, times: r.times, estAdded: () => 1.234, offKm: rank, roads: [{ leg: 0, src: 'fresh', points: 6, extra: 1 }] });
  ok(rec.shortlist[0].offRoadKm != null && rec.shortlist.every((x) => /^\d+(\.\d{1,2})?$/.test(String(x.offRoadKm))), 'every row carries offRoadKm (km, 2 decimals)', rec.shortlist.map((x) => x.offRoadKm));
  ok(JSON.stringify(rec.roads) === JSON.stringify([{ leg: 0, src: 'fresh', points: 6 }]), 'roads: leg, src, points (nothing else)', rec.roads);
  const recOld = Fuel.searchRecord({ at: 'x', brand: 'Caltex', pts: [a, b], legs: [], sorted: r.sorted, times: r.times });
  ok(!('roads' in JSON.parse(JSON.stringify(recOld))) && !('offRoadKm' in JSON.parse(JSON.stringify(recOld)).shortlist[0]), 'an older caller\'s record is unchanged (no new keys in JSON)');

  console.log('11. PLAN\'s check asks for the road (the chosen order only)');
  const calls = [];
  const fetchLeg = async (x, y, at, lo) => { calls.push(lo || null); return { seconds: 60, metres: 1000, typicalSeconds: 60 }; };
  await TT.checkLegs([{ a: { pid: 'p1' }, b: { pid: 'p2' }, at: 0 }], fetchLeg, null, 0, { shape: true });
  await TT.checkLegs([{ a: { pid: 'p1' }, b: { pid: 'p2' }, at: 0 }], fetchLeg, null, 0, {});
  ok(calls.length === 2 && calls[0] && calls[0].shape === true && calls[1] === null, 'checkLegs passes {shape: true} only when asked', calls);
  const inner = [];
  const sf = TT.sessionFetch(TT.planSession(), async (x, y, at, onCount, lo) => { inner.push(lo || null); onCount(1); return { seconds: 1 }; }, (x, y, at) => x.pid + '>' + y.pid + '@' + at, () => 0, null);
  await sf({ pid: 'p1' }, { pid: 'p2' }, 5, { shape: true });
  await sf({ pid: 'p1' }, { pid: 'p3' }, 5);
  await sf({ pid: 'p1' }, { pid: 'p2' }, 5, { shape: true });
  ok(inner.length === 2 && inner[0].shape === true && inner[1] === null, 'sessionFetch hands {shape: true} to the fetch; an identical request is answered from memory (2 fetches for 3 asks)', inner);

  console.log('\n' + passes + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.log('TEST ERROR ' + (e && e.stack || e)); process.exit(1); });

'use strict';
// Part 7 (29 Nov 2026): the fuel search missed Caltex Serdang Raya, on the road in the middle of a long leg. A mocked world of the
// 27 Nov shape (Carrier International (Bangi) -> Colgate-Palmolive -> Eastern Press -> Home Bloomsvale) walks every stage where a
// station can be lost: the search points (along the legs, not only at the stops), the 3 km search radius, the name filter (shops
// inside stations), the 40 m / 150 m merge, the best-8 shortlist and the 16-request cap. No real Google or TomTom call: both are mocks.
// The clock is pinned (27 Nov 2026 11:30 MYT).
// Run: TZ=Asia/Kuala_Lumpur node test/fuelcorridor.test.js
const Fuel = require('../fuel.js');
const Budget = require('../budget.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const PIN = Date.UTC(2026, 10, 27, 3, 30);
Date.now = () => PIN; // pinned clock

const llKey = (p) => Number(p.lat).toFixed(5) + ',' + Number(p.lng).toFixed(5);
const key = (p) => Object.assign({}, p, { key: llKey(p) });
// the remaining route at the search (the origin = Carrier, where he was); the first leg is ~40 km
const CARRIER = { id: 'carrier', name: 'Carrier International (Bangi)', lat: 2.9000, lng: 101.7800 };
const COLGATE = { id: 'colgate', name: 'Colgate-Palmolive', lat: 3.2200, lng: 101.8200 };
const EASTERN = { id: 'eastern', name: 'Eastern Press', lat: 3.2500, lng: 101.8000 };
const HOME = { id: 'end', name: 'Home Bloomsvale', lat: 3.0757673, lng: 101.6609445 };
const route = { origin: CARRIER, stops: [COLGATE, EASTERN].map((s) => Object.assign({}, s, { status: null })), end: HOME };
const pts = Fuel.remainingPoints(route).map(key);
const legs = Fuel.allowedLegs(route);
// a point a fraction f along a -> b, pushed `off` metres east
const along = (a, b, f, off) => ({ lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f + (off || 0) / 111320 });
const near = (p, m) => ({ lat: p.lat + m / 111320, lng: p.lng + m / 111320 / 2 });
// the stations Google knows: Serdang Raya halfway along the 40 km leg (50 m off the line), four next to the stops (each costs a
// U-turn / a queue: +1, +5, +8, +9 min on the road), a shop inside a station, and a near-duplicate entry of one of them
const MID = Object.assign({ id: 'g-serdang', name: 'Caltex Serdang Raya', address: 'Jalan Serdang Raya', penalty: 0 }, along(CARRIER, COLGATE, 0.5, 50));
const STATIONS = [
  MID,
  Object.assign({ id: 'g-bangi', name: 'Caltex Bangi', address: 'Bangi', penalty: 1 }, near(CARRIER, 300)),
  Object.assign({ id: 'g-colgate', name: 'Caltex Colgate', address: 'Section 51', penalty: 5 }, near(COLGATE, 400)),
  Object.assign({ id: 'g-eastern', name: 'Caltex Eastern', address: 'Section 13', penalty: 8 }, near(EASTERN, 500)),
  Object.assign({ id: 'g-home', name: 'Caltex Bloomsvale', address: 'Bloomsvale', penalty: 9 }, near(HOME, 600)),
  Object.assign({ id: 'g-zus', name: 'ZUS Coffee - Caltex Bangi', address: 'Bangi', penalty: 0 }, near(CARRIER, 310)),
  Object.assign({ id: 'g-bangi-dup', name: 'Caltex Bangi', address: 'Bangi', penalty: 1 }, near(CARRIER, 330)),
];
// mocked Places text search: up to 20 results within the bias circle (the 3 km radius the app sends)
const googleCalls = [];
function searchGoogle(bias) {
  googleCalls.push(bias);
  return STATIONS.filter((s) => Fuel.haversineKm(s, bias) * 1000 <= bias.radius).slice(0, 20);
}
// mocked TomTom: road = 1.25 x straight line at 60 km/h, + the station's own penalty on the leg into it
const STA = new Map(STATIONS.map((s) => [llKey(s), s]));
const roadMin = (a, b) => Fuel.haversineKm(a, b) * 1.25 / 60 * 60 + ((STA.get(b.key) || {}).penalty || 0);
let ttRequests = 0;
const fetchMin = async (a, b) => { ttRequests++; return roadMin(a, b); };
const estMin = (a, b) => (a.key === b.key ? 0 : Budget.estSec(a, b) / 60);
const addedMin = (c) => Fuel.estAddedMin(c.a, c.station, c.b, Budget.speedFor, Budget.ROAD_FACTOR);

(async () => {
  console.log('stage 1: search points sit along the whole remaining route (every 4 km on each leg), at most 50');
  const samples = Fuel.samplePoints(pts, 4, 50);
  ok(samples.length <= 50, 'at most 50 searches per tap', samples.length);
  const minToMid = Math.min(...samples.map((p) => Fuel.haversineKm(p, MID)));
  const minStopToMid = Math.min(...pts.map((p) => Fuel.haversineKm(p, MID)));
  ok(minStopToMid > 15, 'Serdang Raya is far from every stop (' + minStopToMid.toFixed(1) + ' km)');
  ok(minToMid < 3, 'a search point lies within the 3 km radius of it (' + minToMid.toFixed(2) + ' km): the search points are along the legs');

  console.log('stage 2-4: found, the name filter, the merge');
  const budget = Fuel.searchBudget(samples.length, 50, 0);
  const targets = Fuel.evenIndices(samples.length, budget).map((i) => samples[i]);
  const found = [];
  let raw = 0, kept = 0;
  targets.forEach((pt) => {
    const res = searchGoogle({ lat: pt.lat, lng: pt.lng, radius: 3000 });
    raw += res.length;
    res.filter((r) => Fuel.nameHasBrand(r.name, 'Caltex') && Fuel.isStationName(r.name, 'Caltex')).forEach((r) => { kept++; found.push({ placeId: r.id, name: r.name, address: r.address, lat: r.lat, lng: r.lng, brand: 'Caltex' }); });
  });
  ok(found.some((f) => f.placeId === 'g-serdang'), 'found: Serdang Raya is in the results');
  ok(!found.some((f) => f.placeId === 'g-zus'), 'the name filter drops the shop inside a station (ZUS Coffee - Caltex Bangi)');
  const remembered = [{ placeId: 'r-old', name: 'Caltex Kajang', lat: 2.99, lng: 101.79, brand: 'Caltex', savedAt: '2026-11-20T00:00:00.000Z' }];
  const merged = Fuel.cleanStations(Fuel.mergeStations(remembered, found, '2026-11-27T03:30:00.000Z'), 'Caltex');
  const known = Fuel.stationsOfBrand(merged, 'Caltex');
  ok(known.some((s) => s.placeId === 'g-serdang'), 'the merge keeps Serdang Raya (nothing within 40 m / 150 m of it)');
  ok(known.filter((s) => s.name === 'Caltex Bangi').length === 1, 'the near-duplicate Caltex Bangi entry merges into one');
  ok(known.some((s) => s.placeId === 'r-old'), 'a remembered station still counts as a candidate');
  console.log('     stage counts: searched ' + targets.length + ', found ' + raw + ', after filter ' + kept + ', after merge ' + known.length);

  const stationPts = known.map((st) => Object.assign({}, st, { fuel: true, key: llKey(st) }));
  const cands = Fuel.allCandidates(pts, stationPts, legs);

  console.log('stage 5-6: the shortlist and the 16-request cap - the old ranking misses it (the cause)');
  ttRequests = 0;
  const old = await Fuel.realTimeShortlist(cands, estMin, fetchMin, 8, 16);
  ok(!old.sorted.some((c) => c.station.placeId === 'g-serdang'), 'reproduced: the old ranking never shortlists Serdang Raya', old.sorted.map((c) => c.station.name + ' ' + Fuel.detourText(c)));
  const oldEst = Math.min(...cands.filter((c) => c.station.placeId === 'g-serdang').map((c) => estMin(c.a, c.station) + estMin(c.station, c.b) - estMin(c.a, c.b)));
  ok(oldEst > 15, 'why: its old estimate was +' + Math.round(oldEst) + ' min (two 18 km halves at 40 km/h vs one 36 km leg at 75 km/h)');
  ok(old.requests <= 16, 'the old search kept the 16-request cap', old.requests);
  console.log('     old options: ' + old.sorted.map((c) => c.station.name + ' ' + Fuel.detourText(c)).join(', '));

  console.log('the fix: shortlist by estimated added time on the leg, one entry per station');
  ttRequests = 0;
  const pick = await Fuel.realTimeShortlist(cands, estMin, fetchMin, 8, 16, { addedMin });
  ok(pick.sorted.length && pick.sorted[0].station.placeId === 'g-serdang', 'Serdang Raya is offered first', pick.sorted.map((c) => c.station.name + ' ' + Fuel.detourText(c)));
  ok(Fuel.detourText(pick.sorted[0]) === '+0 min', 'it adds about 0 min', Fuel.detourText(pick.sorted[0]));
  ok(pick.sorted[0].a.id === 'carrier' && pick.sorted[0].b.id === 'colgate', 'between Carrier International and Colgate-Palmolive');
  ok(pick.requests <= 16 && ttRequests <= 16, 'at most 16 TomTom requests per fuel search', { requests: pick.requests, ttRequests });
  ok(new Set(pick.sorted.map((c) => c.station.placeId)).size === pick.sorted.length, 'each station once in the shortlist');
  ok(pick.sorted.some((c) => c.station.placeId === 'r-old') || cands.some((c) => c.station.placeId === 'r-old'), 'remembered stations are candidates');
  console.log('     new options: ' + pick.sorted.map((c) => c.station.name + ' ' + Fuel.detourText(c)).join(', '));
  ok(Math.round(Fuel.estAddedMin(CARRIER, MID, COLGATE, Budget.speedFor, Budget.ROAD_FACTOR)) === 0, 'estAddedMin: a station on the line adds ~0 min');
  ok(Fuel.estAddedMin(CARRIER, near(CARRIER, 3000), COLGATE, Budget.speedFor, 1.3) > 0, 'estAddedMin: off the line adds time');

  console.log('\n' + passes + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
})();

'use strict';
// 29 Nov 2026 block: Part 9 (End break notice), Part 11 (Signed DO under With you), Part 12 (the km of a 27 Nov-shaped day:
// which legs are missing and why), Part 10 (a proof kept on an open stop survives a re-solve). Pure modules only; the browser
// side is tools/smoke-day29.js and tools/smoke-proof.js. The clock is pinned (28 Nov 2026 12:00 MYT).
// Run: TZ=Asia/Kuala_Lumpur node test/block29.test.js
const LunchBreak = require('../lunchbreak.js');
const OnBoard = require('../onboard.js');
const DL = require('../daylog.js');
const Reached = require('../reached.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const PIN = Date.UTC(2026, 10, 28, 4, 0);
Date.now = () => PIN; // pinned clock
const MIN = 60000;

console.log('Part 9: End break -> "Break: <min> min"');
{
  const st = LunchBreak.start(LunchBreak.fresh('2026-11-28'), PIN);
  const s = { lunchBreakOn: true, lunchBreakFrom: '12:00', lunchBreakMin: 60 };
  ok(LunchBreak.takenText(st) === null, 'while the break runs: no notice');
  ok(LunchBreak.takenText(LunchBreak.end(st, s, PIN + 42 * MIN)) === 'Break: 42 min', 'ended after 42 min: "Break: 42 min"');
  ok(LunchBreak.takenText(LunchBreak.end(st, s, PIN + 42 * MIN + 29000)) === 'Break: 42 min', 'rounded to the minute');
  ok(LunchBreak.takenText(LunchBreak.end(st, s, PIN + 90 * MIN)) === 'Break: 60 min', 'never more than the break length (End is capped at it)');
}

console.log('Part 11: one "Signed DO - <customer>" per delivery under With you');
{
  let loose = [];
  loose = OnBoard.addSignedDo(loose, { proofId: 'pf1', customer: 'Beta Customer', at: PIN });
  loose = OnBoard.addSignedDo(loose, { proofId: 'pf1', customer: 'Beta Customer', at: PIN + MIN });
  ok(loose.length === 1 && loose[0].item === 'Signed DO - Beta Customer' && loose[0].status === 'with-me' && loose[0].signedDo === true, 'one entry per delivery (a second save adds nothing)', loose);
  const items = OnBoard.onBoard({ jobs: [], loose, nameOf: (x) => x }, PIN + 2 * MIN);
  ok(items.length === 1 && items[0].kind === 'loose' && items[0].item === 'Signed DO - Beta Customer', 'it is listed under With you as a loose item (Dropped off like any item)', items);
  const dropped = OnBoard.dropOff(loose, loose[0].id, PIN + 5 * MIN, 'Office');
  ok(OnBoard.onBoard({ jobs: [], loose: dropped, nameOf: (x) => x }, PIN + 6 * MIN).length === 0, 'Dropped off: gone from With you');
  const ex = OnBoard.summaryExtra({ jobs: [], loose, nameOf: (x) => x }, PIN + 3 * MIN, PIN - 12 * 60 * MIN, PIN + 12 * 60 * MIN);
  ok(ex.withYou.length === 1 && ex.withYou[0].item === 'Signed DO - Beta Customer', 'the day summary / recap list it under Still with you', ex.withYou);
  ok(OnBoard.removeSignedDo(loose, 'pf1').length === 0 && OnBoard.removeSignedDo(dropped, 'pf1').length === 1, 'Undo of the DONE removes it, unless it was already dropped off');
  ok(OnBoard.addSignedDo(loose, { proofId: 'pf2', customer: 'Delta Works', at: PIN }).length === 2, 'another delivery: its own entry');
  ok(OnBoard.addSignedDo([], null).length === 0, 'no proof: nothing');
}

console.log('Part 10: a proof kept on an open stop survives a re-solve, not a new day');
{
  const old = [{ placeId: 'pC', reachedAt: PIN, reachedSource: 'tap', proofId: 'pf9', actions: [] }];
  const fresh = [{ placeId: 'pC', actions: [] }];
  const kept = Reached.keepStateOf(old, fresh);
  ok(kept[0].proofId === 'pf9' && kept[0].reachedAt === PIN, 'Replan / No detour / Avoid lunch keep the kept proof on the stop');
  ok(Reached.carryForward(old[0]).proofId === undefined, 'a stop carried to another day starts without it');
}

console.log('Part 12: a 27 Nov-shaped day: which legs are missing and why');
{
  const H = { lat: 3.0757673, lng: 101.6609445 };
  const P = { q1: { name: 'Carrier', lat: 2.96, lng: 101.78 }, q2: { name: 'Colgate', lat: 3.05, lng: 101.61 }, q3: { name: 'Eastern Press', lat: 3.08, lng: 101.56 }, q4: { name: 'Pos', lat: 3.10, lng: 101.62 } };
  const FUEL = { name: 'Caltex Serdang Raya', lat: 3.02, lng: 101.70 };
  const places = Object.assign({ home: Object.assign({ name: 'Home' }, H), __fuel__: FUEL }, P);
  const jobs = ['q1', 'q2', 'q3', 'q4'].map((p, i) => ({ id: 'k' + i, pickups: [], inHandItem: 'Item ' + i, deliveryPlaceId: p, status: 'pending' }));
  const day = DL.newDay({ date: '2026-11-27' });
  const iso = (h, m) => new Date(Date.UTC(2026, 10, 27, h - 8, m)).toISOString();
  DL.recordPlan(day, { nowIso: iso(1, 27), start: H, departAtIso: iso(1, 27), jobs, places, stopOrder: ['q1', 'q2', 'q3', 'q4'] });
  // the plan's own table holds its points only (home, the four stops); the fuel station is not one of them, not a saved place
  // (no learned time), and a PLAN on a running day carries legs between plan points only
  const pts = [H, P.q1, P.q2, P.q3, P.q4, H];
  const sec = (a, b) => Math.round(DL.distM(a, b) * 1.3 / 40 * 3.6);
  const mats = [{ departAt: iso(1, 27), m: pts.map((a) => pts.map((b) => sec(a, b))), d: pts.map((a) => pts.map((b) => Math.round(DL.distM(a, b) * 1.3))) }];
  const visits = [['q1', 10], ['q2', 11], ['q3', 11.5], ['__fuel__', 12], ['q4', 13]];
  let prev = H;
  const held = [];
  visits.forEach(([id, h], i) => {
    const to = id === '__fuel__' ? FUEL : P[id];
    const t = iso(Math.floor(h), (h % 1) * 60);
    if (id === '__fuel__') DL.recordFuel(day, { nowIso: t, stopId: id, name: FUEL.name, places });
    else DL.recordDone(day, { nowIso: t, stopId: id, actions: [{ jobId: 'k' + ['q1', 'q2', 'q3', 'q4'].indexOf(id), kind: 'deliver', item: '' }], places });
    held.push(!!DL.holdLeg(day, prev, to, { matrices: mats, points: pts, atMs: Date.parse(t), carry: {}, learned: () => null }));
    prev = to;
  });
  ok(held.join() === 'true,true,true,false,false', 'the app holds every leg at DONE except into and out of the fuel stop', held);
  const s = DL.summarise(day, jobs, places);
  const miss = DL.missingLegs(day, s);
  ok(s.km.status === 'unavailable' && s.route.needs && s.route.pointsOk && miss.length === 2, 'so the km is unavailable: two legs missing', { km: s.km, n: miss.length });
  ok(miss[0].a.lat === P.q3.lat && miss[0].b.lat === FUEL.lat && miss[1].a.lat === FUEL.lat && miss[1].b.lat === P.q4.lat, 'the missing legs: Eastern Press -> fuel station, fuel station -> Pos');
  // the old retry looked only in the learned memory (saved places): a fuel station never matches one, so a tap could change nothing
  miss.forEach((g) => { day.legs[g.key] = { m: Math.round(DL.distM(g.a, g.b) * 1.3), s: 600 }; });
  ok(DL.summarise(day, jobs, places).km.status === 'ok', 'once those two legs are fetched, the km shows');
  // an unknown point never makes the chain silently "unknown": a missing start falls back to the first visited stop
  const d2 = JSON.parse(JSON.stringify(day)); d2.planSnapshot.start = null;
  const s2 = DL.summarise(d2, jobs, places);
  ok(s2.route.pointsOk && s2.route.points[0].lat === P.q1.lat, 'no stored start point: the chain starts at the first visited stop (was: unknown, retry silent)', s2.route.points[0]);
  const d3 = JSON.parse(JSON.stringify(day)); d3.places = {}; delete d3.places.q2;
  const places3 = Object.assign({}, places); delete places3.q2;
  const s3 = DL.summarise(d3, jobs, places3);
  ok(!s3.route.pointsOk && s3.route.unknown.join() === 'q2', 'a stop whose location is not stored is named (the retry says which)', s3.route.unknown);
  const d4 = JSON.parse(JSON.stringify(day)); d4.places = Object.assign({}, d4.places); d4.places['q2#2'] = undefined;
  DL.recordDone(d4, { nowIso: iso(14, 0), stopId: 'q2#2', actions: [], places: {} });
  ok(DL.summarise(d4, jobs, places).route.pointsOk, 'a second visit "q2#2" never snapshotted resolves to its saved place');
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

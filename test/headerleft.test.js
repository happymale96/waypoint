'use strict';
// Part 8 (29 Nov 2026): after a stop was moved with ▲ / ▼ the Route header read "74 h 46 min left" with 3 stops left at 12:09,
// while the cards were right and home was at 14:56 (correct: 2 h 47 min). Two of the three pending stops were errands, a lunch
// break sat between them, and the third was the fuel stop, searched from a live fix after the last DONE.
// Cause: the leg from the last done stop into the fuel stop had no time anywhere (the fuel table holds the legs of its own search,
// from the live fix; the done stop was not one of its points), so Solver.retime used BIG = 3 days for it: the excess is one leg of
// 72 h, not 24 h per stop. The cards show only the clock time (14:56 three days later reads 14:56), the header shows the duration.
// Reproduced with TravelTimes.moveStop + the app's own timing path (Solver.retime -> LunchBreak.applyBreak -> Solver.liveView).
// The clock is pinned (27 Nov 2026 12:09 MYT).
// Run: TZ=Asia/Kuala_Lumpur node test/headerleft.test.js
const Solver = require('../solver.js');
const TT = require('../traveltimes.js');
const LunchBreak = require('../lunchbreak.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const kl = (h, m) => Date.UTC(2026, 10, 27, h - 8, m);
const NOW = kl(12, 9) + 20000; // 12:09:20
Date.now = () => NOW; // pinned clock
const hm = (ms) => { const d = new Date(ms + 8 * 3600000); return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); };
const llKey = (p) => Number(p.lat).toFixed(5) + ',' + Number(p.lng).toFixed(5);

const places = {
  home: { id: 'home', name: 'Home Bloomsvale', lat: 3.0757673, lng: 101.6609445, type: 'home', dwellMin: 0, closedWindows: [] },
  pD: { id: 'pD', name: 'Eastern Press', lat: 3.1200, lng: 101.6000, type: 'factory', dwellMin: 15, closedWindows: [] },
  pE1: { id: 'pE1', name: 'Bank Islam', lat: 3.1000, lng: 101.6400, type: 'other', dwellMin: 10, closedWindows: [] },
  pE2: { id: 'pE2', name: 'Pos Malaysia', lat: 3.13725, lng: 101.6300, type: 'other', dwellMin: 10, closedWindows: [] },
};
const job = (id, o) => Object.assign({ id, pickups: [], deliveryPlaceId: null, errandPlaceId: null, inHandItem: '', notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', createdAt: id }, o);
const jobs = [job('jD', { inHandItem: 'Brackets', deliveryPlaceId: 'pD' }), job('jE1', { errandPlaceId: 'pE1', notes: 'Bank in cheque' }), job('jE2', { errandPlaceId: 'pE2', notes: 'Post parcel' })];
const DEP = new Date(kl(8, 54)).toISOString();
const keys = ['home'].concat(Solver.buildStops(jobs, places).stopIds, ['home']);
// the plan's routing table (minutes): every pair the PLAN needed
const MIN = { 'home-pD': 35, 'home-pE1': 20, 'home-pE2': 30, 'pD-pE1': 18, 'pD-pE2': 14, 'pE1-pE2': 16, 'pE2-pE1': 16, 'pE1-pD': 18, 'pE2-pD': 14, 'pE1-home': 54, 'pE2-home': 30, 'pD-home': 35 };
const cell = (a, b) => (a === b ? 0 : MIN[a + '-' + b] != null ? MIN[a + '-' + b] * 60 : null);
const matrices = [{ departAt: DEP, m: keys.map((a) => keys.map((b) => cell(a, b))) }];
const input = { start: places.home, end: places.home, jobs, places, departAtISO: DEP, noDetour: false, matrices };
const base = Solver.evaluate(input, ['pD', 'pE1', 'pE2']);
// Eastern Press done at 11:20; then the fuel search from the live fix L (on the road after Eastern Press) put Caltex 400 m from
// Eastern Press first: its table has L -> station and station -> Bank Islam (the insertion leg it chose), and the points of that search
const L = { lat: 3.1150, lng: 101.6100 };
const ST = { lat: 3.1200 + 400 / 111320, lng: 101.6000 }; // 400 m north of Eastern Press: about 1 min
const pid2key = {}; base.model.stopIds.forEach((id) => { pid2key[id] = llKey(places[id]); });
const ll = {}; [L, places.pE1, places.pE2, places.home].forEach((p) => { ll[llKey(p)] = { lat: p.lat, lng: p.lng }; });
const fz = { lat: ST.lat, lng: ST.lng, pid2key, ll, slices: [{ at: kl(11, 40), to: { [llKey(L)]: 240 }, from: { [llKey(places.pE1)]: 600 } }] };
const doneD = Object.assign({}, base.stops[0], { status: 'done', doneAt: new Date(kl(11, 20)).toISOString() });
const F = { placeId: '__fuel__', fuel: true, arriveAt: 0, departAt: 0, waitSec: 0, actions: [], detour: false, closedWarning: false };
const model = Object.assign({}, base.model, { fuelT: fz, dwellSec: Object.assign({}, base.model.dwellSec, { __fuel__: 7 * 60 }) });
const plan0 = Object.assign({}, base, { stops: [doneD, F, base.stops[1], base.stops[2]], model });
// the lunch break (assumed, 12:30 for 60 min): it falls between the two errands
const settings = { lunchBreakOn: true, lunchBreakFrom: '12:30', lunchBreakMin: 60 };
const lunch = LunchBreak.fresh('2026-11-27');
const timed = (p) => LunchBreak.applyBreak(Solver.retime(p, 0, new Date(NOW).toISOString(), null), lunch, settings, NOW);

console.log('the move: ▲ on Pos Malaysia (errand 2) over Bank Islam (errand 1)');
const jm = {}; jobs.forEach((j) => { jm[j.id] = j; });
const r = TT.moveStop(plan0.stops, 3, -1, jm);
ok(r && !r.refused && r.stops.map((s) => s.placeId).join() === 'pD,__fuel__,pE2,pE1', 'the order is now Eastern Press (done), fuel, Pos Malaysia, Bank Islam', r && r.stops.map((s) => s.placeId));
const moved = Object.assign({}, plan0, { stops: r.stops, order: r.stops.filter((s) => !s.fuel).map((s) => s.placeId) });
ok(TT.missingOrderLegs(moved, 0).length === 0, 'the arrows fill every missing PLAN-table leg (none here): the fuel legs are not in that check');

console.log('reproduced on the plan as stored before the fix (no model coordinates)');
{
  const old = JSON.parse(JSON.stringify(moved));
  delete old.model.coords;
  const v = Solver.liveView(timed(old), NOW);
  const h = Math.floor(v.leftSec / 3600), m = Math.round((v.leftSec % 3600) / 60);
  console.log('     header: ' + Solver.formatDuration(v.leftSec) + ' left, ' + v.left + ' stops left, home ' + hm(v.endArrival));
  ok(v.left === 3 && h === 74 && m === 46, 'header "74 h 46 min left" with 3 stops left', { h, m, left: v.left });
  ok(Math.abs(v.endArrival - 3 * 86400000 - kl(14, 56)) < 2 * 60000, 'while the end card reads about 14:56 (three days later: the card shows only the clock time)', hm(v.endArrival));
  const fixed = Solver.liveView(timed(moved), NOW);
  const excessMin = (v.endArrival - fixed.endArrival) / 60000;
  ok(Math.abs(excessMin - 72 * 60) < 2, 'the excess is ONE leg of 3 days (BIG, minus the ~1.5 min that leg really takes), not 24 h per stop', excessMin);
}

console.log('fixed: the leg is estimated from the coordinates');
{
  const v = Solver.liveView(timed(moved), NOW);
  const h = Math.floor(v.leftSec / 3600), m = Math.round((v.leftSec % 3600) / 60);
  console.log('     header: ' + Solver.formatDuration(v.leftSec) + ' left, ' + v.left + ' stops left, home ' + hm(v.endArrival));
  ok(h === 2 && m === 47, 'header reads 2 h 47 min', Solver.formatDuration(v.leftSec));
  ok(hm(v.endArrival) === '14:56' && v.endArrival - NOW < 3 * 3600000, 'home 14:56 today', hm(v.endArrival));
  const t = timed(moved);
  ok(t.lunch && t.lunch.beforePlaceId === 'pE1', 'the lunch break sits between the two errands', t.lunch);
  ok(t.stops.filter((s) => !s.status).every((s) => s.arriveAt - NOW < 6 * 3600000), 'every card time is today');
  // the same without a fuel stop: a pair the table never had (a moved order) is estimated too, never 3 days
  const noF = JSON.parse(JSON.stringify(Object.assign({}, moved, { stops: moved.stops.filter((s) => !s.fuel) })));
  const iE2 = keys.indexOf('pE2'), iD = keys.indexOf('pD');
  noF.model.matrices[0].m[iD][iE2] = null;
  const v2 = Solver.liveView(Solver.retime(noF, 0, new Date(NOW).toISOString(), null), NOW);
  ok(v2.leftSec < 6 * 3600, 'a table cell missing after a move: estimated, the header stays in hours', Solver.formatDuration(v2.leftSec));
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

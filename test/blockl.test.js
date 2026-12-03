'use strict';
// Block L. A = item 42 (two visits to one place); B = item 52 (Signed DO lines work like invoice lines); D = item 51 (the switch
// toast on two lines); E = item 53 (a skipped collection and its delivery). Clock pinned 3 Dec 2026 09:00 Malaysia time.
// Run as its own node script: TZ=Asia/Kuala_Lumpur node test/blockl.test.js
const Solver = require('../solver.js');
const OnBoard = require('../onboard.js');
const TT = require('../traveltimes.js');
const DL = require('../daylog.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, { got: a, want: b });
const clone = (x) => JSON.parse(JSON.stringify(x));

const T0 = Date.UTC(2026, 11, 3, 1, 0); // 3 Dec 2026 09:00 MYT
Date.now = () => T0;
const DEP = new Date(T0).toISOString();

// ---------- Part A world: H Home, O Office, C Carrier, E Eastern Press, X Camozzi; minutes, symmetric ----------
const MIN = { 'H-O': 20, 'H-C': 35, 'H-E': 40, 'H-X': 30, 'O-C': 25, 'O-E': 30, 'O-X': 15, 'C-E': 45, 'C-X': 20, 'E-X': 28 };
const mins = (a, b) => (a === b ? 0 : MIN[a + '-' + b] != null ? MIN[a + '-' + b] : MIN[b + '-' + a]);
const NAMES = { H: 'Home', O: 'Office', C: 'Carrier', E: 'Eastern Press', X: 'Camozzi' };
const TYPES = { H: 'home', O: 'office', C: 'factory', E: 'factory', X: 'supplier' };
const places = {};
Object.keys(NAMES).forEach((id, i) => { places[id] = { id, name: NAMES[id], lat: 3 + i / 10, lng: 101 + i / 10, type: TYPES[id], dwellMin: 10, closedWindows: [] }; });
const job = (id, o) => Object.assign({ id, pickups: [], deliveryPlaceId: null, notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', createdAt: id }, o);
const ja = () => job('a', { pickups: [{ placeId: 'O', item: 'item a', done: false }], deliveryPlaceId: 'C' });
const jb = () => job('b', { pickups: [{ placeId: 'O', item: 'item b', done: false }], deliveryPlaceId: 'E' });
const jr = () => job('r', { pickups: [{ placeId: 'C', item: 'item r', done: false }], deliveryPlaceId: 'O' });
const jc = () => job('c', { pickups: [{ placeId: 'X', item: 'item c', done: false }], deliveryPlaceId: 'O' });
const case1 = () => { const b = jb(); b.afterPlaces = ['C']; return [ja(), b]; };

function input(jobs) {
  const inp = { start: places.H, end: places.H, jobs, places, departAtISO: DEP, noDetour: false };
  const keys = ['H'].concat(Solver.buildStops(jobs, places).stopIds.map(Solver.baseId), ['H']);
  inp.matrices = [{ departAt: DEP, m: keys.map((a) => keys.map((b) => mins(a, b) * 60)) }];
  return inp;
}
const solve = (jobs) => Solver.solve(input(jobs));
const best = (r) => r.plans[0];
const totalMin = (p) => Math.round(p.totalSec / 60);
const conflictsOf = (r) => r.afterConflicts || [];
const stopOf = (p, key) => p.stops.find((s) => s.placeId === key);
const acts = (s, kind) => (s ? s.actions.filter((a) => a.kind === kind).map((a) => a.jobId) : null);
const twoMax = (stopIds) => { const n = {}; stopIds.forEach((k) => { const b = Solver.baseId(k); n[b] = (n[b] || 0) + 1; }); return Object.values(n).every((v) => v <= 2); };

console.log('Part A: item 42, two visits to one place');
{
  const js = case1();
  const bs = Solver.buildStops(js, places);
  eq(bs.stopIds, ['O', 'C', 'O#2', 'E'], 'W-42.1 stops O, C, O#2, E');
  const r = solve(js), p = best(r);
  eq(p.order, ['O', 'C', 'O#2', 'E'], 'W-42.1 order O > C > O#2 > E');
  eq(acts(stopOf(p, 'O'), 'pickup'), ['a'], 'W-42.1 O holds pickup a');
  eq(acts(stopOf(p, 'O#2'), 'pickup'), ['b'], 'W-42.1 O#2 holds pickup b');
  eq(totalMin(p), 180, 'W-42.1 total 180 min');
  eq(conflictsOf(r), [], 'W-42.1 afterConflicts []');
  const s2 = stopOf(p, 'O#2');
  ok(s2 && s2.visitOf === 'O' && !s2.first, 'W-42.1 O#2 has visitOf O and no first', s2);
  ok(twoMax(bs.stopIds), 'W-42.8 (1) at most two visits per place');
}
{
  const js = [ja(), jr()];
  const bs = Solver.buildStops(js, places);
  eq(bs.stopIds, ['O', 'C', 'O#2'], 'W-42.2 stops O, C, O#2');
  const r = solve(js), p = best(r);
  ok(!r.error && p, 'W-42.2 no error ("No order satisfies…" never)', r.error);
  eq(p.order, ['O', 'C', 'O#2'], 'W-42.2 order O > C > O#2');
  const c = stopOf(p, 'C');
  ok(c && acts(c, 'deliver').join() === 'a' && acts(c, 'pickup').join() === 'r', 'W-42.2 C holds deliver a + pickup r', c && c.actions);
  eq(acts(stopOf(p, 'O#2'), 'deliver'), ['r'], 'W-42.2 O#2 delivers r');
  eq(totalMin(p), 120, 'W-42.2 120 min');
  eq(conflictsOf(r), [], 'W-42.2 no conflicts');
  ok(twoMax(bs.stopIds), 'W-42.8 (2) at most two visits per place');
}
{
  const js = case1().concat([jc()]);
  const r = solve(js), p = best(r);
  eq(p.order, ['O', 'X', 'C', 'O#2', 'E'], 'W-42.3 order O > X > C > O#2 > E');
  eq(totalMin(p), 200, 'W-42.3 200 min');
  const o = stopOf(p, 'O'), o2 = stopOf(p, 'O#2');
  ok(o && o.actions.length === 1 && acts(o, 'pickup').join() === 'a', 'W-42.3 O holds pickup a only', o && o.actions);
  ok(o2 && acts(o2, 'deliver').join() === 'c' && acts(o2, 'pickup').join() === 'b', 'W-42.3 O#2 holds deliver c AND pickup b', o2 && o2.actions);
  ok(twoMax(Solver.buildStops(js, places).stopIds), 'W-42.8 (3) at most two visits per place');
}
{
  const js = case1(); js[0].firstStop = true;
  const r = solve(js), p = best(r);
  eq(p.order, ['O', 'C', 'O#2', 'E'], 'W-42.4 First stop on a: order O > C > O#2 > E');
  eq(totalMin(p), 180, 'W-42.4 180 min');
  ok(stopOf(p, 'O') && stopOf(p, 'O').first === true, 'W-42.4 O has first');
  eq(acts(stopOf(p, 'O#2'), 'pickup'), ['b'], 'W-42.4 O#2 holds pickup b');
  eq(conflictsOf(r), [], 'W-42.4 no conflicts (was the First stop banner)');
  ok(twoMax(Solver.buildStops(js, places).stopIds), 'W-42.8 (4) at most two visits per place');
}
{
  const js = [job('dc', { deliveryPlaceId: 'C', inHandItem: 'box', afterPlaces: ['E'] }), job('de', { deliveryPlaceId: 'E', inHandItem: 'box', afterPlaces: ['C'] })];
  const bs = Solver.buildStops(js, places);
  eq(bs.stopIds, ['C', 'E'], 'W-42.5 a true After circle: stops C, E, no #2');
  const r = solve(js);
  eq(conflictsOf(r), ["Can't put Eastern Press after Carrier: Carrier is already set to come after Eastern Press. Remove one of the rules."], 'W-42.5 one conflict banner');
  ok(twoMax(bs.stopIds), 'W-42.8 (5) at most two visits per place');
}
{
  const js = [ja(), jb()];
  const bs = Solver.buildStops(js, places);
  eq(bs.stopIds, ['O', 'C', 'E'], 'W-42.6 no rules: one Office stop');
  eq(bs.stops.O.pickups.map((a) => a.jobId), ['a', 'b'], 'W-42.6 the Office stop holds both pickups');
  const p = best(solve(js));
  eq(p.order, ['O', 'C', 'E'], 'W-42.6 order O > C > E');
  eq(totalMin(p), 160, 'W-42.6 160 min');
  ok(twoMax(bs.stopIds), 'W-42.8 (6) at most two visits per place');
}
{
  const a = ja(); a.pickups[0].done = true;
  const b = jb(); b.afterPlaces = ['C']; b.visit2 = 'O';
  let bs = Solver.buildStops([a, b], places);
  eq(bs.stopIds, ['C', 'O#2', 'E'], 'W-42.7 running day: stops C, O#2, E');
  eq(bs.afterStops.b, ['O#2'], 'W-42.7 afterStops.b = [O#2]');
  ok(twoMax(bs.stopIds), 'W-42.8 (7a) at most two visits per place');
  a.status = 'done';
  bs = Solver.buildStops([a, b], places);
  eq(bs.stopIds, ['O#2', 'E'], 'W-42.7 with C done too: O#2, E');
  const a2 = ja(); a2.pickups[0].done = true;
  const r = jr(); r.visit2 = 'O';
  bs = Solver.buildStops([a2, r], places);
  eq(bs.stopIds, ['C', 'O#2'], 'W-42.7 case 2 running: stops C, O#2');
  eq(Solver.linksOf(bs), [['C', 'O#2']], 'W-42.7 linksOf = [[C, O#2]]');
  ok(twoMax(bs.stopIds), 'W-42.8 (7b) at most two visits per place');
}

console.log('Part B: item 52, Signed DO lines work like invoice lines');
{
  const Summary = require('../summary.js');
  const at = (h, m) => Date.UTC(2026, 11, 3, h - 8, m);
  let L = OnBoard.addSignedDo([], { proofId: 'pe', customer: 'Eastern Press', at: at(12, 37) });
  L = OnBoard.addSignedDo(L, { proofId: 'pj', customer: 'JUJIN EPMB AUTOMOTIVE COMPONENTS (MALAYSIA)', at: at(13, 5) });
  eq(OnBoard.signedDoText(L[0]), 'Signed DO: Eastern Press · 12:37 pm', 'signedDoText "Signed DO: Eastern Press · 12:37 pm"');
  eq(OnBoard.signedDoText(L[1]), 'Signed DO: JUJIN EPMB AUTOMOTIVE COMPONENTS (MALAYSIA) · 1:05 pm', 'signedDoText, the long Jujin name');
  eq(OnBoard.signedDoText({ item: '', collectedFrom: 'Carrier International', collectedAt: new Date(at(9, 5)).toISOString() }), 'Signed DO: Carrier International · 9:05 am', 'no item: the customer from collectedFrom');
  const H = OnBoard.handIn(L, 'signeddo_pe', at(15, 0));
  ok(H[0].status === 'handed' && H[0].handedAt && OnBoard.onBoard({ jobs: [], loose: H }, at(15, 1)).length === 1, 'Handed in on a Signed DO: it leaves With you (the other stays)');
  const U = OnBoard.undoHandIn(H, 'signeddo_pe');
  ok(U[0].status === 'with-me' && !U[0].handedAt && OnBoard.onBoard({ jobs: [], loose: U }, at(15, 2)).length === 2, 'Undo: back in With you');
  ok(OnBoard.removeSignedDo(H, 'pe').length === 2, 'removeSignedDo keeps a handed-in one');
  ok(OnBoard.removeSignedDo(OnBoard.dropOff(L, 'signeddo_pe', at(14, 0), 'Office'), 'pe').length === 2, 'removeSignedDo keeps a dropped one (older data)');
  ok(OnBoard.removeSignedDo(L, 'pe').length === 1, 'removeSignedDo removes one still with him');
  const rows = OnBoard.onBoard({ jobs: [], loose: L }, at(15, 0));
  const g = OnBoard.groupBoard(rows, { mode: 'none', jobs: [] });
  ok(g.length === 1 && g[0].title === 'Signed DOs' && g[0].items.length === 2, 'groupBoard: both under "Signed DOs"', g.map((x) => x.title));
  const day = DL.newDay({ date: '2026-12-03', driverId: 'Calvin' });
  DL.recordPlan(day, { nowIso: new Date(at(9, 0)).toISOString(), start: { lat: 3, lng: 101 }, departAtIso: new Date(at(9, 0)).toISOString(), jobs: [], places: {}, stopOrder: [] });
  const H2 = OnBoard.handIn(L, 'signeddo_pj', at(15, 0));
  const txt = Summary.text(day, { jobs: [], places: {}, loose: H2, nowMs: at(17, 0) });
  ok(/• Signed DO: Eastern Press/.test(txt) && !/JUJIN/.test(txt), 'group text: only the one not handed in under Still with me', txt);
  const scr = Summary.lines(day, { jobs: [], places: {}, loose: H2, nowMs: at(17, 0) }).map((l) => l.text).join('\n');
  ok(/Signed DO: Eastern Press/.test(scr) && !/JUJIN/.test(scr), 'screen summary: the same', scr);
}

console.log('Part D: item 51, the switch toast on two lines');
{
  eq(TT.fasterText(900, 'today'), 'Faster order found\n15 min sooner today', '15 min: "Faster order found\\n15 min sooner today"');
  eq(TT.fasterText(900, 'tomorrow'), 'Faster order found\n15 min sooner tomorrow', '"…tomorrow"');
  eq(TT.fasterText(61, 'today'), 'Faster order found\n1 min sooner today', '61 s -> N 1');
  eq(TT.fasterText(90, 'today'), 'Faster order found\n2 min sooner today', '90 s -> N 2');
  ok(!/—/.test(TT.fasterText(900, 'today')), 'no dash');
}

console.log('Part E: item 53, a skipped collection and its delivery');
{
  const pkp = (placeId, item, done) => Object.assign({ placeId, item, done: !!done }, done ? { doneAt: '2026-12-03T02:15:00.000Z' } : {});
  const stop = (placeId, actions, status) => Object.assign({ placeId, actions }, status ? { status } : {});
  const act = (jobId, kind, item) => ({ jobId, kind, item: item || '' });
  const skippedIds = (st) => st.filter((s) => s.status === 'skipped').map((s) => s.placeId);
  // W-53.1
  {
    const p = job('p', { pickups: [pkp('ct', 'Pump repair')], deliveryPlaceId: 'ep' });
    const stops = [stop('ct', [act('p', 'pickup', 'Pump repair')]), stop('ep', [act('p', 'deliver', 'Pump repair')])];
    stops[0].status = 'skipped';
    eq(OnBoard.skipCascade(stops, 'ct', [p]), ['ep'], 'W-53.1 skip CT Hardware: Eastern Press changes on the same tap');
    ok(stops[1].status === 'skipped' && stops[1].skipBy === 'ct', 'W-53.1 Eastern Press skipped, skipBy ct', stops[1]);
    eq(OnBoard.jobsForPlan([p], { stops }), [], 'W-53.1 jobsForPlan leaves p out of the solve');
    eq(OnBoard.jobsForPlan([p], { stops: [Object.assign({}, stops[0]), stop('ep', [act('p', 'deliver')])] }), [], 'W-53.1 ... even with Eastern Press still open (E3 alone)');
    delete stops[0].status;
    eq(OnBoard.undoSkipCascade(stops, 'ct'), ['ep'], 'W-53.1 Undo skip on CT Hardware reverts it');
    ok(!stops[0].status && !stops[1].status && !stops[1].skipBy, 'W-53.1 both open again', stops);
    eq(OnBoard.jobsForPlan([p], { stops }).map((j) => j.id), ['p'], 'W-53.1 p is solved again');
  }
  // W-53.2
  {
    const p = job('p', { pickups: [pkp('ct', 'Pump repair')], deliveryPlaceId: 'ep' });
    const q = job('q', { pickups: [pkp('x', 'Gear', true)], deliveryPlaceId: 'ep' });
    const stops = [stop('ct', [act('p', 'pickup', 'Pump repair')], 'skipped'), stop('ep', [act('p', 'deliver', 'Pump repair'), act('q', 'deliver', 'Gear')])];
    OnBoard.skipCascade(stops, 'ct', [p, q]);
    ok(!stops[1].status && stops[1].actions.length === 1 && stops[1].actions[0].jobId === 'q', 'W-53.2 Eastern Press stays open with q\'s line only', stops[1]);
    ok(stops[1].skipHeld && stops[1].skipHeld.length === 1 && stops[1].skipHeld[0].by === 'ct' && stops[1].skipHeld[0].action.jobId === 'p', 'W-53.2 p\'s delivery in skipHeld (by ct)', stops[1].skipHeld);
    eq(OnBoard.jobsForPlan([p, q], { stops }).map((j) => j.id), ['q'], 'W-53.2 jobsForPlan: q only');
    delete stops[0].status;
    OnBoard.undoSkipCascade(stops, 'ct');
    ok(stops[1].actions.map((a) => a.jobId).sort().join() === 'p,q' && !stops[1].skipHeld, 'W-53.2 Undo skip on CT: back in actions', stops[1]);
  }
  // W-53.3
  {
    const r = job('r', { pickups: [pkp('A', 'Valve', true), pkp('B', 'Seal')], deliveryPlaceId: 'C' });
    const stops = [stop('A', [act('r', 'pickup', 'Valve')], 'done'), stop('B', [act('r', 'pickup', 'Seal')], 'skipped'), stop('C', [act('r', 'deliver', 'Valve, Seal')])];
    eq(OnBoard.skipCascade(stops, 'B', [r]), [], 'W-53.3 skip B: C stays (A collected)');
    const left = OnBoard.jobsForPlan([r], { stops });
    ok(left.length === 1 && left[0].deliveryPlaceId === 'C', 'W-53.3 jobsForPlan keeps r\'s delivery', left);
    const split = OnBoard.doneSplit(stops[2], [r], (x) => x, skippedIds(stops));
    ok(split.held.length === 0 && split.partial.length === 1 && split.partial[0].jobId === 'r', 'W-53.3 DONE at C: partial', split);
    eq(split.apply.map((a) => a.item), ['Valve'], 'W-53.3 the proof / caption item = A\'s item only');
    const res = OnBoard.splitRest([r], 'r', split.partial[0].idx);
    ok(res && res.job.pickups.length === 1 && res.job.pickups[0].placeId === 'A', 'W-53.3 r keeps A\'s pickup', res && res.job);
    ok(res.rest.id === 'r_rest' && res.rest.status === 'pending' && res.rest.splitFrom === 'r' && res.rest.pickups.length === 1 && res.rest.pickups[0].placeId === 'B' && res.rest.deliveryPlaceId === 'C', 'W-53.3 r_rest pending with B\'s pickup -> C', res.rest);
    ok(OnBoard.splitRest(res.jobs, 'r', []) === null, 'W-53.3 splitRest with nothing to move: no split');
    const again = OnBoard.splitRest([r, job('r_rest', {})], 'r', [1]);
    eq(again.rest.id, 'r_rest2', 'W-53.3 id taken: a counter');
    const doneJobs = res.jobs.map((j) => (j.id === 'r' ? Object.assign({}, j, { status: 'done', doneAt: 'x' }) : j));
    const merged = OnBoard.mergeRest(doneJobs, { jobId: 'r', restId: res.rest.id, pickups: res.prev.pickups });
    ok(merged.length === 1 && merged[0].status === 'pending' && merged[0].pickups.length === 2 && merged[0].pickups[0].done && !merged[0].pickups[1].done, 'W-53.3 Undo of that DONE: r pending with both pickups, r_rest gone', merged);
    // the day log follows: Delivered names A's item, r_rest is Not done
    const day = DL.newDay({ date: '2026-12-03', driverId: 'Calvin' });
    const pl = { A: { name: 'Camozzi', lat: 3, lng: 101 }, B: { name: 'Autolub', lat: 3.1, lng: 101 }, C: { name: 'Kumpulan Jebco', lat: 3.2, lng: 101 } };
    DL.recordPlan(day, { nowIso: DEP, start: { lat: 3, lng: 101 }, departAtIso: DEP, jobs: [job('r', { pickups: [pkp('A', 'Valve'), pkp('B', 'Seal')], deliveryPlaceId: 'C' })], places: pl, stopOrder: ['A', 'B', 'C'] });
    DL.recordDone(day, { nowIso: '2026-12-03T02:15:00.000Z', stopId: 'A', actions: [act('r', 'pickup', 'Valve')], places: pl });
    DL.recordDone(day, { nowIso: '2026-12-03T05:00:00.000Z', stopId: 'C', actions: split.apply, places: pl });
    const snap = DL.splitSnap(day, 'r', res.rest);
    const doneR = res.jobs.map((j) => (j.id === 'r' ? Object.assign({}, j, { status: 'done', doneAt: '2026-12-03T05:00:00.000Z' }) : j));
    const sum = DL.summarise(day, doneR, pl);
    ok(sum.delivered.length === 1 && sum.delivered[0].item === 'Valve', 'W-53.3 summary Delivered: A\'s item only', sum.delivered);
    ok(sum.notDone.length === 1 && sum.notDone[0].jobId === 'r_rest' && sum.notDone[0].carry, 'W-53.3 r_rest under Not done, carried', sum.notDone);
    DL.unsplitSnap(day, 'r', res.rest.id, snap);
    ok(day.jobsSnap.r.pickups.length === 2 && !day.jobsSnap.r_rest, 'W-53.3 Undo: the day snapshot as before');
  }
  // W-53.4
  {
    const s = job('s', { pickups: [pkp('A', 'Valve'), pkp('B', 'Seal')], deliveryPlaceId: 'C' });
    const stops = [stop('A', [act('s', 'pickup', 'Valve')], 'skipped'), stop('B', [act('s', 'pickup', 'Seal')]), stop('C', [act('s', 'deliver', 'Valve, Seal')])];
    eq(OnBoard.skipCascade(stops, 'A', [s]), [], 'W-53.4 skip A: C stays (B can still be collected)');
    eq(OnBoard.jobsForPlan([s], { stops }).map((j) => j.deliveryPlaceId), ['C'], 'W-53.4 jobsForPlan keeps s\'s delivery');
    stops[1].status = 'skipped';
    eq(OnBoard.skipCascade(stops, 'B', [s]), ['C'], 'W-53.4 then skip B: C\'s line for s goes');
    ok(stops[2].status === 'skipped' && stops[2].skipBy === 'B', 'W-53.4 C skipped, skipBy B', stops[2]);
    eq(OnBoard.jobsForPlan([s], { stops }), [], 'W-53.4 s leaves the solve');
    delete stops[1].status;
    OnBoard.undoSkipCascade(stops, 'B');
    ok(!stops[2].status && !stops[2].skipBy, 'W-53.4 Undo skip on B: C back', stops[2]);
  }
  // W-53.5
  {
    const t = job('t', { pickups: [pkp('A', 'Valve', true), pkp('B', 'Seal')], deliveryPlaceId: 'C' });
    const stops = [stop('A', [act('t', 'pickup', 'Valve')], 'done'), stop('B', [act('t', 'pickup', 'Seal')]), stop('C', [act('t', 'deliver', 'Valve, Seal')])];
    const split = OnBoard.doneSplit(stops[2], [t], (x) => x, skippedIds(stops));
    ok(split.held.length === 1 && split.partial.length === 0 && split.apply.length === 0 && /not collected yet, left open\. Tap PLAN to schedule it\.$/.test(split.notice), 'W-53.5 B not skipped: held as today, the notice, no split', split);
    const old = OnBoard.doneSplit(stops[2], [t], (x) => x);
    ok(old.held.length === 1 && old.partial.length === 0, 'without the skipped list: as before');
  }
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

'use strict';
// Block I (2 Dec 2026): Part 35 the After rule's Collect / Deliver (solver.js afterStopsOf, the minute table of after.test.js style:
// minutes = |a - b| on a line), Part 38 the Plan list grouped by destination (JobEdit.planGroups), Part 44 Add photos (proof.js
// pure helpers), Part 45 the no-signal TomTom notice (Budget.downNotice), Part 46 the group text vs the screen lines (summary.js).
// Run: TZ=Asia/Kuala_Lumpur node test/blocki.test.js
const Solver = require('../solver.js');
const JobEdit = require('../jobedit.js');
const Budget = require('../budget.js');
const Proof = require('../proof.js');
const DL = require('../daylog.js');
const OB = require('../onboard.js');
const Summary = require('../summary.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, { got: a, want: b });
const clone = (x) => JSON.parse(JSON.stringify(x));

const T0 = Date.UTC(2026, 11, 2, 0, 0); // 2 Dec 2026 08:00 MYT
Date.now = () => T0; // pinned clock
const DEP = new Date(T0).toISOString();

// ---------- Part 35: minutes = |a - b| on a line: O=0, U=10, A=20, C=30, E=40, H=50; start O, end H; dwell 10 everywhere ----------
console.log('Part 35. After: Collect or Deliver');
const POS = { O: 0, U: 10, A: 20, C: 30, E: 40, H: 50 };
const mins = (a, b) => Math.abs(POS[a] - POS[b]);
const places = {};
Object.keys(POS).forEach((id, i) => { places[id] = { id, name: 'P' + id, lat: 3 + i / 10, lng: 101 + i / 10, type: id === 'O' ? 'office' : id === 'H' ? 'home' : 'factory', dwellMin: 10, closedWindows: [] }; });
const job = (id, o) => Object.assign({ id, pickups: [], deliveryPlaceId: null, inHandItem: '', notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', createdAt: id }, o);
function input(jobs) {
  const inp = { start: places.O, end: places.H, jobs, places, departAtISO: DEP, noDetour: false };
  const keys = ['O'].concat(Solver.buildStops(jobs, places).stopIds.map(Solver.baseId), ['H']);
  inp.matrices = [{ departAt: DEP, m: keys.map((a) => keys.map((b) => mins(a, b) * 60)) }];
  return inp;
}
const best = (jobs) => Solver.solve(input(jobs)).plans[0];
const driveMin = (p) => Math.round(p.totalSec / 60 - 10 * p.order.length); // total minus the dwells (10 x the stops)
const world35 = () => [
  job('jC', { pickups: [{ placeId: 'C', item: 'c', done: false }], deliveryPlaceId: 'E' }),
  job('jA', { pickups: [{ placeId: 'A', item: 'a', done: false }], deliveryPlaceId: 'E', afterPlaces: ['C'] }),
  job('jU', { pickups: [{ placeId: 'U', item: 'u', done: false }], deliveryPlaceId: 'E', afterPlaces: ['A'] }),
];
{
  // the table, checked by hand: O->C 30, C->A 10, A->U 10, U->E 30, E->H 10 = 90; O->U 10, U->A 10, A->C 10, C->E 10, E->H 10 = 50
  eq([mins('O', 'C'), mins('C', 'A'), mins('A', 'U'), mins('U', 'E'), mins('E', 'H')], [30, 10, 10, 30, 10], 'the table: C, A, U, E legs 30 + 10 + 10 + 30 + 10');
  eq([mins('O', 'U'), mins('U', 'A'), mins('A', 'C'), mins('C', 'E'), mins('E', 'H')], [10, 10, 10, 10, 10], 'the table: U, A, C, E legs 10 x 5');
  const a = best(world35());
  eq(a.order, ['C', 'A', 'U', 'E'], 'a) Collect (no afterWhich): order C, A, U, E');
  eq(driveMin(a), 90, 'a) 90 minutes of driving');
  const js = world35(); js[1].afterWhich = 'deliver'; js[2].afterWhich = 'deliver';
  const b = best(js);
  eq(b.order, ['U', 'A', 'C', 'E'], 'b) jA and jU Deliver: order U, A, C, E');
  eq(driveMin(b), 50, 'b) 50 minutes of driving');
  const none = world35().map((j) => { const x = clone(j); delete x.afterPlaces; return x; });
  eq(driveMin(best(none)), 50, 'b) the same as with no rules (50)');
  // c) jA collected already, Collect: the rule is satisfied, no edge
  const jc = world35(); jc[1].pickups[0].done = true;
  const bs = Solver.buildStops(jc, places);
  eq(Solver.afterStopsOf(bs, jc[1]), [], 'c) Collect with its pickup done: afterStopsOf = [] (no edge)');
  ok(best(jc).order.indexOf('A') < 0, 'c) A is not on the route (collected)', best(jc).order);
  // d) in hand -> its delivery; errand -> its errand place; just collect with two pickups -> both pickup keys
  const jI = job('jI', { deliveryPlaceId: 'E', inHandItem: 'Fuse', afterPlaces: ['C'] });
  const jR = job('jR', { errandPlaceId: 'A', dwellMin: 10, afterPlaces: ['C'] });
  const jJ = job('jJ', { pickups: [{ placeId: 'U', item: 'x', done: false }, { placeId: 'C', item: 'y', done: false }], afterPlaces: ['A'] });
  const jD = job('jD', { pickups: [{ placeId: 'U', item: 'x', done: false }], deliveryPlaceId: 'C', afterWhich: 'deliver', afterPlaces: ['A'] });
  const bs2 = Solver.buildStops([jI, jR, jJ, jD], places);
  eq(Solver.afterStopsOf(bs2, jI), ['E'], 'd) in hand -> [its delivery key]');
  eq(Solver.afterStopsOf(bs2, jR), ['A'], 'd) errand -> [its errand key]');
  eq(Solver.afterStopsOf(bs2, jJ), ['U', 'C'], 'd) just collect with two pickups -> both pickup keys');
  eq(Solver.afterStopsOf(bs2, jD), ['C'], 'd) Deliver with a pickup -> [its delivery key]');
  eq(Solver.afterStopsOf(bs2, Object.assign({}, jD, { afterWhich: undefined })), ['U'], 'd) the same job on Collect -> [its pickup key]');
  // the First stop conflict names the moved stop's place
  const jf = world35(); jf[1].firstStop = true; // A is the First stop; jA's pickup A after C is impossible
  const rf = Solver.solve(input(jf));
  ok((rf.afterConflicts || []).some((t) => t === "Can't put PA after PC: PA is the First stop. Remove one of the rules."), 'the First stop conflict names the pickup place', rf.afterConflicts);
}
{
  // jobedit: the form field, the saved field, the Plan row line
  const js = world35();
  const f = JobEdit.formOf(js[1]);
  eq(f.afterWhich, 'collect', 'formOf: no field = collect');
  f.afterWhich = 'deliver';
  const u = JobEdit.updateJob(js, 'jA', f, {});
  eq(u.job.afterWhich, 'deliver', 'updateJob: Deliver stored as "deliver"');
  eq(JobEdit.formOf(u.job).afterWhich, 'deliver', 'formOf: "deliver" reads back');
  const f2 = JobEdit.formOf(u.job); f2.afterWhich = 'collect';
  ok(!('afterWhich' in JobEdit.updateJob(u.jobs, 'jA', f2, {}).job), 'Collect: no field kept');
  const f3 = JobEdit.formOf(u.job); f3.afterPlaces = [];
  const u3 = JobEdit.updateJob(u.jobs, 'jA', f3, {}).job;
  ok(!('afterWhich' in u3) && !('afterPlaces' in u3), 'no After places: afterWhich deleted too', u3);
  const nm = (id) => ({ C: 'Camozzi', A: 'Autolub', U: 'Unimech' }[id] || id);
  eq(JobEdit.afterLine(js[1], nm), 'collect after Camozzi', 'pickup + delivery, Collect: "collect after Camozzi"');
  eq(JobEdit.afterLine(u.job, nm), 'deliver after Camozzi', 'pickup + delivery, Deliver: "deliver after Camozzi"');
  eq(JobEdit.afterLine(job('x', { pickups: [{ placeId: 'U' }], afterPlaces: ['C', 'A'] }), nm), 'collect after Camozzi, Autolub', 'just collect: "collect after Camozzi, Autolub"');
  eq(JobEdit.afterLine(job('y', { deliveryPlaceId: 'E', afterPlaces: ['C'] }), nm), 'deliver after Camozzi', 'in hand: "deliver after Camozzi"');
  eq(JobEdit.afterLine(job('z', { errandPlaceId: 'U', afterPlaces: ['C'] }), nm), 'after Camozzi', 'errand: "after Camozzi"');
  eq(JobEdit.afterWhichToSave({ mode: 'delivery', afterWhich: 'deliver', pickups: [], deliveryPlaceId: 'E', afterPlaces: ['C'] }), null, 'in hand never stores Deliver');
  // End day clears both fields
  const ed = world35(); ed[1].afterWhich = 'deliver';
  const days = {}; const day = DL.recordFor(days, '2026-12-02', 'Calvin');
  DL.recordPlan(day, { nowIso: DEP, departAtIso: DEP, start: places.O, jobs: ed, places, stopOrder: ['C', 'A', 'U', 'E'] });
  DL.endDay(days, { key: '2026-12-02', jobs: ed, places, nowIso: new Date(T0 + 9 * 3600000).toISOString() });
  ok(ed.every((j) => j.afterPlaces === undefined && j.afterWhich === undefined), 'End day clears afterPlaces and afterWhich');
}

// ---------- Part 38: the Plan list grouped by destination ----------
console.log('Part 38. Plan rows grouped by destination');
{
  const c = (n) => '2026-12-02T00:0' + n + ':00.000Z';
  const J = {
    j1: { id: 'j1', pickups: [{ placeId: 'A' }], deliveryPlaceId: 'E', createdAt: c('1') },
    j2: { id: 'j2', pickups: [{ placeId: 'B' }], deliveryPlaceId: 'G', createdAt: c('2') },
    j8: { id: 'j8', pickups: [{ placeId: 'C' }], deliveryPlaceId: 'G', urgent: true, urgentRank: 1, createdAt: '2026-12-02T00:02:30.000Z' },
    j3: { id: 'j3', pickups: [{ placeId: 'C' }], deliveryPlaceId: 'E', createdAt: c('3') },
    j4: { id: 'j4', pickups: [], inHandItem: 'Fuse', deliveryPlaceId: 'G', createdAt: c('4') },
    j5: { id: 'j5', pickups: [{ placeId: 'B' }], createdAt: c('5') },
    j6: { id: 'j6', pickups: [{ placeId: 'D' }], deliveryPlaceId: 'E', createdAt: c('6') },
    j7: { id: 'j7', errandPlaceId: 'Bank', createdAt: c('7') },
  };
  const P = (id, kind) => ({ jobId: id, kind });
  const stops = [
    { placeId: 'A', actions: [P('j1', 'pickup')] },
    { placeId: 'B', actions: [P('j2', 'pickup'), P('j5', 'pickup')] },
    { placeId: 'C', actions: [P('j3', 'pickup'), P('j8', 'pickup')] },
    { placeId: 'E', actions: [P('j1', 'deliver'), P('j3', 'deliver')] },
    { placeId: 'G', actions: [P('j2', 'deliver'), P('j4', 'deliver'), P('j8', 'deliver')] },
  ];
  const jobs = ['j1', 'j2', 'j3', 'j4', 'j5', 'j6', 'j7', 'j8'].map((k) => J[k]);
  const head = (g) => (g.place == null ? 'Just collect — stays with you' : '→ ' + g.place) + ' (' + g.jobs.length + ')';
  const gs = JobEdit.planGroups(jobs, stops);
  eq(gs.map(head), ['→ E (3)', '→ G (3)', '→ Bank (1)', 'Just collect — stays with you (1)'], 'the group headers, in order');
  eq(gs.map((g) => g.jobs.map((j) => j.id)), [['j1', 'j3', 'j6'], ['j2', 'j8', 'j4'], ['j7'], ['j5']], 'E: j1, j3, j6 · G: j2, j8, j4 · Bank: j7 · Just collect: j5');
  // a second visit key ("E#2") is the same place; no plan at all: groups by their oldest job, Just collect still last
  const gs2 = JobEdit.planGroups(jobs, stops.map((s) => (s.placeId === 'E' ? Object.assign({}, s, { placeId: 'E#2' }) : s)));
  eq(gs2.map((g) => g.place), ['E', 'G', 'Bank', null], 'a "#2" visit counts as its base place');
  eq(JobEdit.planGroups(jobs, null).map((g) => g.place), ['E', 'G', 'Bank', null], 'no plan: by the oldest job (E j1, G j2, Bank j7), Just collect last');
  // a done pickup stop: the job falls back to its delivery stop
  const done = stops.map((s) => (s.placeId === 'A' ? Object.assign({}, s, { status: 'done' }) : s));
  eq(JobEdit.planGroups(jobs, done)[0].jobs.map((j) => j.id), ['j3', 'j1', 'j6'], 'j1 collected (stop done): it sorts by its delivery stop');
}

// ---------- Part 44: Add photos (proof.js) ----------
console.log('Part 44. Add photos to a kept proof');
{
  const ph = (id, kind) => ({ id, kind });
  const old = [ph('a', 'item'), ph('b', 'item')];
  const base = { id: 'pf1', state: 'done', photoIds: ['a', 'b'], counts: { item: 2, do: 0 }, receiver: 'Ali', doneAt: '2026-12-02T03:00:00.000Z', sentAt: null, sendStep: 0 };
  const r1 = Proof.addPhotos(base, old, [ph('c', 'do')]);
  eq(r1.photoIds, ['a', 'b', 'c'], 'not yet sent: the new photo joins (photoIds old + new)');
  eq(r1.counts, { item: 2, do: 1 }, 'counts over all the photos');
  ok(!Proof.extrasDue(r1) && r1.receiver === 'Ali' && r1.doneAt === base.doneAt, 'no extras; receiver and doneAt unchanged', r1);
  eq(Proof.sendStateOf(r1, false), 'to-send', 'send state: to-send');
  const sent = Object.assign({}, base, { sentAt: '2026-12-02T03:05:00.000Z' });
  eq(Proof.sendStateOf(sent, false), 'sent', 'sent before: SENT ✓');
  const r2 = Proof.addPhotos(sent, old, [ph('c', 'item'), ph('d', 'do')]);
  eq(r2.extraIds, ['c', 'd'], 'already sent: the new ids wait in extraIds');
  eq(r2.photoIds, ['a', 'b', 'c', 'd'], 'and join photoIds');
  eq(Proof.sendStateOf(r2, true), 'to-send', 'extras waiting: to-send (SEND TO GROUP)');
  eq(Proof.sendLabel(4, true, 0, r2.sentAt, Proof.extrasDue(r2)), 'SEND TO GROUP', 'the label: SEND TO GROUP');
  const r3 = Proof.extrasSent(r2, '2026-12-02T03:30:00.000Z');
  ok(!Proof.extrasDue(r3) && r3.sentAt === '2026-12-02T03:30:00.000Z' && Proof.sendStateOf(r3, true) === 'sent', 'the extras went: extraIds cleared, sentAt now, SENT ✓', r3);
  const step2 = Object.assign({}, base, { sendStep: 1 });
  const r4 = Proof.addPhotos(step2, old, [ph('e', 'do')]);
  ok(!Proof.extrasDue(r4) && r4.photoIds.length === 3 && Proof.sendStateOf(r4, true) === 'rest', 'step 2 still due: they simply join, SEND THE REST carries them', r4);
}

// ---------- Part 45: the no-signal TomTom notice ----------
console.log('Part 45. TomTom notice');
eq(Budget.OFFLINE_MSG, "Can't reach TomTom right now — using estimated times", 'OFFLINE_MSG');
eq([0, null, undefined].map(Budget.downNotice), [Budget.OFFLINE_MSG, Budget.OFFLINE_MSG, Budget.OFFLINE_MSG], 'status 0 / none: the no-signal notice');
eq(Budget.downNotice(403), 'TomTom refused the key or the monthly allowance is used up - using estimated times', '403 unchanged');
eq(Budget.downNotice(429), 'TomTom is busy (too many requests) - using estimated times', '429 unchanged');
eq(Budget.downNotice(400), Budget.NO_ROUTE_MSG, '400 unchanged');
eq([401, 500, 503].map(Budget.downNotice), [Budget.DOWN_MSG, Budget.DOWN_MSG, Budget.DOWN_MSG], 'anything else: DOWN_MSG');

// ---------- Part 46: the group text vs the screen lines ----------
console.log('Part 46. Group text');
{
  const at = (d, h, m) => new Date(2026, 10, d, h, m, 0).getTime();
  const isoAt = (d, h, m) => new Date(at(d, h, m)).toISOString();
  const NAMES = { KJ: 'Kumpulan Jebco (M)', EP: 'Eastern Press', SHC: 'Sin Hai Cheong (M)', CI: 'Carrier International', XO: 'Xora Asia', KO: 'Kokuyo', OF: 'Office (L-Tech)', HOME: 'Home' };
  const pl = {};
  Object.keys(NAMES).forEach((k, i) => { pl[k] = { id: k, name: NAMES[k], lat: 3.1 + i / 100, lng: 101.6 + i / 100, type: k === 'SHC' || k === 'KO' ? 'supplier' : 'factory', dwellMin: 15 }; });
  const nameOf = (id) => NAMES[id];
  const jb = (id, o) => Object.assign({ id, pickups: [], inHandItem: '', deliveryPlaceId: null, errandPlaceId: null, notes: '', urgent: false, status: 'pending', doneAt: null, createdAt: isoAt(30, 7, 0) }, o);
  const J1 = jb('J1', { inHandItem: '', deliveryPlaceId: 'KJ' }); // in hand, no item
  const J4 = jb('J4', { pickups: [{ placeId: 'SHC', item: 'Hydroseal', done: false }], deliveryPlaceId: 'CI' }); // delivered, taken back
  const J5 = jb('J5', { pickups: [{ placeId: 'KO', item: '', done: false }], deliveryPlaceId: 'OF' }); // no item: "item from Kokuyo"
  const J6 = jb('J6', { pickups: [{ placeId: 'EP', item: '', done: false }] }); // just collect, no item
  const J9 = jb('J9', { pickups: [{ placeId: 'XO', item: 'Tape', done: false }], deliveryPlaceId: 'CI' });
  const jobs = [J1, J4, J5, J6, J9];
  const day = DL.newDay({ date: '2026-11-30', driverId: 'Calvin' });
  DL.recordPlan(day, { nowIso: isoAt(30, 9, 0), start: pl.HOME, departAtIso: isoAt(30, 9, 30), jobs, places: pl, stopOrder: ['KJ', 'SHC', 'KO', 'EP', 'OF', 'CI', 'XO'] });
  const done = (stopId, h, m, actions) => {
    const t = isoAt(30, h, m);
    DL.recordDone(day, { nowIso: t, stopId, actions, places: pl });
    actions.forEach((a) => {
      const j = jobs.find((x) => x.id === a.jobId);
      if (a.kind === 'pickup') { const p = j.pickups.find((q) => q.placeId === stopId); p.done = true; p.doneAt = t; if (!j.deliveryPlaceId) { j.status = 'done'; j.doneAt = t; } }
      else { j.status = 'done'; j.doneAt = t; }
    });
  };
  done('KJ', 11, 24, [{ jobId: 'J1', kind: 'deliver', item: '' }]);
  done('SHC', 12, 1, [{ jobId: 'J4', kind: 'pickup', item: 'Hydroseal' }]);
  done('KO', 12, 30, [{ jobId: 'J5', kind: 'pickup', item: '' }]);
  done('EP', 14, 10, [{ jobId: 'J6', kind: 'pickup', item: '' }]);
  done('OF', 15, 10, [{ jobId: 'J5', kind: 'deliver', item: '' }]);
  done('CI', 16, 43, [{ jobId: 'J4', kind: 'deliver', item: 'Hydroseal' }]);
  DL.recordCancel(day, { nowIso: isoAt(30, 15, 0), jobId: 'J9', item: 'Tape', place: 'Carrier International' });
  J9.status = 'cancelled';
  let loose = OB.addForJob([], J6, { nameOf, at: at(30, 14, 10) });
  loose = OB.addInvoice(loose, { proofId: 'pc1', supplier: 'Sin Hai Cheong (M)', at: at(30, 12, 1) });
  const cand = OB.takeBackCandidates({ jobs, loose }, { day, nameOf, dateKey: DL.dateKey }).find((c) => c.jobId === 'J4');
  loose = OB.takeBack(loose, cand, at(30, 16, 50));
  DL.recordTakeBack(day, { nowIso: isoAt(30, 16, 50), jobId: 'J4', item: 'Hydroseal', place: 'Carrier International', looseId: cand.id });
  day.closed = true; day.endedAt = isoAt(30, 17, 58); day.closedAt = day.endedAt;
  const sum = DL.summarise(day, jobs, pl);
  const L = Summary.lines(day, { jobs, places: pl, loose, sum }).map((l) => l.text);
  const T = Summary.text(day, { jobs, places: pl, loose, sum }).split('\n');
  ok(L.indexOf('Not accepted') >= 0 && L.indexOf('Cancelled') >= 0 && L.some((l) => /^• Invoice: /.test(l)), 'the screen keeps Not accepted, Cancelled and the Invoice line', L);
  ok(T.indexOf('Not accepted') < 0 && T.indexOf('Cancelled') < 0 && !T.some((l) => /Invoice:/.test(l)), 'the group text has no Not accepted, Cancelled or Invoice line', T);
  const cut = L.slice(0, L.indexOf('Not accepted') - 1).filter((l) => !/^• Invoice: /.test(l));
  eq(T, cut, 'the group text = the screen lines without those');
  ok(L.indexOf('• item from Kokuyo → Office (L-Tech)') >= 0 && T.indexOf('• item from Kokuyo → Office (L-Tech)') >= 0, '"• item from Kokuyo → Office (L-Tech)" (was "• (item) → Office (L-Tech)")', L);
  ok(L.indexOf('• item → Kumpulan Jebco (M)') >= 0, 'an in-hand job with no item: "• item → Kumpulan Jebco (M)"', L);
  ok(L.indexOf('• item from Eastern Press') >= 0 && L.indexOf('Collected only') >= 0, 'Collected only with no item: "• item from Eastern Press"', L);
  ok(!L.concat(T).some((l) => /\(item\)/.test(l)), 'no "(item)" on screen or in the text');
  ok(/,\(item\),/.test(DL.toCSV(sum)), 'the CSV keeps "(item)"');
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

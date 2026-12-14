'use strict';
// Block AF. Road note 83: a job's time window can be for the collection (job.timeWhich = 'collect'; Deliver = no field, as before).
// Road note 85: the straightening's warp on the graphics chip (scan.js glWarp; the browser side is in tools/smoke-blockaf.js).
// Run: TZ=Asia/Kuala_Lumpur node test/blockaf.test.js
const JobEdit = require('../jobedit.js');
const Solver = require('../solver.js');
const DL = require('../daylog.js');
const Clock = require('../clock.js');
const Scan = require('../scan.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, { got: a, want: b });
const clone = (x) => JSON.parse(JSON.stringify(x));
const job = (id, o) => Object.assign({ id, pickups: [], deliveryPlaceId: null, inHandItem: '', notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', createdAt: id }, o);
const pk = (placeId, item, done) => ({ placeId, item: item || '', done: !!done });

console.log('J1. formOf / timeWhichFits');
{
  eq(JobEdit.formOf(job('a', { pickups: [pk('S')], deliveryPlaceId: 'E', arriveAfter: '14:00' })).timeWhich, 'deliver', 'a job with no field opens on Deliver');
  eq(JobEdit.formOf(job('a', { pickups: [pk('S')], deliveryPlaceId: 'E', arriveAfter: '14:00', timeWhich: 'collect' })).timeWhich, 'collect', 'a stored Collect opens on Collect');
  const F = JobEdit.timeWhichFits;
  ok(F({ pickups: [pk('S')], deliveryPlaceId: 'E', arriveAfter: '14:00' }) === true, 'fits: a pickup place, a delivery place and "after"');
  ok(F({ pickups: [pk('S')], deliveryPlaceId: 'E', arriveBefore: '16:00' }) === true, 'fits: "before" alone');
  ok(F({ pickups: [pk('S')], deliveryPlaceId: 'E' }) === false, 'no time: the switch is not shown');
  ok(F({ pickups: [], deliveryPlaceId: 'E', arriveAfter: '14:00' }) === false, 'in hand (no pickup): not shown');
  ok(F({ pickups: [{ placeId: null, item: '' }], deliveryPlaceId: 'E', arriveAfter: '14:00' }) === false, 'a pickup row with no place yet: not shown');
  ok(F({ pickups: [pk('S')], deliveryPlaceId: null, arriveAfter: '14:00' }) === false, 'just collect (no delivery place): not shown');
  ok(F({ errandPlaceId: 'B', pickups: [], deliveryPlaceId: null, arriveAfter: '14:00' }) === false, 'an errand: not shown');
  ok(F({ pickups: [pk('S', 'x', true)], deliveryPlaceId: 'E', arriveAfter: '14:00' }) === true, 'a pickup already collected still fits (the Collect stays)');
}

console.log('J2. saving a new job / an edit');
{
  const base = job('j1', { pickups: [pk('S', 'Belt')], deliveryPlaceId: 'E', arriveAfter: '14:00' });
  eq(JobEdit.timeWhichToSave(base, { mode: 'delivery', timeWhich: 'collect' }), 'collect', 'new job with Collect -> collect');
  eq(JobEdit.timeWhichToSave(base, { mode: 'delivery', timeWhich: 'deliver' }), null, 'new job with Deliver -> no field');
  eq(JobEdit.timeWhichToSave(job('j1', { pickups: [pk('S')], deliveryPlaceId: 'E' }), { mode: 'delivery', timeWhich: 'collect' }), null, 'Collect with no time -> no field');
  const jobs = [clone(base)];
  const form = () => Object.assign(JobEdit.formOf(jobs[0]), {});
  let f = form(); f.timeWhich = 'collect';
  let r = JobEdit.updateJob(jobs, 'j1', f, {});
  ok(r.ok && r.job.timeWhich === 'collect', 'edit: Collect is stored', r.job);
  const jobs2 = [r.job];
  f = JobEdit.formOf(r.job); f.timeWhich = 'deliver';
  r = JobEdit.updateJob(jobs2, 'j1', f, {});
  ok(r.ok && !('timeWhich' in r.job), 'edit: back to Deliver removes the field');
  f = JobEdit.formOf(jobs2[0]); f.timeWhich = 'collect'; f.after = ''; f.before = '';
  r = JobEdit.updateJob([Object.assign(clone(base), { timeWhich: 'collect' })], 'j1', f, {});
  ok(r.ok && !('timeWhich' in r.job), 'edit: times cleared -> the field goes');
  f = JobEdit.formOf(base); delete f.timeWhich;
  r = JobEdit.updateJob([Object.assign(clone(base), { timeWhich: 'collect' })], 'j1', f, {});
  ok(r.ok && r.job.timeWhich === 'collect', 'a form without the field keeps it');
  f = JobEdit.formOf(base); f.timeWhich = 'collect'; f.deliveryPlaceId = null;
  r = JobEdit.updateJob([clone(base)], 'j1', f, {});
  ok(r.ok && !('timeWhich' in r.job), 'edit into just-collect -> no field');
}

console.log('J3. the Plan row\'s window text');
{
  const W = (o) => JobEdit.winLine(job('w', Object.assign({ pickups: [pk('S')], deliveryPlaceId: 'E' }, o)), Clock.hmText);
  eq(W({ arriveAfter: '14:00', arriveBefore: '16:00' }), 'after 2:00 pm · before 4:00 pm', 'Deliver: as before');
  eq(W({ arriveAfter: '14:00', arriveBefore: '16:00', timeWhich: 'collect' }), 'collect after 2:00 pm · before 4:00 pm', 'Collect: "collect" once, first');
  eq(W({ arriveBefore: '16:00', timeWhich: 'collect' }), 'collect before 4:00 pm', 'Collect, before only');
  eq(W({ timeWhich: 'collect' }), '', 'no time: nothing');
  eq(JobEdit.winLine(job('w', { deliveryPlaceId: 'E', inHandItem: 'x', arriveAfter: '14:00', timeWhich: 'collect' }), Clock.hmText), 'after 2:00 pm', 'a stray Collect on an in-hand job is not shown');
}

console.log('S1. the solver keeps a Collect window at the pickup');
// after.test.js's table: start O 08:00, end H, every dwell 10 min
const T0 = Date.UTC(2026, 10, 25, 0, 0);
const realNow = Date.now;
Date.now = () => T0;
const DEP = new Date(T0).toISOString();
const MIN = { 'O-S': 30, 'O-A': 22, 'O-C': 25, 'O-E': 50, 'A-C': 11, 'A-S': 45, 'A-E': 62, 'C-S': 46, 'C-E': 61, 'S-E': 73, 'H-A': 40, 'H-C': 42, 'H-S': 60, 'H-E': 50, 'H-O': 32 };
const mins = (a, b) => (a === b ? 0 : MIN[a + '-' + b] != null ? MIN[a + '-' + b] : MIN[b + '-' + a]);
const NAMES = { O: 'Office', H: 'Home', S: 'Tung Lim', A: 'Asian Automotive', C: 'Carrier', E: 'Jebco' };
const places = {};
Object.keys(NAMES).forEach((id, i) => { places[id] = { id, name: NAMES[id], lat: 3 + i / 10, lng: 101 + i / 10, type: id === 'O' ? 'office' : id === 'H' ? 'home' : 'factory', dwellMin: 10, closedWindows: [] }; });
function solve(jobs) {
  const inp = { start: places.O, end: places.H, jobs, places, departAtISO: DEP, noDetour: false };
  const keys = ['O'].concat(Solver.buildStops(jobs, places).stopIds.map(Solver.baseId), ['H']);
  inp.matrices = [{ departAt: DEP, m: keys.map((a) => keys.map((b) => mins(a, b) * 60)) }];
  return Solver.solve(inp).plans[0];
}
const hm = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(11, 16);
const at = (p, id) => hm(p.stops.find((s) => s.placeId === id).arriveAt);
{
  const world = (tw) => [job('jX', { pickups: [pk('S', 'Belt')], deliveryPlaceId: 'E', arriveAfter: '10:00', timeWhich: tw }),
    job('jA', { deliveryPlaceId: 'A', inHandItem: 'a' }), job('jC', { deliveryPlaceId: 'C', inHandItem: 'c' })];
  const d = solve(world(undefined));
  eq(d.order, ['S', 'A', 'C', 'E'], 'Deliver "after 10:00": order S, A, C, E (as before)');
  eq([at(d, 'S'), at(d, 'E')], ['08:30', '10:57'], 'Deliver: Tung Lim 08:30, Jebco 10:57 (after 10:00)');
  const c = solve(world('collect'));
  eq(c.order, ['A', 'C', 'S', 'E'], 'Collect "after 10:00": order A, C, S, E');
  eq([at(c, 'S'), at(c, 'E')], ['10:00', '11:23'], 'Collect: Tung Lim at 10:00 (waits from 9:29), Jebco 11:23');
  const two = solve([job('jX', { pickups: [pk('S', 'Belt'), pk('C', 'Valve')], deliveryPlaceId: 'E', arriveAfter: '10:00', timeWhich: 'collect' })]);
  ok(at(two, 'S') >= '10:00' && at(two, 'C') >= '10:00', 'two pickups: both wait for 10:00 (option A)', [at(two, 'S'), at(two, 'C')]);
  const late = solve([job('jX', { pickups: [pk('S', 'Belt')], deliveryPlaceId: 'E', arriveBefore: '08:20', timeWhich: 'collect' })]);
  eq(late.violations, ['Arrive-before missed at Tung Lim: arrives 8:30 am, must be before 8:20 am (Belt from Tung Lim)'], 'Collect "before 8:20": the missed text is the pickup\'s (the LATE pill goes on its card)');
  const lateD = solve([job('jX', { pickups: [pk('S', 'Belt')], deliveryPlaceId: 'E', arriveBefore: '08:20' })]);
  ok(lateD.violations.length === 1 && /at Jebco/.test(lateD.violations[0]), 'Deliver "before 8:20": the delivery\'s, as before', lateD.violations);
  const doneS = solve([job('jX', { pickups: [pk('S', 'Belt', true)], deliveryPlaceId: 'E', arriveBefore: '08:20', timeWhich: 'collect' })]);
  eq(doneS.violations, [], 'Collect with the pickup already collected: the delivery gets no window');
}
Date.now = realNow;

console.log('D1. the day log: a Collect window is late by the collected time');
{
  const DATE = '2026-11-20';
  const T = (h, m) => new Date(Date.UTC(2026, 10, 20, h - 8, m || 0)).toISOString();
  const pl = { S: { id: 'S', name: 'Tung Lim Press', lat: 3.01, lng: 101.01 }, E: { id: 'E', name: 'Kumpulan Jebco', lat: 3.02, lng: 101.02 } };
  const mk = (tw) => [job('j1', { pickups: [pk('S', 'Belt')], deliveryPlaceId: 'E', arriveBefore: '11:00', timeWhich: tw })];
  const run = (tw, colH, colM, delH, delM) => {
    const jobs = mk(tw);
    const day = DL.newDay({ date: DATE, driverId: 'Calvin' });
    DL.recordPlan(day, { nowIso: T(9, 0), start: { lat: 3, lng: 101 }, departAtIso: T(9, 0), jobs, places: pl, stopOrder: ['S', 'E'], plannedKm: 10, plannedDriveMin: 30 });
    DL.recordDone(day, { nowIso: T(colH, colM), stopId: 'S', actions: [{ jobId: 'j1', kind: 'pickup', item: 'Belt' }], places: pl });
    DL.recordDone(day, { nowIso: T(delH, delM), stopId: 'E', actions: [{ jobId: 'j1', kind: 'deliver', item: 'Belt' }], places: pl });
    return { day, row: DL.summarise(day, jobs, pl).delivered[0] };
  };
  ok(run('collect', 10, 50, 11, 30).row.late === false, 'Collect before 11:00: collected 10:50, delivered 11:30 -> not late');
  ok(run('collect', 11, 10, 11, 40).row.late === true, 'Collect before 11:00: collected 11:10 -> late');
  ok(run(undefined, 10, 50, 11, 30).row.late === true, 'Deliver before 11:00: delivered 11:30 -> late (as before)');
  eq(run('collect', 10, 50, 11, 30).day.jobsSnap.j1.timeWhich, 'collect', 'the snapshot keeps a Collect window');
  ok(!('timeWhich' in run(undefined, 10, 50, 11, 30).day.jobsSnap.j1), 'a Deliver window adds no key to the snapshot');
}

console.log('G1. scan.js exports');
{
  ok(typeof Scan.glWarp === 'function' && typeof Scan._setGl === 'function', 'glWarp and _setGl exported');
  ok(Scan.glWarp(null, [1, 0, 0, 0, 1, 0, 0, 0, 1], 10, 10, 1) === null, 'no browser here: glWarp gives null (the JS warp runs)');
  eq(Scan.PRE_X + '/' + Scan.SS_MAX, '2/2', 'the warp plan is unchanged (PRE_X 2, SS_MAX 2)');
}

console.log('blockaf.test.js: ' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

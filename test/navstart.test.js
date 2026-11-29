'use strict';
// Part 1 (29 Nov 2026): the day start and each leg's driving time come from the navigation tap he actually drove away from
// (DayLog.navStart / navReplaces / departState, Reached.dayTimeline with navReplace), never from PLAN; the 27 Nov repair.
// Scenarios S1-S7 of the brief, H = home. The clock is pinned (28 Nov 2026, Malaysia time).
// Run: TZ=Asia/Kuala_Lumpur node test/navstart.test.js
const DL = require('../daylog.js');
const Reached = require('../reached.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const PIN = Date.UTC(2026, 10, 28, 4, 0); // 28 Nov 2026 12:00 MYT
Date.now = () => PIN; // pinned clock: nothing below reads the real time

const DATE = '2026-11-28';
const at = (hm, date) => { const [h, m] = hm.split(':').map(Number); const d = (date || DATE).split('-').map(Number); return Date.UTC(d[0], d[1] - 1, d[2], h - 8, m); };
const isoAt = (hm, date) => new Date(at(hm, date)).toISOString();
const H = { lat: 3.0757673, lng: 101.6609445 };
// a point `m` metres north of p
const north = (p, m) => ({ lat: p.lat + m / 111320, lng: p.lng });
const A = { lat: 3.1100, lng: 101.6600 }, B = { lat: 3.1500, lng: 101.7000 };
const places = { home: { name: 'Home', lat: H.lat, lng: H.lng }, pA: { name: 'Alpha', lat: A.lat, lng: A.lng }, pB: { name: 'Beta', lat: B.lat, lng: B.lng } };
const jobs = [
  { id: 'jA', pickups: [], inHandItem: 'Part A', deliveryPlaceId: 'pA', status: 'pending' },
  { id: 'jB', pickups: [], inHandItem: 'Part B', deliveryPlaceId: 'pB', status: 'pending' },
];
function dayWith(date) {
  const d = DL.newDay({ date: date || DATE, driverId: 'Calvin' });
  DL.recordPlan(d, { nowIso: isoAt('01:27', date), start: H, departAtIso: isoAt('01:27', date), jobs, places, stopOrder: ['pA', 'pB'] });
  return d;
}
const nav = (d, hm, pos, stopId) => DL.recordNav(d, { nowIso: isoAt(hm, d.date), at: at(hm, d.date), stopId: stopId || 'pA', lat: pos ? pos.lat : null, lng: pos ? pos.lng : null });
const done = (d, hm, stopId, reachedHm, jobId) => DL.recordDone(d, { nowIso: isoAt(hm, d.date), stopId, actions: [{ jobId, kind: 'deliver', item: '' }], places, reachedAt: reachedHm ? at(reachedHm, d.date) : null, reachedSource: 'tap', dwellMin: 10 });
const hm = (ms) => DL.fmtTime(ms);
const startOf = (d) => DL.summarise(d, jobs, places).startedAt;

console.log('S1. PLAN 01:27; tap 08:54 at H; REACHED 09:20 -> 08:54; "Not departed yet" at 08:00');
{
  const d = dayWith();
  ok(DL.departState(d, H).departed === false, 'at 08:00 (no tap yet): not departed');
  ok(startOf(d) == null, 'PLAN never sets the day start (no tap, no Reached yet: none)');
  nav(d, '08:54', H);
  ok(DL.departState(d, H).departed === false, 'tap at home, fix still at home: not departed yet');
  ok(DL.departState(d, north(H, 350)).departed === true && hm(DL.departState(d, north(H, 350)).startMs) === '08:54', 'fix 350 m from the tap: departed 08:54');
  done(d, '09:40', 'pA', '09:20', 'jA');
  ok(hm(startOf(d)) === '08:54', 'start 08:54', hm(startOf(d)));
  ok(DL.departState(d, H).departed === true, 'locked at the first REACHED: departed');
  ok(DL.summarise(d, jobs, places).startedSource === 'navigation tap', 'started source: navigation tap');
}

console.log('S2. tap 07:00 at H; tap 08:54 50 m from H; REACHED 09:20 -> 08:54');
{
  const d = dayWith();
  nav(d, '07:00', H); nav(d, '08:54', north(H, 50)); done(d, '09:40', 'pA', '09:20', 'jA');
  ok(hm(startOf(d)) === '08:54', 'within 200 m: the later tap replaces -> 08:54', hm(startOf(d)));
}

console.log('S3. tap 08:54 at H; tap 09:05 6 km from H; REACHED 09:30 -> 08:54');
{
  const d = dayWith();
  nav(d, '08:54', H); nav(d, '09:05', north(H, 6000)); done(d, '09:50', 'pA', '09:30', 'jA');
  ok(hm(startOf(d)) === '08:54', 'moving at 32 km/h: the earlier tap stays -> 08:54', hm(startOf(d)));
}

console.log('S4. tap 01:30 at H; tap 08:54 350 m from H; REACHED 09:20 -> 08:54');
{
  const d = dayWith();
  nav(d, '01:30', H); nav(d, '08:54', north(H, 350)); done(d, '09:40', 'pA', '09:20', 'jA');
  ok(hm(startOf(d)) === '08:54', '350 m in 7 h 24 min (< 3 km/h, >= 60 min): replaced -> 08:54', hm(startOf(d)));
  const d2 = dayWith();
  nav(d2, '08:20', H); nav(d2, '08:54', north(H, 350)); done(d2, '09:40', 'pA', '09:20', 'jA');
  ok(hm(startOf(d2)) === '08:20', 'the same 350 m but only 34 min apart: not replaced -> 08:20', hm(startOf(d2)));
}

console.log('S5. tap 08:40 with no position; tap 08:54 at H; REACHED 09:20 -> 08:54');
{
  const d = dayWith();
  nav(d, '08:40', null); nav(d, '08:54', H); done(d, '09:40', 'pA', '09:20', 'jA');
  ok(hm(startOf(d)) === '08:54', 'either tap without a position: replaced -> 08:54', hm(startOf(d)));
}

console.log('S6. no tap; REACHED 09:20 -> 09:20');
{
  const d = dayWith();
  done(d, '09:40', 'pA', '09:20', 'jA');
  ok(hm(startOf(d)) === '09:20', 'no tap before the first REACHED: the start is that REACHED', hm(startOf(d)));
  ok(DL.summarise(d, jobs, places).startedSource === 'first reached or done', 'started source: first reached or done');
  const d2 = dayWith();
  done(d2, '09:40', 'pA', null, 'jA');
  ok(hm(startOf(d2)) === '09:40', 'no tap, no Reached: the first DONE', hm(startOf(d2)));
  const d3 = dayWith();
  done(d3, '09:40', 'pA', '09:20', 'jA'); nav(d3, '09:45', A, 'pB');
  ok(hm(startOf(d3)) === '09:20', 'a tap after the lock never moves the start', hm(startOf(d3)));
}

console.log('S7. DONE A 10:00; tap 10:02 at A; tap 10:20 80 m from A; REACHED B 10:50 -> driving 30, between 20');
{
  const d = dayWith();
  nav(d, '09:00', H, 'pA'); done(d, '10:00', 'pA', '09:30', 'jA');
  nav(d, '10:02', A, 'pB'); nav(d, '10:20', north(A, 80), 'pB');
  done(d, '11:00', 'pB', '10:50', 'jB');
  const s = DL.summarise(d, jobs, places);
  const sp = Reached.splitOfSummary(s, PIN);
  const b = sp.stops.find((x) => x.stopId === 'pB');
  ok(Math.round(b.driveMin) === 30 && Math.round(b.betweenMin) === 20, 'leg to B: driving 30 min, between stops 20 min', { drive: b.driveMin, between: b.betweenMin });
  ok(hm(b.navMs) === '10:20', 'the leg starts at the 10:20 tap', hm(b.navMs));
  const a = sp.stops.find((x) => x.stopId === 'pA');
  ok(Math.round(a.driveMin) === 30 && Math.round(a.betweenMin) === 0, 'first leg: driving 09:00-09:30 (the start is the 09:00 tap)', { drive: a.driveMin, between: a.betweenMin });
  const t = sp.totals;
  ok(Math.abs(t.betweenMin + t.driveMin + t.onSiteMin + t.lunchMin - t.totalMin) < 1e-6, 'the four buckets still add up to the total');
  // the same taps 6 km apart: the 10:02 tap stays the leg start
  const d2 = dayWith();
  nav(d2, '09:00', H, 'pA'); done(d2, '10:00', 'pA', '09:30', 'jA');
  nav(d2, '10:02', A, 'pB'); nav(d2, '10:20', north(A, 6000), 'pB'); done(d2, '11:00', 'pB', '10:50', 'jB');
  const b2 = Reached.splitOfSummary(DL.summarise(d2, jobs, places), PIN).stops.find((x) => x.stopId === 'pB');
  ok(Math.round(b2.driveMin) === 48 && Math.round(b2.betweenMin) === 2, 'moving taps: driving from 10:02 (48 min), between 2 min', { drive: b2.driveMin, between: b2.betweenMin });
}

console.log('g. a Started time edited by hand always wins; h. days before 27 Nov stay exactly as stored');
{
  const d = dayWith();
  nav(d, '08:54', H); done(d, '09:40', 'pA', '09:20', 'jA');
  d.edits.startedAt = isoAt('08:30');
  ok(hm(startOf(d)) === '08:30', 'edited 08:30 wins');
  ok(DL.departState(d, H).departed === true, 'an edited start counts as departed');
  const old = dayWith('2026-11-26');
  nav(old, '08:54', H); done(old, '09:40', 'pA', '09:20', 'jA');
  ok(hm(startOf(old)) === '01:27', '26 Nov: still the first plan (01:27)', hm(startOf(old)));
  ok(DL.navRuleOn(old) === false && DL.navRuleOn(dayWith()) === true, 'the rule is on from 28 Nov only');
}

console.log('the two copies of the replacement rule agree');
{
  const pairs = [[H, H, 0], [H, north(H, 150), 600000], [H, north(H, 350), 7 * 3600000], [H, north(H, 350), 1800000], [H, north(H, 6000), 660000], [H, null, 60000]];
  ok(pairs.every(([a, b, dt]) => {
    const ta = { at: 0, lat: a.lat, lng: a.lng }, tb = { at: dt, lat: b ? b.lat : null, lng: b ? b.lng : null };
    return DL.navReplaces(ta, tb) === Reached.navReplaces(ta, tb);
  }), 'DayLog.navReplaces === Reached.navReplaces on every case');
}

console.log('27 Nov repair: stored taps have no position; PLAN 01:27; first tap 08:54');
{
  const D27 = '2026-11-27';
  const d = dayWith(D27);
  // a mocked 27 Nov of the reported shape (the real record is on the phone): PLAN 01:27, first navigation tap 08:54, 7 stops,
  // the day ended 16:02 at home
  const stops = ['pA', 'pB', 'pA', 'pB', 'pA', 'pB', 'pA'];
  const times = [['08:54', '09:25', '09:40'], ['09:52', '10:30', '10:50'], ['10:55', '11:35', '11:50'], ['11:58', '12:40', '13:00'], ['13:08', '13:55', '14:10'], ['14:12', '14:45', '15:00'], ['15:05', '15:25', '15:30']];
  // the stored record keeps the taps WITHOUT a position (as recorded before this change)
  times.forEach(([n, r, dn], i) => { DL.recordNav(d, { nowIso: isoAt(n, D27), at: at(n, D27), stopId: stops[i] }); done(d, dn, stops[i], r, i % 2 ? 'jB' : 'jA'); });
  DL.recordNav(d, { nowIso: isoAt('15:31', D27), at: at('15:31', D27), end: true });
  DL.recordArrivedEnd(d, { nowIso: isoAt('16:02', D27), endPoint: { lat: H.lat, lng: H.lng, name: 'Home' } });
  delete d.navStart;
  const before = DL.summarise(d, jobs, places);
  ok(hm(before.startedAt) === '01:27', 'before the repair: Started 01:27 (the PLAN)', hm(before.startedAt));
  const days = { [D27]: d, '2026-11-26': dayWith('2026-11-26') };
  const keep26 = JSON.stringify(days['2026-11-26']);
  const res = DL.repair27Nov(days, jobs, places);
  const sum = DL.summarise(d, jobs, places), sp = Reached.splitOfSummary(sum, PIN);
  console.log('     27 Nov repair computed: Started ' + hm(res.startedAt) + ', ' + DL.fmtDur(res.hoursOutMin) + ' out, ' + DL.fmtDur(sp.totals.betweenMin) + ' between stops, driving ' + DL.fmtDur(sp.totals.driveMin) + ', on site ' + DL.fmtDur(sp.totals.onSiteMin) + ' (mocked record)');
  ok(res.changed && hm(res.startedAt) === '08:54' && Math.round(res.hoursOutMin) === 428, 'repaired: Started 08:54, 7 h 08 out', res);
  ok(Math.round(sp.totals.betweenMin) === 41, 'between stops 41 min on this mocked day', sp.totals.betweenMin);
  ok(JSON.stringify(days['2026-11-26']) === keep26, 'the 26 Nov record is untouched');
  ok(DL.repair27Nov(days, jobs, places).changed === false, 'runs once (already on the rule)');
}

(async () => {
  console.log('runNov27RepairOnce: once, after a backup');
  const mem = {};
  const store = {
    get: async (c, k) => (mem[c + ':' + k] !== undefined ? JSON.parse(JSON.stringify(mem[c + ':' + k])) : null),
    set: async (c, k, v) => { mem[c + ':' + k] = JSON.parse(JSON.stringify(v)); },
  };
  const d = dayWith('2026-11-27');
  DL.recordNav(d, { nowIso: isoAt('08:54', '2026-11-27'), at: at('08:54', '2026-11-27'), stopId: 'pA' });
  done(d, '09:40', 'pA', '09:20', 'jA');
  delete d.navStart;
  mem['daylogs:2026-11-27'] = JSON.parse(JSON.stringify(d));
  const r1 = await DL.runNov27RepairOnce(store, jobs, places, new Date(PIN).toISOString());
  ok(r1 && r1.changed && hm(r1.startedAt) === '08:54' && mem['backup:daylog-2026-11-27-nav'] && mem['daylogs:2026-11-27'].navStart === 1, 'repaired, backed up, stored', r1);
  ok((await DL.runNov27RepairOnce(store, jobs, places, new Date(PIN).toISOString())) === null, 'second launch: nothing (flag meta/nov27Repair)');
  const store2 = { get: async () => null, set: async () => {} };
  const r2 = await DL.runNov27RepairOnce(store2, jobs, places, new Date(PIN).toISOString());
  ok(r2 && r2.changed === false, 'no 27 Nov record: nothing changes');
  console.log('\n' + passes + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
})();

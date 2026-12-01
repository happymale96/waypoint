'use strict';
// Block F Part 1: PLAN after End day plans tomorrow as a preview (preview.js rules). W1-W7 of the brief at the rule level; the app
// side (the Route tab, the disabled cards, the refusals) is driven end to end by tools/smoke-blockf.js.
// Run: node test/preview.test.js (TZ=Asia/Kuala_Lumpur, as verify-all runs it).
const Preview = require('../preview.js');
const DL = require('../daylog.js');
const Solver = require('../solver.js');
const OB = require('../onboard.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const MYT = (mo, d, h, m) => Date.UTC(2026, mo - 1, d, h - 8, m || 0);
const closedRec = (date, endIso) => Object.assign(DL.newDay({ date, driverId: 'Calvin' }), { closed: true, endedAt: endIso, closedAt: endIso, planSnapshot: { t: endIso } });

// W1: End day 30 Nov 22:28; PLAN 30 Nov 23:59 -> a preview for 1 Dec departing 2026-12-01T09:00+08:00; 30 Nov stays closed, end 22:28
{
  const end = new Date(MYT(11, 30, 22, 28)).toISOString();
  const days = { '2026-11-30': closedRec('2026-11-30', end) };
  const now = MYT(11, 30, 23, 59), today = DL.dateKey(now);
  ok(today === '2026-11-30', 'W1: 23:59 is still 30 Nov (Malaysia date)');
  ok(Preview.planAction(days, today) === 'preview', 'W1: PLAN on a closed day -> preview');
  const date = Preview.nextDate(today);
  ok(date === '2026-12-01', 'W1: for 1 Dec', date);
  ok(Preview.departIso(date) === '2026-12-01T09:00:00+08:00' && Preview.departMs(date) === Date.parse('2026-12-01T09:00:00+08:00'), 'W1: departAt 2026-12-01T09:00+08:00', Preview.departIso(date));
  const pv = Preview.make({ date, nowMs: now, plan: { stops: [], endArrival: Preview.departMs(date), model: { matrices: [1] } } });
  ok(pv.date === '2026-12-01' && pv.plan.model.matrices === null && !('dayKey' in pv), 'W1: the preview is its own record (no matrices, not a day record)');
  ok(days['2026-11-30'].closed && days['2026-11-30'].endedAt === end && Object.keys(days).length === 1, 'W1: record 30 Nov still closed, end 22:28, no record for 1 Dec');
  ok(Preview.showing(pv, days, today), 'W1: the Route tab shows it (today closed, preview for tomorrow)');
  ok(Preview.lineText(date) === 'Plan for tomorrow · Tue 1 Dec · leaving 9:00 am', 'W1: the line under the strip', Preview.lineText(date));
}
// W2: then PLAN 1 Dec 00:01 -> no record for 1 Dec -> a live plan; the preview is discarded
{
  const days = { '2026-11-30': closedRec('2026-11-30', new Date(MYT(11, 30, 22, 28)).toISOString()) };
  const now = MYT(12, 1, 0, 1), today = DL.dateKey(now);
  ok(today === '2026-12-01' && Preview.planAction(days, today) === 'live', 'W2: 00:01 on 1 Dec, no record -> live plan (the preview goes)');
  const pv = Preview.make({ date: '2026-12-01', nowMs: MYT(11, 30, 23, 59), plan: { stops: [], endArrival: 0 } });
  ok(Preview.showing(pv, days, today), 'W2: before that PLAN the morning Route still shows the preview (for today, no record yet)');
  days['2026-12-01'] = DL.newDay({ date: '2026-12-01' }); // the live PLAN made today's record
  ok(!Preview.showing(pv, days, today), 'W2: once 1 Dec has a record the preview is never shown');
}
// W3: a preview made 30 Nov 22:40, next PLAN 2 Dec 08:00 -> live plan for 2 Dec; the 1 Dec preview discarded; no 1 Dec record
{
  const days = { '2026-11-30': closedRec('2026-11-30', new Date(MYT(11, 30, 22, 30)).toISOString()) };
  const pv = Preview.make({ date: '2026-12-01', nowMs: MYT(11, 30, 22, 40), plan: { stops: [], endArrival: 0 } });
  const today = DL.dateKey(MYT(12, 2, 8, 0));
  ok(today === '2026-12-02' && Preview.planAction(days, today) === 'live', 'W3: 2 Dec 08:00 -> live plan for 2 Dec');
  ok(!Preview.showing(pv, days, today), 'W3: a stale preview (1 Dec) is not shown on 2 Dec');
  ok(!days['2026-12-01'], 'W3: no record for 1 Dec exists (the preview never makes one)');
}
// W4: PLAN twice on a closed day (22:40, 22:50) -> one preview, the second replaces the first (one store key)
{
  const a = Preview.make({ date: '2026-12-01', nowMs: MYT(11, 30, 22, 40), plan: { stops: [{ placeId: 'A' }], endArrival: 0 } });
  const b = Preview.make({ date: '2026-12-01', nowMs: MYT(11, 30, 22, 50), plan: { stops: [{ placeId: 'B' }], endArrival: 0 } });
  const store = {};
  store[Preview.STORE_KEY] = a; store[Preview.STORE_KEY] = b;
  ok(Object.keys(store).length === 1 && store.planPreview.madeAt === new Date(MYT(11, 30, 22, 50)).toISOString(), 'W4: one preview under meta/planPreview, the 22:50 one');
}
// W5: a job added 22:35 is in the preview; a job skipped on 30 Nov is too (skips are for that day); parked ones are not
{
  const job = (id, o) => Object.assign({ id, pickups: [], inHandItem: 'x', deliveryPlaceId: 'C', status: 'pending', createdAt: id }, o);
  const jobs = [job('J1'), job('J2', { createdAt: new Date(MYT(11, 30, 22, 35)).toISOString() }), job('J3', { status: 'parked' }), job('J4', { status: 'done' }), job('J5', { status: 'cancelled' }), job('JS', { deliveryPlaceId: 'S' })];
  const plan = { stops: [{ placeId: 'S', status: 'skipped', actions: [{ jobId: 'JS', kind: 'deliver' }] }, { placeId: 'C', actions: [{ jobId: 'J1', kind: 'deliver' }] }] };
  const ids = Preview.jobsFor(jobs).map((j) => j.id);
  ok(JSON.stringify(ids) === JSON.stringify(['J1', 'J2', 'JS']), 'W5: every pending job that is not parked, the 22:35 one and the skipped one included', ids);
  ok(OB.jobsForPlan(jobs, plan).every((j) => j.id !== 'JS'), 'W5: (the live PLAN of a running day would leave the skipped one out: the preview does not use that rule)');
  const places = { home: { id: 'home', type: 'home' }, off: { id: 'off', type: 'office' } };
  ok(Preview.startPlace('gps', places) === places.home && Preview.startPlace('off', places) === places.off, 'W5: start = the chosen place; current position -> home');
}
// W6: the strip: 4 stops, legs 25 + 20 + 30 + 35 min, dwell 10 + 30 + 30 + 30 min, leaving 09:00 -> "4 stops · 3 h 30 min · arrive 12:30"
{
  const dep = Preview.departMs('2026-12-01');
  const legs = [25, 20, 30, 35], dwell = [10, 30, 30, 30];
  let t = dep;
  const stops = legs.map((l, i) => { t += l * 60000; const s = { placeId: 'S' + i, arriveAt: t, departAt: t + dwell[i] * 60000 }; t = s.departAt; return s; });
  const plan = { stops, endArrival: t };
  const txt = Preview.stripText(plan, dep, Solver.formatDuration, Solver.formatETA);
  ok(txt === '4 stops · 3 h 30 min · arrive 12:30', 'W6: ' + txt);
  ok(Preview.stripText({ stops: [stops[0]], endArrival: stops[0].departAt }, dep, Solver.formatDuration, Solver.formatETA) === '1 stop · 35 min · arrive 09:35', 'W6: one stop reads "1 stop"');
}
// W7: on a preview nothing can be done (the app refuses markDone / markReached / skip while showing() holds); the closed record
// stays closed; Undo on the End day summary (DayLog.reopenDay) reopens 30 Nov as today and the preview is no longer shown
{
  const days = { '2026-11-30': closedRec('2026-11-30', new Date(MYT(11, 30, 22, 28)).toISOString()) };
  const pv = Preview.make({ date: '2026-12-01', nowMs: MYT(11, 30, 22, 40), plan: { stops: [], endArrival: 0 } });
  const today = '2026-11-30';
  ok(Preview.showing(pv, days, today), 'W7: showing -> the app refuses DONE / REACHED / SKIP (guard)');
  DL.reopenDay(days[today], [], new Date(MYT(11, 30, 22, 45)).toISOString());
  ok(!days[today].closed && days[today].endedAt == null, 'W7: Undo reopens 30 Nov');
  ok(!Preview.showing(pv, days, today) && Preview.planAction(days, today) === 'retime', 'W7: reopened -> no preview shown; PLAN re-solves today');
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

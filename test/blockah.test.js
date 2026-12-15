'use strict';
// Block AH: road notes 87 / 91 (alternatives ranked and timed with the lunch break in), 88 (a carried job loses its time window),
// 90 (the Alternatives list stays open: source checks), 92 (the camera list and lens per open, diagnostic only).
// Run as its own node script: node test/blockah.test.js
const fs = require('fs');
const path = require('path');
const TT = require('../traveltimes.js');
const Solver = require('../solver.js');
const DL = require('../daylog.js');
const Camera = require('../camera.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const MYT = (h, m) => Date.UTC(2026, 11, 15, h - 8, m || 0);
const MIN = 60;

(async () => {
  console.log('87 / 91. TT.rankTimed: the order with the lunch break in');
  {
    const p = (id, end, late, v) => ({ id, endArrival: end, lateSec: late || 0, violations: v || [] });
    const plans = [p('a', MYT(15, 0)), p('b', MYT(15, 10)), p('c', MYT(15, 5)), p('d', MYT(15, 5))];
    // the timed figures: a gets the hour of lunch (16:00), b and c absorb it (a window wait), d is late by 5 min
    const timed = { a: p('a', MYT(16, 0)), b: p('b', MYT(15, 10)), c: p('c', MYT(15, 5)), d: p('d', MYT(15, 5), 300, ['x']) };
    const out = TT.rankTimed(plans, (q) => timed[q.id]);
    ok(out.map((q) => q.id).join() === 'c,b,a,d', 'c 15:05, b 15:10, a 16:00, then d (a missed window); the untimed order was a, b, c, d', out.map((q) => q.id));
    ok(out[0] === plans[2], 'the same plan objects come back (not the timed copies)');
    const tie = TT.rankTimed([p('x', MYT(15, 0)), p('y', MYT(15, 0))], (q) => q);
    ok(tie.map((q) => q.id).join() === 'x,y', 'a tie keeps the solver\'s order');
    const bad = TT.rankTimed([p('x', MYT(15, 0)), p('y', MYT(14, 0))], (q) => { if (q.id === 'x') throw new Error('no'); return q; });
    ok(bad.map((q) => q.id).join() === 'y,x', 'a timing that throws ranks on the untimed figures (x 15:00 untimed, y 14:00)');
    const lt = TT.rankTimed([p('x', MYT(15, 0), 600, ['w']), p('y', MYT(16, 0), 60, ['w'])], (q) => q);
    ok(lt.map((q) => q.id).join() === 'y,x', 'same missed windows: less lateness first (60 s before 600 s)');
  }

  console.log('87 / 91. planRoute ranks with timed(): #1 checked is the lunch-aware best; alternatives in timed order');
  {
    const ids = ['A', 'B', 'C'];
    const places = {};
    ['O', 'E'].concat(ids).forEach((id, n) => { places[id] = { id, name: id, lat: 3.0 + n * 0.01, lng: 101.5 + n * 0.01, type: 'other', dwellMin: 10, closedWindows: [] }; });
    const node = (key, pid) => ({ key, pid, lat: places[pid].lat, lng: places[pid].lng });
    const pk = (a) => (a === '__start__' ? 'O' : a === '__end__' ? 'E' : a);
    const jobs = ids.map((pid, i) => ({ id: 'j' + i, pickups: [], deliveryPlaceId: null, errandPlaceId: pid, dwellMin: 10, notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', createdAt: 'j' + i }));
    // every leg 10 min, A -> B / C 20 min, A -> E 5 min: A last is best untimed (B, C, A and C, B, A tie at 10 + 10 + 10 + 5)
    const sec = (a, b) => (a === b ? 0 : a === 'A' ? (b === 'E' ? 5 : 20) * MIN : 10 * MIN);
    const log = [];
    const fetchLeg = async (a, b, at) => { log.push(pk(a.key) + '>' + pk(b.key)); return { seconds: sec(pk(a.key), pk(b.key)), metres: 5000, typicalSeconds: null }; };
    const t0 = MYT(10, 0);
    const input = { start: places.O, end: places.E, jobs, places, departAtISO: new Date(t0).toISOString(), noDetour: false };
    const base = { Solver, input, nowMs: t0, mem: TT.emptyMemory(), start: node('__start__', 'O'), end: node('__end__', 'E'), nodeOfStop: (pid) => node(pid, pid) };
    const r0 = await TT.planRoute(Object.assign({}, base, { fetchLeg }));
    ok(r0.res.plans[0].order[2] === 'A' && r0.res.plans[1].order[2] === 'A', 'untimed: #1 and #2 end at A', r0.res.plans[0].order);
    // the "lunch": a plan that starts where the untimed #1 starts gets 45 min added (a stand-in for a break no wait absorbs)
    const first0 = r0.res.plans[0].order[0], second0 = r0.res.plans[1].order.join();
    const timed = (p) => (p.order[0] === first0 ? Object.assign({}, p, { endArrival: p.endArrival + 45 * MIN * 1000 }) : p);
    log.length = 0;
    const r1 = await TT.planRoute(Object.assign({}, base, { fetchLeg, mem: TT.emptyMemory(), timed }));
    ok(r1.res.plans[0].order[0] !== first0 && r1.res.plans[0].order.join() === second0, '#1 is the untimed #2 once the timed figure is used (' + second0 + ')', r1.res.plans[0].order);
    const tEnds = r1.res.plans.map((p) => timed(Solver.retime(p, -1, input.departAtISO)).endArrival);
    ok(tEnds.slice(1).every((e, n) => n === 0 || e >= tEnds[n]), 'the alternatives (#2 on) are in timed order', tEnds.map((e) => new Date(e).toISOString().slice(11, 16)));
    ok(r1.res.plans.slice(1).every((p) => p.model.matrices === r1.res.plans[0].model.matrices), 'every plan is on the same table as #1 (one basis for the cards)');
  }

  console.log('88. End day: a carried job loses its time window; Undo of End day puts it back');
  {
    const places = { A: { id: 'A', name: 'Anv Automation', lat: 3.01, lng: 101.01 }, C: { id: 'C', name: 'Colgate', lat: 3.02, lng: 101.02 } };
    const jobs = [
      { id: 'j1', pickups: [{ placeId: 'A', item: 'Relay', done: false }], deliveryPlaceId: 'C', notes: '', urgent: false, urgentRank: 0, arriveAfter: '14:00', arriveBefore: '16:30', timeWhich: 'collect', status: 'pending' },
      { id: 'j2', pickups: [], inHandItem: 'Fotek', deliveryPlaceId: 'C', notes: '', urgent: false, urgentRank: 0, arriveAfter: null, arriveBefore: '11:00', status: 'pending' },
      { id: 'j3', pickups: [{ placeId: 'A', item: 'Sensor', done: false }], deliveryPlaceId: 'C', notes: '', urgent: false, urgentRank: 0, arriveAfter: '09:00', arriveBefore: null, status: 'pending' },
    ];
    const day = DL.newDay({ date: '2026-12-14', driverId: 'Calvin' });
    const T = (h, m) => new Date(Date.UTC(2026, 11, 14, h - 8, m || 0)).toISOString();
    DL.recordPlan(day, { nowIso: T(9, 0), start: { lat: 3, lng: 101 }, departAtIso: T(9, 0), jobs, places, stopOrder: ['A', 'C'], plannedKm: 10, plannedDriveMin: 20 });
    day.decisions.j3 = { reason: 'not needed', carry: false };
    DL.closeDay(day, jobs, places, T(18, 0));
    const [j1, j2, j3] = jobs;
    ok(j1.carriedFrom === '2026-12-14' && j1.arriveAfter === null && j1.arriveBefore === null && !('timeWhich' in j1), 'j1 carried (keep): after / before / Collect cleared', j1);
    ok(j2.carriedFrom === '2026-12-14' && j2.arriveBefore === null && j2.inHandItem === 'Fotek', 'j2 carried (in hand): before cleared', j2);
    ok(j3.status === 'dropped' && j3.arriveAfter === '09:00', 'j3 dropped (not carried): its window is left as it was', j3);
    const c1 = day.carried.find((c) => c.jobId === 'j1');
    ok(c1 && c1.before.arriveAfter === '14:00' && c1.before.arriveBefore === '16:30' && c1.before.timeWhich === 'collect', 'the day record keeps the window it cleared', c1 && c1.before);
    DL.reopenDay(day, jobs, T(18, 5));
    ok(j1.arriveAfter === '14:00' && j1.arriveBefore === '16:30' && j1.timeWhich === 'collect' && j1.carriedFrom === undefined, 'Undo of End day: j1\'s window and Collect are back', j1);
    ok(j2.arriveBefore === '11:00' && !('timeWhich' in j2), 'Undo of End day: j2\'s before is back, no Collect added', j2);
    // a record closed before block AH has no window in "before": Undo leaves the job's window alone
    const day2 = DL.newDay({ date: '2026-12-14', driverId: 'Calvin' });
    const j4 = { id: 'j4', pickups: [], inHandItem: 'X', deliveryPlaceId: 'C', arriveBefore: '15:00', status: 'pending' };
    day2.closed = true; day2.carried = [{ jobId: 'j4', mode: 'keep', reason: '', before: { status: 'pending', pickups: [], inHandItem: 'X', carryReason: '', carriedFrom: '' } }];
    DL.reopenDay(day2, [j4], T(18, 10));
    ok(j4.arriveBefore === '15:00', 'an old record (no window kept) does not wipe the window at Undo', j4);
  }

  console.log('92. the camera list and lens per open (diagnostic, Export JSON only)');
  {
    const devs = [
      { kind: 'audioinput', deviceId: 'm', label: 'mic' },
      { kind: 'videoinput', deviceId: 'a', label: 'camera 1, facing front' },
      { kind: 'videoinput', deviceId: 'b', label: 'camera 2, facing back' },
      { kind: 'videoinput', deviceId: 'c', label: '' },
    ];
    const L = Camera.devList(devs);
    ok(JSON.stringify(L) === JSON.stringify([{ i: 0, label: 'camera 1, facing front' }, { i: 1, label: 'camera 2, facing back' }, { i: 2, label: '' }]), 'devList: video inputs only, index and label (an empty label kept as "")', L);
    const cam = src('camera.js'), app = src('app.js');
    ok(/if \(!st\.opened\) st\.devs0 = devList\(d0\);/.test(cam) && /if \(!st\.opened\) st\.devs1 = devList\(devs\);/.test(cam), 'each open keeps the list before the stream (the one the lens choice used) and after it');
    ok(/st\.wantLabel = l \? String\(l\.label \|\| ''\) : null;/.test(cam) && /got: st\.track && st\.track\.label != null \? String\(st\.track\.label\) : null/.test(cam), 'the lens asked for (want) and the lens that opened (got)');
    ok(/H\.onOpened\(tnow\(\) - t0, \{ step: st\.step, lens: lensInfo\(st\) \}\)/.test(cam), 'onOpened carries the lens once per view');
    ok(/PT\.cam\.push\(Object\.assign\(\{ k, ms: Proof\.msOf\(ms\), step: info && info\.step != null \? info\.step : null \}, info && info\.lens \? \{ lens: info\.lens \} : \{\}\)\)/.test(app), 'proofTimes cam entries get .lens');
  }

  console.log('87 / 90 / 91. the Route tab source');
  {
    const app = src('app.js');
    const sec = app.slice(app.indexOf('// alternatives (block AH'), app.indexOf('function closedDayCard('));
    ok(/h\('details', \{ id: 'altList', open: S\.altOpen \? true : null, ontoggle: \(e\) => \{ S\.altOpen = !!e\.target\.open; \} \}/.test(sec), '90: the list opens as he left it (S.altOpen, memory only)');
    ok(/const alt = timedView\(alt0\);/.test(sec) && /onclick: \(\) => pickAlt\(i\)/.test(sec), '87: each card is timed as the Route tab would be; Use this plan goes through pickAlt');
    ok(!/P\.idx = i; render\(\);/.test(app), 'the old "P.idx = i; render()" is gone');
    const ua = app.slice(app.indexOf('async function pickAlt('), app.indexOf('function retimeNow('));
    ok(/retimeNow\(\);\s*await savePlan\(\);/.test(ua) && /TT\.checkLegs\(/.test(ua) && /planFetch\(sess\)/.test(ua), '91: the picked plan\'s legs are checked (recent answers reused), then re-timed and saved');
    ok(/m\.matrices\.length !== 1/.test(ua) && /ttService\(\) === 'matrix'/.test(ua) && /estimatedOrder/.test(ua), 'no check in Matrix mode, on an order on estimates, or with no key');
  }

  console.log('\n' + passes + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
})();

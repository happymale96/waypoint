'use strict';
// Block X (9 Dec 2026): item 70 (the DO / invoice camera opens on Android's "camera2 0", the item camera on the first other back
// camera; no such label = item 68's order rule), item 71 (straighten pre-shrinks the crop to at most twice the output and warps with
// at most 2 x 2 samples; scan.js warpPlan), items 72 / 73 (a job edited while today's record is open gets a fresh day-log snapshot,
// its prior-collected flags kept; daylog.js refreshSnap), item 74 (the day summary joins items per place, short place names).
// The clock is pinned (9 Dec 2026, 08:00 Malaysia time). Run: TZ=Asia/Kuala_Lumpur node test/blockx.test.js
const Camera = require('../camera.js');
const Scan = require('../scan.js');
const DL = require('../daylog.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, { got: a, want: b });

const T0 = Date.UTC(2026, 11, 9, 0, 0); // 9 Dec 2026 08:00 MYT
Date.now = () => T0;
const isoAt = (min) => new Date(T0 + min * 60000).toISOString();
const id = (d) => (d ? d.deviceId : null);
const cam = (deviceId, label) => ({ kind: 'videoinput', deviceId, label, groupId: '' });

console.log('Part A: which lens a camera opens on (item 70)');
{
  // a list where the main camera is NOT first (the order seen on 9 Dec: the DO camera did not open on 1x)
  const S23 = [cam('w', 'camera2 2, facing back'), cam('f', 'camera2 1, facing front'), cam('m', 'camera2 0, facing back'), cam('t', 'camera2 3, facing back')];
  eq(id(Camera.lensFor(S23, 'do')), 'm', 'A1 DO / invoice: "camera2 0" wherever it sits in the list');
  eq(id(Camera.lensFor(S23, 'item')), 'w', 'A2 item: the first other back camera in the list ("camera2 2")');
  const mainFirst = [cam('m', 'camera2 0, facing back'), cam('f', 'camera2 1, facing front'), cam('w', 'camera2 2, facing back')];
  eq([id(Camera.lensFor(mainFirst, 'do')), id(Camera.lensFor(mainFirst, 'item'))], ['m', 'w'], 'A3 main listed first: DO on camera2 0, item on camera2 2 (same as block V)');
  const onlyMain = [cam('f', 'camera2 1, facing front'), cam('m', 'camera2 0, facing back')];
  eq([id(Camera.lensFor(onlyMain, 'do')), id(Camera.lensFor(onlyMain, 'item'))], ['m', 'm'], 'A4 one back camera: both kinds open on it');
  const frontZero = [cam('f0', 'camera2 0, facing front'), cam('b1', 'camera2 1, facing back'), cam('b2', 'camera2 2, facing back')];
  eq([id(Camera.lensFor(frontZero, 'do')), id(Camera.lensFor(frontZero, 'item'))], ['b1', 'b2'], 'A5 "camera2 0" is a FRONT camera: never used; the order rule decides');
  const other = [cam('x', 'Back Camera'), cam('y', 'Back Ultra Wide Camera')];
  eq([id(Camera.lensFor(other, 'do')), id(Camera.lensFor(other, 'item'))], ['x', 'y'], 'A6 no "camera2" labels (another browser): first back for DO, second for item');
  const ten = [cam('a', 'camera2 10, facing back'), cam('b', 'camera2 0, facing back')];
  eq(id(Camera.lensFor(ten, 'do')), 'b', 'A7 "camera2 10" is not "camera2 0"');
  eq([Camera.isMainLabel('camera2 0, facing back'), Camera.isMainLabel('camera2 02, facing back'), Camera.isMainLabel('camera2 10, facing back'), Camera.isMainLabel('')], [true, false, false, false], 'A8 isMainLabel matches "camera2 0" only');
  eq([Camera.lensFor([cam('z', '')], 'do'), Camera.lensFor([], 'item')], [null, null], 'A9 labels not known yet, or no camera: null (the facing-mode chain decides)');
}

console.log('Part B: how straighten samples the still (item 71)');
{
  const plan = (c, w, h, maxLong) => Scan.warpPlan(c, Scan.outputSize(c, maxLong || 2000), Scan.outputSize(c, 1e9), w, h);
  // a 4000 x 3000 still, the page spanning 3780 px: output 2000, the page spans 1.9x -> no shrink, 2 x 2 samples (as before)
  const c4 = [{ x: 100, y: 100 }, { x: 3900, y: 120 }, { x: 3880, y: 2900 }, { x: 120, y: 2880 }];
  const p4 = plan(c4, 4000, 3000);
  eq([p4.x0, p4.y0, p4.sw, p4.sh, p4.cw, p4.ch, p4.ss], [98, 98, 3804, 2804, 3804, 2804, 2], 'B1 4000 px still, page 3780 px: crop 3804 x 2804 drawn as is, ss 2');
  // a gallery photo 8160 x 6120 (S23 Ultra 50 MP), the page spanning about 7700 px: crop shrunk to about 4000, ss 2 (was 3, crop 7764 wide)
  const c8 = [{ x: 200, y: 200 }, { x: 7900, y: 240 }, { x: 7860, y: 5900 }, { x: 240, y: 5860 }];
  const p8 = plan(c8, 8160, 6120);
  const span8 = Math.max(Scan.outputSize(c8, 1e9).w, Scan.outputSize(c8, 1e9).h);
  ok(p8.cw < p8.sw && p8.ch < p8.sh, 'B2 50 MP still: the crop is shrunk before the warp', p8);
  ok(Math.abs(span8 * p8.kx - 4000) <= 3, 'B3 50 MP still: the page spans 2 x the output (4000 px) after the shrink', { span: span8 * p8.kx });
  eq(p8.ss, 2, 'B4 50 MP still: 2 x 2 samples (item 71: never 3)');
  const old8 = Math.max(1, Math.min(3, Math.ceil(span8 / 2000 - 0.25)));
  eq(old8, 3, 'B5 the old rule gave 3 x 3 samples for that still');
  // a 2000 x 1500 still: the page spans less than the output's cap -> output = span, no shrink, ss 1
  const c2 = c4.map((p) => ({ x: p.x / 2, y: p.y / 2 }));
  const p2 = plan(c2, 2000, 1500);
  eq([p2.cw, p2.ch, p2.ss, p2.kx, p2.ky], [p2.sw, p2.sh, 1, 1, 1], 'B6 small still: never enlarged, 1 sample');
  // every plan: ss 1..2, never enlarged, the shrunk crop keeps the box's shape within a pixel
  const cases = [[c4, 4000, 3000], [c8, 8160, 6120], [c2, 2000, 1500], [[{ x: 0, y: 0 }, { x: 5999, y: 0 }, { x: 5999, y: 7999 }, { x: 0, y: 7999 }], 6000, 8000]];
  ok(cases.every(([c, w, h]) => { const p = plan(c, w, h); return p.ss >= 1 && p.ss <= Scan.SS_MAX && p.kx <= 1 && p.ky <= 1 && Math.abs(p.cw / p.ch - p.sw / p.sh) < 0.01; }), 'B7 every case: ss 1..2, never enlarged, shape kept');
  eq([Scan.PRE_X, Scan.SS_MAX], [2, 2], 'B8 constants: pre-shrink to 2 x the output, at most 2 x 2 samples');
  // the warp itself on the shrunk crop: a flat grey page stays flat grey (corners mapped with the same scale)
  const W = 40, H = 30, src = new Uint8ClampedArray(W * H).fill(128);
  const Hm = Scan.homography([{ x: 2, y: 2 }, { x: 38, y: 2 }, { x: 38, y: 28 }, { x: 2, y: 28 }], [{ x: 0, y: 0 }, { x: 18, y: 0 }, { x: 18, y: 13 }, { x: 0, y: 13 }]);
  const out = Scan.warp(src, W, H, Hm, 18, 13, 2);
  ok(out.every((v) => v === 128), 'B9 warp on a shrunk flat page: every pixel 128');
}

console.log('Part C: a job edited during a running day refreshes its snapshot (items 72 / 73)');
const places = {
  CAM: { name: 'Camozzi', lat: 3.0, lng: 101.5 }, BK: { name: 'Jalan BK 9/3', lat: 3.02, lng: 101.6 }, SUP: { name: 'Hup Sheng', lat: 3.1, lng: 101.7 },
  EP: { name: 'Eastern Press', lat: 3.2, lng: 101.6 }, OFF: { name: 'Office (L-Tech)', lat: 3.05, lng: 101.68 }, KL: { name: 'Kumpulan Jebco', lat: 3.12, lng: 101.62 },
};
const planInfo = (jobs) => ({ nowIso: isoAt(0), start: { lat: 3, lng: 101 }, departAtIso: isoAt(10), jobs, places, stopOrder: ['CAM'] });
{
  // C1: the 9 Dec case j_mxfjw13lg6av - planned as an errand at Camozzi, then edited into collect at Camozzi -> deliver to Eastern Press
  const day = DL.newDay({ date: '2026-12-09' });
  const errand = { id: 'j1', errandPlaceId: 'CAM', notes: 'Meeting', pickups: [] };
  DL.recordPlan(day, planInfo([errand]));
  eq(day.jobsSnap.j1.kind, 'errand', 'C1a first PLAN: snapped as an errand');
  const job = { id: 'j1', pickups: [{ placeId: 'CAM', item: 'Valve', done: false }], deliveryPlaceId: 'EP', notes: '' };
  eq(DL.refreshSnap(day, job, places), true, 'C1b edit while the record is open: refreshed');
  eq([day.jobsSnap.j1.kind, day.jobsSnap.j1.errandPlaceId, day.jobsSnap.j1.deliveryPlaceId, day.jobsSnap.j1.pickups], ['delivery', null, 'EP', [{ placeId: 'CAM', item: 'Valve', done: false }]], 'C1c the snapshot is the job as edited');
  ok(!!day.places.EP, 'C1d the new destination is in the day\'s place list');
  DL.recordDone(day, { nowIso: isoAt(60), stopId: 'CAM', actions: [{ jobId: 'j1', kind: 'pickup', item: 'Valve' }], places });
  DL.recordDone(day, { nowIso: isoAt(120), stopId: 'EP', actions: [{ jobId: 'j1', kind: 'deliver', item: '' }], places });
  const done = Object.assign({}, job, { status: 'done', pickups: [{ placeId: 'CAM', item: 'Valve', done: true }] });
  const row = DL.summarise(day, [done], places).rows.find((r) => r.jobId === 'j1');
  eq([row.type, row.from, row.to, row.item, row.status], ['delivery', 'Camozzi', 'Eastern Press', 'Valve', 'done'], 'C1e the summary row: Valve from Camozzi to Eastern Press, done (not an errand)');
}
{
  // C2: the 9 Dec case j_mxfo6cmbv284 - pickup moved off "Jalan BK 9/3" (a place he then deleted) to Hup Sheng
  const day = DL.newDay({ date: '2026-12-09' });
  DL.recordPlan(day, planInfo([{ id: 'j2', pickups: [{ placeId: 'BK', item: 'Pump', done: false }], deliveryPlaceId: 'KL' }]));
  DL.refreshSnap(day, { id: 'j2', pickups: [{ placeId: 'SUP', item: 'Pump', done: false }], deliveryPlaceId: 'KL' }, places);
  eq(day.jobsSnap.j2.pickups, [{ placeId: 'SUP', item: 'Pump', done: false }], 'C2a the pickup now reads Hup Sheng');
  const placesAfter = Object.assign({}, places); delete placesAfter.BK;
  DL.recordDone(day, { nowIso: isoAt(60), stopId: 'SUP', actions: [{ jobId: 'j2', kind: 'pickup', item: 'Pump' }], places: placesAfter });
  const row = DL.summarise(day, [{ id: 'j2', status: 'pending', pickups: [{ placeId: 'SUP', item: 'Pump', done: true }], deliveryPlaceId: 'KL' }], placesAfter).rows.find((r) => r.jobId === 'j2');
  eq([row.from, row.to, row.status], ['Hup Sheng', 'Kumpulan Jebco', 'collected, not delivered'], 'C2b the summary row: from Hup Sheng, collected, no deleted place');
}
{
  // C3: prior-collected flags. A carried job: Valve collected YESTERDAY (done in the first snapshot), Belt open. Today he collects
  // the Belt, then edits the job's notes. The snapshot must keep Valve prior and Belt NOT prior (else collected counts 3 of 2).
  const day = DL.newDay({ date: '2026-12-09' });
  DL.recordPlan(day, planInfo([{ id: 'j3', pickups: [{ placeId: 'CAM', item: 'Valve', done: true }, { placeId: 'SUP', item: 'Belt', done: false }], deliveryPlaceId: 'EP' }]));
  DL.recordDone(day, { nowIso: isoAt(60), stopId: 'SUP', actions: [{ jobId: 'j3', kind: 'pickup', item: 'Belt' }], places });
  const live = { id: 'j3', notes: 'call first', pickups: [{ placeId: 'CAM', item: 'Valve', done: true }, { placeId: 'SUP', item: 'Belt', done: true }], deliveryPlaceId: 'EP' };
  DL.refreshSnap(day, live, places);
  eq(day.jobsSnap.j3.pickups.map((p) => p.done), [true, false], 'C3a Valve stays prior-collected, Belt (collected today) does not');
  eq(day.jobsSnap.j3.notes, 'call first', 'C3b the edit itself is in the snapshot');
  const row = DL.summarise(day, [live], places).rows.find((r) => r.jobId === 'j3');
  eq([row.collectedAll, row.withYou, row.status], [true, true, 'collected, not delivered'], 'C3c the row: all collected, with him');
  // the item text of the Belt edited after its collection: matched by place, its flag (not prior) kept
  DL.refreshSnap(day, Object.assign({}, live, { pickups: [live.pickups[0], { placeId: 'SUP', item: 'V-belt', done: true }] }), places);
  eq(day.jobsSnap.j3.pickups.map((p) => [p.item, p.done]), [['Valve', true], ['V-belt', false]], 'C3d item renamed: matched by place, still not prior');
  // a pickup moved to a new place, already collected today at the old place: matched by item, keeps "not prior"
  DL.refreshSnap(day, Object.assign({}, live, { pickups: [live.pickups[0], { placeId: 'OFF', item: 'V-belt', done: true }] }), places);
  eq(day.jobsSnap.j3.pickups.map((p) => [p.placeId, p.done]), [['CAM', true], ['OFF', false]], 'C3e place changed: matched by item, still not prior');
}
{
  // C4: a pickup added by the edit - prior only when the live job says done and nothing was collected for it today at that place
  const day = DL.newDay({ date: '2026-12-09' });
  DL.recordPlan(day, planInfo([{ id: 'j4', pickups: [{ placeId: 'CAM', item: 'Valve', done: false }], deliveryPlaceId: 'EP' }]));
  DL.refreshSnap(day, { id: 'j4', pickups: [{ placeId: 'CAM', item: 'Valve', done: false }, { placeId: 'SUP', item: 'Seal', done: true }], deliveryPlaceId: 'EP' }, places);
  eq(day.jobsSnap.j4.pickups.map((p) => p.done), [false, true], 'C4a new pickup marked done, no pickup today: prior-collected');
  DL.recordDone(day, { nowIso: isoAt(30), stopId: 'OFF', actions: [{ jobId: 'j4', kind: 'pickup', item: 'Gasket' }], places });
  DL.refreshSnap(day, { id: 'j4', pickups: [{ placeId: 'CAM', item: 'Valve', done: false }, { placeId: 'SUP', item: 'Seal', done: true }, { placeId: 'OFF', item: 'Gasket', done: true }], deliveryPlaceId: 'EP' }, places);
  eq(day.jobsSnap.j4.pickups.map((p) => p.done), [false, true, false], 'C4b new pickup collected today at the Office: not prior');
}
{
  // C5: when nothing happens
  const day = DL.newDay({ date: '2026-12-09' });
  DL.recordPlan(day, planInfo([{ id: 'j5', pickups: [{ placeId: 'CAM', item: 'Valve', done: false }], deliveryPlaceId: 'EP' }]));
  const before = JSON.stringify(day);
  eq(DL.refreshSnap(day, { id: 'j9', pickups: [{ placeId: 'SUP', item: 'X' }], deliveryPlaceId: 'EP' }, places), false, 'C5a a job not in today\'s snapshot (never planned today): untouched, snapped at the next PLAN');
  day.closed = true;
  eq(DL.refreshSnap(day, { id: 'j5', pickups: [{ placeId: 'SUP', item: 'Valve' }], deliveryPlaceId: 'EP' }, places), false, 'C5b a closed record: untouched');
  day.closed = false;
  eq([DL.refreshSnap(null, { id: 'j5' }, places), DL.refreshSnap(day, null, places)], [false, false], 'C5c no record or no job: nothing');
  eq(JSON.stringify(day), before, 'C5d the record is byte-identical after the three no-ops');
  // C6: a later PLAN still never overwrites a snapshot (first sight wins at PLAN; edits refresh it)
  DL.refreshSnap(day, { id: 'j5', pickups: [{ placeId: 'SUP', item: 'Valve', done: false }], deliveryPlaceId: 'EP' }, places);
  DL.recordPlan(day, Object.assign(planInfo([{ id: 'j5', pickups: [{ placeId: 'SUP', item: 'Valve', done: true }], deliveryPlaceId: 'EP' }]), { replan: true }));
  eq(day.jobsSnap.j5.pickups, [{ placeId: 'SUP', item: 'Valve', done: false }], 'C6 a re-PLAN keeps the edited snapshot (its done flag not taken from the live job)');
}

console.log('Part D: the day summary joins items per place and uses short place names (item 74)');
{
  const Summary = require('../summary.js');
  const OB = require('../onboard.js');
  const P = {
    HG: { name: 'Halton Group Asia Sdn Bhd & Halton Manufacturing', lat: 3.0, lng: 101.5, type: 'factory' },
    CI: { name: 'Carrier International', lat: 3.1, lng: 101.5, type: 'factory' },
    VS: { name: 'Vane shop', lat: 3.2, lng: 101.5, type: 'factory' },
    TL: { name: 'Tung Lim Press', lat: 3.3, lng: 101.5, type: 'factory' },
    UP: { name: 'Ultimate Print', lat: 3.4, lng: 101.5, type: 'factory' },
    EP: { name: 'Eastern press', lat: 3.5, lng: 101.5, type: 'factory' },
    OF: { name: 'Office (L-Tech)', lat: 3.05, lng: 101.68, type: 'office' },
    CAM: { name: 'Camozzi Automation Sdn Bhd', lat: 3.0, lng: 101.6, type: 'supplier' },
    AA: { name: 'Asian Automotive Steels Sdn Bhd', lat: 3.6, lng: 101.5, type: 'factory' },
  };
  // his 9 Dec day: the same deliveries, in the same order
  const D = [['Fire extinguisher stand', 'HG'], ['Rubber wheel chock', 'HG'], ['Safety vest & helmet', 'HG'], ['Remaining hydroseal', 'CI'], ['Rexroth cylinder', 'VS'],
    ['2pcs floodlight', 'TL'], ['Metal sheet', 'TL'], ['4pc connector', 'UP'], ['camozzi fitting', 'EP']];
  const jobs = D.map(([item, to], i) => ({ id: 'd' + i, pickups: [{ placeId: 'OF', item, done: true }], deliveryPlaceId: to, status: 'done' }));
  jobs.push({ id: 'aa1', pickups: [{ placeId: 'CAM', item: 'Valve', done: true }], deliveryPlaceId: 'AA', status: 'pending' });
  jobs.push({ id: 'aa2', pickups: [{ placeId: 'CAM', item: 'Seal', done: true }], deliveryPlaceId: 'AA', status: 'pending' });
  const day = DL.newDay({ date: '2026-12-09' });
  DL.recordPlan(day, { nowIso: isoAt(0), start: { lat: 3, lng: 101 }, departAtIso: isoAt(10), jobs: jobs.map((j) => Object.assign({}, j, { pickups: j.pickups.map((p) => Object.assign({}, p, { done: false })) })), places: P, stopOrder: [] });
  DL.recordDone(day, { nowIso: isoAt(60), stopId: 'OF', actions: D.map((x, i) => ({ jobId: 'd' + i, kind: 'pickup', item: x[0] })), places: P });
  DL.recordDone(day, { nowIso: isoAt(70), stopId: 'CAM', actions: [{ jobId: 'aa1', kind: 'pickup', item: 'Valve' }, { jobId: 'aa2', kind: 'pickup', item: 'Seal' }], places: P });
  let t = 100;
  ['HG', 'CI', 'VS', 'TL', 'UP', 'EP'].forEach((to) => { t += 40; DL.recordDone(day, { nowIso: isoAt(t), stopId: to, actions: D.map((x, i) => [x, i]).filter(([x]) => x[1] === to).map(([x, i]) => ({ jobId: 'd' + i, kind: 'deliver', item: '' })), places: P }); });
  day.endedAt = isoAt(592);
  const o = { jobs, places: P, loose: [], nowMs: T0 + 592 * 60000 };
  const text = Summary.text(day, o).split('\n');
  eq(text.slice(2, 9), ['Delivered', '• Halton Group: Fire extinguisher stand, Rubber wheel chock, Safety vest & helmet', '• Carrier International: Remaining hydroseal', '• Vane shop: Rexroth cylinder',
    '• Tung Lim: 2pcs floodlight, Metal sheet', '• Ultimate Print: 4pc connector', '• Eastern press: camozzi fitting'], 'D1 his 9 Dec Delivered: one line per customer, the customer first, short names');
  ok(text.indexOf('• Asian Automotive (tomorrow): Valve, Seal') > text.indexOf('Still with me'), 'D2 group text: Still with me joined per destination, "Asian Automotive" (tomorrow)', text);
  const scr = Summary.lines(day, o).filter((l) => l.group === 'Still with me' && l.text !== 'Still with me');
  eq(scr.map((l) => l.text), ['• Asian Automotive (tomorrow): Valve', '• Asian Automotive (tomorrow): Seal'], 'D3 screen: Still with me stays one line per item (each can be tapped)');
  ok(scr.every((l) => l.ref && l.ref.jobId), 'D4 screen: each Still with me line still carries its row');
  // a clash: two places whose first two words are the same keep their longer names
  const P2 = Object.assign({}, P, { CI2: { name: 'Carrier International Bangi', lat: 3.7, lng: 101.5 } });
  const t2 = Summary.text(day, Object.assign({}, o, { places: P2 })).split('\n');
  ok(t2.indexOf('• Carrier International: Remaining hydroseal') >= 0, 'D5 "Carrier International" (two words) stays as it is beside "Carrier International Bangi"', t2);
  const P3 = Object.assign({}, P, { HG2: { name: 'Halton Group Malaysia', lat: 3.8, lng: 101.5 } });
  const t3 = Summary.text(day, Object.assign({}, o, { places: P3 })).split('\n');
  ok(t3.indexOf('• Halton Group Asia Sdn Bhd & Halton Manufacturing: Fire extinguisher stand, Rubber wheel chock, Safety vest & helmet') >= 0, 'D6 clash with "Halton Group Malaysia": both keep the longer name', t3);
  // a collected-only line joins per supplier
  const day2 = DL.newDay({ date: '2026-12-09' });
  const cj = [{ id: 'c1', pickups: [{ placeId: 'CAM', item: 'Belt', done: true }] }, { id: 'c2', pickups: [{ placeId: 'CAM', item: 'Valve', done: true }] }];
  DL.recordPlan(day2, { nowIso: isoAt(0), start: { lat: 3, lng: 101 }, departAtIso: isoAt(10), jobs: cj, places: P, stopOrder: [] });
  DL.recordDone(day2, { nowIso: isoAt(60), stopId: 'CAM', actions: [{ jobId: 'c1', kind: 'pickup', item: 'Belt' }, { jobId: 'c2', kind: 'pickup', item: 'Valve' }], places: P });
  day2.endedAt = isoAt(120);
  const t4 = Summary.text(day2, { jobs: cj, places: P, loose: [], nowMs: T0 + 120 * 60000 }).split('\n');
  ok(t4.indexOf('• Camozzi Automation: Belt, Valve') >= 0, 'D7 Collected only: "• Camozzi Automation: Belt, Valve"', t4);
  // the CSV keeps full names
  const csv = DL.toCSV(DL.summarise(day, jobs, P));
  ok(csv.indexOf('Halton Group Asia') >= 0 && csv.indexOf('Tung Lim Press') >= 0, 'D8 the CSV keeps the full place names');
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

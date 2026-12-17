'use strict';
// Block W (8 Dec 2026), item 69: PROOF at every collect-only stop except the Office and Home (proof.js isCollectionStop), and the
// photos taken at a collection in the CSV's proof column (daylog.js collectProof on the pickup events, collectCell, proofCellFor).
// The clock is pinned (8 Dec 2026, 08:00 Malaysia time). Run: TZ=Asia/Kuala_Lumpur node test/blockw.test.js
const Proof = require('../proof.js');
const DL = require('../daylog.js');
const csv14 = (s) => DL.toCSV(s).split('\r\n').map((l) => l.replace(/,notion$/, '').replace(/,$/, '')).join('\r\n'); // the CSV before slice 2's last column (notion): these checks read the proof cell as the last one

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, { got: a, want: b });

const T0 = Date.UTC(2026, 11, 8, 0, 0); // 8 Dec 2026 08:00 MYT
Date.now = () => T0;
const isoAt = (min) => new Date(T0 + min * 60000).toISOString();

console.log('Part A: which pickups get PROOF (item 69)');
{
  const pk = { jobId: 'a', kind: 'pickup', item: 'Thermocouple sensor' }, dl = { jobId: 'b', kind: 'deliver', item: 'Pump' };
  const stop = (actions, o) => Object.assign({ placeId: 'X', actions }, o || {});
  const only = { apply: [pk], held: [] };
  eq(Proof.proofKindOf(stop([pk]), only, 'factory'), 'collect', 'A1 a pickup at a customer factory (Panelbase): collection proof');
  eq(Proof.proofKindOf(stop([pk]), only, 'supplier'), 'collect', 'A2 a pickup at a supplier: collection proof, as before');
  eq(Proof.proofKindOf(stop([pk]), only, 'other'), 'collect', 'A3 a pickup at a place typed Other (e.g. SF Balakong): collection proof');
  eq(Proof.proofKindOf(stop([pk]), only, ''), 'collect', 'A4 a pickup at a place with no type: collection proof');
  eq(Proof.proofKindOf(stop([pk]), only, 'office'), null, 'A5 a pickup at the Office: plain DONE');
  eq(Proof.proofKindOf(stop([pk]), only, 'home'), null, 'A6 a pickup at Home: plain DONE');
  eq(Proof.proofKindOf(stop([pk, dl]), { apply: [pk, dl], held: [] }, 'factory'), 'deliver', 'A7 a factory stop that collects and delivers keeps the delivery proof only');
  eq(Proof.proofKindOf(stop([pk, dl]), { apply: [pk], held: [dl] }, 'factory'), null, 'A8 a delivery action held at a factory: no collection proof');
  eq(Proof.proofKindOf(stop([pk], { fuel: true }), only, 'factory'), null, 'A9 the fuel stop: none');
  eq(Proof.proofKindOf(stop([{ jobId: 'e', kind: 'errand' }]), { apply: [{ jobId: 'e', kind: 'errand' }], held: [] }, 'factory'), null, 'A10 an errand at a factory: none');
  eq(Proof.proofKindOf(stop([pk]), { apply: [], held: [] }, 'factory'), null, 'A11 nothing left to collect: none');
}

const places = {
  O: { id: 'O', name: 'Office (L-Tech)', type: 'office' },
  PB: { id: 'PB', name: 'Panelbase System Industries Sdn Bhd', type: 'factory' },
  HS: { id: 'HS', name: 'Hup Sheng Hardware Trading Co', type: 'supplier' },
  AA: { id: 'AA', name: 'Asian Automotive Steels', type: 'factory' },
  EP: { id: 'EP', name: 'EPOWER ELECTRICAL', type: 'supplier' },
};
const job = (id, o) => Object.assign({ id, pickups: [], deliveryPlaceId: null, errandPlaceId: null, inHandItem: '', notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', createdAt: id }, o);
const sum = (n, d) => ({ id: 'pf_' + n + '_' + d, photos: n + d, itemPhotos: n, doPhotos: d, noPhotoReason: '', receiver: '' });

console.log('Part B: the day log keeps a collection proof on its pickups, never as a delivery proof');
const jobs = [
  job('PB', { pickups: [{ placeId: 'PB', item: 'Thermocouple sensor', done: true }] }), // collect only, photos
  job('HS', { pickups: [{ placeId: 'HS', item: 'Hcp pump', done: true }], deliveryPlaceId: 'AA' }), // collect + deliver, photos at both
  job('EP', { pickups: [{ placeId: 'EP', item: '', done: true }] }), // collect only, No photo (no proof record)
  job('OF', { pickups: [{ placeId: 'O', item: 'Festo cylinder', done: true }], deliveryPlaceId: 'AA' }), // from the Office: no collection proof
  job('CR', { pickups: [{ placeId: 'HS', item: 'Seal kit', done: true }], deliveryPlaceId: 'AA' }), // collected with photos, not delivered (carried)
];
const days = {};
const day = DL.recordFor(days, '2026-12-08', 'Calvin');
DL.recordPlan(day, { nowIso: isoAt(0), departAtIso: isoAt(0), start: places.O, jobs, places, stopOrder: ['O', 'HS', 'PB', 'EP', 'AA'] });
DL.recordDone(day, { nowIso: isoAt(30), stopId: 'O', actions: [{ jobId: 'OF', kind: 'pickup', item: 'Festo cylinder' }], places }); // Office: plain DONE, no proof
const evHS = DL.recordDone(day, { nowIso: isoAt(60), stopId: 'HS', actions: [{ jobId: 'HS', kind: 'pickup', item: 'Hcp pump' }, { jobId: 'CR', kind: 'pickup', item: 'Seal kit' }], places,
  proof: sum(1, 1), proofJobIds: ['HS', 'CR'], proofKind: 'collect' });
DL.recordDone(day, { nowIso: isoAt(90), stopId: 'PB', actions: [{ jobId: 'PB', kind: 'pickup', item: 'Thermocouple sensor' }], places, proof: sum(1, 0), proofJobIds: ['PB'], proofKind: 'collect' });
DL.recordDone(day, { nowIso: isoAt(120), stopId: 'EP', actions: [{ jobId: 'EP', kind: 'pickup', item: '' }], places }); // No photo at a collection: no proof
const evAA = DL.recordDone(day, { nowIso: isoAt(150), stopId: 'AA', actions: [{ jobId: 'HS', kind: 'deliver', item: 'Hcp pump' }, { jobId: 'OF', kind: 'deliver', item: 'Festo cylinder' }], places,
  proof: Object.assign(sum(1, 6), { receiver: 'Niza' }), proofJobIds: ['HS', 'OF'], proofKind: 'deliver' });
{
  ok(evHS.every((e) => e.collectProofId === 'pf_1_1' && e.collectProof && e.collectProof.doPhotos === 1), 'B1 both pickups at Hup Sheng carry the collection proof as collectProof', evHS);
  ok(evHS.every((e) => !e.proof && !e.proofId), 'B2 ...and never as proof / proofId');
  ok(evAA.every((e) => e.proofId === 'pf_1_6' && !e.collectProof), 'B3 the deliveries carry the delivery proof as before');
  const old = DL.recordDone(DL.recordFor({}, '2026-12-09', 'Calvin'), { nowIso: isoAt(10), stopId: 'AA', actions: [{ jobId: 'X', kind: 'deliver', item: 'x' }, { jobId: 'Y', kind: 'pickup', item: 'y' }], places, proof: sum(2, 0) });
  ok(old[0].proofId === 'pf_2_0' && !old[1].proof && !old[1].collectProof, 'B4 no proofKind (an older caller): a delivery proof, as before');
  const wrong = DL.recordDone(DL.recordFor({}, '2026-12-10', 'Calvin'), { nowIso: isoAt(10), stopId: 'HS', actions: [{ jobId: 'Z', kind: 'pickup', item: 'z' }], places, proof: sum(1, 0), proofJobIds: ['Q'], proofKind: 'collect' });
  ok(!wrong[0].collectProof, 'B5 a pickup the proof does not cover: nothing attached');
}

console.log('Part C: the CSV proof column');
{
  const s = DL.summarise(day, jobs, places);
  const lines = csv14(s).trim().split('\r\n');
  eq(lines[0], 'date,driver,type,item,from,to,collected time,done time,status,reason,urgent,late,receiver,proof', 'C0 header unchanged (14 columns)');
  const line = (id) => lines[1 + DL.csvRows(s).findIndex((r) => r.jobId === id)];
  eq(line('PB'), '08 Dec 2026,Calvin,collect,Thermocouple sensor,Panelbase System Industries,,09:30,09:30,done,,no,no,,"1 item photo, 0 invoice photos"', 'C1 collect-only with an item photo');
  eq(line('HS'), '08 Dec 2026,Calvin,delivery,Hcp pump,Hup Sheng Hardware Trading Co,Asian Automotive Steels,09:00,10:30,done,,no,no,Niza,"1 item photo, 6 DO photos · at pickup: 1 item photo, 1 invoice photo"', 'C2 collect + deliver: delivery cell, then the pickup\'s photos');
  eq(line('OF'), '08 Dec 2026,Calvin,delivery,Festo cylinder,Office (L-Tech),Asian Automotive Steels,08:30,10:30,done,,no,no,Niza,"1 item photo, 6 DO photos"', 'C3 from the Office: exactly as before');
  eq(line('EP'), '08 Dec 2026,Calvin,collect,(item),EPOWER ELECTRICAL,,10:00,10:00,done,,no,no,,', 'C4 collect-only with No photo: empty, as before');
  ok(line('CR').endsWith(',"at pickup: 1 item photo, 1 invoice photo"'), 'C5 collected, not delivered: the pickup\'s photos alone', line('CR'));
  eq(DL.collectCell([sum(2, 0), sum(1, 3)]), '3 item photos, 3 invoice photos', 'C6 two pickups with photos are added up');
  eq(DL.collectCell([{ id: 'x', photos: 0, itemPhotos: 0, doPhotos: 0 }]), '', 'C7 a summary with no photos counts as none');
  eq(DL.collectCell([{ id: 'x', photos: 2 }]), '2 item photos, 0 invoice photos', 'C8 an old summary ({photos} only) counts every photo as item');
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

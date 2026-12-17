'use strict';
// Block AA (10 Dec 2026), item 78: at a stop that delivers AND has a pickup to collect (place type not office / home) the proof sheet
// has a "Delivered" section above a "Collected" one; one proof record carries both (proof.collect = {items, jobIds, counts}; each
// Collected photo has part 'collect'). The caption is two lines, a line dropping when its section has no photo; the share order is
// delivered item, delivered DO, collected item, collected invoice / DO; the step-2 title is "Step 2 of 2 - send the rest"; the
// Collected photos go on the pickup events as collectProof (block W's CSV cell "at pickup: ..."); an empty Collected section leaves
// no collection record. The clock is pinned (10 Dec 2026, 08:00 Malaysia time). Run: TZ=Asia/Kuala_Lumpur node test/blockaa.test.js
const Proof = require('../proof.js');
const DL = require('../daylog.js');
const csv14 = (s) => DL.toCSV(s).split('\r\n').map((l) => l.replace(/,notion$/, '').replace(/,$/, '')).join('\r\n'); // the CSV before slice 2's last column (notion): these checks read the proof cell as the last one
const Notify = require('../notify.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, { got: a, want: b });

const T0 = Date.UTC(2026, 11, 10, 0, 0); // 10 Dec 2026 08:00 MYT
Date.now = () => T0;
const isoAt = (min) => new Date(T0 + min * 60000).toISOString();

console.log('Part A: which stops are combined (Proof.combinedPickups)');
{
  const dl = { jobId: 'G', kind: 'deliver', item: 'Gas spring' }, pk = { jobId: 'L', kind: 'pickup', item: '2 lights' };
  const stop = (actions, o) => Object.assign({ placeId: 'TL', actions }, o || {});
  eq(Proof.combinedPickups(stop([dl, pk]), { apply: [dl, pk], held: [] }, 'factory'), [pk], 'A1 Tung Lim (customer factory): deliver + collect -> combined, the pickup listed');
  eq(Proof.combinedPickups(stop([dl, pk]), { apply: [dl, pk], held: [] }, 'supplier'), [pk], 'A2 a supplier that also receives a delivery: combined');
  eq(Proof.combinedPickups(stop([dl, pk]), { apply: [dl, pk], held: [] }, 'other'), [pk], 'A3 a place typed Other: combined');
  eq(Proof.combinedPickups(stop([dl, pk]), { apply: [dl, pk], held: [] }, 'office'), [], 'A4 the Office: not combined (delivery sheet as before)');
  eq(Proof.combinedPickups(stop([dl, pk]), { apply: [dl, pk], held: [] }, 'home'), [], 'A5 Home: not combined');
  eq(Proof.combinedPickups(stop([dl]), { apply: [dl], held: [] }, 'factory'), [], 'A6 delivery only: not combined');
  eq(Proof.combinedPickups(stop([pk]), { apply: [pk], held: [] }, 'factory'), [], 'A7 collect only: not combined (the collection proof, block W)');
  eq(Proof.combinedPickups(stop([dl, pk]), { apply: [pk], held: [dl] }, 'factory'), [], 'A8 the delivery held (item not collected yet): not combined');
  eq(Proof.combinedPickups(stop([dl, pk], { fuel: true }), { apply: [dl, pk], held: [] }, 'factory'), [], 'A9 the fuel stop: never');
  eq(Proof.proofKindOf(stop([dl, pk]), { apply: [dl, pk], held: [] }, 'factory'), 'deliver', 'A10 a combined stop still takes the delivery proof kind (PROOF, as before)');
}

const comb = (o) => Object.assign({ id: 'pfTL', state: 'done', placeName: 'Tung Lim Press', items: ['Gas spring'], jobIds: ['G'],
  collect: { items: ['2 lights'], jobIds: ['L'], counts: { item: 1, do: 1 } }, counts: { item: 1, do: 0 }, photoIds: ['d1', 'c1', 'c2'] }, o || {});

console.log('Part B: the caption');
{
  eq(Proof.caption(comb()), 'Delivered: Tung Lim Press, Gas spring\nCollected: Tung Lim Press, 2 lights', 'B1 both sections with photos: two lines, Delivered first');
  eq(Proof.caption(comb({ collect: { items: ['2 lights'], jobIds: ['L'], counts: { item: 0, do: 0 } } })), 'Delivered: Tung Lim Press, Gas spring', 'B2 nothing photographed under Collected: the Collected line drops');
  eq(Proof.caption(comb({ counts: { item: 0, do: 0 }, noPhotoReason: 'Photos not allowed' })), 'Collected: Tung Lim Press, 2 lights', 'B3 No photo at the delivery, collected photos kept: the Collected line only');
  eq(Proof.caption(comb({ counts: undefined, collect: { items: ['2 lights', 'Bracket'], jobIds: ['L', 'B'] } })), 'Delivered: Tung Lim Press, Gas spring\nCollected: Tung Lim Press, 2 lights, Bracket', 'B4 a draft (no counts yet): both lines; two collected items joined with ", "');
  eq(Proof.caption(comb({ counts: { item: 0, do: 0 }, collect: { items: ['2 lights'], jobIds: ['L'], counts: { item: 0, do: 0 } } })), 'Delivered: Tung Lim Press, Gas spring', 'B5 both empty (No photo, nothing collected photographed): the Delivered line, as a delivery');
  eq(Proof.caption({ placeName: 'Carrier International', items: ['Fuse'], counts: { item: 1, do: 1 } }), 'Delivered: Carrier International, Fuse', 'B6 a delivery-only proof: one line, unchanged');
  eq(Proof.caption({ kind: 'collect', placeName: 'Sin Hai Cheong', items: ['Bearing'], counts: { item: 1, do: 0 } }), 'Collected: Sin Hai Cheong, Bearing', 'B7 a collection proof: one line, unchanged');
  eq(Proof.caption(comb({ kind: 'collect' })), 'Collected: Tung Lim Press, Gas spring', 'B8 a collection proof is never combined (isCombined false)');
}

console.log('Part C: share order and file names');
{
  const ph = (id, kind, t, part) => Object.assign({ id, kind, takenAt: T0 + t * 1000 }, part ? { part } : {});
  // taken in this order: collected invoice, delivered DO, collected item, delivered item
  const photos = [ph('c2', 'do', 1, 'collect'), ph('d2', 'do', 2), ph('c1', 'item', 3, 'collect'), ph('d1', 'item', 4)];
  const p = comb({ doneAt: isoAt(0), photoIds: ['c2', 'd2', 'c1', 'd1'], counts: { item: 1, do: 1 } });
  const list = Proof.shareList(p, photos);
  eq(list.map((x) => x.photo.id), ['d1', 'd2', 'c1', 'c2'], 'C1 delivered item, delivered DO, collected item, collected invoice / DO (whatever the capture order)');
  eq(list.map((x) => x.name), ['2026-12-10_tung-lim-press_item_1.jpg', '2026-12-10_tung-lim-press_DO_1.jpg', '2026-12-10_tung-lim-press_item_2.jpg', '2026-12-10_tung-lim-press_DO_2.jpg'], 'C2 n counts per kind across both sections: no two names alike');
  eq(Proof.shareFiles(p, photos).map((x) => x.name.slice(0, 3)), ['01_', '02_', '03_', '04_'], 'C3 shareFiles numbers them 01_..04_ in that order');
  const st1 = Proof.sendStep(4, true, 0), st2 = Proof.sendStep(4, true, 1);
  ok(st1.from === 0 && st1.to === 1 && st1.text && st2.from === 1 && st2.to === 4 && !st2.text, 'C4 two steps: the delivered item photo + caption, then the other 3 with no text', { st1, st2 });
  const two = [ph('a', 'item', 2), ph('b', 'do', 1), ph('c', 'item', 3)];
  eq(Proof.shareList({ photoIds: ['a', 'b', 'c'] }, two).map((x) => x.photo.id + x.n), ['a1', 'c2', 'b1'], 'C5 a delivery-only proof: item photos then DO photos, as before');
  eq(Proof.partOf({ part: 'collect' }), 'collect', 'C6 partOf: part "collect"');
  eq(Proof.partOf({}), 'deliver', 'C7 partOf: no part = Delivered');
  eq(Proof.countParts(photos), { deliver: { item: 1, do: 1 }, collect: { item: 1, do: 1 } }, 'C8 countParts per section and kind');
}

console.log('Part D: step-2 title, the notification rule, summaries, Add photos');
{
  eq(Proof.step2Title(comb()), 'Step 2 of 2 - send the rest', 'D1 combined stop: "Step 2 of 2 - send the rest"');
  eq(Proof.step2Title(comb({ collect: { items: ['2 lights'], jobIds: ['L'], counts: { item: 0, do: 0 } } })), 'Step 2 of 2 - send the rest', 'D2 combined stop with nothing collected photographed: the same title (the stop is combined)');
  eq(Proof.step2Title({ placeName: 'Carrier', counts: { item: 1, do: 1 } }), 'Step 2 of 2 - send the DO photos', 'D3 delivery-only stop: "Step 2 of 2 - send the DO photos", unchanged');
  ok(Notify.isTwoStep(comb(), true), 'D4 "Send the rest" notification: delivered item + collected invoice counts as item AND DO');
  ok(!Notify.isTwoStep(comb({ collect: { items: [], jobIds: [], counts: { item: 1, do: 0 } } }), true), 'D5 delivered item + collected item only: no DO anywhere, no notification (as a delivery with item photos only)');
  ok(Notify.isTwoStep({ counts: { item: 1, do: 1 } }, true) && !Notify.isTwoStep({ counts: { item: 2, do: 0 } }, true), 'D6 a delivery-only proof: the rule unchanged');
  eq(Proof.summaryOf(comb()), { id: 'pfTL', photos: 1, itemPhotos: 1, doPhotos: 0, noPhotoReason: '', receiver: '' }, 'D7 summaryOf a combined proof: the Delivered section only (1 photo, not 3)');
  eq(Proof.collectSummaryOf(comb()), { id: 'pfTL', photos: 2, itemPhotos: 1, doPhotos: 1, noPhotoReason: '', receiver: '' }, 'D8 collectSummaryOf: the Collected section as a collection summary');
  eq(Proof.collectSummaryOf(comb({ collect: { items: ['2 lights'], jobIds: ['L'], counts: { item: 0, do: 0 } } })), null, 'D9 an empty Collected section: no collection record');
  eq(Proof.collectSummaryOf({ placeName: 'Carrier', counts: { item: 1, do: 0 } }), null, 'D10 a delivery-only proof: null');
  eq(Proof.summaryOf({ id: 'x', photoIds: ['a', 'b'], counts: { item: 1, do: 1 } }).photos, 2, 'D11 summaryOf a delivery-only proof: every photo, as before');
  const base = comb({ sentAt: isoAt(5), photoIds: ['d1'], counts: { item: 1, do: 0 }, collect: { items: ['2 lights'], jobIds: ['L'], counts: { item: 0, do: 0 } } });
  const rec = Proof.addPhotos(base, [{ id: 'd1', kind: 'item' }], [{ id: 'c1', kind: 'item', part: 'collect' }, { id: 'c2', kind: 'do', part: 'collect' }]);
  ok(rec.counts.item === 1 && rec.counts.do === 0 && rec.collect.counts.item === 1 && rec.collect.counts.do === 1 && rec.collect.items[0] === '2 lights', 'D12 Add photos under Collected: each section counts its own photos', rec);
  eq(rec.extraIds, ['c1', 'c2'], 'D13 ...sent already: the new photos wait in extraIds (sent alone, no caption)');
  eq(Proof.caption(rec), 'Delivered: Tung Lim Press, Gas spring\nCollected: Tung Lim Press, 2 lights', 'D14 ...and the caption gains its Collected line');
  ok(base.collect.counts.item === 0, 'D15 addPhotos never changes the record it was given');
}

console.log('Part E: the day log and the CSV');
const places = {
  O: { id: 'O', name: 'Office (L-Tech)', type: 'office' },
  TL: { id: 'TL', name: 'Tung Lim Press Sdn Bhd', type: 'factory' },
  GS: { id: 'GS', name: 'Gas Spring Manufacturer', type: 'supplier' },
  EP: { id: 'EP', name: 'Eastern Press Sdn Bhd', type: 'factory' },
  HT: { id: 'HT', name: 'Halton Asia', type: 'factory' },
};
const job = (id, o) => Object.assign({ id, pickups: [], deliveryPlaceId: null, errandPlaceId: null, inHandItem: '', notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', createdAt: id }, o);
const jobs = [
  job('G', { pickups: [{ placeId: 'GS', item: 'Gas spring', done: true }], deliveryPlaceId: 'TL' }), // delivered at Tung Lim
  job('L', { pickups: [{ placeId: 'TL', item: '2 lights', done: true }] }), // collected at Tung Lim, just collect
  job('B', { pickups: [{ placeId: 'TL', item: 'Bracket', done: true }], deliveryPlaceId: 'EP' }), // collected at Tung Lim, delivered at Eastern Press
  job('S', { inHandItem: 'Shaft', deliveryPlaceId: 'HT' }), // delivered at Halton
  job('F', { pickups: [{ placeId: 'HT', item: 'Filter', done: true }] }), // collected at Halton, nothing photographed under Collected
];
const days = {};
const day = DL.recordFor(days, '2026-12-10', 'Calvin');
DL.recordPlan(day, { nowIso: isoAt(0), departAtIso: isoAt(0), start: places.O, jobs, places, stopOrder: ['GS', 'TL', 'HT', 'EP'] });
DL.recordDone(day, { nowIso: isoAt(30), stopId: 'GS', actions: [{ jobId: 'G', kind: 'pickup', item: 'Gas spring' }], places });
const pTL = comb({ id: 'pfTL', items: ['Gas spring'], jobIds: ['G'], collect: { items: ['2 lights', 'Bracket'], jobIds: ['L', 'B'], counts: { item: 1, do: 1 } }, counts: { item: 1, do: 0 }, receiver: 'Ah Seng' });
const evTL = DL.recordDone(day, { nowIso: isoAt(60), stopId: 'TL', places, proofKind: 'deliver', proof: Proof.summaryOf(pTL), proofJobIds: pTL.jobIds,
  collectProof: Proof.collectSummaryOf(pTL), collectJobIds: pTL.collect.jobIds,
  actions: [{ jobId: 'G', kind: 'deliver', item: 'Gas spring' }, { jobId: 'L', kind: 'pickup', item: '2 lights' }, { jobId: 'B', kind: 'pickup', item: 'Bracket' }] });
const pHT = comb({ id: 'pfHT', placeName: 'Halton Asia', items: ['Shaft'], jobIds: ['S'], collect: { items: ['Filter'], jobIds: ['F'], counts: { item: 0, do: 0 } }, counts: { item: 1, do: 1 } });
const evHT = DL.recordDone(day, { nowIso: isoAt(90), stopId: 'HT', places, proofKind: 'deliver', proof: Proof.summaryOf(pHT), proofJobIds: pHT.jobIds,
  collectProof: Proof.collectSummaryOf(pHT), collectJobIds: pHT.collect.jobIds,
  actions: [{ jobId: 'S', kind: 'deliver', item: 'Shaft' }, { jobId: 'F', kind: 'pickup', item: 'Filter' }] });
DL.recordDone(day, { nowIso: isoAt(120), stopId: 'EP', places, proofKind: 'deliver', proof: { id: 'pfEP', photos: 1, itemPhotos: 1, doPhotos: 0, noPhotoReason: '', receiver: '' }, proofJobIds: ['B'],
  actions: [{ jobId: 'B', kind: 'deliver', item: 'Bracket' }] });
{
  const g = evTL.find((e) => e.jobId === 'G'), l = evTL.find((e) => e.jobId === 'L'), b = evTL.find((e) => e.jobId === 'B');
  ok(g.proofId === 'pfTL' && g.proof.photos === 1 && !g.collectProof, 'E1 the delivery at Tung Lim carries the Delivered section (1 photo) as its proof');
  ok(l.collectProofId === 'pfTL' && l.collectProof.photos === 2 && l.collectProof.doPhotos === 1 && !l.proof && b.collectProofId === 'pfTL', 'E2 both pickups at Tung Lim carry the Collected section as collectProof, never as proof', { l, b });
  const f = evHT.find((e) => e.jobId === 'F');
  ok(!f.collectProof && !f.collectProofId && evHT.find((e) => e.jobId === 'S').proofId === 'pfHT', 'E3 Halton: nothing photographed under Collected -> no collection record on the pickup', f);
  const noCover = DL.recordDone(DL.recordFor({}, '2026-12-11', 'Calvin'), { nowIso: isoAt(10), stopId: 'TL', places, proof: Proof.summaryOf(pTL), proofJobIds: ['G'], collectProof: Proof.collectSummaryOf(pTL), collectJobIds: ['L'],
    actions: [{ jobId: 'Z', kind: 'pickup', item: 'z' }] });
  ok(!noCover[0].collectProof, 'E4 a pickup the Collected section does not cover: nothing attached');
  const s = DL.summarise(day, jobs, places);
  const lines = csv14(s).trim().split('\r\n');
  eq(lines[0], 'date,driver,type,item,from,to,collected time,done time,status,reason,urgent,late,receiver,proof', 'E5 CSV header unchanged (14 columns)');
  const rows = DL.csvRows(s);
  const cell = (id) => { const ln = lines[1 + rows.findIndex((r) => r.jobId === id)]; return ln ? ln.split(',').slice(13).join(',').replace(/^"|"$/g, '') : null; }; // the proof cell (the last column, quoted when it holds a comma)
  eq(cell('G'), '1 item photo, 0 DO photos', 'E6 Gas spring (delivered at Tung Lim): its own cell, the Delivered section only');
  eq(cell('L'), '1 item photo, 1 invoice photo', 'E7 2 lights (collected at Tung Lim, just collect): the Collected section');
  eq(cell('B'), '1 item photo, 0 DO photos · at pickup: 1 item photo, 1 invoice photo', 'E8 Bracket (collected at Tung Lim, delivered at Eastern Press): "· at pickup: ..." as block W');
  eq(cell('S'), '1 item photo, 1 DO photo', 'E9 Shaft (delivered at Halton)');
  eq(cell('F'), '', 'E10 Filter (collected at Halton, nothing photographed under Collected): empty cell');
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

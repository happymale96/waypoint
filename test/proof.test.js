'use strict';
// Proof of delivery (proof.js, pure parts): isProofStop over OnBoard.doneSplit, caption, stampLines, expired, fileName, and the
// day log / CSV columns "receiver" and "proof". The clock is pinned (26 Nov 2026 14:32 Malaysia time).
// Run: TZ=Asia/Kuala_Lumpur node test/proof.test.js
const Proof = require('../proof.js');
const OnBoard = require('../onboard.js');
const DL = require('../daylog.js');
const csv14 = (s) => DL.toCSV(s).split('\r\n').map((l) => l.replace(/,notion$/, '').replace(/,$/, '')).join('\r\n'); // the CSV before slice 2's last column (notion): these checks read the proof cell as the last one

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, { got: a, want: b });

const T0 = Date.UTC(2026, 10, 26, 6, 32); // 26 Nov 2026 14:32 MYT
Date.now = () => T0; // pinned
const DAY = 86400000;
const job = (id, o) => Object.assign({ id, pickups: [], deliveryPlaceId: null, errandPlaceId: null, inHandItem: '', notes: '', urgent: false, status: 'pending' }, o);
const nameOf = (id) => ({ S: 'Supplier One', C: 'Beta Customer', X: 'Xtra Parts' })[id] || id;

console.log('isProofStop');
{
  // one pickup (for another job) and one delivery whose item is collected
  const jobs = [job('J1', { pickups: [{ placeId: 'S', item: 'Gasket', done: true }], deliveryPlaceId: 'C' }),
    job('J2', { pickups: [{ placeId: 'C', item: 'Pump', done: false }], deliveryPlaceId: 'S' })];
  const stop = { placeId: 'C', actions: [{ jobId: 'J2', kind: 'pickup', item: 'Pump' }, { jobId: 'J1', kind: 'deliver', item: 'Gasket' }] };
  const split = OnBoard.doneSplit(stop, jobs, nameOf);
  ok(Proof.isProofStop(stop, split), 'a stop with one pickup and one collected delivery is a proof stop');
  eq(Proof.proofDeliveries(split).map((a) => a.jobId), ['J1'], 'the proof covers the delivery only (not the pickup)');
}
{
  const jobs = [job('J1', { pickups: [{ placeId: 'X', item: 'Seal', done: false }], deliveryPlaceId: 'C' })];
  const stop = { placeId: 'C', actions: [{ jobId: 'J1', kind: 'deliver', item: 'Seal' }] };
  ok(!Proof.isProofStop(stop, OnBoard.doneSplit(stop, jobs, nameOf)), 'a stop whose only delivery is uncollected is not');
}
{
  // a collected delivery and one doneSplit leaves open: proof stop, the open one is not in the proof
  const jobs = [job('J1', { pickups: [{ placeId: 'S', item: 'Gasket', done: true }], deliveryPlaceId: 'C' }),
    job('J3', { pickups: [{ placeId: 'X', item: 'Seal', done: false }], deliveryPlaceId: 'C' })];
  const stop = { placeId: 'C', actions: [{ jobId: 'J1', kind: 'deliver', item: 'Gasket' }, { jobId: 'J3', kind: 'deliver', item: 'Seal' }] };
  const split = OnBoard.doneSplit(stop, jobs, nameOf);
  ok(Proof.isProofStop(stop, split), 'collected + uncollected delivery: a proof stop');
  eq(Proof.proofDeliveries(split).map((a) => a.jobId), ['J1'], 'the delivery doneSplit leaves open is not in the proof');
}
{
  const jobs = [job('J4', { pickups: [{ placeId: 'S', item: 'Box', done: false }] }), job('E1', { errandPlaceId: 'S', notes: 'Pay bill' })];
  const pick = { placeId: 'S', actions: [{ jobId: 'J4', kind: 'pickup', item: 'Box' }] };
  ok(!Proof.isProofStop(pick, OnBoard.doneSplit(pick, jobs, nameOf)), 'a pickup / just-collect stop is not');
  const er = { placeId: 'S', actions: [{ jobId: 'E1', kind: 'errand', item: 'Pay bill' }] };
  ok(!Proof.isProofStop(er, OnBoard.doneSplit(er, jobs, nameOf)), 'an errand stop is not');
  const fuel = { placeId: 'F', fuel: true, actions: [] };
  ok(!Proof.isProofStop(fuel, { apply: [{ kind: 'deliver', jobId: 'x' }], held: [] }), 'a fuel stop is never one');
  ok(!Proof.isProofStop({ placeId: 'H', end: true, actions: [] }, { apply: [], held: [] }) && !Proof.isProofStop(null, null), 'the end point / nothing is not');
  const inHand = [job('H1', { inHandItem: 'Spare fuse', deliveryPlaceId: 'C' })];
  const ih = { placeId: 'C', actions: [{ jobId: 'H1', kind: 'deliver', item: '' }] };
  ok(Proof.isProofStop(ih, OnBoard.doneSplit(ih, inHand, nameOf)), 'an in-hand delivery (the item is with the driver) is a proof stop');
}

console.log('caption');
const base = { id: 'pf1', state: 'done', placeName: 'Beta Customer', address: 'Lot 5, Jalan Kebun', doneAt: new Date(T0).toISOString(), items: ['Gasket'], receiver: '', noPhotoReason: '', photoIds: ['a'], gps: null };
// Part 3 (29 Nov 2026): exactly one line, "Delivered: <customer>, <item>"; several items joined with ", "
eq(Proof.caption(base), 'Delivered: Beta Customer, Gasket', 'caption: one line');
eq(Proof.caption(Object.assign({}, base, { receiver: 'Encik Ali' })), 'Delivered: Beta Customer, Gasket', 'the receiver is not in the caption');
eq(Proof.caption(Object.assign({}, base, { items: ['Gasket', 'Pump motor'] })), 'Delivered: Beta Customer, Gasket, Pump motor', 'two items joined with ", "');
eq(Proof.caption(Object.assign({}, base, { photoIds: [], noPhotoReason: 'Left at guard house', doneAt: new Date(Date.UTC(2026, 10, 26, 1, 5)).toISOString() })),
  'Delivered: Beta Customer, Gasket', 'a no-photo proof: the same one line');
ok(!/[\u{1F300}-\u{1FAFF}☀-➿]/u.test(Proof.caption(Object.assign({}, base, { receiver: 'Ali' }))), 'caption: no emoji');
ok(Proof.caption(Object.assign({}, base, { items: ['A\nB', '  C  '] })).indexOf('\n') < 0, 'never more than one line (line breaks in an item are spaces)');
eq(Proof.caption(Object.assign({}, base, { items: [] })), 'Delivered: Beta Customer', 'no item: the customer only');

console.log('galleryName (Part 5)');
eq(Proof.galleryName(base, 'item', 1, T0), 'Waypoint_20261126_1432_Beta-Customer_item1.jpg', 'item photo 1, Malaysia time');
eq(Proof.galleryName(Object.assign({}, base, { placeName: 'Café Ölmez Sdn. Bhd.' }), 'do', 2, Date.UTC(2026, 10, 25, 16, 10)), 'Waypoint_20261126_0010_Cafe-Olmez-Sdn-Bhd_DO2.jpg', 'DO photo 2: accents and punctuation folded, Malaysia date');

console.log('stampLines');
{
  const gps = { lat: 3.123454, lon: 101.543206, acc: 12.4, at: T0 - 60000 };
  const p = Object.assign({}, base, { receiver: 'Encik Ali', gps });
  eq(Proof.stampLines(p, { takenAt: T0, gps }), ['Beta Customer', 'Lot 5, Jalan Kebun', '26 Nov 2026 2:32 pm', 'Received by: Encik Ali', 'Gasket'], 'all lines, in order (road note 101: no GPS line)');
  eq(Proof.stampLines(Object.assign({}, base, { address: '' }), { takenAt: T0, gps: null }), ['Beta Customer', '26 Nov 2026 2:32 pm', 'Gasket'], 'no address, no fix, no receiver');
  eq(Proof.stampLines(p, { takenAt: T0, gps: Object.assign({}, gps, { at: T0 - 121000 }) }).some((t) => /GPS/.test(t)), false, 'road note 101: an old fix draws no GPS line');
  eq(Proof.stampLines(p, { takenAt: T0, gps: Object.assign({}, gps, { at: T0 - 120000 }) }).some((t) => /GPS/.test(t)), false, 'road note 101: a fresh fix draws no GPS line either');
  eq(Proof.stampLines({ placeName: 'Alpha Supplies', address: 'Lot 9', items: ['Belt', 'Ball'], receiver: '' }, { takenAt: T0, gps }), ['Alpha Supplies', 'Lot 9', '26 Nov 2026 2:32 pm', 'Belt, Ball'], 'road note 101: a collection stamp (place, address, date and time, items)');
  const long = Proof.stampLines(Object.assign({}, base, { items: ['Whole sample set with mech seal', 'Compressor assembly', 'Gasket kit'] }), { takenAt: T0, gps: null }).pop();
  ok(long.length === 60 && long.endsWith('…') && long.startsWith('Whole sample set with mech seal, Compressor'), 'items joined by ", " and cut to 60 characters', long);
}

console.log('expired');
{
  const at = (d) => ({ id: 'd' + d, doneAt: new Date(T0 - d * DAY).toISOString() });
  eq(Proof.expired([at(729), at(730), at(731), { id: 'draft', doneAt: null }], T0), ['d731'], '729 and 730 days kept, 731 expired, a draft never');
}

console.log('fileName');
eq(Proof.fileName(base, 1, 'item'), '2026-11-26_beta-customer_item_1.jpg', 'item: date + slug + item + n');
eq(Proof.fileName(base, 2, 'do'), '2026-11-26_beta-customer_DO_2.jpg', 'DO: date + slug + DO + n');
eq(Proof.fileName(base, 1), '2026-11-26_beta-customer_item_1.jpg', 'no kind given: item');
eq(Proof.fileName(Object.assign({}, base, { placeName: 'Pacific Klang Oil Seals Sdn. Bhd. (Klang)' }), 3, 'item'), '2026-11-26_pacific-klang-oil-seals-sdn-bhd-klang_item_3.jpg', 'punctuation and spaces become single dashes');
eq(Proof.fileName(Object.assign({}, base, { placeName: '  Café & Co.  ' }), 2, 'do'), '2026-11-26_cafe-co_DO_2.jpg', 'accents dropped, trimmed');
eq(Proof.fileName(Object.assign({}, base, { placeName: '***', doneAt: new Date(Date.UTC(2026, 10, 25, 17, 0)).toISOString() }), 1, 'item'), '2026-11-26_place_item_1.jpg', 'empty slug -> "place"; Malaysia date');

console.log('two kinds: share order, old photos, counts');
{
  // taken in mixed order: DO, item, DO, item, item (ids listed in a different order than taken, to show capture time wins)
  const ph = (id, kind, s) => ({ id, kind, takenAt: T0 + s * 1000 });
  const phs = [ph('d1', 'do', 1), ph('i1', 'item', 2), ph('d2', 'do', 3), ph('i2', 'item', 4), ph('i3', 'item', 5)];
  const p = Object.assign({}, base, { photoIds: ['i3', 'd2', 'i1', 'd1', 'i2'] });
  const list = Proof.shareList(p, phs.slice().reverse());
  eq(list.map((x) => x.photo.id), ['i1', 'i2', 'i3', 'd1', 'd2'], 'share: item photos first in capture order, then DO photos in capture order');
  eq(list.map((x) => x.name), ['2026-11-26_beta-customer_item_1.jpg', '2026-11-26_beta-customer_item_2.jpg', '2026-11-26_beta-customer_item_3.jpg',
    '2026-11-26_beta-customer_DO_1.jpg', '2026-11-26_beta-customer_DO_2.jpg'], 'share names numbered per kind from 1');
  const tie = Proof.shareList(Object.assign({}, base, { photoIds: ['b', 'a'] }), [{ id: 'a', kind: 'item', takenAt: T0 }, { id: 'b', kind: 'item', takenAt: T0 }]);
  eq(tie.map((x) => x.photo.id), ['b', 'a'], 'same capture time: the order in photoIds');
  const old = [{ id: 'o1', takenAt: T0 + 2000 }, { id: 'o2', takenAt: T0 + 1000 }, { id: 'n1', kind: 'do', takenAt: T0 }];
  eq(Proof.kindOf(old[0]), 'item', 'a photo saved before this build (no kind) is an item photo');
  eq(Proof.countKinds(old), { item: 2, do: 1 }, 'countKinds: no kind counts as item');
  eq(Proof.shareList(base, old).map((x) => x.name.replace('2026-11-26_beta-customer_', '')), ['item_1.jpg', 'item_2.jpg', 'DO_1.jpg'], 'old photos share first, as item photos');
  eq(Proof.caption(Object.assign({}, base, { photoIds: ['i1', 'd1'], counts: { item: 1, do: 1 } })), Proof.caption(base), 'the caption text is unchanged by the kinds');
}

console.log('shared files: share order, "01_" names, increasing lastModified');
{
  // 2 item photos + 1 DO photo, taken DO first (the case that put WhatsApp's caption on the second photo)
  const ph = (id, kind, s) => ({ id, kind, takenAt: T0 + s * 1000 });
  const phs = [ph('d1', 'do', 1), ph('i1', 'item', 7), ph('i2', 'item', 9)];
  const p = Object.assign({}, base, { photoIds: ['d1', 'i1', 'i2'] });
  const fs = Proof.shareFiles(p, phs.slice().reverse());
  eq(fs.map((x) => x.photo.id), ['i1', 'i2', 'd1'], 'share order: item photos in capture order, then DO photos');
  eq(fs.map((x) => x.name), ['01_2026-11-26_beta-customer_item_1.jpg', '02_2026-11-26_beta-customer_item_2.jpg', '03_2026-11-26_beta-customer_DO_1.jpg'], 'names prefixed 01_, 02_, 03_ ahead of the existing name');
  eq(fs.map((x) => x.name).slice().sort(), fs.map((x) => x.name), 'the names sort in share order');
  ok(fs.every((x, i) => i === 0 || x.lastModified - fs[i - 1].lastModified === 1000), 'lastModified strictly increasing, 1000 ms apart', fs.map((x) => x.lastModified));
  ok(fs[0].lastModified === T0 + 1000, 'the first file is the earliest (the earliest capture time)', fs[0].lastModified);
  eq(Proof.shareFiles(base, []), [], 'no photos: no files');
  const nt = Proof.shareFiles(Object.assign({}, base, { doneAt: new Date(T0).toISOString() }), [{ id: 'x', kind: 'item' }, { id: 'y', kind: 'do' }]);
  ok(nt[0].lastModified === T0 && nt[1].lastModified === T0 + 1000, 'photos with no capture time: from doneAt', nt.map((x) => x.lastModified));
  eq(Proof.shareList(p, phs).map((x) => x.name), fs.map((x) => x.name.slice(3)), 'shareList names unchanged (the prefix is only on the shared files)');
}

console.log('SEND TO GROUP in two steps (Settings: Send caption with first photo)');
{
  // a small model of the button: the state machine as app.js drives it
  const run = (n, two) => {
    const st = { step: 0, sentAt: null, shares: [], copies: 0 };
    st.tap = (resolved) => {
      const s = Proof.sendStep(n, two, st.step);
      if (s.copy) st.copies++;
      const files = [...Array(n)].map((_, i) => 'f' + (i + 1)).slice(s.from, s.to);
      st.shares.push({ files, text: s.text ? 'CAPTION' : null });
      const nx = Proof.afterShare(n, two, st.step, resolved);
      st.step = nx.step;
      if (nx.sent) st.sentAt = 'now';
      return Proof.sendLabel(n, two, st.step, st.sentAt);
    };
    return st;
  };
  const a = run(3, true);
  eq(Proof.sendLabel(3, true, 0, null), 'SEND TO GROUP', 'before tap 1: SEND TO GROUP');
  const l1 = a.tap(true);
  eq(a.shares[0], { files: ['f1'], text: 'CAPTION' }, 'tap 1: only the first file, with the caption');
  ok(l1 === 'SEND THE REST' && a.sentAt === null && a.copies === 1, 'after tap 1: "SEND THE REST", sentAt not set, caption copied once', { l1, a });
  const lb = a.tap(false);
  ok(lb === 'SEND THE REST' && a.sentAt === null && a.step === 1, 'tap 2 backed out: still on step 2 ("SEND THE REST"), nothing sent', { lb, step: a.step });
  const l2 = a.tap(true);
  eq(a.shares[2], { files: ['f2', 'f3'], text: null }, 'tap 2: the remaining files, no text');
  ok(l2 === 'SENT ✓' && a.sentAt === 'now' && a.copies === 1, 'after tap 2: SENT ✓, sentAt set; the caption copied on tap 1 only', { l2, copies: a.copies });
  const b = run(3, true);
  ok(b.tap(false) === 'SEND TO GROUP' && b.step === 0 && b.sentAt === null, 'tap 1 backed out: still on step 1');
  const c = run(1, true);
  ok(c.tap(true) === 'SENT ✓' && JSON.stringify(c.shares[0]) === JSON.stringify({ files: ['f1'], text: 'CAPTION' }), 'one photo: one tap, as before');
  const d = run(0, true);
  ok(d.tap(true) === 'SENT ✓' && d.shares[0].files.length === 0 && d.shares[0].text === 'CAPTION', 'no-photo proof: the text only, one tap');
  const e = run(3, false);
  ok(e.tap(true) === 'SENT ✓' && e.shares[0].files.length === 3 && e.shares[0].text === 'CAPTION', 'the toggle off (default): every file with the caption in one tap');
  const f = run(3, true); f.tap(true); f.tap(true);
  ok(f.tap(true) === 'SEND THE REST' && f.sentAt === 'now' && f.shares[2].files.join() === 'f1', 'SENT ✓ tapped again: two steps again from the first file');
}

console.log('Step 2 of 2: the sheet that opens by itself, SEND THE REST on every send control (block 30, Part 1)');
{
  // the 29 Nov record: 1 item + 1 DO, two steps on, step 1 went (sendStep 1), sentAt null
  const rec = { id: 'pf_x', state: 'done', dayKey: '2026-11-29', photoIds: ['i1', 'd1'], sendStep: 1, sentAt: null };
  eq(Proof.sendLabel(2, true, 1, null), 'SEND THE REST', 'step 1 went: the control reads SEND THE REST');
  ok(Proof.restDue(2, true, 1) && !Proof.restDue(2, true, 0) && !Proof.restDue(1, true, 1) && !Proof.restDue(2, false, 1), 'restDue: step 1 stored, two steps on, 2+ files');
  ok(Proof.step2Auto(rec, true, '2026-11-29'), 'the 29 Nov record: the step-2 sheet opens by itself on return');
  ok(!Proof.step2Auto(Object.assign({}, rec, { laterAt: 'x' }), true, '2026-11-29'), '... not after Later');
  ok(!Proof.step2Auto(Object.assign({}, rec, { sentAt: 'x' }), true, '2026-11-29') && !Proof.step2Auto(Object.assign({}, rec, { sendStep: 0 }), true, '2026-11-29'), '... not once sent, not before step 1');
  ok(!Proof.step2Auto(rec, true, '2026-11-30') && !Proof.step2Auto(rec, false, '2026-11-29') && !Proof.step2Auto(Object.assign({}, rec, { state: 'void' }), true, '2026-11-29'), '... not another day, not with two steps off, not a void proof');
  const s2 = Proof.sendStep(2, true, 1);
  ok(s2.from === 1 && s2.to === 2 && s2.text === false && s2.last === true, 'SEND THE REST: the remaining file, no text; the last step');
  const v = Proof.voided(Object.assign({}, rec, { counts: { item: 1, do: 1 } }), '2026-11-29T08:00:00.000Z');
  ok(v.state === 'void' && v.photoIds.length === 0 && v.counts.item === 0 && v.counts.do === 0 && v.deletedAt === '2026-11-29T08:00:00.000Z' && rec.state === 'done', 'Delete this proof: void, no photos, counts 0; the input untouched');
}

console.log('CSV proof text');
eq(Proof.csvCell(Proof.summaryOf({ id: 'a', photoIds: ['1', '2', '3', '4', '5'], counts: { item: 3, do: 2 }, noPhotoReason: '', receiver: '' })), '3 item, 2 DO photos', '"3 item, 2 DO photos"');
eq(Proof.csvCell(Proof.summaryOf({ id: 'a', photoIds: ['1'], counts: { item: 0, do: 1 } })), '0 item, 1 DO photos', 'DO only');
eq(Proof.csvCell({ photos: 2 }), '2 item, 0 DO photos', 'a summary from before this build ({photos} only): every photo is item');
eq(Proof.csvCell(Proof.summaryOf({ id: 'a', photoIds: ['1', '2'] })), '2 item, 0 DO photos', 'a proof saved before this build (no counts): item photos');
eq(Proof.csvCell({ photos: 0, noPhotoReason: 'Left at guard house' }), 'no photo: Left at guard house', 'no photo: unchanged');

console.log('day log + CSV: receiver, proof');
{
  const places = { S: { id: 'S', name: 'Supplier One', lat: 3, lng: 101 }, C: { id: 'C', name: 'Beta Customer', lat: 3.1, lng: 101.1 } };
  const jobs = [job('J1', { pickups: [{ placeId: 'S', item: 'Gasket', done: true }], deliveryPlaceId: 'C', status: 'done' }),
    job('J2', { inHandItem: 'Fuse', deliveryPlaceId: 'C', status: 'done' }),
    job('E1', { errandPlaceId: 'S', notes: 'Pay bill', status: 'done' })];
  const day = DL.newDay('2026-11-26', 'Calvin');
  DL.recordPlan(day, { nowIso: new Date(T0 - 3 * 3600000).toISOString(), departAtIso: new Date(T0 - 3 * 3600000).toISOString(), start: places.S, jobs, places, stopOrder: ['S', 'C'] });
  DL.recordDone(day, { nowIso: new Date(T0 - 3600000).toISOString(), stopId: 'S', actions: [{ jobId: 'J1', kind: 'pickup', item: 'Gasket' }, { jobId: 'E1', kind: 'errand', item: 'Pay bill' }], places });
  const pr = Proof.summaryOf({ id: 'pf9', photoIds: ['a', 'b', 'c'], counts: { item: 2, do: 1 }, noPhotoReason: '', receiver: ' Encik Ali ' });
  const evs = DL.recordDone(day, { nowIso: new Date(T0).toISOString(), stopId: 'C', actions: [{ jobId: 'J1', kind: 'deliver', item: 'Gasket' }, { jobId: 'J2', kind: 'deliver', item: '' }], places, proof: pr, proofJobIds: ['J1', 'J2'] });
  ok(evs.every((e) => e.proofId === 'pf9' && e.proof.photos === 3 && e.proof.itemPhotos === 2 && e.proof.doPhotos === 1), 'the done events of the delivery carry the proof id and the counts per kind', evs);
  const lines = csv14(DL.summarise(day, jobs, places)).trim().split('\r\n');
  ok(lines[0].endsWith(',late,receiver,proof'), 'CSV: receiver and proof are the last two columns', lines[0]);
  const row = (needle) => lines.find((l) => l.indexOf(needle) >= 0);
  ok(row(',delivery,').endsWith(',Encik Ali,"2 item photos, 1 DO photo"'),'delivery row: receiver + "2 item photos, 1 DO photo" (quoted: it has a comma)', row(',delivery,'));
  ok(row(',in-hand,').endsWith(',Encik Ali,"2 item photos, 1 DO photo"'), 'in-hand delivery row: the same proof', row(',in-hand,'));
  ok(lines[0].split(',').length === 14 && lines.slice(1).every((l) => l.replace(/"[^"]*"/g, 'q').split(',').length === 14), 'still 14 columns in every row', lines);
  const oldDay = DL.newDay('2026-11-26', 'Calvin');
  DL.recordDone(oldDay, { nowIso: new Date(T0).toISOString(), stopId: 'C', actions: [{ jobId: 'J2', kind: 'deliver', item: '' }], places, proof: { id: 'old', photos: 2, noPhotoReason: '', receiver: '' } });
  ok(csv14(DL.summarise(oldDay, [jobs[1]], places)).trim().split('\r\n')[1].endsWith(',"2 item photos, 0 DO photos"'), 'a day-log proof from before this build ({photos: 2}): "2 item photos, 0 DO photos"');
  ok(row(',errand,').endsWith(',,'), 'errand row: both empty', row(',errand,'));
  const noPh = Proof.summaryOf({ id: 'pf10', photoIds: [], noPhotoReason: 'Photos not allowed', receiver: '' });
  const d2 = DL.newDay('2026-11-26', 'Calvin');
  DL.recordDone(d2, { nowIso: new Date(T0).toISOString(), stopId: 'C', actions: [{ jobId: 'J2', kind: 'deliver', item: '' }], places, proof: noPh });
  ok(csv14(DL.summarise(d2, [jobs[1]], places)).trim().split('\r\n')[1].endsWith(',,no photo: Photos not allowed'), 'no-photo proof: "no photo: <reason>"');
  eq(Proof.csvCell({ photos: 1, itemPhotos: 1, doPhotos: 0 }), '1 item, 0 DO photos', 'one photo: the same pattern');
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

'use strict';
// Block 31 (pure): "With you" in groups (OnBoard.groupBoard, Part 7); "Took back an item" (OnBoard.takeBackCandidates / takeBack /
// undoTakeBack / removeTakeBacks, DayLog take-back events, summary and CSV status, Part 8); the CSV proof wording and "(item)"
// (Part 9); the CSV row order (Part 10); the skip-notice acknowledge rule (OnBoard.skipNoticeDue / ackSkips / unackSkip, Part 3).
// Run as its own node script: node test/block31.test.js. The clock is never read: every time is given (local 30 Nov 2026).
const OB = require('../onboard.js');
const DL = require('../daylog.js');
const csv14 = (s) => DL.toCSV(s).split('\r\n').map((l) => l.replace(/,notion$/, '').replace(/,$/, '')).join('\r\n'); // the CSV before slice 2's last column (notion): these checks read the proof cell as the last one

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, { got: a, want: b });
const at = (h, m) => new Date(2026, 10, 30, h, m, 0).getTime(); // local time, 30 Nov 2026
const isoAt = (h, m) => new Date(at(h, m)).toISOString();
const NAMES = { pC: 'Carrier International', pF: 'Futuristic', pCL: 'CL Hardware', pS: 'Sin Hai Cheong', pD: 'Delta Works', pE: 'Eastern Press', pT: 'Tape Co', pK: 'Fotek' };
const nameOf = (id) => NAMES[id] || id;
const places = {};
Object.keys(NAMES).forEach((k, i) => { places[k] = { id: k, name: NAMES[k], lat: 3.1 + i / 100, lng: 101.6 + i / 100 }; });
const job = (id, o) => Object.assign({ id, pickups: [], inHandItem: '', deliveryPlaceId: null, notes: '', urgent: false, status: 'pending', doneAt: null }, o);

// ---------------- Part 7: groups ----------------
console.log('Part 7: "With you" in groups');
{
  const J1 = job('J1', { pickups: [{ placeId: 'pS', item: 'Hydroseal', done: true, doneAt: isoAt(10, 5) }], deliveryPlaceId: 'pC' });
  const J2 = job('J2', { pickups: [{ placeId: 'pCL', item: '', done: true, doneAt: isoAt(11, 2) }], deliveryPlaceId: 'pC' });
  const J3 = job('J3', { inHandItem: '3 invoice do, to sign only', deliveryPlaceId: 'pF' });
  const BALL = job('JB', { inHandItem: 'Ball', deliveryPlaceId: 'pCL', createdAt: isoAt(15, 0) });
  const loose = [
    { id: 'loose_belt', item: 'Collect belt sample', notes: '', collectedFrom: 'Fotek', collectedAt: isoAt(14, 10), status: 'with-me' },
    { id: 'signeddo_a', item: 'Signed DO - Kumpulan Jebco (M)', collectedFrom: 'Kumpulan Jebco', collectedAt: isoAt(9, 40), status: 'with-me', signedDo: true, proofId: 'a' },
    { id: 'signeddo_b', item: 'Signed DO - Eastern Press', collectedFrom: 'Eastern Press', collectedAt: isoAt(12, 30), status: 'with-me', signedDo: true, proofId: 'b' },
  ];
  const jobs = [J1, J2, J3, BALL];
  const items = OB.onBoard({ jobs, loose, nameOf }, at(15, 23));
  ok(items.filter((x) => x.signedDo === true).length === 2 && items.filter((x) => x.kind === 'loose' && !x.signedDo).length === 1, 'onBoard(): signedDo: true on the two signed-DO loose items only');
  const plan = { stops: [
    { placeId: 'pK', status: 'done', actions: [] },
    { placeId: 'pC', actions: [{ jobId: 'J1', kind: 'deliver' }, { jobId: 'J2', kind: 'deliver' }] },
    { placeId: 'pF', status: 'skipped', actions: [{ jobId: 'J3', kind: 'deliver' }] },
  ] };
  const g = OB.groupBoard(items, { mode: 'plan', plan, jobs });
  eq(g.map((x) => x.title), ['Deliver today', 'For tomorrow', 'Just with me', 'Signed DOs'], 'the worked case (30 Nov 15:23, Futuristic skipped): four headings, in order');
  eq(g[0].items.map((x) => x.jobId), ['J1', 'J2'], 'Deliver today: Hydroseal and the CL Hardware item -> Carrier (open), oldest collection first');
  eq(g[1].items.map((x) => x.item), ['3 invoice do, to sign only', 'Ball'], 'For tomorrow: the Futuristic item (skipped) and Ball (added after PLAN: not on the plan)');
  eq(g[2].items.map((x) => x.item), ['Collect belt sample'], 'Just with me: the loose item');
  eq(g[3].items.map((x) => x.item), ['Signed DO - Kumpulan Jebco (M)', 'Signed DO - Eastern Press'], 'Signed DOs: both, oldest first');
  const plan2 = { stops: plan.stops.concat([{ placeId: 'pCL', actions: [{ jobId: 'JB', kind: 'deliver' }] }]) };
  const g2 = OB.groupBoard(items, { mode: 'plan', plan: plan2, jobs });
  ok(g2[0].items.some((x) => x.jobId === 'JB') && !g2[1].items.some((x) => x.jobId === 'JB'), 'once a PLAN puts Ball\'s stop on the route it moves to Deliver today');
  // the table
  const inh = items.find((x) => x.jobId === 'J3');
  ok(OB.groupOf(inh, { mode: 'closed', jobs }) === 'For tomorrow', 'day closed today -> For tomorrow');
  ok(OB.groupOf(items.find((x) => x.jobId === 'J1'), { mode: 'closed', jobs }) === 'For tomorrow', 'day closed today: even an item whose stop was open -> For tomorrow');
  ok(OB.groupOf(inh, { mode: 'none', jobs }) === 'Deliver today', 'no plan yet today, job pending -> Deliver today');
  ok(OB.groupOf(inh, { mode: 'none', jobs: [Object.assign({}, J3, { status: 'parked' })] }) === 'For tomorrow', 'no plan yet today, job parked -> For tomorrow');
  ok(OB.groupOf(items.find((x) => x.looseId === 'signeddo_a'), { mode: 'closed', jobs }) === 'Signed DOs' && OB.groupOf(items.find((x) => x.looseId === 'loose_belt'), { mode: 'plan', plan, jobs }) === 'Just with me', 'loose items: Signed DOs / Just with me in every mode');
  ok(OB.groupBoard([], { mode: 'none', jobs }).length === 0, 'no items: no groups (no empty heading)');
}

// ---------------- Part 8: took back an item ----------------
console.log('Part 8: "Took back an item"');
const day30 = () => DL.newDay({ date: '2026-11-30', driverId: 'Calvin' });
{
  const J1 = job('J1', { pickups: [{ placeId: 'pS', item: 'Hydroseal', done: true, doneAt: isoAt(10, 5) }], deliveryPlaceId: 'pC', status: 'done', doneAt: isoAt(16, 43) });
  const J2 = job('J2', { pickups: [{ placeId: 'pCL', item: '', done: true, doneAt: isoAt(11, 2) }], deliveryPlaceId: 'pC', status: 'done', doneAt: isoAt(16, 43) });
  const ERR = job('JE', { errandPlaceId: 'pE', status: 'done', doneAt: isoAt(13, 0) });
  const COL = job('JC', { pickups: [{ placeId: 'pK', item: 'Collect belt sample', done: true, doneAt: isoAt(14, 10) }], status: 'done', doneAt: isoAt(14, 10) });
  const INH = job('JI', { inHandItem: 'Fuse', deliveryPlaceId: 'pD', status: 'done', doneAt: isoAt(11, 24) });
  const OLD = job('JO', { inHandItem: 'Old', deliveryPlaceId: 'pD', status: 'done', doneAt: new Date(2026, 10, 29, 15, 0).toISOString() });
  const OPEN = job('JP', { inHandItem: 'Open', deliveryPlaceId: 'pD' });
  const jobs = [INH, J1, J2, ERR, COL, OLD, OPEN];
  const day = day30();
  const ctx = { day, nameOf, dateKey: DL.dateKey };
  const c = OB.takeBackCandidates({ jobs, loose: [] }, ctx);
  eq(c.map((x) => x.id), ['takeback_J1_0', 'takeback_J2_0', 'takeback_JI_inhand'], 'candidates: one per pickup item (J1, J2) and one for the in-hand job; errand, collect-only, yesterday and open jobs give none; newest delivery first');
  eq(c.map((x) => (x.item || '(item)') + ' — ' + x.place + ' ' + DL.fmtTime(Date.parse(x.at))), ['Hydroseal — Carrier International 16:43', '(item) — Carrier International 16:43', 'Fuse — Delta Works 11:24'], 'the sheet rows');
  ok(OB.takeBackCandidates({ jobs, loose: [] }, { day: Object.assign(day30(), { closed: true }), nameOf, dateKey: DL.dateKey }).length === 0 && OB.takeBackCandidates({ jobs, loose: [] }, { day: null, nameOf, dateKey: DL.dateKey }).length === 0, 'a closed day (or no record today): no candidates');
  // apply the second (the unnamed item of J2)
  const cand = c[1];
  const loose1 = OB.takeBack([], cand, at(16, 50));
  const it = loose1[0];
  eq({ id: it.id, item: it.item, notes: it.notes, collectedFrom: it.collectedFrom, collectedAt: it.collectedAt, status: it.status, takenBack: it.takenBack },
    { id: 'takeback_J2_0', item: '', notes: '', collectedFrom: 'CL Hardware', collectedAt: isoAt(16, 50), status: 'with-me', takenBack: { jobId: 'J2', place: 'Carrier International', at: isoAt(16, 43) } }, 'apply: a loose item, collected where it was first collected, takenBack {jobId, place, at of the DONE}');
  ok(OB.takeBack(loose1, cand, at(16, 51)).length === 1, 'a second apply of the same item adds nothing');
  eq(OB.takeBackCandidates({ jobs, loose: loose1 }, ctx).map((x) => x.id), ['takeback_J1_0', 'takeback_JI_inhand'], 'the sheet now lists only Hydroseal (and the other delivery)');
  const items = OB.onBoard({ jobs, loose: loose1, nameOf }, at(16, 51));
  const row = items.find((x) => x.looseId === 'takeback_J2_0');
  ok(row && row.kind === 'loose' && row.takenBack && OB.groupOf(row, { mode: 'plan', plan: { stops: [] }, jobs }) === 'Just with me', 'With you gains it, under Just with me');
  ok(OB.takenBackLine(row.takenBack, at(16, 51)) === 'not accepted at Carrier International · today 4:43 pm', 'its second line: "not accepted at Carrier International · today 4:43 pm"', OB.takenBackLine(row.takenBack, at(16, 51)));
  const in2 = OB.takeBack([], OB.takeBackCandidates({ jobs, loose: [] }, ctx)[2], at(16, 52))[0];
  ok(in2.id === 'takeback_JI_inhand' && in2.collectedFrom === '' && in2.item === 'Fuse', 'an in-hand job: id takeback_<job>_inhand, collectedFrom ""');
  ok(OB.undoTakeBack(loose1, 'takeback_J2_0').length === 0, 'Undo removes the item');
  const other = { id: 'loose_x', item: 'x', status: 'with-me' };
  eq(OB.removeTakeBacks(loose1.concat([other, in2]), ['J1', 'J2']).map((x) => x.id), ['loose_x', 'takeback_JI_inhand'], 'Undo of the Carrier DONE removes the take-backs of its jobs only');
  ok(OB.importLoose(OB.exportLoose(loose1)).items[0].takenBack.jobId === 'J2', 'it rides in Export / Import as a loose item');

  // the day record, the summary and the CSV
  const djobs = [J1, J2];
  const d = day30();
  DL.recordPlan(d, { nowIso: isoAt(9, 0), start: places.pS, departAtIso: isoAt(9, 0), jobs: djobs.map((j) => Object.assign({}, j, { status: 'pending', doneAt: null })), places, stopOrder: ['pC'] });
  DL.recordDone(d, { nowIso: isoAt(16, 43), stopId: 'pC', actions: [{ jobId: 'J1', kind: 'deliver', item: 'Hydroseal' }, { jobId: 'J2', kind: 'deliver', item: '' }], places });
  const s0 = DL.summarise(d, djobs, places);
  ok(s0.delivered.length === 2, 'before: delivered 2');
  DL.recordTakeBack(d, { nowIso: isoAt(16, 50), jobId: 'J2', item: '', place: 'Carrier International', looseId: 'takeback_J2_0' });
  const ev = d.events.find((e) => e.type === 'takeback');
  ok(ev && ev.t === isoAt(16, 50) && ev.jobId === 'J2' && ev.item === '' && ev.place === 'Carrier International', 'the day gets a takeback event {t, jobId, item, place}');
  const st = { jobs: djobs, loose: loose1, nameOf };
  const s1 = DL.summarise(d, djobs, places, OB.summaryExtra(st, at(17, 0), at(0, 0), at(23, 59)));
  ok(s1.delivered.length === 1 && s1.delivered[0].jobId === 'J1', 'after: the delivered count is one lower (J2 every item taken back)', s1.delivered);
  eq(s1.notAccepted.map((x) => 'Not accepted: ' + (x.item || '(item)') + ' (' + x.place + ')'), ['Not accepted: (item) (Carrier International)'], 'the summary line "Not accepted: (item) (Carrier International)"');
  ok(s1.stillWithYou.some((r) => r.looseId === 'takeback_J2_0' && r.loose), 'the item is in STILL WITH YOU like any loose item');
  ok(s1.rows.find((r) => r.jobId === 'J2').complete && s1.notDone.length === 0, 'the job stays done (never carried to tomorrow)');
  const csv = DL.toCSV(s1).trim().split('\r\n');
  const r2 = csv.find((l) => l.indexOf(',(item),') >= 0), r1 = csv.find((l) => l.indexOf(',Hydroseal,') >= 0);
  ok(r2 && r2.split(',')[7] === '16:43' && r2.split(',')[8] === 'not accepted', 'CSV row of J2: status "not accepted", done time 16:43', r2);
  ok(r1 && r1.split(',')[8] === 'done', 'CSV row of J1 unchanged ("done")', r1);
  DL.removeTakeBack(d, 'takeback_J2_0');
  const s2 = DL.summarise(d, djobs, places);
  ok(s2.delivered.length === 2 && s2.notAccepted.length === 0 && DL.toCSV(s2).indexOf('not accepted') < 0, 'Undo: the event is removed, all of it reversed');
  // only some of a job's items: "done, part not accepted"
  const JM = job('JM', { pickups: [{ placeId: 'pS', item: 'Seal A', done: true }, { placeId: 'pCL', item: 'Seal B', done: true }], deliveryPlaceId: 'pC', status: 'done', doneAt: isoAt(16, 43) });
  const dm = day30();
  DL.recordPlan(dm, { nowIso: isoAt(9, 0), start: places.pS, departAtIso: isoAt(9, 0), jobs: [Object.assign({}, JM, { pickups: JM.pickups.map((p) => Object.assign({}, p, { done: false })), status: 'pending' })], places, stopOrder: ['pS', 'pCL', 'pC'] });
  DL.recordDone(dm, { nowIso: isoAt(16, 43), stopId: 'pC', actions: [{ jobId: 'JM', kind: 'deliver', item: '' }], places });
  DL.recordTakeBack(dm, { nowIso: isoAt(16, 50), jobId: 'JM', item: 'Seal B', place: 'Carrier International', looseId: 'takeback_JM_1' });
  const sm = DL.summarise(dm, [JM], places);
  const rm = DL.toCSV(sm).trim().split('\r\n')[1];
  ok(/,16:43,"done, part not accepted",/.test(rm) && sm.delivered.length === 1, 'only some items taken back: "done, part not accepted"; still delivered', rm);
  DL.removeTakeBacksOf(dm, ['JM']);
  ok(!dm.events.some((e) => e.type === 'takeback'), 'Undo of the DONE removes the job\'s take-back events');
}

// ---------------- Part 9: proof wording, "(item)" ----------------
console.log('Part 9: CSV proof wording and unnamed items');
{
  ok(DL.proofCell({ photos: 3, itemPhotos: 1, doPhotos: 2 }) === '1 item photo, 2 DO photos', '"1 item photo, 2 DO photos"');
  ok(DL.proofCell({ photos: 2, itemPhotos: 1, doPhotos: 1 }) === '1 item photo, 1 DO photo', '"1 item photo, 1 DO photo"');
  ok(DL.proofCell({ photos: 2, itemPhotos: 2, doPhotos: 0 }) === '2 item photos, 0 DO photos', '"2 item photos, 0 DO photos"');
  ok(DL.proofCell({ photos: 2 }) === '2 item photos, 0 DO photos' && DL.proofCell({ photos: 0, noPhotoReason: 'Left at guard house' }) === 'no photo: Left at guard house', 'old summaries and "no photo: <reason>" unchanged');
  const JD = job('JD', { pickups: [{ placeId: 'pS', item: '', done: false }], deliveryPlaceId: 'pC', status: 'done' });
  const JI = job('JI', { inHandItem: '', deliveryPlaceId: 'pD', status: 'done' });
  const JC = job('JC', { pickups: [{ placeId: 'pK', item: '' }], status: 'done' });
  const JE = job('JE', { errandPlaceId: 'pE', notes: 'Pay bill', status: 'done' });
  const d = day30();
  DL.recordPlan(d, { nowIso: isoAt(9, 0), start: places.pS, departAtIso: isoAt(9, 0), jobs: [JD, JI, JC, JE].map((j) => Object.assign({}, j, { status: 'pending' })), places, stopOrder: ['pS', 'pK', 'pE', 'pC', 'pD'] });
  DL.recordDone(d, { nowIso: isoAt(10, 0), stopId: 'pS', actions: [{ jobId: 'JD', kind: 'pickup', item: '' }], places });
  DL.recordDone(d, { nowIso: isoAt(10, 30), stopId: 'pK', actions: [{ jobId: 'JC', kind: 'pickup', item: '' }], places });
  DL.recordDone(d, { nowIso: isoAt(11, 0), stopId: 'pE', actions: [{ jobId: 'JE', kind: 'errand', item: 'Pay bill' }], places });
  DL.recordDone(d, { nowIso: isoAt(12, 0), stopId: 'pC', actions: [{ jobId: 'JD', kind: 'deliver', item: '' }], places, proof: { id: 'p1', photos: 3, itemPhotos: 1, doPhotos: 2, receiver: 'Ali' } });
  DL.recordDone(d, { nowIso: isoAt(12, 30), stopId: 'pD', actions: [{ jobId: 'JI', kind: 'deliver', item: '' }], places, proof: { id: 'p2', photos: 2, itemPhotos: 1, doPhotos: 1, receiver: '' } });
  const lines = csv14(DL.summarise(d, [JD, JI, JC, JE], places)).trim().split('\r\n');
  const byType = (t) => lines.find((l) => l.split(',')[2] === t);
  ok(byType('delivery').split(',')[3] === '(item)' && byType('in-hand').split(',')[3] === '(item)' && byType('collect').split(',')[3] === '(item)', 'a blank item exports "(item)" on delivery, in-hand and collect rows', lines);
  ok(byType('errand').split(',')[3] === 'Pay bill', 'errands unchanged');
  ok(byType('delivery').endsWith(',Ali,"1 item photo, 2 DO photos"') && byType('in-hand').endsWith(',,"1 item photo, 1 DO photo"'), 'the proof cells in the CSV', lines);
}

// ---------------- Part 10: CSV row order ----------------
console.log('Part 10: CSV row order');
{
  const D = (id, item, pid, o) => job(id, Object.assign({ inHandItem: item, deliveryPlaceId: pid }, o));
  const J3 = D('J3', '3 invoice do, to sign only', 'pF');
  const J1 = job('J1', { pickups: [{ placeId: 'pS', item: 'Hydroseal', done: true }], deliveryPlaceId: 'pC', status: 'done' });
  const J2 = job('J2', { pickups: [{ placeId: 'pCL', item: '', done: true }], deliveryPlaceId: 'pC', status: 'done' });
  const SUP = D('JS', 'Supmea Flowmeter', 'pD', { status: 'done' });
  const DEL = D('JD', 'Delta servo', 'pD', { status: 'done' });
  const BELT = job('JBelt', { pickups: [{ placeId: 'pD', item: 'Collect belt sample' }], status: 'done' });
  const FOT = D('JF', 'Fotek', 'pK', { status: 'done' });
  const BALL = D('JB', 'Ball', 'pCL');
  const TAPE = D('JT', 'Tape', 'pT', { status: 'cancelled' });
  const all = [J3, J1, J2, SUP, DEL, BELT, FOT, BALL, TAPE];
  const d = day30();
  DL.recordPlan(d, { nowIso: isoAt(8, 30), start: places.pS, departAtIso: isoAt(8, 30), jobs: all.map((j) => Object.assign({}, j, { status: 'pending' })), places, stopOrder: ['pK', 'pD', 'pC', 'pF', 'pCL', 'pT'] });
  DL.recordDone(d, { nowIso: isoAt(11, 24), stopId: 'pK', actions: [{ jobId: 'JF', kind: 'deliver', item: 'Fotek' }], places });
  DL.recordDone(d, { nowIso: isoAt(14, 10), stopId: 'pD', actions: [{ jobId: 'JS', kind: 'deliver', item: 'Supmea Flowmeter' }, { jobId: 'JD', kind: 'deliver', item: 'Delta servo' }, { jobId: 'JBelt', kind: 'pickup', item: 'Collect belt sample' }], places });
  DL.recordDone(d, { nowIso: isoAt(16, 43), stopId: 'pC', actions: [{ jobId: 'J1', kind: 'deliver', item: 'Hydroseal' }, { jobId: 'J2', kind: 'deliver', item: '' }], places });
  DL.recordCancel(d, { nowIso: isoAt(15, 0), jobId: 'JT', item: 'Tape', place: 'Tape Co' });
  const lines = DL.toCSV(DL.summarise(d, all, places)).trim().split('\r\n').slice(1);
  const cells = lines.map((l) => { const c = []; l.replace(/("([^"]|"")*"|[^,]*)(,|$)/g, (m, v) => { c.push(v.replace(/^"|"$/g, '').replace(/""/g, '"')); return ''; }); return c; });
  eq(cells.map((c) => c[3] + ' ' + c[7]).map((s) => s.trim()), ['Fotek 11:24', 'Supmea Flowmeter 14:10', 'Delta servo 14:10', 'Collect belt sample 14:10', 'Hydroseal 16:43', '(item) 16:43', '3 invoice do, to sign only', 'Ball', 'Tape'], 'the worked order: done times ascending (ties keep their order), then the not-done rows, then the cancelled one');
  ok(/ - carried$/.test(cells[6][8]) && / - carried$/.test(cells[7][8]) && cells[8][8] === 'cancelled', 'carried, carried, cancelled', cells.map((c) => c[8]));
  ok(lines.every((l) => l.replace(/"[^"]*"/g, 'q').split(',').length === DL.CSV_HEADER.length), 'no column added or removed');
}

// ---------------- Part 3: the skip notice ----------------
console.log('Part 3: the skip notice acknowledge rule');
{
  const plan = { stops: [{ placeId: 'A' }, { placeId: 'B' }, { placeId: 'C' }, { placeId: 'fuel', fuel: true }] };
  const set = (id, st) => { const s = plan.stops.find((x) => x.placeId === id); if (st) s.status = st; else delete s.status; };
  let ack = [];
  set('A', 'skipped'); ok(OB.skipNoticeDue(plan, ack), 'skip A -> shown');
  ack = OB.ackSkips(plan, ack); ok(!OB.skipNoticeDue(plan, ack), 'OK -> hidden');
  ack = JSON.parse(JSON.stringify(ack)); ok(!OB.skipNoticeDue(plan, ack), 'reload (the set is stored with the plan) -> hidden');
  set('B', 'skipped'); ok(OB.skipNoticeDue(plan, ack), 'skip B -> shown');
  set('B', null); ack = OB.unackSkip(ack, 'B'); ok(!OB.skipNoticeDue(plan, ack), 'Undo skip on B -> hidden (A still acknowledged)');
  set('A', null); ack = OB.unackSkip(ack, 'A'); set('A', 'skipped'); ok(OB.skipNoticeDue(plan, ack), 'Undo skip on A, then skip A again -> shown');
  set('A', null); set('fuel', 'skipped'); ok(!OB.skipNoticeDue(plan, []), 'a skipped fuel stop never shows it');
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

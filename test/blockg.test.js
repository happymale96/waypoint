'use strict';
// Block G: 12-hour clock times (clock.js), the short group text (summary.js; the Ball case), time on site on the done card
// (Reached.doneLine), the collection proof stop rule, its caption and the supplier invoice line (proof.js, onboard.js).
// Run: TZ=Asia/Kuala_Lumpur node test/blockg.test.js
const Clock = require('../clock.js');
const DL = require('../daylog.js');
const OB = require('../onboard.js');
const Summary = require('../summary.js');
const Reached = require('../reached.js');
const Proof = require('../proof.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const eq = (a, b, name) => ok(a === b, name + ' (' + JSON.stringify(a) + ')', { got: a, want: b });

// ---------- Part 1: the 12-hour form ----------
console.log('Part 1: h:mm am|pm');
const local = (h, m) => new Date(2026, 11, 1, h, m, 0).getTime();
[[0, 5, '12:05 am'], [9, 0, '9:00 am'], [12, 0, '12:00 pm'], [12, 30, '12:30 pm'], [13, 0, '1:00 pm'], [16, 12, '4:12 pm'], [23, 59, '11:59 pm']].forEach(([h, m, want]) => {
  eq(Clock.hm(local(h, m)), want, (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m + ' -> "' + want + '"');
  eq(Clock.hmText((h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m), want, 'stored "HH:MM" -> "' + want + '"');
});
eq(Clock.range('12:00', '13:00'), '12:00 pm–1:00 pm', 'a range carries the suffix on both ends');
eq(Clock.hm(null), '', 'no time -> ""');
eq(Clock.hmText(''), '', 'a blank stored time stays blank');
eq(Proof.stampLines({ placeName: 'Beta', doneAt: Date.UTC(2026, 11, 1, 8, 12) }, { takenAt: Date.UTC(2026, 11, 1, 8, 12), gps: null })[1], '1 Dec 2026 4:12 pm', 'the proof stamp uses the same form (Malaysia time)');
eq(DL.fmtTime(local(16, 12)), '16:12', 'DL.fmtTime (CSV) stays 24-hour');

// ---------- Part 2: the group text ----------
console.log('Part 2: the short group text');
const at = (d, h, m) => new Date(2026, 10, d, h, m, 0).getTime();
const isoAt = (d, h, m) => new Date(at(d, h, m)).toISOString();
const NAMES = { KJ: 'Kumpulan Jebco (M)', EP: 'Eastern Press', UPS: 'UPS Kuala Lumpur', SHC: 'Sin Hai Cheong (M)', CI: 'Carrier International', CL: 'CL Hardware',
  FSF: 'Futuristic Store Fixtures', XO: 'Xora Asia Malaysia Trading and Services', HOME: 'Home (Bloomsvale)' };
const places = {};
Object.keys(NAMES).forEach((k, i) => { places[k] = { id: k, name: NAMES[k], lat: 3.1 + i / 100, lng: 101.6 + i / 100, type: k === 'SHC' || k === 'UPS' ? 'supplier' : 'factory', dwellMin: 15 }; });
const nameOf = (id) => NAMES[id];
const job = (id, o) => Object.assign({ id, pickups: [], inHandItem: '', deliveryPlaceId: null, errandPlaceId: null, notes: '', urgent: false, status: 'pending', doneAt: null, createdAt: isoAt(30, 7, 0) }, o);
function world() {
  const J1 = job('J1', { inHandItem: 'Fotek', deliveryPlaceId: 'KJ' });
  const J3 = job('J3', { pickups: [{ placeId: 'UPS', item: 'Supmea Flowmeter', done: false }], deliveryPlaceId: 'EP' }); // collected, delivery tomorrow
  const J4 = job('J4', { pickups: [{ placeId: 'SHC', item: 'Hydroseal', done: false }], deliveryPlaceId: 'CI' }); // delivered, taken back
  const J6 = job('J6', { pickups: [{ placeId: 'EP', item: 'Collect belt sample', done: false }] }); // just collect
  const J7 = job('J7', { inHandItem: '3 invoice do, to sign only', deliveryPlaceId: 'FSF', createdAt: isoAt(28, 9, 0) });
  const J8 = job('J8', { inHandItem: 'Ball', deliveryPlaceId: 'CL' }); // the Ball case: delivered 12:11, then deleted on the Plan tab
  const J9 = job('J9', { pickups: [{ placeId: 'XO', item: 'Tape', done: false }], deliveryPlaceId: 'CI' });
  let jobs = [J7, J1, J3, J4, J6, J8, J9];
  const day = DL.newDay({ date: '2026-11-30', driverId: 'Calvin' });
  DL.recordPlan(day, { nowIso: isoAt(30, 9, 0), start: places.HOME, departAtIso: isoAt(30, 9, 30), jobs: [J1, J3, J4, J6, J8, J9], places, stopOrder: ['KJ', 'SHC', 'CL', 'UPS', 'EP', 'CI', 'XO'] });
  const done = (stopId, h, m, actions) => {
    const t = isoAt(30, h, m);
    DL.recordDone(day, { nowIso: t, stopId, actions, places });
    actions.forEach((a) => {
      const j = jobs.find((x) => x.id === a.jobId);
      if (a.kind === 'pickup') { const p = j.pickups.find((q) => q.placeId === stopId); p.done = true; p.doneAt = t; if (!j.deliveryPlaceId) { j.status = 'done'; j.doneAt = t; } }
      else { j.status = 'done'; j.doneAt = t; }
    });
  };
  done('KJ', 11, 24, [{ jobId: 'J1', kind: 'deliver', item: '' }]);
  done('SHC', 12, 1, [{ jobId: 'J4', kind: 'pickup', item: 'Hydroseal' }]);
  done('CL', 12, 11, [{ jobId: 'J8', kind: 'deliver', item: '' }]);
  done('UPS', 12, 32, [{ jobId: 'J3', kind: 'pickup', item: 'Supmea Flowmeter' }]);
  done('EP', 14, 10, [{ jobId: 'J6', kind: 'pickup', item: 'Collect belt sample' }]);
  done('CI', 16, 43, [{ jobId: 'J4', kind: 'deliver', item: 'Hydroseal' }]);
  DL.recordCancel(day, { nowIso: isoAt(30, 15, 0), jobId: 'J9', item: 'Tape', place: 'Carrier International' });
  jobs.find((x) => x.id === 'J9').status = 'cancelled';
  // the Ball: a cancel standing next to its active deliver event (recorded as a Plan-tab delete), the job gone afterwards
  DL.recordCancel(day, { nowIso: isoAt(30, 15, 30), jobId: 'J8', item: 'Ball', place: 'CL Hardware', via: 'plan-delete' });
  jobs = jobs.filter((x) => x.id !== 'J8');
  let loose = OB.addForJob([], jobs.find((x) => x.id === 'J6'), { nameOf, at: at(30, 14, 10) });
  loose = OB.addSignedDo(loose, { proofId: 'p1', customer: 'Kumpulan Jebco (M)', place: 'Kumpulan Jebco (M)', at: at(30, 11, 24) });
  loose = OB.addInvoice(loose, { proofId: 'pc1', supplier: 'Sin Hai Cheong (M)', at: at(30, 12, 1) });
  const cand = OB.takeBackCandidates({ jobs, loose }, { day, nameOf, dateKey: DL.dateKey }).find((c) => c.jobId === 'J4');
  loose = OB.takeBack(loose, cand, at(30, 16, 50));
  DL.recordTakeBack(day, { nowIso: isoAt(30, 16, 50), jobId: 'J4', item: 'Hydroseal', place: 'Carrier International', looseId: cand.id });
  day.closed = true; day.endedAt = isoAt(30, 17, 58); day.closedAt = day.endedAt;
  return { day, jobs, loose };
}
{
  const w = world();
  const sum = DL.summarise(w.day, w.jobs, places);
  const got = Summary.lines(w.day, { jobs: w.jobs, places, loose: w.loose, sum }).map((l) => l.text).join('\n');
  const WANT = [
    'Day done 5:58 pm · 30 Nov',
    '',
    'Delivered',
    '• Fotek → Kumpulan Jebco (M)',
    '• Ball → CL Hardware',
    '',
    'Collected only',
    '• Collect belt sample from Eastern Press',
    '',
    'Still with me',
    '• Supmea Flowmeter → Eastern Press (tomorrow)',
    '• Hydroseal',
    '• 3 invoice do, to sign only → Futuristic Store Fixtures (tomorrow)',
    '• Signed DO: Kumpulan Jebco (M)',
    '• Invoice: Sin Hai Cheong (M)',
    '',
    'Not accepted',
    '• Hydroseal → Carrier International',
    '',
    'Cancelled',
    '• Tape → Carrier International',
  ].join('\n');
  ok(got === WANT, 'one day holding every group: the whole text', got.split('\n'));
  ok(!/ stops? · |min out/.test(got), 'no "N stops · N km · H h MM min out" line');
  ok(got.indexOf('Supmea Flowmeter from') < 0 && got.indexOf('• Supmea Flowmeter → Eastern Press (tomorrow)') > got.indexOf('Still with me'), 'a carried collect -> deliver item is a Still with me "(tomorrow)" line, not Collected only');
  // the Ball: Delivered only; the CSV has its done row and no cancelled row
  ok(!(sum.cancelledRows || []).some((r) => r.jobId === 'J8'), 'Ball: summarise no longer counts the cancel next to its active deliver event');
  const csv = DL.toCSV(sum).split('\r\n');
  const ball = csv.filter((l) => /,Ball,/.test(l));
  ok(ball.length === 1 && /,done,/.test(ball[0]) && !/,cancelled,/.test(ball[0]), 'Ball: one CSV row, done, no cancelled row', ball);
  ok(csv.some((l) => /,Tape,/.test(l) && /,cancelled,/.test(l)), 'a real cancel (Tape) keeps its cancelled row');
  ok(csv[0].split(',').length === DL.toCSV({ date: '2026-11-30', driverId: 'x', rows: [], cancelledRows: [] }).split('\r\n')[0].split(',').length, 'CSV header unchanged in width');
  // the lines carry the With you row they came from (the tappable Still with me lines on screen)
  const ls = Summary.lines(w.day, { jobs: w.jobs, places, loose: w.loose, sum });
  const inv = ls.find((l) => l.text === '• Invoice: Sin Hai Cheong (M)');
  ok(inv && inv.group === 'Still with me' && inv.ref && inv.ref.looseId === 'invoice_pc1', 'the invoice line carries its loose id', inv);
  ok(ls.map((l) => l.text).join('\n') === got, 'lines() is the same text, line by line');
  // a line with no destination is just "• <item>"; a blank in-hand item reads "item" (block I)
  const w2 = world();
  w2.day.jobsSnap.J1.inHandItem = '';
  const t2 = Summary.lines(w2.day, { jobs: w2.jobs, places, loose: w2.loose }).map((l) => l.text).join('\n');
  ok(t2.indexOf('• item → Kumpulan Jebco (M)') >= 0, 'a blank in-hand item reads "item"', t2.split('\n'));
}

// ---------- Part 4: time on site ----------
console.log('Part 4: the done card time (block H: "25 min", or the done time alone)');
const d1 = (h, m, s) => new Date(2026, 11, 1, h, m, s || 0).getTime();
eq(Reached.doneLine({ reachedAt: d1(14, 7, 0), doneAt: new Date(d1(14, 32, 0)).toISOString() }, Clock.hm), '25 min', 'reached 14:07:00, done 14:32:00');
eq(Reached.doneLine({ reachedAt: d1(13, 20, 0), doneAt: new Date(d1(14, 32, 0)).toISOString() }, Clock.hm), '1 h 12 min', 'reached 13:20:00, done 14:32:00');
eq(Reached.doneLine({ reachedAt: d1(14, 31, 40), doneAt: new Date(d1(14, 32, 0)).toISOString() }, Clock.hm), '0 min', 'reached 14:31:40, done 14:32:00');
eq(Reached.doneLine({ doneAt: new Date(d1(16, 40, 0)).toISOString() }, Clock.hm), '4:40 pm', 'no Reached time: "4:40 pm"');
eq(Reached.onSiteText(d1(14, 40), d1(14, 32)), '0 min on site', 'never below 0');
eq(Reached.onSiteText(d1(12, 27), d1(14, 32)), '2 h 05 min on site', 'H h MM');

// ---------- Part 5: the collection proof ----------
console.log('Part 5: the collection proof');
const pk = { jobId: 'jS', kind: 'pickup', item: 'Bearing' }, dl = { jobId: 'jD', kind: 'deliver', item: 'Panel' };
const stop = (actions, extra) => Object.assign({ placeId: 'S', actions }, extra || {});
eq(Proof.proofKindOf(stop([pk]), { apply: [pk], held: [] }, 'supplier'), 'collect', 'a supplier pickup: collection proof');
eq(Proof.proofKindOf(stop([pk]), { apply: [pk], held: [] }, 'office'), null, 'an Office pickup: none (plain DONE)');
eq(Proof.proofKindOf(stop([pk, dl]), { apply: [pk, dl], held: [] }, 'supplier'), 'deliver', 'a stop that collects and delivers keeps the delivery proof only');
eq(Proof.proofKindOf(stop([pk, dl]), { apply: [pk], held: [dl] }, 'supplier'), null, 'a delivery action held at a supplier: no collection proof (a delivery action on the stop)');
eq(Proof.proofKindOf(stop([pk], { fuel: true }), { apply: [pk], held: [] }, 'supplier'), null, 'the fuel stop: none');
eq(Proof.proofKindOf(stop([pk]), { apply: [], held: [] }, 'supplier'), null, 'nothing left to collect: none');
eq(Proof.proofKindOf(stop([{ jobId: 'e', kind: 'errand' }]), { apply: [{ jobId: 'e', kind: 'errand' }], held: [] }, 'supplier'), null, 'an errand at a supplier: none');
eq(Proof.caption({ kind: 'collect', placeName: 'Sin Hai Cheong (M)', items: ['Bearing', 'Seal'] }), 'Collected: Sin Hai Cheong (M), Bearing, Seal', 'caption: "Collected: <supplier>, <items>"');
eq(Proof.caption({ placeName: 'Beta', items: ['Panel'] }), 'Delivered: Beta, Panel', 'a proof without the marker is a delivery');
ok(Proof.isCollection({ kind: 'collect' }) && !Proof.isCollection({}), 'isCollection: only kind "collect"');
// the invoice line
let L = OB.addInvoice([], { proofId: 'pc9', supplier: ' Sin Hai Cheong (M) ', at: d1(14, 7) });
L = OB.addInvoice(L, { proofId: 'pc9', supplier: 'Sin Hai Cheong (M)', at: d1(14, 9) });
ok(L.length === 1 && L[0].id === 'invoice_pc9' && L[0].invoice && L[0].status === 'with-me' && L[0].item === 'Invoice: Sin Hai Cheong (M)', 'the invoice line is added ONCE (id from the proof id)', L);
eq(OB.invoiceText(L[0]), 'Invoice: Sin Hai Cheong (M) · 2:07 pm', 'With you text "Invoice: <supplier> · <collected time>"');
const rows = OB.onBoard({ jobs: [], loose: L }, d1(15, 0));
ok(rows.length === 1 && rows[0].invoice, 'it is With you', rows);
const g = OB.groupBoard(rows.concat([{ kind: 'loose', signedDo: true, looseId: 'x' }, { kind: 'loose', looseId: 'y' }]), { mode: 'none', jobs: [] });
ok(JSON.stringify(g.map((x) => x.title)) === JSON.stringify(['Just with me', 'Signed DOs', 'Supplier invoices']), 'a fifth group "Supplier invoices", after "Signed DOs"', g.map((x) => x.title));
const H = OB.handIn(L, 'invoice_pc9', d1(16, 0));
ok(H[0].status === 'handed' && OB.onBoard({ jobs: [], loose: H }, d1(16, 1)).length === 0, 'Handed in: the line leaves With you');
ok(OB.onBoard({ jobs: [], loose: H }, d1(15, 59)).length === 1, '... it was with him before that tap');
const U = OB.undoHandIn(H, 'invoice_pc9');
ok(U[0].status === 'with-me' && !U[0].handedAt && OB.onBoard({ jobs: [], loose: U }, d1(16, 2)).length === 1, 'Undo: back in With you');
ok(OB.importLoose(OB.exportLoose(H)).items.length === 1, 'a handed-in line survives Export / Import (status "handed" is valid)');
// End day, a PLAN, time: never clear it
{
  const day = DL.newDay({ date: '2026-12-01', driverId: 'Calvin' });
  DL.recordPlan(day, { nowIso: new Date(d1(9, 0)).toISOString(), start: places.HOME, departAtIso: new Date(d1(9, 0)).toISOString(), jobs: [], places, stopOrder: [] });
  const ended = DL.endDay({ '2026-12-01': day }, { key: '2026-12-01', jobs: [], places, nowIso: new Date(d1(18, 0)).toISOString() });
  ok(ended && L[0].status === 'with-me', 'End day leaves the loose store as it is');
  ok(OB.onBoard({ jobs: [], loose: L }, d1(18, 0) + 3 * 86400000).length === 1, 'still With you three days later (never cleared by time)');
  ok(OB.summaryExtra({ jobs: [], loose: L }, d1(18, 0), d1(0, 0), d1(0, 0) + 86400000).withYou.length === 1, 'the day close lists it as still with him');
}
ok(OB.removeInvoice(L, 'pc9').length === 0, 'proof deleted / DONE undone: a line not yet handed in goes');
ok(OB.removeInvoice(H, 'pc9').length === 1, '... a handed-in one stays');
ok(OB.removeSignedDo(L, 'pc9').length === 1 && OB.removeInvoice(OB.addSignedDo([], { proofId: 'pc9', customer: 'X' }), 'pc9').length === 1, 'the invoice and Signed DO removals touch only their own line');

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

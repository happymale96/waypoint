'use strict';
// Block F Part 4: the day summary as one line per item (summary.js). The worked example compared as a whole string; km blank;
// a taken-back item under Not accepted and Still with me; a Signed DO and the empty-group rule.
// Run: node test/summary.test.js (TZ=Asia/Kuala_Lumpur, as verify-all runs it: day keys and times are device-local).
const DL = require('../daylog.js');
const OB = require('../onboard.js');
const Summary = require('../summary.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const at = (d, h, m) => new Date(2026, 10, d, h, m, 0).getTime(); // local time, Nov 2026
const isoAt = (d, h, m) => new Date(at(d, h, m)).toISOString();
const NAMES = { KJ: 'Kumpulan Jebco (M)', EP: 'Eastern Press', UPS: 'UPS Kuala Lumpur', SHC: 'Sin Hai Cheong (M)', CI: 'Carrier International', CL: 'CL Hardware',
  FSF: 'Futuristic Store Fixtures', XO: 'Xora Asia Malaysia Trading and Services', HOME: 'Home (Bloomsvale)' };
const places = {};
Object.keys(NAMES).forEach((k, i) => { places[k] = { id: k, name: NAMES[k], lat: 3.1 + i / 100, lng: 101.6 + i / 100, type: 'factory', dwellMin: 15 }; });
const job = (id, o) => Object.assign({ id, pickups: [], inHandItem: '', deliveryPlaceId: null, errandPlaceId: null, notes: '', urgent: false, status: 'pending', doneAt: null, createdAt: isoAt(30, 7, 0) }, o);

function world() {
  const J1 = job('J1', { inHandItem: 'Fotek', deliveryPlaceId: 'KJ' });
  const J2 = job('J2', { inHandItem: 'Delta servo', deliveryPlaceId: 'EP' });
  const J3 = job('J3', { pickups: [{ placeId: 'UPS', item: 'Supmea Flowmeter', done: false }], deliveryPlaceId: 'EP' });
  const J4 = job('J4', { pickups: [{ placeId: 'SHC', item: 'Hydroseal', done: false }], deliveryPlaceId: 'CI' });
  const J5 = job('J5', { pickups: [{ placeId: 'CL', item: '', done: false }], deliveryPlaceId: 'CI' });
  const J6 = job('J6', { pickups: [{ placeId: 'EP', item: 'Collect belt sample', done: false }] }); // just collect
  const J9 = job('J9', { pickups: [{ placeId: 'XO', item: 'Tape', done: false }], deliveryPlaceId: 'CI' });
  const J7 = job('J7', { inHandItem: '3 invoice do, to sign only', deliveryPlaceId: 'FSF', createdAt: isoAt(28, 9, 0) });
  const J8 = job('J8', { inHandItem: 'Ball', deliveryPlaceId: 'CL', createdAt: isoAt(30, 18, 30) });
  const jobs = [J7, J1, J2, J3, J4, J5, J6, J9, J8].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const day = DL.newDay({ date: '2026-11-30', driverId: 'Calvin' });
  DL.recordPlan(day, { nowIso: isoAt(30, 9, 0), start: places.HOME, departAtIso: isoAt(30, 9, 30), jobs: [J1, J2, J3, J4, J5, J6, J9], places, stopOrder: ['KJ', 'SHC', 'UPS', 'EP', 'CL', 'CI', 'XO'] });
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
  done('UPS', 12, 32, [{ jobId: 'J3', kind: 'pickup', item: 'Supmea Flowmeter' }]);
  done('EP', 14, 10, [{ jobId: 'J2', kind: 'deliver', item: '' }, { jobId: 'J3', kind: 'deliver', item: 'Supmea Flowmeter' }, { jobId: 'J6', kind: 'pickup', item: 'Collect belt sample' }]);
  done('CL', 14, 54, [{ jobId: 'J5', kind: 'pickup', item: '' }]);
  done('CI', 16, 43, [{ jobId: 'J4', kind: 'deliver', item: 'Hydroseal' }, { jobId: 'J5', kind: 'deliver', item: '' }]);
  DL.recordCancel(day, { nowIso: isoAt(30, 15, 0), jobId: 'J9', item: 'Tape', place: 'Carrier International' });
  jobs.find((x) => x.id === 'J9').status = 'cancelled';
  let loose = OB.addForJob([], jobs.find((x) => x.id === 'J6'), { nameOf: (id) => NAMES[id], at: at(30, 14, 10) });
  day.closed = true; day.endedAt = isoAt(30, 17, 58); day.closedAt = day.endedAt;
  return { day, jobs, loose };
}
const figures = (w, km) => { const s = DL.summarise(w.day, w.jobs, places); s.km = km == null ? { status: 'unavailable', value: null } : { status: 'ok', value: km }; s.hoursOutMin = 416; return s; };

// ---------- the worked example ----------
const EXPECTED = [
  'Day done 17:58 · 30 Nov',
  '6 stops · 149 km · 6 h 56 min out',
  '',
  'Delivered',
  '• Fotek: in hand → Kumpulan Jebco (M)',
  '• Delta servo: in hand → Eastern Press',
  '• Supmea Flowmeter: UPS Kuala Lumpur → Eastern Press',
  '• Hydroseal: Sin Hai Cheong (M) → Carrier International',
  '• (item): CL Hardware → Carrier International',
  '',
  'Collected only',
  '• Collect belt sample: Eastern Press → with me',
  '',
  'Still with me',
  '• 3 invoice do, to sign only → Futuristic Store Fixtures (tomorrow)',
  '• Ball → CL Hardware (tomorrow)',
  '',
  'Cancelled',
  '• Tape: Xora Asia Malaysia Trading and Services → Carrier International',
].join('\n');
{
  const w = world();
  ok(w.loose.length === 1 && w.loose[0].item === 'Collect belt sample', 'world: the just-collect item is a loose item with him');
  const got = Summary.text(w.day, { jobs: w.jobs, places, loose: w.loose, sum: figures(w, 148.9) });
  ok(got === EXPECTED, 'worked example: the whole text', got.split('\n'));
}
// ---------- km blank ----------
{
  const w = world();
  const got = Summary.text(w.day, { jobs: w.jobs, places, loose: w.loose, sum: figures(w, null) });
  ok(got.split('\n')[1] === '6 stops · 6 h 56 min out', 'km blank: line 2 drops the km segment', got.split('\n')[1]);
  ok(got.split('\n').slice(2).join('\n') === EXPECTED.split('\n').slice(2).join('\n'), 'km blank: the rest unchanged');
}
// ---------- a taken-back item: Not accepted and Still with me ----------
{
  const w = world();
  const cand = OB.takeBackCandidates({ jobs: w.jobs, loose: w.loose }, { day: Object.assign({}, w.day, { closed: false }), nameOf: (id) => NAMES[id], dateKey: DL.dateKey }).find((c) => c.jobId === 'J4');
  ok(!!cand && cand.id === 'takeback_J4_0', 'the Hydroseal take-back candidate', cand);
  w.loose = OB.takeBack(w.loose, cand, at(30, 16, 50));
  DL.recordTakeBack(w.day, { nowIso: isoAt(30, 16, 50), jobId: 'J4', item: 'Hydroseal', place: 'Carrier International', looseId: cand.id });
  const b = Summary.build(w.day, { jobs: w.jobs, places, loose: w.loose, sum: figures(w, 148.9) });
  ok(!b.groups.Delivered.some((l) => /Hydroseal/.test(l)) && b.groups.Delivered.length === 4, 'taken back: not under Delivered', b.groups.Delivered);
  ok(JSON.stringify(b.groups['Not accepted']) === JSON.stringify(['• Hydroseal: Sin Hai Cheong (M) → Carrier International']), 'taken back: "• Hydroseal: Sin Hai Cheong (M) → Carrier International" under Not accepted', b.groups['Not accepted']);
  ok(JSON.stringify(b.groups['Still with me']) === JSON.stringify(['• Hydroseal', '• 3 invoice do, to sign only → Futuristic Store Fixtures (tomorrow)', '• Ball → CL Hardware (tomorrow)']), 'taken back: "• Hydroseal" under Still with me (collected first)', b.groups['Still with me']);
  const txt = Summary.text(w.day, { jobs: w.jobs, places, loose: w.loose, sum: figures(w, 148.9) });
  ok(txt.indexOf('\n\nNot accepted\n') > txt.indexOf('\n\nStill with me\n') && txt.indexOf('\n\nCancelled\n') > txt.indexOf('\n\nNot accepted\n'), 'group order: Delivered, Collected only, Still with me, Not accepted, Cancelled');
}
// ---------- a Signed DO, an item dropped off, empty groups left out ----------
{
  const w = world();
  w.loose = OB.addSignedDo(w.loose, { proofId: 'p1', customer: 'Kumpulan Jebco (M)', place: 'Kumpulan Jebco (M)', at: at(30, 11, 24) });
  w.loose = OB.dropOff(w.loose, 'loose_J6', at(30, 17, 0), 'Office');
  const b = Summary.build(w.day, { jobs: w.jobs, places, loose: w.loose, sum: figures(w, 148.9) });
  ok(b.groups['Collected only'].length === 0, 'a just-collect item dropped off before End day is not "with me"', b.groups['Collected only']);
  ok(b.groups['Still with me'][b.groups['Still with me'].length - 1] === '• Signed DO: Kumpulan Jebco (M)', 'Signed DOs last: "• Signed DO: Kumpulan Jebco (M)"', b.groups['Still with me']);
  const txt = Summary.text(w.day, { jobs: w.jobs, places, loose: w.loose, sum: figures(w, 148.9) });
  ok(txt.indexOf('Collected only') < 0 && txt.indexOf('Not accepted') < 0, 'empty groups are omitted (no header)');
}
// ---------- one stop, under an hour ----------
ok(Summary.totalsLine(1, 0.4, 45) === '1 stop · 0 km · 0 h 45 min out', '"1 stop", km rounded, H h MM', Summary.totalsLine(1, 0.4, 45));
ok(Summary.headLine(at(30, 7, 5)) === 'Day done 07:05 · 30 Nov', 'head line: HH:MM · D Mon', Summary.headLine(at(30, 7, 5)));

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

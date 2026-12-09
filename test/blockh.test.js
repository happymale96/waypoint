'use strict';
// Block H: the done card's time (Reached.doneLine: the time on site alone, else the done time) and "Sdn Bhd" out of the text sent
// to the group (summary.js; stored names untouched). Undo-vs-time on the card is covered by tools/smoke-blockg.js.
// Run: TZ=Asia/Kuala_Lumpur node test/blockh.test.js
const Clock = require('../clock.js');
const DL = require('../daylog.js');
const OB = require('../onboard.js');
const Summary = require('../summary.js');
const Reached = require('../reached.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const eq = (a, b, name) => ok(a === b, name + ' (' + JSON.stringify(a) + ')', { got: a, want: b });

// ---------- Part 1c: the done card's time ----------
console.log('Part 1c: the done card time');
const d1 = (h, m, s) => new Date(2026, 11, 1, h, m, s || 0).getTime();
const iso = (ms) => new Date(ms).toISOString();
eq(Reached.doneLine({ reachedAt: d1(14, 7, 0), doneAt: iso(d1(14, 32, 0)) }, Clock.hm), '25 min', 'reached 14:07:00, done 14:32:00');
eq(Reached.doneLine({ reachedAt: d1(13, 20, 0), doneAt: iso(d1(14, 32, 0)) }, Clock.hm), '1 h 12 min', 'reached 13:20:00, done 14:32:00');
eq(Reached.doneLine({ reachedAt: d1(12, 27, 0), doneAt: iso(d1(14, 32, 0)) }, Clock.hm), '2 h 05 min', 'reached 12:27:00, done 14:32:00');
eq(Reached.doneLine({ reachedAt: d1(14, 31, 40), doneAt: iso(d1(14, 32, 0)) }, Clock.hm), '0 min', 'reached 14:31:40, done 14:32:00 (20 s rounds to 0)');
eq(Reached.doneLine({ reachedAt: d1(14, 40, 0), doneAt: iso(d1(14, 32, 0)) }, Clock.hm), '0 min', 'reached 14:40:00, done 14:32:00 (never below 0)');
eq(Reached.doneLine({ doneAt: iso(d1(16, 40, 0)) }, Clock.hm), '4:40 pm', 'no reached, done 16:40:00');
eq(Reached.doneLine({ reachedAt: iso(d1(14, 7, 0)), doneAt: iso(d1(14, 32, 0)) }, Clock.hm), '25 min', 'a Reached time stored as an ISO string');
ok(!/done|on site/.test(Reached.doneLine({ reachedAt: d1(14, 7), doneAt: iso(d1(14, 32)) }, Clock.hm) + Reached.doneLine({ doneAt: iso(d1(16, 40)) }, Clock.hm)), 'no "done", no "on site"');
eq(Reached.onSiteText(d1(14, 7), d1(14, 32)), '25 min on site', 'onSiteText is unchanged');

// ---------- Part 2: Sdn Bhd out of the group text ----------
console.log('Part 2: Sdn Bhd out of the group text');
const at = (h, m) => new Date(2026, 11, 1, h, m, 0).getTime();
const isoAt = (h, m) => iso(at(h, m));
const NAMES = { CI: 'Carrier International Sdn Bhd', KJ: 'Kumpulan Jebco (M) Sdn. Bhd.', EP: 'Eastern Press S/B', SB: 'Sdn Bhd', XO: 'Xora Asia Bhd', HOME: 'Home' };
const places = {};
Object.keys(NAMES).forEach((k, i) => { places[k] = { id: k, name: NAMES[k], lat: 3.1 + i / 100, lng: 101.6 + i / 100, type: k === 'EP' || k === 'XO' ? 'supplier' : 'factory', dwellMin: 15 }; });
const nameOf = (id) => NAMES[id];
const job = (id, o) => Object.assign({ id, pickups: [], inHandItem: '', deliveryPlaceId: null, errandPlaceId: null, notes: '', urgent: false, status: 'pending', doneAt: null, createdAt: isoAt(7, 0) }, o);
function world() {
  const J1 = job('J1', { inHandItem: 'Panel', deliveryPlaceId: 'CI' });                                   // Delivered
  const J2 = job('J2', { inHandItem: 'Bolt', deliveryPlaceId: 'SB' });                                    // Delivered, a place named "Sdn Bhd"
  const J3 = job('J3', { pickups: [{ placeId: 'EP', item: 'Belt sample', done: false }] });               // Collected only
  const J4 = job('J4', { inHandItem: 'Fuse', deliveryPlaceId: 'KJ' });                                    // Still with me (tomorrow)
  const J5 = job('J5', { pickups: [{ placeId: 'XO', item: 'Hydroseal', done: false }], deliveryPlaceId: 'CI' }); // delivered, then not accepted
  const J6 = job('J6', { pickups: [{ placeId: 'XO', item: 'Tape', done: false }], deliveryPlaceId: 'KJ' });      // cancelled
  let jobs = [J1, J2, J3, J4, J5, J6];
  const day = DL.newDay({ date: '2026-12-01', driverId: 'Calvin' });
  DL.recordPlan(day, { nowIso: isoAt(9, 0), start: places.HOME, departAtIso: isoAt(9, 30), jobs, places, stopOrder: ['CI', 'SB', 'EP', 'XO', 'KJ'] });
  const done = (stopId, h, m, actions) => {
    const t = isoAt(h, m);
    DL.recordDone(day, { nowIso: t, stopId, actions, places });
    actions.forEach((a) => {
      const j = jobs.find((x) => x.id === a.jobId);
      if (a.kind === 'pickup') { const p = j.pickups.find((q) => q.placeId === stopId); p.done = true; p.doneAt = t; if (!j.deliveryPlaceId) { j.status = 'done'; j.doneAt = t; } }
      else { j.status = 'done'; j.doneAt = t; }
    });
  };
  done('XO', 10, 0, [{ jobId: 'J5', kind: 'pickup', item: 'Hydroseal' }]);
  done('CI', 10, 30, [{ jobId: 'J1', kind: 'deliver', item: '' }, { jobId: 'J5', kind: 'deliver', item: 'Hydroseal' }]);
  done('SB', 11, 0, [{ jobId: 'J2', kind: 'deliver', item: '' }]);
  done('EP', 11, 30, [{ jobId: 'J3', kind: 'pickup', item: 'Belt sample' }]);
  DL.recordCancel(day, { nowIso: isoAt(12, 0), jobId: 'J6', item: 'Tape', place: NAMES.KJ });
  jobs.find((x) => x.id === 'J6').status = 'cancelled';
  let loose = OB.addForJob([], jobs.find((x) => x.id === 'J3'), { nameOf, at: at(11, 30) });
  loose = OB.addSignedDo(loose, { proofId: 'p1', customer: NAMES.KJ, place: NAMES.KJ, at: at(10, 30) });
  loose = OB.addInvoice(loose, { proofId: 'pc1', supplier: NAMES.EP, at: at(11, 30) });
  const cand = OB.takeBackCandidates({ jobs, loose }, { day, nameOf, dateKey: DL.dateKey }).find((c) => c.jobId === 'J5');
  if (cand) {
    loose = OB.takeBack(loose, cand, at(12, 30));
    DL.recordTakeBack(day, { nowIso: isoAt(12, 30), jobId: 'J5', item: 'Hydroseal', place: NAMES.CI, looseId: cand.id });
  }
  day.closed = true; day.endedAt = isoAt(17, 0); day.closedAt = day.endedAt;
  return { day, jobs, loose, took: !!cand };
}
{
  const w = world();
  ok(w.took, 'the delivered Hydroseal can be taken back (setup)');
  const got = Summary.lines(w.day, { jobs: w.jobs, places, loose: w.loose }).map((l) => l.text).join('\n');
  const L = got.split('\n');
  const has = (line, name) => ok(L.indexOf(line) >= 0, name + ': "' + line + '"', L);
  has('• Carrier International: Panel', 'Delivered: "Carrier International Sdn Bhd" -> "Carrier International"');
  has('• Sdn Bhd: Bolt', 'a place literally named "Sdn Bhd" stays "Sdn Bhd"');
  has('• Eastern Press: Belt sample', 'Collected only: "Eastern Press S/B" -> "Eastern Press"');
  has('• Kumpulan Jebco (tomorrow): Fuse', 'Still with me: "Kumpulan Jebco (M) Sdn. Bhd." -> "Kumpulan Jebco" (suffix, then two words: item 74)');
  has('• Signed DO: Kumpulan Jebco', 'Signed DO: the customer without the suffix');
  has('• Invoice: Eastern Press', 'Invoice: the supplier without the suffix');
  has('• Carrier International: Hydroseal', 'Not accepted: the place without the suffix');
  has('• Kumpulan Jebco: Tape', 'Cancelled: the place without the suffix');
  ok(!/Sdn\.? ?Bhd\.?(?!$)| S\/B|Asia Bhd/i.test(L.filter((l) => l !== '• Sdn Bhd: Bolt').join('\n')), 'no other line carries a company suffix', L);
  // stored names are untouched
  ok(w.day.places && Object.keys(w.day.places).every((k) => !NAMES[k] || w.day.places[k].name === NAMES[k]), 'the day record keeps the stored names');
  ok(places.CI.name === 'Carrier International Sdn Bhd' && places.KJ.name === 'Kumpulan Jebco (M) Sdn. Bhd.', 'the places keep their stored names');
  // items are never touched
  const w2 = world();
  w2.jobs.find((x) => x.id === 'J4').inHandItem = 'Seal Bhd';
  (w2.day.jobsSnap || {}).J4 && (w2.day.jobsSnap.J4.inHandItem = 'Seal Bhd');
  const t2 = Summary.lines(w2.day, { jobs: w2.jobs, places, loose: w2.loose }).map((l) => l.text).join('\n');
  ok(t2.split('\n').indexOf('• Kumpulan Jebco (tomorrow): Seal Bhd') >= 0, 'an item name keeps its words ("Seal Bhd")', t2.split('\n'));
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

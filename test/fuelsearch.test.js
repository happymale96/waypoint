'use strict';
// Item 59 (7 Dec 2026): every fuel search is kept in that day's record (day.fuelSearches) so a past search can be checked from
// Export JSON: the route it used, the shortlist with in / out / direct / added minutes and the estimate it was ranked by, what
// he did (added which, after how many Next best taps, or cancelled), and at the fuel stop's DONE the real times.
// Run as its own node script: node test/fuelsearch.test.js
// Worked numbers (the 26 Nov Nilai case of test/fueldetour.test.js): live point O -> Office F, Caltex Pajam S:
// in O>S 11, out S>F 43, direct O>F 42 -> added 11 + 43 - 42 = 12. A second station T on the leg F -> Home: 6 + 25 - 23 = 8.
const Fuel = require('../fuel.js');
const DL = require('../daylog.js');

const PINNED = Date.UTC(2026, 10, 26, 3, 14, 0); // 26 Nov 2026 11:14 MYT
Date.now = () => PINNED;

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const key = (p) => p.lat.toFixed(5) + ',' + p.lng.toFixed(5);
const k = (p) => Object.assign({}, p, { key: key(p) });

const O = k({ role: 'origin', id: 'live', name: 'your location', lat: 2.8230, lng: 101.8055 });
const F = k({ role: 'stop', id: 'office', name: 'Office (L-Tech)', lat: 3.09941, lng: 101.73900, urgent: false });
const H = k({ role: 'end', id: 'end', name: 'Home (Bloomsvale)', lat: 3.0757673, lng: 101.6609445 });
const S = k({ placeId: 'caltexPajam', name: 'Caltex Pajam', address: 'Mantin', lat: 2.8100, lng: 101.8290, fuel: true });
const T = k({ placeId: 'caltexT', name: 'Caltex Jalan Klang Lama', lat: 3.0900, lng: 101.6900, fuel: true });
const pts = [O, F, H];
const legs = [{ index: 0, from: 0, to: 1 }, { index: 1, from: 1, to: 2 }];
const times = new Map([[O.key + '>' + S.key, 11], [S.key + '>' + F.key, 43], [O.key + '>' + F.key, 42], [F.key + '>' + T.key, 6], [T.key + '>' + H.key, 25], [F.key + '>' + H.key, 23]]);
// rows as realTimeShortlist returns them, in the order the sheet shows them (real added minutes ascending): T (+8), S (+12)
const sorted = [
  { station: T, a: F, b: H, legIndex: 1, detourMin: 8, order: 1 },
  { station: S, a: O, b: F, legIndex: 0, detourMin: 12, order: 0 },
];
const stages = { at: '2026-11-26T03:14:00.000Z', brand: 'Caltex', routePoints: 3, searchPoints: 9, searched: 9, found: 14, afterFilter: 5, afterMerge: 2, candidates: 4, shortlisted: 2, timed: 2, requests: 6, reused: false };
const estAdded = (c) => (c.station === S ? 9.04 : 5.96);

console.log('A. Fuel.searchRecord');
const rec = Fuel.searchRecord({ at: '2026-11-26T03:14:00.000Z', brand: 'Caltex', change: false, reused: false, pts, legs, stages, sorted, times, estAdded });
ok(rec.v === 1 && rec.brand === 'Caltex' && rec.change === false && rec.reused === false && rec.at === '2026-11-26T03:14:00.000Z', 'version, brand, change, reused, time', rec);
ok(rec.route.length === 3 && rec.route.map((p) => p.role).join() === 'origin,stop,end' && rec.route[1].name === 'Office (L-Tech)' && rec.route[0].lat === 2.8230, 'the remaining route: origin, each stop, the end, with names and positions', rec.route);
ok(rec.legs.join() === '0,1', 'the allowed legs', rec.legs);
ok(rec.stages.found === 14 && rec.stages.afterMerge === 2 && rec.stages.requests === 6 && rec.stages !== stages, 'the stage counts (a copy)', rec.stages);
const s1 = rec.shortlist[0], s2 = rec.shortlist[1];
ok(rec.shortlist.length === 2 && s1.rank === 1 && s1.name === 'Caltex Jalan Klang Lama' && s2.rank === 2 && s2.name === 'Caltex Pajam', 'the shortlist in the order shown, ranked 1..n');
ok(s2.inMin === 11 && s2.outMin === 43 && s2.directMin === 42 && s2.addedMin === 12, 'Caltex Pajam: in 11, out 43, direct 42, added 12 (11 + 43 - 42)', s2);
ok(s1.inMin === 6 && s1.outMin === 25 && s1.directMin === 23 && s1.addedMin === 8, 'the other: in 6, out 25, direct 23, added 8', s1);
ok(s2.from === 0 && s2.to === 1 && s2.between.join('|') === 'your location|Office (L-Tech)' && s1.from === 1 && s1.to === 2, 'which two route points each station sits between', [s1.between, s2.between]);
ok(s2.estAddedMin === 9 && s1.estAddedMin === 6, 'the estimate each was ranked by, to 0.1 min (9.04 -> 9, 5.96 -> 6)', [s1.estAddedMin, s2.estAddedMin]);
ok(s2.placeId === 'caltexPajam' && s2.lat === 2.81 && s2.address === 'Mantin', 'station id, position and address', s2);
ok(rec.outcome === null && rec.addedRank === null && rec.nextBestTaps === 0 && rec.actual === null, 'outcome fields start empty');

console.log('B. a missing leg and an empty search');
const t2 = new Map(times); t2.delete(O.key + '>' + F.key);
const rec2 = Fuel.searchRecord({ pts, legs, stages, sorted: [{ station: S, a: O, b: F, legIndex: 0, detourMin: null }], times: t2 });
ok(rec2.shortlist[0].directMin === null && rec2.shortlist[0].addedMin === null && rec2.shortlist[0].inMin === 11 && rec2.shortlist[0].estAddedMin === null, 'a leg not fetched is null, never 0', rec2.shortlist[0]);
const rec3 = Fuel.searchRecord({ pts, legs });
ok(Array.isArray(rec3.shortlist) && rec3.shortlist.length === 0 && rec3.stages && JSON.stringify(rec3).indexOf('undefined') < 0, 'a cancelled search before the shortlist: empty shortlist, no undefined');

console.log('C. DayLog.recordFuelSearch / fuelSearchDone');
const day = DL.newDay({ date: '2026-11-26' });
ok(!('fuelSearches' in day), 'newDay() is unchanged (the list is made on first use)');
const cancelled = Object.assign(Fuel.searchRecord({ pts, legs, stages, sorted, times }), { outcome: 'cancelled', nextBestTaps: 1 });
const added = Object.assign(Fuel.searchRecord({ pts, legs, stages, sorted, times }), { outcome: 'added', addedRank: 2, nextBestTaps: 1 });
DL.recordFuelSearch(day, cancelled);
DL.recordFuelSearch(day, added);
ok(day.fuelSearches.length === 2 && day.events.length === 0, 'two searches kept; no event added (nothing that reads events sees them)');
ok(!DL.hasActivity(day), 'a fuel search alone is not activity to close');
const r = DL.fuelSearchDone(day, { placeId: 'caltexPajam', name: 'Caltex Pajam', doneAt: '2026-11-26T03:40:00.000Z', reachedAt: Date.UTC(2026, 10, 26, 3, 32), reachedSource: 'auto', navStartedAt: Date.UTC(2026, 10, 26, 3, 15), prevStopId: 'pN', prevDoneAt: '2026-11-26T03:01:00.000Z', nextStopId: 'office' });
ok(r === added && added.actual && cancelled.actual === null, 'the real times go on the added search, not the cancelled one');
ok(added.actual.navAt === '2026-11-26T03:15:00.000Z' && added.actual.reachedAt === '2026-11-26T03:32:00.000Z' && added.actual.reachedSource === 'auto' && added.actual.doneAt === '2026-11-26T03:40:00.000Z', 'left (nav tap), Reached, Done', added.actual);
ok(added.actual.prevStopId === 'pN' && added.actual.prevDoneAt === '2026-11-26T03:01:00.000Z' && added.actual.nextStopId === 'office', 'the stop before (with its done time) and the next stop', added.actual);
ok(DL.fuelSearchDone(day, { placeId: 'other', name: 'Caltex Elsewhere', doneAt: 'x' }) === null, 'a station no search added: nothing written');
const byName = Object.assign(Fuel.searchRecord({ pts, legs, sorted: [{ station: Object.assign({}, S, { placeId: null }), a: O, b: F, detourMin: 12 }], times }), { outcome: 'added', addedRank: 1 });
DL.recordFuelSearch(day, byName);
ok(DL.fuelSearchDone(day, { placeId: null, name: 'Caltex Pajam', doneAt: '2026-11-26T05:00:00.000Z', reachedAt: null, navStartedAt: null }) === byName && byName.actual.reachedAt === null, 'no station id: matched by name; a missing Reached stays null');

console.log('D. Export / Import carry it');
const back = DL.importPayload(JSON.parse(JSON.stringify(DL.exportPayload({ '2026-11-26': day }, [], {})))).records[0];
ok(back.fuelSearches.length === 3 && back.fuelSearches[1].shortlist[1].addedMin === 12 && back.fuelSearches[1].actual.nextStopId === 'office', 'the day record round-trips through Export / Import JSON with every search');

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

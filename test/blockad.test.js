// Block AD (road note 79): which side of the road, driving order, and the Google search memory. Pure checks on fuel.js.
const assert = require('assert');
const Fuel = require('../fuel.js');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const near = (a, b, e) => Math.abs(a - b) <= (e || 0.005);
// A road going NORTH from (3.0000, 101.6000) for ~2.2 km, then EAST for ~2.2 km. 0.001 deg ~ 0.111 km.
const road = [{ lat: 3.0, lng: 101.6 }, { lat: 3.02, lng: 101.6 }, { lat: 3.02, lng: 101.62 }];
// going north, LEFT is west (smaller lng)
let i = Fuel.sideOf({ lat: 3.01, lng: 101.599 }, road);
ok(i.side === 'left' && near(i.offKm, 0.111) && near(i.alongKm, 1.112, 0.01) && !i.behind, 'west of a northbound road is left');
i = Fuel.sideOf({ lat: 3.01, lng: 101.601 }, road);
ok(i.side === 'right' && near(i.offKm, 0.111), 'east of a northbound road is right');
// going east, LEFT is north (larger lat)
i = Fuel.sideOf({ lat: 3.021, lng: 101.61 }, road);
ok(i.side === 'left' && near(i.alongKm, 2.224 + 1.110, 0.02), 'north of an eastbound road is left, chainage runs on');
i = Fuel.sideOf({ lat: 3.019, lng: 101.61 }, road);
ok(i.side === 'right', 'south of an eastbound road is right');
i = Fuel.sideOf({ lat: 2.999, lng: 101.5995 }, road);
ok(i.behind === true, 'a point before the road start is behind');
ok(Fuel.sideOf({ lat: 3, lng: 101 }, null) === null && Fuel.sideOf({ lat: 3, lng: 101 }, [road[0]]) === null, 'no road: null');
// reversed road: the same west point is now on the right
i = Fuel.sideOf({ lat: 3.01, lng: 101.599 }, [road[1], road[0]]);
ok(i.side === 'right', 'the same pin is on the right when driving the other way');
// onSide: left, <= 0.2 km, not behind, whatever the minutes, AND a yes that he can turn in and straight out (road note 120: info.ok)
const L = (off, along) => ({ side: 'left', offKm: off, alongKm: along, behind: false, ok: true });
ok(Fuel.onSide({ detourMin: 1.9 }, L(0.04, 1)) === true, 'Taman Segar-like: +1.9, 40 m');
ok(Fuel.onSide({ detourMin: 4 }, L(0.2, 1)) === true, 'exactly +4 and 200 m counts');
ok(Fuel.onSide({ detourMin: 10 }, L(0.05, 1)) === true, 'road note 103: 50 m at +10 is on-side now');
ok(Fuel.onSide({ detourMin: 8.3 }, L(0.04, 1)) === true && Fuel.onSide({ detourMin: 11.8 }, Object.assign(L(0.05, 1), { ok: false })) === false, 'the 17 Dec Sungai Besi row (+8.3, a yes) is on-side; Jalan Besar (+11.8, his no of 22 Dec) is not');
ok(Fuel.onSide({ detourMin: 2 }, L(0.21, 1)) === false, '210 m: not on-side');
ok(Fuel.onSide({ detourMin: 2 }, { side: 'right', offKm: 0.03, alongKm: 1, behind: false, ok: true }) === false, 'right side: no');
ok(Fuel.onSide({ detourMin: 0 }, Object.assign(L(0.03, 1), { ok: null })) === false && Fuel.onSide({ detourMin: 0 }, Object.assign(L(0.03, 1), { ok: undefined })) === false, 'no verdict: not on-side');
ok(Fuel.onSide({ detourMin: null }, L(0.03, 1)) === true, 'no figure but left and close: on-side (the row reads time not available)');
ok(Fuel.onSide({ detourMin: 1 }, null) === false, 'a leg with no road: no');
ok(Fuel.onSide({ detourMin: 1 }, Object.assign(L(0.03, 0), { behind: true })) === false, 'behind: no');
// groupRows: driving order for on-side, minutes for the rest
const rows = [
  { id: 'far0', legIndex: 0, detourMin: 1.0, order: 0 }, { id: 'near0', legIndex: 0, detourMin: 3.0, order: 1 },
  { id: 'leg2', legIndex: 2, detourMin: 0.5, order: 2 }, { id: 'right', legIndex: 0, detourMin: 0.2, order: 3 },
  { id: 'slow', legIndex: 1, detourMin: 9, order: 4 }, { id: 'nofig', legIndex: 0, detourMin: null, order: 5 },
  { id: 'mid', legIndex: 1, detourMin: 6, order: 6 },
];
const infos = { far0: L(0.05, 7.5), near0: L(0.03, 1.2), leg2: L(0.1, 0.4), right: { side: 'right', offKm: 0.02, alongKm: 2, behind: false, ok: true }, slow: L(0.05, 3), nofig: L(0.05, 3), mid: null };
const g = Fuel.groupRows(rows, (r) => infos[r.id]);
ok(g.on.map((r) => r.id).join() === 'near0,nofig,far0,slow,leg2', 'on-side (option A: slow +9 and nofig join): leg 0 nearest first, then later legs: ' + g.on.map((r) => r.id).join());
ok(g.other.map((r) => r.id).join() === 'right,mid', 'other: right side and no road: ' + g.other.map((r) => r.id).join());
ok(g.on[0].info.alongKm === 1.2, 'rows carry info');
ok(Fuel.groupRows([], null).on.length === 0, 'empty');
// sideRankKey: likely on-side first in driving order, then the rest by distance off the road
const shapes = [road, null];
const YES = () => true;
const kA = Fuel.sideRankKey({ station: { lat: 3.01, lng: 101.599 }, legIndex: 0, a: road[0], b: road[2] }, shapes, YES);
const kB = Fuel.sideRankKey({ station: { lat: 3.015, lng: 101.599 }, legIndex: 0, a: road[0], b: road[2] }, shapes, YES);
const kR = Fuel.sideRankKey({ station: { lat: 3.01, lng: 101.6005 }, legIndex: 0, a: road[0], b: road[2] }, shapes, YES);
const kN = Fuel.sideRankKey({ station: { lat: 3.01, lng: 101.6 }, legIndex: 1, a: road[0], b: road[1] }, shapes, YES);
ok(Fuel.sideRankKey({ station: { lat: 3.01, lng: 101.599 }, legIndex: 0, a: road[0], b: road[2] }, shapes, () => false) >= 1e6, 'a left station with a no takes no on-side place');
ok(kA < kB && kB < 1e6 && kR >= 1e6 && kN >= 1e6, 'left-side candidates rank first, nearer first');
// Google search memory
const DAY = 86400000, now = 1800000000000;
const log = Fuel.addSearched([], [{ lat: 3.0, lng: 101.6 }], now - 5 * DAY);
ok(log.length === 1 && log[0].at === now - 5 * DAY, 'logged');
const pts = [{ lat: 3.0, lng: 101.6 }, { lat: 3.015, lng: 101.6 }, { lat: 3.03, lng: 101.6 }];
ok(Fuel.unsearched(pts, log, now).length === 1, '0 km and 1.7 km covered, 3.3 km not');
ok(Fuel.unsearched(pts, log, now + 56 * DAY).length === 3, 'after 60 days everything is asked again');
ok(Fuel.unsearched(pts, [], now).length === 3 && Fuel.unsearched(pts, null, now).length === 3, 'empty log: all asked');
const log2 = Fuel.addSearched(log, pts, now + 56 * DAY);
ok(log2.length === 3 && log2.every((e) => e.at === now + 56 * DAY), 'old entries pruned at the next search');
const big = Fuel.addSearched([], Array.from({ length: 700 }, (_, k) => ({ lat: 3 + k * 0.01, lng: 101 })), now);
ok(big.length === 600 && near(big[599].lat, 3 + 6.99), 'capped at 600, newest kept');
ok(Fuel.unsearched(pts, [{ lat: 3.0, lng: 101.6, at: now + DAY }], now).length === 3, 'an entry stamped in the future is ignored');
console.log('blockad.test.js: ' + n + ' checks passed');

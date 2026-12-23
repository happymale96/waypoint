// Block 8 (23 Dec 2026): road note 120 (which stations he can turn into and straight out of), 121 (bare names), 122 (the office's
// "collected" and his DONE). Pure checks; no real customer or station-dealer name.
const assert = require('assert');
const Fuel = require('../fuel.js');
const P = require('../providers.js');
const N = require('../notion.js');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const near = (a, b, e) => Math.abs(a - b) <= (e || 0.01);
// a straight road NORTH, 10 km (0.01 deg = 1.112 km), a point every ~56 m
const line = (lat0, lat1, lng) => { const out = []; const k = Math.round(Math.abs(lat1 - lat0) / 0.0005); for (let i = 0; i <= k; i++) out.push({ lat: lat0 + (lat1 - lat0) * i / k, lng }); return out; };
const road = line(3.0, 3.09, 101.6);
const at = (km, offM) => ({ lat: 3.0 + km / 111.19, lng: 101.6 - offM / 111190 / Math.cos(3.04 * Math.PI / 180) });

// ---------- the hop ----------
let st = at(5, 100), i = Fuel.sideOf(st, road), h = Fuel.hopOf(i, road);
ok(Fuel.leftNear(i) && near(i.offKm, 0.1, 0.002), '100 m left');
ok(h.full && near(h.roadKm, 2.2) && near(Fuel.haversineKm(h.from, h.to), 2.2) && h.heading === 0, 'the hop: 1.5 km before to 0.7 km after, heading north');
ok(near(i.alongKm - Fuel.sideOf(h.from, road).alongKm, 1.5) && near(Fuel.sideOf(h.to, road).alongKm - i.alongKm, 0.7), 'its two ends stand on the road');
h = Fuel.hopOf(Fuel.sideOf(at(0.6, 100), road), road);
ok(!h.full && near(h.roadKm, 1.3), 'a station 0.6 km after the start: the hop starts at the start, and is not a full one');
h = Fuel.hopOf(Fuel.sideOf(at(9.8, 50), road), road);
ok(!h.full && h.roadKm < 2.2, 'a station just before the end: cut at the end');
ok(Fuel.hopOf(i, null) === null, 'no road: no hop');
const H = { roadKm: 2.2 };
ok(Fuel.hopVerdict(H, 2500).ok === true && Fuel.hopVerdict(H, 2501).ok === false, '+0.300 km is a yes, +0.301 a no');
ok(Fuel.hopVerdict(H, 2150).ok === true && Fuel.hopVerdict(H, 2149).ok === null, '50 m shorter still counts, 51 m shorter is not trusted');
ok(Fuel.hopVerdict(H, null).ok === null && Fuel.hopVerdict(H, NaN).ok === null, 'no answer: null');
// the measured figures of 23 Dec (extra metres at 1.5 km) against his answers: only Sungai Besi southbound differs
const MEAS = [[71587, 177, 3698], [4274, 131, 17121], [4352, 357, 2056], [70220, 330, 558], [4071, 353, 16], [4291, 271, 97], [70988, 165, 223], [4078, 266, 440], [4396, 190, 27], [4020, 0, 181], [4328, 174, 112], [4342, 332, 117],
  [4218, 17, 530], [9380, 127, 0], [71587, 2, 11060], [4194, 336, 108], [4007, 149, 13], [4335, 136, 222], [4125, 244, 65], [4047, 269, 77], [4212, 89, 63]];
const diff = MEAS.filter(([id, dir, m]) => { const e = Fuel.HIS_SIDE.find((x) => x.id === id && x.dir === dir); return e.ok !== Fuel.hopVerdict(H, 2200 + m).ok; });
ok(diff.length === 1 && diff[0][0] === 71587 && diff[0][1] === 177, 'the cut agrees with him on 20 of the 21 built in');

// ---------- his own answers ----------
ok(Fuel.HIS_SIDE.length === 21 && Fuel.HIS_SIDE.filter((x) => x.ok).length === 15, '21 built in, 15 yes');
const ids = new Set(Fuel.officialList('Caltex').map((s) => s.id));
ok(Fuel.HIS_SIDE.every((x) => ids.has(x.id)), 'every id is on the list');
const S = (id) => ({ listId: id });
ok(Fuel.hisAnswer(S(71587), 180, 0.045) === true && Fuel.hisAnswer(S(71587), 0, 0.13) === false, 'Sungai Besi: southbound yes, northbound no');
ok(Fuel.hisAnswer(S(71587), 268, 0.059) === null, 'Sungai Besi from a third road: not answered');
ok(Fuel.hisAnswer(S(4274), 131, 0.09) === null, 'the same direction but another road (47 m further off): not answered');
ok(Fuel.hisAnswer(S(4291), 271, 0.012) === true && Fuel.hisAnswer(S(4291), 271, 0.023) === null, '4291: yes from his road; the highway 11 m further, same direction, is left to TomTom');
ok(Fuel.hisAnswer({ listId: null }, 0, 0) === null && Fuel.hisAnswer({}, 0, 0) === null, 'a station not on the list: none');

// ---------- the kept answers ----------
const T = 1800000000000, DAY = 86400000;
let log = Fuel.addSide([], at(5, 100), 0, 0.1, true, 0.05, T);
ok(Fuel.keptSide(log, at(5, 100), 10, 0.103, T + DAY).ok === true, 'kept: same station, direction, road');
ok(Fuel.keptSide(log, at(5, 100), 180, 0.1, T) === null && Fuel.keptSide(log, at(5, 100), 0, 0.111, T) === null, 'other direction, or a road 11 m further: not kept');
ok(Fuel.keptSide(log, at(5, 100), 0, 0.1, T + 181 * DAY) === null, 'older than 180 days: asked again');
log = Fuel.addSide(log, at(5, 100), 2, 0.101, false, 0.9, T + DAY);
ok(log.length === 1 && log[0].ok === false, 'a new answer replaces the old one');

// ---------- one search ----------
(async () => {
  const R2 = line(3.09, 3.2, 101.6);
  const shapes = [road, R2, null];
  const mk = (placeId, p, legIndex, listId) => ({ station: Object.assign({ placeId, listId: listId === undefined ? null : listId }, p), legIndex, a: {}, b: {} });
  const c = [mk('yes', at(5, 100), 0), mk('no', at(3, 100), 0), mk('none', at(7, 60), 0), mk('short', at(0.5, 60), 0), mk('right', at(4, -60), 0), mk('far', at(4, 300), 0), mk('noroad', at(5, 100), 2), mk('leg1', { lat: 3.15, lng: 101.5993 }, 1), mk('odd', at(6, 80), 0)];
  const asked = [];
  const ask = async (hop, s) => { asked.push(s.placeId); return s.placeId === 'no' ? 9000 : s.placeId === 'none' ? null : s.placeId === 'odd' ? hop.roadKm * 1000 - 400 : hop.roadKm * 1000 + 40; };
  let r = await Fuel.sideVerdicts(c, shapes, [], ask, T);
  const v = (id, leg) => r.verdicts.get(id + '|' + (leg || 0));
  ok(asked.join() === 'short,no,yes,odd,none,leg1', 'asked: only left and near, in driving order: ' + asked.join());
  ok(v('yes').ok === true && v('no').ok === false && v('none').ok === null && v('odd').ok === null && v('short').ok === true && v('leg1', 1).ok === true, 'yes / no / no answer / not trusted / short / next leg');
  ok(!r.verdicts.has('right|0') && !r.verdicts.has('far|0') && !r.verdicts.has('noroad|2'), 'right, far or no road: no verdict');
  ok(r.log.length === 3 && r.log.every((e) => e.k !== undefined), 'kept: yes, no, leg1; not the short hop, the missing or the untrusted one');
  asked.length = 0;
  const r2 = await Fuel.sideVerdicts(c, shapes, r.log, ask, T + DAY);
  ok(asked.join() === 'short,odd,none' && r2.verdicts.get('yes|0').by === 'kept' && r2.verdicts.get('no|0').ok === false, 'the next search asks only what was not kept');
  // the cap, and TomTom refusing
  const many = Array.from({ length: 15 }, (_, k) => mk('m' + k, at(1.6 + k * 0.4, 50), 0));
  r = await Fuel.sideVerdicts(many, shapes, [], async (hop) => hop.roadKm * 1000, T);
  ok(r.asked === Fuel.MAX_HOPS && r.unasked === 3 && r.verdicts.get('m14|0').ok === null, 'at most 12 hops; the furthest 3 stay without a verdict');
  let calls = 0;
  r = await Fuel.sideVerdicts(many, shapes, [], async () => { calls++; const e = new Error('x'); e.kind = 'limit'; throw e; }, T);
  ok(calls <= 4 && r.log.length === 0 && [...r.verdicts.values()].every((x) => x.ok === null), 'TomTom refuses: it stops asking, nothing kept');
  // his answer beats TomTom and asks nothing
  const sb = mk('sb', at(5, 40), 0, 71587), nb = Fuel.HIS_SIDE.find((x) => x.id === 71587 && x.dir === 2);
  sb.station = Object.assign({}, sb.station, at(5, nb.offM));
  calls = 0; r = await Fuel.sideVerdicts([sb], shapes, [], async () => { calls++; return 2200; }, T);
  ok(calls === 0 && r.verdicts.get('sb|0').ok === false && r.verdicts.get('sb|0').by === 'own', 'his own answer decides, TomTom is not asked');

  // ---------- the request ----------
  const u = new URL(P.hopUrl({ lat: 3, lng: 101 }, { lat: 3.01, lng: 101 }, { lat: 3.02, lng: 101 }, 12.4, 'KEY'));
  ok(u.pathname === '/routing/1/calculateRoute/3.000000,101.000000:3.010000,101.000000:3.020000,101.000000/json', 'three points: from, station, to');
  ok(u.searchParams.get('traffic') === 'false' && u.searchParams.get('vehicleHeading') === '12' && u.searchParams.get('routeType') === 'fastest' && !u.searchParams.has('departAt'), 'traffic off, heading, no departure time (as tested 23 Dec)');
  P.setLimiter(P.createLimiter({ gapMs: 0 }));
  const real = global.fetch; let seen = 0;
  global.fetch = async () => { seen++; return { ok: true, status: 200, json: async () => ({ routes: [{ summary: { travelTimeInSeconds: 100, lengthInMeters: 2345 } }] }) }; };
  let cnt = 0;
  ok((await P.hopMetres({ lat: 3, lng: 101 }, { lat: 3.01, lng: 101 }, { lat: 3.02, lng: 101 }, 0, 'KEY', (k) => { cnt += k; })) === 2345 && seen === 1 && cnt === 1, 'one request, counted, metres back');
  global.fetch = async () => ({ ok: false, status: 400, json: async () => ({}) });
  ok((await P.hopMetres({ lat: 3, lng: 101 }, { lat: 3.01, lng: 101 }, { lat: 3.02, lng: 101 }, 0, 'KEY')) === null, 'no route: null, no throw');
  global.fetch = real;

  // ---------- road note 121 ----------
  const pin = (id) => { const p = Fuel.officialList('Caltex').find((s) => s.id === id); return { lat: p.lat, lng: p.lng }; };
  const named = Fuel.stationsOfBrand([
    Object.assign({ placeId: 'a', name: 'Caltex', brand: 'Caltex' }, pin(9380)), Object.assign({ placeId: 'b', name: ' caltex ', brand: 'Caltex' }, pin(4236)),
    Object.assign({ placeId: 'c', name: 'Caltex', brand: 'Caltex' }, pin(9054)), Object.assign({ placeId: 'd', name: 'Caltex', brand: 'Caltex', address: 'Persiaran Contoh, USJ 16, 47630 Subang Jaya' }, pin(71103)),
    Object.assign({ placeId: 'e', name: 'Caltex', brand: 'Caltex', address: 'Jalan Contoh' }, pin(4328)), Object.assign({ placeId: 'f', name: 'Caltex Contoh', brand: 'Caltex' }, pin(9380)),
  ], 'Caltex').map((s) => s.name);
  ok(named.join('|') === 'Caltex Jalan Pudu|Caltex PJS 10|Caltex Bandar Kinrara 9|Caltex USJ 16|Caltex|Caltex Contoh', 'the four bare names get their place; a full name and an unknown bare one stay: ' + named.join('|'));

  // ---------- road note 122: DONE over the office's "collected" ----------
  const HOLD = 10001, NAME = { collected: 'Collected', sent: 'Gone Out', office: 'At Desk', tosend: 'Mine To SEND' };
  const relay = (row) => (a) => { const to = a.op === 'revert' ? a.back : NAME[a.kind]; if (row.s === to) return { ok: true, result: 'already', now: row.s }; if (row.s !== a.expect) return { ok: true, result: 'changed', now: row.s }; const prev = row.s; row.s = to; return { ok: true, result: 'written', now: to, prev }; };
  const ctx = (j) => ({ office: 'o', jobs: [j], loose: [] });
  const run = (w, j, t, call) => { w = N.plan(w, [j], ctx(j), t).writes; for (let k = 0; k < 8; k++) { const q = N.plan(w, [j], ctx(j), t + HOLD); w = q.writes; if (!q.due.length) break; w = N.applyWrite(w, q.due[0], call(q.due[0]), t + HOLD); } return w; };
  const job = (base, hand) => ({ id: 'a', notionPageId: 'p', notionCycle: 100, notionBase: base, deliveryPlaceId: 'c', status: 'pending', pickups: hand ? [] : [{ placeId: 's', done: false }], inHandItem: hand ? 'x' : undefined });
  for (const [base, hand, before] of [['Mine To SEND', true, false], ['Mine Collect & Send', false, false], ['Mine Collect & Send', false, true], ['Mine To Collect', false, false]]) {
    const row = { s: base }, call = relay(row), j = job(base, hand); let w = N.emptyWrites(), t = 1000000;
    w = run(w, j, t, call);
    if (before) row.s = 'Collected';
    if (!hand) { j.pickups[0].done = true; j.pickups[0].doneAt = t; t += 60000; w = run(w, j, t, call); }
    if (before) ok(row.s === 'Collected', base + ': the office set it before his pickup: his collection writes nothing over it');
    row.s = 'Collected'; j.status = 'done'; j.doneAt = t; t += 60000; w = run(w, j, t, call);
    ok(row.s === 'Gone Out', base + (before ? ' (office first)' : '') + ': DONE writes the sent status over "Collected"');
    ok(N.writeNote(w, j, [0, 1e13, t]).cell === 'Gone Out', 'and the End day note says it was sent');
    j.status = 'pending'; t += 60000; w = run(w, j, t, call);
    ok(row.s === 'Collected', base + ': Undo puts "Collected" back, nothing else');
    j.status = 'done'; t += 60000; w = run(w, j, t, call);
    ok(row.s === 'Gone Out', base + ': DONE again writes it again');
  }
  for (const other of ['Ordered', 'Collected Partly', 'With Someone']) {
    const row = { s: 'Mine To SEND' }, call = relay(row), j = job('Mine To SEND', true); let w = run(N.emptyWrites(), j, 1000000, call);
    row.s = other; j.status = 'done'; j.doneAt = 1000000; w = run(w, j, 1060000, call);
    ok(row.s === other && w.pages.p.stopped, 'any other office value stays: ' + other);
  }
  { // only the "sent" status goes over it: an item that ends at the office leaves "Collected" as it is
    const row = { s: 'Collected' }, call = relay(row), j = Object.assign(job('Mine Collect & Send', false), { deliveryPlaceId: 'o' }); j.pickups[0].done = true; j.pickups[0].doneAt = 1000000;
    let w = run(N.emptyWrites(), j, 1000000, call); j.status = 'done'; j.doneAt = 1050000; w = run(w, j, 1060000, call);
    ok(row.s === 'Collected' && N.writeNote(w, j, [0, 1e13, 1060000]).cell === 'row now Collected', 'delivered to the office: left, and the End day note says so');
  }
  { // the answer to the second write is lost: sent again, and the undo still knows "Collected"
    const row = { s: 'Mine To SEND' }, real2 = relay(row), j = job('Mine To SEND', true); let lost = 0, w = run(N.emptyWrites(), j, 1000000, real2);
    const own = {}; // the relay remembers its own write (worker.js write())
    const call = (a) => { if (a.op === 'write' && own.status === NAME[a.kind] && row.s === own.status && own.prev === a.expect) return { ok: true, result: 'written', now: row.s, prev: own.prev }; const x = real2(a); if (x.result === 'written' && a.op === 'write') { own.status = x.now; own.prev = x.prev; if (!lost++) return { ok: false, why: 'net' }; } return x; };
    row.s = 'Collected'; j.status = 'done'; j.doneAt = 1000000; w = run(w, j, 1060000, call); w = run(w, j, 1200000, call);
    ok(row.s === 'Gone Out' && !w.pages.p.doubt && w.pages.p.stack.slice(-1)[0].prev === 'Collected', 'a lost answer is settled');
    j.status = 'pending'; w = run(w, j, 1300000, call);
    ok(row.s === 'Collected', 'and Undo still puts "Collected" back');
  }
  // no REMOVED card for an item already with him when the office sets "collected"; every other case keeps it
  const row = { customer: 'Asterion Steel', supplier: 'Kestrel Press belt', status: 'Mine To SEND', tracking: '' };
  const J = (o) => Object.assign({ id: 'j5', status: 'pending', deliveryPlaceId: 'as', pickups: [{ placeId: 'kp', item: 'belt', done: true }], notionPageId: 'p5', notionRow: row, notionBase: 'Mine To SEND' }, o);
  const gone = (j, now) => N.merge(Object.assign(N.emptyState(), { since: 1, synced: true }), { seq: 5, first: false, ready: true, changes: [Object.assign({ seq: 5, kind: 'removed', pageId: 'p5', at: 50, now }, row)] }, { now: 1000, jobs: [j], places: {}, aliases: {} });
  const cards = (r) => r.state.cards.filter((x) => x.kind === 'removed').length;
  let g = gone(J(), 'Collected');
  ok(cards(g) === 0 && g.state.links.p5 === 'j5', 'collected, on its way: no card, the row stays linked');
  ok(g.jobPatches.length === 1 && g.jobPatches[0].set.notionRow.gone === 'collected' && g.jobPatches[0].set.notionRow.status === 'Mine To SEND', 'noted on the job, its known status unchanged');
  ok(cards(gone(J({ pickups: [], inHandItem: 'x' }), 'Collected')) === 0, 'an in-hand job too');
  ok(cards(gone(J({ pickups: [{ placeId: 'kp', done: false }] }), 'Collected')) === 1, 'not collected yet: the card comes, as before');
  ok(cards(gone(J(), 'Ordered')) === 1 && cards(gone(J(), 'deleted')) === 1 && cards(gone(J(), 'reused')) === 1, 'any other status, a deleted or a reused row: the card comes');
  const j2 = J({ notionRow: g.jobPatches[0].set.notionRow });
  const list = (j) => N.merge(Object.assign(N.emptyState(), { since: 5, synced: true }), { seq: 9, first: true, ready: true, rows: [] }, { now: 1000, jobs: [j], places: {}, aliases: {} });
  ok(cards(list(j2)) === 0 && cards(list(J())) === 1, 'a later full list stays quiet for it, and only for it');
  const back = N.merge(Object.assign(N.emptyState(), { since: 5, synced: true }), { seq: 6, first: false, ready: true, changes: [Object.assign({ seq: 6, kind: 'new', pageId: 'p5', at: 60 }, row)] }, { now: 1000, jobs: [j2], places: {}, aliases: {} });
  const j3 = J({ notionRow: back.jobPatches[0].set.notionRow });
  ok(!j3.notionRow.gone && cards(list(j3)) === 1, 'the row came back to his status: the mark is gone, a later real removal shows its card');
  console.log('block8.test.js: ' + n + ' checks passed');
})().catch((e) => { console.error(e); process.exit(1); });

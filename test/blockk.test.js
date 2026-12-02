'use strict';
// Block K: PLAN accuracy and reuse. A = the runner-up (#2 of the same solve) checked once and kept only when it ends more than
// a minute earlier; B = an answer fetched 10 min ago or less reused across PLANs (memory only); C = short days (5 stops or
// fewer) checked at their real departures. Every clock is pinned. Run as its own node script: node test/blockk.test.js
const TT = require('../traveltimes.js');
const Solver = require('../solver.js');
const Providers = require('../providers.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const MYT = (h, m, s) => Date.UTC(2026, 11, 3, h - 8, m || 0, s || 0); // 3 Dec 2026, Malaysia time
const MIN = 60;

// ---------- a world of saved places on a grid (the mock TomTom ignores the coordinates) ----------
function world(ids) {
  const places = {};
  ['O', 'E'].concat(ids).forEach((id, n) => { places[id] = { id, name: id, lat: 3.0 + n * 0.01, lng: 101.5 + n * 0.01, type: 'other', dwellMin: 10, closedWindows: [] }; });
  const node = (key, pid) => ({ key, pid, lat: places[pid].lat, lng: places[pid].lng });
  return { places, node };
}
const job = (id, o) => Object.assign({ id, pickups: [], deliveryPlaceId: null, notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', createdAt: id }, o);
const errands = (ids) => ids.map((pid, i) => job('j' + i, { errandPlaceId: pid, dwellMin: 10 }));
const pk = (a) => (a === '__start__' ? 'O' : a === '__end__' ? 'E' : a);

(async () => {
  console.log('W-A1..A4. the switch rule (TT.runnerUpWins) and the notice');
  {
    const e1 = MYT(17, 32);
    const p = (end, late, v) => ({ endArrival: end, lateSec: late || 0, violations: v || 0 });
    let w = TT.runnerUpWins(p(e1), p(MYT(17, 17)));
    ok(w.switched && w.saveSec === 900 && Math.max(1, Math.round(w.saveSec / 60)) === 15, 'W-A1 17:32 vs 17:17: switched, saveSec 900, N 15', w);
    ok(TT.fasterText(w.saveSec, 'today') === 'Faster order found — 15 min sooner today', 'W-A1 toast "Faster order found — 15 min sooner today"', TT.fasterText(w.saveSec, 'today'));
    ok(TT.fasterText(w.saveSec, 'tomorrow') === 'Faster order found — 15 min sooner tomorrow', 'the preview reads "… sooner tomorrow"');
    w = TT.runnerUpWins(p(e1), p(MYT(17, 31, 1)));
    ok(!w.switched, 'W-A2 59 s earlier: keep', w);
    w = TT.runnerUpWins(p(e1), p(MYT(17, 31, 0)));
    ok(!w.switched, 'W-A2 exactly 60 s earlier: keep', w);
    w = TT.runnerUpWins(p(e1), p(MYT(17, 30, 59)));
    ok(w.switched && w.saveSec === 61 && TT.fasterText(w.saveSec, 'today') === 'Faster order found — 1 min sooner today', 'W-A2 61 s earlier: switched, saveSec 61, N 1', w);
    w = TT.runnerUpWins(p(e1), p(MYT(17, 30, 30)));
    ok(w.switched && w.saveSec === 90 && TT.fasterText(w.saveSec, 'today') === 'Faster order found — 2 min sooner today', 'W-A3 90 s earlier: N 2 (Math.round(1.5) = 2)', w);
    w = TT.runnerUpWins(p(e1, 0), p(MYT(17, 17), 120));
    ok(!w.switched, 'W-A4 15 min earlier but lateSec 120 vs 0: keep', w);
    w = TT.runnerUpWins(p(e1, 0, 0), p(MYT(17, 17), 0, 1));
    ok(!w.switched, 'W-A4 15 min earlier but violations 1 vs 0: keep', w);
    w = TT.runnerUpWins(p(e1, 0, []), p(MYT(17, 17), 0, ['late']));
    ok(!w.switched, 'W-A4 violations as lists (the solver\'s form): 1 vs 0 keeps', w);
  }

  console.log('W-A5. a leg #1 checked within 10 min of #2\'s departure is known (TT.knownLeg)');
  {
    const checked = new Map([['3>4', { s: 600, m: 5000, at: MYT(10, 42) }]]);
    ok(!!TT.knownLeg(checked, '3>4', MYT(10, 52)), 'A>B checked 10:42:00, needed 10:52:00: known, no request');
    ok(TT.knownLeg(checked, '3>4', MYT(10, 52, 1)) === null, 'needed 10:52:01: fetched');
    ok(!!TT.knownLeg(checked, '3>4', MYT(10, 32)) && TT.knownLeg(checked, '3>4', MYT(10, 31, 59)) === null, 'the same 10 min before (10:32:00 known, 10:31:59 fetched)');
    ok(TT.knownLeg(checked, '4>3', MYT(10, 42)) === null, 'another pair is never known');
  }

  console.log('W-A6. planRoute: 10 legs, 7 shared; #1 learned 180 -> checked 192, #2 learned 183 -> 177: the runner-up wins by 15 min');
  {
    const ids = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9'];
    const { places, node } = world(ids);
    // learned (table) and today's (checked) minutes per pair; every other pair 200 min learned and today
    const shared = { 'O>S1': [20, 22], 'S1>S2': [15, 15], 'S2>S3': [15, 15], 'S6>S7': [20, 20], 'S7>S8': [15, 15], 'S8>S9': [15, 15], 'S9>E': [20, 20] };
    const own1 = { 'S3>S4': [20, 23], 'S4>S5': [20, 23], 'S5>S6': [20, 24] };
    const own2 = { 'S3>S5': [21, 18], 'S5>S4': [21, 18], 'S4>S6': [21, 19] };
    const V = Object.assign({}, shared, own1, own2);
    const sum = (o, n) => Object.values(o).reduce((a, x) => a + x[n], 0);
    ok(sum(shared, 0) === 120 && sum(shared, 1) === 122 && sum(own1, 0) === 60 && sum(own1, 1) === 70 && sum(own2, 0) === 63 && sum(own2, 1) === 55, 'the design table: shared 120 -> 122, #1 own 60 -> 70, #2 own 63 -> 55');
    const mem = TT.emptyMemory();
    const all = ['O'].concat(ids, ['E']);
    all.forEach((a) => all.forEach((b) => { if (a !== b && a !== 'E' && b !== 'O') TT.addSample(mem, a, b, 'day', { s: (V[a + '>' + b] ? V[a + '>' + b][0] : 200) * MIN, m: 10000 }); }));
    const log = [];
    const fetchLeg = async (a, b, at) => { const k = pk(a.key) + '>' + pk(b.key); log.push({ k, at }); return { seconds: (V[k] ? V[k][1] : 200) * MIN, metres: 10000, typicalSeconds: null }; };
    const t0 = MYT(10, 0);
    const input = { start: places.O, end: places.E, jobs: errands(ids), places, departAtISO: new Date(t0).toISOString(), noDetour: false };
    const r = await TT.planRoute({ Solver, input, nowMs: t0, mem, fetchLeg, start: node('__start__', 'O'), end: node('__end__', 'E'), nodeOfStop: (pid) => node(pid, pid) });
    const ord2 = 'S1,S2,S3,S5,S4,S6,S7,S8,S9';
    ok(!r.estimated && !r.live && r.tableRequests === 0, 'table from the learned memory (0 table requests)', { t: r.tableRequests });
    ok((r.ratio * 100).toFixed(1) === '6.7' && r.solves === 1 && r.checks === 1 && r.checkRequests === 10, '#1 checked 192 vs 180: ratio 6.7%, no re-solve, one check of 10 legs', { ratio: r.ratio, solves: r.solves, checks: r.checks, c: r.checkRequests });
    const extra = log.slice(10).map((x) => x.k).sort().join();
    ok(r.runnerUp.checked && r.runnerUp.requests === 3 && log.length === 13 && extra === 'S3>S5,S4>S6,S5>S4', 'runner-up checked: 3 extra requests (its own legs), the 7 shared reused', { ru: r.runnerUp, log: log.length, extra });
    ok(r.runnerUp.switched && r.runnerUp.saveSec === 900, 'switched, saveSec 900 (15 min)', r.runnerUp);
    ok(r.res.plans[0].order.join() === ord2 && r.res.plans[1].order.join() === 'S1,S2,S3,S4,S5,S6,S7,S8,S9', 'plans[0] = #2\'s order, #1 next', r.res.plans.map((p) => p.order.join()));
    const M = r.matrices[0], ix = (id) => (id === 'O' ? 0 : id === 'E' ? 10 : ids.indexOf(id) + 1);
    const cell = (a, b) => M.m[ix(a)][ix(b)];
    ok(cell('S3', 'S5') === 18 * MIN && cell('S5', 'S4') === 18 * MIN && cell('S4', 'S6') === 19 * MIN && !M.est[ix('S3')][ix('S5')], 'matrices = T2: #2\'s own legs at today\'s 18 / 18 / 19 min, real', [cell('S3', 'S5'), cell('S5', 'S4'), cell('S4', 'S6')]);
    ok(cell('O', 'S1') === 22 * MIN && cell('S3', 'S4') === 20 * MIN, 'T2 = the base table + #2\'s legs: the shared O->S1 is 22 (checked), #1\'s own S3->S4 stays at the table\'s 20', [cell('O', 'S1'), cell('S3', 'S4')]);
    ok(r.res.plans[0].endArrival === t0 + (177 + 90) * 60000, '#2 ends at 10:00 + 177 min driving + 9 x 10 min dwell', new Date(r.res.plans[0].endArrival).toISOString());
    ok(r.requests === 13, 'requests = 0 table + 10 check + 3 runner-up = 13', r.requests);
    // the same world when #2's own legs are slow today (60 min each): #1 kept, nothing else changes
    const V2 = Object.assign({}, V, { 'S3>S5': [21, 60], 'S5>S4': [21, 60], 'S4>S6': [21, 60] });
    const fetch2 = async (a, b) => { const k = pk(a.key) + '>' + pk(b.key); return { seconds: (V2[k] ? V2[k][1] : 200) * MIN, metres: 10000, typicalSeconds: null }; };
    const r2 = await TT.planRoute({ Solver, input, nowMs: t0, mem, fetchLeg: fetch2, start: node('__start__', 'O'), end: node('__end__', 'E'), nodeOfStop: (pid) => node(pid, pid) });
    ok(r2.runnerUp.checked && !r2.runnerUp.switched && r2.res.plans[0].order.join() === 'S1,S2,S3,S4,S5,S6,S7,S8,S9' && r2.matrices[0].m[ix('S3')][ix('S5')] === 21 * MIN, 'runner-up slower today: #1 kept with T1 (no runner-up value in it)', r2.runnerUp);
    // a runner-up leg that fails: #1 kept, no switch
    const fetch3 = async (a, b) => { const k = pk(a.key) + '>' + pk(b.key); if (k === 'S5>S4') throw new Error('TomTom: HTTP 400 — NO_ROUTE_FOUND'); return { seconds: (V[k] ? V[k][1] : 200) * MIN, metres: 10000, typicalSeconds: null }; };
    const r3 = await TT.planRoute({ Solver, input, nowMs: t0, mem, fetchLeg: fetch3, start: node('__start__', 'O'), end: node('__end__', 'E'), nodeOfStop: (pid) => node(pid, pid) });
    ok(!r3.runnerUp.switched && r3.res.plans[0].order.join() === 'S1,S2,S3,S4,S5,S6,S7,S8,S9', 'one of #2\'s legs fails: #1 kept, no switch', r3.runnerUp);
  }

  console.log('W-B1..B5. the recent store (TT.recentStore)');
  {
    const A = { key: 'A', pid: 'A' }, B = { key: 'B', pid: 'B' }, gps = { key: '__start__', pid: null };
    const r = { seconds: 900, metres: 9000, typicalSeconds: 880 };
    let st = TT.recentStore();
    st.put(A, B, MYT(10, 42), MYT(10, 0), r);
    ok(st.get(A, B, MYT(10, 47), MYT(10, 6)) === r, 'W-B1 fetched 10:00 for 10:42; at 10:06 for 10:47: hit');
    ok(st.get(A, B, MYT(10, 58), MYT(10, 6)) === null, 'W-B2 at 10:06 for 10:58 (16 min apart): miss');
    ok(st.get(A, B, MYT(10, 52), MYT(10, 10)) === r, 'W-B3 at 10:10:00 for 10:52:00: hit (exactly 10 min old, exactly 10 min apart)');
    ok(st.get(A, B, MYT(10, 42), MYT(10, 10, 1)) === null && st.size() === 0, 'W-B3 at 10:10:01 for 10:42: miss, and the entry is gone (size 0)', st.size());
    st = TT.recentStore();
    st.put(gps, B, null, MYT(10, 0), r); st.put(A, gps, null, MYT(10, 0), r);
    ok(st.size() === 0 && st.get(gps, B, null, MYT(10, 1)) === null, 'W-B4 a GPS point (pid null): nothing stored, get misses');
    st = TT.recentStore();
    st.put(A, B, null, MYT(10, 0), r);
    ok(st.get(A, B, null, MYT(10, 5)) === r, 'W-B5 "now": put at 10:00 (departure null), get at 10:05 (departure null): hit');
    st.put(A, B, MYT(10, 0, 30), MYT(10, 0), { seconds: 950, metres: 9000 });
    ok(st.size() === 2, 'a departure within 60 s of now is "now" too (several entries per key kept)');
    st = TT.recentStore();
    st.put(A, B, null, MYT(10, 0), null); st.put(A, B, null, MYT(10, 0), { seconds: null }); st.put(A, B, null, MYT(10, 0), { seconds: NaN });
    ok(st.size() === 0, 'never a failed answer or one without seconds');
    // the closest departure wins, then the newest
    st = TT.recentStore();
    const r1 = { seconds: 1 }, r2 = { seconds: 2 }, r3 = { seconds: 3 };
    st.put(A, B, MYT(11, 0), MYT(10, 0), r1); st.put(A, B, MYT(11, 6), MYT(10, 1), r2); st.put(A, B, MYT(11, 6), MYT(10, 2), r3);
    ok(st.get(A, B, MYT(11, 2), MYT(10, 3)) === r1 && st.get(A, B, MYT(11, 5), MYT(10, 3)) === r3, 'the closest departure first, then the newest');
  }

  console.log('W-B6. sessionFetch: two PLANs share one store; the second (6 min later, departure 5 min later) fetches nothing');
  {
    const A = { key: 'A', pid: 'A', lat: 3.1, lng: 101.6 }, B = { key: 'B', pid: 'B', lat: 3.2, lng: 101.7 };
    const recent = TT.recentStore();
    let now = MYT(10, 0), fetches = 0;
    const clock = () => now;
    const leg = async (a, b, at, onCount) => { fetches++; onCount(1); return { seconds: 900, metres: 9000, typicalSeconds: 880 }; };
    const s1 = TT.planSession();
    const r1 = await TT.sessionFetch(s1, leg, Providers.legKey, clock, recent)(A, B, MYT(10, 42));
    await Promise.resolve();
    ok(fetches === 1 && s1.requests === 1 && recent.size() === 1, 'the first PLAN fetches once and puts the answer', { fetches, n: s1.requests, size: recent.size() });
    now = MYT(10, 6);
    const s2 = TT.planSession();
    const r2 = await TT.sessionFetch(s2, leg, Providers.legKey, clock, recent)(A, B, MYT(10, 47));
    ok(fetches === 1 && s2.requests === 0 && s2.reused === 1 && r2 === r1, 'the second PLAN: 0 fetches, requests 0, reused 1, the same answer', { fetches, n: s2.requests, reused: s2.reused });
    // a reused answer goes through remember again: still ONE learned sample for the pair and date
    const mem = TT.emptyMemory();
    TT.remember(mem, A, B, MYT(10, 42), r1, MYT(10, 0), s1.learned);
    TT.remember(mem, A, B, MYT(10, 47), r2, MYT(10, 6), s2.learned);
    ok(mem.pairs['A>B@day'].length === 1 && mem.pairs['A>B@day'][0].s === 880, 'a reused answer adds no second learned sample for the same pair and date (addSample: one per date)', mem.pairs);
    now = MYT(10, 17);
    const s3 = TT.planSession();
    await TT.sessionFetch(s3, leg, Providers.legKey, clock, recent)(A, B, MYT(10, 47));
    ok(fetches === 2 && s3.requests === 1, '11 min after the fetch it is fetched again', { fetches, n: s3.requests });
  }

  console.log('C. a 4-stop day leaving 09:00 is checked at its real departures: 4 HTTP check requests (leg 1 answered by the memo)');
  {
    const ids = ['S1', 'S2', 'S3', 'S4'];
    const { places, node } = world(ids);
    // one order only (a chain of collect -> deliver): the check is all that runs, no runner-up
    const jobs = [
      job('j1', { pickups: [{ placeId: 'S1', item: 'a', done: false }], deliveryPlaceId: 'S2' }),
      job('j2', { pickups: [{ placeId: 'S2', item: 'b', done: false }], deliveryPlaceId: 'S3' }),
      job('j3', { pickups: [{ placeId: 'S3', item: 'c', done: false }], deliveryPlaceId: 'S4' }),
    ];
    const t0 = MYT(9, 0);
    const T = { 'O>S1': 20, 'S1>S2': 15, 'S2>S3': 30, 'S3>S4': 25, 'S4>E': 10 }; // the table, all at 09:00 = 100
    const C = { 'O>S1': 20, 'S1>S2': 16, 'S2>S3': 31, 'S3>S4': 48, 'S4>E': 12 }; // at the real departures = 127
    const log = [];
    const raw = async (a, b, at, onCount) => {
      const k = pk(a.key) + '>' + pk(b.key);
      log.push({ k, at }); if (onCount) onCount(1);
      return { seconds: ((at === t0 ? T[k] : C[k]) || 200) * MIN, metres: 10000, typicalSeconds: null };
    };
    const sess = TT.planSession();
    const input = { start: places.O, end: places.E, jobs, places, departAtISO: new Date(t0).toISOString(), noDetour: false };
    const r = await TT.planRoute({ Solver, input, nowMs: t0, mem: TT.emptyMemory(), fetchLeg: TT.sessionFetch(sess, raw, Providers.legKey, () => t0), seen: sess.learned, start: node('__start__', 'O'), end: node('__end__', 'E'), nodeOfStop: (pid) => node(pid, pid) });
    const table = log.slice(0, r.tableRequests), check = log.slice(r.tableRequests);
    ok(r.live && r.tableRequests === 17 && table.every((x) => x.at === t0), 'the live table as today: 17 pairs (20 minus the 3 deliveries -> their own pickups), all departing 09:00', { t: r.tableRequests });
    ok(r.res.plans[0].order.join() === 'S1,S2,S3,S4', 'the one order S1 S2 S3 S4', r.res.plans[0].order);
    ok(check.length === 4 && check.map((x) => x.k).join() === 'S1>S2,S2>S3,S3>S4,S4>E' && check.every((x) => x.at > t0), 'the check sends exactly 4 HTTP requests: legs 2-5 at their planned departures', check.map((x) => x.k + '@' + new Date(x.at).toISOString().slice(11, 16)));
    ok(sess.reused === 1 && sess.requests === 21 && !log.slice(1).some((x, n) => x.k === 'O>S1' && x.at === t0 && n + 1 >= r.tableRequests), 'leg 1 (09:00) is the table\'s own request: answered by the memo, never fetched twice', { reused: sess.reused, n: sess.requests });
    ok((r.ratio * 100).toFixed(1) === '27.0' && r.solves === 2 && r.checks === 1, 'ratio +27.0% > 15%: one re-solve (solves 2), the order unchanged (one check pass)', { ratio: r.ratio, solves: r.solves, checks: r.checks });
    ok(!r.runnerUp.checked && r.runnerUp.requests === 0, 'one order only: no runner-up', r.runnerUp);
    ok(TT.bannerText(sess.requests, r.live, !!r.checks) === 'Travel times: TomTom Routing — 21 requests (live).', 'the banner keeps its wording; only the number changes', TT.bannerText(sess.requests, r.live, !!r.checks));
  }

  console.log('C. a 3-stop day whose check is within 15%: solves 1, checks 1');
  {
    const ids = ['A', 'B', 'C'];
    const { places, node } = world(ids);
    const t0 = MYT(9, 0);
    const base = { 'O>A': 20, 'A>B': 15, 'B>C': 30, 'C>E': 10 };
    const log = [];
    const raw = async (a, b, at, onCount) => {
      const k = pk(a.key) + '>' + pk(b.key);
      log.push({ k, at }); if (onCount) onCount(1);
      const v = base[k] || 90;
      return { seconds: Math.round(v * (at === t0 ? 1 : 1.05) * MIN), metres: 10000, typicalSeconds: null };
    };
    const sess = TT.planSession();
    const input = { start: places.O, end: places.E, jobs: errands(ids), places, departAtISO: new Date(t0).toISOString(), noDetour: false };
    const r = await TT.planRoute({ Solver, input, nowMs: t0, mem: TT.emptyMemory(), fetchLeg: TT.sessionFetch(sess, raw, Providers.legKey, () => t0), seen: sess.learned, start: node('__start__', 'O'), end: node('__end__', 'E'), nodeOfStop: (pid) => node(pid, pid) });
    ok(r.live && r.solves === 1 && r.checks === 1 && Math.abs(r.ratio) <= 0.15, 'checked 5% above the table: no re-solve (solves 1, checks 1)', { solves: r.solves, checks: r.checks, ratio: r.ratio });
    ok(r.res.plans[0].order.join() === 'A,B,C' && log.slice(12, 15).map((x) => x.k).join() === 'A>B,B>C,C>E', 'the check legs 2-4 fetched at their departures (leg 1 from the memo)', log.slice(12).map((x) => x.k));
  }

  console.log('\n' + passes + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

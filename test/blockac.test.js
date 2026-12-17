#!/usr/bin/env node
/* Block AC, item 75: on the Plan tab a just-collect job whose pickup place is also another job's group (a delivery or an errand
 * place) sits in that group, so everything done at one place is under one header (the Route tab already merges it into one stop).
 *   node test/blockac.test.js
 */
'use strict';
const JobEdit = require('../jobedit.js');

let passed = 0, failed = 0;
const eq = (a, b, what) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (ok) passed++; else failed++;
  console.log((ok ? '  ok   ' : '  FAIL ') + what + (ok ? '' : ' -> got ' + JSON.stringify(a) + ', want ' + JSON.stringify(b)));
};
const c = (n) => '2026-12-11T00:0' + n + ':00.000Z';
const P = (id, kind) => ({ jobId: id, kind });
const head = (g) => (g.place == null ? 'Just collect — stays with you' : '→ ' + g.place) + ' (' + g.jobs.length + ')';
const ids = (gs) => gs.map((g) => g.jobs.map((j) => j.id));

console.log('Part 1. The 10 Dec Tung Lim case');
{
  // j1: gas spring, Gas Spring Mfr (GS) -> Tung Lim (TL); j2: collect 2 lights at TL, no delivery; j3: Office -> Eastern Press (EP)
  const jobs = [
    { id: 'j1', pickups: [{ placeId: 'GS' }], deliveryPlaceId: 'TL', createdAt: c(1) },
    { id: 'j2', pickups: [{ placeId: 'TL' }], createdAt: c(2) },
    { id: 'j3', pickups: [{ placeId: 'OF' }], deliveryPlaceId: 'EP', createdAt: c(3) },
  ];
  const stops = [
    { placeId: 'GS', actions: [P('j1', 'pickup')] },
    { placeId: 'OF', actions: [P('j3', 'pickup')] },
    { placeId: 'TL', actions: [P('j1', 'deliver'), P('j2', 'pickup')] },
    { placeId: 'EP', actions: [P('j3', 'deliver')] },
  ];
  const gs = JobEdit.planGroups(jobs, stops);
  eq(gs.map(head), ['→ TL (2)', '→ EP (1)'], 'headers: "→ TL (2)" then "→ EP (1)"; no Just collect group');
  eq(ids(gs), [['j1', 'j2'], ['j3']], 'TL holds the delivery (pickup at stop 0) then the collection (stop 2)');
  // the same jobs with no plan yet: TL still first (its oldest job j1), the collection still joins it
  const gn = JobEdit.planGroups(jobs, null);
  eq(gn.map(head), ['→ TL (2)', '→ EP (1)'], 'no plan: the same two groups, ordered by their oldest job');
}

console.log('Part 2. When it stays under Just collect');
{
  const jobs = [
    { id: 'a', pickups: [{ placeId: 'S1' }], deliveryPlaceId: 'X', createdAt: c(1) },
    { id: 'b', pickups: [{ placeId: 'S2' }], createdAt: c(2) },
    { id: 'd', pickups: [{ placeId: 'X', done: true }, { placeId: 'S3' }], createdAt: c(3) },
  ];
  const gs = JobEdit.planGroups(jobs, null);
  eq(gs.map(head), ['→ X (1)', 'Just collect — stays with you (2)'], 'S2 is nobody\'s destination; d\'s pickup at X is already done: both stay in Just collect');
  const only = JobEdit.planGroups([jobs[1]], null);
  eq(only.map(head), ['Just collect — stays with you (1)'], 'a lone just-collect job: Just collect, as before');
}

console.log('Part 3. Two pickups that are both destinations: the one first on the plan wins');
{
  const jobs = [
    { id: 'p', pickups: [{ placeId: 'S' }], deliveryPlaceId: 'A', createdAt: c(1) },
    { id: 'q', pickups: [{ placeId: 'S' }], deliveryPlaceId: 'B', createdAt: c(2) },
    { id: 'k', pickups: [{ placeId: 'A' }, { placeId: 'B' }], createdAt: c(3) },
  ];
  const stopsBA = [
    { placeId: 'S', actions: [P('p', 'pickup'), P('q', 'pickup')] },
    { placeId: 'B#2', actions: [P('q', 'deliver'), P('k', 'pickup')] },
    { placeId: 'A', actions: [P('p', 'deliver'), P('k', 'pickup')] },
  ];
  eq(JobEdit.planGroups(jobs, stopsBA).map(head), ['→ B (2)', '→ A (1)'], 'B (as its "#2" visit) comes first on the plan: k joins B');
  eq(JobEdit.planGroups(jobs, null).map(head), ['→ A (2)', '→ B (1)'], 'no plan: the first in k\'s own list (A)');
}

console.log('Part 4. An errand place counts as a group too');
{
  const jobs = [
    { id: 'e', errandPlaceId: 'BANK', createdAt: c(1) },
    { id: 'f', pickups: [{ placeId: 'BANK' }], createdAt: c(2) },
  ];
  eq(JobEdit.planGroups(jobs, null).map(head), ['→ BANK (2)'], 'a collection at the bank joins the bank errand\'s group');
}

console.log('Part 5. Road note 102 (17 Dec): Parked by park time, one group per destination');
{
  // his example: park a job for customer F first, then A, B and C, then a second job for F; the second was CREATED first
  const pt = (n) => '2026-12-17T0' + n + ':00:00.000Z';
  const jobs = [
    { id: 'f2', pickups: [{ placeId: 'S1' }], deliveryPlaceId: 'F', createdAt: c(1), parkedAt: pt(5) },
    { id: 'f1', pickups: [{ placeId: 'S2' }], deliveryPlaceId: 'F', createdAt: c(5), parkedAt: pt(1) },
    { id: 'a', pickups: [{ placeId: 'S3' }], deliveryPlaceId: 'A', createdAt: c(2), parkedAt: pt(2) },
    { id: 'b', pickups: [{ placeId: 'S4' }], deliveryPlaceId: 'B', createdAt: c(3), parkedAt: pt(3) },
    { id: 'k', pickups: [{ placeId: 'S5' }], createdAt: c(4), parkedAt: pt(4) },
  ];
  const at = (j) => String(j.parkedAt || j.createdAt || '');
  const gs = JobEdit.planGroups(jobs, [], { atOf: at });
  eq(gs.map(head), ['→ F (2)', '→ A (1)', '→ B (1)', 'Just collect — stays with you (1)'], 'F first (parked first), its second job under the same heading; Just collect last');
  eq(ids(gs)[0], ['f1', 'f2'], 'inside the group: the job parked first comes first');
  eq(JobEdit.planGroups(jobs, []).map(head)[0], '→ F (2)', 'without atOf the created time still decides (f2 created first)');
  const old = [{ id: 'o', pickups: [{ placeId: 'S1' }], deliveryPlaceId: 'B', createdAt: '2026-12-10T00:00:00.000Z' }].concat(jobs);
  eq(JobEdit.planGroups(old, [], { atOf: at }).map(head)[0], '→ B (2)', 'a job parked before the park time existed uses its created time (older: B first)');
}

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);

'use strict';
// Block 30, Part 5: the one-time clean-up of the 29 Nov 2026 test (DayLog.cleanup29Plan; pure). Every step is keyed by its id
// and skipped when that id is absent; the 2026-11-29 record goes only when every event in it is the test.
// Run as its own node script (TZ=Asia/Kuala_Lumpur): node test/block30.test.js. No clock is read (pure function).
const DL = require('../daylog.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const C = DL.C29;
ok(C.proofId === 'pf_mx1gywo7y6j3' && C.looseId === 'signeddo_pf_mx1gywo7y6j3' && C.jobId === 'j_mx1gxj6o9zi2' && C.day === '2026-11-29', 'the ids of the 29 Nov test');

const job = (status) => ({ id: C.jobId, pickups: [], inHandItem: '', deliveryPlaceId: 'pCarrier', status });
const ev = (o) => Object.assign({ t: '2026-11-29T06:40:00.000Z', type: '', jobId: null, stopId: null }, o);
const testDay = () => ({ date: C.day, events: [
  ev({ t: '2026-11-29T06:38:00.000Z', type: 'plan', jobIds: [C.jobId] }),
  ev({ t: '2026-11-29T06:39:00.000Z', type: 'nav', stopId: 'pCarrier' }),
  ev({ t: '2026-11-29T06:43:39.000Z', type: 'dropoff', looseId: C.looseId, place: '' }),
] });
const signed = { id: C.looseId, item: 'Signed DO - Carrier International', status: 'dropped' };

console.log('everything present: every step runs');
{
  const r = DL.cleanup29Plan({ jobs: [job('pending')], loose: [signed, { id: 'loose_other' }], days: { [C.day]: testDay() }, planJobIds: [C.jobId], proofExists: true });
  ok(r.voidProof && r.removeLoose && r.cancelJob === C.jobId && r.deleteDay && r.clearPlan && r.dayKept === null, 'void the proof, remove the entry, cancel the job, delete the day, clear the plan', r);
  ok(r.log.length === 5 && r.log.every((l) => typeof l === 'string' && l.length > 0), 'one console line per step', r.log);
  ok(/not moved into With you/.test(r.log[2]), 'the job is cancelled without moving its blank item into With you', r.log[2]);
}

console.log('ids absent: each step skipped');
{
  const r = DL.cleanup29Plan({ jobs: [], loose: [], days: {}, planJobIds: null, proofExists: false });
  ok(!r.voidProof && !r.removeLoose && r.cancelJob === null && !r.deleteDay && !r.clearPlan, 'nothing done', r);
  ok(r.log.filter((l) => /absent - skipped|none - skipped/.test(l)).length === 5, 'five "skipped" lines', r.log);
}

console.log('the job is no longer pending: left alone');
{
  const r = DL.cleanup29Plan({ jobs: [job('done')], loose: [], days: {}, planJobIds: null, proofExists: false });
  ok(r.cancelJob === null && /done - left as it is/.test(r.log[2]), 'a done job is not cancelled', r.log[2]);
}

console.log('the 29 Nov record holds other activity: left alone, what was found printed');
{
  const d = testDay();
  d.events.push(ev({ t: '2026-11-29T07:30:00.000Z', type: 'done', jobId: 'j_real', stopId: 'pOther', kind: 'deliver' }));
  const r = DL.cleanup29Plan({ jobs: [job('pending')], loose: [], days: { [C.day]: d }, planJobIds: ['j_real', C.jobId], proofExists: false });
  ok(!r.deleteDay && r.dayKept && r.dayKept.length === 1 && /done job j_real stop pOther/.test(r.dayKept[0]), 'kept; the other event listed', r.dayKept);
  ok(/left alone - 1 other event/.test(r.log[3]), 'the console line says so', r.log[3]);
  ok(!r.clearPlan && /holds other jobs/.test(r.log[4]), 'a plan with another job is not cleared', r.log[4]);
}

console.log('a plan event naming another job keeps the record');
{
  const d = testDay();
  d.events[0].jobIds = [C.jobId, 'j_other'];
  const r = DL.cleanup29Plan({ jobs: [job('pending')], loose: [], days: { [C.day]: d }, planJobIds: null, proofExists: false });
  ok(!r.deleteDay && /plan/.test(r.dayKept[0]), 'kept: that plan also had another job', r.dayKept);
}

console.log('a done event carrying the proof counts as the test');
{
  const d = testDay();
  d.events.push(ev({ t: '2026-11-29T06:50:00.000Z', type: 'done', jobId: C.jobId, stopId: 'pCarrier', kind: 'deliver', proofId: C.proofId }));
  d.events.push(ev({ t: '2026-11-29T06:51:00.000Z', type: 'undo', stopId: 'pCarrier' }));
  const r = DL.cleanup29Plan({ jobs: [job('pending')], loose: [], days: { [C.day]: d }, planJobIds: null, proofExists: false });
  ok(r.deleteDay, 'deleted: the done, its undo and the nav are all the test', r.log[3]);
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

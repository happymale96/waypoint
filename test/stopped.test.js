'use strict';
// Auto-Reached only within the Auto-Reached distance (default 150 m) AND still for 20 s (Reached.autoReachStep; 30 s in block U, 25 s since item 65, 20 s since road note 117), on a fake clock.
// Item 62 (block U): still = below 1.4 m/s (walking speed), or no speed; 20 s in a row (road note 117); the Reached time is the first still fix;
// no auto-Reached while he is within the distance of a stop he reached and has not marked DONE.
// Run as its own node script: node test/stopped.test.js
const Reached = require('../reached.js');

let failures = 0, passes = 0;
function eq(actual, expected, name) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + ' -> got ' + JSON.stringify(actual) + ', expected ' + JSON.stringify(expected)); }
}
const T0 = Date.UTC(2026, 11, 8, 3, 0); // fake clock: 8 Dec 2026 11:00 MYT
let now = T0;
Date.now = () => now; // pinned
const M = 1 / 111320; // ~1 m of latitude
const A = { id: 'A', lat: 3.10, lng: 101.60, actions: [{ jobId: 'J', kind: 'errand' }] };
const jobs = { J: { id: 'J', errandPlaceId: 'A', pickups: [] }, K: { id: 'K', errandPlaceId: 'B', pickups: [] } };
const END = { id: '__end__', lat: 3.30, lng: 101.90, isEnd: true };
const stops = [A, END];
// a fresh fix d metres north of A, at time t (s after T0), speed in m/s or null
const fix = (d, t, speed) => ({ lat: A.lat + d * M, lng: A.lng, accuracy: 10, at: T0 + t * 1000, speed });
// feed fixes in order (the clock follows each fix); -> the id fired at each fix (null = did not fire), and the last `at`
function runAt(fixes, radiusM, list) {
  let track = null, lastAt = null;
  const ids = fixes.map((f) => {
    now = f.at;
    const r = Reached.autoReachStep(track, f, list || stops, { enabled: true, visible: true, now, jobs, radiusM });
    track = r.track;
    if (r.id) lastAt = r.at;
    return r.id;
  });
  return { ids, at: lastAt };
}
const run = (fixes, radiusM, list) => runAt(fixes, radiusM, list).ids;

console.log('auto-Reached distance: default and range');
eq(Reached.RADIUS_M, 150, 'default 150 m');
eq([Reached.radiusOf(80), Reached.radiusOf(30), Reached.radiusOf(300), Reached.radiusOf(29), Reached.radiusOf(301), Reached.radiusOf('abc'), Reached.radiusOf(undefined)], [80, 30, 300, 150, 150, 150, 150], 'whole number 30..300, else 150');
eq([Reached.STOPPED_MPS, Reached.STILL_MS], [1.4, 20000], 'still = below 1.4 m/s, for 20 s (road note 117)');

console.log('S1-S8 (setting 150 m unless said)');
eq(run([fix(200, 0, 0), fix(200, 40, 0)], 150), [null, null], 'S1. 200 m away, speed 0, 40 s: never (outside)');
eq(run([fix(140, 0, 0)], 150), [null], 'S2. one fix 140 m away, speed 0: not yet (no 20 s)');
eq(run([fix(140, 0, 0), fix(130, 10, 0.5), fix(120, 19, 1.0), fix(120, 20, 0)], 150), [null, null, null, 'A'], 'S3. 140 m at 0 s, still fixes at 10, 19, 20 s: fires at 20 s');
eq(runAt([fix(140, 0, 0), fix(130, 10, 0.5), fix(120, 19, 1.0), fix(120, 20, 0)], 150).at, T0, 'S3. the Reached time is 0 s (when he stopped), not 20 s');
eq(run([fix(140, 0, 0), fix(130, 19, 0)], 150), [null, null], 'S4. still for 19 s: not yet');
eq(run([fix(140, 0, 0), fix(130, 20, 0)], 150), [null, 'A'], 'S4b. still for exactly 20 s: fires (road note 117)');
eq(run([fix(140, 0, 0), fix(130, 15, 1.4), fix(120, 30, 0), fix(120, 49, 0), fix(120, 50, 0)], 150), [null, null, null, null, 'A'], 'S5. a fix at exactly 1.4 m/s (walking) at 15 s resets; still again from 30 s: not at 49 s, fires at 50 s');
eq(run([fix(140, 0, null), fix(120, 30, null)], 150), [null, 'A'], 'S6. no speed, inside for 30 s: fires');
eq(run([fix(140, 0, 0), fix(160, 10, 0), fix(140, 30, 0)], 150), [null, null, null], 'S7. a fix outside (160 m) at 10 s resets: no fire at 30 s');
eq(run([fix(140, 0, 0), Object.assign(fix(500, 10, 0), { accuracy: 300 }), fix(140, 30, 0)], 150), [null, null, 'A'], 'S8. a poor fix in between changes nothing');
eq(run([fix(70, 0, 0), fix(70, 30, 0)], 80), [null, 'A'], 'S9. setting 80: 70 m, still 30 s: fires');
eq(run([fix(100, 0, 0), fix(100, 30, 0)], 80), [null, null], 'S10. setting 80: 100 m is outside');
eq(run([fix(140, 0, 12), fix(140, 30, 12)], 150), [null, null], 'S11. driving past at 12 m/s inside 150 m: never fires');
{
  now = T0 + 6 * 60000; // a stale fix (6 min old) never fires, whatever its speed
  eq(Reached.autoReachStep({ stopId: 'A', since: T0 - 60000 }, fix(10, 0, 0), stops, { enabled: true, visible: true, now, jobs, radiusM: 150 }).id, null, 'fix freshness rule kept');
}

console.log('a still run does not survive a long silence (GAP_MS 2 min)');
eq(Reached.GAP_MS, 120000, 'gap 2 min');
eq(runAt([fix(140, 0, 0), fix(140, 100, 0)], 150), { ids: [null, 'A'], at: T0 }, 'G1. still fixes 100 s apart (under 2 min): fires at 100 s, Reached = 0 s');
eq(runAt([fix(140, 0, 0), fix(140, 120, 0)], 150), { ids: [null, 'A'], at: T0 }, 'G2. exactly 120 s apart: still one run');
eq(runAt([fix(140, 0, 0), fix(140, 600, 0), fix(140, 619, 0), fix(140, 620, 0)], 150), { ids: [null, null, null, 'A'], at: T0 + 600000 }, 'G3. silence of 10 min: the run starts again at 600 s; fires at 620 s with Reached = 600 s, never 0 s');
eq(run([fix(140, 0, 0), fix(140, 121, 0)], 150), [null, null], 'G4. 121 s apart: a new run, nothing yet');

console.log('the hold while on site at another stop (item 62)');
{
  // B is 100 m south of A. He reached B (not DONE) and stands at B: A is 100 m away, inside 150 m -> held
  const B = { id: 'B', lat: A.lat - 100 * M, lng: A.lng, actions: [{ jobId: 'K', kind: 'errand' }], reachedAt: T0 - 60000 };
  const atB = (t) => ({ lat: B.lat, lng: B.lng, accuracy: 10, at: T0 + t * 1000, speed: 0 });
  eq(run([atB(0), atB(30), atB(60)], 150, [A, B, END]), [null, null, null], 'H1. at B (reached, not DONE), A 100 m away: never auto-Reached');
  const Bdone = Object.assign({}, B, { status: 'done' });
  eq(run([atB(0), atB(30)], 150, [A, Bdone, END]), [null, 'A'], 'H2. B marked DONE: A fires after 30 s still');
  // he forgot DONE at a stop C 300 m south of A and drove to A: C is outside 150 m, so it holds nothing
  const C = Object.assign({}, B, { id: 'C', lat: A.lat - 300 * M });
  eq(run([fix(0, 0, 0), fix(0, 30, 0)], 150, [A, C, END]), [null, 'A'], 'H3. forgot DONE at C (300 m away), now still at A for 30 s: A fires');
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

// Block AG (roadmap 11m): proof-flow timing. The pure helpers in proof.js, and the wiring in app.js / camera.js / scan.js /
// native.js read from the source (the browser run is tools/smoke-blockag.js).
//   node test/blockag.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const Proof = require('../proof.js');

let passes = 0, fails = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); } else { fails++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');

// ---- msOf ----
ok(Proof.msOf(12.6) === 13 && Proof.msOf(0) === 0 && Proof.msOf(-3) === 0, 'msOf: whole ms, never below 0');
ok(Proof.msOf(NaN) === null && Proof.msOf(undefined) === null && Proof.msOf('5') === null && Proof.msOf(Infinity) === null, 'msOf: not a number -> null');

// ---- newTimes ----
const e0 = Proof.newTimes({ id: 'pr1', at: '2026-12-15T02:00:00.000Z', stop: 'both', add: false });
ok(JSON.stringify(e0) === JSON.stringify({ id: 'pr1', at: '2026-12-15T02:00:00.000Z', stop: 'both', add: false, cam: [], shots: [], corners: [], prep: [], save: null, send: [] }), 'newTimes: the empty entry', e0);
ok(Proof.newTimes().stop === 'deliver' && Proof.newTimes().add === false && Proof.newTimes().id === null, 'newTimes(): a delivery sheet by default');
ok(Proof.TIMES_MAX === 30, 'TIMES_MAX 30 (his choice, 15 Dec)');

// ---- keepTimes ----
const mk = (id, add) => Object.assign(Proof.newTimes({ id, add }), { save: { ms: 1 } });
let L = [];
for (let i = 1; i <= 32; i++) L = Proof.keepTimes(L, mk('p' + i));
ok(L.length === 30 && L[0].id === 'p3' && L[29].id === 'p32', 'keepTimes: the last 30, newest last (p3 … p32)', L.map((e) => e.id));
const again = Proof.keepTimes(L, Object.assign(mk('p10'), { save: { ms: 2 } }));
ok(again.length === 30 && again.filter((e) => e.id === 'p10').length === 1 && again[29].id === 'p10' && again[29].save.ms === 2, 'keepTimes: the same proof again replaces its entry and moves it last');
const withAdd = Proof.keepTimes(again, mk('p10', true));
ok(withAdd.filter((e) => e.id === 'p10').length === 2 && withAdd[29].add === true && withAdd.length === 30, 'keepTimes: Add photos on that proof is its own entry (the sheet\'s entry stays)');
ok(L.length === 30 && L[29].id === 'p32', 'keepTimes never changes the list it was given');
ok(Proof.keepTimes(null, mk('x')).length === 1 && Proof.keepTimes([null, mk('y')], mk('x')).length === 2, 'keepTimes: no list / a null entry is fine');

// ---- addSend ----
const s = (n) => ({ step: n, files: 2, toShareMs: 40, copyMs: 900, bytes: 1000, shared: true });
const A = Proof.addSend(withAdd, 'p10', s(1));
ok(A !== null && A[29].send.length === 1 && A[29].add === true && A.find((e) => e.id === 'p10' && !e.add).send.length === 0, 'addSend: onto the NEWEST entry of that proof (the Add photos one)');
ok(withAdd[29].send.length === 0, 'addSend never changes the list it was given');
ok(Proof.addSend(withAdd, 'nope', s(1)) === null && Proof.addSend(null, 'p1', s(1)) === null, 'addSend: no entry for that proof -> null (nothing written)');
let B = A;
for (let i = 2; i <= 12; i++) B = Proof.addSend(B, 'p10', s(i));
ok(B[29].send.length === 10 && B[29].send[0].step === 3 && B[29].send[9].step === 12, 'addSend: at most 10 sends kept per entry, newest last');

// ---- the wiring ----
const app = src('app.js'), cam = src('camera.js'), scan = src('scan.js'), nat = src('native.js');
ok(/S\.proofTimes = pt && Array\.isArray\(pt\.list\) \? pt\.list : \[\]/.test(app), 'app.js loads meta proofTimes at start');
ok(/proofTimes: S\.proofTimes \|\| \[\] \}\);/.test(app) && /scanTimes: S\.scanTimes \|\| \[\],/.test(app), 'Export JSON carries proofTimes beside scanTimes');
ok(!/proofTimes/.test(app.slice(app.indexOf('async function importJson'), app.indexOf('async function importJson') + 6000)), 'Import JSON never reads proofTimes (as scanTimes)');
ok(/const PT = Proof\.newTimes\(\{ id: proof\.id, at: new Date\(\)\.toISOString\(\), stop: both \? 'both' : coll \? 'collect' : 'deliver', add: adding \}\);/.test(app), 'the proof sheet opens its own times entry');
ok(/onOpened: \(ms, info\) => \{ PT\.cam\.push/.test(app) && /PT\.shots\.push\(\{ k: kk, ms: Proof\.msOf\(src\.shotMs\)/.test(app), 'camera open and each shutter are recorded');
ok(/if \(r\.find\) PT\.corners\.push/.test(app), 'each DO photo\'s page finder wait and corner find are recorded');
ok(/PT\.prep\.push\(\{ k, ms: Proof\.msOf\(tnowP\(\) - ts\), waitMs: Proof\.msOf\(ts - tq\), ok \}\)/.test(app), 'each photo\'s preparation: work and queue wait');
ok((app.match(/noteProofTimes\(\{ ms: tnowP\(\) - ts0, photos: photos\.length, notReady/g) || []).length === 2, 'Save (sheet and Add photos) records the "Stamping photos…" wait and how many were not ready');
ok(/noteSend\(id, step \+ 1, data, t0, callAt, ok\)/.test(app) && /noteSend\(id, 'extra', data, t0, callAt, ok\)/.test(app) && /askNotify\(m, \(\) => \{ t0 = tnowP\(\); share\(data, files\); \}\)/.test(app), 'both share paths record the send; the notifications question is not timed');
const noteSendSrc = app.slice(app.indexOf('function noteSend('), app.indexOf('function sendTap('));
ok(/toShareMs: Proof\.msOf\(callAt - t0\)/.test(noteSendSrc) && !/Date\.now\(\)/.test(noteSendSrc), 'a send times only the tap -> share call (and the cache copy); no wall clock');
ok(/onOpened\(tnow\(\) - t0, \{ step: st\.step(, lens: lensInfo\(st\))? \}\)/.test(cam) && /if \(!st\.opened\) \{ st\.opened = true;/.test(cam), 'camera.js: onOpened once per view (a lens switch is not counted)');
ok(/\{ srcW: s\.w, srcH: s\.h, shotMs, from: s\.from \}/.test(cam), 'camera.js: the shutter time and source go with the photo');
ok(/resolve\(\{ action, blob: action === 'retake' \? null : out, srcW, srcH, cleaned, timing, find \}\);/.test(scan) && /const find = \{ ms: tnow\(\) - tf, waitMs:/.test(scan), 'scan.js: the corner screen reports find {ms, waitMs, source}');
ok(/lastShare = \{ at: t0, copyMs: tnow\(\) - t0, files: files\.length, bytes:/.test(nat) && /lastShare: \(\) => lastShare/.test(nat) && /lastShare: \(\) => null/.test(nat), 'native.js: the cache copy is timed; lastShare() in the shell, null in a browser');
const allNew = [app, cam, scan, nat].join('\n');
ok(!/textContent = .*(proofTimes|toShareMs|shotMs)/.test(allNew), 'nothing about the timing is drawn on screen');

console.log('\n' + passes + ' passed, ' + fails + ' failed');
process.exit(fails ? 1 : 0);

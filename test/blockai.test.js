// Block AI (road notes 85 + 94): the JPEG is encoded at once where he waits on it. Proof.jpegNow / Scan.jpegNow and the
// encode helper (Proof._toBlob) on stand-in canvases, and the wiring read from the source (the browser run is tools/smoke-blockai.js).
//   node test/blockai.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const Proof = require('../proof.js');
const Scan = require('../scan.js');

let passes = 0, fails = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); } else { fails++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const B64 = Buffer.from([255, 216, 255, 224, 1, 2, 3, 255, 217]).toString('base64');
// a stand-in canvas: url = what toDataURL gives (a function may throw); idle = ms until toBlob answers (null: never; 'fail': answers null)
const canvasOf = (url, idle) => ({ calls: { url: 0, blob: 0 },
  toDataURL(type, q) { this.calls.url++; this.q = q; this.type = type; return typeof url === 'function' ? url() : url; },
  toBlob(cb) { this.calls.blob++; if (idle == null) return; setTimeout(() => cb(idle === 'fail' ? null : new Blob([new Uint8Array([9, 9])], { type: 'image/jpeg' })), idle === 'fail' ? 5 : idle); } });
const bytes = async (b) => Array.from(new Uint8Array(await b.arrayBuffer()));

(async () => {
  // ---- jpegNow (both modules) ----
  for (const [nm, M] of [['Proof', Proof], ['Scan', Scan]]) {
    const c = canvasOf('data:image/jpeg;base64,' + B64);
    const b = M.jpegNow(c, 0.92);
    ok(b instanceof Blob && b.type === 'image/jpeg' && b.size === 9 && (await bytes(b)).join() === '255,216,255,224,1,2,3,255,217', nm + '.jpegNow: the data URL bytes as an image/jpeg Blob');
    ok(c.type === 'image/jpeg' && c.q === 0.92 && c.calls.blob === 0, nm + '.jpegNow asks toDataURL for image/jpeg at the quality given, never toBlob');
    let threw = 0;
    ['data:image/png;base64,' + B64, 'data:,', 'data:image/jpeg;base64,', ''].forEach((u) => { try { M.jpegNow(canvasOf(u), 0.9); } catch (e) { threw++; } });
    ok(threw === 4, nm + '.jpegNow throws on a PNG answer, "data:,", an empty JPEG and an empty string', threw);
  }
  ok(Proof.ENC_WAIT === 400, 'ENC_WAIT 400 ms');

  // ---- the encode helper ----
  Proof.takeEncodes();
  let c = canvasOf('data:image/jpeg;base64,' + B64, null);
  let b = await Proof._toBlob(c, 0.8, 'stamp', true);
  let L = Proof.takeEncodes();
  ok(b.size === 9 && c.calls.blob === 0 && L.length === 1 && L[0].k === 'stamp' && L[0].how === 'sync' && Number.isInteger(L[0].ms), 'now: encoded at once, canvas.toBlob never asked, noted sync', L);
  ok(Proof.takeEncodes().length === 0, 'takeEncodes empties the list');

  c = canvasOf('data:image/jpeg;base64,' + B64, 20);
  b = await Proof._toBlob(c, 0.92, 'shrink');
  L = Proof.takeEncodes();
  ok(b.size === 2 && c.calls.url === 0 && L.length === 1 && L[0].how === 'idle' && L[0].k === 'shrink', 'background, toBlob answers in 20 ms: its answer is used, noted idle', L);
  await sleep(450);
  ok(c.calls.url === 0 && Proof.takeEncodes().length === 0, 'and the 400 ms take-over never runs afterwards');

  c = canvasOf('data:image/jpeg;base64,' + B64, null);
  const t0 = Date.now();
  b = await Proof._toBlob(c, 0.85, 'do');
  L = Proof.takeEncodes();
  ok(b.size === 9 && Date.now() - t0 >= 380 && Date.now() - t0 < 1500 && L.length === 1 && L[0].how === 'late' && L[0].k === 'do' && L[0].ms >= 380, 'background, toBlob never answers: jpegNow takes over after 400 ms, noted late', { ms: Date.now() - t0, L });

  c = canvasOf('data:image/jpeg;base64,' + B64, 700);
  b = await Proof._toBlob(c, 0.85, 'plain');
  await sleep(450);
  L = Proof.takeEncodes();
  ok(b.size === 9 && L.length === 1 && L[0].how === 'late', 'a toBlob answer that comes after the take-over is dropped (one note, the late one)', L);

  c = canvasOf(() => { throw new Error('no'); }, 30);
  b = await Proof._toBlob(c, 0.8, 'stamp', true);
  L = Proof.takeEncodes();
  ok(b.size === 2 && c.calls.blob === 1 && L.length === 1 && L[0].how === 'idle', 'now, but toDataURL throws: canvas.toBlob is used, noted idle', L);

  c = canvasOf(() => { throw new Error('no'); }, 600);
  b = await Proof._toBlob(c, 0.8, 'shrink');
  L = Proof.takeEncodes();
  ok(b.size === 2 && L.length === 1 && L[0].how === 'idle', 'background, the take-over cannot encode: the toBlob answer is still waited for', L);

  c = canvasOf('data:image/jpeg;base64,' + B64, 'fail');
  let rejected = false;
  try { await Proof._toBlob(c, 0.8, 'shrink'); } catch (e) { rejected = /JPEG encode failed/.test(e.message); }
  ok(rejected && Proof.takeEncodes().length === 0, 'background, toBlob answers null: rejected as before');

  for (let i = 0; i < 90; i++) await Proof._toBlob(canvasOf('data:image/jpeg;base64,' + B64), 0.8, 'stamp', true);
  ok(Proof.takeEncodes().length === 80, 'at most 80 notes are kept');

  // ---- the wiring, read from the source ----
  const proof = src('proof.js'), scan = src('scan.js'), app = src('app.js'), sn = src('tools/smoke-native.js');
  ok(/let blob = await toBlob\(c, Q1, 'stamp', !!o\.now\);[^\n]*\n\s+if \(blob\.size > MAX_BYTES\) blob = await toBlob\(c, Q2, 'stamp', !!o\.now\);/.test(proof), 'compose: both encodes follow opts.now, noted as stamp');
  ok(/toBlob\(c, PREP_Q, 'shrink'\)/.test(proof) && /toBlob\(c, DO_Q1, 'do'\)/.test(proof) && /toBlob\(c, DO_Q2, 'do'\)/.test(proof) && /toBlob\(c, Q1, 'plain'\)/.test(proof) && /toBlob\(c, Q2, 'plain'\)/.test(proof), 'shrink, composeDo and composePlain stay background encodes (no now)');
  ok((proof.match(/await toBlob\(|return toBlob\(/g) || []).length === 7, 'proof.js: seven encode calls, all through the helper');
  ok(/try \{ blob = jpegNow\(dc, 0\.92\); tm\.enc = 'sync'; \} catch \(e\) \{ blob = null; \}\n\s+if \(!blob\) \{ blob = await toBlob\(dc, 0\.92\); tm\.enc = 'idle'; \}\n\s+lap\('jpeg'\);/.test(scan), 'straighten: jpegNow first, canvas.toBlob only when it cannot; enc in the timing, inside the jpeg lap');
  ok(/await Proof\.compose\(src, stampOf\(ph\), \{ takenAt: ph\.takenAt, gps: ph\.gps \|\| null \}, \{ now: true \}\)/.test(app), 'app.js finalOf (Save): the stamp is encoded at once');
  ok(/prepOf\(ph\)\.then\(\(b\) => Proof\.compose\(b, Object\.assign\(\{\}, stampOf\(ph\), \{ receiver: '' \}\), \{ takenAt: ph\.takenAt, gps: ph\.gps \|\| null \}\)\)/.test(app), 'the gallery copy (background) keeps the waiting encode');
  ok(/gpu: !!t\.gpu, enc: t\.enc \|\| null, ms: \{/.test(app), 'scanTimes entry carries enc');
  ok(/PT\.enc = Proof\.takeEncodes\(\);/.test(app) && /stop: both \? 'both' : coll \? 'collect' : 'deliver', add: adding \}\);\n\s+Proof\.takeEncodes\(\);/.test(app), 'proofTimes entry carries enc; the notes start empty when a sheet opens');
  ok(!/textContent = [^;\n]*(\benc\b|takeEncodes|'sync'|'late')/.test(app + scan + proof), 'nothing about the encoder is drawn on screen');
  ok(/const CDP_WAIT = 90000;/.test(sn) && /DevTools call got no answer in/.test(sn) && /clearTimeout\(timer\); res\(v\);/.test(sn), 'smoke-native: a DevTools call with no answer fails after 90 s');

  console.log('\n' + passes + ' passed, ' + fails + ' failed');
  process.exit(fails ? 1 : 0);
})();

#!/usr/bin/env node
/* Block AI smoke (road notes 85 + 94): the JPEG is encoded at once where he waits on it. Real Chrome, the real app page.
 *   node tools/smoke-blockai.js
 * (1) a page kept busy (15 ms of work in every frame): Scan.jpegNow gives a real 1500 x 2000 JPEG; canvas.toBlob's wait is printed;
 * (2) Scan.straighten on a 3060 x 4080 photo, page busy: enc "sync", a 1500 x 2000 JPEG;
 * (3) Proof.compose with now (the stamp at Save): one note, stamp / sync; without now: idle or late;
 * (4) canvas.toBlob made to never answer: Proof.shrink, composeDo and composePlain still finish, each noted late after 400 ms;
 *     compose with now and straighten do not notice;
 * (5) toDataURL made to throw: compose with now and straighten fall back to canvas.toBlob (idle);
 * (6) nothing about it on screen; no request leaves the local server.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm', '.ort': 'application/octet-stream' };
const BROWSERS = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
let fails = 0, passes = 0;
function check(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); } else { fails++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

const INIT = `(() => {
  if (location.protocol !== 'http:') return;
  try { delete Navigator.prototype.serviceWorker; } catch (e) { /* ignore */ }
  window.open = () => null;
  HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute('download')) return; };
  // a 3060 x 4080 photo of a tilted page with dark blue text (as tools/smoke-blockaf.js)
  window.__aiPhoto = () => {
    const w = 3060, h = 4080, c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); const gr = g.createLinearGradient(0, 0, w, h); gr.addColorStop(0, '#555'); gr.addColorStop(1, '#222'); g.fillStyle = gr; g.fillRect(0, 0, w, h);
    g.fillStyle = '#e8e4da'; g.beginPath(); g.moveTo(w * 0.08, h * 0.06); g.lineTo(w * 0.93, h * 0.08); g.lineTo(w * 0.95, h * 0.95); g.lineTo(w * 0.06, h * 0.93); g.fill();
    g.fillStyle = '#1a2a8a'; g.font = Math.round(h / 60) + 'px sans-serif';
    for (let i = 0; i < 40; i++) g.fillText('Delivery order line ' + i + ' - qty 12 - bearing 6204 2RS', w * 0.14, h * (0.14 + i * 0.019));
    return c;
  };
  window.__aiCorners = [{ x: 3060 * 0.08, y: 4080 * 0.06 }, { x: 3060 * 0.93, y: 4080 * 0.08 }, { x: 3060 * 0.95, y: 4080 * 0.95 }, { x: 3060 * 0.06, y: 4080 * 0.93 }];
  // the page kept busy: 15 ms of work in every frame, so the main thread has no idle time
  window.__busy = (on) => { window.__busyOn = on; if (!on) return true; const f = () => { if (!window.__busyOn) return; const t = performance.now(); while (performance.now() - t < 15) { /* work */ } requestAnimationFrame(f); }; requestAnimationFrame(f); return true; };
  window.__sizeOf = async (b) => { const m = await createImageBitmap(b); const r = [m.width, m.height, b.type, b.size]; m.close(); return r; };
})();`;

function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let p = decodeURIComponent(req.url.split('?')[0]);
      if (p === '/') p = '/index.html';
      const f = path.join(ROOT, path.normalize(p));
      if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      fs.createReadStream(f).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}
const CDP_WAIT = 90000;
function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0; const pending = new Map(); const logs = []; const requests = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { const { res, rej } = pending.get(msg.id); pending.delete(msg.id); msg.error ? rej(new Error(msg.error.message)) : res(msg.result); }
    else if (msg.method === 'Network.requestWillBeSent') requests.push(msg.params.request.url);
    else if (msg.method === 'Runtime.exceptionThrown') logs.push('EXCEPTION ' + JSON.stringify(msg.params.exceptionDetails.exception && msg.params.exceptionDetails.exception.description || msg.params.exceptionDetails.text));
  };
  const opened = new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('websocket error')); });
  const send = (method, params) => new Promise((res, rej) => {
    const i = ++id;
    const timer = setTimeout(() => { if (pending.delete(i)) rej(new Error('DevTools call got no answer in ' + (CDP_WAIT / 1000) + ' s: ' + method)); }, CDP_WAIT);
    pending.set(i, { res: (v) => { clearTimeout(timer); res(v); }, rej: (e) => { clearTimeout(timer); rej(e); } });
    ws.send(JSON.stringify({ id: i, method, params: params || {} }));
  });
  return { opened, send, close: () => ws.close(), logs, requests };
}

async function main() {
  const exe = BROWSERS.find((b) => fs.existsSync(b));
  if (!exe) { console.log('No Chrome / Edge found (set CHROME=<path>).'); process.exit(2); }
  const srv = await serve();
  const origin = 'http://127.0.0.1:' + srv.address().port;
  const dbgPort = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-smoke-'));
  const proc = spawn(exe, ['--headless=new', '--enable-unsafe-swiftshader', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=384,860',
    '--remote-debugging-port=' + dbgPort, '--remote-allow-origins=*', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  let page = null;
  const cleanup = async () => {
    try { if (page) page.close(); } catch (e) { /* ignore */ }
    try { if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }); else proc.kill('SIGKILL'); } catch (e) { /* ignore */ }
    await new Promise((r) => srv.close(r));
    srv.closeAllConnections && srv.closeAllConnections();
    for (let i = 0; i < 10; i++) { try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch (e) { await sleep(300); } }
  };
  try {
    let target = null;
    for (let i = 0; i < 100 && !target; i++) {
      try { const list = await (await fetch('http://127.0.0.1:' + dbgPort + '/json/list')).json(); target = list.find((t) => t.type === 'page'); } catch (e) { /* not up yet */ }
      if (!target) await sleep(200);
    }
    if (!target) throw new Error('browser did not start');
    page = cdp(target.webSocketDebuggerUrl);
    await page.opened;
    const send = page.send;
    await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 384, height: 800, deviceScaleFactor: 1, mobile: false });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
    const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('page error: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; };
    const waitFor = async (expr, what, ms) => { const end = Date.now() + (ms || 10000); while (Date.now() < end) { if (await ev('(async () => !!(await (' + expr + ')))()').catch(() => false)) return true; await sleep(100); } throw new Error('timeout waiting for ' + what); };
    const offsite = () => page.requests.filter((u) => !u.startsWith(origin + '/') && !/^(data|blob|about|chrome-extension|devtools):/.test(u));

    await send('Page.navigate', { url: origin + '/index.html' });
    await waitFor('document.querySelector("#planBtn") && window.Scan && window.Proof && window.WaypointDebug', 'the app');
    const J = async (expr) => JSON.parse(await ev('(async () => JSON.stringify(await (' + expr + ')))()'));
    const PROOF = '{ placeName: "Delta Works Sdn Bhd", address: "12 Jalan D, Shah Alam", items: ["Fuse"], receiver: "Ali", doneAt: "2026-12-15T06:00:00.000Z" }';

    console.log('1. a busy page: jpegNow gives the JPEG at once');
    await ev('window.__busy(true)');
    await sleep(300);
    const r1 = await J(`(async () => {
      const c = document.createElement('canvas'); c.width = 1500; c.height = 2000; c.getContext('2d').drawImage(window.__aiPhoto(), 0, 0, 1500, 2000);
      let t = performance.now(); const b = Scan.jpegNow(c, 0.92); const syncMs = Math.round(performance.now() - t);
      const p = Proof.jpegNow(c, 0.92);
      t = performance.now(); const a = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92)); const idleMs = Math.round(performance.now() - t);
      return { s: await window.__sizeOf(b), p: await window.__sizeOf(p), a: await window.__sizeOf(a), syncMs, idleMs };
    })()`);
    check(r1.s[0] === 1500 && r1.s[1] === 2000 && r1.s[2] === 'image/jpeg' && r1.s[3] > 20000, 'Scan.jpegNow: a real 1500 x 2000 image/jpeg', r1.s);
    check(r1.p.join() === r1.s.join(), 'Proof.jpegNow: the same picture, the same bytes count', r1.p);
    check(Math.abs(r1.a[3] - r1.s[3]) <= r1.s[3] * 0.02 && r1.a[0] === 1500, 'the same size as canvas.toBlob gives at this quality (within 2%)', { sync: r1.s[3], idle: r1.a[3] });
    console.log('  info busy page, 1500 x 2000 at 0.92: jpegNow ' + r1.syncMs + ' ms, canvas.toBlob ' + r1.idleMs + ' ms');

    console.log('2. Scan.straighten, page busy');
    const r2 = await J(`(async () => {
      const bmp = await createImageBitmap(window.__aiPhoto()); const tm = {};
      const b = await Scan.straighten(bmp, window.__aiCorners, 2000, { clean: true, timing: tm });
      return { s: await window.__sizeOf(b), tm };
    })()`);
    check(r2.tm.enc === 'sync' && typeof r2.tm.jpeg === 'number' && r2.s[0] === 1500 && r2.s[1] === 2000 && r2.s[2] === 'image/jpeg', 'enc sync; a 1500 x 2000 JPEG; the jpeg step timed', r2);
    console.log('  info straighten with clean-up, page busy: ' + JSON.stringify(r2.tm));

    console.log('3. Proof.compose: with now (the stamp at Save) and without');
    const r3 = await J(`(async () => {
      const src = await new Promise((r) => { const c = document.createElement('canvas'); c.width = 1200; c.height = 1600; c.getContext('2d').drawImage(window.__aiPhoto(), 0, 0, 1200, 1600); c.toBlob(r, 'image/jpeg', 0.92); });
      window.__aiSrc = src;
      Proof.takeEncodes();
      const b = await Proof.compose(src, ${PROOF}, { takenAt: Date.parse('2026-12-15T06:00:00.000Z'), gps: null }, { now: true });
      const L1 = Proof.takeEncodes();
      const b2 = await Proof.compose(src, ${PROOF}, { takenAt: Date.parse('2026-12-15T06:00:00.000Z'), gps: null });
      const L2 = Proof.takeEncodes();
      return { s: await window.__sizeOf(b), s2: await window.__sizeOf(b2), L1, L2 };
    })()`);
    check(r3.L1.length >= 1 && r3.L1.every((x) => x.k === 'stamp' && x.how === 'sync' && Number.isInteger(x.ms)) && r3.s[0] === 1200 && r3.s[1] === 1600 && r3.s[2] === 'image/jpeg', 'with now: every encode noted stamp / sync; a 1200 x 1600 JPEG', r3);
    check(r3.L2.length >= 1 && r3.L2.every((x) => x.k === 'stamp' && (x.how === 'idle' || x.how === 'late')) && r3.s2[0] === 1200, 'without now (the gallery copy): idle or late, never sync', r3.L2);
    check(Math.abs(r3.s[3] - r3.s2[3]) <= r3.s[3] * 0.02, 'both ways give the same picture size (within 2%)', [r3.s[3], r3.s2[3]]);

    console.log('4. canvas.toBlob never answers');
    const r4 = await J(`(async () => {
      const real = HTMLCanvasElement.prototype.toBlob; HTMLCanvasElement.prototype.toBlob = function () { /* never */ };
      try {
        Proof.takeEncodes();
        const t = performance.now();
        const a = await Proof.shrink(window.__aiSrc), b = await Proof.composeDo(window.__aiSrc), c = await Proof.composePlain(window.__aiSrc);
        const L = Proof.takeEncodes(), ms = Math.round(performance.now() - t);
        const d = await Proof.compose(window.__aiSrc, ${PROOF}, {}, { now: true }); const L2 = Proof.takeEncodes();
        const bmp = await createImageBitmap(window.__aiPhoto()); const tm = {}; const e = await Scan.straighten(bmp, window.__aiCorners, 2000, { clean: false, timing: tm });
        return { a: await window.__sizeOf(a), b: await window.__sizeOf(b), c: await window.__sizeOf(c), d: await window.__sizeOf(d), e: await window.__sizeOf(e), L, L2, ms, enc: tm.enc };
      } finally { HTMLCanvasElement.prototype.toBlob = real; }
    })()`);
    check(r4.L.length === 3 && r4.L.map((x) => x.k).join() === 'shrink,do,plain' && r4.L.every((x) => x.how === 'late' && x.ms >= 380), 'shrink, composeDo, composePlain: each finished by the take-over after 400 ms (late)', r4.L);
    check(r4.a[0] === 1200 && r4.b[0] === 1200 && r4.c[0] === 1200 && [r4.a, r4.b, r4.c].every((s) => s[2] === 'image/jpeg' && s[3] > 10000), 'and each is a real JPEG', [r4.a, r4.b, r4.c]);
    check(r4.L2.every((x) => x.how === 'sync') && r4.L2.length >= 1 && r4.d[0] === 1200 && r4.enc === 'sync' && r4.e[0] === 1500, 'compose with now and straighten never needed canvas.toBlob', { L2: r4.L2, enc: r4.enc });
    console.log('  info three background encodes with a dead canvas.toBlob: ' + r4.ms + ' ms in all');

    console.log('5. toDataURL throws: the old encoder is the fallback');
    const r5 = await J(`(async () => {
      const real = HTMLCanvasElement.prototype.toDataURL; HTMLCanvasElement.prototype.toDataURL = function () { throw new Error('no'); };
      try {
        Proof.takeEncodes();
        const d = await Proof.compose(window.__aiSrc, ${PROOF}, {}, { now: true }); const L = Proof.takeEncodes();
        const bmp = await createImageBitmap(window.__aiPhoto()); const tm = {}; const e = await Scan.straighten(bmp, window.__aiCorners, 2000, { clean: false, timing: tm });
        return { d: await window.__sizeOf(d), e: await window.__sizeOf(e), L, enc: tm.enc };
      } finally { HTMLCanvasElement.prototype.toDataURL = real; }
    })()`);
    check(r5.L.length >= 1 && r5.L.every((x) => x.how === 'idle') && r5.d[0] === 1200 && r5.enc === 'idle' && r5.e[0] === 1500 && r5.e[2] === 'image/jpeg', 'compose with now and straighten still give their JPEG (idle)', r5);

    console.log('6. nothing on screen, nothing off the local server');
    await ev('window.__busy(false)');
    const shown = await ev('document.body.innerText');
    check(!/\bsync\b|\bidle\b|takeEncodes|jpegNow/.test(shown), 'nothing about the encoder on screen');
    check(offsite().length === 0, 'no request left the local server', offsite());
    check(!page.logs.some((l) => /EXCEPTION/.test(l)), 'no page exceptions', page.logs);
  } catch (e) {
    fails++;
    console.log('  ERROR ' + (e && e.stack || e));
  } finally {
    await cleanup();
  }
  console.log('\n' + passes + ' passed, ' + fails + ' failed');
  process.exit(fails ? 1 : 0);
}

main();

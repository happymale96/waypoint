#!/usr/bin/env node
/* Mocked browser smoke for the DO scanner's page finder (block B: vendor/scan + scan.js).
 *   node tools/smoke-scan.js          (node tools/smoke-scan.js --g1 runs the model gate only)
 * Serves this repo on a free local port, drives a headless Chrome / Edge over the DevTools protocol (360 px wide), clock PINNED
 * to 26 Nov 2026 14:00 Malaysia time, TomTom / geolocation mocked in the page, the service worker removed (as every smoke).
 * Every request the page makes is recorded: none may leave the local server.
 * (1) G1: import('./vendor/scan/scanic-mlDetector.js'), detectDocumentMl on a generated 1200 x 1600 photo (dark table 40, a
 *     skewed white page 225 with grey text bars), assetBaseUrl = this server's vendor/scan/, numThreads 1: corners
 *     {topLeft, topRight, bottomRight, bottomLeft} in the canvas's pixels and a numeric score; load ms and inference ms printed.
 * (2) Scan._setMl returning a rough quad (the T1 offsets x 6.25) on a generated 4000 x 3000 photo with the bright floor strip:
 *     the proof sheet, DO photo through the file input, the corner screen: all four handles within 12 px (0.3% of 4000) of the
 *     drawn page; Use -> a JPEG whose aspect is within 3% of the page's.
 * (3) Scan._setMl returning null: as build a0965a41 (the classical corners, the same hint text).
 * (4) the real model + refineQuad after a warm-up, on the 4000 x 3000 still: under 2,000 ms (printed).
 * Needs Node 22+ (global WebSocket / fetch) and Chrome or Edge (set CHROME=<path> to choose one). Exit 1 on failure.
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
const G1_ONLY = process.argv.includes('--g1');

let fails = 0, passes = 0;
function check(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); } else { fails++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

const PIN = Date.UTC(2026, 10, 26, 6, 0, 0); // 26 Nov 2026 14:00 MYT
const SEED = {
  'waypoint:settings:main': { googleKey: '', tomtomKey: 'test-tomtom', seeded: true, defaultLang: 'ms', nav: 'waze', driverName: 'Calvin', autoReach: false, keepScreenOn: false, lunchBreakOn: false },
  'waypoint:places:home': { id: 'home', name: 'Home (Bloomsvale)', address: 'Bloomsvale', lat: 3.0757673, lng: 101.6609445, type: 'home', dwellMin: 0, closedWindows: [] },
  'waypoint:places:pD': { id: 'pD', name: 'Delta Works', address: 'D St', lat: 3.17, lng: 101.62, type: 'factory', dwellMin: 15, closedWindows: [] },
  'waypoint:jobs:j2': { id: 'j2', pickups: [], inHandItem: 'Fuse', deliveryPlaceId: 'pD', notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null, createdAt: '2026-11-26T01:01:00.000Z' },
};

// the page (tl, tr, br, bl) and the floor strip of test/scanml.test.js at 640 x 480, scaled x 6.25 to 4000 x 3000
const K = 6.25;
const QUAD = [[120, 60], [520, 80], [540, 420], [100, 400]].map(([x, y]) => [x * K, y * K]);
const ROUGH = [[127, 54], [514, 87], [547, 426], [93, 394]].map(([x, y]) => [x * K, y * K]);
const STRIP = [500 * K, 380 * K, 640 * K, 480 * K];

const INIT = `(() => {
  const RealDate = Date, PIN = ${PIN};
  if (location.protocol !== 'http:') return;
  const st = sessionStorage.getItem('__off');
  window.__off = st != null ? Number(st) : 0;
  window.__advance = (ms) => { window.__off += ms; sessionStorage.setItem('__off', String(window.__off)); return true; };
  window.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(PIN + window.__off); else super(...a); }
    static now() { return PIN + window.__off; }
  };
  try { delete Navigator.prototype.serviceWorker; } catch (e) { /* ignore */ }
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
    getCurrentPosition(ok) { setTimeout(() => ok({ coords: { latitude: 3.07, longitude: 101.65, accuracy: 20, speed: 3 }, timestamp: Date.now() }), 0); },
    watchPosition() { return 1; }, clearWatch() {},
  } });
  try { navigator.permissions.query = async () => ({ state: 'granted', addEventListener() {} }); } catch (e) { /* ignore */ }
  window.open = () => null;
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } });
  HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute('download')) return; };
  // getUserMedia refused: the camera view offers "Use phone camera" (the file input)
  if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Permission denied', 'NotAllowedError'); };
  const km = (a, b) => { const r = Math.PI / 180, dl = (b.lat - a.lat) * r, dg = (b.lng - a.lng) * r;
    const x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dg / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
  const realFetch = window.fetch.bind(window);
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, init) => {
    const u = String(url && url.url || url);
    if (u.includes('api.tomtom.com') && u.includes('/calculateRoute/')) {
      const q = u.split('/calculateRoute/')[1].split('/')[0].split(/[,:]/).map(Number);
      const k = km({ lat: q[0], lng: q[1] }, { lat: q[2], lng: q[3] }), s = Math.round(k * 1.3 / 40 * 3600);
      return json({ routes: [{ summary: { travelTimeInSeconds: s, historicTrafficTravelTimeInSeconds: s, lengthInMeters: Math.round(k * 1300) } }] });
    }
    if (u.includes('api.tomtom.com') || u.includes('googleapis.com')) return new Response('{}', { status: 500 });
    return realFetch(url, init);
  };
  // G1's photo: 1200 x 1600, dark table 40, a skewed white page 225 with grey text bars
  window.__g1Canvas = () => {
    const c = document.createElement('canvas'); c.width = 1200; c.height = 1600;
    const g = c.getContext('2d'); g.fillStyle = 'rgb(40,40,40)'; g.fillRect(0, 0, 1200, 1600);
    const q = [[190, 170], [1010, 240], [1060, 1420], [130, 1360]];
    g.fillStyle = 'rgb(225,225,225)'; g.beginPath(); q.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.fill();
    g.fillStyle = 'rgb(120,120,120)';
    for (let k = 0; k < 12; k++) g.fillRect(300, 330 + k * 80, 520 - (k % 3) * 90, 22);
    window.__g1Quad = q;
    return c;
  };
  // the block B photo: 4000 x 3000, table 40, page 225 (QUAD), a bright floor strip 215 over the bottom-right
  window.__stripPhoto = async () => {
    const c = document.createElement('canvas'); c.width = 4000; c.height = 3000;
    const g = c.getContext('2d'); g.fillStyle = 'rgb(40,40,40)'; g.fillRect(0, 0, 4000, 3000);
    const s = ${JSON.stringify(STRIP)}; g.fillStyle = 'rgb(215,215,215)'; g.fillRect(s[0], s[1], s[2] - s[0], s[3] - s[1]);
    const q = ${JSON.stringify(QUAD)};
    g.fillStyle = 'rgb(225,225,225)'; g.beginPath(); q.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.fill();
    return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
  };
  window.__feedBlob = (blob, name) => {
    const inp = document.getElementById('proofFile');
    const dt = new DataTransfer(); dt.items.add(new File([blob], name, { type: 'image/jpeg' }));
    inp.files = dt.files; inp.dispatchEvent(new Event('change'));
    return true;
  };
  try {
    if (!localStorage.getItem('__seeded')) {
      const seed = ${JSON.stringify(SEED)};
      Object.keys(seed).forEach((k) => localStorage.setItem(k, JSON.stringify(seed[k])));
      localStorage.setItem('__seeded', '1');
    }
  } catch (e) { /* ignore */ }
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
function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0; const pending = new Map(); const logs = []; const requests = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { const { res, rej } = pending.get(msg.id); pending.delete(msg.id); msg.error ? rej(new Error(msg.error.message)) : res(msg.result); }
    else if (msg.method === 'Network.requestWillBeSent') requests.push(msg.params.request.url);
    else if (msg.method === 'Runtime.exceptionThrown') logs.push('EXCEPTION ' + JSON.stringify(msg.params.exceptionDetails.exception && msg.params.exceptionDetails.exception.description || msg.params.exceptionDetails.text));
    else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') logs.push('console.error ' + msg.params.args.map((a) => a.value || a.description).join(' '));
  };
  const opened = new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('websocket error')); });
  const send = (method, params) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params: params || {} })); });
  return { opened, send, close: () => ws.close(), logs, requests };
}

async function main() {
  const exe = BROWSERS.find((b) => fs.existsSync(b));
  if (!exe) { console.log('No Chrome / Edge found (set CHROME=<path>).'); process.exit(2); }
  const srv = await serve();
  const origin = 'http://127.0.0.1:' + srv.address().port;
  const appUrl = origin + '/index.html';
  const dbgPort = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-smoke-'));
  const proc = spawn(exe, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=360,860',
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
    await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 1, mobile: false });
    await send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Kuala_Lumpur' }).catch(() => {});
    await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
    const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('page error: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; };
    const waitFor = async (expr, what, ms) => { const end = Date.now() + (ms || 10000); while (Date.now() < end) { if (await ev('(async () => !!(await (' + expr + ')))()').catch(() => false)) return true; await sleep(100); } throw new Error('timeout waiting for ' + what + (page.logs.length ? ' [page: ' + page.logs.join(' | ') + ']' : '')); };
    const click = (sel) => ev('(() => { const e = document.querySelector(' + JSON.stringify(sel) + '); if (!e) throw new Error("no " + ' + JSON.stringify(sel) + '); e.click(); return true; })()');
    const offsite = () => page.requests.filter((u) => !u.startsWith(origin + '/') && !/^(data|blob|about|chrome-extension|devtools):/.test(u));

    console.log('load (clock pinned to 26 Nov 2026 14:00 MYT)');
    await send('Page.navigate', { url: appUrl });
    await waitFor('document.querySelector("#planBtn") && window.Scan', 'the app');
    check(await ev('new Date().toISOString()') === '2026-11-26T06:00:00.000Z', 'clock pinned');

    console.log('1. G1: the real page finder, self-hosted');
    const base = origin + '/vendor/scan/';
    const g1 = await ev(`(async () => {
      const t0 = performance.now();
      const m = await import('./vendor/scan/scanic-mlDetector.js');
      const c = window.__g1Canvas();
      const r1 = await m.detectDocumentMl(c, { assetBaseUrl: ${JSON.stringify(base)}, numThreads: 1 });
      const load = performance.now() - t0;
      const t1 = performance.now();
      const r2 = await m.detectDocumentMl(c, { assetBaseUrl: ${JSON.stringify(base)}, numThreads: 1 });
      const second = performance.now() - t1;
      const inf = (r2.timings || []).find((t) => t.step === 'ML Inference');
      return { load: Math.round(load), second: Math.round(second), inference: inf ? Number(inf.ms) : null, corners: r1.corners, score: r1.score, success: r1.success, q: window.__g1Quad };
    })()`).catch((e) => ({ error: e.message }));
    const keys = g1.corners ? Object.keys(g1.corners).join() : '';
    const inPx = g1.corners && Object.values(g1.corners).every((p) => isFinite(p.x) && isFinite(p.y) && p.x >= -50 && p.x <= 1250 && p.y >= -50 && p.y <= 1650);
    const g1err = g1.corners ? ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'].map((k, i) => Math.round(Math.hypot(g1.corners[k].x - g1.q[i][0], g1.corners[k].y - g1.q[i][1]))) : null;
    check(!g1.error && keys === 'topLeft,topRight,bottomRight,bottomLeft' && inPx && typeof g1.score === 'number' && isFinite(g1.score),
      'G1: detectDocumentMl resolves with {topLeft, topRight, bottomRight, bottomLeft} in the canvas\'s pixels and a numeric score (' + (g1.score != null ? g1.score.toFixed(3) : '-') + '; corner error px ' + (g1err || []).join(', ') + ')', g1);
    console.log('  info G1 load + first run ' + g1.load + ' ms; second run ' + g1.second + ' ms, of which inference ' + g1.inference + ' ms');
    check(offsite().length === 0, 'G1: no request left the local server (' + page.requests.length + ' requests)', offsite());

    if (!G1_ONLY) await rest({ ev, waitFor, click, send, appUrl, offsite });
    check(!page.logs.some((l) => /EXCEPTION/.test(l)), 'no page exceptions', page.logs);
  } catch (e) {
    fails++;
    console.log('  FAIL ' + e.message);
  } finally {
    await cleanup();
  }
  console.log('\n' + passes + ' passed, ' + fails + ' failed');
  process.exit(fails ? 1 : 0);
}

async function rest({ ev, waitFor, click, send, appUrl, offsite }) {
  const advance = (ms) => ev('window.__advance(' + ms + ')');
  const cardOf = (nm) => '[...document.querySelectorAll(".timeline .card.stop")].find((c) => { const n = c.querySelector(".nm") || c.querySelector(".title"); return n && n.textContent.indexOf(' + JSON.stringify(nm) + ') >= 0; })';
  const tapPrimary = (nm) => ev('(() => { const b = (' + cardOf(nm) + ').querySelector(".stop-btns button.ok"); b.click(); return b.textContent; })()');
  // the corner screen's handles in the still's pixels (the still is 4000 px wide)
  const handles = () => ev('(() => { const im = document.getElementById("scanImg").getBoundingClientRect(), k = im.width / 4000; return [...document.querySelectorAll("#scanScreen .scan-handle")].map((x) => { const r = x.getBoundingClientRect(); return [(r.left + r.width / 2 - im.left) / k, (r.top + r.height / 2 - im.top) / k]; }); })()');
  const openDo = async (what) => {
    await click('#proofDoBtn');
    await waitFor('document.getElementById("camFallback")', 'the refused-camera message (' + what + ')');
    await click('#camFallback');
    await waitFor('!document.getElementById("camView")', 'the camera view closed (' + what + ')');
  };
  const cornerScreen = (what) => waitFor('document.getElementById("scanScreen") && document.querySelectorAll("#scanScreen .scan-handle").length === 4 && document.getElementById("scanImg").width > 0', 'the corner screen (' + what + ')', 20000);

  console.log('2. model corners (rough, the T1 offsets x 6.25) + refineQuad on a 4000 x 3000 photo with the bright floor strip');
  await click('#planBtn');
  await waitFor('window.WaypointDebug && WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && document.querySelectorAll(".timeline .card.stop").length >= 1', 'the planned route');
  check(await tapPrimary('Delta Works') === 'REACHED', 'Delta Works: REACHED');
  await advance(60000);
  await tapPrimary('Delta Works');
  await waitFor('document.getElementById("proofSheet")', 'the proof sheet');
  await ev('window.__mlCalls = 0; Scan._setMl(async (bmp) => { window.__mlCalls++; const sx = bmp.width / 4000, sy = bmp.height / 3000; return { corners: ' + JSON.stringify(ROUGH) + '.map(([x, y]) => ({ x: x * sx, y: y * sy })), score: 0.95 }; }); true');
  await openDo('2');
  await ev('window.__stripPhoto().then((b) => window.__feedBlob(b, "IMG_STRIP.jpg"))');
  await cornerScreen('2');
  const h2 = await handles();
  const e2 = h2.map((p, i) => Math.hypot(p[0] - QUAD[i][0], p[1] - QUAD[i][1]));
  check(await ev('window.__mlCalls') === 1, 'the corner screen asked the page finder once');
  check(e2.every((e) => e <= 12), 'all four handles within 12 px (0.3% of 4000) of the drawn page (tl, tr, br, bl: ' + e2.map((e) => e.toFixed(1)).join(', ') + ')', { h2, QUAD });
  const btns = await ev('({ hint: document.getElementById("scanHint").textContent, btns: [...document.querySelectorAll("#scanScreen .scan-actions button")].map((b) => b.textContent).join("|"), clean: document.getElementById("scanClean").closest("label").textContent.trim(), src: document.getElementById("scanSrc").textContent })');
  check(btns.hint === 'Drag the corners onto the page' && btns.btns === 'Retake|Keep as shot|Use' && btns.clean === 'Clean up page' && btns.src === '4000 x 3000', 'the hint and every button as before (' + btns.hint + ')', btns);
  await click('#scanUse');
  await waitFor('!document.getElementById("scanScreen") && document.querySelectorAll("#proofThumbs .proof-group[data-kind=do] .proof-thumb").length === 1', 'the straightened DO photo', 30000);
  const out2 = await ev('(async () => { const p = (await Proof.listProofs()).find((x) => x.state === "draft"); const ph = (await Proof.photosOf(p.id)).find((x) => x.kind === "do"); const b = await createImageBitmap(ph.blob); return { w: b.width, h: b.height, type: ph.blob.type }; })()');
  const d = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const pageAspect = ((d(QUAD[0], QUAD[1]) + d(QUAD[3], QUAD[2])) / 2) / ((d(QUAD[0], QUAD[3]) + d(QUAD[1], QUAD[2])) / 2);
  const aspErr = Math.abs(out2.w / out2.h - pageAspect) / pageAspect;
  check(out2.type === 'image/jpeg' && aspErr <= 0.03, 'Use: a JPEG (' + out2.w + ' x ' + out2.h + ') whose aspect is within 3% of the page\'s (' + (aspErr * 100).toFixed(2) + '% off)', { out2, pageAspect });

  console.log('3. Scan._setMl returning null: as build a0965a41 (classical corners or inset, the same hint text)');
  await ev('Scan._setMl(async () => null); true');
  // what a0965a41 did: detectPage on the <= 640 px copy, scaled back; else inset 8% (worked out here, in the page, the old way)
  const expectOld = (fn) => ev(`(async () => { const blob = await (${fn})(); const bmp = await createImageBitmap(blob);
    const k = Math.min(1, 640 / Math.max(bmp.width, bmp.height)), w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
    const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; g.drawImage(bmp, 0, 0, w, h);
    const f = Scan.detectPage(Scan.toGray(g.getImageData(0, 0, w, h).data, w, h), w, h);
    const q = f ? f.map((p) => [p.x * bmp.width / w, p.y * bmp.height / h]) : Scan.insetCorners(bmp.width, bmp.height).map((p) => [p.x, p.y]);
    return { q, hint: f ? 'Drag the corners onto the page' : 'Page not found - drag the corners onto the page' }; })()`);
  const old3 = await expectOld('window.__stripPhoto');
  await openDo('3');
  await ev('window.__stripPhoto().then((b) => window.__feedBlob(b, "IMG_STRIP2.jpg"))');
  await cornerScreen('3');
  const h3 = await handles();
  const e3 = h3.map((p, i) => Math.hypot(p[0] - old3.q[i][0], p[1] - old3.q[i][1]));
  const hint3 = await ev('document.getElementById("scanHint").textContent');
  check(e3.every((e) => e <= 1.5) && hint3 === old3.hint, 'the strip photo: the handles where a0965a41 put them (classical; within ' + Math.max(...e3).toFixed(2) + ' px), hint "' + hint3 + '"', { h3, old: old3 });
  const brOld = Math.hypot(old3.q[2][0] - QUAD[2][0], old3.q[2][1] - QUAD[2][1]);
  console.log('  info the old method\'s bottom-right on the strip photo: ' + Math.round(brOld) + ' px from the page corner (the fault block B fixes)');
  await click('#scanRetake');
  await waitFor('!document.getElementById("scanScreen")', 'Retake');
  await ev('window.__darkPhoto = async () => { const c = document.createElement("canvas"); c.width = 4000; c.height = 3000; const g = c.getContext("2d"); g.fillStyle = "rgb(40,40,40)"; g.fillRect(0, 0, 4000, 3000); return new Promise((r) => c.toBlob(r, "image/jpeg", 0.9)); }; true');
  const old3b = await expectOld('window.__darkPhoto');
  await openDo('3b');
  await ev('window.__darkPhoto().then((b) => window.__feedBlob(b, "IMG_DARK.jpg"))');
  await cornerScreen('3b');
  const h3b = await handles();
  const e3b = h3b.map((p, i) => Math.hypot(p[0] - old3b.q[i][0], p[1] - old3b.q[i][1]));
  const hint3b = await ev('document.getElementById("scanHint").textContent');
  check(e3b.every((e) => e <= 1.5) && hint3b === 'Page not found - drag the corners onto the page' && old3b.hint === hint3b, 'no page: inset 8% and "Page not found - drag the corners onto the page", as a0965a41', { h3b, old3b, hint3b });
  await click('#scanRetake');
  await waitFor('!document.getElementById("scanScreen")', 'Retake (3b)');

  console.log('4. the real page finder + refineQuad after a warm-up, on the 4000 x 3000 still');
  const t4 = await ev(`(async () => { Scan._setMl(null); const bmp = await createImageBitmap(await window.__stripPhoto());
    const ready = await Scan.mlLoad(); await Scan._cornersFor(bmp); // warm-up
    const t0 = performance.now(); const r = await Scan._cornersFor(bmp); const ms = performance.now() - t0;
    const t1 = performance.now(); const m = await Scan.mlCorners(bmp); const mlMs = performance.now() - t1;
    return { ready, ms: Math.round(ms), mlMs: Math.round(mlMs), source: r.source, corners: r.corners.map((p) => [p.x, p.y]), score: m && m.score, state: Scan.mlState() }; })()`);
  const e4 = t4.corners.map((p, i) => Math.round(Math.hypot(p[0] - QUAD[i][0], p[1] - QUAD[i][1])));
  check(t4.ready && t4.state === 'ready' && t4.ms < 2000, 'page finder + refine (the corner screen\'s corners) after warm-up: ' + t4.ms + ' ms (under 2,000; the model alone ' + t4.mlMs + ' ms)', t4);
  console.log('  info real model on the strip photo: score ' + (t4.score != null ? t4.score.toFixed(3) : '-') + ', source ' + t4.source + ', corner error px ' + e4.join(', '));

  console.log('5. Settings: the page finder line');
  await click('#proofCancel').catch(() => {});
  await sleep(300);
  await click('#tabs button[data-tab="settings"]');
  await waitFor('document.getElementById("scanModelLine") && document.getElementById("scanModelLine").textContent === "Scanner: page finder ready"', 'the Settings line to read ready (after the 5 s download)', 30000);
  const sl = await ev('(() => { const l = document.getElementById("scanModelLine"), p = document.getElementById("proofLine"); return { text: l.textContent, under: p.nextElementSibling === l, cached: null }; })()');
  const cached = await ev('caches.open("waypoint-scanmodel-1").then((c) => c.keys()).then((k) => k.map((r) => r.url.split("/").pop()).sort())');
  check(sl.under && cached.length === 5, '"Scanner: page finder ready", the line right under the proof storage line; the five files in waypoint-scanmodel-1', { sl, cached });
  check(offsite().length === 0, 'no request left the local server (whole run)', offsite());
}

main();

#!/usr/bin/env node
/* Mocked browser smoke for block AF (road notes 83 and 85).
 *   node tools/smoke-blockaf.js
 * Serves this repo on a free local port, drives a headless Chrome / Edge over the DevTools protocol at 384 px, clock PINNED to
 * 26 Nov 2026 14:00 Malaysia time, TomTom / geolocation mocked, the service worker removed. The browser runs WITH WebGL (no
 * --disable-gpu; SwiftShader allowed as the fallback), so the straightening's graphics-chip path is the one tested.
 * (1) road note 83, the job sheet: no Collect | Deliver switch until the job has a pickup place, a delivery place and a time; then
 *     Deliver is on and the labels read "Arrive after / Arrive before"; Collect -> "Collect after / Collect before"; saved as
 *     job.timeWhich 'collect'; the Plan row reads "collect after 2:00 pm"; an in-hand job never shows the switch; clearing the time
 *     hides it and the save drops the field; the two buttons fit at 384 px.
 * (2) road note 85, Scan.glWarp against Scan.warp on a 3060 x 4080 photo: same size, every channel within 1 step; straighten()
 *     reports gpu true with WebGL and gpu false with Scan._setGl(false); the timings are numbers.
 * (3) the proof sheet's DO photo through the corner screen and Use: one scanTimes entry (gpu true, cleaned, ms per step), and
 *     Export JSON carries it.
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
  // block J (W1): a supplier collection, for the collection proof sheet
  'waypoint:places:pS': { id: 'pS', name: 'Sigma Supply', address: 'S St', lat: 3.12, lng: 101.63, type: 'supplier', dwellMin: 10, closedWindows: [] },
  // block AF (1): Tung Lim -> Jebco, no times yet; an in-hand job to Jebco
  'waypoint:places:pT': { id: 'pT', name: 'Tung Lim Press Sdn Bhd', address: 'T St', lat: 3.10, lng: 101.64, type: 'supplier', dwellMin: 10, closedWindows: [] },
  'waypoint:places:pJ': { id: 'pJ', name: 'Kumpulan Jebco (M) Sdn Bhd', address: 'J St', lat: 3.15, lng: 101.61, type: 'factory', dwellMin: 30, closedWindows: [] },
  'waypoint:jobs:jT': { id: 'jT', pickups: [{ placeId: 'pT', item: 'Belt sample', done: false }], inHandItem: '', deliveryPlaceId: 'pJ', notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null, createdAt: '2026-11-26T01:03:00.000Z' },
  'waypoint:jobs:jH': { id: 'jH', pickups: [], inHandItem: 'Gasket', deliveryPlaceId: 'pJ', notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null, createdAt: '2026-11-26T01:04:00.000Z' },
  'waypoint:jobs:j3': { id: 'j3', pickups: [{ placeId: 'pS', item: 'Bearing', done: false }], inHandItem: '', deliveryPlaceId: null, notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null, createdAt: '2026-11-26T01:02:00.000Z' },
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
    if (u.includes('api.tomtom.com')) window.__lastTT = performance.now();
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
  // block AF (2): a 3060 x 4080 photo of a tilted page with dark blue text
  window.__afPhoto = () => {
    const w = 3060, h = 4080, c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); const gr = g.createLinearGradient(0, 0, w, h); gr.addColorStop(0, '#555'); gr.addColorStop(1, '#222'); g.fillStyle = gr; g.fillRect(0, 0, w, h);
    g.fillStyle = '#e8e4da'; g.beginPath(); g.moveTo(w * 0.08, h * 0.06); g.lineTo(w * 0.93, h * 0.08); g.lineTo(w * 0.95, h * 0.95); g.lineTo(w * 0.06, h * 0.93); g.fill();
    g.fillStyle = '#1a2a8a'; g.font = Math.round(h / 60) + 'px sans-serif';
    for (let y = h * 0.15; y < h * 0.85; y += h * 0.025) g.fillText('Delivery order 12345 Jebco qty 2 pcs', w * 0.14, y);
    window.__afCorners = [{ x: w * 0.08, y: h * 0.06 }, { x: w * 0.93, y: h * 0.08 }, { x: w * 0.95, y: h * 0.95 }, { x: w * 0.06, y: h * 0.93 }];
    return c;
  };
  window.__exported = null;
  const realOU = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (b) => { try { if (b && b.type === 'application/json') b.text().then((t) => { window.__exported = t; }); } catch (e) { /* ignore */ } return realOU(b); };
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

    await rest({ ev, waitFor, click, send, appUrl, offsite });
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

async function rest({ ev, waitFor, click, offsite }) {
  const advance = (ms) => ev('window.__advance(' + ms + ')');
  const tab = async (name) => { await click('#tabs button[data-tab="' + name + '"]'); await sleep(200); };
  const labels = () => ev('[...document.querySelectorAll("#timeRow label.field")].map((l) => l.textContent).join("|")');
  const sw = () => ev('(() => { const s = document.getElementById("timeWhich"); return s ? [...s.querySelectorAll("button")].map((b) => b.textContent + (b.classList.contains("on") ? "*" : "")).join("|") : null; })()');
  const setTime = (id, v) => ev('(() => { const i = document.getElementById(' + JSON.stringify(id) + '); i.value = ' + JSON.stringify(v) + '; i.dispatchEvent(new Event("input")); i.dispatchEvent(new Event("change")); return true; })()');
  const openJob = async (id, item) => {
    await ev('(() => { const r = [...document.querySelectorAll(".job-main")].find((x) => x.textContent.indexOf(' + JSON.stringify(item) + ') >= 0); r.click(); return true; })()');
    await waitFor('document.getElementById("editJobSheet") && document.getElementById("timeRow")', 'the edit sheet of ' + id);
  };
  const jobOf = (id) => ev('(() => { const j = WaypointDebug.S.jobs.find((x) => x.id === ' + JSON.stringify(id) + '); return { timeWhich: j.timeWhich === undefined ? "(none)" : j.timeWhich, after: j.arriveAfter, before: j.arriveBefore }; })()');
  const save = async () => { await click('#saveJobBtn'); await waitFor('!document.getElementById("editJobSheet")', 'the sheet closed'); await sleep(200); };

  console.log('1. road note 83: the time window\'s Collect | Deliver');
  await tab('plan');
  await openJob('jT', 'Belt sample');
  check(await sw() === null && await labels() === 'Arrive after|Arrive before', 'no time yet: no switch, labels "Arrive after|Arrive before"');
  await setTime('jobAfter', '14:00');
  check(await sw() === 'Collect|Deliver*', 'a time set: the switch shows, Deliver on (' + await sw() + ')');
  check(await labels() === 'Arrive after|Arrive before', 'Deliver: labels unchanged');
  const fit = await ev('[...document.querySelectorAll("#timeWhich button")].every((b) => b.scrollWidth <= b.clientWidth && b.getBoundingClientRect().width > 100)');
  check(fit, 'both buttons fit at 384 px');
  const under = await ev('document.getElementById("timeWhich").getBoundingClientRect().top >= document.getElementById("timeRow").getBoundingClientRect().bottom');
  check(under, 'the switch sits under the time boxes');
  await click('#timeWhich button[data-which="collect"]');
  check(await sw() === 'Collect*|Deliver' && await labels() === 'Collect after|Collect before', 'Collect: labels "Collect after|Collect before"');
  check(await ev('document.getElementById("jobAfter").value') === '14:00', 'the time is kept through the redraw');
  await save();
  const j1 = await jobOf('jT');
  check(j1.timeWhich === 'collect' && j1.after === '14:00', 'saved: timeWhich collect, after 14:00', j1);
  const row = await ev('[...document.querySelectorAll(".job-main")].find((x) => x.textContent.indexOf("Belt sample") >= 0).querySelector(".job-l2").textContent');
  check(row.indexOf('collect after 2:00 pm') >= 0, 'Plan row line 2: "' + row + '"');
  await openJob('jT', 'Belt sample');
  check(await sw() === 'Collect*|Deliver' && await labels() === 'Collect after|Collect before', 'reopened: Collect on, Collect labels');
  await setTime('jobAfter', '');
  check(await sw() === null && await labels() === 'Arrive after|Arrive before', 'time cleared: the switch hides, labels back');
  await save();
  check((await jobOf('jT')).timeWhich === '(none)', 'saved with no time: the field is gone');
  await openJob('jH', 'Gasket');
  await setTime('jobAfter', '10:00');
  check(await sw() === null, 'an in-hand job with a time: no switch');
  await save();
  check((await jobOf('jH')).timeWhich === '(none)' && (await jobOf('jH')).after === '10:00', 'in-hand job saved as before');

  console.log('2. road note 85: the warp on the graphics chip');
  const g = await ev(`(async () => {
    const c = window.__afPhoto(), cs = window.__afCorners;
    const size = Scan.outputSize(cs, 2000), span = Scan.outputSize(cs, 1e9), wp = Scan.warpPlan(cs, size, span, c.width, c.height);
    const sc = document.createElement('canvas'); sc.width = wp.cw; sc.height = wp.ch; const sg = sc.getContext('2d'); sg.imageSmoothingQuality = 'high'; sg.drawImage(c, wp.x0, wp.y0, wp.sw, wp.sh, 0, 0, wp.cw, wp.ch);
    const from = cs.map((p) => ({ x: (p.x - wp.x0) * wp.kx, y: (p.y - wp.y0) * wp.ky }));
    const H = Scan.homography(from, [{ x: 0, y: 0 }, { x: size.w, y: 0 }, { x: size.w, y: size.h }, { x: 0, y: size.h }]);
    let t = performance.now(); const js = Scan.warp(sg.getImageData(0, 0, wp.cw, wp.ch).data, wp.cw, wp.ch, H, size.w, size.h, wp.ss); const jsMs = performance.now() - t;
    t = performance.now(); const gp = Scan.glWarp(sc, H, size.w, size.h, wp.ss); const glMs = performance.now() - t;
    if (!gp) return { gl: false, size };
    let mx = 0, sum = 0; for (let i = 0; i < js.length; i++) { if ((i & 3) === 3) continue; const d = Math.abs(js[i] - gp[i]); sum += d; if (d > mx) mx = d; }
    const bmp = await createImageBitmap(c);
    const tg = {}; const b1 = await Scan.straighten(bmp, cs, 2000, { clean: true, timing: tg });
    Scan._setGl(false); const tj = {}; const b2 = await Scan.straighten(bmp, cs, 2000, { clean: true, timing: tj }); Scan._setGl(true);
    const i1 = await createImageBitmap(b1), i2 = await createImageBitmap(b2);
    return { gl: true, size, len: gp.length === js.length, mx, mean: sum / (js.length * 0.75), jsMs: Math.round(jsMs), glMs: Math.round(glMs), tg, tj, s1: [i1.width, i1.height], s2: [i2.width, i2.height] };
  })()`);
  check(g.gl === true, 'WebGL is there in this browser: glWarp returned pixels', g);
  if (g.gl) {
    check(g.len && g.mx <= 1, 'glWarp = warp on 3060 x 4080 -> ' + g.size.w + ' x ' + g.size.h + ': every channel within 1 step (max ' + g.mx + ', mean ' + g.mean.toFixed(4) + ')', g);
    check(g.tg.gpu === true && g.tj.gpu === false, 'straighten: gpu true; with _setGl(false) gpu false');
    const nums = (t) => ['crop', 'warp', 'clean', 'jpeg', 'total'].every((k) => typeof t[k] === 'number' && t[k] >= 0) && t.outW === 1500 && t.outH === 2000;
    check(nums(g.tg) && nums(g.tj), 'timings: crop, warp, clean, jpeg, total in ms; out 1500 x 2000', { tg: g.tg, tj: g.tj });
    check(g.s1.join() === '1500,2000' && g.s2.join() === '1500,2000', 'both JPEGs 1500 x 2000');
    console.log('  info warp alone: JS ' + g.jsMs + ' ms, graphics chip ' + g.glMs + ' ms; straighten with clean-up: GPU ' + g.tg.total + ' ms ' + JSON.stringify(g.tg) + ', JS ' + g.tj.total + ' ms');
  }

  console.log('3. the proof sheet: a DO photo through the corner screen records its timing; Export JSON carries it');
  await ev('Scan._setMl(async (bmp) => ({ corners: window.__afCorners.map((p) => ({ x: p.x * bmp.width / 3060, y: p.y * bmp.height / 4080 })), score: 0.95 })); true');
  await click('#planBtn');
  await waitFor('window.WaypointDebug && WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && document.querySelectorAll(".timeline .card.stop").length >= 1', 'the planned route', 20000);
  const cardOf = (nm) => '[...document.querySelectorAll(".timeline .card.stop")].find((c) => { const n = c.querySelector(".nm") || c.querySelector(".title"); return n && n.textContent.indexOf(' + JSON.stringify(nm) + ') >= 0; })';
  const tapPrimary = (nm) => ev('(() => { const b = (' + cardOf(nm) + ').querySelector(".stop-btns button.ok"); b.click(); return b.textContent; })()');
  check(await tapPrimary('Delta Works') === 'REACHED', 'Delta Works: REACHED');
  await advance(60000);
  await tapPrimary('Delta Works');
  await waitFor('document.getElementById("proofSheet")', 'the proof sheet');
  await click('#proofDoBtn');
  await waitFor('document.getElementById("camFallback")', 'the refused-camera message');
  await click('#camFallback');
  await waitFor('!document.getElementById("camView")', 'the camera view closed');
  await ev('new Promise((r) => window.__afPhoto().toBlob(r, "image/jpeg", 0.92)).then((b) => window.__feedBlob(b, "DO_AF.jpg"))');
  await waitFor('document.getElementById("scanScreen") && document.querySelectorAll("#scanScreen .scan-handle").length === 4', 'the corner screen', 20000);
  await ev('(() => { const c = document.getElementById("scanClean"); if (!c.checked) c.click(); return true; })()');
  await click('#scanUse');
  await waitFor('!document.getElementById("scanScreen") && document.querySelectorAll("#proofThumbs .proof-group[data-kind=do] .proof-thumb").length === 1', 'the straightened DO photo', 30000);
  const st = await ev('JSON.stringify(WaypointDebug.S.scanTimes || null)');
  const list = JSON.parse(st) || [];
  const e = list[0] || {};
  check(list.length === 1 && e.gpu === true && e.cleaned === true && e.srcW === 3060 && e.srcH === 4080 && e.outW === 1500 && e.outH === 2000 && typeof e.ms.total === 'number', 'one scanTimes entry: gpu, cleaned, 3060 x 4080 -> 1500 x 2000, ms per step', list);
  check(e.enc === 'sync', 'block AI: the page JPEG was encoded at once (scanTimes enc sync)', e.enc);
  await ev('(() => { const s = document.getElementById("proofSheet"); const b = [...s.querySelectorAll("button")].find((x) => /^Cancel$|^Close$/.test(x.textContent.trim())); if (b) b.click(); return true; })()');
  await sleep(300);
  await ev('(() => { document.querySelectorAll(".backdrop").forEach((b) => b.remove()); return true; })()');
  await tab('settings');
  await ev('(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim() === "Export JSON"); b.click(); return true; })()');
  await waitFor('window.__exported', 'the Export JSON text');
  const ex = JSON.parse(await ev('window.__exported'));
  check(Array.isArray(ex.scanTimes) && ex.scanTimes.length === 1 && ex.scanTimes[0].gpu === true && ex.fuelLastSearch !== undefined, 'Export JSON: scanTimes (1 entry) beside fuelLastSearch', Object.keys(ex));
  check(offsite().length === 0, 'no request left the local server', offsite());
}

main();

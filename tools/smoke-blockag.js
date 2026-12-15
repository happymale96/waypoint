#!/usr/bin/env node
/* Mocked browser smoke for block AG (roadmap 11m): proof-flow timing.
 *   node tools/smoke-blockag.js
 * Serves this repo on a free local port, drives a headless Chrome / Edge over the DevTools protocol at 384 px, clock PINNED to
 * 26 Nov 2026 14:00 Malaysia time, TomTom / geolocation mocked, the service worker removed, navigator.share mocked (it resolves).
 * The browser runs with --use-fake-device-for-media-stream / --use-fake-ui-for-media-stream, so the in-app camera opens on the
 * fake device. One delivery proof at Delta Works: an Item photo and a DO photo through the in-app camera (the DO through the
 * corner screen, page finder mocked), Save & done, then SEND TO GROUP on the send sheet. Then:
 *   - meta proofTimes holds ONE entry: 2 camera opens, 2 shutters, 1 corner find (source ml), 2 preparations, the Save wait with
 *     photos 2, one send {step 1, files 2, toShareMs, copyMs null in a browser, shared true}; every time a whole number of ms;
 *   - nothing after the share call is timed (the send has exactly those keys); nothing about it is on screen;
 *   - Export JSON carries proofTimes (equal to meta) beside scanTimes.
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
};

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
  window.__shares = [];
  Object.defineProperty(navigator, 'share', { configurable: true, writable: true, value: async (d) => { window.__shares.push({ files: (d.files || []).length, text: d.text || '' }); } });
  Object.defineProperty(navigator, 'canShare', { configurable: true, writable: true, value: (d) => !!(d && ((d.files && d.files.length) || d.text)) });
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
  window.__exported = null;
  const realOU = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (b) => { try { if (b && b.type === 'application/json') b.text().then((t) => { window.__exported = t; }); } catch (e) { /* ignore */ } return realOU(b); };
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
  const proc = spawn(exe, ['--headless=new', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=384,860',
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
  // the page finder: a page inset 10% from each edge of whatever frame the fake camera gives
  await ev('Scan._setMl(async (bmp) => ({ corners: [{ x: bmp.width * 0.1, y: bmp.height * 0.1 }, { x: bmp.width * 0.9, y: bmp.height * 0.1 }, { x: bmp.width * 0.9, y: bmp.height * 0.9 }, { x: bmp.width * 0.1, y: bmp.height * 0.9 }], score: 0.95 })); true');

  console.log('1. one delivery proof: Item photo + DO photo through the in-app camera, Save & done, SEND TO GROUP');
  await click('#planBtn');
  await waitFor('window.WaypointDebug && WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && document.querySelectorAll(".timeline .card.stop").length >= 1', 'the planned route', 20000);
  const cardOf = (nm) => '[...document.querySelectorAll(".timeline .card.stop")].find((c) => { const n = c.querySelector(".nm") || c.querySelector(".title"); return n && n.textContent.indexOf(' + JSON.stringify(nm) + ') >= 0; })';
  const tapPrimary = (nm) => ev('(() => { const b = (' + cardOf(nm) + ').querySelector(".stop-btns button.ok"); b.click(); return b.textContent; })()');
  check(await tapPrimary('Delta Works') === 'REACHED', 'Delta Works: REACHED');
  await advance(60000);
  await tapPrimary('Delta Works');
  await waitFor('document.getElementById("proofSheet")', 'the proof sheet');
  await click('#proofItemBtn');
  await waitFor('document.getElementById("camView") && !document.getElementById("camShutter").disabled', 'the camera view (item) with a live stream', 15000);
  await click('#camShutter');
  await waitFor('document.querySelectorAll("#proofThumbs .proof-group[data-kind=item] .proof-thumb").length === 1', 'the item photo', 15000);
  await click('#camDone');
  await waitFor('!document.getElementById("camView")', 'the camera closed');
  await click('#proofDoBtn');
  await waitFor('document.getElementById("camView") && !document.getElementById("camShutter").disabled', 'the camera view (DO) with a live stream', 15000);
  await click('#camShutter');
  await waitFor('document.getElementById("scanScreen") && document.querySelectorAll("#scanScreen .scan-handle").length === 4', 'the corner screen', 20000);
  await click('#scanUse');
  await waitFor('!document.getElementById("scanScreen") && document.querySelectorAll("#proofThumbs .proof-group[data-kind=do] .proof-thumb").length === 1', 'the straightened DO photo', 30000);
  await click('#camDone');
  await waitFor('!document.getElementById("camView")', 'the camera closed');
  const shown = await ev('document.body.innerText');
  await click('#proofSave');
  await waitFor('document.getElementById("sendSheet")', 'the send sheet right after DONE', 20000);
  await click('#sendSheetGo');
  await waitFor('window.__shares.length === 1', 'the share');
  await waitFor('(WaypointDebug.S.proofTimes || []).length === 1 && WaypointDebug.S.proofTimes[0].send.length === 1', 'the send recorded');
  const L = JSON.parse(await ev('JSON.stringify(WaypointDebug.S.proofTimes)'));
  const e = L[0] || {};
  const whole = (x) => typeof x === 'number' && Number.isInteger(x) && x >= 0;
  console.log('  info ' + JSON.stringify(e));
  check(L.length === 1 && e.stop === 'deliver' && e.add === false && typeof e.id === 'string' && e.at === '2026-11-26T06:01:00.000Z', 'one entry: this proof, a delivery sheet, opened at the pinned time', { id: e.id, stop: e.stop, at: e.at });
  check(e.cam.length === 2 && e.cam.map((c) => c.k).join() === 'item,do' && e.cam.every((c) => whole(c.ms)), 'camera opened twice (item, do), each in whole ms', e.cam);
  // block AH (road note 92, diagnostic): each open also carries the camera list before / after the stream, the lens asked for and the one opened
  check(e.cam.every((c) => c.lens && Array.isArray(c.lens.devs0) && Array.isArray(c.lens.devs1) && c.lens.devs1.length >= 1 && c.lens.devs1.every((d) => Number.isInteger(d.i) && typeof d.label === 'string') && typeof c.lens.got === 'string' && c.lens.got.length > 0 && 'want' in c.lens), 'block AH: each camera open records the lens (devs0, devs1, want, got)', e.cam.map((c) => c.lens));
  check(e.shots.length === 2 && e.shots.map((c) => c.k).join() === 'item,do' && e.shots.every((c) => whole(c.ms) && (c.from === 'photo' || c.from === 'frame')), 'two shutters (item, do), each in whole ms with its source', e.shots);
  check(e.corners.length === 1 && e.corners[0].source === 'ml' && whole(e.corners[0].ms) && whole(e.corners[0].waitMs), 'one corner find: from the page finder, find and wait in whole ms', e.corners);
  check(e.prep.length === 2 && e.prep.every((p) => p.ok === true && whole(p.ms) && whole(p.waitMs)) && e.prep.map((p) => p.k).sort().join() === 'do,item', 'two preparations (item, do): work and queue wait', e.prep);
  check(e.save && whole(e.save.ms) && e.save.photos === 2 && whole(e.save.notReady) && e.save.noPhoto === false, 'the Save wait: ms, 2 photos, how many were not ready', e.save);
  // block AI: every JPEG encode of the sheet {k, how, ms}; the stamp at Save is encoded at once
  check(Array.isArray(e.enc) && e.enc.length >= 3 && e.enc.every((x) => ['stamp', 'shrink', 'do', 'plain'].indexOf(x.k) >= 0 && ['sync', 'idle', 'late'].indexOf(x.how) >= 0 && whole(x.ms)) && e.enc.some((x) => x.k === 'stamp' && x.how === 'sync') && e.enc.filter((x) => x.k !== 'stamp').every((x) => x.how !== 'sync'), 'block AI: the encodes are noted; the stamp at Save sync, the preparations idle or late', e.enc);
  const sd = e.send[0] || {};
  check(e.send.length === 1 && sd.step === 1 && sd.files === 2 && whole(sd.toShareMs) && sd.copyMs === null && sd.bytes === null && sd.shared === true, 'one send: step 1, 2 files, tap -> share call in whole ms, no cache copy in a browser, shared', sd);
  check(Object.keys(sd).sort().join() === 'bytes,copyMs,files,shared,step,toShareMs', 'nothing after the share call is timed: the send holds only these keys', Object.keys(sd));
  const meta = JSON.parse(await ev('WPStore.get("meta", "proofTimes").then((r) => JSON.stringify(r))'));
  check(meta && Array.isArray(meta.list) && JSON.stringify(meta.list) === JSON.stringify(L), 'meta proofTimes = the list in memory (kept across restarts)');
  check(!/proofTimes|toShareMs|shotMs|\d+ ms\b/.test(shown), 'nothing about the timing on screen');

  console.log('2. Export JSON carries proofTimes beside scanTimes');
  await ev('(() => { document.querySelectorAll(".backdrop").forEach((b) => b.remove()); return true; })()');
  await tab('settings');
  await ev('(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim() === "Export JSON"); b.click(); return true; })()');
  await waitFor('window.__exported', 'the Export JSON text');
  const ex = JSON.parse(await ev('window.__exported'));
  const keys = Object.keys(ex);
  check(Array.isArray(ex.proofTimes) && JSON.stringify(ex.proofTimes) === JSON.stringify(L) && keys.indexOf('proofTimes') === keys.indexOf('scanTimes') + 1, 'Export JSON: proofTimes (= meta) right after scanTimes', keys);
  check(offsite().length === 0, 'no request left the local server', offsite());
}

main();

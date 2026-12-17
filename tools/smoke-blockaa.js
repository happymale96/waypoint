#!/usr/bin/env node
/* Mocked browser smoke for block AA, item 78 (no screenshots, no network, no real keys).
 *   node tools/smoke-blockaa.js
 * Serves the app from this repo on a free local port and drives a headless Chrome / Edge over the DevTools protocol at 384 px with
 * MOBILE emulation (touch on). The clock is PINNED (10 Dec 2026 13:00 MYT, moved only by the smoke). TomTom, geolocation, the
 * clipboard, navigator.share and Notification are mocked inside the page; there is no camera (navigator.mediaDevices removed), so each
 * photo goes through the camera view's "Use phone camera" / "From gallery" into the proof sheet's file inputs; no service worker.
 * Settings: Send caption with first photo (2 steps) ON.
 * World: Tung Lim Press (deliver Gas spring, collect 2 lights), Eastern Press (deliver Belt, collect Sample), Carrier International
 * (deliver Fuse only), Halton Asia (deliver Shaft, collect Filter), the Office (deliver Manual, collect Valve).
 * 1. Tung Lim: "Delivered" (items, Item photo / DO photo, Received by) above "Collected" (2 lights, Item photo / Invoice / DO photo);
 *    each section its own 12 + 12 counter; one Save & done -> ONE proof (Delivered 1 item, Collected 1 item + 1 invoice); the send
 *    sheet shows the two-line caption; step 1 = the delivered item + caption, "Step 2 of 2 - send the rest", step 2 = collected
 *    item then invoice; day log: the pickup carries collectProof, the delivery its own proof; With you: "Invoice: Tung Lim Press".
 * 2. Carrier: a delivery-only stop - no headings, one caption line, "Step 2 of 2 - send the DO photos".
 * 3. Eastern Press: No photo (the delivery) keeps the collected photo; it is sent with "Collected: ..." only.
 * 4. Halton: Save & send, still here with Collected empty (one caption line); Add photos shows both sections; a collected photo goes
 *    alone with no caption; DONE records it on the pickup.
 * 5. The Office: delivery + pickup at the Office keeps the delivery sheet (no Collected section).
 * 6. The CSV proof column: Delivered photos on the delivery rows, Collected photos on the pickup rows.
 * Exit 1 on failure. Needs Node 22+ (global WebSocket / fetch) and Chrome or Edge (set CHROME=<path> to choose one).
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

const PIN = Date.UTC(2026, 11, 10, 5, 0, 0); // 10 Dec 2026 13:00 MYT
const HOME = { id: 'home', name: 'Home (Bloomsvale)', address: 'Bloomsvale', lat: 3.076, lng: 101.661, type: 'home', dwellMin: 0, closedWindows: [] };
const place = (id, name, lat, lng, type) => ({ id, name, address: name + ' St', lat, lng, type: type || 'factory', dwellMin: 10, closedWindows: [] });
const job = (id, o) => Object.assign({ id, pickups: [], inHandItem: '', deliveryPlaceId: null, notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null }, o);
const SEED = {
  'waypoint:settings:main': { googleKey: '', tomtomKey: 'test-tomtom', seeded: true, defaultLang: 'ms', nav: 'waze', driverName: 'Calvin', autoReach: false, keepScreenOn: false, lunchBreakOn: false, afterStop: 'off', homePlaceId: 'home', proofCaptionFirst: true },
  'waypoint:places:home': HOME,
  'waypoint:places:office': place('office', 'Office (L-Tech)', 3.09, 101.68, 'office'),
  'waypoint:places:gasspring': place('gasspring', 'Gas Spring Manufacturer', 3.14, 101.661, 'supplier'),
  'waypoint:places:tunglim': place('tunglim', 'Tung Lim Press Sdn Bhd', 3.10, 101.70),
  'waypoint:places:eastern': place('eastern', 'Eastern Press Sdn Bhd', 3.12, 101.73),
  'waypoint:places:carrier': place('carrier', 'Carrier International Sdn Bhd', 3.05, 101.62),
  'waypoint:places:halton': place('halton', 'Halton Asia', 3.03, 101.70),
  // the gas spring was collected this morning (09:00 MYT); the rest are in hand or collected at the stop
  'waypoint:jobs:jGas': job('jGas', { pickups: [{ placeId: 'gasspring', item: 'Gas spring', done: true, doneAt: '2026-12-10T01:00:00.000Z' }], deliveryPlaceId: 'tunglim', createdAt: '2026-12-09T22:00:01.000Z' }),
  'waypoint:jobs:jLights': job('jLights', { pickups: [{ placeId: 'tunglim', item: '2 lights', done: false }], createdAt: '2026-12-09T22:00:02.000Z' }),
  'waypoint:jobs:jBelt': job('jBelt', { inHandItem: 'Belt', deliveryPlaceId: 'eastern', createdAt: '2026-12-09T22:00:03.000Z' }),
  'waypoint:jobs:jSample': job('jSample', { pickups: [{ placeId: 'eastern', item: 'Sample', done: false }], createdAt: '2026-12-09T22:00:04.000Z' }),
  'waypoint:jobs:jFuse': job('jFuse', { inHandItem: 'Fuse', deliveryPlaceId: 'carrier', createdAt: '2026-12-09T22:00:05.000Z' }),
  'waypoint:jobs:jShaft': job('jShaft', { inHandItem: 'Shaft', deliveryPlaceId: 'halton', createdAt: '2026-12-09T22:00:06.000Z' }),
  'waypoint:jobs:jFilter': job('jFilter', { pickups: [{ placeId: 'halton', item: 'Filter', done: false }], createdAt: '2026-12-09T22:00:07.000Z' }),
  'waypoint:jobs:jManual': job('jManual', { inHandItem: 'Manual', deliveryPlaceId: 'office', createdAt: '2026-12-09T22:00:08.000Z' }),
  'waypoint:jobs:jValve': job('jValve', { pickups: [{ placeId: 'office', item: 'Valve', done: false }], createdAt: '2026-12-09T22:00:09.000Z' }),
};

const INIT = `(() => {
  const RealDate = Date;
  if (location.protocol !== 'http:') return;
  const PIN = ${PIN};
  const st = sessionStorage.getItem('__off');
  window.__off = st != null ? Number(st) : 0;
  window.__advance = (ms) => { window.__off += ms; sessionStorage.setItem('__off', String(window.__off)); return true; };
  window.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(PIN + window.__off); else super(...a); }
    static now() { return PIN + window.__off; }
  };
  try { delete Navigator.prototype.serviceWorker; } catch (e) { /* ignore */ }
  try { Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined }); } catch (e) { /* ignore */ } // no camera: the fallback inputs
  window.__gps = { lat: ${HOME.lat}, lng: ${HOME.lng}, accuracy: 20 };
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
    getCurrentPosition(ok) { setTimeout(() => ok({ coords: { latitude: window.__gps.lat, longitude: window.__gps.lng, accuracy: window.__gps.accuracy, speed: 3 }, timestamp: Date.now() }), 0); },
    watchPosition() { return 1; }, clearWatch() {},
  } });
  try { navigator.permissions.query = async () => ({ state: 'granted', addEventListener() {} }); } catch (e) { /* ignore */ }
  window.open = () => null;
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied = (window.__copied || []).concat([t]); } } });
  window.__shares = []; window.__shareFail = false;
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
  Object.defineProperty(navigator, 'share', { configurable: true, value: (d) => {
    window.__shares.push({ text: d.text, keys: Object.keys(d).sort().join(), files: d.files ? d.files.map((f) => f.name) : null });
    return window.__shareFail ? Promise.reject(new DOMException('Share canceled', 'AbortError')) : Promise.resolve();
  } });
  window.__perm = 'granted'; window.__notes = []; // granted: the two-step send posts its "Send the rest" note without asking first
  Object.defineProperty(window, 'Notification', { configurable: true, writable: true, value: { get permission() { return window.__perm; }, requestPermission: async () => window.__perm } });
  window.addEventListener('DOMContentLoaded', () => { try { Notify.setRegistration({ showNotification: (t, o) => { window.__notes.push({ title: t, tag: o && o.tag }); return Promise.resolve(); }, getNotifications: async () => [] }); } catch (e) { /* ignore */ } });
  const realAClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute('download')) return; return realAClick.call(this); };
  const km = (a, b) => { const r = Math.PI / 180, dl = (b.lat - a.lat) * r, dg = (b.lng - a.lng) * r;
    const x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dg / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
  const realFetch = window.fetch.bind(window);
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  window.__tt = 0;
  window.fetch = async (url, init) => {
    url = String(url && url.url || url);
    if (url.includes('api.tomtom.com')) {
      window.__tt++; window.__lastTT = performance.now();
      if (url.includes('/routing/matrix/')) {
        const b = JSON.parse(init.body), data = [];
        b.origins.forEach((o, i) => b.destinations.forEach((d, j) => {
          const k = km({ lat: o.point.latitude, lng: o.point.longitude }, { lat: d.point.latitude, lng: d.point.longitude });
          data.push({ originIndex: i, destinationIndex: j, routeSummary: { travelTimeInSeconds: Math.round(k * 1.3 / 40 * 3600) + 60, lengthInMeters: Math.round(k * 1300) } });
        }));
        return json({ data });
      }
      if (url.includes('/calculateRoute/')) {
        const q = url.split('/calculateRoute/')[1].split('/')[0].split(/[,:]/).map(Number);
        const k = km({ lat: q[0], lng: q[1] }, { lat: q[2], lng: q[3] }), s = Math.round(k * 1.3 / 40 * 3600) + 60;
        return json({ routes: [{ summary: { travelTimeInSeconds: s, historicTrafficTravelTimeInSeconds: s, lengthInMeters: Math.round(k * 1300) } }] });
      }
      return new Response('{}', { status: 500 });
    }
    if (url.includes('googleapis.com')) return new Response('{}', { status: 500 });
    return realFetch(url, init);
  };
  const jpeg = async (w, h, fill) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); g.fillStyle = fill; g.fillRect(0, 0, w, h); g.fillStyle = '#222'; g.fillRect(w / 5, h / 5, w / 2, h / 8); return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9)); };
  window.__feedItem = async () => { const b = await jpeg(1600, 1200, 'rgb(255, 220, 0)'); const dt = new DataTransfer(); dt.items.add(new File([b], 'IMG_1.jpg', { type: 'image/jpeg' }));
    const inp = document.getElementById('proofFile'); inp.files = dt.files; inp.dispatchEvent(new Event('change')); return true; };
  window.__feedDo = async () => { const b = await jpeg(1200, 1700, '#f4f4f4'); const dt = new DataTransfer(); dt.items.add(new File([b], 'SCAN_1.jpg', { type: 'image/jpeg' }));
    const inp = document.getElementById('proofGallery'); inp.files = dt.files; inp.dispatchEvent(new Event('change')); return true; };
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
      if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404, { 'Content-Type': 'text/html' }); res.end('<!doctype html><title>404</title>not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      fs.createReadStream(f).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}
function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0; const pending = new Map(); const logs = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { const { res, rej } = pending.get(msg.id); pending.delete(msg.id); msg.error ? rej(new Error(msg.error.message)) : res(msg.result); }
    else if (msg.method === 'Runtime.exceptionThrown') logs.push('EXCEPTION ' + JSON.stringify(msg.params.exceptionDetails.exception && msg.params.exceptionDetails.exception.description || msg.params.exceptionDetails.text));
    else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') logs.push('console.error ' + msg.params.args.map((a) => a.value || a.description).join(' '));
  };
  const opened = new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('websocket error')); });
  const send = (method, params) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params: params || {} })); });
  return { opened, send, close: () => ws.close(), logs };
}

async function main() {
  const exe = BROWSERS.find((b) => fs.existsSync(b));
  if (!exe) { console.log('No Chrome / Edge found (set CHROME=<path>).'); process.exit(2); }
  const srv = await serve();
  const base = 'http://127.0.0.1:' + srv.address().port;
  const dbgPort = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-smoke-'));
  const proc = spawn(exe, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=384,800',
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
    await send('Page.enable'); await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 384, height: 800, deviceScaleFactor: 1, mobile: true });
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Kuala_Lumpur' }).catch(() => {});
    await send('Page.setInterceptFileChooserDialog', { enabled: true }).catch(() => {});
    await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
    const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('page error: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; };
    const waitFor = async (expr, what, ms) => { const end = Date.now() + (ms || 10000); while (Date.now() < end) { if (await ev('(async () => !!(await (' + expr + ')))()').catch(() => false)) return true; await sleep(100); } const bn = await ev('(document.getElementById("banner") || {}).textContent || ""').catch(() => ''); throw new Error('timeout waiting for ' + what + (bn ? ' [banner: ' + bn + ']' : '') + (page.logs.length ? ' [page: ' + page.logs.join(' | ') + ']' : '')); };
    const click = (sel) => ev('(() => { const e = document.querySelector(' + JSON.stringify(sel) + '); if (!e) throw new Error("no " + ' + JSON.stringify(sel) + '); e.click(); return true; })()');
    const advance = (ms) => ev('window.__advance(' + ms + ')');
    const stopsX = 'WaypointDebug.S.plan.result.plans[0].stops';
    const planStop = (pid) => stopsX + '.find((s) => s.placeId === ' + JSON.stringify(pid) + ')';
    const idxOf = (pid) => ev(stopsX + '.findIndex((s) => s.placeId === ' + JSON.stringify(pid) + ')');
    const cardSel = async (pid) => '.timeline .card.stop[data-i="' + (await idxOf(pid)) + '"]'; // by data-i (plan index), never by position
    const primarySel = async (pid) => (await cardSel(pid)) + ' .stop-btns button.ok';
    const primaryText = async (pid) => ev('(document.querySelector(' + JSON.stringify(await primarySel(pid)) + ') || {}).textContent');
    // after a jump of the pinned clock: wait for the 300 ms request queue to go quiet
    const ttQuiet = () => waitFor('!WaypointDebug.S.busy && !WaypointDebug.S.loc.busy && performance.now() - (window.__lastTT || 0) > 1500', 'the TomTom queue to go quiet', 20000);
    const tab = async (name) => { await click('#tabs button[data-tab="' + name + '"]'); await sleep(200); };
    // a REAL touch on an element (CDP touchStart + touchEnd at its centre)
    const touch = async (sel) => {
      const c = await ev('(() => { const e = document.querySelector(' + JSON.stringify(sel) + '); if (!e) throw new Error("no " + ' + JSON.stringify(sel) + '); e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()');
      await sleep(150);
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: c.x, y: c.y }] });
      await sleep(60);
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(150);
    };
    const draftOf = (pid) => 'Proof.listProofs().then((a) => a.find((p) => p.state === "draft" && p.stopKey === ' + JSON.stringify(pid) + ') || null)';
    const doneProofOf = (pid) => 'Proof.listProofs().then((a) => a.filter((p) => p.stopKey === ' + JSON.stringify(pid) + ' && p.state === "done")[0] || null)';
    const openProofAt = async (pid, what) => {
      await ttQuiet();
      check(await primaryText(pid) === '📷 PROOF', what + ': 📷 PROOF');
      await touch(await primarySel(pid));
      await waitFor('document.getElementById("proofSheet")', 'the proof sheet (' + what + ')');
    };
    const reach = async (pid, what) => {
      await ttQuiet();
      check(await primaryText(pid) === 'REACHED', what + ': REACHED');
      await touch(await primarySel(pid));
      await waitFor(planStop(pid) + '.reachedAt != null', what + ' reached');
      await advance(3 * 60000);
    };
    const closeSheet = async (what) => { await touch('#proofCancel'); await waitFor('!document.getElementById("proofSheet")', 'the sheet closed (' + what + ')'); };
    const withYouAll = async () => {
      await tab('route');
      await waitFor('document.getElementById("onBoardBar")', 'the With you bar');
      if (!(await ev('!!document.getElementById("onBoardList")'))) await click('#onBoardToggle');
      return ev('(() => { let g = null; const out = []; for (const el of document.querySelectorAll("#onBoardList > *")) { if (el.classList.contains("ob-group")) g = el.textContent; else if (el.classList.contains("ob-row")) out.push({ group: g, name: el.querySelector(".ob-name").textContent }); } return out; })()');
    };

    const sheetInfo = () => ev(`(() => { const q = (s) => document.querySelector(s); const t = (s) => (q(s) || {}).textContent || null;
      const body = q("#proofSheet h3") ? q("#proofSheet h3").nextElementSibling : null; const kids = body ? [...body.children] : [];
      const ix = (s) => { const e = q(s); return e ? kids.indexOf(e) : -1; };
      return { title: t("#proofSheet h3"), dH: t("#proofSecDelivered"), cH: t("#proofSecCollected"), items: [...document.querySelectorAll("#proofItems .act")].map((e) => e.textContent),
        cItems: [...document.querySelectorAll("#proofCollItems .act")].map((e) => e.textContent), cItemCls: [...document.querySelectorAll("#proofCollItems .act")].map((e) => e.className + "|" + (e.getAttribute("role") || "")),
        b: [t("#proofItemBtn"), t("#proofDoBtn"), t("#proofCollItemBtn"), t("#proofCollDoBtn")], rcv: !!q("#proofReceiver"), noPhoto: !!q("#proofNoPhoto"),
        order: { dH: ix("#proofSecDelivered"), items: ix("#proofItems"), rcv: ix("#proofReceiver"), cH: ix("#proofSecCollected"), cItems: ix("#proofCollItems"), cThumbs: ix("#proofCollThumbs"), status: ix("#proofStatus") },
        overflow: q("#proofSheet").scrollWidth > q("#proofSheet").clientWidth }; })()`);
    const thumbsIn = (box, kind) => ev('document.querySelectorAll("#' + box + ' .proof-group[data-kind=' + kind + '] .proof-thumb").length');
    // a photo into a section through the camera's fallback (the in-app camera finds no camera in this world)
    const itemInto = async (btn, box, n) => {
      await click(btn);
      await waitFor('document.getElementById("camFallback")', 'the camera fallback (' + btn + ')');
      const lbl = await ev('({ kind: document.querySelector("#camView .cam-kind").textContent, count: document.getElementById("camCount").textContent })');
      await click('#camFallback');
      await waitFor('!document.getElementById("camView")', 'the camera view closed');
      await ev('window.__feedItem()');
      await waitFor('document.querySelectorAll("#' + box + ' .proof-group[data-kind=item] .proof-thumb").length === ' + n, 'item photo ' + n + ' in #' + box, 15000);
      return lbl;
    };
    const doInto = async (btn, box, n) => {
      await click(btn);
      await waitFor('document.getElementById("camGallery")', 'From gallery (' + btn + ')');
      const lbl = await ev('({ kind: document.querySelector("#camView .cam-kind").textContent, count: document.getElementById("camCount").textContent })');
      await click('#camGallery');
      await ev('window.__feedDo()');
      await waitFor('document.querySelectorAll("#' + box + ' .proof-group[data-kind=do] .proof-thumb").length === ' + n, 'DO photo ' + n + ' in #' + box, 15000);
      await click('#camDone').catch(() => {});
      await waitFor('!document.getElementById("camView")', 'the camera view closed');
      return lbl;
    };
    const proofRec = (pid) => ev(doneProofOf(pid));
    const photosRec = (id) => ev('Proof.photosOf(' + JSON.stringify(id) + ').then((a) => a.map((p) => ({ id: p.id, kind: p.kind, part: p.part || null })))');
    const sheetSend = () => ev('(() => { const s = document.getElementById("sendSheet"); return s ? { title: s.querySelector("h3").textContent, step: s.dataset.step, sub: s.querySelector(".send-sheet-sub").textContent, subH: s.querySelector(".send-sheet-sub").getBoundingClientRect().height, lh: parseFloat(getComputedStyle(s.querySelector(".send-sheet-sub")).lineHeight) || 0, go: document.getElementById("sendSheetGo").textContent } : null; })()');
    const todayLog = 'WaypointDebug.S.days[Object.keys(WaypointDebug.S.days).sort().pop()]';
    const evOf = (jid, kind) => ev(todayLog + '.events.filter((e) => e.type === "done" && e.jobId === ' + JSON.stringify(jid) + ' && e.kind === ' + JSON.stringify(kind) + ').pop() || null');

    console.log('World: 10 Dec 2026 13:00 MYT - Tung Lim (deliver Gas spring + collect 2 lights), Eastern Press (deliver Belt + collect Sample), Carrier (deliver Fuse), Halton (deliver Shaft + collect Filter), Office (deliver Manual + collect Valve)');
    await send('Page.navigate', { url: base + '/index.html' });
    await waitFor('document.querySelector("#planBtn") && window.WaypointDebug', 'the Plan tab');
    check(await ev('new Date().toISOString()') === '2026-12-10T05:00:00.000Z', 'clock pinned (13:00 MYT)');
    await click('#planBtn');
    await waitFor('WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && !WaypointDebug.S.busy && document.querySelectorAll(".timeline .card.stop").length >= 5', 'the live route', 60000);
    await ttQuiet();
    const ids = await ev(stopsX + '.map((s) => s.placeId)');
    check(['tunglim', 'eastern', 'carrier', 'halton', 'office'].every((p) => ids.indexOf(p) >= 0), 'the route has Tung Lim, Eastern Press, Carrier, Halton and the Office', ids);

    // ---------- 1. Tung Lim: both sections, Save & done, a two-step send ----------
    console.log('1. Tung Lim Press: Delivered above Collected; one Save; the two-line caption; the send order; Step 2 of 2 - send the rest');
    await reach('tunglim', 'Tung Lim Press');
    await openProofAt('tunglim', 'Tung Lim Press');
    const s1 = await sheetInfo();
    check(s1.dH === 'Delivered' && s1.cH === 'Collected', 'the two headings read "Delivered" and "Collected"', s1);
    check(s1.items.join() === 'Gas spring' && s1.cItems.join() === '2 lights' && s1.cItemCls.every((c) => c === 'act collect|'), 'Delivered lists Gas spring; Collected lists 2 lights (a plain row, never crossable)', s1);
    check(s1.b.join('|') === 'Item photo|DO photo|Item photo|Invoice / DO photo' && s1.rcv && s1.noPhoto, 'buttons: Item photo / DO photo under Delivered, Item photo / Invoice / DO photo under Collected; Received by; No photo', s1.b);
    const o = s1.order;
    check(o.dH === 0 && o.dH < o.items && o.items < o.rcv && o.rcv < o.cH && o.cH < o.cItems && o.cItems < o.cThumbs && o.cThumbs < o.status, 'order: Delivered, its items, ..., Received by, then Collected, its items, buttons, thumbnails, then the status line', o);
    check(!s1.overflow, 'nothing wider than the 384 px sheet');
    const btnRow = await ev('(() => { const a = document.getElementById("proofCollItemBtn").getBoundingClientRect(), b = document.getElementById("proofCollDoBtn").getBoundingClientRect(); return { same: Math.abs(a.top - b.top) < 1, right: Math.round(b.right), vw: document.documentElement.clientWidth, h: Math.round(a.height), fits: document.getElementById("proofCollDoBtn").scrollWidth <= document.getElementById("proofCollDoBtn").clientWidth }; })()');
    check(btnRow.same && btnRow.right <= btnRow.vw && btnRow.h >= 44 && btnRow.fits, 'the Collected buttons side by side, "Invoice / DO photo" not cut', btnRow);
    check(await ev('document.getElementById("proofSave").disabled'), 'Save & done off with no photo');
    const l1 = await itemInto('#proofItemBtn', 'proofThumbs', 1);
    check(l1.kind === 'Item photo' && l1.count === '0 of 12', 'Delivered item: the camera labelled "Item photo", counter 0 of 12', l1);
    const l2 = await itemInto('#proofCollItemBtn', 'proofCollThumbs', 1);
    check(l2.kind === 'Item photo' && l2.count === '0 of 12', 'Collected item: its own counter (0 of 12 though Delivered has one)', l2);
    check(await thumbsIn('proofThumbs', 'item') === 1, 'the Delivered thumbnails still hold one item photo');
    const l3 = await doInto('#proofCollDoBtn', 'proofCollThumbs', 1);
    check(l3.kind === 'Invoice / DO photo' && l3.count === '0 of 12', 'Collected invoice: the camera labelled "Invoice / DO photo", from gallery', l3);
    check(await thumbsIn('proofThumbs', 'do') === 0, 'nothing landed under Delivered DO');
    const dr = await ev(draftOf('tunglim'));
    const drPh = await photosRec(dr.id);
    check(dr && dr.collect && dr.collect.items.join() === '2 lights' && dr.collect.jobIds.join() === 'jLights' && dr.jobIds.join() === 'jGas', 'the draft carries proof.collect {items, jobIds}', dr);
    check(drPh.length === 3 && drPh.filter((p) => p.part === 'collect').map((p) => p.kind).sort().join() === 'do,item' && drPh.filter((p) => !p.part).map((p) => p.kind).join() === 'item', 'the draft photos: 1 Delivered item, 1 Collected item and 1 Collected invoice (part "collect")', drPh);
    await ev('document.getElementById("proofReceiver").value = "Ah Seng"; true');
    await ev('window.__shares = []; true');
    await touch('#proofSave');
    await waitFor(planStop('tunglim') + '.status === "done"', 'DONE at Tung Lim', 30000);
    await waitFor('document.getElementById("sendSheet")', 'the send sheet after DONE');
    const pTL = await proofRec('tunglim');
    check(pTL && pTL.counts.item === 1 && pTL.counts.do === 0 && pTL.collect.counts.item === 1 && pTL.collect.counts.do === 1 && pTL.photoIds.length === 3 && pTL.receiver === 'Ah Seng', 'ONE proof: Delivered 1 item / 0 DO, Collected 1 item / 1 invoice, 3 photos, Received by Ah Seng', pTL);
    const ss1 = await sheetSend();
    check(ss1 && ss1.step === '1' && ss1.sub === 'Delivered: Tung Lim Press, Gas spring\nCollected: Tung Lim Press, 2 lights' && ss1.subH > ss1.lh * 1.5, 'the send sheet shows the caption on two lines', ss1);
    await touch('#sendSheetGo');
    await waitFor('window.__shares.length === 1', 'step 1');
    const sh1 = await ev('window.__shares[0]');
    check(sh1.text === 'Delivered: Tung Lim Press, Gas spring\nCollected: Tung Lim Press, 2 lights' && sh1.files.length === 1 && /^01_2026-12-10_tung-lim-press_item_1\.jpg$/.test(sh1.files[0]), 'step 1: the delivered item photo with the two-line caption', sh1);
    check(await ev('(window.__copied || []).slice(-1)[0]') === sh1.text, 'the caption copied as two lines');
    check(await ev('window.__notes.length') === 1, 'the "Send the rest" notification posted (an item and an invoice photo)');
    await waitFor('document.getElementById("sendSheet") && document.getElementById("sendSheet").dataset.step === "2"', 'the step-2 sheet', 10000);
    const ss2 = await sheetSend();
    check(ss2.title === 'Step 2 of 2 - send the rest' && ss2.go === 'SEND THE REST', 'the step-2 sheet: "Step 2 of 2 - send the rest", SEND THE REST', ss2);
    await touch('#sendSheetGo');
    await waitFor('window.__shares.length === 2', 'step 2');
    const sh2 = await ev('window.__shares[1]');
    check(sh2.files.join() === '02_2026-12-10_tung-lim-press_item_2.jpg,03_2026-12-10_tung-lim-press_DO_1.jpg' && sh2.text === undefined, 'step 2: the collected item then the collected invoice, no text', sh2);
    await waitFor(doneProofOf('tunglim') + '.then((p) => p && p.sentAt)', 'sent');
    const gL = await evOf('jLights', 'pickup'), gG = await evOf('jGas', 'deliver');
    check(gL && gL.collectProofId === pTL.id && gL.collectProof.photos === 2 && gL.collectProof.doPhotos === 1 && !gL.proof, 'day log: the 2 lights pickup carries the Collected section as collectProof', gL);
    check(gG && gG.proofId === pTL.id && gG.proof.photos === 1 && gG.proof.receiver === 'Ah Seng' && !gG.collectProof, 'day log: the Gas spring delivery carries the Delivered section only', gG);
    const wy = await withYouAll();
    const inv = wy.filter((r) => /^Invoice: Tung Lim Press · \d{1,2}:\d\d [ap]m$/.test(r.name));
    check(inv.length === 1 && inv[0].group === 'Supplier invoices', 'With you: ONE "Invoice: Tung Lim Press · <time>" line under Supplier invoices', wy);
    check(!wy.some((r) => /^Signed DO/.test(r.name)), 'no Signed DO line (no DO photo under Delivered)', wy);

    // ---------- 2. Carrier: delivery only, unchanged ----------
    console.log('2. Carrier International: a delivery-only stop keeps its sheet, caption and step-2 title');
    await reach('carrier', 'Carrier International');
    await openProofAt('carrier', 'Carrier International');
    const s2 = await sheetInfo();
    check(!s2.dH && !s2.cH && s2.b.slice(2).every((x) => x == null) && s2.items.join() === 'Fuse', 'no headings, no Collected buttons', s2);
    await itemInto('#proofItemBtn', 'proofThumbs', 1);
    await doInto('#proofDoBtn', 'proofThumbs', 1);
    await ev('window.__shares = []; window.__notes = []; true');
    await touch('#proofSave');
    await waitFor(planStop('carrier') + '.status === "done" && document.getElementById("sendSheet")', 'DONE at Carrier and the send sheet', 30000);
    check((await sheetSend()).sub === 'Delivered: Carrier International, Fuse', 'one caption line');
    await touch('#sendSheetGo');
    await waitFor('window.__shares.length === 1 && document.getElementById("sendSheet") && document.getElementById("sendSheet").dataset.step === "2"', 'the step-2 sheet at Carrier', 10000);
    check((await sheetSend()).title === 'Step 2 of 2 - send the DO photos', 'its title stays "Step 2 of 2 - send the DO photos"');
    await touch('#sendSheetGo');
    await waitFor('window.__shares.length === 2', 'step 2 at Carrier');
    check(!(await proofRec('carrier')).collect, 'no collect section on a delivery-only proof');

    // ---------- 3. Eastern Press: No photo for the delivery, the collected photo kept ----------
    console.log('3. Eastern Press: No photo (the delivery) keeps the collected photo, sent with the Collected line only');
    await reach('eastern', 'Eastern Press');
    await openProofAt('eastern', 'Eastern Press');
    await itemInto('#proofItemBtn', 'proofThumbs', 1);
    await itemInto('#proofCollItemBtn', 'proofCollThumbs', 1);
    await ev('window.__shares = []; true');
    await touch('#proofNoPhoto');
    await waitFor('!document.getElementById("proofReasons").hidden', 'the reason chips');
    await touch('#proofReasons [data-reason="Photos not allowed"]');
    await waitFor(planStop('eastern') + '.status === "done"', 'DONE at Eastern Press', 30000);
    const pEP = await proofRec('eastern');
    const epPh = await photosRec(pEP.id);
    check(pEP.noPhotoReason === 'Photos not allowed' && pEP.counts.item === 0 && pEP.counts.do === 0 && pEP.collect.counts.item === 1 && pEP.photoIds.length === 1, 'the proof: no Delivered photo (reason kept), the Collected item photo kept', pEP);
    check(epPh.length === 1 && epPh[0].part === 'collect', 'only the Collected photo is left in storage (the Delivered one deleted)', epPh);
    await waitFor('document.getElementById("sendSheet")', 'the send sheet after No photo with a collected photo', 10000);
    check((await sheetSend()).sub === 'Collected: Eastern Press, Sample', 'the caption is the Collected line only');
    await touch('#sendSheetGo');
    await waitFor('window.__shares.length === 1', 'the share at Eastern Press');
    const sh3 = await ev('window.__shares[0]');
    check(sh3.text === 'Collected: Eastern Press, Sample' && sh3.files.length === 1, 'one file with "Collected: Eastern Press, Sample"', sh3);
    const eB = await evOf('jBelt', 'deliver'), eS = await evOf('jSample', 'pickup');
    check(eB.proof && eB.proof.noPhotoReason === 'Photos not allowed' && eB.proof.photos === 0 && eS.collectProof && eS.collectProof.photos === 1, 'day log: the Belt delivery says no photo (Photos not allowed); the Sample pickup has 1 item photo', { eB, eS });

    // ---------- 4. Halton: Save & send, still here (Collected empty), then Add photos under Collected ----------
    console.log('4. Halton: Save & send, still here with Collected empty; Add photos shows both sections; the collected photo goes alone');
    await reach('halton', 'Halton Asia');
    await openProofAt('halton', 'Halton Asia');
    await itemInto('#proofItemBtn', 'proofThumbs', 1);
    await ev('window.__shares = []; true');
    await touch('#proofStay');
    await waitFor('window.__shares.length === 1 && !document.getElementById("proofSheet")', 'Save & send, still here: the share');
    const sh4 = await ev('window.__shares[0]');
    check(sh4.text === 'Delivered: Halton Asia, Shaft' && sh4.files.length === 1, 'Collected empty: the caption is the Delivered line only', sh4);
    await waitFor(doneProofOf('halton') + '.then((p) => p && p.sentAt)', 'the kept proof sent');
    await tab('route');
    await ttQuiet();
    const addSel = (await cardSel('halton')) + ' .add-photos';
    await waitFor('document.querySelector(' + JSON.stringify(addSel) + ')', 'Add photos on the Reached line');
    await touch(addSel);
    await waitFor('document.getElementById("proofSheet")', 'the Add photos sheet');
    const s4 = await sheetInfo();
    check(s4.dH === 'Delivered' && s4.cH === 'Collected' && s4.cItems.join() === 'Filter' && !s4.rcv && !s4.noPhoto, 'Add photos: both sections (Collected lists Filter); no Received by, no No photo', s4);
    await itemInto('#proofCollItemBtn', 'proofCollThumbs', 1);
    check(await thumbsIn('proofThumbs', 'item') === 0, 'add mode shows only the new photo, under Collected');
    await touch('#proofStay');
    await waitFor('window.__shares.length === 2', 'the extras share');
    const sh5 = await ev('window.__shares[1]');
    check(sh5.text === undefined && sh5.files.length === 1, 'the collected photo sent alone, no caption', sh5);
    const pHT0 = await proofRec('halton');
    check(pHT0.counts.item === 1 && pHT0.collect.counts.item === 1 && (pHT0.extraIds || []).length === 0, 'the kept proof: Delivered 1, Collected 1, extras cleared', pHT0);
    await ttQuiet();
    await touch(await primarySel('halton'));
    await waitFor(planStop('halton') + '.status === "done"', 'DONE at Halton', 30000);
    const hF = await evOf('jFilter', 'pickup');
    check(hF && hF.collectProof && hF.collectProof.photos === 1, 'day log at DONE: the Filter pickup carries the photo added later', hF);
    await ev('(() => { const b = document.getElementById("sendSheetLater"); if (b) b.click(); return true; })()');

    // ---------- 5. the Office: never combined ----------
    console.log('5. Office: deliver + collect at the Office keeps the delivery sheet (no Collected section)');
    await reach('office', 'the Office');
    await openProofAt('office', 'the Office');
    const s5 = await sheetInfo();
    check(!s5.dH && !s5.cH && s5.items.join() === 'Manual', 'the Office: no headings, no Collected section', s5);
    await closeSheet('Office');

    // ---------- 6. the CSV ----------
    console.log('6. The CSV proof column');
    const csv = await ev('(() => { const d = ' + todayLog + '; const s = DayLog.summarise(d, WaypointDebug.S.jobs, WaypointDebug.S.places); const rows = DayLog.csvRows(s); const lines = DayLog.toCSV(s).trim().split("\\r\\n"); return rows.map((r, k) => ({ id: r.jobId, cell: lines[k + 1].replace(/,$/, "").split(",").slice(13).join(",").replace(/^"|"$/g, "") })); })()');
    const cell = (id) => (csv.find((r) => r.id === id) || {}).cell;
    check(cell('jGas') === '1 item photo, 0 DO photos', 'Gas spring: its own cell (Delivered section)', csv);
    check(cell('jLights') === '1 item photo, 1 invoice photo', '2 lights (just collect at Tung Lim): the Collected section', csv);
    check(cell('jSample') === '1 item photo, 0 invoice photos' && cell('jBelt') === 'no photo: Photos not allowed', 'Eastern Press: Sample 1 item photo; Belt "no photo: Photos not allowed"', csv);
    check(cell('jFilter') === '1 item photo, 0 invoice photos' && cell('jShaft') === '1 item photo, 0 DO photos', 'Halton: Filter from Add photos; Shaft its own', csv);

    if (page.logs.length) console.log('page errors: ' + page.logs.join(' | '));
    check(!page.logs.some((l) => /EXCEPTION/.test(l)), 'no uncaught page exceptions', page.logs);
  } catch (e) {
    fails++;
    console.log('  FAIL ' + (e && e.message || e));
  } finally {
    await cleanup();
  }
  console.log('\n' + passes + ' passed, ' + fails + ' failed');
  process.exit(fails ? 1 : 0);
}
main();

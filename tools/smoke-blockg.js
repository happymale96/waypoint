#!/usr/bin/env node
/* Mocked browser smoke for block G (no screenshots, no network, no real keys).
 *   node tools/smoke-blockg.js
 * Serves the app from this repo on a free local port and drives a headless Chrome / Edge over the DevTools protocol at 384 px with
 * MOBILE emulation (touch on), with TomTom, geolocation, the clipboard, navigator.share and the camera files mocked inside the page.
 * The clock is PINNED (moved only by the smoke; kept across reloads in sessionStorage).
 * World M (1 Dec 2026 10:00 MYT; six errands, the first two DONE, four open A B C D; afterStop off):
 *   W1 one click on D's ▲ -> A B D C, again -> A D B C; ▼ on A -> one place down;
 *   W2 the same after PLAN re-tapped mid-day;
 *   W3 the tap sent as a REAL touch (CDP Input.dispatchTouchEvent touchStart + touchEnd on the button): moveStop runs once per touch,
 *      one place per touch for ▲ and ▼;
 *   W4 a tap while the previous move is still fetching a missing leg (TomTom answers after 1.5 s): one place per tap.
 * World P (1 Dec 2026 14:00 MYT; afterStop auto; a supplier, an office pickup, three deliveries):
 *   Part 5: at the supplier REACHED -> 📷 PROOF; the collection sheet (Item photo, Invoice / DO photo, no Received by); an item photo
 *     (stamped since road note 101, 17 Dec: the band at the bottom) and an invoice photo; Save & done -> the proof kind 'collect', the
 *     caption "Collected: <supplier>, <items>"; ONE "Invoice: <supplier> · <time>" line under Supplier invoices; Handed in -> toast
 *     "Handed in · Undo", the line leaves; Undo -> it is back. The office pickup: plain ✓ DONE. A second supplier: No photo completes
 *     it at once (no reason chips, no send sheet).
 *   Part 3: right after Save & done the send sheet is open (nothing shared until the tap); Later closes it, the SEND link stays on the
 *     done card, and the re-check's notice ("Order updated" + Undo or "Order checked. Kept as it is.") is there once it is closed;
 *     Save & send, still here (share backed out) then DONE -> the send sheet again; No photo -> no sheet.
  *   Parts 1 + 4 at 384 px (block H): EVERY done card is ONE row [lead 36 px: the WhatsApp glyph (data-send to-send / rest), a grey ✓
  *     (sent), a plain ✓ (no proof)] [N. place, 17 px, never cut] [the time on site "25 min" / the done time, or Undo on the last
  *     done stop - never both], with no words (SEND TO GROUP, SEND THE REST, SENT, "done ", "on site"); the lead tapped by a REAL touch
  *     shares; Undo moves on and the card draws its time; Kumpulan Jebco (M) Sdn Bhd is checked done with its lead button. A Route stop's
 *     title row <= 34 px; the Route strip, a Places card's lunch line and a Plan job card keep their height with 12-hour times.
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
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const BROWSERS = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);

let fails = 0, passes = 0;
function check(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); } else { fails++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

const PIN = { m: Date.UTC(2026, 11, 1, 2, 0, 0), p: Date.UTC(2026, 11, 1, 6, 0, 0) }; // 1 Dec 10:00 / 14:00 MYT
const HOME = { id: 'home', name: 'Home (Bloomsvale)', address: 'Bloomsvale', lat: 3.0757673, lng: 101.6609445, type: 'home', dwellMin: 0, closedWindows: [] };
const place = (id, name, lat, lng, type, extra) => Object.assign({ id, name, address: name + ' St', lat, lng, type: type || 'factory', dwellMin: 15, closedWindows: [] }, extra || {});
const job = (id, o) => Object.assign({ id, pickups: [], inHandItem: '', deliveryPlaceId: null, notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null, createdAt: '2026-12-01T01:00:00.000Z' }, o);
const SETTINGS = (o) => Object.assign({ googleKey: '', tomtomKey: 'test-tomtom', seeded: true, defaultLang: 'ms', nav: 'waze', driverName: 'Calvin', autoReach: false, keepScreenOn: false, lunchBreakOn: false, afterStop: 'off' }, o);
// World M: six errands on a line north of Home (the solver keeps them in that order)
const SEED_M = { 'waypoint:settings:main': SETTINGS(), 'waypoint:places:home': HOME };
['P1', 'P2', 'P3', 'P4', 'P5', 'P6'].forEach((id, k) => {
  SEED_M['waypoint:places:' + id] = place(id, 'Place ' + 'UVABCD'[k] + ' Works', 3.09 + 0.03 * (k + 1), 101.661, 'factory');
  SEED_M['waypoint:jobs:E' + (k + 1)] = job('E' + (k + 1), { errandPlaceId: id, notes: 'Errand ' + (k + 1), createdAt: '2026-12-01T01:0' + k + ':00.000Z' });
});
// World P: a supplier collection, an office pickup, deliveries; a lunch window on a place; a time window on a job
const SEED_P = {
  'waypoint:settings:main': SETTINGS({ afterStop: 'auto' }), 'waypoint:places:home': HOME,
  'waypoint:places:sup': place('sup', 'Sin Hai Cheong (M) Sdn Bhd', 3.11, 101.67, 'supplier'),
  'waypoint:places:sup2': place('sup2', 'UPS Kuala Lumpur', 3.16, 101.70, 'supplier'),
  'waypoint:places:off': place('off', 'Office (L-Tech)', 3.13, 101.69, 'office'),
  'waypoint:places:c1': place('c1', 'Carrier International Sdn Bhd', 3.12, 101.72, 'factory', { closedWindows: [{ days: [1, 2, 3, 4], from: '12:30', to: '13:30' }, { days: [5], from: '13:00', to: '14:30' }] }),
  'waypoint:places:c2': place('c2', 'Kumpulan Jebco (M) Sdn Bhd', 3.18, 101.66, 'factory'),
  'waypoint:places:c3': place('c3', 'Eastern Press', 3.2, 101.71, 'factory'),
  'waypoint:jobs:jS': job('jS', { pickups: [{ placeId: 'sup', item: 'Bearing', done: false }, { placeId: 'sup', item: 'Seal', done: false }], createdAt: '2026-12-01T01:00:00.000Z' }),
  'waypoint:jobs:jS2': job('jS2', { pickups: [{ placeId: 'sup2', item: 'Flowmeter', done: false }], createdAt: '2026-12-01T01:01:00.000Z' }),
  'waypoint:jobs:jO': job('jO', { pickups: [{ placeId: 'off', item: 'Docs', done: false }], createdAt: '2026-12-01T01:02:00.000Z' }),
  'waypoint:jobs:j1': job('j1', { inHandItem: 'Panel', deliveryPlaceId: 'c1', createdAt: '2026-12-01T01:03:00.000Z' }),
  'waypoint:jobs:j2': job('j2', { inHandItem: 'Fuse', deliveryPlaceId: 'c2', createdAt: '2026-12-01T01:04:00.000Z', arriveAfter: '09:00', arriveBefore: '18:00' }),
  'waypoint:jobs:j3': job('j3', { inHandItem: 'Bolt', deliveryPlaceId: 'c3', createdAt: '2026-12-01T01:05:00.000Z' }),
};

const INIT = `(() => {
  const RealDate = Date;
  if (location.protocol !== 'http:') return;
  const w = /[?&]w=p/.test(location.search) ? 'p' : 'm';
  const PIN = w === 'p' ? ${PIN.p} : ${PIN.m};
  const st = sessionStorage.getItem('__off');
  window.__off = st != null ? Number(st) : 0;
  window.__advance = (ms) => { window.__off += ms; sessionStorage.setItem('__off', String(window.__off)); return true; };
  window.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(PIN + window.__off); else super(...a); }
    static now() { return PIN + window.__off; }
  };
  window.__gps = { lat: 3.07, lng: 101.65, accuracy: 20 };
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
    getCurrentPosition(ok) { setTimeout(() => ok({ coords: { latitude: window.__gps.lat, longitude: window.__gps.lng, accuracy: window.__gps.accuracy, speed: 3 }, timestamp: Date.now() }), 0); },
    watchPosition() { return 1; }, clearWatch() {},
  } });
  try { navigator.permissions.query = async () => ({ state: 'granted', addEventListener() {} }); } catch (e) { /* ignore */ }
  window.open = () => null;
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } });
  window.__shares = []; window.__shareReject = false;
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
  Object.defineProperty(navigator, 'share', { configurable: true, value: (d) => {
    window.__shares.push({ text: d.text, files: d.files ? d.files.map((f) => f.name) : null });
    return window.__shareReject ? Promise.reject(new Error('AbortError')) : Promise.resolve();
  } });
  const realAClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute('download')) return; return realAClick.call(this); };
  const km = (a, b) => { const r = Math.PI / 180, dl = (b.lat - a.lat) * r, dg = (b.lng - a.lng) * r;
    const x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dg / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
  const realFetch = window.fetch.bind(window);
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  window.__ttDelay = 0; window.__tt = 0;
  window.fetch = async (url, init) => {
    url = String(url);
    if (url.includes('api.tomtom.com') && url.includes('/calculateRoute/')) {
      window.__tt++; window.__lastTT = performance.now();
      if (window.__ttDelay) await new Promise((r) => setTimeout(r, window.__ttDelay));
      const q = url.split('/calculateRoute/')[1].split('/')[0].split(/[,:]/).map(Number);
      const k = km({ lat: q[0], lng: q[1] }, { lat: q[2], lng: q[3] }), s = Math.round(k * 1.3 / 40 * 3600) + 60;
      window.__lastTT = performance.now();
      return json({ routes: [{ summary: { travelTimeInSeconds: s, historicTrafficTravelTimeInSeconds: s, lengthInMeters: Math.round(k * 1300) } }] });
    }
    if (url.includes('api.tomtom.com') || url.includes('googleapis.com')) return new Response('{}', { status: 500 });
    return realFetch(url, init);
  };
  const jpeg = async (w, h, fill) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); g.fillStyle = fill; g.fillRect(0, 0, w, h); g.fillStyle = '#222'; g.fillRect(w / 5, h / 5, w / 2, h / 8); return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9)); };
  window.__feedItem = async () => { const b = await jpeg(1600, 1200, 'rgb(255, 220, 0)'); const dt = new DataTransfer(); dt.items.add(new File([b], 'IMG_1.jpg', { type: 'image/jpeg' }));
    const inp = document.getElementById('proofFile'); inp.files = dt.files; inp.dispatchEvent(new Event('change')); return true; };
  window.__feedDo = async () => { const b = await jpeg(1200, 1700, '#f4f4f4'); const dt = new DataTransfer(); dt.items.add(new File([b], 'SCAN_1.jpg', { type: 'image/jpeg' }));
    const inp = document.getElementById('proofGallery'); inp.files = dt.files; inp.dispatchEvent(new Event('change')); return true; };
  // the bottom-left pixel of a stored photo: [r, g, b]
  window.__pixel = async (blob) => { const bm = await createImageBitmap(blob); const c = document.createElement('canvas'); c.width = bm.width; c.height = bm.height; const g = c.getContext('2d'); g.drawImage(bm, 0, 0); return [...g.getImageData(8, bm.height - 8, 1, 1).data].slice(0, 3); };
  try {
    if (!localStorage.getItem('__seeded')) {
      const seed = w === 'p' ? ${JSON.stringify(SEED_P)} : ${JSON.stringify(SEED_M)};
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
  const only = process.argv[2] || 'all';
  const exe = BROWSERS.find((b) => fs.existsSync(b));
  if (!exe) { console.log('No Chrome / Edge found (set CHROME=<path>).'); process.exit(2); }
  const srv = await serve();
  const base = 'http://127.0.0.1:' + srv.address().port;
  const dbgPort = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-smoke-'));
  const proc = spawn(exe, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=360,800',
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
    await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
    const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('page error: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; };
    const waitFor = async (expr, what, ms) => { const end = Date.now() + (ms || 10000); while (Date.now() < end) { if (await ev('(async () => !!(await (' + expr + ')))()').catch(() => false)) return true; await sleep(100); } const bn = await ev('(document.getElementById("banner") || {}).textContent || ""').catch(() => ''); throw new Error('timeout waiting for ' + what + (bn ? ' [banner: ' + bn + ']' : '') + (page.logs.length ? ' [page: ' + page.logs.join(' | ') + ']' : '')); };
    const click = (sel) => ev('(() => { const e = document.querySelector(' + JSON.stringify(sel) + '); if (!e) throw new Error("no " + ' + JSON.stringify(sel) + '); e.click(); return true; })()');
    const advance = (ms) => ev('window.__advance(' + ms + ')');
    const stopsNow = () => ev('WaypointDebug.S.plan.result.plans[0].stops.map((s) => s.placeId)');
    const pendingNow = () => ev('WaypointDebug.S.plan.result.plans[0].stops.filter((s) => !s.status && !s.fuel).map((s) => s.placeId)');
    const idxOf = (pid) => ev('WaypointDebug.S.plan.result.plans[0].stops.findIndex((s) => s.placeId === ' + JSON.stringify(pid) + ')');
    const cardSel = (k) => '.timeline .card.stop[data-i="' + k + '"]';
    const cardOfPid = async (pid) => cardSel(await idxOf(pid));
    const planStop = (id) => 'WaypointDebug.S.plan.result.plans[0].stops.find((s) => s.placeId === ' + JSON.stringify(id) + ')';
    const tapPrimaryPid = async (pid) => ev('(() => { const b = document.querySelector(' + JSON.stringify(await cardOfPid(pid) + ' .stop-btns button.ok') + '); b.click(); return b.textContent; })()');
    const ttQuiet = () => waitFor('!WaypointDebug.S.busy && !WaypointDebug.S.loc.busy && performance.now() - (window.__lastTT || 0) > 1500', 'the TomTom queue to go quiet', 20000);
    const routeTab = () => click('#tabs button[data-tab="route"]');
    const planTab = async () => { await click('#tabs button[data-tab="plan"]'); await waitFor('document.getElementById("planBtn")', 'the Plan tab'); };
    const doneVia = async (pid) => {
      check(await tapPrimaryPid(pid) === 'REACHED', pid + ': REACHED'); await advance(5 * 60000);
      await tapPrimaryPid(pid);
      await waitFor(planStop(pid) + '.status === "done"', 'DONE at ' + pid);
    };
    // a real touch on an element (CDP touchStart + touchEnd at its centre) -> how many times moveStop ran
    const touch = async (sel) => {
      const c = await ev('(() => { const e = document.querySelector(' + JSON.stringify(sel) + '); e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()');
      await sleep(100);
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: c.x, y: c.y }] });
      await sleep(60);
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const moveCount = () => ev('window.__moves || 0');
    const countMoves = () => ev('(() => { if (!window.__movesWrapped) { const o = TravelTimes.moveStop; TravelTimes.moveStop = function () { window.__moves = (window.__moves || 0) + 1; return o.apply(this, arguments); }; window.__movesWrapped = true; } window.__moves = 0; return true; })()');
    const btnOf = async (pid, dir) => (await cardOfPid(pid)) + ' button[data-move="' + dir + '"]';
    const settle = async () => { await sleep(500); await ttQuiet(); };

    if (only === 'all' || only === 'move') {
      // ======================= World M: ▲ / ▼ one place per press =======================
      console.log('World M: 1 Dec 2026 10:00 MYT - six errands, the first two DONE, four open');
      await send('Page.navigate', { url: base + '/index.html?w=m' });
      await waitFor('document.querySelector("#planBtn") && window.WaypointDebug', 'the Plan tab');
      await click('#planBtn');
      await waitFor('WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && document.querySelectorAll(".timeline .card.stop").length === 6', 'the live route (6 stops)', 60000);
      await ttQuiet();
      const order0 = await stopsNow();
      await doneVia(order0[0]); await advance(10 * 60000); await doneVia(order0[1]);
      await settle();
      const [A, B, C, D] = await pendingNow();
      check([A, B, C, D].every(Boolean), 'four open stops A B C D', [A, B, C, D]);
      await countMoves();
      // W1: element.click()
      await click(await btnOf(D, 'up')); await settle();
      check(JSON.stringify(await pendingNow()) === JSON.stringify([A, B, D, C]), 'W1: ▲ on D (click) -> A B D C', await pendingNow());
      await click(await btnOf(D, 'up')); await settle();
      check(JSON.stringify(await pendingNow()) === JSON.stringify([A, D, B, C]), 'W1: ▲ on D again -> A D B C', await pendingNow());
      await click(await btnOf(A, 'down')); await settle();
      check(JSON.stringify(await pendingNow()) === JSON.stringify([D, A, B, C]), 'W1: ▼ on A -> D A B C (one place)', await pendingNow());
      const doneBelow = await ev('(() => { const e = document.getElementById("endCard"); const d = [...document.querySelectorAll(".timeline .card.stop.done")]; return d.length === 2 && d.every((c) => e.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING); })()');
      check(doneBelow, 'the two done stops sit below the end card');
      // W3: real touches
      await countMoves();
      let p0 = await pendingNow();
      await touch(await btnOf(p0[3], 'up')); await settle();
      let p1 = await pendingNow();
      check(await moveCount() === 1 && JSON.stringify(p1) === JSON.stringify([p0[0], p0[1], p0[3], p0[2]]), 'W3: one touch on ▲ -> moveStop ran once, one place up', { n: await moveCount(), p0, p1 });
      await countMoves();
      await touch(await btnOf(p1[0], 'down')); await settle();
      const p2 = await pendingNow();
      check(await moveCount() === 1 && JSON.stringify(p2) === JSON.stringify([p1[1], p1[0], p1[2], p1[3]]), 'W3: one touch on ▼ -> moveStop ran once, one place down', { n: await moveCount(), p1, p2 });
      // the guard: a second move tap within 350 ms of the previous one is ignored
      await countMoves();
      p0 = await pendingNow();
      const g1 = await btnOf(p0[3], 'up');
      await ev('(() => { const b = document.querySelector(' + JSON.stringify(g1) + '); b.click(); return true; })()');
      await sleep(120);
      await ev('(() => { const b = document.querySelector(' + JSON.stringify(g1.replace(/data-i="\d+"/, 'data-i="' + 0 + '"')) + ') || document.querySelector(' + JSON.stringify(g1) + '); b.click(); return true; })()');
      await settle();
      const pg = await pendingNow();
      check(await moveCount() === 1 && JSON.stringify(pg) === JSON.stringify([p0[0], p0[1], p0[3], p0[2]]), 'guard: a second ▲ tap 120 ms after the first is ignored (one place)', { n: await moveCount(), p0, pg });
      await sleep(400);
      // W4: a tap while the previous move is still fetching a missing leg
      await ev('(() => { const m = WaypointDebug.S.mem; if (m && m.pairs) Object.keys(m.pairs).forEach((k) => delete m.pairs[k]); window.__ttDelay = 1500; return true; })()');
      await ev('(() => { const P = WaypointDebug.S.plan; P.result.plans[0].model.matrices.forEach((x) => { x.m.forEach((row, i) => row.forEach((v, j) => { if (i !== j) row[j] = null; })); }); return true; })()');
      await countMoves();
      p0 = await pendingNow();
      const tt0 = await ev('window.__tt');
      await click(await btnOf(p0[3], 'up'));
      await sleep(400);
      const fetching = await ev('window.__tt') > tt0 || await ev('WaypointDebug.S.busy');
      p1 = await pendingNow();
      await click(await btnOf(p1[2], 'up'));
      await sleep(300);
      p1 = await pendingNow();
      await ev('window.__ttDelay = 0, true'); await settle(); await sleep(2000); await settle();
      const p3 = await pendingNow();
      check(JSON.stringify(p3) === JSON.stringify([p0[0], p0[3], p0[1], p0[2]]) && await moveCount() === 2, 'W4: two ▲ taps while a leg is fetched -> two places in total, one per tap' + (fetching ? '' : ' (no fetch seen)'), { p0, p3, n: await moveCount() });
      // W2: PLAN re-tapped mid-day, then W1 / W3 again
      await planTab(); await ttQuiet();
      await click('#planBtn');
      await waitFor('WaypointDebug.S.tab === "route" && !WaypointDebug.S.busy && !WaypointDebug.S.plan.manualOrder', 'PLAN again mid-day');
      await settle();
      const q = await pendingNow();
      check(q.length === 4, 'W2: four open stops after PLAN', q);
      await countMoves();
      await click(await btnOf(q[3], 'up')); await settle();
      check(JSON.stringify(await pendingNow()) === JSON.stringify([q[0], q[1], q[3], q[2]]), 'W2: ▲ (click) after a mid-day PLAN -> one place', await pendingNow());
      const q2 = await pendingNow();
      await touch(await btnOf(q2[2], 'up')); await settle();
      check(JSON.stringify(await pendingNow()) === JSON.stringify([q2[0], q2[2], q2[1], q2[3]]) && await moveCount() === 2, 'W2: ▲ (touch) after a mid-day PLAN -> one place', { p: await pendingNow(), n: await moveCount() });
    }

    if (only === 'all' || only === 'proof') {
      // ======================= World P: collection proof, send sheet after DONE, time on site, 12-hour heights =======================
      console.log('World P: 1 Dec 2026 14:00 MYT - a supplier collection, an office pickup, deliveries');
      // block H: EVERY done card on the Route - ONE row, the lead slot 36 px, the name 17 px and never cut (the place name, not only the
      // time), a time or Undo and never both, and no words (SEND TO GROUP / SEND THE REST / SENT / "done " / "on site")
      const allDone = async (label) => {
        const r = await ev('[...document.querySelectorAll(".timeline .card.stop.done")].map((c) => { const row = c.querySelector(".row"), lead = row.children[0], t = c.querySelector(".title"), tm = c.querySelector(".times"); return { i: c.dataset.i, title: t.textContent, rowH: row.offsetHeight, leadW: Math.round(lead.getBoundingClientRect().width), lead: lead.tagName + "." + lead.className, send: lead.dataset.send || null, fs: getComputedStyle(t).fontSize, cut: t.scrollWidth > t.clientWidth, timeCut: !!tm && tm.scrollWidth > tm.clientWidth, time: tm ? tm.textContent : null, undo: !!c.querySelector("button.undo"), text: c.textContent }; })');
        const bad = r.filter((x) => !(x.rowH <= 40 && x.leadW === 36 && x.fs === '17px' && !x.cut && !x.timeCut && !(x.undo && x.time != null) && (x.undo || x.time) && !/SEND TO GROUP|SEND THE REST|SENT|done |on site/.test(x.text)));
        check(r.length > 0 && !bad.length, label + ': every done card (' + r.length + ') is ONE row, lead 36 px, name 17 px and not cut, no words - ' + r.map((x) => x.title + ' [' + (x.send || 'plain ✓') + '] ' + (x.undo ? 'Undo' : x.time)).join(' | '), bad.length ? bad : r);
        return r;
      };
      await send('Page.navigate', { url: 'about:blank' });
      await send('Storage.clearDataForOrigin', { origin: base, storageTypes: 'all' });
      await sleep(300);
      await send('Page.navigate', { url: base + '/index.html?w=p' });
      await waitFor('document.querySelector("#planBtn") && window.WaypointDebug', 'world P');
      // Part 1 at 360 px: a Plan job card with a time window keeps its height
      const chip = await ev('(() => { const c = [...document.querySelectorAll(".card.job .job-l2 .win")][0]; if (!c) return null; const card = c.closest(".card"); const h1 = card.offsetHeight, t = c.textContent; c.textContent = "after 09:00 · before 18:00"; const h0 = card.offsetHeight; c.textContent = t; return { t, h1, h0 }; })()');
      check(chip && chip.t === 'after 9:00 am · before 6:00 pm' && chip.h1 === chip.h0, 'Plan job card: "after 9:00 am · before 6:00 pm", the card keeps its height at 360 px', chip);
      await click('#tabs button[data-tab="places"]');
      await waitFor('document.querySelector(".place-closed")', 'the Places tab');
      const lunch = await ev('(() => { const l = document.querySelector(".place-closed"); const h1 = l.offsetHeight, card = l.closest(".card"), ch1 = card.offsetHeight, t = l.textContent; l.textContent = "Lunch 12:30–13:30 · Fri 13:00–14:30"; const h0 = l.offsetHeight, ch0 = card.offsetHeight; l.textContent = t; return { t, h1, h0, ch1, ch0, lh: parseFloat(getComputedStyle(l).lineHeight) || 0 }; })()');
      check(lunch.t === 'Lunch 12:30 pm–1:30 pm · Fri 1:00 pm–2:30 pm', 'Places card lunch line: "' + lunch.t + '"', lunch);
      check(lunch.h1 === lunch.h0 && lunch.ch1 === lunch.ch0, 'Places card lunch line: one line, the card keeps its height at 360 px', lunch);
      await planTab();
      await click('#planBtn');
      await waitFor('WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && document.querySelectorAll(".timeline .card.stop").length === 6', 'the live route (6 stops)', 60000);
      await ttQuiet();
      const strip = await ev('(() => { const s = document.getElementById("routeStrip"); const t = s.textContent, h1 = s.offsetHeight; const m = /arrive (\\d{1,2}:\\d\\d [ap]m)/.exec(t); return { t, h1, ok: !!m }; })()');
      check(strip.ok, 'Route strip: "' + strip.t + '"', strip);
      const heads = await ev('[...document.querySelectorAll(".timeline .card.stop:not(.done) .stop-head")].map((e) => e.offsetHeight)');
      check(heads.length && heads.every((x) => x <= 34), 'a Route stop\'s title row <= 34 px (' + heads.join(', ') + ')', heads);
      const times = await ev('[...document.querySelectorAll(".timeline .card.stop .stop-head .times")].map((e) => e.textContent)');
      check(times.length && times.every((t) => /^\d{1,2}:\d\d [ap]m/.test(t)), 'stop card times are 12-hour: ' + times.join(', '), times);

      // ---- Part 5: the supplier ----
      console.log('Part 5: the collection at the supplier');
      check(await tapPrimaryPid('sup') === 'REACHED', 'supplier: REACHED');
      await advance(25 * 60000);
      check(await tapPrimaryPid('sup') === '📷 PROOF', 'supplier: the primary button reads 📷 PROOF after REACHED');
      await waitFor('document.getElementById("proofSheet")', 'the collection proof sheet');
      const sheet = await ev('({ item: document.getElementById("proofItemBtn").textContent, inv: document.getElementById("proofDoBtn").textContent, rcv: !!document.getElementById("proofReceiver"), save: document.getElementById("proofSave").textContent, stay: document.getElementById("proofStay").textContent, items: [...document.querySelectorAll("#proofItems .act")].map((e) => e.textContent) })');
      check(sheet.item === 'Item photo' && sheet.inv === 'Invoice / DO photo' && !sheet.rcv && sheet.save === 'Save & done' && sheet.stay === 'Save & send, still here', 'collection sheet: Item photo, Invoice / DO photo, no Received by, Save & done, Save & send, still here', sheet);
      check(JSON.stringify(sheet.items) === '["Bearing","Seal"]', 'the pickup items: Bearing, Seal', sheet.items);
      await ev('window.__feedItem()');
      await waitFor('document.querySelectorAll("#proofThumbs .proof-group[data-kind=item] .proof-thumb").length === 1', 'the item photo', 15000);
      await advance(3000);
      await ev('window.__feedDo()');
      await waitFor('document.querySelectorAll("#proofThumbs .proof-group[data-kind=do] .proof-thumb").length === 1', 'the invoice photo', 15000);
      await advance(3000);
      await ev('window.__shares = []; true');
      await click('#proofSave');
      await waitFor(planStop('sup') + '.status === "done" && !document.getElementById("proofSheet")', 'Save & done at the supplier', 20000);
      await waitFor('document.getElementById("sendSheet")', 'Part 3: the send sheet right after DONE');
      const ss = await ev('({ step: document.getElementById("sendSheet").dataset.step, sub: document.querySelector("#sendSheet .send-sheet-sub").textContent, go: document.getElementById("sendSheetGo").textContent, shares: window.__shares.length })');
      check(ss.step === '1' && ss.sub === 'Collected: Sin Hai Cheong (M), Bearing, Seal' && ss.go === 'SEND TO GROUP' && ss.shares === 0, 'Part 3: the send sheet opens at once; caption "Collected: Sin Hai Cheong (M), Bearing, Seal" (the shown place name); nothing shared before the tap', ss);
      const pf = await ev('Proof.listProofs().then((a) => { const p = a.find((x) => x.stopKey === "sup" && x.state === "done"); return p ? { kind: p.kind, rcv: p.receiver, counts: p.counts, id: p.id } : null; })');
      check(pf && pf.kind === 'collect' && pf.rcv === '' && pf.counts.item === 1 && pf.counts.do === 1, 'the proof is stored with kind "collect" (1 item, 1 invoice photo)', pf);
      const px = await ev('Proof.photosOf(' + JSON.stringify(pf.id) + ').then(async (a) => { const it = a.find((p) => p.kind === "item"); return it ? window.__pixel(it.blob) : null; })');
      check(px && px[2] > px[0], 'road note 101 (17 Dec): the item photo at a collection is stamped too (the band at the bottom: ' + JSON.stringify(px) + ')', px);
      // the re-check's notice is there once the sheet is closed
      await ttQuiet(); // the re-check after DONE runs while the sheet is open
      await waitFor('document.getElementById("reorderChecked") || document.getElementById("reorderNotice")', 'the re-check\'s notice behind the sheet', 30000);
      await sleep(5600); // well past the 3 s of "Order checked" while the sheet is open
      await click('#sendSheetLater');
      await waitFor('!document.getElementById("sendSheet")', 'Later closes the send sheet');
      const notice = await ev('({ checked: !!document.getElementById("reorderChecked"), updated: !!document.getElementById("reorderNotice") && /Undo/.test(document.getElementById("reorderNotice").textContent) })');
      check(notice.checked || notice.updated, 'Part 3: after the sheet closes the re-check\'s notice is still there (' + (notice.updated ? 'Order updated + Undo' : 'Order checked. Kept as it is.') + ')', notice);
      const sendLink = await ev('!!document.querySelector(' + JSON.stringify(await cardOfPid('sup')) + ' + " button.send-group")');
      check(sendLink, 'closing the sheet leaves the SEND link on the done card');
      // Part 4 on this card (block H) at 384 px: ONE row [lead: the WhatsApp glyph, no words] [N. place] [Undo]; the last done stop draws Undo and NO time
      const dc = await ev('(() => { const c = document.querySelector(' + JSON.stringify(await cardOfPid('sup')) + '); const row = c.querySelector(".row"); const kids = [...row.children]; const b = c.querySelector("button.send-group.lead"); return { times: !!c.querySelector(".times"), mids: kids.map((k) => Math.round((k.getBoundingClientRect().top + k.getBoundingClientRect().height / 2) / 4)), rowH: row.offsetHeight, scroll: row.scrollWidth <= row.clientWidth + 1, undo: !!c.querySelector("button.undo"), first: kids[0] === b, send: b && b.dataset.send, glyph: !!(b && b.querySelector(".wa-glyph")), words: b && b.textContent, aria: b && b.getAttribute("aria-label"), title: c.querySelector(".title").textContent, kids: kids.map((k) => k.className) }; })()');
      check(dc.undo && !dc.times, 'Part 4: the last done stop draws Undo and NO time', dc);
      check(dc.first && dc.send === 'to-send' && dc.glyph && dc.words === '' && dc.aria === 'Send to group' && /^\d+\. Sin Hai Cheong \(M\)$/.test(dc.title), 'Part 1: the lead slot is the send button - the WhatsApp glyph only (data-send "to-send"), then "' + dc.title + '" (no ✓ prefix)', dc);
      check(new Set(dc.mids).size === 1 && dc.rowH <= 40 && dc.scroll, 'Part 4: the done card stays ONE row at 384 px with the lead button and Undo', dc);
      await allDone('Part 4 (the supplier done)');
      // the invoice line: With you -> Supplier invoices, Handed in, Undo
      await ev('(() => { const b = document.getElementById("onBoardToggle"); if (b && b.getAttribute("aria-expanded") !== "true") b.click(); return true; })()');
      await waitFor('document.querySelector("#onBoardList [data-invoice]")', 'the invoice line under With you');
      const inv = await ev('(() => { const r = document.querySelector("#onBoardList [data-invoice]"); const groups = [...document.querySelectorAll("#onBoardList .ob-group")].map((g) => g.textContent); return { text: r.querySelector(".ob-name").textContent, btns: [...r.querySelectorAll("button")].map((b) => b.textContent), groups, n: document.querySelectorAll("#onBoardList [data-invoice]").length }; })()');
      check(/^Invoice: Sin Hai Cheong \(M\) · \d{1,2}:\d\d [ap]m$/.test(inv.text) && inv.n === 1 && JSON.stringify(inv.btns) === '["Handed in"]' && inv.groups[inv.groups.length - 1] === 'Supplier invoices', 'ONE line "' + inv.text + '" in a last group "Supplier invoices"; its only action Handed in', inv);
      await click('#onBoardList [data-invoice] button[data-act="handin"]');
      await waitFor('!document.querySelector("#onBoardList [data-invoice]")', 'Handed in: the line leaves');
      const tst = await ev('(() => { const t = document.getElementById("toast"); return { hidden: t.hidden, text: t.textContent }; })()');
      check(!tst.hidden && tst.text === 'Handed in · Undo', 'toast "Handed in" with Undo', tst);
      await click('#toast .toast-undo');
      await waitFor('document.querySelector("#onBoardList [data-invoice]")', 'Undo: the invoice line is back');
      check(await ev('WaypointDebug.S.loose.filter((x) => x.invoice && x.status === "with-me").length') === 1, 'Undo: the invoice is with him again (one entry)');
      // SEND TO GROUP from the card: the caption
      await ev('window.__shares = []; true');
      await touch(await cardOfPid('sup') + ' button.send-group.lead'); // a REAL touch on the lead button
      await waitFor('window.__shares.length === 1', 'the share at the supplier');
      const sh = await ev('window.__shares[0]');
      check(sh.text === 'Collected: Sin Hai Cheong (M), Bearing, Seal' && sh.files && sh.files.length === 2, 'SEND TO GROUP: the caption + 2 files', sh);
      await waitFor('(document.querySelector(' + JSON.stringify(await cardOfPid('sup') + ' button.send-group.lead') + ') || { dataset: {} }).dataset.send === "sent"', 'the lead button to turn data-send "sent"');
      check(await ev('document.querySelector(' + JSON.stringify(await cardOfPid('sup') + ' button.send-group.lead') + ').textContent') === '✓', 'sent: the lead slot is a grey ✓ (no glyph, no words)');

      // ---- the office pickup: plain DONE ----
      await advance(5 * 60000);
      check(await tapPrimaryPid('off') === 'REACHED', 'office: REACHED');
      await advance(2 * 60000);
      check(await ev('document.querySelector(' + JSON.stringify(await cardOfPid('off') + ' .stop-btns button.ok') + ').textContent') === '✓ DONE', 'an Office pickup stays a plain ✓ DONE');
      await tapPrimaryPid('off');
      await waitFor(planStop('off') + '.status === "done"', 'DONE at the office');
      await sleep(300);
      check(!(await ev('!!document.getElementById("proofSheet") || !!document.getElementById("sendSheet")')), 'no proof sheet, no send sheet at the office');
      const oc = await ev('(() => { const c = document.querySelector(' + JSON.stringify(await cardOfPid('off')) + '), s = document.querySelector(' + JSON.stringify(await cardOfPid('sup')) + '); const row = c.querySelector(".row"), lead = row.children[0], st = s.querySelector(".times"), n = c.querySelector(".title"); return { rowH: row.offsetHeight, name: n.clientWidth, offTimes: !!c.querySelector(".times"), offUndo: !!c.querySelector("button.undo"), offLead: lead.tagName + "." + lead.className, offLeadText: lead.textContent, offBtn: !!c.querySelector("button.send-group"), supTime: st ? st.textContent : null, supUndo: !!s.querySelector("button.undo"), supSend: (s.querySelector("button.send-group.lead") || { dataset: {} }).dataset.send }; })()');
      check(oc.offUndo && !oc.offTimes && !oc.offBtn && oc.offLead === 'SPAN.done-lead plain' && oc.offLeadText === '✓' && oc.rowH <= 40 && oc.name > 40, 'Part 1: the office (no proof): a plain ✓ in the lead slot (not a button), the name, Undo and no time, one row', oc);
      check(oc.supTime === '25 min' && !oc.supUndo && oc.supSend === 'sent', 'Part 4: Undo moved on - the supplier card draws its time "' + oc.supTime + '" (reached 14:00, done 14:25), its lead the grey ✓ (sent)', oc);
      await allDone('Part 4 (the office done)');

      // ---- a second supplier: No photo completes it at once ----
      await advance(5 * 60000);
      await tapPrimaryPid('sup2'); await advance(2 * 60000);
      check(await tapPrimaryPid('sup2') === '📷 PROOF', 'second supplier: 📷 PROOF');
      await waitFor('document.getElementById("proofSheet")', 'the sheet at the second supplier');
      await click('#proofNoPhoto');
      await waitFor(planStop('sup2') + '.status === "done" && !document.getElementById("proofSheet")', 'No photo completes the collection at once');
      await sleep(300);
      check(!(await ev('!!document.getElementById("sendSheet")')) && !(await ev('!!document.getElementById("proofReasons")')), 'No photo at a collection: no reason chips, no send sheet');
      const o2 = await ev('(() => { const c = document.querySelector(' + JSON.stringify(await cardOfPid('off')) + '); const t = c.querySelector(".times"); return { time: t ? t.textContent : null, undo: !!c.querySelector("button.undo") }; })()');
      check(o2.time === '2 min' && !o2.undo, 'Part 4: the office card now draws "' + o2.time + '" (Undo moved on to the second supplier)', o2);
      await allDone('Part 4 (the second supplier done, No photo)');

      // ---- Part 3 on a delivery: Save & done -> the sheet; Save & send, still here (backed out) then DONE -> the sheet ----
      await advance(5 * 60000);
      await tapPrimaryPid('c1'); await advance(4 * 60000);
      check(await tapPrimaryPid('c1') === '📷 PROOF', 'delivery: 📷 PROOF');
      await waitFor('document.getElementById("proofSheet")', 'the delivery proof sheet');
      check(await ev('!!document.getElementById("proofReceiver") && document.getElementById("proofDoBtn").textContent === "DO photo"'), 'a delivery keeps Received by and DO photo');
      await ev('window.__feedItem()');
      await waitFor('document.querySelectorAll("#proofThumbs .proof-thumb").length === 1', 'the item photo at c1', 15000);
      await click('#proofSave');
      await waitFor(planStop('c1') + '.status === "done" && document.getElementById("sendSheet")', 'Save & done at c1 -> the send sheet', 20000);
      check(true, 'Part 3: Save & done on a delivery opens the send sheet');
      const px2 = await ev('Proof.listProofs().then((a) => Proof.photosOf(a.find((x) => x.stopKey === "c1" && x.state === "done").id)).then((a) => window.__pixel(a[0].blob))');
      check(px2 && px2[2] > px2[0], 'a delivery item photo is still stamped (the band at the bottom: ' + JSON.stringify(px2) + ')', px2);
      await click('#sendSheetLater');
      await waitFor('!document.getElementById("sendSheet")', 'Later at c1');
      await ttQuiet();
      const next = (await pendingNow())[0];
      await tapPrimaryPid(next); await advance(3 * 60000);
      check(await tapPrimaryPid(next) === '📷 PROOF', next + ': 📷 PROOF');
      await waitFor('document.getElementById("proofSheet")', 'the sheet at ' + next);
      await ev('window.__feedItem()');
      await waitFor('document.querySelectorAll("#proofThumbs .proof-thumb").length === 1', 'the item photo at ' + next, 15000);
      await ev('window.__shareReject = true; window.__shares = []; true');
      await click('#proofStay');
      await waitFor('window.__shares.length === 1 && !document.getElementById("proofSheet")', 'Save & send, still here: the share (backed out)');
      await sleep(300);
      await ev('window.__shareReject = false; true');
      check(await ev(planStop(next) + '.status') == null && !(await ev('!!document.getElementById("sendSheet")')), 'the stop stays open; no sheet yet');
      await advance(2 * 60000);
      check(await tapPrimaryPid(next) === '✓ DONE', 'the kept proof: plain ✓ DONE');
      await waitFor(planStop(next) + '.status === "done" && document.getElementById("sendSheet")', 'DONE with the kept, unsent proof -> the send sheet');
      check(true, 'Part 3: DONE on a stop whose proof was kept (not sent) opens the send sheet');
      await click('#sendSheetLater');
      await waitFor('!document.getElementById("sendSheet")', 'Later at ' + next);
      // block H: the rest of the deliveries with a photo (Save & done, Later), so the Kumpulan Jebco (M) Sdn Bhd card is checked done
      await ttQuiet();
      for (const pid of await pendingNow()) {
        await advance(5 * 60000);
        check(await tapPrimaryPid(pid) === 'REACHED', pid + ': REACHED'); await advance(3 * 60000);
        check(await tapPrimaryPid(pid) === '📷 PROOF', pid + ': 📷 PROOF');
        await waitFor('document.getElementById("proofSheet")', 'the sheet at ' + pid);
        await ev('window.__feedItem()');
        await waitFor('document.querySelectorAll("#proofThumbs .proof-thumb").length === 1', 'the item photo at ' + pid, 15000);
        await click('#proofSave');
        await waitFor(planStop(pid) + '.status === "done" && document.getElementById("sendSheet")', 'Save & done at ' + pid + ' -> the send sheet', 20000);
        await click('#sendSheetLater');
        await waitFor('!document.getElementById("sendSheet")', 'Later at ' + pid);
        await ttQuiet();
      }
      const kj = await ev('(() => { const c = document.querySelector(' + JSON.stringify(await cardOfPid('c2')) + '); const b = c && c.querySelector("button.send-group.lead"), t = c && c.querySelector(".title"); return c && { done: c.classList.contains("done"), title: t.textContent, cut: t.scrollWidth > t.clientWidth, fs: getComputedStyle(t).fontSize, send: b && b.dataset.send }; })()');
      check(kj && kj.done && /^\d+\. Kumpulan Jebco \(M\)$/.test(kj.title) && !kj.cut && kj.fs === '17px' && (kj.send === 'to-send' || kj.send === 'sent'), 'the Kumpulan Jebco (M) Sdn Bhd done card: "' + (kj && kj.title) + '" in full at 17 px, lead button data-send "' + (kj && kj.send) + '"', kj);
      await allDone('every stop done');
    }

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

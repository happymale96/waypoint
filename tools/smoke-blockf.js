#!/usr/bin/env node
/* Mocked browser smoke for block F (no screenshots, no network, no real keys).
 *   node tools/smoke-blockf.js
 * Serves the app from this repo on a free local port and drives a headless Chrome / Edge over the DevTools protocol at 360 px, with
 * TomTom (every departAt recorded), geolocation, the clipboard, navigator.share, page visibility, Notification and the service worker
 * registration mocked inside the page. The clock is PINNED (moved only by the smoke; kept across reloads in sessionStorage).
 * World A (30 Nov 2026 22:00 MYT): a live PLAN (an errand at Gamma Factory done, Beta Supply skipped), End day at 22:28 -> the
 *   summary lines + SEND TO GROUP (the exact text shared); a job added 22:35; PLAN at 23:59 -> Plan for tomorrow (W1: the 30 Nov
 *   record untouched, no 1 Dec record, every TomTom departAt 2026-12-01T09:00+08:00; W5: the added and the skipped job in, the
 *   parked one out; the strip, the line, disabled cards in plan order, the closed day's card after them; no GPS watch, no wake
 *   lock); W7 programmatic DONE / REACHED / SKIP refused; W4 PLAN again replaces it; Undo (Reopen day) -> today's live route, End
 *   day again, PLAN -> preview; W2 1 Dec 00:01: still the preview until PLAN, then the live plan for 1 Dec, the preview gone.
 * World B (29 Nov 2026 14:00 MYT; two steps ON; notifications undecided): Carrier (Save & done + SEND TO GROUP): the app's own
 *   line, a tap outside -> the share with no notification; Delta: the line again, OK -> the phone is asked (granted) -> "Send the
 *   rest" posted (tag step2-pD, body Delta Works) -> step 1 shared while hidden -> a simulated open-step2 message -> the Step 2 of 2
 *   sheet -> SEND THE REST -> the notification closed; Echo (granted): posted before the share with no line; Later closes the
 *   sheet and the notification; a reload at #step2=pE opens the sheet (hash cleared), and the load closes step2-pC (rest sent) only.
 * Exit 1 on failure. Needs Node 22+ (global WebSocket / fetch) and Chrome or Edge (set CHROME=<path> to choose one).
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn, spawnSync } = require('child_process');
const Notify = require('../notify.js');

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

const PIN = { a: Date.UTC(2026, 10, 30, 14, 0, 0), b: Date.UTC(2026, 10, 29, 6, 0, 0) }; // 30 Nov 22:00 / 29 Nov 14:00 MYT
const HOME = { id: 'home', name: 'Home (Bloomsvale)', address: 'Bloomsvale', lat: 3.0757673, lng: 101.6609445, type: 'home', dwellMin: 0, closedWindows: [] };
const place = (id, name, lat, lng, type) => ({ id, name, address: name + ' St', lat, lng, type: type || 'factory', dwellMin: 15, closedWindows: [] });
const job = (id, o) => Object.assign({ id, pickups: [], inHandItem: '', deliveryPlaceId: null, notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null, createdAt: '2026-11-30T01:00:00.000Z' }, o);
const SEED_A = {
  'waypoint:settings:main': { googleKey: '', tomtomKey: 'test-tomtom', seeded: true, defaultLang: 'ms', nav: 'waze', driverName: 'Calvin', autoReach: false, keepScreenOn: true, lunchBreakOn: false, afterStop: 'off' },
  'waypoint:places:home': HOME,
  'waypoint:places:pA': place('pA', 'Alpha Works', 3.13, 101.65), 'waypoint:places:pB': place('pB', 'Beta Supply', 3.16, 101.7), 'waypoint:places:pG': place('pG', 'Gamma Factory', 3.1, 101.68),
  'waypoint:jobs:J0': job('J0', { errandPlaceId: 'pG', notes: 'Pay bill', dwellMin: 10, createdAt: '2026-11-30T01:00:00.000Z' }),
  'waypoint:jobs:J1': job('J1', { inHandItem: 'Gear', deliveryPlaceId: 'pA', createdAt: '2026-11-30T01:01:00.000Z' }),
  'waypoint:jobs:J2': job('J2', { inHandItem: 'Pump', deliveryPlaceId: 'pB', createdAt: '2026-11-30T01:02:00.000Z' }),
  'waypoint:jobs:J3': job('J3', { inHandItem: 'Valve', deliveryPlaceId: 'pG', status: 'parked', createdAt: '2026-11-30T01:03:00.000Z' }),
};
const inHand = (id, item, to, created) => job(id, { inHandItem: item, deliveryPlaceId: to, createdAt: created });
const SEED_B = {
  'waypoint:settings:main': { googleKey: '', tomtomKey: 'test-tomtom', seeded: true, defaultLang: 'ms', nav: 'waze', driverName: 'Calvin', autoReach: false, keepScreenOn: false, lunchBreakOn: false, proofCaptionFirst: true, afterStop: 'off' },
  'waypoint:places:home': HOME,
  'waypoint:places:pC': place('pC', 'Carrier International', 3.125, 101.705), 'waypoint:places:pD': place('pD', 'Delta Works', 3.17, 101.62), 'waypoint:places:pE': place('pE', 'Echo Works', 3.2, 101.66),
  'waypoint:jobs:j1': inHand('j1', 'Panel', 'pC', '2026-11-29T01:00:00.000Z'),
  'waypoint:jobs:j2': inHand('j2', 'Fuse', 'pD', '2026-11-29T01:01:00.000Z'),
  'waypoint:jobs:j3': inHand('j3', 'Bolt', 'pE', '2026-11-29T01:02:00.000Z'),
};

const INIT = `(() => {
  const RealDate = Date;
  if (location.protocol !== 'http:') return; // about:blank between the worlds
  const w = /[?&]w=b/.test(location.search) ? 'b' : 'a';
  const PIN = w === 'b' ? ${PIN.b} : ${PIN.a};
  const st = sessionStorage.getItem('__off');
  window.__off = st != null ? Number(st) : 0;
  window.__advance = (ms) => { window.__off += ms; sessionStorage.setItem('__off', String(window.__off)); return true; };
  window.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(PIN + window.__off); else super(...a); }
    static now() { return PIN + window.__off; }
  };
  window.__hidden = false;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get() { return window.__hidden ? 'hidden' : 'visible'; } });
  window.__setVis = (v) => { window.__hidden = !v; document.dispatchEvent(new Event('visibilitychange')); return true; };
  // Notification + a service worker registration (kept across reloads in sessionStorage)
  const ss = (k, d) => { try { const v = sessionStorage.getItem(k); return v != null ? JSON.parse(v) : d; } catch (e) { return d; } };
  window.__notes = ss('__notes', []); window.__asked = ss('__asked', 0);
  const keep = () => { sessionStorage.setItem('__notes', JSON.stringify(window.__notes)); sessionStorage.setItem('__asked', JSON.stringify(window.__asked)); };
  window.__permAnswer = 'granted';
  window.Notification = { permission: ss('__perm', 'default'), requestPermission: () => { window.__asked++; window.Notification.permission = window.__permAnswer; sessionStorage.setItem('__perm', JSON.stringify(window.__permAnswer)); keep(); return Promise.resolve(window.__permAnswer); } };
  const reg = { scope: location.origin + '/', update: () => Promise.resolve(),
    showNotification: (title, o) => { window.__notes.push({ title, body: o.body, tag: o.tag, data: o.data, icon: o.icon, closed: false, at: Date.now() }); keep(); return Promise.resolve(); },
    getNotifications: (f) => Promise.resolve(window.__notes.filter((n) => !n.closed && (!f || !f.tag || n.tag === f.tag)).map((n) => ({ tag: n.tag, close() { n.closed = true; keep(); } }))) };
  const swc = new EventTarget();
  swc.controller = null; swc.register = () => Promise.resolve(reg); swc.ready = Promise.resolve(reg); swc.getRegistration = () => Promise.resolve(reg);
  Object.defineProperty(Navigator.prototype, 'serviceWorker', { configurable: true, get() { return swc; } });
  window.__swMessage = (data) => { swc.dispatchEvent(new MessageEvent('message', { data })); return true; };
  window.__gps = { lat: 3.07, lng: 101.65, accuracy: 20 };
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
    getCurrentPosition(ok) { setTimeout(() => ok({ coords: { latitude: window.__gps.lat, longitude: window.__gps.lng, accuracy: window.__gps.accuracy, speed: 3 }, timestamp: Date.now() }), 0); },
    watchPosition() { window.__watches = (window.__watches || 0) + 1; return 1; }, clearWatch() {},
  } });
  document.addEventListener('click', (e) => { const a = e.target && e.target.closest && e.target.closest('a[target="_blank"]'); if (a) e.preventDefault(); }, true);
  try { navigator.permissions.query = async () => ({ state: 'granted', addEventListener() {} }); } catch (e) { /* ignore */ }
  window.open = () => null;
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } });
  window.__shares = [];
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
  Object.defineProperty(navigator, 'share', { configurable: true, value: (d) => {
    window.__shares.push({ text: d.text, title: d.title, keys: Object.keys(d).sort().join(), files: d.files ? d.files.map((f) => f.name) : null, notesAtShare: window.__notes.length });
    return Promise.resolve();
  } });
  const realAClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute('download')) return; return realAClick.call(this); };
  const km = (a, b) => { const r = Math.PI / 180, dl = (b.lat - a.lat) * r, dg = (b.lng - a.lng) * r;
    const x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dg / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
  const realFetch = window.fetch.bind(window);
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  window.__departs = [];
  window.fetch = async (url, init) => {
    url = String(url);
    if (url.includes('api.tomtom.com') && url.includes('/calculateRoute/')) {
      const m = /[?&]departAt=([^&]+)/.exec(url); window.__departs.push(m ? decodeURIComponent(m[1]) : null); window.__lastTT = performance.now();
      const q = url.split('/calculateRoute/')[1].split('/')[0].split(/[,:]/).map(Number);
      const k = km({ lat: q[0], lng: q[1] }, { lat: q[2], lng: q[3] }), s = Math.round(k * 1.3 / 40 * 3600) + 60;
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
  try {
    if (!localStorage.getItem('__seeded')) {
      const seed = w === 'b' ? ${JSON.stringify(SEED_B)} : ${JSON.stringify(SEED_A)};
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
  let id = 0; const pending = new Map(); const logs = [], info = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { const { res, rej } = pending.get(msg.id); pending.delete(msg.id); msg.error ? rej(new Error(msg.error.message)) : res(msg.result); }
    else if (msg.method === 'Runtime.exceptionThrown') logs.push('EXCEPTION ' + JSON.stringify(msg.params.exceptionDetails.exception && msg.params.exceptionDetails.exception.description || msg.params.exceptionDetails.text));
    else if (msg.method === 'Runtime.consoleAPICalled') { const t = msg.params.args.map((a) => a.value || a.description).join(' '); if (msg.params.type === 'error') logs.push('console.error ' + t); else info.push(t); }
  };
  const opened = new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('websocket error')); });
  const send = (method, params) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params: params || {} })); });
  return { opened, send, close: () => ws.close(), logs, info };
}

async function main() {
  const exe = BROWSERS.find((b) => fs.existsSync(b));
  if (!exe) { console.log('No Chrome / Edge found (set CHROME=<path>).'); process.exit(2); }
  const srv = await serve();
  const base = 'http://127.0.0.1:' + srv.address().port;
  const urlA = base + '/index.html?w=a', urlB = base + '/index.html?w=b';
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
    await send('Page.enable'); await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 1, mobile: false });
    await send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Kuala_Lumpur' }).catch(() => {});
    await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
    const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('page error: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; };
    const waitFor = async (expr, what, ms) => { const end = Date.now() + (ms || 10000); while (Date.now() < end) { if (await ev('(async () => !!(await (' + expr + ')))()').catch(() => false)) return true; await sleep(100); } const bn = await ev('(document.getElementById("banner") || {}).textContent || ""').catch(() => ''); throw new Error('timeout waiting for ' + what + (bn ? ' [banner: ' + bn + ']' : '') + (page.logs.length ? ' [page: ' + page.logs.join(' | ') + ']' : '')); };
    const click = (sel) => ev('(() => { const e = document.querySelector(' + JSON.stringify(sel) + '); if (!e) throw new Error("no " + ' + JSON.stringify(sel) + '); e.click(); return true; })()');
    const advance = (ms) => ev('window.__advance(' + ms + ')');
    // block G Part 3: right after DONE with an unsent proof the send sheet is open (nothing shared); Later closes it as a driver would
    const sheetAfterDone = async (what) => { const n = await ev('window.__shares.length'); await waitFor('document.getElementById("sendSheet")', 'the send sheet right after DONE (' + what + ')'); check(await ev('window.__shares.length') === n, 'block G: the send sheet opens right after DONE at ' + what + ', nothing shared'); await click('#sendSheetLater'); await waitFor('!document.getElementById("sendSheet")', 'Later closes it'); };
    const cardOf = (nm) => '[...document.querySelectorAll(".timeline .card.stop")].find((c) => { const n = c.querySelector(".nm") || c.querySelector(".title"); return n && n.textContent.indexOf(' + JSON.stringify(nm) + ') >= 0; })';
    const tapPrimary = (nm) => ev('(() => { const b = (' + cardOf(nm) + ').querySelector(".stop-btns button.ok"); b.click(); return b.textContent; })()');
    const planStop = (id) => 'WaypointDebug.S.plan.result.plans[0].stops.find((s) => s.placeId === ' + JSON.stringify(id) + ')';
    const routeTab = async () => { await click('#tabs button[data-tab="route"]'); };
    const planTab = async () => { await click('#tabs button[data-tab="plan"]'); await waitFor('document.getElementById("planBtn")', 'the Plan tab'); };
    const rec = (k) => ev('(() => { const d = WaypointDebug.S.days[' + JSON.stringify(k) + ']; return d ? { closed: !!d.closed, endedAt: d.endedAt, n: d.events.length } : null; })()');
    // the TomTom queue is quiet: not busy and no request for 1.5 s (the limiter paces one start per 300 ms in real time, while the
    // smoke moves the pinned clock in jumps: a live PLAN's own re-time can still be queued when the clock is moved on)
    const ttQuiet = () => waitFor('!WaypointDebug.S.busy && !WaypointDebug.S.loc.busy && performance.now() - (window.__lastTT || 0) > 1500', 'the TomTom queue to go quiet', 20000);
    const closeSheets = () => ev('(() => { document.querySelectorAll(".backdrop").forEach((b) => b.remove()); return true; })()');
    const endDayAndClose = async () => {
      await routeTab();
      await waitFor('document.getElementById("routeEndDay")', 'End day on Route');
      await click('#routeEndDay');
      await waitFor('document.getElementById("closeDay") && document.getElementById("sumLines")', 'End day: the summary with its lines');
      await click('#closeDay');
      await waitFor('WaypointDebug.S.days["2026-11-30"].closed && document.getElementById("reopenDay")', 'Close day');
    };

    // ======================= World A: Plan for tomorrow + the summary lines =======================
    console.log('World A: 30 Nov 2026 22:00 MYT - a live PLAN, the errand done, Beta Supply skipped');
    await send('Page.navigate', { url: urlA });
    await waitFor('document.querySelector("#planBtn") && window.WaypointDebug', 'the Plan tab');
    await click('#planBtn');
    await waitFor('WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && document.querySelectorAll(".timeline .card.stop").length === 3', 'the live route (3 stops)');
    check(!(await ev('!!document.getElementById("previewLine")')) && await ev('WaypointDebug.S.preview') === null, 'no record before: a normal live plan (no preview)');
    check(await tapPrimary('Gamma Factory') === 'REACHED', 'Gamma Factory: REACHED');
    await advance(60000);
    await tapPrimary('Gamma Factory');
    await waitFor(planStop('pG') + '.status === "done"', 'DONE at Gamma Factory');
    await ev('[...(' + cardOf('Beta Supply') + ').querySelectorAll(".stop-btns button")].find((b) => b.textContent === "SKIP").click(), true');
    await waitFor('document.getElementById("skipToday")', 'the SKIP sheet');
    await click('#skipToday');
    await waitFor(planStop('pB') + '.status === "skipped"', 'Beta Supply skipped');

    console.log('Part 4: End day 22:28 -> the summary lines + SEND TO GROUP');
    await advance(27 * 60000);
    await endDayAndClose();
    const sm = await ev('(() => { const t = document.getElementById("sumText"), b = document.getElementById("sumSend"); return { text: t.textContent, label: b.textContent, bg: getComputedStyle(b).backgroundColor, rec: !!document.getElementById("sumRecap"), old: !!document.getElementById("sumWithYou") }; })()');
    const sl = sm.text.split('\n');
    check(sl[0] === 'Day done 10:28 pm · 30 Nov', 'line 1: "Day done 10:28 pm · 30 Nov"', sl[0]);
    check(sl[1] === '' && !/ stops? · | min out/.test(sm.text), 'line 2 blank: no "N stops · km · out" line (block G)', sl[1]);
    check(sm.text.indexOf('Still with me\n• Gear → Alpha Works (tomorrow)\n• Pump → Beta Supply (tomorrow)') >= 0 && sm.text.indexOf('Pay bill') < 0 && sm.text.indexOf('Delivered') < 0, 'Still with me lists both in-hand items; errands not listed; empty groups left out', sl);
    check(sm.label === 'SEND TO GROUP' && sm.bg === 'rgb(37, 211, 102)' && !sm.rec && !sm.old, 'SEND TO GROUP, WhatsApp green; the old recap / Still with you lists are gone', sm);
    await click('#sumSend');
    await waitFor('window.__shares.length === 1', 'the summary share');
    const sh = await ev('window.__shares[0]');
    const grpText = sm.text.split('\n\nNot accepted\n')[0].split('\n\nCancelled\n')[0].split('\n').filter((l) => !/^• Invoice: /.test(l)).join('\n'); // block I
    check(sh.text === grpText && sh.keys === 'text', 'navigator.share({text}) with the summary text (no Not accepted / Cancelled / Invoice lines)', sh);
    const closed0 = await rec('2026-11-30');
    check(closed0.closed && /T14:28:00/.test(closed0.endedAt), 'record 30 Nov closed at 22:28', closed0);
    await closeSheets();
    await routeTab();
    await waitFor('document.getElementById("dayClosedCard")', 'the Day closed card');

    console.log('W5 / W1: a job added 22:35; PLAN at 23:59 -> Plan for tomorrow');
    await advance(7 * 60000);
    await ev('(async () => { const j = { id: "J4", pickups: [], inHandItem: "Motor", deliveryPlaceId: "pA", notes: "", urgent: false, urgentRank: 0, status: "pending", doneAt: null, createdAt: new Date().toISOString() }; await WPStore.set("jobs", j.id, j); WaypointDebug.S.jobs.push(j); return true; })()');
    await advance((23 * 60 + 59 - (22 * 60 + 35)) * 60000);
    check(await ev('new Date().toISOString()') === '2026-11-30T15:59:00.000Z', 'clock at 23:59 on 30 Nov');
    await planTab();
    await ttQuiet();
    await ev('window.__departs = []; true');
    await click('#planBtn');
    await waitFor('WaypointDebug.S.preview && WaypointDebug.S.tab === "route" && document.getElementById("previewLine")', 'the preview on Route');
    const pv = await ev('(() => { const p = WaypointDebug.S.preview; return { date: p.date, dep: p.departMs, jobs: p.jobs.map((j) => j.id).sort(), stops: p.plan.stops.map((s) => s.placeId), madeAt: p.madeAt }; })()');
    check(pv.date === '2026-12-01' && pv.dep === Date.parse('2026-12-01T09:00:00+08:00'), 'W1: a preview for 1 Dec departing 09:00', pv);
    const deps = await ev('window.__departs');
    // block K: the live table departs 09:00; the check legs after the first (answered from memory) and the runner-up's legs depart
    // at their planned times on 1 Dec, never before 09:00
    const nTable = deps.findIndex((d) => d !== '2026-12-01T09:00:00+08:00');
    check(nTable === 6 && deps.length > 6 && deps.every((d) => /^2026-12-01T(09|1\d):\d\d:00\+08:00$/.test(d) && Date.parse(d) >= Date.parse('2026-12-01T09:00:00+08:00')), 'W1: the table (6) departs 2026-12-01T09:00:00+08:00, the ' + (deps.length - 6) + ' check / runner-up legs at their planned times that morning (' + deps.length + ')', deps);
    const r1 = await rec('2026-11-30');
    check(r1.closed && r1.endedAt === closed0.endedAt && r1.n === closed0.n, 'W1: record 30 Nov untouched (closed, end 22:28, no new event)', r1);
    check(await ev('!WaypointDebug.S.days["2026-12-01"] && !localStorage.getItem("waypoint:daylogs:2026-12-01")'), 'W1: no record for 1 Dec');
    check(JSON.stringify(pv.jobs) === '["J1","J2","J4"]' && pv.stops.length === 2, 'W5: the 22:35 job and the job skipped today are in it, the parked one and the done errand are not', pv);
    const ui = await ev('(() => { const v = document.getElementById("view"), s = document.getElementById("routeStrip"), l = document.getElementById("previewLine"); const cards = [...document.querySelectorAll("#previewStops .card.stop")];'
      + ' const btns = [...document.querySelectorAll("#previewStops button, #endCard button")]; const end = document.getElementById("endCard"), dc = document.getElementById("dayClosedCard");'
      + ' return { first: v.firstElementChild === s, second: s.nextElementSibling === l, strip: s.textContent, line: l.textContent, di: cards.map((c) => c.dataset.i), names: cards.map((c) => c.querySelector(".nm").textContent),'
      + ' nBtn: btns.length, allOff: btns.every((b) => b.disabled && !b.onclick), labels: [...new Set(btns.map((b) => b.textContent))].sort(), links: v.querySelectorAll("a[href]").length, endBeforeClosed: !!(dc && (end.compareDocumentPosition(dc) & Node.DOCUMENT_POSITION_FOLLOWING)),'
      + ' fuel: !!document.getElementById("fuelBtn"), want: Preview.stripText(WaypointDebug.S.preview.plan, WaypointDebug.S.preview.departMs, Solver.formatDuration, Clock.hm) }; })()');
    check(ui.first && ui.second && ui.strip === ui.want && /^2 stops · .+ · arrive \d{1,2}:\d\d [ap]m$/.test(ui.strip), 'the pinned strip with the preview\'s figures: "' + ui.strip + '"', ui);
    check(ui.line === 'Plan for tomorrow · Tue 1 Dec · leaving 9:00 am', 'directly under it: "' + ui.line + '"', ui.line);
    check(JSON.stringify(ui.di) === '["0","1"]', 'the stop cards in plan order (data-i)', ui.di);
    check(ui.nBtn > 0 && ui.allOff && JSON.stringify(ui.labels) === JSON.stringify(['ARRIVED', 'MSG', 'REACHED', 'SKIP', 'WAZE', '▲', '▼']) && ui.links === 0 && !ui.fuel, 'every control disabled, no handler, no link (WAZE MSG REACHED SKIP ▲ ▼ ARRIVED)', ui);
    check(ui.endBeforeClosed, 'the end-point card, then the "Day closed" card of 30 Nov');
    const gates = await ev('({ watch: WaypointDebug.watchWanted(), lock: WaypointDebug.lockWanted(), showing: WaypointDebug.previewShowing() })');
    check(gates.showing && !gates.watch && !gates.lock, 'no GPS watch, no wake lock while the preview shows', gates);
    const tapOff = await ev('(() => { const t = document.getElementById("toast"); t.hidden = true; const st = JSON.stringify(WaypointDebug.S.plan.result.plans[0].stops.map((s) => [s.status || null, s.reachedAt || null]));'
      + ' const b = document.querySelector("#previewStops button.ok"); b.click(); b.dispatchEvent(new MouseEvent("click", { bubbles: true }));'
      + ' return { toast: t.hidden, same: st === JSON.stringify(WaypointDebug.S.plan.result.plans[0].stops.map((s) => [s.status || null, s.reachedAt || null])), banner: document.getElementById("banner").hidden }; })()');
    check(tapOff.toast && tapOff.same, 'a tap on a disabled REACHED: nothing happens, no toast', tapOff);

    console.log('W7: programmatic DONE / REACHED / SKIP refused on the preview');
    const before = await ev('JSON.stringify(WaypointDebug.S.plan.result.plans[0].stops.map((s) => [s.placeId, s.status || null, s.reachedAt || null]))');
    await ev('(async () => { const p = WaypointDebug.S.plan.result.plans[0]; for (let i = 0; i < p.stops.length; i++) { const s = p.stops[i]; await WaypointDebug.markReached(s, i); await WaypointDebug.markDone(s, i); await WaypointDebug.skipStop(s, i); } return true; })()');
    const after = await ev('JSON.stringify(WaypointDebug.S.plan.result.plans[0].stops.map((s) => [s.placeId, s.status || null, s.reachedAt || null]))');
    const r7 = await rec('2026-11-30');
    check(after === before && r7.closed && r7.endedAt === closed0.endedAt && r7.n === closed0.n, 'W7: refused; record 30 Nov still closed, no new event', { before, after, r7 });

    console.log('W4: PLAN again -> one preview, replaced');
    await advance(30000);
    await planTab();
    await click('#planBtn');
    await waitFor('WaypointDebug.S.preview && WaypointDebug.S.preview.madeAt !== ' + JSON.stringify(pv.madeAt) + ' && document.getElementById("previewLine")', 'the second preview');
    check(await ev('Object.keys(localStorage).filter((k) => /planPreview/.test(k)).length === 1 && JSON.parse(localStorage.getItem("waypoint:meta:planPreview")).madeAt === WaypointDebug.S.preview.madeAt'), 'W4: one stored preview (meta/planPreview), the newer one');

    console.log('W7: Undo on the End day summary reopens 30 Nov as today');
    await click('#viewSummary');
    await waitFor('document.getElementById("reopenDay")', 'the summary of the closed day');
    await click('#reopenDay');
    await waitFor('!WaypointDebug.S.days["2026-11-30"].closed', 'Reopen day');
    await closeSheets();
    await routeTab();
    await waitFor('!document.getElementById("previewLine") && document.querySelector(".timeline .card.stop:not(.preview) button.ok")', 'the live route of 30 Nov');
    check(!(await ev('document.querySelector(".timeline .card.stop:not(.done):not(.skipped) button.ok").disabled')), 'live cards again (REACHED enabled)');
    await endDayAndClose();
    await closeSheets();
    await planTab();
    await click('#planBtn');
    await waitFor('document.getElementById("previewLine")', 'the preview after closing again');

    console.log('W2: 1 Dec 00:01 - still the preview until PLAN; PLAN -> the live plan for 1 Dec');
    await advance(2 * 60000);
    check(await ev('new Date().getDate()') === 1, 'clock past midnight (1 Dec)');
    await ev('WaypointDebug.render(), true');
    check(await ev('!!document.getElementById("previewLine") && document.getElementById("previewLine").textContent === "Plan for tomorrow · Tue 1 Dec · leaving 9:00 am"'), 'the morning Route still shows the preview (no record for 1 Dec yet)');
    const end30 = (await rec('2026-11-30')).endedAt;
    await planTab();
    await ttQuiet();
    await ev('window.__departs = []; true');
    await click('#planBtn');
    await waitFor('WaypointDebug.S.preview === null && WaypointDebug.S.plan && WaypointDebug.S.plan.ctx.dayKey === "2026-12-01" && WaypointDebug.S.tab === "route"', 'the live plan for 1 Dec');
    check(await ev('localStorage.getItem("waypoint:meta:planPreview") === null'), 'W2: the preview is discarded');
    check(await ev('!!WaypointDebug.S.days["2026-12-01"]') && (await rec('2026-11-30')).endedAt === end30, 'W2: the 1 Dec record is made by the live PLAN; 30 Nov still closed');
    check(!(await ev('!!document.getElementById("previewLine")')) && !(await ev('document.querySelector(".timeline .card.stop button.ok").disabled')), 'W2: live cards (REACHED enabled)');
    check((await ev('window.__departs')).every((d) => d === 'now' || d == null || !/^2026-12-01T09:00/.test(d)), 'W2: the live plan asks TomTom for now, not 09:00');

    // ======================= World B: the "Send the rest" notification =======================
    console.log('World B: 29 Nov 2026 14:00 MYT, two steps ON, notifications undecided');
    await send('Page.navigate', { url: 'about:blank' });
    await send('Storage.clearDataForOrigin', { origin: base, storageTypes: 'all' });
    await sleep(300);
    await send('Page.navigate', { url: urlB });
    await waitFor('document.querySelector("#planBtn") && window.WaypointDebug && WaypointDebug.S.settings.proofCaptionFirst === true', 'world B seeded');
    check(await ev('new Date().toISOString()') === '2026-11-29T06:00:00.000Z' && await ev('Notify.state()') === 'default', 'clock pinned; Notify.state() = default (a registration, permission undecided)');
    await click('#planBtn');
    await waitFor('WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && document.querySelectorAll(".timeline .card.stop").length === 3', 'the planned route (B)');
    const deliverWithProof = async (nm, pid) => {
      check(await tapPrimary(nm) === 'REACHED', nm + ': REACHED'); await advance(60000);
      check(await tapPrimary(nm) === '📷 PROOF', nm + ': PROOF');
      await waitFor('document.getElementById("proofSheet")', 'the proof sheet at ' + nm);
      await ev('window.__feedItem()');
      await waitFor('document.querySelectorAll("#proofThumbs .proof-group[data-kind=item] .proof-thumb").length === 1', 'the item photo at ' + nm, 15000);
      await advance(3000);
      await ev('window.__feedDo()');
      await waitFor('document.querySelectorAll("#proofThumbs .proof-group[data-kind=do] .proof-thumb").length === 1', 'the DO photo at ' + nm, 15000);
      await advance(3000);
      await click('#proofSave');
      await waitFor(planStop(pid) + '.status === "done" && !document.getElementById("proofSheet")', 'Save & done at ' + nm, 20000);
      await sheetAfterDone(nm);
      await waitFor('(' + cardOf(nm) + ').querySelector("button.send-group")', 'SEND TO GROUP on ' + nm);
    };
    const bannerText = () => ev('(() => { const b = document.getElementById("banner"); return b.hidden ? null : b.firstChild.textContent; })()');

    console.log('Carrier: undecided -> the app\'s own line; a tap outside -> the share, no notification');
    await deliverWithProof('Carrier International', 'pC');
    await ev('window.__shares = []; (' + cardOf('Carrier International') + ').querySelector("button.send-group").click(); true');
    await waitFor('document.getElementById("banner") && !document.getElementById("banner").hidden', 'the notification line');
    check(await bannerText() === Notify.LINE && await ev('[...document.querySelectorAll("#banner button")].some((b) => b.textContent === "OK")'), 'the line "' + Notify.LINE + '" with the existing OK', await bannerText());
    await sleep(50);
    check(await ev('window.__shares.length') === 0, 'nothing shared before the answer');
    await ev('document.getElementById("view").click(), true');
    await waitFor('window.__shares.length === 1', 'the share after a tap outside');
    check(await bannerText() === null && await ev('window.__notes.length') === 0 && await ev('window.__asked') === 0, 'a tap outside: the line goes, the share continues, no notification, the phone not asked');
    await waitFor('document.getElementById("sendSheet")', 'Step 2 of 2 at Carrier');
    await click('#sendSheetGo');
    await waitFor('Proof.listProofs().then((a) => a.some((p) => p.stopKey === "pC" && p.sentAt))', 'Carrier: the rest sent');

    console.log('Delta: the line again; OK -> asked (granted) -> posted -> step 1 (hidden); the open-step2 message -> the sheet -> SEND THE REST -> closed');
    await deliverWithProof('Delta Works', 'pD');
    await ev('window.__shares = []; (' + cardOf('Delta Works') + ').querySelector("button.send-group").click(); true');
    await waitFor('document.getElementById("banner") && !document.getElementById("banner").hidden', 'the line again (still undecided)');
    check(await bannerText() === Notify.LINE, 'the line shows again on the next two-step send');
    await ev('window.__setVis(false); true');
    await ev('[...document.querySelectorAll("#banner button")].find((b) => b.textContent === "OK").click(), true');
    await waitFor('window.__shares.length === 1', 'step 1 at Delta after OK');
    const n1 = await ev('window.__notes');
    const s1 = await ev('window.__shares[0]');
    check(await ev('window.__asked') === 1 && n1.length === 1 && n1[0].title === 'Send the rest' && n1[0].body === 'Delta Works' && n1[0].tag === 'step2-pD' && n1[0].data.stopId === 'pD' && n1[0].icon === 'icon-v2-192.png',
      'OK asked the phone once; granted -> "Send the rest" posted (body Delta Works, tag step2-pD, a pack icon)', n1);
    check(s1.notesAtShare === 1 && s1.files && s1.files.length === 1, 'posted before step 1\'s share (one file + the caption)', s1);
    await waitFor('Proof.listProofs().then((a) => a.some((p) => p.stopKey === "pD" && p.sendStep === 1))', 'step 1 stored at Delta');
    await sleep(200);
    check(!(await ev('!!document.getElementById("sendSheet")')), 'hidden: no sheet yet');
    await ev('window.__swMessage({ type: "open-step2", stopId: "pD" })');
    await waitFor('document.getElementById("sendSheet") && document.getElementById("sendSheet").dataset.step === "2"', 'the Step 2 of 2 sheet from the message');
    await ev('window.__setVis(true); true');
    check(await ev('document.querySelectorAll("#sendSheet").length') === 1 && await ev('window.__notes[0].closed') === false, 'one sheet; the notification still there');
    await click('#sendSheetGo');
    await waitFor('window.__shares.length === 2 && Proof.listProofs().then((a) => a.some((p) => p.stopKey === "pD" && p.sentAt))', 'SEND THE REST at Delta');
    await waitFor('window.__notes[0].closed === true', 'the notification closed after SEND THE REST');
    check(true, 'SEND THE REST completed -> the notification is closed');
    await ev('window.__swMessage({ type: "open-step2", stopId: "pD" })');
    await sleep(200);
    check(!(await ev('!!document.getElementById("sendSheet")')), 'the message again after the rest went: nothing opens');

    console.log('Echo: granted -> posted before the share, no line; Later closes sheet + notification; #step2=pE after a reload');
    await deliverWithProof('Echo Works', 'pE');
    await ev('window.__shares = []; (' + cardOf('Echo Works') + ').querySelector("button.send-group").click(); true');
    await waitFor('window.__shares.length === 1', 'step 1 at Echo');
    const nE = await ev('window.__notes.filter((n) => n.tag === "step2-pE")');
    check(nE.length === 1 && (await ev('window.__shares[0].notesAtShare')) === 2 && await bannerText() !== Notify.LINE, 'granted: posted just before the share, no line', nE);
    await waitFor('document.getElementById("sendSheet")', 'Step 2 of 2 at Echo');
    await click('#sendSheetLater');
    await waitFor('!document.getElementById("sendSheet") && window.__notes.find((n) => n.tag === "step2-pE").closed', 'Later: the sheet and its notification close');
    check(true, 'the Step 2 sheet closed -> its notification closed');
    await ev('window.__notes.push({ title: "Send the rest", body: "Carrier International", tag: "step2-pC", data: { stopId: "pC" }, closed: false }, { title: "Send the rest", body: "Echo Works", tag: "step2-pE", data: { stopId: "pE" }, closed: false }); sessionStorage.setItem("__notes", JSON.stringify(window.__notes)); true');
    await send('Page.navigate', { url: urlB + '&reload=1#step2=pE' }); // a new query: a real load, not a same-document hash change
    await waitFor('window.WaypointDebug && document.getElementById("sendSheet") && document.getElementById("sendSheet").dataset.step === "2"', 'the sheet from #step2=pE', 15000);
    check(await ev('location.hash') === '', 'the hash is cleared after reading it');
    await waitFor('window.__notes.filter((n) => n.tag === "step2-pC").every((n) => n.closed)', 'on load: step2-pC (rest sent) closed');
    check(await ev('window.__notes.filter((n) => n.tag === "step2-pE" && !n.closed).length') === 1, 'on load: step2-pE (rest unsent) kept');
    await click('#sendSheetGo');
    await waitFor('window.__notes.filter((n) => n.tag === "step2-pE").every((n) => n.closed)', 'SEND THE REST at Echo closes it');
    check(true, 'Echo: SEND THE REST -> closed');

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

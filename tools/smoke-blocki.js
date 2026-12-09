#!/usr/bin/env node
/* Mocked browser smoke for block I (no screenshots, no network, no real keys).
 *   node tools/smoke-blocki.js
 * Serves the app from this repo on a free local port and drives a headless Chrome / Edge over the DevTools protocol at 384 px with
 * MOBILE emulation (touch on). The clock is PINNED (2 Dec 2026 08:00 MYT, moved only by the smoke). TomTom (the Routing service; a switch
 * makes it unreachable), geolocation, the clipboard, navigator.share, the camera files (fed through the proof sheet's file inputs, as
 * smoke-blockg does) and Notification are mocked inside the page; no service worker.
 * World (his 2 Dec day, 9 jobs): Camozzi Malaysia, Autolub System Engineering (After Camozzi) and Unimech Engineering (KL) (After
 * Autolub) -> Eastern Press; Chi-Tak Electrical (Selangor) -> H.I.N. Getah (M); BEQ (two pickups) -> Kumpulan Jebco; Scalematic
 * Enterprise and Kokuyo (First stop, no item name) -> Office (L-Tech); Office -> Carrier; a Fuse in hand -> Kumpulan Jebco (urgent).
 * Checks: the Route order Camozzi, Autolub, Unimech before Eastern Press (Collect: the pickups move); the Plan rows (<= 56 px, line 1
 * never cut, the groups in Route order, "collect after Camozzi Malaysia"); a row tapped by a REAL touch opens Edit job; the Route
 * strip's two lines, no #routeTotals, #departedAt; Settings "Notifications: ..." and Test with a mocked permission; Add photos on a
 * kept proof (the extras shared alone, no text; Save & done -> the send sheet shares only the extras); an offline PLAN -> "Can't reach
 * TomTom right now ...", then the signal back -> a successful re-time clears it; SEND TO GROUP's summary text has no Cancelled / Not
 * accepted / Invoice lines (the screen keeps them).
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

const PIN = Date.UTC(2026, 11, 2, 0, 0, 0); // 2 Dec 2026 08:00 MYT
const HOME = { id: 'home', name: 'Home (Bloomsvale)', address: 'Bloomsvale', lat: 3.076, lng: 101.661, type: 'home', dwellMin: 0, closedWindows: [] };
const place = (id, name, lat, lng, type) => ({ id, name, address: name + ' St', lat, lng, type: type || 'factory', dwellMin: 10, closedWindows: [] });
const job = (id, o) => Object.assign({ id, pickups: [], inHandItem: '', deliveryPlaceId: null, notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null }, o);
const pk = (placeId, item) => ({ placeId, item, done: false });
const SEED = {
  'waypoint:settings:main': { googleKey: '', tomtomKey: 'test-tomtom', seeded: true, defaultLang: 'ms', nav: 'waze', driverName: 'Calvin', autoReach: false, keepScreenOn: false, lunchBreakOn: false, afterStop: 'off', homePlaceId: 'home' },
  'waypoint:places:home': HOME,
  // without the After rules the pickups would go Unimech, Autolub, Camozzi (nearest first on the line north of Home)
  'waypoint:places:unimech': place('unimech', 'Unimech Engineering (KL) Sdn Bhd', 3.10, 101.661, 'supplier'),
  'waypoint:places:autolub': place('autolub', 'Autolub System Engineering Sdn Bhd', 3.12, 101.661, 'supplier'),
  'waypoint:places:camozzi': place('camozzi', 'Camozzi Malaysia Sdn Bhd', 3.14, 101.661, 'supplier'),
  'waypoint:places:eastern': place('eastern', 'Eastern Press Sdn Bhd', 3.16, 101.661),
  'waypoint:places:kokuyo': place('kokuyo', 'Kokuyo', 3.09, 101.70, 'supplier'),
  'waypoint:places:scalematic': place('scalematic', 'Scalematic Enterprise', 3.095, 101.71, 'supplier'),
  'waypoint:places:office': place('office', 'Office (L-Tech)', 3.10, 101.72, 'office'),
  'waypoint:places:carrier': place('carrier', 'Carrier International Sdn Bhd', 3.12, 101.73),
  'waypoint:places:chitak': place('chitak', 'Chi-Tak Electrical (Selangor) Sdn Bhd', 3.05, 101.62, 'supplier'),
  'waypoint:places:hin': place('hin', 'H.I.N. Getah (M) Sdn Bhd', 3.04, 101.60),
  'waypoint:places:beq': place('beq', 'BEQ Sdn Bhd', 3.06, 101.68, 'supplier'),
  'waypoint:places:jebco': place('jebco', 'Kumpulan Jebco (M) Sdn Bhd', 3.07, 101.70),
  'waypoint:jobs:jCam': job('jCam', { pickups: [pk('camozzi', 'Valve')], deliveryPlaceId: 'eastern', createdAt: '2026-12-02T00:00:01.000Z' }),
  'waypoint:jobs:jAut': job('jAut', { pickups: [pk('autolub', 'Grease pump')], deliveryPlaceId: 'eastern', afterPlaces: ['camozzi'], createdAt: '2026-12-02T00:00:02.000Z' }),
  'waypoint:jobs:jUni': job('jUni', { pickups: [pk('unimech', 'Coupling')], deliveryPlaceId: 'eastern', afterPlaces: ['autolub'], createdAt: '2026-12-02T00:00:03.000Z' }),
  'waypoint:jobs:jChi': job('jChi', { pickups: [pk('chitak', 'Cable 3 core')], deliveryPlaceId: 'hin', createdAt: '2026-12-02T00:00:04.000Z' }),
  'waypoint:jobs:jBeq': job('jBeq', { pickups: [pk('beq', 'Bracket'), pk('beq', 'Plate')], deliveryPlaceId: 'jebco', createdAt: '2026-12-02T00:00:05.000Z' }),
  'waypoint:jobs:jSca': job('jSca', { pickups: [pk('scalematic', 'Scale')], deliveryPlaceId: 'office', createdAt: '2026-12-02T00:00:06.000Z' }),
  'waypoint:jobs:jKok': job('jKok', { pickups: [pk('kokuyo', '')], deliveryPlaceId: 'office', firstStop: true, createdAt: '2026-12-02T00:00:07.000Z' }),
  'waypoint:jobs:jOff': job('jOff', { pickups: [pk('office', 'Docs')], deliveryPlaceId: 'carrier', createdAt: '2026-12-02T00:00:08.000Z' }),
  'waypoint:jobs:jFuse': job('jFuse', { inHandItem: 'Fuse', deliveryPlaceId: 'jebco', urgent: true, urgentRank: 1, createdAt: '2026-12-02T00:00:09.000Z' }),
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
  window.__gps = { lat: ${HOME.lat}, lng: ${HOME.lng}, accuracy: 20 };
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
    getCurrentPosition(ok) { setTimeout(() => ok({ coords: { latitude: window.__gps.lat, longitude: window.__gps.lng, accuracy: window.__gps.accuracy, speed: 3 }, timestamp: Date.now() }), 0); },
    watchPosition() { return 1; }, clearWatch() {},
  } });
  try { navigator.permissions.query = async () => ({ state: 'granted', addEventListener() {} }); } catch (e) { /* ignore */ }
  window.open = () => null;
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied = (window.__copied || []).concat([t]); } } });
  window.__shares = [];
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
  Object.defineProperty(navigator, 'share', { configurable: true, value: (d) => {
    window.__shares.push({ text: d.text, keys: Object.keys(d).sort().join(), files: d.files ? d.files.map((f) => f.name) : null });
    return Promise.resolve();
  } });
  // Notification: the permission is the smoke's (window.__perm); the registration posts into window.__notes
  window.__perm = 'default'; window.__notes = [];
  Object.defineProperty(window, 'Notification', { configurable: true, writable: true, value: { get permission() { return window.__perm; }, requestPermission: async () => { window.__perm = 'granted'; return 'granted'; } } });
  window.addEventListener('DOMContentLoaded', () => { try { Notify.setRegistration({ showNotification: (t, o) => { window.__notes.push({ title: t, tag: o && o.tag, icon: o && o.icon }); return Promise.resolve(); }, getNotifications: async () => [] }); } catch (e) { /* ignore */ } });
  const realAClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute('download')) return; return realAClick.call(this); };
  const km = (a, b) => { const r = Math.PI / 180, dl = (b.lat - a.lat) * r, dg = (b.lng - a.lng) * r;
    const x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dg / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
  const realFetch = window.fetch.bind(window);
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  window.__offline = false; window.__tt = 0;
  window.fetch = async (url, init) => {
    url = String(url);
    if (url.includes('api.tomtom.com')) {
      window.__tt++; window.__lastTT = performance.now();
      if (window.__offline) throw new TypeError('Failed to fetch'); // no signal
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
    await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
    const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('page error: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; };
    const waitFor = async (expr, what, ms) => { const end = Date.now() + (ms || 10000); while (Date.now() < end) { if (await ev('(async () => !!(await (' + expr + ')))()').catch(() => false)) return true; await sleep(100); } const bn = await ev('(document.getElementById("banner") || {}).textContent || ""').catch(() => ''); throw new Error('timeout waiting for ' + what + (bn ? ' [banner: ' + bn + ']' : '') + (page.logs.length ? ' [page: ' + page.logs.join(' | ') + ']' : '')); };
    const click = (sel) => ev('(() => { const e = document.querySelector(' + JSON.stringify(sel) + '); if (!e) throw new Error("no " + ' + JSON.stringify(sel) + '); e.click(); return true; })()');
    const text = (sel) => ev('(() => { const e = document.querySelector(' + JSON.stringify(sel) + '); return e ? e.textContent : null; })()');
    const advance = (ms) => ev('window.__advance(' + ms + ')');
    const idxOf = (pid) => ev('WaypointDebug.S.plan.result.plans[0].stops.findIndex((s) => s.placeId === ' + JSON.stringify(pid) + ')');
    const cardOfPid = async (pid) => '.timeline .card.stop[data-i="' + (await idxOf(pid)) + '"]'; // by data-i, never by position
    const planStop = (id) => 'WaypointDebug.S.plan.result.plans[0].stops.find((s) => s.placeId === ' + JSON.stringify(id) + ')';
    const tapPrimaryPid = async (pid) => ev('(() => { const b = document.querySelector(' + JSON.stringify(await cardOfPid(pid) + ' .stop-btns button.ok') + '); b.click(); return b.textContent; })()');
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
    const proofOf = (stopKey) => 'Proof.listProofs().then((a) => a.filter((x) => x.stopKey === ' + JSON.stringify(stopKey) + ' && x.state === "done")[0] || null)';

    console.log('World: 2 Dec 2026 08:00 MYT - nine jobs');
    await send('Page.navigate', { url: base + '/index.html' });
    await waitFor('document.querySelector("#planBtn") && window.WaypointDebug', 'the Plan tab');

    // ---------- Part 35: the Route order ----------
    console.log('Part 35: After = Collect moves the pickups');
    await click('#planBtn');
    await waitFor('WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && !WaypointDebug.S.busy && document.querySelectorAll(".timeline .card.stop").length === 12', 'the live route (12 stops)', 60000);
    await ttQuiet();
    const order = await ev('WaypointDebug.S.plan.result.plans[0].stops.map((s) => s.placeId)');
    const at = (p) => order.indexOf(p);
    check(at('camozzi') >= 0 && at('camozzi') < at('autolub') && at('autolub') < at('unimech') && at('unimech') < at('eastern'), 'Route: Camozzi, Autolub, Unimech, then Eastern Press', order);
    check(order[0] === 'kokuyo', 'Kokuyo (First stop) is stop 1', order);
    check(await ev('!document.getElementById("afterBanner")'), 'no After conflict banner');

    // ---------- Part 39: the strip ----------
    console.log('Part 39: the Route strip');
    const strip = await ev('(() => { const s = document.getElementById("routeStrip"), m = s && s.querySelector(".strip-main"), b = s && s.querySelector(".strip-sub"); const one = (e) => e && e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().height < parseFloat(getComputedStyle(e).fontSize) * 2; return s && { first: document.getElementById("view").firstElementChild === s, main: m && m.textContent, sub: b && b.textContent, n: document.getElementById("stopsLeft").textContent, min: document.getElementById("minLeft").textContent, arr: document.getElementById("endArrive").textContent, dep: document.getElementById("departedAt").textContent, end: document.getElementById("endName").textContent, mainFs: m && getComputedStyle(m).fontSize, subFs: b && getComputedStyle(b).fontSize, one: one(m) && one(b), pos: getComputedStyle(s).position, totals: !!document.getElementById("routeTotals") }; })()');
    check(strip && strip.first && strip.main === strip.n + ' stops · ' + strip.min + ' · arrive ' + strip.arr && strip.n === '12', '.strip-main: "' + (strip && strip.main) + '"', strip);
    check(strip && /^(Not departed yet|Depart(s|ed) \d{1,2}:\d\d [ap]m)$/.test(strip.dep) && strip.sub === strip.dep + ' · ' + strip.end && strip.end === 'Home (Bloomsvale)', '.strip-sub: "' + (strip && strip.sub) + '" (#departedAt + the end place)', strip);
    check(strip && strip.mainFs === '14px' && strip.subFs === '12px' && strip.one && strip.pos === 'sticky', 'two lines, 14 px and 12 px, each on one line, sticky', strip);
    check(strip && !strip.totals, 'the #routeTotals card is gone', strip);
    const tf = await ev('(() => { const t = document.getElementById("timesFrom"); const n = t && t.nextElementSibling; return { est: !!document.getElementById("estHeader"), next: n ? n.id || n.className : null }; })()');
    check(!tf.est, 'TomTom answered: no estimated chip', tf);

    // ---------- Parts 37 + 38: the Plan rows ----------
    console.log('Parts 37 + 38: the Plan list');
    await tab('plan');
    const rows = await ev('[...document.querySelectorAll("#view > .card.job")].map((c) => { const l1 = c.querySelector(".job-l1"); return { id: c.dataset.job, h: Math.round(c.getBoundingClientRect().height), l1: l1.textContent, cut: l1.scrollWidth > l1.clientWidth, l2: (c.querySelector(".job-l2") || {}).textContent || "" }; })');
    check(rows.length === 9, 'nine rows', rows.map((r) => r.id));
    check(rows.every((r) => r.h <= 56 && r.h >= 48), 'every row 48..56 px tall', rows.map((r) => r.id + ':' + r.h));
    check(rows.every((r) => !r.cut), 'no line 1 is cut (scrollWidth <= clientWidth)', rows.filter((r) => r.cut));
    const rowOf = (id) => rows.find((r) => r.id === id) || {};
    check(rowOf('jChi').l1 === 'Chi-Tak Electrical (Selangor)' && rowOf('jBeq').l1 === 'BEQ + BEQ' && rowOf('jFuse').l1 === 'IN HAND', 'line 1: the pickup places (dName), "BEQ + BEQ", "IN HAND"', rows.map((r) => r.l1));
    check(rowOf('jAut').l2 === 'Grease pump · collect after Camozzi Malaysia', 'line 2 of Autolub: "Grease pump · collect after Camozzi Malaysia"', rowOf('jAut').l2);
    check(rowOf('jKok').l2 === '' && await ev('!document.querySelector(".card.job[data-job=jKok] .job-l2") && !!document.querySelector(".card.job[data-job=jKok] .pill.first-tag")'), 'Kokuyo: no item, no line 2; the FIRST pill', rowOf('jKok'));
    const fuse = await ev('(() => { const c = document.querySelector(".card.job[data-job=jFuse]"); const a = c.querySelector(".job-actions"); return { badge: (a.querySelector(".urgent-badge") || {}).textContent, labels: [...a.children].map((x) => x.getAttribute("aria-label") || x.className) }; })()');
    check(fuse.badge === '▲URGENT 1▼' && fuse.labels.slice(-2).join() === 'Park job,Delete job', 'Fuse: "▲ URGENT 1 ▼", then park and bin', fuse);
    check(await ev('!document.querySelector(".card.job .edit-btn, .card.job .urgent-toggle, .card.job .box")'), 'no pencil, no Urgent button, no boxes');
    const groups = await ev('(() => { const st = WaypointDebug.S.plan.result.plans[0].stops; return [...document.querySelectorAll("#view > .job-group-h")].map((g) => ({ t: g.textContent, p: g.dataset.place, at: st.findIndex((s) => s.placeId.split("#")[0] === g.dataset.place) })); })()');
    check(groups.length === 5 && groups.every((g, k) => g.at >= 0 && (k === 0 || g.at > groups[k - 1].at)), 'the groups follow the Route (first stop at each destination)', groups);
    check(groups.some((g) => g.t === '→ Eastern Press (3)') && groups.some((g) => g.t === '→ Kumpulan Jebco (M) (2)') && groups.some((g) => g.t === '→ Office (L-Tech) (2)'), 'headers "→ Eastern Press (3)", "→ Kumpulan Jebco (M) (2)", "→ Office (L-Tech) (2)"', groups.map((g) => g.t));
    const east = await ev('(() => { const out = []; let g = [...document.querySelectorAll("#view > .job-group-h")].find((x) => x.dataset.place === "eastern").nextElementSibling; while (g && g.classList.contains("job")) { out.push(g.dataset.job); g = g.nextElementSibling; } return out; })()');
    check(east.join() === 'jCam,jAut,jUni', 'inside Eastern Press: Camozzi, Autolub, Unimech (their pickup order)', east);
    await touch('.card.job[data-job="jChi"] .job-main');
    await waitFor('document.getElementById("editJobSheet")', 'Edit job after a real touch on the row');
    check(await text('#editJobSheet h3') === 'Edit job' && /Chi-Tak/.test(await ev('document.getElementById("editJobSheet").textContent')), 'a REAL touch on the row opens Edit job for that job');
    // the After field: label + Collect | Deliver on Autolub's edit sheet
    await ev('[...document.querySelectorAll("#editJobSheet button")].find((b) => b.textContent === "Cancel").click(), true');
    await waitFor('!document.getElementById("editJobSheet")', 'the sheet closes');
    await touch('.card.job[data-job="jAut"] .job-main');
    await waitFor('document.getElementById("editJobSheet") && document.getElementById("afterWhich")', 'Autolub\'s edit sheet with Collect | Deliver');
    const aw = await ev('(() => { const s = document.getElementById("editJobSheet"); return { label: [...s.querySelectorAll("label.field")].map((l) => l.textContent).find((t) => /^After/.test(t)), seg: [...document.querySelectorAll("#afterWhich button")].map((b) => b.textContent + (b.classList.contains("on") ? "*" : "")).join("|") }; })()');
    check(aw.label === 'After (optional) — comes after these places' && aw.seg === 'Collect*|Deliver', 'label "After (optional) — comes after these places"; Collect (on) | Deliver', aw);
    await ev('[...document.querySelectorAll("#editJobSheet button")].find((b) => b.textContent === "Cancel").click(), true');
    await waitFor('!document.getElementById("editJobSheet")', 'the sheet closes');

    // ---------- Part 40: Settings ----------
    console.log('Part 40: Notifications line in Settings');
    await tab('settings');
    await waitFor('document.getElementById("notifyLine")', 'the notifications line');
    check(await text('#notifyLine') === 'Notifications: not asked yet' && await ev('document.getElementById("notifyTest").disabled === false && document.getElementById("notifyTest").textContent === "Test"'), '"Notifications: not asked yet" and Test', await text('#notifyLine'));
    check(await ev('(() => { const c = document.getElementById("proofCaptionFirst").closest("label"); return !!(c.compareDocumentPosition(document.getElementById("notifyLine")) & Node.DOCUMENT_POSITION_FOLLOWING) && !!document.getElementById("notifyLine").closest("#proofCard"); })()'), 'in the Proof of delivery card, under "Send caption with first photo (2 steps)"');
    await touch('#notifyTest');
    await waitFor('window.__notes.length === 1', 'the test notification');
    const note = await ev('window.__notes[0]');
    check(note.title === 'Test notification' && note.tag === 'waypoint-test' && note.icon === 'icon-v2-192.png', 'asked the phone (granted), then posted "Test notification" (tag waypoint-test, the pack icon)', note);
    await waitFor('document.getElementById("notifyLine").textContent === "Notifications: allowed"', 'the line repainted');
    check(true, 'the line reads "Notifications: allowed" after');
    await ev('window.__perm = "denied"; true');
    await tab('plan'); await tab('settings');
    check(await text('#notifyLine') === 'Notifications: blocked' && await ev('document.getElementById("notifyTest").disabled === true'), 'denied: "Notifications: blocked", Test off', await text('#notifyLine'));

    // ---------- Part 44: Add photos ----------
    console.log('Part 44: Add photos to a kept proof');
    await tab('route');
    await ttQuiet();
    check(await tapPrimaryPid('kokuyo') === 'REACHED', 'Kokuyo: REACHED');
    await advance(3 * 60000);
    check(await tapPrimaryPid('kokuyo') === '📷 PROOF', 'Kokuyo: 📷 PROOF');
    await waitFor('document.getElementById("proofSheet")', 'the proof sheet');
    await ev('window.__feedItem()');
    await waitFor('document.querySelectorAll("#proofThumbs .proof-thumb").length === 1', 'the first item photo', 15000);
    await ev('window.__shares = []; true');
    await click('#proofStay');
    await waitFor('window.__shares.length === 1 && !document.getElementById("proofSheet")', 'Save & send, still here: the share');
    await waitFor(proofOf('kokuyo') + '.then((p) => p && p.sentAt)', 'the proof marked sent');
    const s0 = await ev('window.__shares[0]');
    check(s0.text && s0.files.length === 1, 'the first send: the caption and 1 photo', s0);
    const ki = await idxOf('kokuyo');
    const line = await ev('(() => { const c = document.querySelector(\'.timeline .card.stop[data-i="' + ki + '"]\'); const l = c.querySelector(".reached-line"); const sb = l.querySelector("button.send-inline"); return { t: l.textContent, add: !!l.querySelector("#addPhotos-' + ki + '"), send: sb ? sb.dataset.send : null, lines: c.querySelectorAll(".reached-line").length }; })()');
    check(line.add && line.send === 'sent' && / · Add photos$/.test(line.t) && line.lines === 1, 'the reached line: "… · [sent ✓] · Add photos" (same line; data-send "sent")', line);
    await ev('window.__shares = []; true');
    await touch('#addPhotos-' + ki);
    await waitFor('document.getElementById("proofSheet")', 'the add-mode sheet');
    const am = await ev('({ thumbs: document.querySelectorAll("#proofThumbs .proof-thumb").length, rcv: !!document.getElementById("proofReceiver"), np: !!document.getElementById("proofNoPhoto"), btns: [...document.querySelectorAll("#proofSheet .proof-actions button")].map((b) => b.textContent), take: [...document.querySelectorAll("#proofSheet .proof-take button")].map((b) => b.textContent) })');
    check(am.thumbs === 0 && !am.rcv && !am.np && am.btns.join('|') === 'Cancel|Save & send, still here|Save & done' && am.take.join('|') === 'Item photo|Invoice / DO photo', 'add mode: no old thumbnails, no Received by, no No photo; Cancel / Save & send, still here / Save & done', am);
    await ev('window.__feedItem()');
    await waitFor('document.querySelectorAll("#proofThumbs .proof-thumb").length === 1', 'the new photo (only it shown)', 15000);
    await click('#proofStay');
    await waitFor('window.__shares.length === 1 && !document.getElementById("proofSheet")', 'the extras shared');
    const s1 = await ev('window.__shares[0]');
    check(s1.keys === 'files' && s1.text === undefined && s1.files.length === 1, 'Save & send, still here: ONLY the new photo, no text', s1);
    await waitFor(proofOf('kokuyo') + '.then((p) => p && (p.photoIds || []).length === 2 && !(p.extraIds || []).length)', 'the proof: 2 photos, no extras left');
    check(await ev(planStop('kokuyo') + '.status') == null, 'the stop stays open');
    await ev('window.__shares = []; true');
    await touch('#addPhotos-' + ki);
    await waitFor('document.getElementById("proofSheet")', 'the add-mode sheet again');
    await ev('window.__feedDo()');
    await waitFor('document.querySelectorAll("#proofThumbs .proof-thumb").length === 1', 'an invoice photo', 15000);
    await click('#proofSave');
    await waitFor(planStop('kokuyo') + '.status === "done" && document.getElementById("sendSheet")', 'Save & done: DONE, then the send sheet');
    check(await ev('window.__shares.length') === 0, 'nothing shared before the tap');
    await click('#sendSheetGo');
    await waitFor('window.__shares.length === 1', 'the extras from the send sheet');
    const s2 = await ev('window.__shares[0]');
    check(s2.keys === 'files' && s2.files.length === 1, 'the send sheet shares only the new photo, no text', s2);
    const pr = await ev(proofOf('kokuyo'));
    check(pr && pr.photoIds.length === 3 && pr.counts.item === 2 && pr.counts.do === 1 && !(pr.extraIds || []).length && pr.sentAt, 'the proof: 3 photos (2 item, 1 invoice), extras sent', pr && { ids: pr.photoIds.length, counts: pr.counts, extra: pr.extraIds });
    check(await ev('WaypointDebug.S.loose.filter((x) => x.invoice).length') === 1, 'the first invoice photo added ONE "Invoice: Kokuyo" line');

    // a job deleted while the day runs: Cancelled in the summary (the bin row)
    await tab('plan');
    await click('.card.job[data-job="jOff"] [aria-label="Delete job"]');
    check(await ev('(() => { const c = document.querySelector(".card.job[data-job=jOff]"); return c.classList.contains("confirming") && !c.querySelector(".job-main") && /Delete this job\\?CancelDelete/.test(c.textContent); })()'), 'the bin turns the whole row into "Delete this job? Cancel Delete"');
    await ev('[...document.querySelectorAll(".card.job[data-job=jOff] button")].find((b) => b.textContent === "Delete").click(), true');
    await waitFor('!WaypointDebug.S.jobs.some((j) => j.id === "jOff")', 'jOff deleted');

    // ---------- Part 45: an offline PLAN, then the signal back ----------
    console.log('Part 45: no signal');
    await advance(11 * 60000); // block K: no answer from the last 10 min to reuse
    await ev('TravelTimes && (WaypointDebug.S.mem = TravelTimes.emptyMemory()); window.__offline = true; true'); // nothing learned (Settings: Forget), no signal
    await click('#planBtn');
    await waitFor('WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && !WaypointDebug.S.busy', 'the offline PLAN', 60000);
    await ttQuiet();
    check(await text('#ttNotice') === "Can't reach TomTom right now — using estimated times", 'the notice: "Can\'t reach TomTom right now — using estimated times"', await text('#ttNotice'));
    check(await ev('!!WaypointDebug.S.plan.provider.refused && WaypointDebug.S.plan.provider.estimatedOrder && WaypointDebug.S.tt.down && WaypointDebug.S.tt.status === 0'), 'the plan was made without TomTom (refused, estimated order; unreachable = status 0)');
    await ev('window.__offline = false; true');
    await advance(6 * 60000);
    await ev('window.__gps = { lat: 3.0805, lng: 101.672, accuracy: 20 }; true'); // he has driven on: a leg not answered from memory
    await ev('window.dispatchEvent(new Event("online")), true');
    await waitFor('!document.getElementById("ttNotice")', 'the notice to clear after a successful re-time', 20000);
    await ttQuiet();
    check(await ev('WaypointDebug.S.plan.provider.refused === false && !WaypointDebug.S.tt.down'), 'a request went through: refused cleared, TomTom not down');
    check(await ev('!!document.getElementById("estHeader")'), 'the estimated chip stays (estimatedOrder kept)');
    const tf2 = await ev('(() => { const t = document.getElementById("timesFrom"), e = document.getElementById("estHeader"); return { after: !!(t.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING), card: !!e.closest(".card"), next: t.nextElementSibling === e }; })()');
    check(tf2.after && !tf2.card && tf2.next, '#estHeader right after #timesFrom, no card around it', tf2);

    // ---------- Part 46: the group text ----------
    console.log('Part 46: SEND TO GROUP summary text');
    await tab('plan');
    await click('#endDayBtn');
    await waitFor('document.getElementById("sumText") && document.getElementById("sumSend")', 'the summary');
    const scr = await text('#sumText');
    check(/\nCancelled\n• Carrier International: Docs(\n|$)/.test(scr) && /\n• Invoice: Kokuyo(\n|$)/.test(scr), 'the screen keeps Cancelled and the Invoice line', scr);
    check(/\n• Office \(L-Tech\) \(tomorrow\): item from Kokuyo\n/.test(scr) && !/\(item\)/.test(scr), 'the unnamed Kokuyo item reads "• Office (L-Tech) (tomorrow): item from Kokuyo" (Still with me)', scr);
    await ev('window.__shares = []; true');
    await click('#sumSend');
    await waitFor('window.__shares.length === 1', 'the summary share');
    const sh = await ev('window.__shares[0]');
    check(sh.keys === 'text' && !/Cancelled|Not accepted|Invoice/.test(sh.text) && sh.text.split('\n')[0] === scr.split('\n')[0] && /: item from Kokuyo/.test(sh.text), 'the shared text has no Cancelled / Not accepted / Invoice lines', sh.text);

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

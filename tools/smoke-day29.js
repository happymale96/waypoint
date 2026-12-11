#!/usr/bin/env node
/* Mocked browser smoke for the 29 Nov 2026 block (no screenshots, no network, no real keys).
 *   node tools/smoke-day29.js
 * Serves the app from this repo on a free local port, drives a headless Chrome / Edge over the DevTools protocol, and mocks
 * TomTom, geolocation, navigator.onLine, window.open, the clipboard and the clock inside the page. The clock is PINNED and frozen:
 * 28 Nov 2026 07:50 Malaysia time at the first load, moved only by the smoke (kept across reloads in sessionStorage).
 * World 1 (a day on the navigation-tap rule): PLAN at 07:50 at home -> the Route header reads "Not departed yet"; a WAZE tap at
 * 07:55 at home keeps it so while the fix stays at home and reads "Departed 07:55" once a fix is 500 m away (Part 1); the tap is
 * stored with its position; DONE at a delivery whose next stop has a WhatsApp number shows no "Send ETA to ...?" card, MSG still
 * opens WhatsApp and notes the tap (Part 2); Start lunch, End break 42 min later -> "Break: 42 min" (Part 9); ARRIVED -> the one
 * recap sheet says "Nothing is with you." (Part 11); the day summary's Started is the 07:55 tap (Part 1).
 * World 2 (the stored 27 Nov record, seeded): a day of the 27 Nov shape (9 replans, a fuel stop, 8 of 8 jobs, 7 stops, closed) whose
 * two fuel-stop legs were never held: the 27 Nov repair runs once at launch (Started from the 08:54 tap, printed); the summary
 * reads "km unavailable - tap to retry"; the tap says why with no TomTom key, says why offline, and online fetches exactly the two
 * missing legs and shows the km (Part 12). Exit 1 on failure.
 * Needs Node 22+ (global WebSocket / fetch) and Chrome or Edge (set CHROME=<path> to choose one).
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn, spawnSync } = require('child_process');
const DL = require('../daylog.js');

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
const kmOf = (a, b) => { const r = Math.PI / 180, dl = (b.lat - a.lat) * r, dg = (b.lng - a.lng) * r;
  const x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dg / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };

const PIN = Date.UTC(2026, 10, 27, 23, 50, 0); // 28 Nov 2026 07:50 MYT
const HOME = { lat: 3.0757673, lng: 101.6609445 };
const place = (id, name, lat, lng, type, o) => Object.assign({ id, name, address: name + ' St', lat, lng, type, dwellMin: 10, closedWindows: [] }, o || {});
const job = (id, o) => Object.assign({ id, pickups: [], inHandItem: '', deliveryPlaceId: null, errandPlaceId: null, notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null, createdAt: '2026-11-27T20:0' + id.length + ':00.000Z' }, o);

// ---------- world 2: the stored 27 Nov record (built with the app's own DayLog, as the phone stored it) ----------
const D27 = '2026-11-27';
const at27 = (hm) => { const [h, m] = hm.split(':').map(Number); return Date.UTC(2026, 10, 27, h - 8, m); };
const iso27 = (hm) => new Date(at27(hm)).toISOString();
const P27 = {
  q1: place('q1', 'Carrier International (Bangi)', 2.9600, 101.7800, 'factory'), q2: place('q2', 'Colgate-Palmolive', 3.0500, 101.6100, 'factory'),
  q3: place('q3', 'Eastern Press', 3.0800, 101.5600, 'factory'), q4: place('q4', 'Pos Malaysia', 3.1000, 101.6200, 'other'),
  q5: place('q5', 'Bank Islam', 3.1100, 101.6400, 'other'), q6: place('q6', 'Office (L-Tech)', 3.09941, 101.739, 'office'),
};
const FUEL27 = { id: '__fuel__', name: 'Caltex Serdang Raya', lat: 3.0200, lng: 101.7000 };
function build27() {
  const jobs = [
    job('k1', { inHandItem: 'Compressor', deliveryPlaceId: 'q1' }), job('k2', { inHandItem: 'Filter', deliveryPlaceId: 'q1' }),
    job('k3', { inHandItem: 'Gasket set', deliveryPlaceId: 'q2' }), job('k4', { inHandItem: 'Labels', deliveryPlaceId: 'q3' }),
    job('k5', { errandPlaceId: 'q4', notes: 'Post parcel' }), job('k6', { errandPlaceId: 'q5', notes: 'Bank in cheque' }),
    job('k7', { inHandItem: 'Invoice', deliveryPlaceId: 'q6' }), job('k8', { errandPlaceId: 'q6', notes: 'Hand in claim' }),
  ];
  const places = Object.assign({ home: Object.assign({ id: 'home', name: 'Home Bloomsvale' }, HOME) }, P27, { __fuel__: FUEL27 });
  const d = DL.newDay({ date: D27, driverId: 'Calvin' });
  DL.recordPlan(d, { nowIso: iso27('01:27'), start: HOME, departAtIso: iso27('01:27'), jobs, places, stopOrder: ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'] });
  for (let i = 0; i < 8; i++) DL.recordPlan(d, { nowIso: iso27('09:0' + i), replan: true, start: HOME, departAtIso: iso27('09:0' + i), jobs, places, stopOrder: ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'] });
  DL.recordReplan(d, { nowIso: iso27('12:30'), via: 'no-detour' }); // 9 replans
  const seq = [
    ['q1', '08:54', '09:40', '10:00', [['k1', 'deliver'], ['k2', 'deliver']]], ['q2', '10:05', '10:45', '11:00', [['k3', 'deliver']]],
    ['q3', '11:05', '11:30', '11:45', [['k4', 'deliver']]], ['__fuel__', '11:47', '12:05', '12:12', null],
    ['q4', '12:14', '12:40', '12:50', [['k5', 'errand']]], ['q5', '12:52', '13:20', '13:30', [['k6', 'errand']]],
    ['q6', '13:35', '14:30', '15:20', [['k7', 'deliver'], ['k8', 'errand']]],
  ];
  seq.forEach(([sid, nav, reached, done, acts]) => {
    DL.recordNav(d, { nowIso: iso27(nav), at: at27(nav), stopId: sid }); // stored taps had no position
    const r = { nowIso: iso27(done), stopId: sid, places, reachedAt: at27(reached), reachedSource: 'tap', dwellMin: 10 };
    if (acts) DL.recordDone(d, Object.assign(r, { actions: acts.map(([jobId, kind]) => ({ jobId, kind, item: '' })) }));
    else DL.recordFuel(d, Object.assign(r, { name: FUEL27.name }));
  });
  DL.recordNav(d, { nowIso: iso27('15:25'), at: at27('15:25'), end: true });
  DL.recordArrivedEnd(d, { nowIso: iso27('16:02'), endPoint: { lat: HOME.lat, lng: HOME.lng, name: 'Home Bloomsvale' } });
  // the legs the app held at each DONE (the plan's own table / carried legs): every one except into and out of the fuel stop
  const chain = [HOME].concat(seq.map(([sid]) => (sid === '__fuel__' ? FUEL27 : P27[sid])), [HOME]);
  let totalM = 0;
  for (let i = 0; i + 1 < chain.length; i++) {
    const a = chain[i], b = chain[i + 1], m = Math.round(kmOf(a, b) * 1300);
    totalM += m;
    if (b === FUEL27 || a === FUEL27) continue; // never held: not in the plan's points, not carried, not learned (not a saved place)
    d.legs[DL.legKey(a, b)] = { m, s: Math.round(kmOf(a, b) * 1.3 / 40 * 3600) };
  }
  DL.closeDay(d, jobs.map((j) => Object.assign({}, j, { status: 'done' })), places, iso27('16:05'));
  delete d.navStart; // as stored before this change
  return { day: d, jobs, totalKm: totalM / 1000 };
}
const W27 = build27();

const SEED = {
  'waypoint:settings:main': { googleKey: '', tomtomKey: 'test-tomtom', seeded: true, defaultLang: 'ms', nav: 'waze', driverName: 'Calvin', autoReach: false, keepScreenOn: false,
    lunchBreakOn: true, lunchBreakFrom: '08:00', lunchBreakMin: 60 },
  'waypoint:places:home': place('home', 'Home (Bloomsvale)', HOME.lat, HOME.lng, 'home', { dwellMin: 0 }),
  'waypoint:places:pA': place('pA', 'Alpha Trading', 3.1000, 101.6600, 'factory', { whatsapp: '60123450001' }),
  'waypoint:places:pB': place('pB', 'Beta Customer', 3.1250, 101.7050, 'factory', { whatsapp: '60123450002' }),
  'waypoint:places:pC': place('pC', 'Gamma Bank', 3.1700, 101.6200, 'other'),
  'waypoint:jobs:jA': job('jA', { inHandItem: 'Brackets', deliveryPlaceId: 'pA' }),
  'waypoint:jobs:jB': job('jB', { inHandItem: 'Sensor', deliveryPlaceId: 'pB' }),
  'waypoint:jobs:jC': job('jC', { errandPlaceId: 'pC', notes: 'Pay bill' }),
  ['waypoint:daylogs:' + D27]: W27.day,
};
Object.keys(P27).forEach((k) => { SEED['waypoint:places:' + k] = P27[k]; });

// runs in the page before anything else: the pinned clock, mocks, the seed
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
  window.__online = true;
  Object.defineProperty(Navigator.prototype, 'onLine', { get() { return window.__online !== false; }, configurable: true });
  window.__gps = { lat: ${HOME.lat}, lng: ${HOME.lng}, accuracy: 15 };
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
    getCurrentPosition(ok) { setTimeout(() => ok({ coords: { latitude: window.__gps.lat, longitude: window.__gps.lng, accuracy: window.__gps.accuracy, speed: 0 }, timestamp: Date.now() }), 0); },
    watchPosition(ok) { window.__watchOk = ok; return 1; }, clearWatch() { window.__watchOk = null; },
  } });
  // a GPS-watch update at window.__gps (the watch runs while a stop is pending)
  window.__watchFire = () => { if (!window.__watchOk) return false; window.__watchOk({ coords: { latitude: window.__gps.lat, longitude: window.__gps.lng, accuracy: window.__gps.accuracy, speed: 0 }, timestamp: Date.now() }); return true; };
  document.addEventListener('click', (e) => { const a = e.target && e.target.closest && e.target.closest('a[target="_blank"]'); if (a) e.preventDefault(); }, true);
  try { navigator.permissions.query = async () => ({ state: 'granted', addEventListener() {} }); } catch (e) { /* ignore */ }
  window.__opened = []; window.open = (u) => { window.__opened.push(String(u)); return null; };
  window.__copied = []; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied.push(t); } } });
  window.__logs = []; const realLog = console.log.bind(console); console.log = (...a) => { window.__logs.push(a.join(' ')); realLog(...a); };
  const km = (a, b) => { const r = Math.PI / 180, dl = (b.lat - a.lat) * r, dg = (b.lng - a.lng) * r;
    const x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dg / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
  const realFetch = window.fetch.bind(window);
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  window.__tt = [];
  window.fetch = async (url, init) => {
    url = String(url);
    if (url.includes('api.tomtom.com') && url.includes('/calculateRoute/')) {
      if (window.__online === false) throw new TypeError('Failed to fetch');
      const q = url.split('/calculateRoute/')[1].split('/')[0].split(/[,:]/).map(Number);
      window.__tt.push(q); window.__lastTT = performance.now();
      const k = km({ lat: q[0], lng: q[1] }, { lat: q[2], lng: q[3] }), s = Math.round(k * 1.3 / 40 * 3600);
      return json({ routes: [{ summary: { travelTimeInSeconds: s, historicTrafficTravelTimeInSeconds: s, lengthInMeters: Math.round(k * 1300) } }] });
    }
    if (url.includes('api.tomtom.com') || url.includes('googleapis.com')) return new Response('{}', { status: 500 });
    return realFetch(url, init);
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
  const appUrl = 'http://127.0.0.1:' + srv.address().port + '/index.html';
  const dbgPort = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-smoke-'));
  const proc = spawn(exe, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=400,900',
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
    await send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Kuala_Lumpur' }).catch(() => {});
    await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
    const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('page error: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; };
    const waitFor = async (expr, what, ms) => { const end = Date.now() + (ms || 10000); while (Date.now() < end) { if (await ev('(async () => !!(await (' + expr + ')))()').catch(() => false)) return true; await sleep(100); } const bn = await ev('(document.getElementById("banner") || {}).textContent || ""').catch(() => ''); throw new Error('timeout waiting for ' + what + (bn ? ' [banner: ' + bn + ']' : '') + (page.logs.length ? ' [page: ' + page.logs.join(' | ') + ']' : '')); };
    const click = (sel) => ev('(() => { const e = document.querySelector(' + JSON.stringify(sel) + '); if (!e) throw new Error("no " + ' + JSON.stringify(sel) + '); e.click(); return true; })()');
    const text = (sel) => ev('(() => { const e = document.querySelector(' + JSON.stringify(sel) + '); return e ? e.textContent : null; })()');
    const advance = (min) => ev('window.__advance(' + (min * 60000) + ')');
    const cardOf = (nm) => '[...document.querySelectorAll(".timeline .card.stop")].find((c) => { const n = c.querySelector(".nm") || c.querySelector(".title"); return n && n.textContent.indexOf(' + JSON.stringify(nm) + ') >= 0; })';
    const tapPrimary = (nm) => ev('(() => { const b = (' + cardOf(nm) + ').querySelector(".stop-btns button.ok"); b.click(); return b.textContent; })()');
    const planStop = (id) => 'WaypointDebug.S.plan.result.plans[0].stops.find((s) => s.placeId === ' + JSON.stringify(id) + ')';
    const gpsAt = (pid, m) => ev('(() => { const p = WaypointDebug.S.places[' + JSON.stringify(pid) + ']; window.__gps = { lat: p.lat + ' + (m || 0) + ' / 111190, lng: p.lng, accuracy: 15 }; return true; })()');
    const toastText = () => ev('(() => { const t = document.getElementById("toast"); return t && !t.hidden ? t.textContent : ""; })()');
    const noPhoto = () => ev('(async () => { const w = async (f) => { for (let k = 0; k < 150; k++) { const e = f(); if (e) return e; await new Promise((r) => setTimeout(r, 20)); } return null; }; const np = await w(() => document.getElementById("proofNoPhoto")); if (!np) return false; np.click(); const c = await w(() => document.querySelector("#proofSheet .proof-reason")); if (!c) return false; c.click(); return true; })()');
    const done = async (nm, pid) => { await gpsAt(pid, 20); await tapPrimary(nm); await advance(5); const t = await tapPrimary(nm); if (t === '📷 PROOF') await noPhoto(); await waitFor(planStop(pid) + '.status === "done"', 'DONE at ' + nm); };

    console.log('load (clock pinned: 28 Nov 2026 07:50 MYT); the 27 Nov repair runs once');
    await send('Page.navigate', { url: appUrl });
    await waitFor('document.querySelector("#planBtn") && window.WaypointDebug && WaypointDebug.S.days', 'the Plan tab');
    check(await ev('new Date().toISOString()') === '2026-11-27T23:50:00.000Z', 'clock pinned (28 Nov 2026 07:50 MYT)');
    await waitFor('localStorage.getItem("waypoint:meta:nov27Repair") && JSON.parse(localStorage.getItem("waypoint:meta:nov27Repair")).result', 'the 27 Nov repair flag');
    const rep = await ev('JSON.parse(localStorage.getItem("waypoint:meta:nov27Repair")).result');
    const fmt = (ms) => (ms == null ? '—' : DL.fmtTime(ms));
    console.log('     27 Nov repair computed (seeded record): Started ' + fmt(rep.startedAt) + ', ' + DL.fmtDur(rep.hoursOutMin) + ' out, ' + DL.fmtDur(rep.betweenMin) + ' between stops (was Started ' + fmt(rep.before && rep.before.startedAt) + ', ' + DL.fmtDur(rep.before && rep.before.hoursOutMin) + ')');
    check(rep.changed && fmt(rep.startedAt) === '08:54' && fmt(rep.before.startedAt) === '01:27', 'Part 1h: the 27 Nov record now starts at the 08:54 tap (was 01:27, the PLAN)', rep);
    check(await ev('window.__logs.some((l) => /27 Nov repair: Started 08:54/.test(l))'), 'Part 1h: what it computed is printed to the console');
    check(await ev('!!localStorage.getItem("waypoint:backup:daylog-2026-11-27-nav")'), 'the record was backed up first');

    console.log('World 1. Part 1: "Not departed yet" until he drove away from the tap');
    await click('#planBtn');
    await waitFor('WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && document.querySelectorAll(".timeline .card.stop").length === 3', 'the planned route');
    await waitFor('WaypointDebug.S.loc.lastFix', 'the first fix (the PLAN\'s own)');
    check(await text('#departedAt') === 'Not departed yet', 'after PLAN at 07:50: "Not departed yet" (PLAN never sets the day start)', await text('#departedAt'));
    await advance(5);
    await ev('window.__watchFire()'); // the watch: still at home at 07:55
    const first = await ev('WaypointDebug.S.plan.result.plans[0].stops[0].placeId');
    const firstName = await ev('WaypointDebug.S.places[' + JSON.stringify(first) + '].name');
    await ev('(' + cardOf(firstName) + ').querySelector("a.nav-btn").click()');
    const navEv = await ev('(() => { const d = WaypointDebug.S.days["2026-11-28"]; const n = d.events.filter((e) => e.type === "nav").pop(); return n ? { at: n.at, lat: n.lat, lng: n.lng } : null; })()');
    check(navEv && DL.fmtTime(navEv.at) === '07:55' && Math.abs(navEv.lat - HOME.lat) < 1e-4 && Math.abs(navEv.lng - HOME.lng) < 1e-4, 'Part 1a: the WAZE tap is stored with its time and the fresh fix (home)', navEv);
    await ev('WaypointDebug.render(); true');
    check(await text('#departedAt') === 'Not departed yet', 'the tap at home, the fix still at home: still "Not departed yet"', await text('#departedAt'));
    await ev('window.__gps = { lat: ' + (HOME.lat + 500 / 111190) + ', lng: ' + HOME.lng + ', accuracy: 15 }; document.dispatchEvent(new Event("visibilitychange")); true');
    await waitFor('WaypointDebug.S.loc.lastFix && Math.abs(WaypointDebug.S.loc.lastFix.lat - ' + HOME.lat + ') > 0.004', 'the fix 500 m away');
    await ev('WaypointDebug.render(); true');
    check(await text('#departedAt') === 'Departed 7:55 am', 'a fix 500 m from the tap: "Departed 7:55 am"', await text('#departedAt'));

    console.log('World 1. Part 2: no "Send ETA to ...?" card after DONE; MSG stays');
    const order = await ev('WaypointDebug.S.plan.result.plans[0].stops.map((s) => s.placeId)');
    const name = (pid) => ({ pA: 'Alpha Trading', pB: 'Beta Customer', pC: 'Gamma Bank' })[pid];
    const deliveries = order.filter((p) => p !== 'pC');
    await advance(25);
    await done(name(order[0]), order[0]);
    const nextDel = order.slice(1).find((p) => p !== 'pC');
    check(!(await ev('[...document.querySelectorAll(".prompt")].some((p) => /Send ETA/.test(p.textContent))')) && !(await ev('[...document.querySelectorAll("button")].some((b) => b.textContent === "Dismiss")')), 'after DONE (next delivery has a WhatsApp number): no "Send ETA to" card, no Send / Dismiss');
    const msgBefore = await ev('window.__opened.length');
    await ev('[...(' + cardOf(name(nextDel)) + ').querySelectorAll(".stop-btns button")].find((b) => b.textContent === "MSG").click()');
    await sleep(200);
    check(await ev('window.__opened.length') === msgBefore + 1 && await ev('!!(WaypointDebug.S.plan.ctx.msgAt || {})[' + JSON.stringify(nextDel) + ']'), 'MSG still opens WhatsApp and notes the tap (noteMsg)', await ev('WaypointDebug.S.plan.ctx.msgAt'));

    console.log('World 1. Part 9: End break -> "Break: 42 min"');
    await waitFor('document.getElementById("lunchStart")', 'the Start lunch button');
    await click('#lunchStart');
    await waitFor('document.getElementById("lunchEnd")', 'End break');
    await advance(42);
    await click('#lunchEnd');
    await waitFor('document.getElementById("toast") && !document.getElementById("toast").hidden && /^Break: /.test(document.getElementById("toast").textContent)', 'the break notice');
    check(await toastText() === 'Break: 42 min', 'the notice reads "Break: 42 min"', await toastText());

    console.log('World 1. Part 11: ARRIVED -> one sheet; nothing with him: it says so');
    for (const p of order.slice(1)) { await advance(20); await done(name(p), p); }
    await advance(15);
    await click('#arrivedBtn');
    await waitFor('document.getElementById("dayRecap")', 'the recap sheet');
    const rc = await ev('(() => { const r = document.getElementById("dayRecap"), t = (id) => (r.querySelector("#" + id) || {}).textContent || ""; return { del: t("recapDelivered"), err: t("recapErrands"), col: t("recapCollected"), wy: t("recapWithYou"), none: !!r.querySelector("#recapNothing") }; })()');
    check(/Delivered \(2\)/.test(rc.del) && /Brackets - Alpha Trading/.test(rc.del) && /Sensor - Beta Customer/.test(rc.del) && /Errands \(1\)/.test(rc.err) && /Pay bill - Gamma Bank/.test(rc.err) && /Collected \(0\)/.test(rc.col), 'done today: 2 deliveries, 1 errand, 0 collections', rc);
    check(rc.none && /Nothing is with you\./.test(rc.wy), '"Nothing is with you."', rc.wy);
    await click('#recapSummary');
    await waitFor('document.querySelector(".sheet.summary") && document.getElementById("closeDay")', 'the day summary');
    const started = await ev('[...document.querySelectorAll(".time-edit button")].map((b) => b.textContent)');
    check(/^Started 7:55 am/.test(started[0]), 'Part 1: the summary\'s Started is the 7:55 am tap, not the 7:50 am PLAN', started);
    await click('#closeDay');
    await waitFor('document.getElementById("reopenDay")', 'the day closed');
    await ev('document.querySelectorAll(".backdrop").forEach((b) => b.remove()); true');

    console.log('World 2. Part 12: the stored 27 Nov record - km retry fetches the missing legs or says why');
    const missing = await ev('(() => { const S = WaypointDebug.S, d = S.days["2026-11-27"], s = DayLog.summarise(d, S.jobs, S.places); return { km: s.km.status, needs: s.route.needs, legs: DayLog.missingLegs(d, s).map((g) => g.i) }; })()');
    check(missing.km === 'unavailable' && missing.legs.join() === '3,4', 'the 27 Nov record: km unavailable; the missing legs are exactly the two at the fuel stop (into and out of it)', missing);
    const openDay27 = async () => {
      await ev('document.querySelectorAll(".backdrop").forEach((b) => b.remove()); true');
      await click('#tabs button[data-tab="settings"]');
      await waitFor('[...document.querySelectorAll("#historyCard .hist-row")].some((b) => /27 Nov 2026/.test(b.textContent))', 'the 27 Nov history row');
      await ev('[...document.querySelectorAll("#historyCard .hist-row")].find((b) => /27 Nov 2026/.test(b.textContent)).click()');
      await waitFor('document.querySelector(".sheet.summary .tile.km")', 'the 27 Nov summary');
    };
    await openDay27();
    check(await text('.sheet.summary .tile.km .tv') === 'km unavailable - tap to retry', 'the summary reads "km unavailable - tap to retry"');
    const started27 = await ev('[...document.querySelectorAll(".time-edit button")].map((b) => b.textContent)');
    check(/^Started 8:54 am/.test(started27[0]), 'Part 1h: the 27 Nov summary reads Started 8:54 am', started27);
    // block AC: World 1's last requests may still wait in the 300 ms queue; let it go quiet before the request log is cleared
    await waitFor('!WaypointDebug.S.busy && !WaypointDebug.S.loc.busy && Providers.getLimiter().queued() === 0 && performance.now() - (window.__lastTT || 0) > 1500', 'the TomTom queue to go quiet', 30000);
    // no TomTom key: says so, no request
    await ev('WaypointDebug.S.settings.tomtomKey = ""; window.__tt = []; true');
    await click('.sheet.summary .tile.km');
    await waitFor('/km unavailable/.test((document.getElementById("toast") || {}).textContent || "") && !document.getElementById("toast").hidden', 'the no-key reason');
    check(await toastText() === 'km unavailable: no TomTom key - add it in Settings' && await ev('window.__tt.length') === 0, 'no key: "km unavailable: no TomTom key - add it in Settings", no request', await toastText());
    // offline: says so, no request
    await ev('WaypointDebug.S.settings.tomtomKey = "test-tomtom"; window.__online = false; document.getElementById("toast").hidden = true; true');
    await click('.sheet.summary .tile.km');
    await waitFor('!document.getElementById("toast").hidden', 'the offline reason');
    check(await toastText() === 'km unavailable: offline - try again when online' && await ev('window.__tt.length') === 0, 'offline: "km unavailable: offline - try again when online", no request', await toastText());
    // online: the two legs fetched, the km shown
    await ev('window.__online = true; document.getElementById("toast").hidden = true; true');
    await click('.sheet.summary .tile.km');
    await waitFor('/^\\d+\\.\\d km$/.test((document.querySelector(".sheet.summary .tile.km .tv") || {}).textContent || "")', 'the km after the retry', 15000);
    const kmTxt = await text('.sheet.summary .tile.km .tv');
    check(kmTxt === W27.totalKm.toFixed(1) + ' km', 'retry: the km shows (' + kmTxt + ', expected ' + W27.totalKm.toFixed(1) + ' km)', kmTxt);
    const ttFuel = await ev('window.__tt.filter((q) => (q[0] === 3.02 && q[1] === 101.7) || (q[2] === 3.02 && q[3] === 101.7))');
    check(ttFuel.length === 2 && ttFuel.some((q) => q[2] === 3.02) && ttFuel.some((q) => q[0] === 3.02), 'exactly the two missing legs were fetched (Eastern Press -> fuel, fuel -> Pos Malaysia)', ttFuel);
    check(/^km: \d+\.\d km$/.test(await toastText()), 'the tap reports the km', await toastText());
    const stored = await ev('(() => { const r = JSON.parse(localStorage.getItem("waypoint:daylogs:2026-11-27")); return { legs: Object.keys(r.legs).length, km: r.totals && r.totals.km }; })()');
    check(stored.legs === 8 && Math.abs(stored.km - W27.totalKm) < 0.05, 'kept on the record (all 8 legs; the day totals carry the km)', stored);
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
main();

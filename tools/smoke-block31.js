#!/usr/bin/env node
/* Mocked browser smoke for block 31 (no screenshots, no network, no real keys).
 *   node tools/smoke-block31.js
 * Serves the app from this repo on a free local port and drives a headless Chrome / Edge over the DevTools protocol at 360 px,
 * with TomTom, geolocation and the clock mocked inside the page. The clock is PINNED (moved only by the smoke; kept across reloads
 * in sessionStorage). Timers of exactly 3,000 ms (the Travel-times banner, the "Order checked" line, plain toasts) run on a FAKE timer driven by
 * that clock: window.__advance(ms) fires the ones due.
 * World A (30 Nov 2026 15:23 MYT): Carrier International (Hydroseal from Sin Hai Cheong + an unnamed item from CL Hardware, both
 *   with you), Futuristic ("3 invoice do, to sign only", in hand), Xing Supply -> Yew Works (Gear); loose: "Collect belt sample",
 *   two Signed DOs. Part 1 (strip, card order), Part 2 (banner auto-close, three worked cases), Part 4 (Order checked after the DONE
 *   at Xing Supply, gone at 3,000 ms), Part 3 (skip notice worked case + reload), Part 5 (Skipped today chip, card height at
 *   360 px), Part 6 (skip / undo from the edit sheet = the Route buttons), Part 7 (the worked case's headings; Ball added after
 *   PLAN, then on the route after a PLAN), End day (chip gone, every job item For tomorrow).
 * World B (30 Nov 2026 16:42 MYT): Carrier International DONE 16:43 (No photo) with Hydroseal (J1) and an unnamed item (J2):
 *   no "Order checked" (the re-check did not run: no stop left), "With you: 0 items" + Took back an item, the Part 8 worked case end
 *   to end (sheet rows, toast, Just with me line, Undo, summary, CSV), and the Undo of the DONE removing the take-back.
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

const PIN = { a: Date.UTC(2026, 10, 30, 7, 23, 0), b: Date.UTC(2026, 10, 30, 8, 42, 0) }; // 15:23 / 16:42 MYT, 30 Nov 2026
const HOME = { id: 'home', name: 'Home (Bloomsvale)', address: 'Bloomsvale', lat: 3.0757673, lng: 101.6609445, type: 'home', dwellMin: 0, closedWindows: [] };
const place = (id, name, lat, lng) => ({ id, name, address: name + ' St', lat, lng, type: 'factory', dwellMin: 15, closedWindows: [] });
const P = { pC: place('pC', 'Carrier International', 3.125, 101.705), pF: place('pF', 'Futuristic', 3.15, 101.6), pCL: place('pCL', 'CL Hardware', 3.1, 101.68),
  pS: place('pS', 'Sin Hai Cheong', 3.05, 101.7), pX: place('pX', 'Xing Supply', 3.09, 101.66), pY: place('pY', 'Yew Works', 3.2, 101.7) };
const job = (id, o) => Object.assign({ id, pickups: [], inHandItem: '', deliveryPlaceId: null, notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null, createdAt: '2026-11-30T00:00:00.000Z' }, o);
const J1 = job('J1', { pickups: [{ placeId: 'pS', item: 'Hydroseal', done: true, doneAt: '2026-11-30T02:05:00.000Z' }], deliveryPlaceId: 'pC' });
const J2 = job('J2', { pickups: [{ placeId: 'pCL', item: '', done: true, doneAt: '2026-11-30T03:02:00.000Z' }], deliveryPlaceId: 'pC' });
const J3 = job('J3', { inHandItem: '3 invoice do, to sign only', deliveryPlaceId: 'pF' });
const J7 = job('J7', { pickups: [{ placeId: 'pX', item: 'Gear', done: false }], deliveryPlaceId: 'pY' });
const SETTINGS = { googleKey: '', tomtomKey: 'test-tomtom', seeded: true, defaultLang: 'ms', nav: 'waze', driverName: 'Calvin', autoReach: false, keepScreenOn: false, lunchBreakOn: false, afterStop: 'auto' };
const seedOf = (o) => { const s = { 'waypoint:settings:main': SETTINGS, 'waypoint:places:home': HOME }; Object.keys(o).forEach((k) => { s[k] = o[k]; }); return s; };
const SEED_A = seedOf({
  'waypoint:places:pC': P.pC, 'waypoint:places:pF': P.pF, 'waypoint:places:pCL': P.pCL, 'waypoint:places:pS': P.pS, 'waypoint:places:pX': P.pX, 'waypoint:places:pY': P.pY,
  'waypoint:jobs:J1': J1, 'waypoint:jobs:J2': J2, 'waypoint:jobs:J3': J3, 'waypoint:jobs:J7': J7,
  'waypoint:loose:loose_belt': { id: 'loose_belt', item: 'Collect belt sample', notes: '', collectedFrom: 'Fotek', collectedAt: '2026-11-30T06:10:00.000Z', sourceJobId: 'JBelt', status: 'with-me' },
  'waypoint:loose:signeddo_a': { id: 'signeddo_a', item: 'Signed DO - Kumpulan Jebco (M)', notes: '', collectedFrom: 'Kumpulan Jebco', collectedAt: '2026-11-30T01:40:00.000Z', signedDo: true, proofId: 'a', status: 'with-me' },
  'waypoint:loose:signeddo_b': { id: 'signeddo_b', item: 'Signed DO - Eastern Press', notes: '', collectedFrom: 'Eastern Press', collectedAt: '2026-11-30T04:30:00.000Z', signedDo: true, proofId: 'b', status: 'with-me' },
});
const SEED_B = seedOf({ 'waypoint:places:pC': P.pC, 'waypoint:places:pCL': P.pCL, 'waypoint:places:pS': P.pS, 'waypoint:jobs:J1': J1, 'waypoint:jobs:J2': J2 });

const INIT = `(() => {
  const RealDate = Date;
  if (location.protocol !== 'http:') return; // about:blank between the worlds
  const w = /[?&]w=b/.test(location.search) ? 'b' : 'a';
  const PIN = w === 'b' ? ${PIN.b} : ${PIN.a};
  const st = sessionStorage.getItem('__off');
  window.__off = st != null ? Number(st) : 0;
  window.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(PIN + window.__off); else super(...a); }
    static now() { return PIN + window.__off; }
  };
  // the FAKE timer: setTimeout(fn, 3000) waits for the pinned clock (window.__advance), every other delay is real (block K: the
  // Travel-times banner, "Order checked" and every plain toast close after 3,000 ms; nothing here waits on a toast closing)
  const realST = window.setTimeout.bind(window), realCT = window.clearTimeout.bind(window);
  let fid = 9e8; window.__fake = [];
  window.setTimeout = (fn, ms, ...a) => { if (ms === 3000 && typeof fn === 'function') { const id = ++fid; window.__fake.push({ id, due: Date.now() + ms, fn, a }); return id; } return realST(fn, ms, ...a); };
  window.clearTimeout = (id) => { const i = window.__fake.findIndex((x) => x.id === id); if (i >= 0) { window.__fake.splice(i, 1); return; } realCT(id); };
  window.__advance = (ms) => {
    window.__off += ms; sessionStorage.setItem('__off', String(window.__off));
    const now = Date.now(), due = window.__fake.filter((x) => x.due <= now).sort((a, b) => a.due - b.due);
    window.__fake = window.__fake.filter((x) => x.due > now);
    due.forEach((x) => { try { x.fn(...x.a); } catch (e) { console.error(String(e)); } });
    return true;
  };
  try { delete Navigator.prototype.serviceWorker; } catch (e) { /* ignore */ }
  window.__gps = { lat: 3.0757673, lng: 101.6609445, accuracy: 20 };
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
    getCurrentPosition(ok) { realST(() => ok({ coords: { latitude: window.__gps.lat, longitude: window.__gps.lng, accuracy: window.__gps.accuracy, speed: 0 }, timestamp: Date.now() }), 0); },
    watchPosition() { return 1; }, clearWatch() {},
  } });
  document.addEventListener('click', (e) => { const a = e.target && e.target.closest && e.target.closest('a[target="_blank"]'); if (a) e.preventDefault(); }, true);
  try { navigator.permissions.query = async () => ({ state: 'granted', addEventListener() {} }); } catch (e) { /* ignore */ }
  window.open = () => null;
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } });
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => false });
  const km = (a, b) => { const r = Math.PI / 180, dl = (b.lat - a.lat) * r, dg = (b.lng - a.lng) * r;
    const x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dg / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
  const realFetch = window.fetch.bind(window);
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, init) => {
    url = String(url);
    if (url.includes('api.tomtom.com') && url.includes('/calculateRoute/')) {
      const q = url.split('/calculateRoute/')[1].split('/')[0].split(/[,:]/).map(Number);
      const k = km({ lat: q[0], lng: q[1] }, { lat: q[2], lng: q[3] }), s = Math.round(k * 1.3 / 40 * 3600);
      return json({ routes: [{ summary: { travelTimeInSeconds: s, historicTrafficTravelTimeInSeconds: s, lengthInMeters: Math.round(k * 1300) } }] });
    }
    if (url.includes('api.tomtom.com') || url.includes('googleapis.com')) return new Response('{}', { status: 500 });
    return realFetch(url, init);
  };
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
    const has = (sel) => ev('!!document.querySelector(' + JSON.stringify(sel) + ')');
    const cur = 'WaypointDebug.S.plan.result.plans[WaypointDebug.S.plan.idx]';
    const planStop = (id) => cur + '.stops.find((s) => s.placeId === ' + JSON.stringify(id) + ')';
    const cardOf = (nm) => '[...document.querySelectorAll(".timeline .card.stop")].find((c) => { const n = c.querySelector(".nm") || c.querySelector(".title"); return n && n.textContent.indexOf(' + JSON.stringify(nm) + ') >= 0; })';
    const tapPrimary = (nm) => ev('(() => { const b = (' + cardOf(nm) + ').querySelector(".stop-btns button.ok"); b.click(); return b.textContent; })()');
    const routeTab = async () => { if (await ev('WaypointDebug.S.tab') !== 'route') await click('#tabs button[data-tab="route"]'); await waitFor('document.querySelector(".timeline")', 'the Route tab'); };
    const planTab = async () => { if (await ev('WaypointDebug.S.tab') !== 'plan') await click('#tabs button[data-tab="plan"]'); await waitFor('document.getElementById("planBtn")', 'the Plan tab'); };
    const skipOnRoute = async (nm) => {
      await routeTab();
      await ev('(() => { [...(' + cardOf(nm) + ').querySelectorAll(".stop-btns button")].find((b) => b.textContent === "SKIP").click(); return true; })()');
      await waitFor('document.getElementById("skipToday")', 'the SKIP sheet at ' + nm);
      await click('#skipToday');
    };
    const undoSkipOnRoute = async (nm) => { await routeTab(); await ev('(' + cardOf(nm) + ').querySelector("button.undo[aria-label=\\"Undo skip\\"]").click(), true'); };
    const planState = () => ev('JSON.stringify(' + cur + '.stops.map((s) => [s.placeId, s.status || null]))');
    const toastText = () => ev('(() => { const t = document.getElementById("toast"); return t.hidden ? null : t.textContent; })()');
    const openBar = async () => { if (!(await has('#onBoardList'))) await click('#onBoardToggle'); await waitFor('document.getElementById("onBoardList")', 'the With you list'); };
    const barList = () => ev('[...document.querySelectorAll("#onBoardList > *")].map((e) => e.classList.contains("ob-group") ? "H:" + e.textContent : e.classList.contains("ob-row") ? "R:" + e.querySelector(".ob-name").textContent : "B:" + e.id + ":" + e.textContent)');
    const jobCardOf = (txt) => '[...document.querySelectorAll(".card.job")].find((c) => c.textContent.indexOf(' + JSON.stringify(txt) + ') >= 0)';

    // ======================= World A =======================
    console.log('World A: load + plan (360 px, clock pinned to 30 Nov 2026 15:23 MYT)');
    await send('Page.navigate', { url: urlA });
    await waitFor('document.querySelector("#planBtn") && window.WaypointDebug', 'the Plan tab');
    check(await ev('new Date().toISOString()') === '2026-11-30T07:23:00.000Z', 'clock pinned to 15:23');
    await click('#planBtn');
    await waitFor('WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && document.querySelectorAll(".timeline .card.stop").length === 4', 'the planned route (4 stops)');

    console.log('Part 1: the pinned strip, open stops first');
    const st1 = await ev('(() => { const s = document.getElementById("routeStrip"), v = document.getElementById("view"); return { first: v.firstElementChild === s, text: s && s.querySelector(".strip-main").textContent, n: document.getElementById("stopsLeft").textContent, min: document.getElementById("minLeft").textContent, arr: document.getElementById("endArrive").textContent, pos: s && getComputedStyle(s).position, ws: s && getComputedStyle(s).whiteSpace }; })()');
    check(st1.first && st1.text === st1.n + ' stops · ' + st1.min + ' · arrive ' + st1.arr, '#routeStrip is the first child of the Route view and its .strip-main reads "<N> stops · <duration> · arrive <HH:MM>" from the same totals', st1);
    check(/^4 stops · \d+ h \d+ min · arrive \d{1,2}:\d\d [ap]m$|^4 stops · \d+ min · arrive \d{1,2}:\d\d [ap]m$/.test(st1.text) && st1.pos === 'sticky' && st1.ws === 'nowrap', 'e.g. "' + st1.text + '"; sticky, one line', st1);
    await ev('window.scrollTo(0, document.documentElement.scrollHeight), true');
    await sleep(150);
    const pin = await ev('(() => { const s = document.getElementById("routeStrip").getBoundingClientRect(), h = document.querySelector(".topbar").getBoundingClientRect(); return { y: window.scrollY, top: Math.round(s.top), hb: Math.round(h.bottom), hgt: Math.round(s.height) }; })()');
    check(pin.y > 0 && Math.abs(pin.top - pin.hb) <= 1 && pin.hgt > 0, 'scrolled to the bottom (y ' + pin.y + '): the strip is still visible, directly under the header', pin);
    await ev('window.scrollTo(0, 0), true');
    const first = await ev('(() => { const c = document.querySelector(".timeline .card.stop"), p = ' + cur + '; return { di: Number(c.dataset.i), open: p.stops.findIndex((s) => !s.status) }; })()');
    check(first.di === first.open, 'the first card is the first open stop', first);

    console.log('Part 2: the Travel-times banner closes itself (fake timer on the pinned clock)');
    await ev('(() => { const S = WaypointDebug.S; S.planBanner = { sess: { requests: 9 }, live: false, checked: false, text: null }; WaypointDebug.planBannerShow(); return true; })()');
    const bText = () => ev('(() => { const b = document.getElementById("banner"); return b.hidden ? null : b.firstChild.textContent; })()');
    check(/9 requests/.test(await bText() || ''), 't=0: "… 9 requests" shown', await bText());
    await advance(2000);
    await ev('(() => { WaypointDebug.S.planBanner.sess.requests = 11; WaypointDebug.planBannerShow(); return true; })()');
    check(/11 requests/.test(await bText() || ''), 't=2,000: repainted "… 11 requests"');
    await advance(2999);
    check(/11 requests/.test(await bText() || ''), 't=4,999: still visible (3,000 ms after the repaint at 2,000)');
    await advance(1);
    check(await bText() === null, 't=5,000: hidden');
    await ev('(() => { const S = WaypointDebug.S; S.planBanner = { sess: { requests: 3 }, live: false, checked: false, text: null }; WaypointDebug.planBannerShow(); return true; })()');
    await advance(1000);
    await ev('[...document.querySelectorAll("#banner button")].find((b) => b.textContent === "OK").click(), true');
    check(await bText() === null, 'shown at t=0, OK at t=1,000: hidden at once');
    await advance(1000);
    await ev('(() => { WaypointDebug.S.planBanner.sess.requests = 4; WaypointDebug.planBannerShow(); return true; })()');
    check(await bText() === null, 'a repaint at t=2,000 does not reopen it');
    await ev('WaypointDebug.banner("Something failed", "error"), true');
    await advance(60000);
    check(await bText() === 'Something failed', 'an error banner shown at t=0 is still visible at t=60,000');
    await ev('WaypointDebug.banner(null), true');

    console.log('Part 4: DONE at Xing Supply (3 stops left) - the re-check runs and keeps the order');
    await ev('window.__gps = { lat: 3.09, lng: 101.66, accuracy: 20 }, true');
    check(await tapPrimary('Xing Supply') === 'REACHED', 'Xing Supply: REACHED');
    await advance(5 * 60000);
    check(await tapPrimary('Xing Supply') === '📷 PROOF', 'Xing Supply (a customer factory pickup): 📷 PROOF (block W, item 69)');
    await waitFor('document.getElementById("proofNoPhoto")', 'the collection proof sheet at Xing Supply');
    await click('#proofNoPhoto');
    await waitFor(planStop('pX') + '.status === "done"', 'DONE at Xing Supply');
    await waitFor('document.getElementById("reorderChecked") || document.getElementById("reorderNotice") || document.getElementById("reorderCard")', 'the re-check', 15000);
    const rc = await ev('(() => { const e = document.getElementById("reorderChecked"); return e ? { text: e.textContent, role: e.getAttribute("role"), notice: !!document.getElementById("reorderNotice") } : null; })()');
    check(rc && rc.text === 'Order checked. Kept as it is.' && rc.role === 'status', '#reorderChecked (role status): "Order checked. Kept as it is."', rc);
    await advance(2999);
    check(await has('#reorderChecked'), 'still there at 2,999 ms');
    await advance(1);
    check(!(await has('#reorderChecked')), 'gone at 3,000 ms');
    check(!(await ev('JSON.stringify(WaypointDebug.S.plan)')).includes('Order checked'), 'not saved with the plan');
    const fin = await ev('(() => { const e = document.getElementById("endCard"), f = [...document.querySelectorAll(".timeline .card.stop.done")]; return { n: f.length, after: f.every((c) => !!(e.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING)), firstOpen: Number(document.querySelector(".timeline .card.stop").dataset.i), open: ' + cur + '.stops.findIndex((s) => !s.status), num: f[0] && f[0].querySelector(".title").textContent }; })()');
    check(fin.n === 1 && fin.after && fin.firstOpen === fin.open && /^\d\. Xing Supply/.test(fin.num), 'the done card comes after the end-point card (its number kept: "' + fin.num + '"); the first card is the first open stop', fin);

    console.log('Part 5 (before): the Futuristic job card, no chip');
    await planTab();
    const h0 = await ev('(() => { const c = ' + jobCardOf('3 invoice do') + '; return { h: Math.round(c.getBoundingClientRect().height * 100) / 100, chip: !!c.querySelector(".skipped-today") }; })()');
    check(!h0.chip, 'no chip while nothing of the job is skipped', h0);

    console.log('Part 3: the skip notice (worked case)');
    await skipOnRoute('Futuristic');
    await waitFor(planStop('pF') + '.status === "skipped" && document.getElementById("skipPrompt")', 'skip A (Futuristic)');
    check(await ev('!!document.getElementById("skipPromptOk") && [...document.querySelectorAll("#skipPrompt button")].map((b) => b.textContent).join() === "Go to Plan,OK"'), 'skip A -> shown, with Go to Plan and OK');
    await click('#skipPromptOk');
    await waitFor('!document.getElementById("skipPrompt")', 'OK hides it');
    check(true, 'OK -> hidden');
    await send('Page.navigate', { url: urlA });
    await waitFor('window.WaypointDebug && WaypointDebug.S.plan && document.querySelector(".timeline .card.stop")', 'the Route tab after a reload', 15000);
    check(!(await has('#skipPrompt')) && await ev(planStop('pF') + '.status') === 'skipped', 'reload -> hidden (the set is saved with the plan)');
    await skipOnRoute('Yew Works');
    await waitFor(planStop('pY') + '.status === "skipped"', 'skip B (Yew Works)');
    check(await has('#skipPrompt'), 'skip B -> shown');
    await undoSkipOnRoute('Yew Works');
    await waitFor('!' + planStop('pY') + '.status', 'Undo skip on B');
    check(!(await has('#skipPrompt')), 'Undo skip on B -> hidden (A is still acknowledged)');
    await undoSkipOnRoute('Futuristic');
    await waitFor('!' + planStop('pF') + '.status', 'Undo skip on A');
    await skipOnRoute('Futuristic');
    await waitFor(planStop('pF') + '.status === "skipped"', 'skip A again');
    check(await has('#skipPrompt'), 'Undo skip on A, then skip A again -> shown');

    console.log('Part 5: "Skipped today" on the job card, same height at 360 px');
    await planTab();
    const h1 = await ev('(() => { const c = ' + jobCardOf('3 invoice do') + ', p = c.querySelector(".skipped-today"); return { h: Math.round(c.getBoundingClientRect().height * 100) / 100, chip: p && p.textContent, inActions: !!(p && p.parentElement.classList.contains("job-actions")), w: window.innerWidth }; })()');
    check(h1.chip === 'Skipped today' && h1.inActions, 'the chip "Skipped today" sits on the card\'s actions line', h1);
    check(h1.w === 360 && h1.h === h0.h, 'card height with the chip = without it at 360 px (' + h1.h + ' px)', { h0, h1 });

    console.log('Part 6: skip / undo from the edit sheet = the Route buttons');
    const stSkippedRoute = await planState();
    const toastRoute = 'Skipped — actions stay pending. Undo skip to bring it back.';
    await ev('(' + jobCardOf('3 invoice do') + ').querySelector(".job-main").click(), true');
    await waitFor('document.getElementById("editJobSheet") && document.getElementById("jobSkipToday")', 'the edit sheet with its skip button');
    check(await ev('document.getElementById("jobSkipToday").textContent') === 'Undo skip', 'a job with a stop skipped today: "Undo skip"');
    await click('#jobSkipToday');
    await waitFor('!document.getElementById("editJobSheet") && !' + planStop('pF') + '.status', 'Undo skip from the sheet');
    const stUndoSheet = await planState();
    await skipOnRoute('Futuristic'); await waitFor(planStop('pF') + '.status === "skipped"', 'skip on Route');
    await undoSkipOnRoute('Futuristic'); await waitFor('!' + planStop('pF') + '.status', 'Undo skip on Route');
    const stUndoRoute = await planState();
    check(stUndoSheet === stUndoRoute, 'Undo skip from the sheet = the Route card\'s Undo skip (plan state)', { stUndoSheet, stUndoRoute });
    await planTab();
    await ev('(' + jobCardOf('3 invoice do') + ').querySelector(".job-main").click(), true');
    await waitFor('document.getElementById("editJobSheet") && document.getElementById("jobSkipToday")', 'the edit sheet again');
    check(await ev('document.getElementById("jobSkipToday").textContent') === 'Skip for today', 'a job with an open stop on today\'s running plan: "Skip for today"');
    await ev('(() => { const t = document.getElementById("toast"); t.hidden = true; t.textContent = ""; return true; })()');
    await click('#jobSkipToday');
    await waitFor('!document.getElementById("editJobSheet") && ' + planStop('pF') + '.status === "skipped"', 'Skip for today from the sheet');
    const stSkippedSheet = await planState();
    check(stSkippedSheet === stSkippedRoute, 'Skip for today from the sheet = Route SKIP -> Skip for today (plan state)', { stSkippedSheet, stSkippedRoute });
    check(await toastText() === toastRoute, 'the same toast', await toastText());

    console.log('Part 7: "With you" in groups (the worked case: Futuristic skipped)');
    await routeTab();
    await openBar();
    const L1 = await barList();
    check(JSON.stringify(L1.filter((x) => x.startsWith('H:'))) === JSON.stringify(['H:Deliver today', 'H:For tomorrow', 'H:Just with me', 'H:Signed DOs']), 'the four headings, in order', L1);
    const grp = (L, title) => { const i = L.indexOf('H:' + title), rest = L.slice(i + 1); const j = rest.findIndex((x) => !x.startsWith('R:')); return (j < 0 ? rest : rest.slice(0, j)).map((x) => x.slice(2)); };
    check(JSON.stringify(grp(L1, 'Deliver today').slice(0, 2)) === JSON.stringify(['Hydroseal', '(item)']) && grp(L1, 'Deliver today').indexOf('Gear') >= 0, 'Deliver today: Hydroseal and the CL Hardware item (-> Carrier, open), Gear (-> Yew Works, open)', grp(L1, 'Deliver today'));
    check(JSON.stringify(grp(L1, 'For tomorrow')) === JSON.stringify(['3 invoice do, to sign only']), 'For tomorrow: "3 invoice do, to sign only" (Futuristic skipped)', grp(L1, 'For tomorrow'));
    check(JSON.stringify(grp(L1, 'Just with me')) === JSON.stringify(['Collect belt sample']), 'Just with me: "Collect belt sample"');
    const sdo1 = grp(L1, 'Signed DOs'), tm = ' · \\d{1,2}:\\d\\d [ap]m$';
    check(sdo1.length === 2 && new RegExp('^Signed DO: Kumpulan Jebco \\(M\\)' + tm).test(sdo1[0]) && new RegExp('^Signed DO: Eastern Press' + tm).test(sdo1[1]), 'Signed DOs: both ("Signed DO: <customer> · <time>", item 52)', sdo1);
    check(await ev('document.querySelector("#onBoardList .ob-group").tagName') === 'DIV' && /^With you: 7 items/.test(await ev('document.getElementById("onBoardToggle").textContent')), 'headings are not buttons; the bar label is as before');
    await ev('(async () => { const j = { id: "JB", pickups: [], inHandItem: "Ball", deliveryPlaceId: "pCL", notes: "", urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: "pending", doneAt: null, createdAt: new Date().toISOString() }; WaypointDebug.S.jobs.push(j); await WPStore.set("jobs", "JB", j); WaypointDebug.render(); return true; })()');
    await openBar();
    check(grp(await barList(), 'For tomorrow').indexOf('Ball') >= 0, 'Ball (in hand -> CL Hardware, added after PLAN) = For tomorrow');
    await planTab();
    await click('#planBtn');
    await waitFor('WaypointDebug.S.tab === "route" && !WaypointDebug.S.busy && ' + planStop('pCL') + ' && document.querySelector(".timeline")', 'a PLAN puts CL Hardware on the route', 15000);
    await openBar();
    const L2 = await barList();
    check(grp(L2, 'Deliver today').indexOf('Ball') >= 0 && grp(L2, 'For tomorrow').indexOf('Ball') < 0 && await ev(planStop('pF') + '.status') === 'skipped', 'after that PLAN Ball moves to Deliver today (Futuristic stays skipped)', L2);

    console.log('End day: the chip goes, every job item For tomorrow');
    await click('#routeEndDay');
    await waitFor('document.getElementById("closeDay")', 'the summary');
    await click('#closeDay');
    await waitFor('document.getElementById("reopenDay")', 'the day closed');
    await ev('document.querySelector(".backdrop").click(), true');
    await planTab();
    check(!(await ev('!!(' + jobCardOf('3 invoice do') + ').querySelector(".skipped-today")')), 'after End day: no "Skipped today" chip');
    await openBar();
    const L3 = await barList();
    check(L3.filter((x) => x.startsWith('H:')).indexOf('H:Deliver today') < 0 && grp(L3, 'For tomorrow').indexOf('Hydroseal') >= 0, 'day closed today: the job items are For tomorrow', L3);
    check(!page.logs.some((l) => /EXCEPTION/.test(l)), 'no page exceptions (world A)', page.logs);

    // ======================= World B =======================
    console.log('World B (30 Nov 2026 16:42 MYT): Carrier International, Part 8 end to end');
    await send('Page.navigate', { url: 'about:blank' });
    await send('Storage.clearDataForOrigin', { origin: base, storageTypes: 'all' });
    await send('Page.navigate', { url: base + '/__blank?w=b' });
    await waitFor('document.readyState === "complete"', 'the blank page');
    await ev('sessionStorage.clear(); localStorage.clear(); true');
    await send('Page.navigate', { url: urlB });
    await waitFor('document.querySelector("#planBtn") && window.WaypointDebug && WaypointDebug.S', 'the Plan tab (B)');
    check(await ev('new Date().toISOString()') === '2026-11-30T08:42:00.000Z', 'clock pinned to 16:42');
    await click('#planBtn');
    await waitFor('WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && document.querySelectorAll(".timeline .card.stop").length === 1', 'the plan (B)');
    check(await tapPrimary('Carrier International') === 'REACHED', 'Carrier: REACHED');
    await advance(60000);
    check(await tapPrimary('Carrier International') === '📷 PROOF', 'Carrier: PROOF');
    await waitFor('document.getElementById("proofNoPhoto")', 'the proof sheet');
    await click('#proofNoPhoto');
    await ev('document.querySelector("#proofReasons .proof-reason").click(), true');
    await waitFor(planStop('pC') + '.status === "done"', 'DONE at Carrier (No photo)', 15000);
    await sleep(800);
    check(await ev(planStop('pC') + '.doneAt.slice(11, 16)') === '08:43', 'done at 16:43');
    check(!(await has('#reorderChecked')), 'Part 4: no "Order checked" line (no stop left: the re-check did not run)');
    const bar = await ev('(document.getElementById("onBoardToggle") || {}).textContent || null');
    check(/^With you: 0 items/.test(bar || ''), 'Part 8b: the bar renders with no items but a candidate: "With you: 0 items"', bar);
    await openBar();
    check(await ev('(() => { const l = document.getElementById("onBoardList"); return l.lastElementChild.id === "takeBackBtn" && l.lastElementChild.textContent === "Took back an item"; })()'), 'the last row is the button "Took back an item"');
    const sheetRows = async () => { await click('#takeBackBtn'); await waitFor('document.getElementById("takeBackSheet")', 'the take-back sheet'); return ev('({ title: document.querySelector("#takeBackSheet h3").textContent, rows: [...document.querySelectorAll("#takeBackSheet .takeback-row")].map((b) => b.textContent), heads: [...document.querySelectorAll("#takeBackSheet .ob-group")].map((b) => b.textContent) })'); };
    const s1 = await sheetRows();
    check(s1.title === 'Took back an item' && JSON.stringify(s1.rows) === JSON.stringify(['Hydroseal — Carrier International 4:43 pm', '(item) — Carrier International 4:43 pm']) && JSON.stringify(s1.heads) === '["Carrier International"]', 'the sheet: grouped by place, "Hydroseal — Carrier International 16:43", "(item) — Carrier International 16:43"', s1);
    const tapRow = (i) => ev('document.querySelectorAll("#takeBackSheet .takeback-row")[' + i + '].click(), true');
    await advance(2 * 60000);
    await tapRow(1);
    await waitFor('!document.getElementById("takeBackSheet") && WaypointDebug.S.loose.some((x) => x.id === "takeback_J2_0")', 'one tap applies it and closes the sheet');
    check(/^Took back: \(item\) · Undo$/.test(await toastText() || ''), 'toast "Took back: (item)" with Undo', await toastText());
    const lb = await ev('(() => { const x = WaypointDebug.S.loose.find((y) => y.id === "takeback_J2_0"); const d = WaypointDebug.S.days["2026-11-30"]; return { x, ev: d.events.filter((e) => e.type === "takeback").map((e) => ({ jobId: e.jobId, item: e.item, place: e.place })), stop: ' + planStop('pC') + '.status, job: WaypointDebug.S.jobs.find((j) => j.id === "J2").status }; })()');
    check(lb.x && lb.x.status === 'with-me' && lb.x.collectedFrom === 'CL Hardware' && lb.x.takenBack.jobId === 'J2' && lb.x.takenBack.place === 'Carrier International' && lb.x.takenBack.at === '2026-11-30T08:43:00.000Z' && lb.x.collectedAt === '2026-11-30T08:45:00.000Z', 'the loose item takeback_J2_0 (collected at CL Hardware, takenBack at the DONE)', lb.x);
    check(JSON.stringify(lb.ev) === JSON.stringify([{ jobId: 'J2', item: '', place: 'Carrier International' }]) && lb.stop === 'done' && lb.job === 'done', 'a takeback day event; the stop and the job stay done', lb);
    await openBar();
    const wy = await ev('(() => { const L = [...document.querySelectorAll("#onBoardList > *")]; const i = L.findIndex((e) => e.textContent === "Just with me"); const r = L[i + 1]; return { label: document.getElementById("onBoardToggle").textContent, name: r && r.querySelector(".ob-name").textContent, sub: r && r.querySelector(".ob-sub").textContent, btns: r ? [...r.querySelectorAll("button")].map((b) => b.textContent) : [] }; })()');
    check(/^With you: 1 item/.test(wy.label) && wy.name === '(item)' && wy.sub === 'not accepted at Carrier International · today 4:43 pm' && wy.btns.join() === 'Dropped off,Deliver to…', 'With you, under Just with me: "(item)" / "not accepted at Carrier International · today 16:43", Dropped off + Deliver to…', wy);
    const s2 = await sheetRows();
    check(JSON.stringify(s2.rows) === JSON.stringify(['Hydroseal — Carrier International 4:43 pm']), 'the sheet now lists only Hydroseal', s2.rows);
    await ev('document.querySelector("#takeBackSheet").parentElement.click(), true');
    console.log('  Undo from the toast: all of it reversed');
    await ev('document.querySelector("#toast .toast-undo").click(), true');
    await waitFor('!WaypointDebug.S.loose.some((x) => x.id === "takeback_J2_0")', 'the Undo');
    check(await ev('!WaypointDebug.S.days["2026-11-30"].events.some((e) => e.type === "takeback")'), 'the day event is removed');
    const s3 = await sheetRows();
    check(s3.rows.length === 2, 'both rows listed again', s3.rows);
    await tapRow(1);
    await waitFor('WaypointDebug.S.loose.some((x) => x.id === "takeback_J2_0")', 'applied again');
    console.log('  the summary and the CSV');
    await click('#routeEndDay');
    await waitFor('document.getElementById("closeDay") && document.getElementById("sumLines")', 'the summary (B)');
    const smt = await ev('(document.getElementById("sumText") || {}).textContent || ""');
    const blk = (h) => smt.split('\n\n').find((b) => b.split('\n')[0] === h) || '';
    check(blk('Delivered') === 'Delivered\n• Hydroseal → Carrier International', 'Delivered one line fewer: only Hydroseal (block F summary lines)', smt);
    check(blk('Not accepted') === 'Not accepted\n• item from CL Hardware → Carrier International', 'the line "• item from CL Hardware → Carrier International" under Not accepted (on screen)', smt);
    check(blk('Still with me').split('\n').indexOf('• item from CL Hardware') > 0, 'the item is listed under Still with me as "• item from CL Hardware"', smt);
    await ev('document.querySelector(".backdrop").click(), true');
    const csv = await ev('(() => { const S = WaypointDebug.S; return DayLog.toCSV(DayLog.summarise(S.days["2026-11-30"], S.jobs, S.places)).trim().split("\\r\\n"); })()');
    const r1 = csv.find((l) => l.indexOf(',Hydroseal,') >= 0), r2 = csv.find((l) => l.indexOf(',(item),') >= 0);
    check(r2 && /,16:43,not accepted,/.test(r2), 'CSV row of J2: status "not accepted", done time 16:43', r2);
    check(r1 && /,16:43,done,/.test(r1) && /no photo: /.test(r1), 'CSV row of J1 unchanged (done 16:43, its proof cell)', r1);
    console.log('  Part 8e: Undo of the DONE removes the take-back');
    await routeTab();
    await ev('(' + cardOf('Carrier International') + ').querySelector("button.undo[aria-label=\\"Undo done\\"]").click(), true');
    await waitFor('!' + planStop('pC') + '.status', 'Undo DONE at Carrier');
    await sleep(300);
    const u = await ev('({ loose: WaypointDebug.S.loose.map((x) => x.id), ev: WaypointDebug.S.days["2026-11-30"].events.filter((e) => e.type === "takeback").length, j2: WaypointDebug.S.jobs.find((j) => j.id === "J2").status })');
    check(u.loose.indexOf('takeback_J2_0') < 0 && u.ev === 0 && u.j2 === 'pending', 'the take-back item and its event are gone; the job tracks the item again', u);
    await openBar();
    const L4 = await barList();
    check(grp(L4, 'Deliver today').join() === 'Hydroseal,(item)' && L4.indexOf('B:takeBackBtn:Took back an item') < 0, 'With you: both items back under Deliver today; no take-back button', L4);
    check(!page.logs.some((l) => /EXCEPTION/.test(l)), 'no page exceptions (world B)', page.logs);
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

#!/usr/bin/env node
/* Mocked browser smoke for block K: PLAN accuracy and reuse (no screenshots, no network, no real keys).
 *   node tools/smoke-blockk.js
 * Serves the app from this repo on a free local port and drives a headless Chrome / Edge over the DevTools protocol at 384 px with
 * MOBILE emulation (touch on). The clock is PINNED (3 Dec 2026 10:00 MYT, moved only by the smoke; timers of exactly 3,000 ms run on
 * a FAKE timer driven by that clock, as smoke-block31 does). TomTom (answers by saved place pair, every request logged with its
 * departAt and the pinned time), geolocation (at the Office), the clipboard and navigator.share are mocked; no service worker.
 * The learned memory is set after each load so the PLAN's table differs from today's answers:
 *   Office -> S1 -> S2 -> S3 -> S4 -> S5 -> S6 -> Home. #1 = S1..S6 (learned 130 min of driving, today 140); #2 swaps S3 / S4
 *   (learned 133, today 125: its three own legs 18 / 18 / 19 min); every other pair 200 min. 10 min dwell each.
 * World 1: PLAN -> the runner-up wins: toast "Faster order found — 15 min sooner today", the Route cards (by data-i) in #2's order;
 *   the toast and the "Travel times: …" banner still shown at 2,999 ms, hidden at 3,000 ms.
 * World 2: the same PLAN, #2's own legs 60 min today -> no toast, #1's order.
 * World 3: PLAN, End day, PLAN -> Plan for tomorrow with #2 faster: "Faster order found — 15 min sooner tomorrow".
 * World 4: PLAN; +6 min, PLAN again: the banner number = the requests the mock saw for that PLAN, and every leg it fetched had no
 *   answer fetched 10 min ago or less at a departure within 10 min; +11 min, PLAN: those legs are fetched again.
 * World 5: 3 stops (a live table): the log shows the check legs at their planned departures (not all "now"), the first leg once.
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

const PIN = Date.UTC(2026, 11, 3, 2, 0, 0); // 3 Dec 2026 10:00 MYT
const MIN = 60000;
const HOME = { id: 'home', name: 'Home (Bloomsvale)', address: 'Bloomsvale', lat: 3.076, lng: 101.661, type: 'home', dwellMin: 0, closedWindows: [] };
const place = (id, name, lat, lng) => ({ id, name, address: name + ' St', lat, lng, type: 'other', dwellMin: 10, closedWindows: [] });
const job = (id, o) => Object.assign({ id, pickups: [], inHandItem: '', deliveryPlaceId: null, notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null }, o);
const STOPS = ['s1', 's2', 's3', 's4', 's5', 's6'];
const NAMES = { s1: 'Alpha Works', s2: 'Bravo Trading', s3: 'Charlie Press', s4: 'Delta Supply', s5: 'Echo Metals', s6: 'Foxtrot Parts' };
function seedFor(stops) {
  const seed = {
    'waypoint:settings:main': { googleKey: '', tomtomKey: 'test-tomtom', seeded: true, defaultLang: 'ms', nav: 'waze', driverName: 'Calvin', autoReach: false, keepScreenOn: false, lunchBreakOn: false, afterStop: 'off', homePlaceId: 'home' },
    'waypoint:places:home': HOME,
    'waypoint:places:office': Object.assign(place('office', 'Office', 3.10, 101.60), { type: 'office', dwellMin: 0 }),
  };
  STOPS.forEach((id, n) => { seed['waypoint:places:' + id] = place(id, NAMES[id], 3.11 + n * 0.012, 101.62 + (n % 2) * 0.03); });
  stops.forEach((id, n) => { seed['waypoint:jobs:j' + id] = job('j' + id, { inHandItem: 'Box ' + (n + 1), deliveryPlaceId: id, createdAt: '2026-12-03T01:00:0' + n + '.000Z' }); });
  return seed;
}
const OFFICE = { lat: 3.10, lng: 101.60 };
// learned (the table) and today's minutes (the mock) per pair; every other pair 200 min
const LEARNED = { 'office>s1': 20, 's1>s2': 15, 's5>s6': 15, 's6>home': 20, 's2>s3': 20, 's3>s4': 20, 's4>s5': 20, 's2>s4': 21, 's4>s3': 21, 's3>s5': 21 };
const TODAY_WIN = { 'office>s1': 20, 's1>s2': 15, 's5>s6': 15, 's6>home': 20, 's2>s3': 23, 's3>s4': 23, 's4>s5': 24, 's2>s4': 18, 's4>s3': 18, 's3>s5': 19 };
const TODAY_KEEP = Object.assign({}, TODAY_WIN, { 's2>s4': 60, 's4>s3': 60, 's3>s5': 60 });
const ORDER1 = 's1,s2,s3,s4,s5,s6', ORDER2 = 's1,s2,s4,s3,s5,s6';
function memory() {
  const nodes = ['office'].concat(STOPS, ['home']), pairs = {};
  nodes.forEach((a) => nodes.forEach((b) => {
    if (a === b || a === 'home' || b === 'office') return;
    pairs[a + '>' + b + '@day'] = [{ s: (LEARNED[a + '>' + b] || 200) * 60, m: 10000, at: PIN - 86400e3, d: '2026-12-02' }];
  }));
  return { v: 1, pairs };
}

const INIT = `(() => {
  const RealDate = Date;
  if (location.protocol !== 'http:') return;
  const PIN = ${PIN};
  const st = sessionStorage.getItem('__off');
  window.__off = st != null ? Number(st) : 0;
  window.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(PIN + window.__off); else super(...a); }
    static now() { return PIN + window.__off; }
  };
  // the FAKE timer: setTimeout(fn, 3000) waits for the pinned clock (window.__advance), every other delay is real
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
  window.__gps = { lat: ${OFFICE.lat}, lng: ${OFFICE.lng}, accuracy: 15 };
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
    getCurrentPosition(ok) { realST(() => ok({ coords: { latitude: window.__gps.lat, longitude: window.__gps.lng, accuracy: window.__gps.accuracy, speed: 0 }, timestamp: Date.now() }), 0); },
    watchPosition() { return 1; }, clearWatch() {},
  } });
  try { navigator.permissions.query = async () => ({ state: 'granted', addEventListener() {} }); } catch (e) { /* ignore */ }
  window.open = () => null;
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } });
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => false });
  Object.defineProperty(navigator, 'share', { configurable: true, value: () => Promise.resolve() });
  // banner texts as they appear (the Travel-times banner closes itself)
  window.__banners = [];
  window.addEventListener('DOMContentLoaded', () => { const b = document.getElementById('banner'); if (!b) return; new MutationObserver(() => { if (!b.hidden && b.textContent) window.__banners.push(b.textContent); }).observe(b, { childList: true, subtree: true, characterData: true, attributes: true }); });
  const km = (a, b) => { const r = Math.PI / 180, dl = (b.lat - a.lat) * r, dg = (b.lng - a.lng) * r;
    const x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dg / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
  const realFetch = window.fetch.bind(window);
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  // today's answers: window.__today = {"a>b": minutes} (saved place ids); a pair not in it: 200 min, or by distance when __byKm
  window.__rt = []; window.__today = {}; window.__byKm = false; window.__lastTT = 0; window.__other = 0;
  const idOf = (lat, lng) => { const P = (window.WaypointDebug && WaypointDebug.S.places) || {}; const p = Object.values(P).find((x) => Math.abs(x.lat - lat) < 1e-5 && Math.abs(x.lng - lng) < 1e-5); return p ? p.id : lat.toFixed(5) + ',' + lng.toFixed(5); };
  window.fetch = async (url, init) => {
    url = String(url && url.url || url);
    if (url.includes('api.tomtom.com/routing/1/calculateRoute/')) {
      window.__lastTT = performance.now();
      const q = url.split('/calculateRoute/')[1].split('/')[0].split(/[,:]/).map(Number);
      const a = idOf(q[0], q[1]), b = idOf(q[2], q[3]), dep = decodeURIComponent((/[?&]departAt=([^&]+)/.exec(url) || [])[1] || 'now');
      window.__rt.push({ a, b, dep, at: Date.now() });
      const k = km({ lat: q[0], lng: q[1] }, { lat: q[2], lng: q[3] });
      const m = window.__today[a + '>' + b];
      const s = m != null ? m * 60 : window.__byKm ? Math.round(k * 1.3 / 40 * 3600) + 60 : 200 * 60;
      return json({ routes: [{ summary: { travelTimeInSeconds: s, lengthInMeters: Math.round(k * 1300) } }] }); // no typical time: nothing new is learned
    }
    if (url.includes('api.tomtom.com') || url.includes('googleapis.com')) { window.__other++; return new Response('{}', { status: 500 }); }
    return realFetch(url, init);
  };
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

// the reuse rule as the log shows it: a request is fine when no earlier request of the same pair was sent 10 min ago or less
// for a departure within 10 min ("now" = the time it was sent)
const depMs = (e) => (e.dep === 'now' ? e.at : Date.parse(e.dep));
const coveredBy = (e, earlier) => earlier.some((p) => p.a === e.a && p.b === e.b && p.at >= e.at - 10 * MIN && Math.abs(depMs(p) - depMs(e)) <= 10 * MIN);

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
    const advance = (ms) => ev('window.__advance(' + ms + ')');
    const tab = async (name) => { await click('#tabs button[data-tab="' + name + '"]'); await sleep(200); };
    // after a PLAN or a jump of the pinned clock: wait for the 300 ms request queue to go quiet
    const ttQuiet = () => waitFor('!WaypointDebug.S.busy && !WaypointDebug.S.loc.busy && !WaypointDebug.S.tt.planSess && Providers.getLimiter().queued() === 0 && performance.now() - (window.__lastTT || 0) > 1500', 'the TomTom queue to go quiet', 30000);
    // a REAL touch on an element (CDP touchStart + touchEnd at its centre)
    const touch = async (sel) => {
      const c = await ev('(() => { const e = document.querySelector(' + JSON.stringify(sel) + '); if (!e) throw new Error("no " + ' + JSON.stringify(sel) + '); e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()');
      await sleep(150);
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: c.x, y: c.y }] });
      await sleep(60);
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(150);
    };
    const toastShown = () => ev('(() => { const t = document.getElementById("toast"); return t && !t.hidden ? t.textContent : null; })()');
    const bannerShown = () => ev('(() => { const b = document.getElementById("banner"); return b && !b.hidden && b.firstChild ? b.firstChild.textContent : null; })()');
    const lastTTBanner = () => ev('window.__banners.filter((b) => /^Travel times/.test(b)).slice(-1)[0] || ""');
    const bannerNum = async () => { const m = /— (\d+) requests? /.exec(await lastTTBanner()); return m ? Number(m[1]) : null; };
    const log = () => ev('window.__rt');
    const stopsX = 'WaypointDebug.S.plan.result.plans[0].stops';
    const order = () => ev(stopsX + '.map((s) => s.placeId).join()');
    // the Route cards by data-i (plan index): the card at index i carries the name of the plan's stop i
    const cardsByIndex = () => ev('(() => { const st = ' + stopsX + '; return st.map((s, i) => { const c = document.querySelector(".timeline .card.stop[data-i=\\"" + i + "\\"]"); return c ? (c.querySelector(".title") || c).textContent.indexOf(WaypointDebug.S.places[s.placeId].name) >= 0 : false; }); })()');
    const loadWorld = async (stops, today, mem, off) => {
      await send('Page.navigate', { url: base + '/__blank' });
      await sleep(300);
      await ev('(() => { localStorage.clear(); sessionStorage.setItem("__off", "' + (off || 0) + '"); const w = ' + JSON.stringify(seedFor(stops)) + '; Object.keys(w).forEach((k) => localStorage.setItem(k, JSON.stringify(w[k]))); return true; })()');
      await send('Page.navigate', { url: base + '/index.html' });
      await waitFor('window.WaypointDebug && WaypointDebug.S && WaypointDebug.S.jobs.length === ' + stops.length + ' && document.querySelector("#planBtn")', 'the ' + stops.length + '-stop world');
      await sleep(400); // the load's own migrations settle
      await ev('(() => { WaypointDebug.S.mem = ' + JSON.stringify(mem) + '; window.__today = ' + JSON.stringify(today) + '; WaypointDebug.S.startSel = "gps"; WaypointDebug.S.endSel = "home"; const t = document.getElementById("toast"); t.hidden = true; t.textContent = ""; window.__banners = []; return true; })()');
    };
    const plan = async (what) => {
      await tab('plan');
      await waitFor('document.querySelector("#planBtn") && !WaypointDebug.S.busy', 'the Plan tab');
      await touch('#planBtn');
      await waitFor('!WaypointDebug.S.busy && WaypointDebug.S.tab === "route"', what, 60000);
      await ttQuiet();
    };

    // ======================= World 1 =======================
    console.log('World 1 (3 Dec 2026 10:00 MYT, from the Office): the runner-up is 15 min faster today');
    await loadWorld(STOPS, TODAY_WIN, memory());
    check(await ev('new Date().toISOString()') === '2026-12-03T02:00:00.000Z', 'clock pinned (10:00 MYT)');
    await plan('the PLAN (world 1)');
    const lr1 = await ev('WaypointDebug.lastRouted');
    check(lr1 && lr1.runnerUp && lr1.runnerUp.switched && lr1.runnerUp.saveSec === 900 && lr1.solves === 1, 'the runner-up won: saveSec 900 (#1 ends 10:00 + 140 + 60 = 1:20 pm, #2 10:00 + 125 + 60 = 1:05 pm), no re-solve', lr1);
    const N1 = Math.max(1, Math.round(lr1.runnerUp.saveSec / 60));
    check(N1 === 15 && await toastShown() === 'Faster order found — ' + N1 + ' min sooner today', 'the toast reads exactly "Faster order found — 15 min sooner today"', await toastShown());
    check(await order() === ORDER2, 'the plan is #2: ' + ORDER2, await order());
    const cards1 = await cardsByIndex();
    check(cards1.length === 6 && cards1.every(Boolean), 'the Route cards by data-i follow #2\'s order (Delta Supply at index 2, Charlie Press at 3)', cards1);
    const end1 = await ev(stopsX + '.length && WaypointDebug.S.plan.result.plans[0].endArrival');
    check(end1 === PIN + (125 + 60) * MIN, 'the end arrival is #2\'s: 1:05 pm', new Date(end1).toISOString());
    const rt1 = await log();
    check(rt1.length === 10 && await bannerNum() === 10 && rt1.filter((e) => e.dep === 'now').length === 1, 'requests: table 0 (learned) + check 7 + runner-up 3 = 10 = the mock\'s log = the banner number', { log: rt1.length, banner: await bannerNum(), split: lr1 });
    console.log('  the toast and the banner close themselves at 3,000 ms (fake timer on the pinned clock)');
    check(/^Travel times: TomTom Routing — 10 requests \(route checked\)\.$/.test(await bannerShown() || ''), 't=0: the banner "Travel times: TomTom Routing — 10 requests (route checked)."', await bannerShown());
    await advance(2999);
    check(await toastShown() === 'Faster order found — 15 min sooner today', 'the toast is still shown at 2,999 ms');
    check(/^Travel times: TomTom Routing — 10 requests/.test(await bannerShown() || ''), 'the banner is still shown at 2,999 ms');
    await advance(1);
    check(await toastShown() === null, 'the toast is hidden at 3,000 ms', await toastShown());
    check(await bannerShown() === null, 'the banner is hidden at 3,000 ms after its last change', await bannerShown());

    // ======================= World 2 =======================
    console.log('World 2: the same PLAN, the runner-up 105 min slower today -> #1 kept, no toast');
    await loadWorld(STOPS, TODAY_KEEP, memory());
    await plan('the PLAN (world 2)');
    const lr2 = await ev('WaypointDebug.lastRouted');
    check(lr2.runnerUp.checked && !lr2.runnerUp.switched && lr2.runnerUp.requests === 3, 'the runner-up checked (3 requests), not faster', lr2.runnerUp);
    check(await toastShown() === null && !(await ev('window.__banners.concat([document.getElementById("toast").textContent]).some((t) => /Faster order/.test(t))')), 'no toast', await toastShown());
    check(await order() === ORDER1 && (await cardsByIndex()).every(Boolean), 'the order is unchanged: ' + ORDER1, await order());

    // ======================= World 3 =======================
    console.log('World 3: End day, PLAN -> Plan for tomorrow (09:00, from the Office) with #2 faster');
    await loadWorld(STOPS, TODAY_WIN, memory());
    await plan('the PLAN (world 3, today)');
    await tab('route');
    await click('#routeEndDay');
    await waitFor('document.getElementById("closeDay")', 'the End day summary');
    await click('#closeDay');
    await sleep(500);
    await ev('document.querySelectorAll(".backdrop").forEach((b) => b.remove()), true');
    await ev('(() => { WaypointDebug.S.startSel = "office"; const t = document.getElementById("toast"); t.hidden = true; t.textContent = ""; return true; })()');
    await plan('Plan for tomorrow');
    check(await ev('!!WaypointDebug.S.preview && !!document.getElementById("previewLine")'), 'PLAN after End day: Plan for tomorrow');
    const lr3 = await ev('WaypointDebug.lastRouted');
    check(lr3.runnerUp.switched && lr3.runnerUp.saveSec === 900, 'tomorrow\'s runner-up won by 900 s', lr3.runnerUp);
    check(await toastShown() === 'Faster order found — 15 min sooner tomorrow', 'the toast reads exactly "Faster order found — 15 min sooner tomorrow"', await toastShown());
    check(await ev('WaypointDebug.S.preview.plan.stops.map((s) => s.placeId).join()') === ORDER2, 'the preview is in #2\'s order', await ev('WaypointDebug.S.preview.plan.stops.map((s) => s.placeId).join()'));
    const rt3 = (await log()).filter((e) => e.dep !== 'now' && e.dep.startsWith('2026-12-04'));
    check(rt3.length === 10, 'the preview\'s check (7) and runner-up (3) legs depart tomorrow (none reused from today\'s answers)', rt3.length);

    // ======================= World 4 =======================
    console.log('World 4: PLAN, +6 min PLAN again (answers reused), +11 min PLAN (fetched again)');
    await loadWorld(STOPS, TODAY_WIN, memory());
    await plan('PLAN 1 (10:00)');
    const a1 = await log();
    check(a1.length === 10 && await bannerNum() === 10, 'PLAN 1: 10 requests (check 7 + runner-up 3), banner 10', { log: a1.length, banner: await bannerNum() });
    await advance(6 * MIN);
    await ttQuiet();
    await ev('window.__banners = []; true');
    await plan('PLAN 2 (10:06)');
    const a2all = await log(), a2 = a2all.slice(a1.length), lr4 = await ev('WaypointDebug.lastRouted');
    check(await bannerNum() === a2.length, 'PLAN 2: the banner number (' + await bannerNum() + ') = the requests the mock saw for it (' + a2.length + ')', { banner: await bannerNum(), log: a2.length });
    check(a2.every((e, n) => !coveredBy(e, a2all.slice(0, a1.length + n))), 'every leg PLAN 2 fetched had no answer fetched 10 min ago or less at a departure within 10 min', a2);
    check(a2.length === 0 && lr4.reused === lr4.check + lr4.runnerUp.requests, 'PLAN 2 six minutes later: all ' + lr4.reused + ' legs (check 7 + runner-up 3) answered from the last 10 min, 0 requests', lr4);
    await advance(11 * MIN);
    await ttQuiet();
    await ev('window.__banners = []; true');
    await plan('PLAN 3 (10:17)');
    const a3all = await log(), a3 = a3all.slice(a2all.length);
    check(await bannerNum() === a3.length && a3.length === 10, 'PLAN 3, 17 min after the answers: 10 requests again = the banner number', { banner: await bannerNum(), log: a3.length });
    const pairs1 = new Set(a1.map((e) => e.a + '>' + e.b)), pairs3 = new Set(a3.map((e) => e.a + '>' + e.b));
    check([...pairs1].every((k) => pairs3.has(k)) && a3.every((e, n) => !coveredBy(e, a3all.slice(0, a2all.length + n))), 'the legs reused by PLAN 2 are fetched again (none of them answered in the last 10 min)', { pairs1: [...pairs1], pairs3: [...pairs3] });

    // ======================= World 5 =======================
    console.log('World 5: a 3-stop day (a live table) is checked at its planned departures');
    await loadWorld(['s1', 's2', 's3'], {}, { v: 1, pairs: {} });
    await ev('window.__byKm = true; true');
    await plan('the 3-stop PLAN');
    const a5 = await log(), lr5 = await ev('WaypointDebug.lastRouted'), ord5 = (await order()).split(',');
    const now5 = a5.filter((e) => e.dep === 'now'), later5 = a5.filter((e) => e.dep !== 'now');
    check(now5.length === 12 && new Set(now5.map((e) => e.a + '>' + e.b)).size === 12, 'the live table: 12 pairs, each once, departing now', now5.length);
    const legs5 = ['office'].concat(ord5).map((p, n, a) => (n ? a[n - 1] + '>' + p : null)).filter(Boolean).concat([ord5[ord5.length - 1] + '>home']);
    const chk5 = later5.slice(0, 3);
    check(chk5.map((e) => e.a + '>' + e.b).join() === legs5.slice(1).join() && chk5.every((e, n) => Date.parse(e.dep) > PIN && (n === 0 || Date.parse(e.dep) > Date.parse(chk5[n - 1].dep))), 'the check pass: legs 2-4 at their planned departures (' + chk5.map((e) => e.dep.slice(11, 16)).join(', ') + '), not all at 10:00', chk5);
    check(a5.filter((e) => e.a + '>' + e.b === legs5[0]).length === 1 && lr5.check === 4 && lr5.checks === 1, 'the first leg (' + legs5[0] + ', now) is fetched once: the check\'s own request is answered by the PLAN\'s memo', { first: a5.filter((e) => e.a + '>' + e.b === legs5[0]), split: lr5 });
    check(await bannerNum() === a5.length && lr5.table + lr5.check + lr5.runnerUp.requests - lr5.reused === a5.length, 'banner = the mock\'s log (' + a5.length + ') = table ' + lr5.table + ' + check ' + lr5.check + ' + runner-up ' + lr5.runnerUp.requests + ' - ' + lr5.reused + ' from memory', lr5);
    check(/^Travel times: TomTom Routing — \d+ requests \(live\)\.(OK)?$/.test(await lastTTBanner()), 'the banner keeps its "(live)" wording', await lastTTBanner());

    check(await ev('window.__other') === 0, 'no other network calls left the page');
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

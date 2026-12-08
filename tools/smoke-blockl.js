#!/usr/bin/env node
/* Mocked browser smoke for block L (no screenshots, no network, no real keys).
 *   node tools/smoke-blockl.js
 * Serves the app from this repo on a free local port and drives a headless Chrome / Edge over the DevTools protocol at 384 px with
 * MOBILE emulation (touch on). The clock is PINNED (3 Dec 2026 10:00 MYT, moved only by the smoke; timers of exactly 3,000 ms run on
 * a FAKE timer driven by that clock, as smoke-blockk does). TomTom (answers by saved place pair, or by distance), geolocation, the
 * clipboard and navigator.share are mocked; no service worker. Cards are found by data-i (plan index); every tap that matters is a
 * REAL touch (CDP touchStart / touchEnd).
 * World 1 (item 42): Office -> Carrier, and Office -> Eastern Press collected after Carrier: two "Office" cards (office, office#2),
 *   no After banner; REACHED + DONE on the first, PLAN again: the pending card is still office#2, every card draws, two Office keys
 *   at most. Case 2 (Office -> Carrier, Carrier -> Office): a plan, no "No order satisfies…".
 * World 2 (item 52): two Signed DOs and an invoice under With you: "Signed DO: Eastern Press · 12:37 pm", one button (Handed in);
 *   the Jujin row at most 2 lines; Handed in by touch -> gone, "Handed in · Undo"; Undo -> back; the group text (Copy summary).
 * World 3 (item 50): DETOUR and FIRST on the first item line of "Scalematic Enterprise" (a contact name), none in the title row; the
 *   name not cut, the pills inside the card; the card as tall as without its pills (Roboto and Inter).
 * World 4 (item 51): the smoke-blockk runner-up world: the toast is "Faster order found\n15 min sooner today", two lines.
 * World 5 (item 53): Skip CT Hardware -> Eastern Press skipped on the same tap; Undo skip -> both back; skip, PLAN -> no Eastern
 *   Press. Camozzi done, Autolub skipped, DONE (No photo) at Kumpulan Jebco: Camozzi's item delivered, a pending job for Autolub ->
 *   Kumpulan Jebco; Undo of that DONE -> one job again.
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
const OFFICE = { lat: 3.10, lng: 101.60 };
const place = (id, name, lat, lng, o) => Object.assign({ id, name, address: name + ' St', lat, lng, type: 'other', dwellMin: 10, closedWindows: [] }, o || {});
const job = (id, o) => Object.assign({ id, pickups: [], inHandItem: '', deliveryPlaceId: null, notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null }, o);
const SETTINGS = { googleKey: '', tomtomKey: 'test-tomtom', seeded: true, defaultLang: 'ms', nav: 'waze', driverName: 'Calvin', autoReach: false, keepScreenOn: false, lunchBreakOn: false, afterStop: 'off', homePlaceId: 'home' };
function seedOf(places, jobs, loose) {
  const seed = { 'waypoint:settings:main': SETTINGS, 'waypoint:places:home': HOME };
  places.forEach((p) => { seed['waypoint:places:' + p.id] = p; });
  jobs.forEach((j, n) => { seed['waypoint:jobs:' + j.id] = Object.assign({ createdAt: '2026-12-03T01:00:0' + n + '.000Z' }, j); });
  (loose || []).forEach((x) => { seed['waypoint:loose:' + x.id] = x; });
  return seed;
}
const OFFICE_P = place('office', 'Office', OFFICE.lat, OFFICE.lng, { type: 'office', pinned: true });

// ---------- World 4: smoke-blockk's runner-up world (copied) ----------
const K_STOPS = ['s1', 's2', 's3', 's4', 's5', 's6'];
const K_NAMES = { s1: 'Alpha Works', s2: 'Bravo Trading', s3: 'Charlie Press', s4: 'Delta Supply', s5: 'Echo Metals', s6: 'Foxtrot Parts' };
const K_LEARNED = { 'office>s1': 20, 's1>s2': 15, 's5>s6': 15, 's6>home': 20, 's2>s3': 20, 's3>s4': 20, 's4>s5': 20, 's2>s4': 21, 's4>s3': 21, 's3>s5': 21 };
const K_TODAY = { 'office>s1': 20, 's1>s2': 15, 's5>s6': 15, 's6>home': 20, 's2>s3': 23, 's3>s4': 23, 's4>s5': 24, 's2>s4': 18, 's4>s3': 18, 's3>s5': 19 };
function kMemory() {
  const nodes = ['office'].concat(K_STOPS, ['home']), pairs = {};
  nodes.forEach((a) => nodes.forEach((b) => {
    if (a === b || a === 'home' || b === 'office') return;
    pairs[a + '>' + b + '@day'] = [{ s: (K_LEARNED[a + '>' + b] || 200) * 60, m: 10000, at: PIN - 86400e3, d: '2026-12-02' }];
  }));
  return { v: 1, pairs };
}
const K_SEED = seedOf([Object.assign({}, OFFICE_P, { dwellMin: 0, pinned: false })].concat(K_STOPS.map((id, n) => place(id, K_NAMES[id], 3.11 + n * 0.012, 101.62 + (n % 2) * 0.03))),
  K_STOPS.map((id, n) => job('j' + id, { inHandItem: 'Box ' + (n + 1), deliveryPlaceId: id })));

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
  window.__copied = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied.push(t); } } });
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => false });
  Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
  window.__banners = [];
  window.addEventListener('DOMContentLoaded', () => { const b = document.getElementById('banner'); if (!b) return; new MutationObserver(() => { if (!b.hidden && b.textContent) window.__banners.push(b.textContent); }).observe(b, { childList: true, subtree: true, characterData: true, attributes: true }); });
  const km = (a, b) => { const r = Math.PI / 180, dl = (b.lat - a.lat) * r, dg = (b.lng - a.lng) * r;
    const x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dg / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
  const realFetch = window.fetch.bind(window);
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  // today's answers: window.__today = {"a>b": minutes} (saved place ids); a pair not in it: by distance (__byKm), else 200 min
  window.__rt = []; window.__today = {}; window.__byKm = true; window.__lastTT = 0; window.__other = 0;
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
      return json({ routes: [{ summary: { travelTimeInSeconds: s, lengthInMeters: Math.round(k * 1300) } }] });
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
const sections = (txt) => { const out = {}; String(txt || '').split('\n\n').forEach((b) => { const ls = b.split('\n'); out[ls[0]] = ls.slice(1); }); return out; };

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
  const measured = {};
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
    const ttQuiet = () => waitFor('!WaypointDebug.S.busy && !WaypointDebug.S.loc.busy && !WaypointDebug.S.tt.planSess && Providers.getLimiter().queued() === 0 && performance.now() - (window.__lastTT || 0) > 1500', 'the TomTom queue to go quiet', 30000);
    // a REAL touch on the element an expression gives (CDP touchStart + touchEnd at its centre)
    const touchEl = async (expr, what) => {
      const c = await ev('(() => { const e = (' + expr + '); if (!e) throw new Error("nothing to touch: " + ' + JSON.stringify(what || expr) + '); e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()');
      await sleep(150);
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: c.x, y: c.y }] });
      await sleep(60);
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(150);
    };
    const touch = (sel) => touchEl('document.querySelector(' + JSON.stringify(sel) + ')', sel);
    const toastShown = () => ev('(() => { const t = document.getElementById("toast"); return t && !t.hidden ? t.textContent : null; })()');
    const bannerShown = () => ev('(() => { const b = document.getElementById("banner"); return b && !b.hidden ? b.textContent : null; })()');
    const stopsX = 'WaypointDebug.S.plan.result.plans[0].stops';
    const planStop = (pid) => stopsX + '.find((s) => s.placeId === ' + JSON.stringify(pid) + ')';
    const idxOf = (pid) => ev(stopsX + '.findIndex((s) => s.placeId === ' + JSON.stringify(pid) + ')');
    const cardExpr = async (pid) => 'document.querySelector(".timeline .card.stop[data-i=\\"' + (await idxOf(pid)) + '\\"]")'; // by data-i, never by position
    const btnOf = async (pid, text) => '[...(' + (await cardExpr(pid)) + ').querySelectorAll(".stop-btns button")].find((b) => b.textContent === ' + JSON.stringify(text) + ')';
    const primaryOf = async (pid) => '(' + (await cardExpr(pid)) + ').querySelector(".stop-btns button.ok")';
    const primaryText = async (pid) => ev('((' + (await primaryOf(pid)) + ') || {}).textContent');
    const loadWorld = async (seed, o) => {
      o = o || {};
      await send('Page.navigate', { url: base + '/__blank' });
      await sleep(300);
      await ev('(() => { localStorage.clear(); sessionStorage.setItem("__off", "' + (o.off || 0) + '"); const w = ' + JSON.stringify(seed) + '; Object.keys(w).forEach((k) => localStorage.setItem(k, JSON.stringify(w[k]))); return true; })()');
      await send('Page.navigate', { url: base + '/index.html' });
      const nj = Object.keys(seed).filter((k) => k.startsWith('waypoint:jobs:')).length;
      await waitFor('window.WaypointDebug && WaypointDebug.S && WaypointDebug.S.jobs.length === ' + nj + ' && document.querySelector("#planBtn")', 'the world (' + nj + ' jobs)');
      await sleep(400); // the load's own migrations settle
      await ev('(() => { ' + (o.mem ? 'WaypointDebug.S.mem = ' + JSON.stringify(o.mem) + ';' : '') + ' window.__today = ' + JSON.stringify(o.today || {}) + '; window.__byKm = ' + (o.byKm === false ? 'false' : 'true') + '; WaypointDebug.S.startSel = "' + (o.start || 'gps') + '"; WaypointDebug.S.endSel = "home"; const t = document.getElementById("toast"); t.hidden = true; t.textContent = ""; window.__banners = []; return true; })()');
    };
    const plan = async (what) => {
      await tab('plan');
      await waitFor('document.querySelector("#planBtn") && !WaypointDebug.S.busy', 'the Plan tab');
      await touch('#planBtn');
      await waitFor('!WaypointDebug.S.busy && WaypointDebug.S.tab === "route"', what, 60000);
      await ttQuiet();
    };
    const reach = async (pid, what) => {
      await ttQuiet();
      check(await primaryText(pid) === 'REACHED', what + ': REACHED', await primaryText(pid));
      await touchEl(await primaryOf(pid), what + ' REACHED');
      await waitFor(planStop(pid) + '.reachedAt != null', what + ' reached');
      await advance(3 * MIN);
    };
    const reachDone = async (pid, what) => {
      await reach(pid, what);
      await ttQuiet();
      check(await primaryText(pid) === '✓ DONE', what + ': ✓ DONE', await primaryText(pid));
      await touchEl(await primaryOf(pid), what + ' DONE');
      await waitFor(planStop(pid) + '.status === "done"', what + ' done');
      await ttQuiet();
    };
    const reachCollect = async (pid, what) => { // block W (item 69): a pickup-only stop at a place not typed office / home reads 📷 PROOF; No photo completes it
      await reach(pid, what);
      await ttQuiet();
      check(await primaryText(pid) === '📷 PROOF', what + ': 📷 PROOF (item 69)', await primaryText(pid));
      await touchEl(await primaryOf(pid), what + ' PROOF');
      await waitFor('document.getElementById("proofNoPhoto")', what + ' proof sheet');
      await touch('#proofNoPhoto');
      await waitFor(planStop(pid) + '.status === "done"', what + ' done');
      await ttQuiet();
    };
    const skipToday = async (pid, what) => {
      await ttQuiet();
      await touchEl(await btnOf(pid, 'SKIP'), what + ' SKIP');
      await waitFor('document.getElementById("skipToday")', 'the SKIP sheet (' + what + ')');
      await touch('#skipToday');
      await waitFor(planStop(pid) + '.status === "skipped"', what + ' skipped');
    };
    const openBar = async () => { await tab('route'); await waitFor('document.getElementById("onBoardBar")', 'the With you bar'); if (!(await ev('!!document.getElementById("onBoardList")'))) await click('#onBoardToggle'); await waitFor('document.getElementById("onBoardList")', 'the With you list'); };
    const boardRows = () => ev('(() => { let g = null; const out = []; for (const el of document.querySelectorAll("#onBoardList > *")) { if (el.classList.contains("ob-group")) g = el.textContent; else if (el.classList.contains("ob-row")) { const n = el.querySelector(".ob-name"), lh = parseFloat(getComputedStyle(n).lineHeight); out.push({ group: g, text: n.textContent, btns: [...el.querySelectorAll("button")].map((b) => b.textContent), acts: [...el.querySelectorAll("button")].map((b) => b.dataset.act || ""), h: el.offsetHeight, nameH: n.offsetHeight, lines: Math.round(n.offsetHeight / lh), textW: n.clientWidth, oneLineW: (() => { const s = document.createElement("span"); s.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap;font:" + getComputedStyle(n).font; s.textContent = n.textContent; document.body.append(s); const w = s.offsetWidth; s.remove(); return w; })() }); } } return out; })()');
    const summaryText = async () => {
      await tab('plan');
      await click('#endDayBtn');
      await waitFor('document.getElementById("sumText")', 'the day summary');
      const t = await ev('document.getElementById("sumText").textContent');
      return t;
    };
    const closeSummary = async () => {
      await ev('[...document.querySelectorAll(".sheet button")].filter((b) => b.textContent === "Back").pop().click(), true');
      await waitFor('!document.getElementById("sumText")', 'the summary closed');
    };
    const copyGroupText = async () => {
      await tab('plan');
      await click('#endDayBtn');
      await waitFor('[...document.querySelectorAll(".sheet button")].some((b) => b.textContent === "Copy summary")', 'Copy summary');
      const n0 = await ev('window.__copied.length');
      await touchEl('[...document.querySelectorAll(".sheet button")].find((b) => b.textContent === "Copy summary")', 'Copy summary');
      await waitFor('window.__copied.length > ' + n0, 'the copied group text');
      const t = await ev('window.__copied[window.__copied.length - 1]');
      await closeSummary();
      return t;
    };

    // ======================= World 1 (item 42) =======================
    console.log('World 1 (item 42): Office -> Carrier, Office -> Eastern Press collected after Carrier');
    const W1P = [OFFICE_P, place('carrier', 'Carrier International', 3.13, 101.66, { type: 'factory' }), place('eastern', 'Eastern Press', 3.08, 101.56, { type: 'factory' })];
    await loadWorld(seedOf(W1P, [
      job('ja', { pickups: [{ placeId: 'office', item: 'Panel', done: false }], deliveryPlaceId: 'carrier' }),
      job('jb', { pickups: [{ placeId: 'office', item: 'Pump', done: false }], deliveryPlaceId: 'eastern', afterPlaces: ['carrier'] }),
    ]));
    check(await ev('new Date().toISOString()') === '2026-12-03T02:00:00.000Z', 'clock pinned (10:00 MYT)');
    await plan('the PLAN (world 1)');
    const w1 = await ev('(() => { const st = ' + stopsX + '; return { keys: st.map((s) => s.placeId), names: st.map((s, i) => { const c = document.querySelector(".timeline .card.stop[data-i=\\"" + i + "\\"]"); return c ? (c.querySelector(".nm") || {}).textContent : null; }), conflicts: WaypointDebug.S.plan.afterConflicts || [] }; })()');
    check(w1.keys.join() === 'office,carrier,office#2,eastern', 'the plan: office, carrier, office#2, eastern', w1.keys);
    check(w1.names.filter((n) => n === 'Office').length === 2 && w1.names[w1.keys.indexOf('office')] === 'Office' && w1.names[w1.keys.indexOf('office#2')] === 'Office', 'two cards named "Office" (found by data-i)', w1.names);
    check(!w1.conflicts.length && !/Can't put/.test((await bannerShown()) || '') && !(await ev('window.__banners.some((b) => /Can\'t put/.test(b))')), 'no After banner', { c: w1.conflicts, b: await bannerShown() });
    await reachDone('office', 'the first Office card');
    await plan('PLAN again (world 1)');
    const w1b = await ev('(() => { const st = ' + stopsX + '; return { keys: st.map((s) => s.placeId + ":" + (s.status || "open")), cards: st.map((s, i) => !!document.querySelector(".timeline .card.stop[data-i=\\"" + i + "\\"]")) }; })()');
    check(w1b.keys.indexOf('office#2:open') >= 0 && w1b.keys.indexOf('office:open') < 0 && w1b.keys.indexOf('office:done') >= 0, 'after PLAN the pending card is still office#2 (the done one keeps office)', w1b.keys);
    check(w1b.cards.length && w1b.cards.every(Boolean), 'every card draws', w1b.cards);
    check(w1b.keys.filter((k) => /^office(#2)?:/.test(k)).length <= 2, 'at most two Office keys', w1b.keys);
    console.log('World 1, case 2: Office -> Carrier, Carrier -> Office');
    await loadWorld(seedOf(W1P, [
      job('ja', { pickups: [{ placeId: 'office', item: 'Panel', done: false }], deliveryPlaceId: 'carrier' }),
      job('jr', { pickups: [{ placeId: 'carrier', item: 'Sample', done: false }], deliveryPlaceId: 'office' }),
    ]));
    await plan('the PLAN (case 2)');
    const w1c = await ev('(() => { const r = WaypointDebug.S.plan && WaypointDebug.S.plan.result; return { error: r && r.error || null, keys: r && r.plans && r.plans[0] ? r.plans[0].stops.map((s) => s.placeId) : null }; })()');
    check(!w1c.error && w1c.keys && w1c.keys.join() === 'office,carrier,office#2', 'a plan: office, carrier, office#2', w1c);
    check(!/No order satisfies/.test((await bannerShown()) || '') && !(await ev('window.__banners.some((b) => /No order satisfies/.test(b))')), 'no "No order satisfies…" banner', await bannerShown());

    // ======================= World 2 (item 52) =======================
    console.log('World 2 (item 52): Signed DO lines work like invoice lines (14:00)');
    const sdo = (pid, customer, iso) => ({ id: 'signeddo_' + pid, item: 'Signed DO - ' + customer, notes: '', collectedFrom: customer, collectedAt: iso, signedDo: true, proofId: pid, status: 'with-me' });
    const JUJIN = 'JUJIN EPMB AUTOMOTIVE COMPONENTS (MALAYSIA)';
    await loadWorld(seedOf([place('eastern', 'Eastern Press', 3.08, 101.56, { type: 'factory' })], [job('jx', { inHandItem: 'Box', deliveryPlaceId: 'eastern' })], [
      sdo('pe', 'Eastern Press', '2026-12-03T04:37:00.000Z'),
      sdo('pj', JUJIN, '2026-12-03T04:50:00.000Z'),
      { id: 'invoice_pc', item: 'Invoice: Sin Hai Cheong (M)', notes: '', collectedFrom: 'Sin Hai Cheong (M)', collectedAt: '2026-12-03T05:10:00.000Z', invoice: true, proofId: 'pc', status: 'with-me' },
    ]), { off: 4 * 60 * MIN });
    await plan('the PLAN (world 2: a day record)');
    await openBar();
    const r2 = await boardRows();
    const sd = r2.filter((r) => r.group === 'Signed DOs');
    check(sd.length === 2 && sd[0].text === 'Signed DO: Eastern Press · 12:37 pm' && sd[1].text === 'Signed DO: ' + JUJIN + ' · 12:50 pm', 'under "Signed DOs": "Signed DO: Eastern Press · 12:37 pm" and the Jujin line', sd.map((r) => r.text));
    check(sd.every((r) => r.btns.join('|') === 'Handed in' && r.acts.join() === 'handin'), 'each row has exactly one button, "Handed in" (no drop / deliver)', sd.map((r) => r.btns));
    const jj = sd[1] || {};
    measured.jujin = { rowPx: jj.h, namePx: jj.nameH, lines: jj.lines };
    check(jj.lines <= 2, 'the Jujin row is at most 2 text lines (' + jj.lines + ' lines, row ' + jj.h + ' px)', jj);
    const g1 = await copyGroupText();
    check(!/Signed DO/.test(g1), 'item 64: the group text lists no Signed DO (the With you bar still does)', g1);
    await openBar();
    await touchEl('[...document.querySelectorAll("#onBoardList .ob-row")].find((r) => r.querySelector(".ob-name").textContent.startsWith("Signed DO: Eastern Press")).querySelector("button[data-act=handin]")', 'Handed in (Eastern Press)');
    await waitFor('WaypointDebug.S.loose.some((x) => x.id === "signeddo_pe" && x.status === "handed")', 'Handed in');
    check(await toastShown() === 'Handed in · Undo', 'the toast "Handed in · Undo"', await toastShown());
    check(!(await boardRows()).some((r) => /^Signed DO: Eastern Press/.test(r.text)), 'the line leaves');
    await touch('#toast .toast-undo');
    await waitFor('WaypointDebug.S.loose.some((x) => x.id === "signeddo_pe" && x.status === "with-me")', 'Undo');
    await openBar();
    check((await boardRows()).some((r) => r.text === 'Signed DO: Eastern Press · 12:37 pm'), 'Undo: the line is back');
    await touchEl('[...document.querySelectorAll("#onBoardList .ob-row")].find((r) => r.querySelector(".ob-name").textContent.startsWith("Signed DO: Eastern Press")).querySelector("button[data-act=handin]")', 'Handed in again');
    await waitFor('WaypointDebug.S.loose.some((x) => x.id === "signeddo_pe" && x.status === "handed")', 'Handed in again');
    const g2 = await copyGroupText();
    check(!/Signed DO/.test(g2), 'item 64: after Handed in the group text still lists no Signed DO', g2);

    // ======================= World 3 (item 50) =======================
    console.log('World 3 (item 50): the pills move to the item line');
    await loadWorld(seedOf([place('scal', 'Scalematic Enterprise', 3.12, 101.63, { type: 'factory', contactName: 'Mr Lim' }), place('alpha', 'Alpha Works', 3.15, 101.65, { type: 'factory' })],
      [job('js', { inHandItem: 'Box 1', deliveryPlaceId: 'scal' }), job('jal', { inHandItem: 'Box 2', deliveryPlaceId: 'alpha' })]));
    await plan('the PLAN (world 3)');
    const setPills = (on) => ev('(() => { const s = ' + planStop('scal') + '; s.detour = ' + on + '; s.first = ' + on + '; WaypointDebug.render(); return true; })()');
    const measure = async () => {
      const ci = await idxOf('scal'), ai = await idxOf('alpha');
      return ev('(() => { const c = document.querySelector(".timeline .card.stop[data-i=\\"' + ci + '\\"]"), a = document.querySelector(".timeline .card.stop[data-i=\\"' + ai + '\\"]"), nm = c.querySelector(".stop-head .nm"), l0 = c.querySelector(".stop-acts .act"), cr = c.getBoundingClientRect();'
        + ' const pills = [...c.querySelectorAll(".pill")]; return { h: c.offsetHeight, headPills: document.querySelectorAll(".stop-head .pill").length, l0cls: l0.className, inLine: pills.map((p) => !!p.closest(".act-pills") && p.closest(".act") === l0), pillTexts: pills.map((p) => p.textContent),'
        + ' nmCut: nm.scrollWidth > nm.clientWidth, nmW: [nm.scrollWidth, nm.clientWidth], pillsCut: pills.some((p) => p.scrollWidth > p.clientWidth + 0.5), pillsInside: pills.every((p) => p.getBoundingClientRect().right <= cr.right - 1), l0H: l0.offsetHeight, l0lh: parseFloat(getComputedStyle(l0).lineHeight),'
        + ' tail: !!l0.querySelector(".contact-tail"), alphaPills: a.querySelectorAll(".pill").length, alphaL0: a.querySelector(".stop-acts .act").className }; })()');
    };
    for (const font of ['Roboto', 'Inter']) {
      await ev('(() => { let s = document.getElementById("__font"); if (!s) { s = document.createElement("style"); s.id = "__font"; document.head.append(s); } s.textContent = "html, body, body * { font-family: ' + font + ', sans-serif !important; }"; return true; })()');
      await setPills(true);
      await sleep(200);
      const on = await measure();
      await setPills(false);
      await sleep(200);
      const off = await measure();
      measured['card' + font] = { withPills: on.h, without: off.h };
      check(on.headPills === 0, font + ': no .pill inside any .stop-head', on);
      check(on.pillTexts.join() === 'DETOUR,FIRST' && on.inLine.every(Boolean) && /\bhas-pills\b/.test(on.l0cls) && on.tail, font + ': DETOUR and FIRST in the first item line\'s .act-pills (with the contact tail)', on);
      check(!on.nmCut, font + ': the name "Scalematic Enterprise" is not cut (' + on.nmW.join(' / ') + ')', on.nmW);
      check(!on.pillsCut && on.pillsInside, font + ': the pills are not cut and sit inside the card\'s right edge', on);
      check(Math.round(on.l0H / on.l0lh) === 1, font + ': the item line stays one line (' + on.l0H + ' px)', on.l0H);
      check(on.h === off.h, font + ': the card is as tall with the pills on the item line as without them (' + on.h + ' / ' + off.h + ' px)', { on: on.h, off: off.h });
      check(on.alphaPills === 0 && !/has-pills/.test(on.alphaL0), font + ': a stop with no pills is unchanged', on.alphaL0);
    }
    await ev('document.getElementById("__font").remove(), true');

    // ======================= World 4 (item 51) =======================
    console.log('World 4 (item 51): the switch toast on two lines (the smoke-blockk runner-up world)');
    await loadWorld(K_SEED, { mem: kMemory(), today: K_TODAY, byKm: false });
    await plan('the PLAN (world 4)');
    const t4 = await ev('(() => { const t = document.getElementById("toast"); return t && !t.hidden ? { text: t.textContent, h: t.offsetHeight, lh: parseFloat(getComputedStyle(t).lineHeight) || 0, ws: getComputedStyle(t).whiteSpace } : null; })()');
    measured.toast = t4 && t4.h;
    check(t4 && t4.text === 'Faster order found\n15 min sooner today', 'the toast reads exactly "Faster order found\\n15 min sooner today"', t4);
    check(t4 && t4.h >= 50 && t4.h <= 80 && t4.ws === 'pre-line', 'it renders as two lines (' + (t4 && t4.h) + ' px)', t4);
    check(t4 && t4.text.indexOf('—') < 0, 'no dash');

    // ======================= World 5 (item 53) =======================
    console.log('World 5 (item 53): a skipped collection and its delivery');
    await loadWorld(seedOf([
      place('ct', 'CT Hardware', 3.12, 101.62), place('eastern', 'Eastern Press', 3.08, 101.56, { type: 'factory' }),
      place('camozzi', 'Camozzi', 3.14, 101.66), place('autolub', 'Autolub', 3.16, 101.68), place('kj', 'Kumpulan Jebco', 3.18, 101.70, { type: 'factory' }),
    ], [
      job('jP', { pickups: [{ placeId: 'ct', item: 'Pump repair', done: false }], deliveryPlaceId: 'eastern' }),
      job('jR', { pickups: [{ placeId: 'camozzi', item: 'Valve', done: false }, { placeId: 'autolub', item: 'Seal', done: false }], deliveryPlaceId: 'kj' }),
    ]));
    await plan('the PLAN (world 5)');
    check((await ev(stopsX + '.map((s) => s.placeId).sort().join()')) === 'autolub,camozzi,ct,eastern,kj', 'five stops', await ev(stopsX + '.map((s) => s.placeId).join()'));
    await skipToday('ct', 'CT Hardware');
    const e1 = await ev('(() => { const s = ' + planStop('eastern') + '; return { status: s.status || null, by: s.skipBy || null }; })()');
    const eCard = await ev('(() => { const c = ' + (await cardExpr('eastern')) + '; return c ? c.className : null; })()');
    check(e1.status === 'skipped' && e1.by === 'ct' && /\bskipped\b/.test(eCard || ''), 'Eastern Press is skipped on the same tap (no open Eastern Press card)', { e1, eCard });
    await touchEl('(' + (await cardExpr('ct')) + ').querySelector("button[aria-label=\\"Undo skip\\"]")', 'Undo skip (CT Hardware)');
    await waitFor('!' + planStop('ct') + '.status', 'Undo skip on CT Hardware');
    const e2 = await ev('(() => ({ ct: ' + planStop('ct') + '.status || null, ep: ' + planStop('eastern') + '.status || null, by: ' + planStop('eastern') + '.skipBy || null }))()');
    check(!e2.ct && !e2.ep && !e2.by, 'Undo skip on CT Hardware: both back', e2);
    check(await ev('(() => { const t = document.getElementById("toast"); if (t.hidden) return null; const r = t.getBoundingClientRect(), e = document.elementFromPoint(r.left + 10, r.top + r.height / 2); return getComputedStyle(t).pointerEvents === "none" && e !== t; })()'), 'item 54: a tap on the shown toast passes through it');
    await advance(3100); // item 54: let the first skip's toast close (it is 3 s; the smoke fakes that timer) before the second skip
    await skipToday('ct', 'CT Hardware again');
    await plan('PLAN after the skip');
    const e3 = await ev(stopsX + '.map((s) => s.placeId + ":" + (s.status || "open"))');
    check(e3.indexOf('eastern:open') < 0 && e3.indexOf('ct:open') < 0, 'PLAN: Eastern Press is not on the plan (no open stop)', e3);
    check(await ev('WaypointDebug.S.jobs.find((j) => j.id === "jP").status') === 'pending', 'the Pump repair job stays pending (rolls to tomorrow)');
    await reachCollect('camozzi', 'Camozzi');
    await skipToday('autolub', 'Autolub');
    check(!(await ev(planStop('kj') + '.status')), 'Kumpulan Jebco stays (Camozzi\'s item is collected)');
    await reach('kj', 'Kumpulan Jebco');
    await ttQuiet();
    check(await primaryText('kj') === '📷 PROOF', 'Kumpulan Jebco: 📷 PROOF', await primaryText('kj'));
    await touchEl(await primaryOf('kj'), 'PROOF (Kumpulan Jebco)');
    await waitFor('document.getElementById("proofSheet")', 'the proof sheet');
    const items5 = await ev('[...document.querySelectorAll("#proofItems .act")].map((x) => x.textContent)');
    check(items5.length === 1 && /Valve/.test(items5[0]) && !/Seal/.test(items5[0]), 'the proof sheet names only Camozzi\'s item', items5);
    await touch('#proofNoPhoto');
    await waitFor('document.querySelector("#proofSheet .proof-reason")', 'the reason chips');
    await touchEl('[...document.querySelectorAll("#proofSheet .proof-reason")].find((b) => b.textContent === "Left at guard house")', 'a reason');
    await waitFor(planStop('kj') + '.status === "done"', 'DONE at Kumpulan Jebco');
    await ttQuiet();
    const j5 = await ev('WaypointDebug.S.jobs.filter((j) => j.id === "jR" || j.splitFrom === "jR").map((j) => ({ id: j.id, status: j.status, from: j.splitFrom || null, pk: j.pickups.map((p) => p.placeId + (p.done ? "+" : "")).join(), to: j.deliveryPlaceId }))');
    check(j5.length === 2 && j5.some((j) => j.id === 'jR' && j.status === 'done' && j.pk === 'camozzi+'), 'the job keeps Camozzi\'s item and is done', j5);
    check(j5.some((j) => j.from === 'jR' && j.status === 'pending' && j.pk === 'autolub' && j.to === 'kj'), 'a pending job for Autolub -> Kumpulan Jebco exists', j5);
    const s5 = sections(await summaryText());
    await closeSummary();
    check((s5.Delivered || []).some((l) => /Valve/.test(l)) && !(s5.Delivered || []).some((l) => /Seal/.test(l)), 'day summary: Camozzi\'s item under Delivered (not Autolub\'s)', s5);
    await tab('route');
    await touchEl('(' + (await cardExpr('kj')) + ').querySelector("button[aria-label=\\"Undo done\\"]")', 'Undo (Kumpulan Jebco)');
    await waitFor('!' + planStop('kj') + '.status', 'Undo of that DONE');
    const j6 = await ev('WaypointDebug.S.jobs.filter((j) => j.id === "jR" || j.splitFrom === "jR").map((j) => ({ id: j.id, status: j.status, pk: j.pickups.map((p) => p.placeId + (p.done ? "+" : "")).join() }))');
    check(j6.length === 1 && j6[0].status === 'pending' && j6[0].pk === 'camozzi+,autolub', 'Undo of that DONE: one job again (pending, both pickups)', j6);
    check(await ev('(' + planStop('kj') + '.actions || []).some((a) => a.kind === "deliver" && /Seal/.test(a.item || ""))'), 'its line names every item again');

    check(await ev('window.__other') === 0, 'no other network calls left the page');
    if (page.logs.length) console.log('page errors: ' + page.logs.join(' | '));
    check(!page.logs.some((l) => /EXCEPTION/.test(l)), 'no uncaught page exceptions', page.logs);
  } catch (e) {
    fails++;
    console.log('  FAIL ' + (e && e.message || e));
  } finally {
    await cleanup();
  }
  console.log('  measured: ' + JSON.stringify(measured));
  console.log('\n' + passes + ' passed, ' + fails + ' failed');
  process.exit(fails ? 1 : 0);
}
main();

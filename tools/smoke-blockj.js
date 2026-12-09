#!/usr/bin/env node
/* Mocked browser smoke for block J, items 48 and 49 (no screenshots, no network, no real keys).
 *   node tools/smoke-blockj.js
 * Serves the app from this repo on a free local port and drives a headless Chrome / Edge over the DevTools protocol at 384 px with
 * MOBILE emulation (touch on). The clock is PINNED (3 Dec 2026 13:00 MYT, moved only by the smoke). TomTom, geolocation, the
 * clipboard, navigator.share (a switch makes it reject), the camera files (fed through the proof sheet's file inputs, as smoke-blocki
 * does) and Notification are mocked inside the page; no service worker. Settings: Send caption with first photo (2 steps) ON.
 * World: Eastern Press Sdn Bhd with two deliveries collected earlier today (Belt from Camozzi, "2 box light" from Unimech); Carrier
 * International (one delivery: a Fuse in hand); Sin Hai Cheong (a supplier collection, Bearing).
 * Item 48: one delivery / a collection: plain rows, no hint; two deliveries: "Tap an item that stays with you", REAL touches cross /
 *   uncross "2 box light", the last uncrossed row cannot be crossed; the cross is saved with the draft and survives a reload; Save &
 *   done -> the caption "Delivered: Eastern Press, Belt", Belt carries the proof, 2 box light is under With you (Just with me, "not
 *   accepted at Eastern Press · today ..."), the day summary lists it under Not accepted (screen) and Delivered has only Belt; Undo of
 *   that DONE takes it all back; Save & send, still here -> the caption without it, With you unchanged until DONE; DONE records it.
 * Item 49: the Reached line with Add photos at 12:45 pm · auto, for 'to-send' / 'rest' / 'sent': one line, the time never cut, no
 *   Undo, the card no taller than before the proof was kept, a 30 px send button (data-send) that a REAL touch opens; a reached stop
 *   with no proof keeps "Reached … Undo".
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

const PIN = Date.UTC(2026, 11, 3, 5, 0, 0); // 3 Dec 2026 13:00 MYT
const R1245 = Date.UTC(2026, 11, 3, 4, 45, 0); // 12:45 pm MYT: the widest Reached text ("Reached 12:45 pm · auto")
const HOME = { id: 'home', name: 'Home (Bloomsvale)', address: 'Bloomsvale', lat: 3.076, lng: 101.661, type: 'home', dwellMin: 0, closedWindows: [] };
const place = (id, name, lat, lng, type) => ({ id, name, address: name + ' St', lat, lng, type: type || 'factory', dwellMin: 10, closedWindows: [] });
const job = (id, o) => Object.assign({ id, pickups: [], inHandItem: '', deliveryPlaceId: null, notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null }, o);
const SEED = {
  'waypoint:settings:main': { googleKey: '', tomtomKey: 'test-tomtom', seeded: true, defaultLang: 'ms', nav: 'waze', driverName: 'Calvin', autoReach: false, keepScreenOn: false, lunchBreakOn: false, afterStop: 'off', homePlaceId: 'home', proofCaptionFirst: true },
  'waypoint:places:home': HOME,
  'waypoint:places:camozzi': place('camozzi', 'Camozzi Malaysia Sdn Bhd', 3.14, 101.661, 'supplier'),
  'waypoint:places:unimech': place('unimech', 'Unimech Engineering (KL) Sdn Bhd', 3.10, 101.661, 'supplier'),
  'waypoint:places:eastern': place('eastern', 'Eastern Press Sdn Bhd', 3.10, 101.70),
  'waypoint:places:carrier': place('carrier', 'Carrier International Sdn Bhd', 3.12, 101.73),
  'waypoint:places:sinhai': place('sinhai', 'Sin Hai Cheong (M) Sdn Bhd', 3.05, 101.62, 'supplier'),
  // collected earlier today (07:30 / 07:50 MYT): both go to Eastern Press
  'waypoint:jobs:jBelt': job('jBelt', { pickups: [{ placeId: 'camozzi', item: 'Belt', done: true, doneAt: '2026-12-02T23:30:00.000Z' }], deliveryPlaceId: 'eastern', createdAt: '2026-12-02T22:00:01.000Z' }),
  'waypoint:jobs:jLight': job('jLight', { pickups: [{ placeId: 'unimech', item: '2 box light', done: true, doneAt: '2026-12-02T23:50:00.000Z' }], deliveryPlaceId: 'eastern', createdAt: '2026-12-02T22:00:02.000Z' }),
  'waypoint:jobs:jFuse': job('jFuse', { inHandItem: 'Fuse', deliveryPlaceId: 'carrier', createdAt: '2026-12-02T22:00:03.000Z' }),
  'waypoint:jobs:jSin': job('jSin', { pickups: [{ placeId: 'sinhai', item: 'Bearing', done: false }], createdAt: '2026-12-02T22:00:04.000Z' }),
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
    const rowsInfo = () => ev('({ hint: (document.getElementById("proofItemsHint") || {}).textContent || null, rows: [...document.querySelectorAll("#proofItems .act")].map((r) => ({ t: r.textContent, role: r.getAttribute("role"), job: r.dataset.job || null, pressed: r.getAttribute("aria-pressed"), crossed: r.classList.contains("crossed"), deco: getComputedStyle(r).textDecorationLine })) })');
    const rowSel = (jid) => '#proofItems .act[data-job="' + jid + '"]';
    const rowState = (jid) => ev('(() => { const r = document.querySelector(' + JSON.stringify(rowSel(jid)) + '); return r ? { crossed: r.classList.contains("crossed"), pressed: r.getAttribute("aria-pressed"), t: r.textContent } : null; })()');
    const draftOf = (pid) => 'Proof.listProofs().then((a) => a.find((p) => p.state === "draft" && p.stopKey === ' + JSON.stringify(pid) + ') || null)';
    const doneProofOf = (pid) => 'Proof.listProofs().then((a) => a.filter((p) => p.stopKey === ' + JSON.stringify(pid) + ' && p.state === "done")[0] || null)';
    const jobOf = (id) => 'WaypointDebug.S.jobs.find((j) => j.id === ' + JSON.stringify(id) + ')';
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
    // With you: the row of an item and the group it sits under
    const withYou = async (item) => {
      await tab('route');
      await waitFor('document.getElementById("onBoardBar")', 'the With you bar');
      if (!(await ev('!!document.getElementById("onBoardList")'))) await click('#onBoardToggle');
      return ev('(() => { let g = null; for (const el of document.querySelectorAll("#onBoardList > *")) { if (el.classList.contains("ob-group")) g = el.textContent; else if (el.classList.contains("ob-row") && el.querySelector(".ob-name").textContent === ' + JSON.stringify(item) + ') return { group: g, sub: (el.querySelector(".ob-sub") || {}).textContent || "" }; } return null; })()');
    };
    const sections = (text) => { const out = {}; let cur = null; text.split('\n').forEach((l) => { if (!l.trim()) { cur = null; return; } if (!/^•/.test(l) && cur == null) { cur = l.trim(); out[cur] = []; } else if (cur != null) out[cur].push(l); }); return out; };

    console.log('World: 3 Dec 2026 13:00 MYT - Eastern Press (Belt + 2 box light), Carrier International (Fuse), Sin Hai Cheong (collection)');
    await send('Page.navigate', { url: base + '/index.html' });
    await waitFor('document.querySelector("#planBtn") && window.WaypointDebug', 'the Plan tab');
    check(await ev('new Date().toISOString()') === '2026-12-03T05:00:00.000Z', 'clock pinned (13:00 MYT)');
    await click('#planBtn');
    await waitFor('WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && !WaypointDebug.S.busy && document.querySelectorAll(".timeline .card.stop").length >= 3', 'the live route', 60000);
    await ttQuiet();
    const ids = await ev(stopsX + '.map((s) => s.placeId)');
    check(['eastern', 'carrier', 'sinhai'].every((p) => ids.indexOf(p) >= 0), 'the route has Eastern Press, Carrier International and Sin Hai Cheong', ids);

    // ---------- item 48: one delivery, a collection ----------
    console.log('Item 48: one delivery and a collection keep plain rows');
    await reach('carrier', 'Carrier International');
    await openProofAt('carrier', 'Carrier International');
    const r1 = await rowsInfo();
    check(!r1.hint && r1.rows.length === 1 && r1.rows[0].t === 'Fuse' && r1.rows.every((r) => r.role == null && r.job == null && r.pressed == null), 'one delivery: no #proofItemsHint, the row has no role="button"', r1);
    await touch('#proofItems .act');
    check(!(await rowsInfo()).rows[0].crossed, 'a touch on the single row crosses nothing');
    await closeSheet('Carrier');
    await reach('sinhai', 'Sin Hai Cheong');
    await openProofAt('sinhai', 'Sin Hai Cheong');
    const r2 = await rowsInfo();
    check(!r2.hint && r2.rows.length === 1 && r2.rows[0].t === 'Bearing' && r2.rows.every((r) => r.role == null && r.job == null) && await ev('document.getElementById("proofDoBtn").textContent') === 'Invoice / DO photo', 'a collection: no #proofItemsHint, the row has no role="button"', r2);
    await closeSheet('Sin Hai');

    // ---------- item 48: two deliveries ----------
    console.log('Item 48: two deliveries at Eastern Press');
    await reach('eastern', 'Eastern Press');
    // the widest Reached text, set through WaypointDebug: the card's height before any proof is kept (item 49's baseline)
    const set1245 = () => ev('(() => { const s = ' + planStop('eastern') + '; s.reachedAt = ' + R1245 + '; s.reachedSource = "auto"; WaypointDebug.render(); return true; })()');
    await set1245();
    const base49 = await ev('(() => { const c = document.querySelector(' + JSON.stringify(await cardSel('eastern')) + '), l = c.querySelector(".reached-line"); return { h: c.getBoundingClientRect().height, t: l.textContent, undo: !!l.querySelector("[aria-label=\\"Undo reached\\"]") }; })()');
    check(base49.t === 'Reached 12:45 pm · auto Undo' && base49.undo, 'before the proof: "Reached 12:45 pm · auto Undo" (card ' + base49.h + ' px)', base49);
    await openProofAt('eastern', 'Eastern Press');
    const r3 = await rowsInfo();
    check(r3.hint === 'Tap an item that stays with you', 'the hint "Tap an item that stays with you" above the list', r3.hint);
    check(await ev('document.getElementById("proofItemsHint").nextElementSibling === document.getElementById("proofItems")'), 'the hint sits right above #proofItems');
    check(r3.rows.length === 2 && r3.rows.map((r) => r.job).sort().join() === 'jBelt,jLight' && r3.rows.every((r) => r.role === 'button' && r.pressed === 'false' && !r.crossed)
      && r3.rows.find((r) => r.job === 'jBelt').t === 'Belt' && r3.rows.find((r) => r.job === 'jLight').t === '2 box light', 'two rows, role="button", aria-pressed false, data-job = the job, the text the item', r3.rows);
    await ev('window.__feedItem()');
    await waitFor('document.querySelectorAll("#proofThumbs .proof-thumb").length === 1', 'the first item photo', 15000);
    await waitFor(draftOf('eastern'), 'the draft');
    check(!(await ev(draftOf('eastern'))).notAccepted, 'the draft has no notAccepted yet');
    await touch(rowSel('jLight'));
    const c1 = await rowState('jLight');
    check(c1.crossed && c1.pressed === 'true' && c1.t === '2 box light', 'a REAL touch on "2 box light": crossed, aria-pressed true, the text unchanged', c1);
    check(await ev('getComputedStyle(document.querySelector(' + JSON.stringify(rowSel('jLight')) + ')).textDecorationLine') === 'line-through', 'crossed = line-through');
    await waitFor(draftOf('eastern') + '.then((p) => p && (p.notAccepted || []).join() === "jLight")', 'the cross saved with the draft');
    await touch(rowSel('jLight'));
    const c2 = await rowState('jLight');
    check(!c2.crossed && c2.pressed === 'false', 'a second touch uncrosses it', c2);
    await waitFor(draftOf('eastern') + '.then((p) => p && !(p.notAccepted || []).length)', 'the uncross saved with the draft');
    await touch(rowSel('jLight'));
    check((await rowState('jLight')).crossed, 'a third touch crosses it again');
    await touch(rowSel('jBelt'));
    const b1 = await rowState('jBelt'), l1 = await rowState('jLight');
    check(!b1.crossed && b1.pressed === 'false' && l1.crossed, 'a touch on "Belt" (the last uncrossed) does nothing', { b1, l1 });
    await waitFor(draftOf('eastern') + '.then((p) => p && (p.notAccepted || []).join() === "jLight")', 'the draft: notAccepted [jLight]');
    check(true, 'the draft holds notAccepted ["jLight"] (saveDraft on each toggle)');

    console.log('Item 48: the cross survives a reload (the draft)');
    await send('Page.reload');
    await waitFor('window.WaypointDebug && WaypointDebug.S.plan && document.getElementById("tabs")', 'the app after the reload', 20000);
    if (await ev('WaypointDebug.S.tab') !== 'route') await tab('route');
    await waitFor('document.querySelectorAll(".timeline .card.stop").length >= 3', 'the route after the reload');
    await openProofAt('eastern', 'Eastern Press after the reload');
    const r4 = await rowsInfo();
    check(r4.rows.find((r) => r.job === 'jLight').crossed && r4.rows.find((r) => r.job === 'jLight').pressed === 'true' && !r4.rows.find((r) => r.job === 'jBelt').crossed
      && await ev('document.querySelectorAll("#proofThumbs .proof-thumb").length') === 1, 'reopened after a reload: "2 box light" still crossed, the photo still there', r4.rows);

    console.log('Item 48: Save & done');
    await ev('window.__shares = []; true');
    await touch('#proofSave');
    await waitFor(planStop('eastern') + '.status === "done" && document.getElementById("sendSheet")', 'Save & done: DONE, then the send sheet', 20000);
    check(await ev('document.querySelector("#sendSheet .send-sheet-sub").textContent') === 'Delivered: Eastern Press, Belt', 'the send sheet shows the caption "Delivered: Eastern Press, Belt"');
    await touch('#sendSheetGo');
    await waitFor('window.__shares.length === 1', 'the share');
    const s1 = await ev('window.__shares[0]');
    check(s1.text === 'Delivered: Eastern Press, Belt' && s1.files && s1.files.length === 1, 'the share caption is exactly "Delivered: Eastern Press, Belt"', s1);
    const pf1 = await ev(doneProofOf('eastern'));
    check(pf1 && pf1.jobIds.join() === 'jBelt' && pf1.items.join() === 'Belt' && (pf1.notAccepted || []).join() === 'jLight', 'the proof: jobIds [jBelt], items [Belt], notAccepted [jLight]', pf1 && { jobIds: pf1.jobIds, items: pf1.items, na: pf1.notAccepted });
    const jb = await ev('(() => { const b = ' + jobOf('jBelt') + ', l = ' + jobOf('jLight') + '; return { b: b.status, bp: b.proofId || null, l: l.status, lp: l.proofId || null }; })()');
    check(jb.b === 'done' && jb.bp === pf1.id && jb.l === 'done' && jb.lp == null, 'both jobs done; Belt has the proofId, 2 box light has none', jb);
    const tb = await ev('(() => { const x = WaypointDebug.S.loose.filter((y) => y.takenBack); const d = WaypointDebug.S.days[Object.keys(WaypointDebug.S.days).sort().pop()]; return { loose: x.map((y) => ({ id: y.id, item: y.item, job: y.takenBack.jobId, place: y.takenBack.place })), ev: (d.events || []).filter((e) => e.type === "takeback").map((e) => e.jobId + ":" + e.item + ":" + e.looseId) }; })()');
    check(tb.loose.length === 1 && tb.loose[0].id === 'takeback_jLight_0' && tb.loose[0].item === '2 box light' && tb.loose[0].place === 'Eastern Press' && tb.ev.join() === 'jLight:2 box light:takeback_jLight_0', 'DONE recorded the take-back (one loose item, one day event), as "Took back an item" does', tb);
    check(!(await ev('!!document.querySelector(".toast")')) || !/Took back/.test(await ev('(document.querySelector(".toast") || {}).textContent || ""')), 'no "Took back" toast');
    const wy = await withYou('2 box light');
    check(wy && wy.group === 'Just with me' && /^not accepted at Eastern Press · today \d{1,2}:\d\d [ap]m$/.test(wy.sub), 'With you: "2 box light" under Just with me, "' + (wy && wy.sub) + '"', wy);
    await tab('plan');
    await click('#endDayBtn');
    await waitFor('document.getElementById("sumText") && document.getElementById("sumSend")', 'the day summary');
    const scr = await ev('document.getElementById("sumText").textContent');
    const sec = sections(scr);
    check((sec['Not accepted'] || []).length === 1 && /^• Eastern Press: 2 box light$/.test(sec['Not accepted'][0]) && /Eastern Press/.test(sec['Not accepted'][0]), 'the summary screen: "2 box light" under Not accepted', sec);
    check((sec.Delivered || []).length === 1 && /^• Eastern Press: Belt$/.test(sec.Delivered[0]) && !(sec.Delivered || []).some((l) => /2 box light/.test(l)), 'the summary screen: Delivered has only Belt', sec.Delivered);
    await ev('window.__shares = []; true');
    await click('#sumSend');
    await waitFor('window.__shares.length === 1', 'the summary share');
    const gt = await ev('window.__shares[0].text');
    const gsec = sections(gt);
    // the group text leaves out Not accepted (summary.js, unchanged by this block); the item stays with him, so it is listed under
    // Still with me exactly as a "Took back an item" item always was
    check(!gsec['Not accepted'] && !(gsec.Delivered || []).some((l) => /2 box light/.test(l)) && (gsec.Delivered || []).length === 1 && Object.keys(gsec).filter((k) => k !== 'Still with me').every((k) => !(gsec[k] || []).some((l) => /2 box light/.test(l))),
      'the group text: no Not accepted group, "2 box light" in no Delivered line (only under Still with me, as any taken-back item)', gt);
    console.log('  info group text: ' + JSON.stringify(gt));
    await ev('[...document.querySelectorAll(".sheet button")].filter((b) => b.textContent === "Back").pop().click(), true');
    await waitFor('!document.getElementById("sumText")', 'the summary closed');

    console.log('Item 48: Undo of that DONE');
    await tab('route');
    const undoSel = (await cardSel('eastern')) + ' button.undo[aria-label="Undo done"]';
    await touch(undoSel);
    await waitFor(planStop('eastern') + '.status !== "done"', 'the DONE undone');
    const un = await ev('(() => { const d = WaypointDebug.S.days[Object.keys(WaypointDebug.S.days).sort().pop()]; const b = ' + jobOf('jBelt') + ', l = ' + jobOf('jLight') + '; return { loose: WaypointDebug.S.loose.filter((y) => y.takenBack).length, ev: (d.events || []).filter((e) => e.type === "takeback").length, b: b.status, l: l.status, bp: b.proofId || null }; })()');
    check(un.loose === 0 && un.ev === 0 && un.b === 'pending' && un.l === 'pending' && un.bp == null, 'Undo: the take-back is gone (S.loose and the day events), both jobs open again', un);
    const wy2 = await withYou('2 box light');
    check(!wy2 || wy2.group !== 'Just with me', 'With you: "2 box light" no longer under Just with me', wy2);

    // ---------- item 48 + 49: Save & send, still here ----------
    console.log('Item 48: Save & send, still here with "2 box light" crossed');
    await openProofAt('eastern', 'Eastern Press again');
    const r5 = await rowsInfo();
    check(r5.hint === 'Tap an item that stays with you' && r5.rows.every((r) => !r.crossed), 'a new sheet: the hint, nothing crossed', r5);
    await touch(rowSel('jLight'));
    check((await rowState('jLight')).crossed, '"2 box light" crossed before the first photo');
    await ev('window.__feedItem()');
    await waitFor('document.querySelectorAll("#proofThumbs .proof-thumb").length === 1', 'the item photo', 15000);
    await ev('window.__feedDo()');
    await waitFor('document.querySelectorAll("#proofThumbs .proof-thumb").length === 2', 'the DO photo', 15000);
    await waitFor(draftOf('eastern') + '.then((p) => p && (p.notAccepted || []).join() === "jLight")', 'the cross in the new draft');
    await ev('window.__shares = []; window.__shareFail = true; true'); // the first share is backed out: the proof stays "to send"
    await touch('#proofStay');
    await waitFor('window.__shares.length === 1 && !document.getElementById("proofSheet")', 'Save & send, still here: the share');
    await waitFor(planStop('eastern') + '.proofId', 'the proof kept on the stop');
    const s2 = await ev('window.__shares[0]');
    check(s2.text === 'Delivered: Eastern Press, Belt', 'the caption excludes "2 box light": "' + s2.text + '"', s2);
    check(await ev(planStop('eastern') + '.status') == null && await ev('WaypointDebug.S.loose.filter((y) => y.takenBack).length') === 0, 'the stop stays open; With you unchanged (no take-back before DONE)');
    await ev('window.__shareFail = false; true');

    // ---------- item 49: the Reached line with Add photos ----------
    console.log('Item 49: the Reached line with Add photos at 384 px');
    const ki = await idxOf('eastern');
    const line49 = async (state) => {
      await set1245();
      await waitFor('document.querySelector(' + JSON.stringify(await cardSel('eastern') + ' .reached-line.has-add button.send-inline') + ')', 'the send button (' + state + ')');
      return ev('(() => { const c = document.querySelector(' + JSON.stringify(await cardSel('eastern')) + '), l = c.querySelector(".reached-line.has-add"), t = l.querySelector(".rl-text"), b = l.querySelector("button.send-inline"), br = b.getBoundingClientRect();'
        + ' return { text: t.textContent, line: l.textContent, cut: t.scrollWidth > t.clientWidth, lineCut: l.scrollWidth > l.clientWidth, lineH: l.getBoundingClientRect().height, cardH: c.getBoundingClientRect().height,'
        + ' undo: !!l.querySelector("[aria-label=\\"Undo reached\\"]") || [...l.querySelectorAll("button")].some((x) => x.textContent === "Undo"), bw: br.width, bh: br.height, send: b.dataset.send, act: b.dataset.act, proof: b.dataset.proof,'
        + ' glyph: !!b.querySelector("img.wa-glyph"), gw: (b.querySelector("img.wa-glyph") || { getBoundingClientRect: () => ({}) }).getBoundingClientRect().width, btext: b.textContent, add: !!l.querySelector("#addPhotos-' + ki + '"), lines: c.querySelectorAll(".reached-line").length }; })()');
    };
    const check49 = (L, state) => {
      check(L.text === 'Reached 12:45 pm · auto' && !L.cut && !L.lineCut, state + ': ".rl-text" "' + L.text + '" not cut (scrollWidth <= clientWidth)', L);
      check(L.lineH <= 20 && L.lines === 1 && L.add, state + ': one line (' + L.lineH + ' px), Add photos on it', L);
      check(!L.undo && !/Undo|SEND|SENT/.test(L.line), state + ': no Undo, no SEND / SENT words on that line ("' + L.line + '")', L.line);
      check(Math.round(L.cardH) === Math.round(base49.h), state + ': the card ' + L.cardH + ' px = before the proof was kept (' + base49.h + ' px)', { now: L.cardH, before: base49.h });
      check(L.bw === 30 && L.bh === 18 && L.send === state && L.act === 'send', state + ': the send button 30 x 18 px, data-send "' + L.send + '"', L);
      check(state === 'sent' ? L.btext === '✓' && !L.glyph : L.glyph && L.gw === 14 && L.btext === '', state + ': ' + (state === 'sent' ? 'a grey ✓' : 'the WhatsApp glyph (14 px), no text'), L);
      check(L.line === 'Reached 12:45 pm · auto · ' + (state === 'sent' ? '✓' : '') + ' · Add photos', state + ': "Reached 12:45 pm · auto · [send] · Add photos"', L.line);
    };
    const btn49 = async () => (await cardSel('eastern')) + ' .reached-line.has-add button.send-inline';
    const L1 = await line49('to-send');
    check49(L1, 'to-send');
    await touch(await btn49());
    await waitFor('document.getElementById("sendSheet") && document.getElementById("sendSheet").dataset.step === "1"', 'to-send: a REAL touch opens the send sheet');
    check(await ev('window.__shares.length') === 1, 'to-send: the touch opens the sheet and shares nothing');
    await touch('#sendSheetGo');
    await waitFor('window.__shares.length === 2', 'step 1 from the sheet');
    await waitFor('document.getElementById("sendSheet") && document.getElementById("sendSheet").dataset.step === "2"', 'the step-2 sheet');
    await touch('#sendSheetLater');
    await waitFor('!document.getElementById("sendSheet")', 'Later');
    const L2 = await line49('rest');
    check49(L2, 'rest');
    await touch(await btn49());
    await waitFor('document.getElementById("sendSheet") && document.getElementById("sendSheet").dataset.step === "2"', 'rest: a REAL touch opens the step-2 send sheet');
    check(await ev('window.__shares.length') === 2, 'rest: the touch shares nothing by itself');
    await touch('#sendSheetGo');
    await waitFor('window.__shares.length === 3 && !document.getElementById("sendSheet")', 'step 2');
    await waitFor(doneProofOf('eastern') + '.then((p) => p && p.sentAt)', 'the proof sent');
    const L3 = await line49('sent');
    check49(L3, 'sent');
    await touch(await btn49());
    await waitFor('document.getElementById("proofViewer")', 'sent: a REAL touch opens the photo viewer');
    check(!(await ev('!!document.getElementById("sendSheet")')) && await ev('window.__shares.length') === 3, 'sent: the viewer, no send sheet, nothing shared');
    await touch('#proofViewerClose');
    await waitFor('!document.getElementById("proofViewer")', 'the viewer closed');
    const rc = await ev('(() => { const c = document.querySelector(' + JSON.stringify(await cardSel('carrier')) + '), l = c.querySelector(".reached-line"); return { t: l.textContent, add: l.classList.contains("has-add"), undo: !!l.querySelector("button[aria-label=\\"Undo reached\\"]") }; })()');
    check(/^Reached \d{1,2}:\d\d [ap]m( · auto)? Undo$/.test(rc.t) && rc.undo && !rc.add, 'a reached stop with no proof (Carrier) still shows "Reached … Undo": "' + rc.t + '"', rc);

    console.log('Item 48: Add photos is never crossable');
    await touch('#addPhotos-' + ki);
    await waitFor('document.getElementById("proofSheet")', 'the add-mode sheet');
    const r6 = await rowsInfo();
    check(!r6.hint && r6.rows.length >= 1 && r6.rows.every((r) => r.role == null && r.job == null), 'Add photos: no #proofItemsHint, rows have no role="button"', r6);
    await closeSheet('Add photos');

    console.log('Item 48: DONE with the kept proof records the take-back');
    check(await primaryText('eastern') === '✓ DONE', 'Eastern Press: ✓ DONE (the kept proof)');
    await touch(await primarySel('eastern'));
    await waitFor(planStop('eastern') + '.status === "done"', 'DONE');
    const pf2 = await ev(doneProofOf('eastern'));
    const tb2 = await ev('(() => { const d = WaypointDebug.S.days[Object.keys(WaypointDebug.S.days).sort().pop()]; const b = ' + jobOf('jBelt') + ', l = ' + jobOf('jLight') + '; return { loose: WaypointDebug.S.loose.filter((y) => y.takenBack).map((y) => y.id), ev: (d.events || []).filter((e) => e.type === "takeback").map((e) => e.looseId), bp: b.proofId || null, lp: l.proofId || null, b: b.status, l: l.status }; })()');
    check(tb2.loose.join() === 'takeback_jLight_0' && tb2.ev.join() === 'takeback_jLight_0' && tb2.b === 'done' && tb2.l === 'done' && tb2.bp === pf2.id && tb2.lp == null, 'DONE (the kept proof): the take-back recorded; Belt has the proof, 2 box light none', tb2);
    const wy3 = await withYou('2 box light');
    check(wy3 && wy3.group === 'Just with me' && /^not accepted at Eastern Press · today /.test(wy3.sub), 'With you: "2 box light" under Just with me again', wy3);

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

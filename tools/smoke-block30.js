#!/usr/bin/env node
/* Mocked browser smoke for block 30 (no screenshots, no network, no real keys).
 *   node tools/smoke-block30.js
 * Serves the app from this repo on a free local port and drives a headless Chrome / Edge over the DevTools protocol at 360 px,
 * with TomTom, geolocation, the clipboard, navigator.canShare / navigator.share (resolve, reject or hold), page visibility and
 * the clock mocked inside the page. The clock is PINNED (moved only by the smoke; kept across reloads in sessionStorage).
 * World A (29 Nov 2026 14:00 MYT; two steps ON; lunch off): C = Carrier International (deliver a Panel), D = Delta Works (a Fuse).
 *   Part 1, path "Save & send, still here" at C (1 item + 1 DO): payload 1 = one file + the caption; the step-2 sheet is visible at
 *   once; Later; the Reached-line link reads SEND THE REST and reopens step 2; View photos (Part 4b: the viewer of an open stop);
 *   SEND THE REST = the remaining file, no text, no title; sentAt only after that share settles.
 *   Part 1, path "Save & done" + SEND TO GROUP at D: step 1 settles while the page is hidden -> the sheet when it is visible
 *   again; a reload brings it back; Later; the done card reads SEND THE REST and reopens it; step 2; SENT ✓.
 *   Part 2: the Signed DO lines ("Signed DO: <customer> · <time>", item 52) show Handed in (their only button) from the save, stop
 *   open or done; nothing hands them in without a tap (a tap right as the page comes back is ignored); Handed in -> the line leaves.
 *   Part 4: Delete this proof (D): confirm, void, photos gone, its Signed DO entry gone, out of the Settings count, the done
 *   record untouched. Part 7: End day = the summary in one tap with the recap at its top.
 * World B (29 Nov 2026 14:38 MYT; lunch from 12:00, 60 min): Part 6 a plan at 14:38 assumes no lunch hour (Start lunch break stays);
 *   Part 3 the 27 Nov record (open, a newer day exists): "Close this day" on its summary ends it at its last event (16:02);
 *   Part 5 the one-time clean-up of the 29 Nov test ids (proof, Signed DO, job, day record, plan), printed and kept in meta.
 * Exit 1 on failure. Needs Node 22+ (global WebSocket / fetch) and Chrome or Edge (set CHROME=<path> to choose one).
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

const PIN = { a: Date.UTC(2026, 10, 29, 6, 0, 0), b: Date.UTC(2026, 10, 29, 6, 38, 0) }; // 14:00 / 14:38 MYT, 29 Nov 2026
const HOME = { id: 'home', name: 'Home (Bloomsvale)', address: 'Bloomsvale', lat: 3.0757673, lng: 101.6609445, type: 'home', dwellMin: 0, closedWindows: [] };
const inHand = (id, item, to, created) => ({ id, pickups: [], inHandItem: item, deliveryPlaceId: to, notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null, createdAt: created });
const SEED_A = {
  'waypoint:settings:main': { googleKey: '', tomtomKey: 'test-tomtom', seeded: true, defaultLang: 'ms', nav: 'waze', driverName: 'Calvin', autoReach: false, keepScreenOn: false, lunchBreakOn: false, proofCaptionFirst: true },
  'waypoint:places:home': HOME,
  'waypoint:places:pC': { id: 'pC', name: 'Carrier International', address: 'Lot 9, Jalan Carrier', lat: 3.125, lng: 101.705, type: 'factory', dwellMin: 15, closedWindows: [] },
  'waypoint:places:pD': { id: 'pD', name: 'Delta Works', address: 'D St', lat: 3.17, lng: 101.62, type: 'factory', dwellMin: 15, closedWindows: [] },
  'waypoint:jobs:j1': inHand('j1', 'Panel', 'pC', '2026-11-29T01:00:00.000Z'),
  'waypoint:jobs:j2': inHand('j2', 'Fuse', 'pD', '2026-11-29T01:01:00.000Z'),
};
// World B: the 27 Nov record (open; ARRIVED 16:02 local is its last event) and a newer 28 Nov one, built with daylog.js itself
const C29 = DL.C29;
const placesB = { home: HOME, pCarrier: { id: 'pCarrier', name: 'Carrier International', address: 'Lot 9', lat: 3.125, lng: 101.705, type: 'factory', dwellMin: 15, closedWindows: [] },
  p27: { id: 'p27', name: 'Alpha Trading', address: 'A St', lat: 3.15, lng: 101.68, type: 'factory', dwellMin: 15, closedWindows: [] } };
const j27 = Object.assign(inHand('j27', 'Brackets', 'p27', '2026-11-27T00:00:00.000Z'), { status: 'done', doneAt: '2026-11-27T03:10:00.000Z' });
const j28 = Object.assign(inHand('j28', 'Valve', 'p27', '2026-11-28T00:00:00.000Z'), { status: 'done', doneAt: '2026-11-28T03:10:00.000Z' });
const daysB = {};
DL.recordPlan(DL.recordFor(daysB, '2026-11-27', 'Calvin'), { nowIso: '2026-11-27T00:30:00.000Z', start: HOME, departAtIso: '2026-11-27T00:30:00.000Z', jobs: [j27], places: placesB, stopOrder: ['p27'] });
DL.recordDone(daysB['2026-11-27'], { nowIso: '2026-11-27T03:10:00.000Z', stopId: 'p27', actions: [{ jobId: 'j27', kind: 'deliver' }], places: placesB });
DL.recordArrivedEnd(daysB['2026-11-27'], { nowIso: '2026-11-27T08:02:00.000Z', endPoint: { lat: HOME.lat, lng: HOME.lng, name: HOME.name } });
DL.recordPlan(DL.recordFor(daysB, '2026-11-28', 'Calvin'), { nowIso: '2026-11-28T00:30:00.000Z', start: HOME, departAtIso: '2026-11-28T00:30:00.000Z', jobs: [j28], places: placesB, stopOrder: ['p27'] });
DL.recordDone(daysB['2026-11-28'], { nowIso: '2026-11-28T03:10:00.000Z', stopId: 'p27', actions: [{ jobId: 'j28', kind: 'deliver' }], places: placesB });
const SEED_B = {
  'waypoint:settings:main': { googleKey: '', tomtomKey: 'test-tomtom', seeded: true, defaultLang: 'ms', nav: 'waze', driverName: 'Calvin', autoReach: false, keepScreenOn: false, lunchBreakOn: true, lunchBreakFrom: '12:00', lunchBreakMin: 60 },
  'waypoint:places:home': HOME, 'waypoint:places:pCarrier': placesB.pCarrier, 'waypoint:places:p27': placesB.p27,
  ['waypoint:jobs:' + C29.jobId]: inHand(C29.jobId, '', 'pCarrier', '2026-11-29T06:30:00.000Z'), // the test job: a blank item
  'waypoint:jobs:j27': j27, 'waypoint:jobs:j28': j28,
  'waypoint:daylogs:2026-11-27': daysB['2026-11-27'], 'waypoint:daylogs:2026-11-28': daysB['2026-11-28'],
  ['waypoint:meta:' + C29.flag]: { ranAt: 'seeded', log: [] }, // held back until the test's data is in place (the smoke removes it, then reloads)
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
  try { delete Navigator.prototype.serviceWorker; } catch (e) { /* ignore */ }
  window.__hidden = false;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get() { return window.__hidden ? 'hidden' : 'visible'; } });
  window.__setVis = (v) => { window.__hidden = !v; document.dispatchEvent(new Event('visibilitychange')); return true; };
  window.__gps = { lat: 3.07, lng: 101.65, accuracy: 20 }; // ~1 km from every saved place: a drop-off here names none
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
    getCurrentPosition(ok) { setTimeout(() => ok({ coords: { latitude: window.__gps.lat, longitude: window.__gps.lng, accuracy: window.__gps.accuracy, speed: 3 }, timestamp: Date.now() }), 0); },
    watchPosition() { return 1; }, clearWatch() {},
  } });
  document.addEventListener('click', (e) => { const a = e.target && e.target.closest && e.target.closest('a[target="_blank"]'); if (a) e.preventDefault(); }, true);
  try { navigator.permissions.query = async () => ({ state: 'granted', addEventListener() {} }); } catch (e) { /* ignore */ }
  window.open = () => null;
  window.__copied = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied.push(t); } } });
  window.__canShare = true; window.__shareReject = false; window.__shareHold = false; window.__held = []; window.__shares = [];
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => window.__canShare });
  Object.defineProperty(navigator, 'share', { configurable: true, value: (d) => {
    window.__shares.push({ text: d.text, title: d.title, keys: Object.keys(d).sort().join(), files: d.files ? d.files.map((f) => ({ name: f.name, type: f.type, size: f.size })) : null });
    if (window.__shareReject) return Promise.reject(new DOMException('Share canceled', 'AbortError'));
    if (window.__shareHold) return new Promise((r) => window.__held.push(r));
    return Promise.resolve();
  } });
  window.__release = () => { const a = window.__held.splice(0); a.forEach((r) => r()); return a.length; };
  const realAClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute('download')) return; return realAClick.call(this); };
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
  const jpeg = async (w, h, fill) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); g.fillStyle = fill; g.fillRect(0, 0, w, h); g.fillStyle = '#222'; g.fillRect(w / 5, h / 5, w / 2, h / 8); return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9)); };
  // an item photo through the sheet's file input (the phone camera fallback); a DO page through "From gallery"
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
    const primary = (nm) => ev('(() => { const b = (' + cardOf(nm) + ').querySelector(".stop-btns button.ok"); return b ? b.textContent : null; })()');
    const tapPrimary = (nm) => ev('(() => { const b = (' + cardOf(nm) + ').querySelector(".stop-btns button.ok"); b.click(); return b.textContent; })()');
    const planStop = (id) => 'WaypointDebug.S.plan.result.plans[0].stops.find((s) => s.placeId === ' + JSON.stringify(id) + ')';
    const proofOf = (key) => ev('Proof.listProofs().then((a) => a.filter((p) => p.stopKey === ' + JSON.stringify(key) + ' && p.state !== "draft").map((p) => ({ id: p.id, state: p.state, sendStep: p.sendStep || 0, sentAt: p.sentAt, laterAt: p.laterAt || null, photoIds: p.photoIds })).pop() || null)');
    const sheet = () => ev('(() => { const s = document.getElementById("sendSheet"); if (!s) return null; const g = document.getElementById("sendSheetGo"), r = g.getBoundingClientRect(), cs = getComputedStyle(g); return { step: s.dataset.step, title: s.querySelector("h3").textContent, go: g.textContent, h: Math.round(r.height), w: Math.round(r.width), bg: cs.backgroundColor, later: (document.getElementById("sendSheetLater") || {}).textContent || null, view: !!document.getElementById("sendSheetView"), n: document.querySelectorAll("#sendSheet").length }; })()');
    const signed = (pid) => ev('(() => { const x = WaypointDebug.S.loose.find((y) => y.id === "signeddo_" + ' + JSON.stringify(pid) + '); return x ? { status: x.status, item: x.item, droppedPlace: x.droppedPlace || null, handedAt: x.handedAt || null } : null; })()');
    // a With you row by its text: exactly that, or "<that> · <time>" (a Signed DO line, item 52)
    const rowOf = (name) => '[...document.querySelectorAll("#onBoardList .ob-row")].find((r) => { const t = r.querySelector(".ob-name").textContent; return t === ' + JSON.stringify(name) + ' || t.startsWith(' + JSON.stringify(name + ' · ') + '); })';
    const openBar = async () => { if (!(await ev('!!document.getElementById("onBoardList")'))) await click('#onBoardToggle'); };
    const reach = async (nm) => { check(await tapPrimary(nm) === 'REACHED', nm + ': REACHED first'); await advance(60000); };
    const takeProof = async (nm) => {
      check(await tapPrimary(nm) === '📷 PROOF', nm + ': PROOF');
      await waitFor('document.getElementById("proofSheet")', 'the proof sheet at ' + nm);
      await ev('window.__feedItem()');
      await waitFor('document.querySelectorAll("#proofThumbs .proof-group[data-kind=item] .proof-thumb").length === 1', 'the item photo at ' + nm, 15000);
      await advance(3000);
      await ev('window.__feedDo()');
      await waitFor('document.querySelectorAll("#proofThumbs .proof-group[data-kind=do] .proof-thumb").length === 1', 'the DO photo at ' + nm, 15000);
      await advance(3000);
    };

    // ======================= World A =======================
    console.log('World A: load + plan (360 px, clock pinned to 29 Nov 2026 14:00 MYT, two steps ON)');
    await send('Page.navigate', { url: urlA });
    await waitFor('document.querySelector("#planBtn")', 'the Plan tab');
    check(await ev('new Date().toISOString()') === '2026-11-29T06:00:00.000Z' && await ev('WaypointDebug.S.settings.proofCaptionFirst === true'), 'clock pinned; "Send caption with first photo (2 steps)" ON');
    await click('#planBtn');
    await waitFor('WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && document.querySelectorAll(".timeline .card.stop").length >= 2', 'the planned route');

    console.log('Part 1 path A: "Save & send, still here" at C, 1 item + 1 DO');
    await reach('Carrier International');
    await takeProof('Carrier International');
    await click('#proofStay');
    await waitFor('window.__shares.length === 1 && !document.getElementById("proofSheet")', 'step 1 from Save & send, still here', 20000);
    await waitFor('document.getElementById("sendSheet")', 'the step-2 sheet after step 1');
    const pC = await proofOf('pC');
    const p1 = await ev('window.__shares[0]');
    check(p1.files && p1.files.length === 1 && /_item_1\.jpg$/.test(p1.files[0].name) && p1.text === 'Delivered: Carrier International, Panel' && p1.title == null && p1.keys === 'files,text', 'payload 1: exactly one file (the item photo) plus the caption, no title', p1);
    const sh1 = await sheet();
    check(sh1 && sh1.step === '2' && sh1.title === 'Step 2 of 2 - send the DO photos' && sh1.go === 'SEND THE REST' && sh1.later === 'Later' && sh1.n === 1, 'the step-2 sheet is visible: "Step 2 of 2 - send the DO photos", SEND THE REST, Later', sh1);
    check(sh1.h >= 56 && sh1.w >= 300 && sh1.bg === 'rgb(37, 211, 102)', 'SEND THE REST is one large WhatsApp-green button', sh1);
    check(pC && pC.sendStep === 1 && !pC.sentAt && !(await ev('!!' + planStop('pC') + '.status')), 'stored: sendStep 1, sentAt null; the stop is still open', pC);
    await sleep(100);
    await click('#sendSheet');
    await ev('document.querySelector(".backdrop").click(), true');
    check(!!(await sheet()), 'a tap outside the sheet does not close it (only Later / the share)');

    console.log('Part 2: the Signed DO line, with Handed in, from the save (the stop open)');
    await openBar();
    const wy1 = await ev('(() => { const r = ' + rowOf('Signed DO: Carrier International') + '; return r ? { text: r.querySelector(".ob-name").textContent, btns: [...r.querySelectorAll("button")].map((b) => b.textContent), handin: !!r.querySelector("button[data-act=handin]"), drop: !!r.querySelector("button[data-act=drop]") } : null; })()');
    check(wy1 && /^Signed DO: Carrier International · \d{1,2}:\d\d [ap]m$/.test(wy1.text) && wy1.handin && !wy1.drop && wy1.btns.join('|') === 'Handed in', '"Signed DO: Carrier International · <time>" is under With you, its only button Handed in, the stop still open', wy1);
    check((await signed(pC.id)).status === 'with-me', 'nothing handed it in (no tap)');

    console.log('Part 1c: Later; the Reached-line link reads SEND THE REST and reopens step 2 (never step 1)');
    await click('#sendSheetLater');
    await waitFor('!document.getElementById("sendSheet")', 'Later closes the sheet');
    const inl = '(' + cardOf('Carrier International') + ').querySelector(".reached-line button.send-inline")';
    check(await ev('((' + inl + ' || {}).dataset || {}).send') === 'rest', 'the send button on the Reached line is in the SEND THE REST state (data-send "rest")');
    await ev('window.__setVis(false)'); await ev('window.__setVis(true)');
    await sleep(300);
    check(!(await sheet()), 'after Later, coming back to the app does not reopen it by itself');
    await ev('(' + inl + ').click()');
    await waitFor('document.getElementById("sendSheet")', 'the link reopens the sheet');
    check((await sheet()).step === '2' && await ev('window.__shares.length') === 1, 'it reopens step 2 and shares nothing by itself');
    console.log('Part 4b: the viewer of an open stop with a saved proof, from the send link\'s sheet');
    await click('#sendSheetView');
    await waitFor('document.getElementById("proofViewer") && document.querySelectorAll("#proofViewerList img").length === 2', 'the viewer from the send sheet');
    check(await ev('!!document.getElementById("proofDelete") && document.getElementById("proofDelete").textContent === "Delete this proof"'), 'the viewer has "Delete this proof"');
    await click('#proofViewerClose');
    await ev('(' + inl + ').click()');
    await waitFor('document.getElementById("sendSheet")', 'the sheet again');
    await ev('window.__shareHold = true');
    await click('#sendSheetGo');
    await waitFor('window.__shares.length === 2', 'step 2 (held)');
    const p2 = await ev('window.__shares[1]');
    check(p2.files && p2.files.length === 1 && /_DO_1\.jpg$/.test(p2.files[0].name) && p2.text == null && p2.title == null && p2.keys === 'files', 'payload 2: the remaining file (the DO) with no text and no title', p2);
    await sleep(300);
    check(!(await proofOf('pC')).sentAt && !!(await sheet()), 'sentAt is not set while the step-2 share has not settled; the sheet stays');
    await ev('window.__shareHold = false; window.__release()');
    await waitFor('Proof.listProofs().then((a) => a.some((p) => p.stopKey === "pC" && p.sentAt))', 'sentAt after step 2 settles');
    await waitFor('!document.getElementById("sendSheet") && ((' + inl + ' || {}).dataset || {}).send === "sent"', 'SENT ✓ (data-send "sent"), the sheet closed');
    check(await ev('window.__copied.length') === 1, 'the caption was copied on step 1 only');
    await advance(60000);
    await tapPrimary('Carrier International');
    await waitFor(planStop('pC') + '.status === "done"', 'DONE at C');
    check(!(await ev('!!document.getElementById("proofSheet")')), 'DONE asks for no proof again');
    await openBar();
    const wy2 = await ev('(() => { const r = ' + rowOf('Signed DO: Carrier International') + '; return r ? !!r.querySelector("button[data-act=handin]") : false; })()');
    check(wy2 && (await signed(pC.id)).status === 'with-me', 'Part 2: after DONE the line is still with you, Handed in on it; nothing handed it in', await signed(pC.id));

    console.log('Part 1 path B: "Save & done", then SEND TO GROUP at D (step 1 settles while the page is hidden)');
    await reach('Delta Works');
    await takeProof('Delta Works');
    await click('#proofSave');
    await waitFor(planStop('pD') + '.status === "done" && !document.getElementById("proofSheet")', 'Save & done at D', 20000);
    await sheetAfterDone('D');
    const sendD = '(' + cardOf('Delta Works') + ').querySelector("button.send-group")';
    await waitFor(sendD, 'SEND TO GROUP on D');
    check(await ev('(' + sendD + ').dataset.send') === 'to-send', 'the done card send button is data-send "to-send"');
    await ev('window.__shares = []; window.__setVis(false); true');
    await ev('(' + sendD + ').click()');
    await waitFor('window.__shares.length === 1', 'step 1 at D');
    await waitFor('Proof.listProofs().then((a) => a.some((p) => p.stopKey === "pD" && p.sendStep === 1))', 'step 1 stored at D');
    const pD = await proofOf('pD');
    const p3 = await ev('window.__shares[0]');
    check(p3.files && p3.files.length === 1 && /_item_1\.jpg$/.test(p3.files[0].name) && p3.text === 'Delivered: Delta Works, Fuse' && p3.title == null && p3.keys === 'files,text', 'payload 1 (D): exactly one file plus the caption', p3);
    await sleep(300);
    check(!(await sheet()), 'while the page is hidden no sheet is opened');
    await ev('window.__setVis(true)');
    await waitFor('document.getElementById("sendSheet")', 'the step-2 sheet once the page is visible again');
    check((await sheet()).step === '2' && (await sheet()).go === 'SEND THE REST' && !pD.sentAt, 'back in the app: Step 2 of 2, sentAt still null', pD);
    console.log('  a reload (the phone dropped the page while WhatsApp was open) brings the sheet back');
    await send('Page.navigate', { url: urlA });
    await waitFor('WaypointDebug.S && WaypointDebug.S.plan && document.getElementById("sendSheet")', 'the step-2 sheet after a reload', 15000);
    check((await sheet()).step === '2', 'after the reload: Step 2 of 2');
    await click('#sendSheetLater');
    await waitFor('!document.getElementById("sendSheet")', 'Later (D)');
    await waitFor('(' + sendD + ' || { dataset: {} }).dataset.send === "rest"', 'the done card send button turns data-send "rest"');
    await ev('(' + sendD + ').click()');
    await waitFor('document.getElementById("sendSheet")', 'SEND THE REST on the done card reopens step 2');
    check(await ev('window.__shares.length') === 0, 'reopening shares nothing (not step 1 again)');
    await click('#sendSheetGo');
    await waitFor('window.__shares.length === 1', 'step 2 at D');
    const p4 = await ev('window.__shares[0]');
    check(p4.files && p4.files.length === 1 && /_DO_1\.jpg$/.test(p4.files[0].name) && p4.text == null && p4.title == null && p4.keys === 'files', 'payload 2 (D): the remaining file, no text, no title', p4);
    await waitFor('Proof.listProofs().then((a) => a.some((p) => p.stopKey === "pD" && p.sentAt))', 'sentAt at D after step 2');
    await waitFor('(' + sendD + ' || { dataset: {} }).dataset.send === "sent" && !document.getElementById("sendSheet")', 'data-send "sent" at D');

    console.log('Part 2: a tap as the page comes back is ignored; a real tap hands it in, the line leaves');
    await openBar();
    await ev('window.__setVis(false); window.__setVis(true); (' + rowOf('Signed DO: Carrier International') + ').querySelector("button[data-act=handin]").click(); true');
    await sleep(200);
    check((await signed(pC.id)).status === 'with-me', 'a Handed in tap in the moment the page comes back hands in nothing');
    await sleep(1000);
    await openBar();
    await ev('(' + rowOf('Signed DO: Carrier International') + ').querySelector("button[data-act=handin]").click()');
    await waitFor('WaypointDebug.S.loose.some((x) => x.id === "signeddo_' + pC.id + '" && x.status === "handed")', 'Handed in from the tap');
    await sleep(500);
    const sC = await signed(pC.id);
    const hTo = await ev('(() => { const t = document.getElementById("toast"); return t && !t.hidden ? t.textContent : null; })()');
    const dEv = await ev('(() => { const d = WaypointDebug.S.days["2026-11-29"]; return d.events.filter((e) => e.type === "dropoff").length; })()');
    check(sC.status === 'handed' && sC.handedAt && !(await ev('!!(' + rowOf('Signed DO: Carrier International') + ')')) && /^Handed in/.test(hTo || '') && dEv === 0, 'Handed in: stored, the line leaves With you, the "Handed in · Undo" toast, no drop-off', { sC, hTo, dEv });

    console.log('Road note 112: SEND TO GROUP in the viewer of a sent proof sends it all again, from step 1');
    const sentD = (await proofOf('pD')).sentAt;
    const viewD = async () => { await ev('(' + sendD + ').click()'); await waitFor('document.getElementById("proofViewerSend")', 'the viewer with SEND TO GROUP'); };
    await ev('window.__shares = []; window.__shareReject = true; true');
    await viewD();
    if (process.env.SHOT) { await send('Emulation.setDeviceMetricsOverride', { width: 384, height: 800, deviceScaleFactor: 2, mobile: true }); await sleep(300); const im = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(process.env.SHOT, Buffer.from(im.data, 'base64')); await send('Emulation.clearDeviceMetricsOverride'); }
    await click('#proofViewerSend');
    await waitFor('window.__shares.length === 1 && !document.getElementById("proofViewer")', 'the share opened, the viewer closed');
    await sleep(200);
    check((await proofOf('pD')).sentAt === sentD && (await ev('(' + sendD + ').dataset.send')) === 'sent', 'backed out of the share sheet: still sent, nothing changed');
    await ev('window.__shares = []; window.__shareReject = false; true');
    await viewD();
    await click('#proofViewerSend');
    await waitFor('window.__shares.length === 1', 'step 1 again');
    const again1 = await ev('window.__shares[0]');
    check(again1.files && again1.files.length === 1 && /^Delivered: /.test(again1.text || ''), 'step 1 again: the first photo with the caption', again1);
    await waitFor('document.getElementById("sendSheet") && document.getElementById("sendSheet").dataset.step === "2"', 'the step-2 sheet comes back');
    check((await proofOf('pD')).sentAt == null, 'not sent until step 2 goes');
    await click('#sendSheetGo');
    await waitFor('window.__shares.length === 2', 'step 2 again');
    const again2 = await ev('window.__shares[1]');
    check(again2.files && again2.files.length === 1 && again2.text == null, 'step 2 again: the rest, no text', again2);
    await waitFor('(' + sendD + ' || { dataset: {} }).dataset.send === "sent" && !document.getElementById("sendSheet")', 'sent again');

    console.log('Part 4: Delete this proof (D, from SENT ✓)');
    const u0 = await ev('Proof.usage()');
    await ev('(' + sendD + ').click()');
    await waitFor('document.getElementById("proofViewer") && document.getElementById("proofDelete")', 'the viewer (D)');
    await click('#proofDelete');
    await waitFor('document.getElementById("proofDeleteYes")', 'the confirm step');
    check(await ev('!!document.getElementById("proofDeleteKeep")') && (await proofOf('pD')).state === 'done', 'a confirm step first (Keep / Delete); nothing deleted yet');
    await click('#proofDeleteYes');
    await waitFor('!document.getElementById("proofViewer")', 'the viewer closed after Delete');
    await waitFor('Proof.getProof(' + JSON.stringify(pD.id) + ').then((p) => p && p.state === "void")', 'the proof void');
    const del = await ev('(async () => ({ phs: (await Proof.photosOf(' + JSON.stringify(pD.id) + ')).length, u: await Proof.usage(), sdo: WaypointDebug.S.loose.some((x) => x.id === "signeddo_' + pD.id + '"), stop: ' + planStop('pD') + '.status, job: WaypointDebug.S.jobs.find((j) => j.id === "j2").status, ev: WaypointDebug.S.days["2026-11-29"].events.some((e) => e.type === "done" && e.jobId === "j2"), btn: !!(' + sendD + ') }))()');
    check(del.phs === 0 && del.u.count === u0.count - 1 && del.u.bytes < u0.bytes, 'its photos are removed from storage; it leaves the Settings count (' + u0.count + ' -> ' + del.u.count + ')', { del, u0 });
    check(!del.sdo, 'its Signed DO entry is removed');
    check(del.stop === 'done' && del.job === 'done' && del.ev && !del.btn, 'the delivery\'s own done record is left alone (stop done, job done, the day\'s done event); no SEND on the card', del);

    console.log('Part 7: End day is one tap: the summary, the recap at its top');
    await click('#routeEndDay');
    await waitFor('document.getElementById("closeDay") && document.getElementById("sumLines")', 'End day: the summary');
    const sm = await ev('(() => { const s = document.querySelector(".sheet.summary"), r = document.getElementById("sumLines"), kids = [...s.querySelector("div").children]; return { dayRecap: !!document.getElementById("dayRecap"), idx: kids.indexOf(r), txt: (document.getElementById("sumText") || {}).textContent || "", drop: [...document.querySelectorAll(".sum-dropped")].map((x) => x.textContent), all: s.textContent }; })()');
    check(!sm.dayRecap && sm.idx === 1 && /\nDelivered\n• Carrier International: Panel\n• Delta Works: Fuse(\n|$)/.test(sm.txt), 'no extra sheet: the summary lines (done today) are at the top of the summary (block F)', sm);
    check(sm.drop.length === 0 && !/Signed DO: Carrier International/.test(sm.txt) && !/Signed DO - Carrier International/.test(sm.all) && sm.all.indexOf('()') < 0, 'the Signed DO handed in leaves the summary: no Dropped off line, not under Still with me, never empty brackets', { drop: sm.drop, txt: sm.txt });
    await click('#closeDay');
    await waitFor('document.getElementById("reopenDay")', 'Close day from that same summary');
    check(!page.logs.some((l) => /EXCEPTION/.test(l)), 'no page exceptions (world A)', page.logs);

    // ======================= World B =======================
    console.log('World B (29 Nov 2026 14:38 MYT; lunch from 12:00, 60 min)');
    await send('Page.navigate', { url: 'about:blank' });
    await send('Network.clearBrowserCookies').catch(() => {});
    await send('Storage.clearDataForOrigin', { origin: base, storageTypes: 'all' });
    await send('Page.navigate', { url: base + '/__blank?w=b' }); // same origin, not the app: storage for world B starts empty
    await waitFor('document.readyState === "complete"', 'the blank page');
    await ev('sessionStorage.clear(); localStorage.clear(); true');
    await send('Page.navigate', { url: urlB });
    await waitFor('document.querySelector("#planBtn") && WaypointDebug.S', 'the Plan tab (B)');
    check(await ev('new Date().toISOString()') === '2026-11-29T06:38:00.000Z', 'clock pinned to 14:38');
    console.log('Part 6: a plan at 14:38 assumes no lunch hour');
    await click('#planBtn');
    await waitFor('WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && document.querySelectorAll(".timeline .card.stop").length >= 1', 'the plan at 14:38');
    const ln = await ev('(() => { const p = WaypointDebug.S.plan.result.plans[0], s = p.stops.find((x) => x.placeId === "pCarrier"); return { lunch: p.lunch || null, marker: !!document.getElementById("lunchMarker"), arr: s.arriveAt, start: !!document.getElementById("lunchStart") }; })()');
    const nowB = Date.UTC(2026, 10, 29, 6, 38, 0);
    check(!ln.lunch && !ln.marker, 'no "Lunch break ~14:38-15:38" in the plan', ln);
    check(ln.arr - nowB < 60 * 60000, 'the first stop is not delayed by 60 min (arrives ' + Math.round((ln.arr - nowB) / 60000) + ' min after 14:38)', ln);
    check(ln.start, 'the "Start lunch break" bar stays available');

    console.log('Part 3: the 27 Nov record (open, a newer day exists): Close this day');
    await click('#tabs button[data-tab="settings"]');
    await waitFor('document.getElementById("historyCard")', 'the history card');
    await ev('[...document.querySelectorAll("#historyCard .hist-row")].find((b) => /27 Nov/.test(b.textContent)).click()');
    await waitFor('document.querySelector(".sheet.summary")', 'the 27 Nov summary');
    const s27 = await ev('(() => ({ sub: document.querySelector(".sheet.summary .sum-sub").textContent, btn: (document.getElementById("closePastDay") || {}).textContent || null, close: !!document.getElementById("closeDay") }))()');
    check(/open · read-only/.test(s27.sub) && s27.btn === 'Close this day' && !s27.close, 'its summary ("open · read-only") shows one button "Close this day"', s27);
    check(await ev('WaypointDebug.S.days["2026-11-27"].closed === false'), 'nothing closed it without the tap');
    await click('#closePastDay');
    await waitFor('WaypointDebug.S.days["2026-11-27"].closed === true', 'closed by the tap');
    const c27 = await ev('(async () => { const d = WaypointDebug.S.days["2026-11-27"], st = await WPStore.get("daylogs", "2026-11-27"); return { endedAt: d.endedAt, stored: st.closed && st.endedAt, totals: st.totals, sub: document.querySelector(".sheet.summary .sum-sub").textContent }; })()');
    check(c27.endedAt === '2026-11-27T08:02:00.000Z' && c27.stored === c27.endedAt, 'ended at its last event (the ARRIVED, 16:02 local), never now; saved', c27);
    check(c27.totals && c27.totals.jobsDone === 1 && /closed 27 Nov.* 4:02 pm/.test(c27.sub), 'totals stored; the header reads closed ... 4:02 pm', c27);

    console.log('Part 5: the one-time clean-up of the 29 Nov test ids');
    // put the test's proof (with a photo), its Signed DO entry and its day events in place, then let the clean-up run again
    await ev('(async () => { const b = await (await fetch("favicon-32.png")).blob(); await Proof.putProof({ id: ' + JSON.stringify(C29.proofId) + ', state: "done", dayKey: "2026-11-29", stopKey: "pCarrier", doneAt: "2026-11-29T06:43:00.000Z", placeName: "Carrier International", jobIds: [' + JSON.stringify(C29.jobId) + '], items: [""], photoIds: ["ph_t1"], counts: { item: 0, do: 1 }, sendStep: 1, sentAt: null }); await Proof.putPhoto({ id: "ph_t1", proofId: ' + JSON.stringify(C29.proofId) + ', kind: "do", blob: b, bytes: b.size, takenAt: 1 }); return true; })()');
    await ev('(async () => { await WPStore.set("loose", ' + JSON.stringify(C29.looseId) + ', { id: ' + JSON.stringify(C29.looseId) + ', item: "Signed DO - Carrier International", status: "dropped", droppedAt: "2026-11-29T06:43:39.000Z", droppedPlace: "", signedDo: true, proofId: ' + JSON.stringify(C29.proofId) + ', collectedAt: "2026-11-29T06:43:00.000Z" }); const d = await WPStore.get("daylogs", "2026-11-29"); d.events.push({ t: "2026-11-29T06:43:39.000Z", type: "dropoff", jobId: null, stopId: null, looseId: ' + JSON.stringify(C29.looseId) + ', item: "Signed DO - Carrier International", place: "" }); await WPStore.set("daylogs", "2026-11-29", d); await WPStore.remove("meta", ' + JSON.stringify(C29.flag) + '); return true; })()');
    const before = await ev('(async () => ({ proof: (await Proof.getProof(' + JSON.stringify(C29.proofId) + ')).state, phs: (await Proof.photosOf(' + JSON.stringify(C29.proofId) + ')).length, plan: !!(await WPStore.get("plan", "current")), day: !!(await WPStore.get("daylogs", "2026-11-29")), job: (await WPStore.get("jobs", ' + JSON.stringify(C29.jobId) + ')).status }))()');
    check(before.proof === 'done' && before.phs === 1 && before.plan && before.day && before.job === 'pending', 'the test is in place: proof + photo, plan of only that job, the 29 Nov record, the job pending', before);
    page.info.length = 0;
    await send('Page.navigate', { url: urlB });
    await waitFor('WaypointDebug.S && document.getElementById("tabs")', 'the reload (B)');
    await waitFor('WPStore.get("meta", ' + JSON.stringify(C29.flag) + ')', 'the clean-up record in meta');
    const after = await ev('(async () => ({ proof: (await Proof.getProof(' + JSON.stringify(C29.proofId) + ')).state, phs: (await Proof.photosOf(' + JSON.stringify(C29.proofId) + ')).length, loose: WaypointDebug.S.loose.map((x) => x.id), job: WaypointDebug.S.jobs.find((j) => j.id === ' + JSON.stringify(C29.jobId) + ').status, day: !!(await WPStore.get("daylogs", "2026-11-29")) || !!WaypointDebug.S.days["2026-11-29"], plan: !!WaypointDebug.S.plan || !!(await WPStore.get("plan", "current")), meta: await WPStore.get("meta", ' + JSON.stringify(C29.flag) + '), d27: WaypointDebug.S.days["2026-11-27"].closed }))()');
    check(after.proof === 'void' && after.phs === 0, 'the proof is void, its photos deleted', after);
    check(after.loose.indexOf(C29.looseId) < 0 && after.loose.length === 0, 'the Signed DO entry is removed; nothing (no blank item) moved into With you', after.loose);
    check(after.job === 'cancelled', 'the pending job is cancelled', after.job);
    check(!after.day && after.d27 === true, 'the 2026-11-29 record (every event the test) is deleted; other days untouched', after);
    check(!after.plan, 'the active plan held only that job: cleared', { plan: after.plan, log: after.meta && after.meta.log });
    check(after.meta && after.meta.log && after.meta.log.length === 5 && after.meta.ranAt, 'what it did is saved in meta', after.meta);
    check(page.info.filter((l) => /29 Nov clean-up/.test(l)).length === 5, 'and printed to the console (5 lines)', page.info.filter((l) => /clean-up/.test(l)));
    await send('Page.navigate', { url: urlB });
    await waitFor('WaypointDebug.S && document.getElementById("tabs")', 'a second launch');
    const again = await ev('WPStore.get("meta", ' + JSON.stringify(C29.flag) + ').then((m) => m.ranAt)');
    check(again === after.meta.ranAt, 'it runs once (the second launch leaves the record as it was)');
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

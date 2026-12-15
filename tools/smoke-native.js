#!/usr/bin/env node
/* Mocked browser smoke for block Q: the app inside the Android shell, with tools/fake-capacitor.js standing in for the plugins
 * (no emulator, no network, no real keys).   node tools/smoke-native.js   (set SHOTS=<folder> to also save screenshots)
 * Serves the app from this repo and drives a headless Chrome / Edge over the DevTools protocol at 384 px with MOBILE emulation
 * (touch on). The clock is PINNED (5 Dec 2026 09:00 MYT). TomTom, the page's own geolocation and the clipboard are mocked.
 * World A (a browser, no Capacitor): nothing changes - "(app open)" and the Service worker line stay, no Background location line,
 *   Export JSON still goes through <a download>.
 * World B (the shell): no service worker is registered; notifyAppReady once; the update list is asked for once; first open shows the
 *   location sheet then the notification sheet, with the settled words, one Android prompt each, nothing cut at 384 px; Settings has no
 *   "(app open)", no Service worker line, "Background location: on / off" with Turn off / Turn on, "Notifications: allowed" and a
 *   working Test; Export JSON is written to Download/ and says nothing; a refused write says "Could not save the file" (the toast,
 *   kept on screen until OK).
 *   A day: before the first navigation tap only the page's own watch runs; the WAZE tap starts the plugin's watcher with the settled
 *   notice words; with the page HIDDEN a location at the stop marks Reached and posts "Reached Camozzi Malaysia" / "Collect: Belt";
 *   a tap on it opens the Route tab; Undo of Reached removes it; a REACHED tap posts none. A reload on the running day starts the
 *   watcher again and shows no sheet; a remembered update is NOT swapped in while the day runs. Turn off stops the watcher at once,
 *   Turn on starts it. A delivery proof: SEND TO GROUP shares the photo file with its caption through the Share plugin and the proof
 *   turns to sent; backing out leaves it unsent. End day stops the watcher; Download CSV is written to Download/; with the day closed
 *   the waiting build is swapped in when the app comes back to the foreground.
 * Exit 1 on failure. Needs Node 22+ (global WebSocket / fetch) and Chrome or Edge (set CHROME=<path> to choose one).
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn, spawnSync } = require('child_process');
const { makeCapacitor } = require('./fake-capacitor.js');

const ROOT = path.resolve(__dirname, '..');
const SHOTS = process.env.SHOTS || '';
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

const PIN = Date.UTC(2026, 11, 5, 1, 0, 0); // 5 Dec 2026 09:00 MYT
const HOME = { id: 'home', name: 'Home (Bloomsvale)', address: 'Bloomsvale', lat: 3.076, lng: 101.661, type: 'home', dwellMin: 0, closedWindows: [] };
const place = (id, name, lat, lng, type) => ({ id, name, address: name + ' St', lat, lng, type: type || 'factory', dwellMin: 10, closedWindows: [] });
const job = (id, o) => Object.assign({ id, pickups: [], inHandItem: '', deliveryPlaceId: null, notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null }, o);
// block R. STRAY: every bare text node in the tab that reads "null" or "undefined" (what append() writes for a value that is not a node).
const STRAY = '(() => { const out = []; const w = document.createTreeWalker(document.getElementById("view"), NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { const t = n.textContent.trim(); if (t === "null" || t === "undefined") out.push(t + " in <" + n.parentElement.tagName.toLowerCase() + ">"); } return out; })()';
// PADS: the padding-top the stylesheet gives the two full-height sheets (as written), and what each computes to here (no status-bar inset in a desktop browser).
const PADS = '(() => { const o = {}; for (const s of document.styleSheets) { let rules = []; try { rules = s.cssRules; } catch (e) { continue; } for (const r of rules) { if (r.selectorText === ".sheet.picker") o.picker = r.style.paddingTop; if (r.selectorText === ".sheet.proof-sheet") o.proof = r.style.paddingTop; } }' +
  ' const now = (cls) => { const b = document.createElement("div"); b.className = "backdrop"; b.style.visibility = "hidden"; const e = document.createElement("div"); e.className = cls; b.appendChild(e); document.body.appendChild(b); const v = getComputedStyle(e).paddingTop; b.remove(); return v; };' +
  ' o.pickerNow = now("sheet picker"); o.proofNow = now("sheet proof-sheet"); o.plainNow = now("sheet"); return o; })()';
const CAMOZZI = place('camozzi', 'Camozzi Malaysia Sdn Bhd', 3.14, 101.661, 'supplier');
const SEED = {
  'waypoint:settings:main': { googleKey: '', tomtomKey: 'test-tomtom', seeded: true, defaultLang: 'ms', nav: 'waze', driverName: 'Calvin', autoReach: true, keepScreenOn: false, lunchBreakOn: false, afterStop: 'off', homePlaceId: 'home', proofCaptionFirst: false },
  'waypoint:places:home': HOME,
  'waypoint:places:camozzi': CAMOZZI,
  'waypoint:places:eastern': place('eastern', 'Eastern Press Sdn Bhd', 3.10, 101.70),
  'waypoint:places:carrier': place('carrier', 'Carrier International Sdn Bhd', 3.12, 101.73),
  'waypoint:jobs:jBelt': job('jBelt', { pickups: [{ placeId: 'camozzi', item: 'Belt', done: false }], deliveryPlaceId: 'eastern', createdAt: '2026-12-04T22:00:01.000Z' }),
  'waypoint:jobs:jFuse': job('jFuse', { inHandItem: 'Fuse', deliveryPlaceId: 'carrier', createdAt: '2026-12-04T22:00:02.000Z' }),
};
const UPDATE_LIST = { version: 'smoke999', at: '2026-12-05T00:00:00.000Z', files: [{ file_name: 'index.html', file_hash: 'a'.repeat(64), download_url: 'https://happymale96.github.io/waypoint/index.html' }] };

// TomTom answered inside the page (a straight-line time and length per leg; no request leaves the page). Also used by the emulator
// driver (native/tools/run-native.js), which injects it into the real app's page together with SEED.
const TT_MOCK = `  const km = (a, b) => { const r = Math.PI / 180, dl = (b.lat - a.lat) * r, dg = (b.lng - a.lng) * r;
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
  };`;

// shell = true: window.Capacitor is the stand-in (location and notifications not asked yet); false: a plain browser
const INIT = (shell) => `(() => {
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
  window.__swReg = 0;
  try { Object.defineProperty(Navigator.prototype, 'serviceWorker', { configurable: true, get() { return { controller: null, addEventListener() {}, register() { window.__swReg++; return new Promise(() => {}); } }; } }); } catch (e) { /* ignore */ }
  ${shell ? 'window.Capacitor = (' + makeCapacitor.toString() + ')(JSON.parse(sessionStorage.getItem("__cap") || "{}"));' : ''}
  window.__vis = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get() { return window.__vis; } });
  window.__setVis = (v) => { window.__vis = v; document.dispatchEvent(new Event('visibilitychange')); return true; };
  window.__gps = { lat: ${HOME.lat}, lng: ${HOME.lng}, accuracy: 20 };
  window.__watch = { on: 0, off: 0 };
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
    getCurrentPosition(ok) { setTimeout(() => ok({ coords: { latitude: window.__gps.lat, longitude: window.__gps.lng, accuracy: window.__gps.accuracy, speed: 3 }, timestamp: Date.now() }), 0); },
    watchPosition() { window.__watch.on++; return 100 + window.__watch.on; }, clearWatch() { window.__watch.off++; },
  } });
  ${shell ? '' : "try { navigator.permissions.query = async () => ({ state: 'granted', addEventListener() {} }); } catch (e) { /* ignore */ }"}
  window.open = () => null;
  document.addEventListener('click', (e) => { const a = e.target && e.target.closest && e.target.closest('a[target="_blank"]'); if (a) e.preventDefault(); }, true); // WAZE / MAPS links: the tap counts, nothing opens
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied = (window.__copied || []).concat([t]); } } });
  window.__downloads = [];
  const realAClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute('download')) { window.__downloads.push(this.getAttribute('download')); return; } return realAClick.call(this); };
  ${TT_MOCK}
  const jpeg = async (w, h, fill) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); g.fillStyle = fill; g.fillRect(0, 0, w, h); g.fillStyle = '#222'; g.fillRect(w / 5, h / 5, w / 2, h / 8); return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9)); };
  window.__feedItem = async () => { const b = await jpeg(1600, 1200, 'rgb(255, 220, 0)'); const dt = new DataTransfer(); dt.items.add(new File([b], 'IMG_1.jpg', { type: 'image/jpeg' }));
    const inp = document.getElementById('proofFile'); inp.files = dt.files; inp.dispatchEvent(new Event('change')); return true; };  window.__updFetch = 0; window.__updList = null;
  const tt = window.fetch;
  window.fetch = async (url, init) => {
    const u = String(url && url.url || url);
    if (u.indexOf('/update.json') >= 0) { window.__updFetch++; return window.__updList ? json(window.__updList) : new Response('not found', { status: 404 }); }
    return tt(url, init);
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
      if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404, { 'Content-Type': 'text/html' }); res.end('<!doctype html><title>404</title>not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      fs.createReadStream(f).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}
const CDP_WAIT = 90000;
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
  // block AI: a DevTools call that never answers (the hang after test 60, block T) fails after CDP_WAIT instead of hanging the run
  const send = (method, params) => new Promise((res, rej) => {
    const i = ++id;
    const timer = setTimeout(() => { if (pending.delete(i)) rej(new Error('DevTools call got no answer in ' + (CDP_WAIT / 1000) + ' s: ' + method)); }, CDP_WAIT);
    pending.set(i, { res: (v) => { clearTimeout(timer); res(v); }, rej: (e) => { clearTimeout(timer); rej(e); } });
    ws.send(JSON.stringify({ id: i, method, params: params || {} }));
  });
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
    let initId = (await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT(false) })).identifier;
    const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('page error: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; };
    const waitFor = async (expr, what, ms) => { const end = Date.now() + (ms || 10000); while (Date.now() < end) { if (await ev('(async () => !!(await (' + expr + ')))()').catch(() => false)) return true; await sleep(100); } throw new Error('timeout waiting for ' + what); };
    const click = (sel) => ev('(() => { const e = document.querySelector(' + JSON.stringify(sel) + '); if (!e) throw new Error("no " + ' + JSON.stringify(sel) + '); e.click(); return true; })()');
    const clickText = (t) => ev('(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent === ' + JSON.stringify(t) + '); if (!b) throw new Error("no button " + ' + JSON.stringify(t) + '); b.click(); return true; })()');
    const advance = (ms) => ev('window.__advance(' + ms + ')');
    const stopsX = 'WaypointDebug.S.plan.result.plans[0].stops';
    const planStop = (pid) => stopsX + '.find((s) => s.placeId === ' + JSON.stringify(pid) + ')';
    const idxOf = (pid) => ev(stopsX + '.findIndex((s) => s.placeId === ' + JSON.stringify(pid) + ')');
    const cardSel = async (pid) => '.timeline .card.stop[data-i="' + (await idxOf(pid)) + '"]'; // by data-i (plan index), never by position
    const primarySel = async (pid) => (await cardSel(pid)) + ' .stop-btns button.ok';
    const primaryText = async (pid) => ev('(document.querySelector(' + JSON.stringify(await primarySel(pid)) + ') || {}).textContent');
    const ttQuiet = () => waitFor('!WaypointDebug.S.busy && !WaypointDebug.S.loc.busy && performance.now() - (window.__lastTT || 0) > 1500', 'the TomTom queue to go quiet', 20000);
    const tab = async (name) => { await click('#tabs button[data-tab="' + name + '"]'); await sleep(200); };
    const touch = async (sel) => { // a REAL touch (CDP touchStart + touchEnd at the element's centre)
      const c = await ev('(() => { const e = document.querySelector(' + JSON.stringify(sel) + '); if (!e) throw new Error("no " + ' + JSON.stringify(sel) + '); e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()');
      await sleep(150);
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: c.x, y: c.y }] });
      await sleep(60);
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(150);
    };
    const shot = async (name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64')); };
    const cap = (p, m) => ev('Capacitor.__.calls(' + JSON.stringify(p) + (m ? ', ' + JSON.stringify(m) : '') + ').map((x) => x.o)');
    const flags = () => ev('JSON.parse(localStorage.getItem("waypoint-native") || "{}")');
    const bannerText = () => ev('(() => { const b = document.getElementById("banner"); return b && !b.hidden ? b.firstChild.textContent : null; })()');
    const toastText = () => ev('(() => { const t = document.getElementById("toast"); return t && !t.hidden ? t.textContent : null; })()');
    const load = async () => { await send('Page.navigate', { url: base + '/index.html' }); await waitFor('document.querySelector("#tabs") && window.WaypointDebug && WaypointDebug.S.settings', 'the app'); await sleep(400); };
    // nothing inside a sheet is cut or wider than the sheet; its two buttons sit on one row
    const sheetInfo = (id) => ev('(() => { const s = document.getElementById(' + JSON.stringify(id) + '); if (!s) return null; const r = s.getBoundingClientRect(); const b = [...s.querySelectorAll(".sticky-actions button")];' +
      ' const cut = [...s.querySelectorAll("h3, p, button")].filter((e) => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > r.right + 0.5 || e.getBoundingClientRect().left < r.left - 0.5).length;' +
      ' return { title: s.querySelector("h3").textContent, body: s.querySelector(".native-body").textContent, hint: s.querySelector(".native-hint").textContent, btns: b.map((x) => x.textContent), primary: b.map((x) => x.classList.contains("primary")),' +
      ' sameRow: b.length === 2 && Math.abs(b[0].getBoundingClientRect().top - b[1].getBoundingClientRect().top) < 1, btnH: b.map((x) => Math.round(x.getBoundingClientRect().height)), cut, bottom: Math.round(r.bottom), top: Math.round(r.top), vh: innerHeight }; })()');

    // ======================= World A: a browser =======================
    console.log('World A: a browser (no Capacitor) - nothing changes');
    await load();
    check(await ev('Native.inShell === false && (typeof navigator.share === "undefined" || /\\[native code\\]/.test(String(navigator.share)))'), 'Native.inShell is false; no share stand-in');
    await waitFor('window.__swReg === 1', 'the service worker registration');
    check(true, 'the service worker is registered as before');
    await tab('settings');
    check(await ev('document.getElementById("autoReach").parentElement.textContent.trim()') === "Mark Reached automatically when I'm within 150 m and stopped (app open)", 'the auto-Reached tick box keeps "(app open)" (150 m since item 62)');
    check(await ev('!!document.getElementById("swBuild") && !document.getElementById("bgLine")'), 'the Service worker line is there; no Background location line');
    check((await ev(STRAY)).length === 0, 'browser Settings: no stray "null" or "undefined" on the tab', await ev(STRAY));
    await waitFor('document.getElementById("proofLine") && document.getElementById("proofLine").textContent !== "Checking…"', 'the browser proof line');
    const plA = await ev('(() => { const e = document.getElementById("proofLine"); return e && e.textContent !== "Checking…" ? e.textContent : null; })()');
    check(/ · kept 2 years · storage: (protected|not protected)$/.test(plA || ''), 'item 58: the browser proof line keeps "· storage: …"', plA);
    { const p = await ev(PADS); check(p.picker === 'calc(14px + env(safe-area-inset-top))' && p.proof === 'calc(14px + env(safe-area-inset-top))' && p.pickerNow === '14px' && p.proofNow === '14px' && p.plainNow === '14px', 'the two full-height sheets pad their top by 14px + the status-bar inset (14px here); a plain sheet keeps 14px', p); }
    await clickText('Export JSON');
    await waitFor('window.__downloads.length === 1', 'the <a download>');
    check(/^waypoint-2026-12-05\.json$/.test((await ev('window.__downloads'))[0]) && (await bannerText()) === null, 'Export JSON: an <a download> named waypoint-2026-12-05.json, no notice');
    check(await ev('!document.querySelector(".backdrop")'), 'no sheet opens by itself');

    // ======================= World B: the shell =======================
    console.log('World B: the Android shell (plugins stood in), first open');
    await send('Page.navigate', { url: 'about:blank' });
    await send('Storage.clearDataForOrigin', { origin: base, storageTypes: 'all' });
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: initId });
    initId = (await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT(true) })).identifier;
    await load();
    check(await ev('Native.inShell === true && window.__swReg === 0'), 'Native.inShell is true; NO service worker is registered');
    await waitFor('Capacitor.__.state.ready === 1', 'notifyAppReady');
    check((await cap('CapacitorUpdater', 'notifyAppReady')).length === 1, 'notifyAppReady is called once after the app has drawn');
    await waitFor('window.__updFetch === 1', 'the update list request');
    check((await cap('CapacitorUpdater', 'download')).length === 0 && (await cap('CapacitorUpdater', 'set')).length === 0, 'the update list is asked for once; no list there -> nothing downloaded, nothing swapped');
    const ch = await ev('Capacitor.__.channels.map((c) => c.name).sort().join(" | ")');
    check(ch === 'Other | Reached a stop | Send reminders', 'notification channels, every one the plugin holds: "Reached a stop", "Send reminders" and its own one renamed "Other" (no "Default")', ch);
    { const del = await cap('LocalNotifications', 'deleteChannel'); check(del.length === 0, 'no notification channel is deleted at start', del); }

    await waitFor('document.getElementById("bgSheet")', 'the location sheet');
    if (SHOTS) await sleep(3300); // a load-time message closes first
    const s1 = await sheetInfo('bgSheet');
    check(s1.title === 'Mark Reached in the background', 'location sheet title', s1.title);
    check(s1.body === 'Waypoint reads your location while a day is running, even when you are in another app or the phone is locked, so it can mark Reached when you arrive at a stop. It does this only from your first navigation tap until End day. Swiping Waypoint away from recent apps stops it until you open it again.', 'location sheet body, word for word', s1.body);
    check(s1.hint === 'Next, choose "While using the app".', 'location sheet hint', s1.hint);
    check(s1.btns.join('|') === 'Not now|Turn on' && s1.primary.join() === 'false,true' && s1.sameRow, 'buttons "Not now" (plain, left) and "Turn on" (primary, right) on one row', s1);
    check(s1.cut === 0 && s1.bottom <= s1.vh && s1.top >= 0, 'nothing in the sheet is cut at 384 px and it fits the screen', s1);
    await shot('q-1-location-sheet');
    check((await cap('BackgroundGeolocation', 'requestPermissions')).length === 0, 'Android is not asked before his tap');
    await click('.backdrop'); await sleep(200);
    check(await ev('!!document.getElementById("bgSheet")'), 'a tap outside the sheet does not close it');
    await touch('#bgSheet [data-act="turn-on"]');
    await waitFor('document.getElementById("noteSheet")', 'the notification sheet');
    check((await cap('BackgroundGeolocation', 'requestPermissions')).length === 1 && !(await ev('!!document.getElementById("bgSheet")')), 'Turn on: ONE location prompt, the sheet closes');
    const f1 = await flags();
    check(f1.locAsked === true && f1.bg === true, 'answered "While using the app": Background location is on', f1);
    const s2 = await sheetInfo('noteSheet');
    check(s2.title === 'Notify you at each stop' && s2.body === 'Waypoint posts a notification when it marks Reached. One tap on it opens that stop.' && s2.hint === 'Next, choose "Allow".', 'notification sheet: title, body and hint word for word', s2);
    check(s2.btns.join('|') === 'Not now|Turn on' && s2.sameRow && s2.cut === 0, 'notification sheet: the same two buttons, nothing cut', s2);
    if (SHOTS) await sleep(300);
    await shot('q-2-notification-sheet');
    await touch('#noteSheet [data-act="turn-on"]');
    await waitFor('!document.querySelector(".backdrop")', 'the sheets to close');
    check((await cap('LocalNotifications', 'requestPermissions')).length === 1 && (await flags()).noteAsked === true, 'Turn on: ONE notification prompt');

    console.log('World B: Settings');
    await tab('settings');
    check(await ev('document.getElementById("autoReach").parentElement.textContent.trim()') === "Mark Reached automatically when I'm within 150 m and stopped", 'the auto-Reached tick box has no "(app open)"');
    check(await ev('!document.getElementById("swBuild")') && /L-Tech Waypoint v.* · build [0-9a-f]{8}$/.test(await ev('[...document.querySelectorAll("#view > .muted")].map((e) => e.textContent).find((t) => /build/.test(t))')), 'no Service worker line; the build stamp stays');
    check((await ev(STRAY)).length === 0, 'native Settings: no stray "null" or "undefined" on the tab (item 56)', await ev(STRAY));
    await waitFor('document.getElementById("proofLine") && document.getElementById("proofLine").textContent !== "Checking…"', 'the native proof line');
    const plB = await ev('(() => { const e = document.getElementById("proofLine"); return e && e.textContent !== "Checking…" ? e.textContent : null; })()');
    check(/^\d+ (delivery|deliveries) · \d+\.\d MB on this phone · kept 2 years$/.test(plB || '') && !/storage|protected/.test(plB || ''), 'item 58: the native proof line ends at "kept 2 years"', plB);
    { const last = await ev('(() => { const v = document.getElementById("view"); const n = v.lastChild; return { text: n && n.textContent, el: !!(n && n.nodeType === 1) }; })()');
      check(last.el && /^L-Tech Waypoint v.* · build [0-9a-f]{8}$/.test(last.text), 'the build line is the last thing on the native Settings tab', last); }
    { const p = await ev(PADS); check(p.picker === 'calc(14px + env(safe-area-inset-top))' && p.proof === 'calc(14px + env(safe-area-inset-top))' && p.pickerNow === '14px' && p.proofNow === '14px', 'the shell gets the same sheet padding rule (item 57)', p); }
    const bgLine = () => ev('document.getElementById("bgLine").textContent + " [" + document.getElementById("bgBtn").textContent + "]"');
    check(await bgLine() === 'Background location: on [Turn off]', 'Settings: "Background location: on" with Turn off', await bgLine());
    const row = await ev('(() => { const r = document.querySelector(".bg-row"), l = document.getElementById("bgLine"), b = document.getElementById("bgBtn"), c = document.getElementById("reachedCard").getBoundingClientRect(); return { oneLine: l.getBoundingClientRect().height < 30, inCard: b.getBoundingClientRect().right <= c.right, in: !!r.closest("#reachedCard") }; })()');
    check(row.oneLine && row.inCard && row.in, 'the line sits in the Reached card, on one line, the button inside the card', row);
    await ev('document.getElementById("reachedCard").scrollIntoView({ block: "center" })'); await shot('q-3-settings-reached-card');
    check(await ev('document.getElementById("notifyLine").textContent') === 'Notifications: allowed' && !(await ev('document.getElementById("notifyTest").disabled')), '"Notifications: allowed", Test enabled');
    await touch('#notifyTest');
    await waitFor('Capacitor.__.delivered.some((d) => d.title === "Test notification")', 'the test notification');
    check((await ev('Capacitor.__.delivered.find((d) => d.title === "Test notification").channelId')) === 'reminders', 'Test posts on the "Send reminders" channel');
    await touch('#bgBtn');
    check(await bgLine() === 'Background location: off [Turn on]' && (await flags()).bg === undefined, 'Turn off -> "Background location: off" with Turn on', await bgLine());
    await touch('#bgBtn');
    check(await bgLine() === 'Background location: on [Turn off]' && !(await ev('!!document.querySelector(".backdrop")')) && (await cap('BackgroundGeolocation', 'requestPermissions')).length === 1, 'Turn on with the phone\'s permission still granted: straight back on, no sheet, no prompt');
    await ev('Capacitor.__.state.loc = "denied"; window.__setVis("hidden"); window.__setVis("visible")');
    await waitFor('document.getElementById("bgLine").textContent === "Background location: off"', 'the line to follow the phone');
    check(true, 'permission taken away in Android settings: the line reads off when the app comes back');
    await ev('Capacitor.__.state.loc = "prompt"');
    await touch('#bgBtn');
    await waitFor('document.getElementById("bgSheet")', 'the location sheet from Settings');
    await touch('#bgSheet [data-act="turn-on"]');
    await waitFor('!document.querySelector(".backdrop") && document.getElementById("bgLine").textContent === "Background location: on"', 'on again');
    check((await cap('BackgroundGeolocation', 'requestPermissions')).length === 2, 'Turn on without the permission: the location sheet, then one prompt, then on');

    console.log('World B: saving files');
    await clickText('Export JSON');
    await waitFor('Capacitor.__.calls("Filesystem", "writeFile").length === 1', 'the write');
    const wj = (await cap('Filesystem', 'writeFile'))[0];
    check(wj.path === 'Download/waypoint-2026-12-05.json' && wj.directory === 'EXTERNAL_STORAGE' && (await ev('window.__downloads.length')) === 0, 'Export JSON: written to Download/waypoint-2026-12-05.json, no <a download>', wj);
    const exported = await ev('JSON.parse(decodeURIComponent(escape(atob(Capacitor.__.files["EXTERNAL_STORAGE/Download/waypoint-2026-12-05.json"]))))');
    check(exported.app === 'waypoint' && exported.places.length === 4 && exported.jobs.length === 2 && !('tomtomKey' in exported.settings), 'the file is the export itself (4 places, 2 jobs, no keys)');
    await sleep(300);
    check((await bannerText()) === null && (await toastText()) === 'Saved to Download', 'item 63: a save that works shows "Saved to Download"', await toastText());
    await sleep(3200);
    check((await toastText()) === null, 'item 63: it closes by itself after 3 s');
    await ev('Capacitor.__.state.fsFail = ["*"]');
    await clickText('Export JSON');
    await waitFor('(() => { const t = document.getElementById("toast"); return t && !t.hidden; })()', 'the notice');
    check((await toastText()) === 'Could not save the file · OK' && (await ev('document.querySelector("#toast button").textContent')) === 'OK', 'a refused write: "Could not save the file" with OK');
    const tv = await ev('(() => { const r = document.getElementById("toast").getBoundingClientRect(), b = document.querySelector("#toast button").getBoundingClientRect(); return { onScreen: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth, h: Math.round(r.height), btn: b.right <= r.right && b.bottom <= r.bottom }; })()');
    check(tv.onScreen && tv.btn && tv.h < 90, 'the notice is on screen where he tapped (the bottom of Settings), OK inside it', tv);
    await shot('q-4-could-not-save');
    await sleep(3600);
    check((await toastText()) === 'Could not save the file · OK', 'it waits for a tap (still there after the 3 s a plain message lasts)');
    await touch('#toast button');
    check((await toastText()) === null && (await bannerText()) === null, 'OK closes it');
    await ev('Capacitor.__.state.fsFail = []');

    console.log('World B: a day - the watcher starts at the first navigation tap');
    await ev('window.__updList = ' + JSON.stringify(UPDATE_LIST) + '; Native.update.check("x")');
    await waitFor('JSON.parse(localStorage.getItem("waypoint-native")).pending', 'the update to be remembered');
    check((await cap('CapacitorUpdater', 'download'))[0].version === 'smoke999' && (await cap('CapacitorUpdater', 'set')).length === 0, 'a newer build on the list: downloaded and remembered, not swapped in');
    await tab('plan');
    await click('#planBtn');
    await waitFor('WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && !WaypointDebug.S.busy && document.querySelectorAll(".timeline .card.stop").length >= 3', 'the live route', 60000);
    await ttQuiet();
    check(await ev('WaypointDebug.bgWanted() === false && Native.bg.running() === false') && (await cap('BackgroundGeolocation', 'addWatcher')).length === 0, 'planned, not started: no background watcher');
    await waitFor('window.__watch.on >= 1', 'the page\'s own watch');
    check(true, 'the page\'s own watch runs (the location-permission stand-in answered "granted")');
    const off0 = await ev('window.__watch.off');
    await touch((await cardSel('camozzi')) + ' a[target="_blank"]');
    await waitFor('Native.bg.running()', 'the watcher');
    const aw = (await cap('BackgroundGeolocation', 'addWatcher'))[0];
    check(aw.backgroundTitle === 'Waypoint · day in progress' && aw.backgroundMessage === 'Marks Reached when you arrive' && aw.requestPermissions === false, 'the WAZE tap starts the watcher: "Waypoint · day in progress" / "Marks Reached when you arrive"', aw);
    check(await ev('WaypointDebug.bgWanted() === true') && (await ev('window.__watch.off')) > off0, 'the page\'s own watch is cleared: one watch only');

    console.log('World B: hidden (another app in front, or the phone locked)');
    await ev('WaypointDebug.S.tab = "plan"; WaypointDebug.render(); window.__setVis("hidden")');
    check(await ev('Native.bg.running()') && (await cap('BackgroundGeolocation', 'removeWatcher')).length === 0, 'hidden: the watcher keeps running');
    await ev('Capacitor.__.fix(3.20, 101.60, { speed: 14 })');
    check(await ev(planStop('camozzi') + '.reachedAt == null'), 'a location on the road marks nothing');
    await ev('Capacitor.__.fix(' + CAMOZZI.lat + ', ' + CAMOZZI.lng + ', { speed: 9 })');
    check(await ev(planStop('camozzi') + '.reachedAt == null'), 'at the stop but still moving (9 m/s): not yet');
    // item 62: still (below 1.4 m/s) for 30 s: a still fix stamped 30 s ago, then one now
    const stillFrom = await ev('Date.now() - 30000');
    await ev('Capacitor.__.fix(' + CAMOZZI.lat + ', ' + CAMOZZI.lng + ', { speed: 0.3, time: ' + stillFrom + ' })');
    check(await ev(planStop('camozzi') + '.reachedAt == null'), 'at the stop and still, but not yet for 30 s: not yet');
    await ev('Capacitor.__.fix(' + CAMOZZI.lat + ', ' + CAMOZZI.lng + ', { speed: 0.3 })');
    await waitFor(planStop('camozzi') + '.reachedAt != null', 'Reached while hidden');
    check(await ev(planStop('camozzi') + '.reachedAt') === stillFrom, 'item 62: the Reached time is when he stopped (30 s before it fired)');
    check(await ev(planStop('camozzi') + '.reachedSource') === 'auto', 'at the stop and stopped: Reached is marked with the page hidden (auto)');
    await waitFor('Capacitor.__.delivered.some((d) => /^Reached /.test(d.title))', 'the arrival notification');
    const an = await ev('Capacitor.__.delivered.find((d) => /^Reached /.test(d.title))');
    check(an.title === 'Reached Camozzi Malaysia' && an.body === 'Collect: Belt' && an.channelId === 'reached' && an.extra.stopId === 'camozzi', 'arrival notification "Reached Camozzi Malaysia" / "Collect: Belt" on the "Reached a stop" channel', an);
    await ev('Capacitor.__.fix(' + CAMOZZI.lat + ', ' + CAMOZZI.lng + ', { speed: 0 })');
    check((await cap('LocalNotifications', 'schedule')).filter((o) => /^Reached /.test(o.notifications[0].title)).length === 1, 'a second location at the same stop posts no second notification');
    await ev('Capacitor.__.tap(' + an.id + '); window.__setVis("visible")');
    await waitFor('WaypointDebug.S.tab === "route"', 'the Route tab');
    const inView = await ev('(() => { const c = document.querySelector(' + JSON.stringify(await cardSel('camozzi')) + ').getBoundingClientRect(); return c.top >= 0 && c.bottom <= innerHeight; })()');
    check(inView, 'a tap on it opens the Route tab with that stop\'s card in view');
    await shot('q-5-after-notification-tap');
    // Undo of Reached removes a notification still showing; a REACHED tap posts none
    await ev('Native.reached.post("camozzi", Native.arrivalText("Camozzi Malaysia", [{ kind: "pickup", item: "Belt" }], false))');
    await waitFor('Capacitor.__.delivered.some((d) => /^Reached /.test(d.title))', 'the notification again');
    await touch((await cardSel('camozzi')) + ' .reached-line [aria-label="Undo reached"]');
    await waitFor(planStop('camozzi') + '.reachedAt == null && !Capacitor.__.delivered.some((d) => /^Reached /.test(d.title))', 'Undo of Reached to remove the notification');
    check(true, 'Undo of Reached removes the arrival notification');
    await ttQuiet();
    await touch(await primarySel('camozzi'));
    await waitFor(planStop('camozzi') + '.reachedAt != null', 'REACHED by tap');
    await sleep(300);
    check(!(await ev('Capacitor.__.delivered.some((d) => /^Reached /.test(d.title))')), 'a REACHED tap posts no notification');

    console.log('World B: the app reopened on the running day');
    await ev('sessionStorage.setItem("__cap", JSON.stringify({ loc: "granted", note: "granted" }))');
    await load();
    await waitFor('Native.bg.running()', 'the watcher after a reload');
    check((await cap('BackgroundGeolocation', 'addWatcher')).length === 1 && !(await ev('!!document.querySelector(".backdrop")')), 'reopened on a running day: the watcher starts again by itself, no sheet');
    check((await cap('CapacitorUpdater', 'set')).length === 0 && (await flags()).pending.version === 'smoke999', 'the remembered update is NOT swapped in while the day is running');
    await tab('settings');
    await touch('#bgBtn');
    await waitFor('!Native.bg.running()', 'the watcher to stop');
    const rm = await cap('BackgroundGeolocation', 'removeWatcher');
    check(rm.length === 1 && rm[0].id === '1' && await bgLine() === 'Background location: off [Turn on]', 'Turn off on a running day: the watcher is removed at once (by its own id)', rm);
    await touch('#bgBtn');
    await waitFor('Native.bg.running()', 'the watcher to start');
    check((await cap('BackgroundGeolocation', 'addWatcher')).length === 2, 'Turn on: the watcher starts again');

    console.log('World B: a delivery proof through the Share plugin');
    await tab('route');
    await ttQuiet();
    await touch(await primarySel('carrier'));
    await waitFor(planStop('carrier') + '.reachedAt != null', 'Carrier reached');
    await advance(3 * 60000); await ttQuiet();
    check(await primaryText('carrier') === '📷 PROOF', 'Carrier International: 📷 PROOF');
    await touch(await primarySel('carrier'));
    await waitFor('document.getElementById("proofSheet")', 'the proof sheet');
    await ev('window.__feedItem()');
    await waitFor('document.querySelectorAll("#proofThumbs .proof-thumb").length === 1', 'the item photo', 15000);
    await waitFor('Capacitor.__.calls("Filesystem", "writeFile").some((x) => x.o.directory === "EXTERNAL_STORAGE" && /\\.jpg$/.test(x.o.path))', 'the photo copy', 15000);
    const copies = (await cap('Filesystem', 'writeFile')).filter((o) => o.directory === 'EXTERNAL_STORAGE' && /^Download\/.*\.jpg$/.test(o.path));
    check(copies.length === 1 && (await bannerText()) === null, 'the photo copy is written to Download/ (silently)', copies.map((o) => o.path));
    await touch('#proofSave');
    await waitFor('document.getElementById("sendSheetGo")', 'the send sheet after DONE', 15000);
    await ev('Capacitor.__.state.shareCancel = true');
    await touch('#sendSheetGo');
    await waitFor('Capacitor.__.calls("Share", "share").length === 1', 'the share call');
    await sleep(400);
    const pOf = 'Proof.listProofs().then((a) => a.find((p) => p.stopKey === "carrier" && p.state === "done"))';
    check((await ev(pOf)).sentAt == null && await ev('!!document.getElementById("sendSheetGo")'), 'backed out of the share sheet: the proof stays unsent, the sheet stays');
    await ev('Capacitor.__.state.shareCancel = false');
    await touch('#sendSheetGo');
    await waitFor(pOf + '.then((p) => !!p.sentAt)', 'the proof to turn to sent');
    const sh = (await cap('Share', 'share'))[1];
    check(sh.text === 'Delivered: Carrier International, Fuse' && sh.files.length === 1 && /^file:\/\/\/.*\/share\/.+\.jpg$/.test(sh.files[0]), 'SEND TO GROUP: one photo file from the cache folder + the caption "Delivered: Carrier International, Fuse"', sh);
    check((await cap('Filesystem', 'writeFile')).some((o) => o.directory === 'CACHE' && /^share\//.test(o.path)), 'the photo was written to the app\'s cache folder first');
    await waitFor('!document.getElementById("sendSheetGo")', 'the send sheet to close');
    check(await ev('document.querySelector(' + JSON.stringify(await cardSel('carrier')) + ' + "") !== null') && (await ev('(document.querySelector(' + JSON.stringify((await cardSel('carrier')) + ' [data-send]') + ') || {}).dataset.send')) === 'sent', 'the done card shows the proof as sent');

    console.log('World B: End day');
    await ev('WaypointDebug.S.plan && true');
    await click('#routeEndDay');
    await waitFor('document.getElementById("closeDay")', 'the summary with Close day', 15000);
    await click('#closeDay');
    await waitFor('!Native.bg.running()', 'the watcher to stop at End day', 15000);
    check((await cap('BackgroundGeolocation', 'removeWatcher')).length === 2, 'End day removes the watcher (the tracking notice goes)');
    check(await ev('WaypointDebug.bgWanted() === false'), 'no tracking after End day');
    const before = (await cap('Filesystem', 'writeFile')).length;
    await clickText('Download CSV');
    await waitFor('Capacitor.__.calls("Filesystem", "writeFile").length === ' + (before + 1), 'the CSV write');
    const wc = (await cap('Filesystem', 'writeFile')).pop();
    check(wc.path === 'Download/waypoint-2026-12-05.csv' && wc.directory === 'EXTERNAL_STORAGE', 'Download CSV: written to Download/waypoint-2026-12-05.csv', wc);
    // the day is closed: back in the foreground with nothing open, the waiting build is swapped in (the stand-in has lost that bundle
    // in the reload above, so its set() refuses; the call itself is what is checked)
    await ev('[...document.querySelectorAll(".backdrop")].forEach((b) => b.remove())');
    check((await cap('CapacitorUpdater', 'set')).length === 0, 'no swap while the summary sheet was open');
    await ev('window.__setVis("hidden"); window.__setVis("visible")');
    await waitFor('Capacitor.__.calls("CapacitorUpdater", "set").length === 1', 'the swap after End day');
    check(true, 'after End day, back in the foreground: set() is called for the waiting build');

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
if (require.main === module) main(); else module.exports = { SEED, TT_MOCK };

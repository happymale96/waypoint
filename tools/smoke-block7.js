#!/usr/bin/env node
/* Mocked browser smoke for block 7 (21 Dec 2026): road note 118 (his own collection lines show the full item, the rest the short
 * form) and the time window first on a collection row.
 *   node tools/smoke-block7.js
 * The harness of tools/smoke-blockac.js (PINNED clock 2 Dec 2026 08:00 MYT, TomTom mocked, 384 px, MOBILE, touch on). World: two
 * collection jobs for Delta Press (a gas spring with sizes and a part code, collect after 2:00 pm; a switch with a code), one in-hand
 * job for Omega Works (a regulator with a code) and one loose item with him (a cylinder with a code). All names invented.
 * Checks: Plan rows (full item, the left-out part in b.item-code, the window first, 48..56 px, line 2 one line), the in-hand row short,
 * the Route collect line full and the delivery line short, the With you row full. Exit 1 on failure.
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
  'waypoint:places:gs': place('gs', 'Alpha Spring Works', 3.10, 101.661, 'supplier'),
  'waypoint:places:ck': place('ck', 'Beta Pneumatic', 3.12, 101.661, 'supplier'),
  'waypoint:places:dp': place('dp', 'Delta Press Sdn Bhd', 3.16, 101.661),
  'waypoint:places:ow': place('ow', 'Omega Works Sdn Bhd', 3.07, 101.70),
  'waypoint:jobs:jGas': job('jGas', { pickups: [pk('gs', '2 pcs Gas Spring 350N 400mm GS-19-400-350N')], deliveryPlaceId: 'dp', arriveAfter: '14:00', timeWhich: 'collect', createdAt: '2026-12-02T00:00:01.000Z' }),
  'waypoint:jobs:jSw': job('jSw', { pickups: [pk('ck', '10 pcs Contoh Switch SW-T0H')], deliveryPlaceId: 'dp', createdAt: '2026-12-02T00:00:02.000Z' }),
  'waypoint:jobs:jReg': job('jReg', { inHandItem: '1 pc Acme Regulator X174BRP', deliveryPlaceId: 'ow', createdAt: '2026-12-02T00:00:03.000Z' }),
  'waypoint:loose:loose_cyl': { id: 'loose_cyl', item: '1 pc Festo Cylinder DNC-50-40-PPV-A', notes: '', collectedFrom: 'Alpha Spring Works', collectedAt: '2026-12-02T00:00:00.000Z', status: 'with-me' },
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

    console.log('World: 2 Dec 2026 08:00 MYT - three jobs, one item with him');
    await send('Page.navigate', { url: base + '/index.html' });
    await waitFor('document.querySelector("#planBtn") && window.WaypointDebug', 'the Plan tab');
    for (const font of ['Roboto', 'Inter']) {
      await ev('(() => { let s = document.getElementById("__font"); if (!s) { s = document.createElement("style"); s.id = "__font"; document.head.append(s); } s.textContent = "html, body, body * { font-family: ' + font + ', sans-serif !important; }"; return true; })()');
      await sleep(250);
      const rows = await ev('[...document.querySelectorAll("#view > .card.job")].map((c) => { const l2 = c.querySelector(".job-l2"), cr = c.getBoundingClientRect(); return { id: c.dataset.job, h: Math.round(cr.height), l2: l2 && l2.textContent, first: l2 && l2.firstElementChild && l2.firstElementChild.className, code: [...c.querySelectorAll(".job-l2 b.item-code")].map((b) => b.textContent).join(" ") || null, l2h: l2 && Math.round(l2.getBoundingClientRect().height) }; })');
      const r = (id) => rows.find((x) => x.id === id) || {};
      check(rows.length === 3 && rows.every((x) => x.h >= 48 && x.h <= 56 && x.l2h <= 20), font + ': three rows, each 48..56 px, line 2 on one line (no card grows)', rows);
      check(r('jGas').first === 'win' && /^collect after 2:00 pm · 2 pcs Gas Spring 350N 400mm GS-19-400-350N$/.test(r('jGas').l2), font + ': the gas spring row: the window first, then the full item', r('jGas'));
      check(r('jGas').code === '350N 400mm GS-19-400-350N' && r('jSw').code === 'SW-T0H', font + ': what the short form leaves out is in b.item-code', [r('jGas').code, r('jSw').code]);
      check(r('jSw').l2 === '10 pcs Contoh Switch SW-T0H', font + ': the switch row reads its full item', r('jSw'));
      check(r('jReg').l2 === '1 pc Acme Regulator' && r('jReg').code === null, font + ': the in-hand (delivery) row reads the short form', r('jReg'));
    }
    await ev('(document.getElementById("__font") || {}).remove && document.getElementById("__font").remove(), true');
    const ink = await ev('(() => { const b = document.querySelector(".job-l2 b.item-code"), l = document.querySelector(".job-l2"); return { b: getComputedStyle(b).color, l: getComputedStyle(l).color, w: getComputedStyle(b).fontWeight }; })()');
    check(ink.b !== ink.l && Number(ink.w) >= 700, 'the code is bold and darker than the grey line', ink);

    console.log('Route: the collect line full, the delivery line short');
    await click('#planBtn');
    await waitFor('WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && !WaypointDebug.S.busy && document.querySelectorAll(".timeline .card.stop").length >= 4', 'the live route', 60000);
    await ttQuiet();
    const coll = await ev('(() => { const c = document.querySelector(' + JSON.stringify(await cardOfPid('gs')) + '); const a = c && c.querySelector(".act.collect"); const others = c ? [...c.querySelectorAll(".act")].filter((x) => x !== a).map((x) => Math.round(x.getBoundingClientRect().height)) : []; return a && { t: a.textContent, codes: [...a.querySelectorAll("b.item-code")].map((b) => b.textContent), h: Math.round(a.getBoundingClientRect().height), fs: parseFloat(getComputedStyle(a).fontSize) }; })()');
    check(coll && coll.t.startsWith('2 pcs Gas Spring 350N 400mm GS-19-400-350N → ') && coll.codes.join('|') === '350N|400mm|GS-19-400-350N', 'the Alpha Spring card: "2 pcs Gas Spring 350N 400mm GS-19-400-350N → Delta Press", each size and the code in bold where it stands', coll);
    check(coll && coll.h <= Math.ceil(coll.fs * 1.3) + 1, 'that collect line stays ONE line (cut with an ellipsis): no card grows a line', coll);
    const del = await ev('(() => { const c = document.querySelector(' + JSON.stringify(await cardOfPid('ow')) + '); const a = c && c.querySelector(".act.deliver"); return a && a.textContent; })()');
    check(del === '1 pc Acme Regulator' || /^1 pc Acme Regulator( ·|$)/.test(del || ''), 'the Omega Works card: the delivery line short ("1 pc Acme Regulator")', del);
    if (!(await ev('!!document.getElementById("onBoardList")'))) await click('#onBoardToggle');
    await waitFor('document.getElementById("onBoardList")', 'the With you list');
    const wy = await ev('[...document.querySelectorAll("#onBoardList .ob-row .ob-name")].map((e) => { const b = e.querySelector("b.item-code"); return { t: e.textContent, code: b ? b.textContent : null, inkB: b && getComputedStyle(b).color, ink: getComputedStyle(e).color }; })');
    const cy = wy.find((x) => x.t === '1 pc Festo Cylinder DNC-50-40-PPV-A');
    check(cy && cy.code === 'DNC-50-40-PPV-A' && cy.inkB !== cy.ink, 'With you: the cylinder in full, its code in its own colour (the row is bold already)', wy);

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

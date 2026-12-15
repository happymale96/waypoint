#!/usr/bin/env node
/* Mocked browser smoke for block AH (road notes 87, 90, 91).
 *   node tools/smoke-blockah.js
 * Serves this repo on a free local port, drives a headless Chrome / Edge over the DevTools protocol at 384 px, clock PINNED to
 * 15 Dec 2026 10:30 Malaysia time (the lunch break, 12:15 for 60 min, is assumed inside the route), TomTom / geolocation mocked,
 * the service worker removed. Five errands; PLAN; the Route tab's Alternatives:
 * (1) road note 87: each card's end time is the plan's own time with the lunch hour in (as the Route tab would show it), later than
 *     the untimed figure by the hour;
 * (2) road note 90: opened, the list stays open across re-renders; closed, it stays closed;
 * (3) road note 91: "Use this plan" asks TomTom for the picked plan's legs, then the Route strip's arrival is the card's time.
 * Needs Node 22+ (global WebSocket / fetch) and Chrome or Edge (set CHROME=<path> to choose one). Exit 1 on failure.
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

const PIN = Date.UTC(2026, 11, 15, 2, 30, 0); // 15 Dec 2026 10:30 MYT
const SEED = {
  'waypoint:settings:main': { googleKey: '', tomtomKey: 'test-tomtom', seeded: true, defaultLang: 'ms', nav: 'waze', driverName: 'Calvin', autoReach: false, keepScreenOn: false, lunchBreakOn: true, lunchBreakFrom: '12:15', lunchBreakMin: 60 },
  'waypoint:places:home': { id: 'home', name: 'Home (Bloomsvale)', address: 'Bloomsvale', lat: 3.0757673, lng: 101.6609445, type: 'home', dwellMin: 0, closedWindows: [] },
};
['pA:3.10:101.64', 'pB:3.15:101.61', 'pC:3.05:101.58', 'pD:3.17:101.70', 'pE:3.02:101.72'].forEach((x, n) => {
  const [id, lat, lng] = x.split(':');
  SEED['waypoint:places:' + id] = { id, name: 'Place ' + id.slice(1), address: id, lat: Number(lat), lng: Number(lng), type: 'other', dwellMin: 30, closedWindows: [] };
  SEED['waypoint:jobs:j' + n] = { id: 'j' + n, pickups: [], inHandItem: '', deliveryPlaceId: null, errandPlaceId: id, dwellMin: 30, notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null, createdAt: '2026-12-15T01:0' + n + ':00.000Z' };
});

// the page (tl, tr, br, bl) and the floor strip of test/scanml.test.js at 640 x 480, scaled x 6.25 to 4000 x 3000
const K = 6.25;
const QUAD = [[120, 60], [520, 80], [540, 420], [100, 400]].map(([x, y]) => [x * K, y * K]);
const ROUGH = [[127, 54], [514, 87], [547, 426], [93, 394]].map(([x, y]) => [x * K, y * K]);
const STRIP = [500 * K, 380 * K, 640 * K, 480 * K];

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
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
    getCurrentPosition(ok) { setTimeout(() => ok({ coords: { latitude: 3.07, longitude: 101.65, accuracy: 20, speed: 3 }, timestamp: Date.now() }), 0); },
    watchPosition() { return 1; }, clearWatch() {},
  } });
  try { navigator.permissions.query = async () => ({ state: 'granted', addEventListener() {} }); } catch (e) { /* ignore */ }
  window.open = () => null;
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } });
  HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute('download')) return; };
  // getUserMedia refused: the camera view offers "Use phone camera" (the file input)
  if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Permission denied', 'NotAllowedError'); };
  const km = (a, b) => { const r = Math.PI / 180, dl = (b.lat - a.lat) * r, dg = (b.lng - a.lng) * r;
    const x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dg / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
  const realFetch = window.fetch.bind(window);
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, init) => {
    const u = String(url && url.url || url);
    if (u.includes('api.tomtom.com')) { window.__lastTT = performance.now(); window.__ttN = (window.__ttN || 0) + 1; }
    if (u.includes('api.tomtom.com') && u.includes('/calculateRoute/')) {
      const q = u.split('/calculateRoute/')[1].split('/')[0].split(/[,:]/).map(Number);
      const k = km({ lat: q[0], lng: q[1] }, { lat: q[2], lng: q[3] }), s = Math.round(k * 1.3 / 40 * 3600);
      return json({ routes: [{ summary: { travelTimeInSeconds: s, historicTrafficTravelTimeInSeconds: s, lengthInMeters: Math.round(k * 1300) } }] });
    }
    if (u.includes('api.tomtom.com') || u.includes('googleapis.com')) return new Response('{}', { status: 500 });
    return realFetch(url, init);
  };
  // G1's photo: 1200 x 1600, dark table 40, a skewed white page 225 with grey text bars
  window.__g1Canvas = () => {
    const c = document.createElement('canvas'); c.width = 1200; c.height = 1600;
    const g = c.getContext('2d'); g.fillStyle = 'rgb(40,40,40)'; g.fillRect(0, 0, 1200, 1600);
    const q = [[190, 170], [1010, 240], [1060, 1420], [130, 1360]];
    g.fillStyle = 'rgb(225,225,225)'; g.beginPath(); q.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.fill();
    g.fillStyle = 'rgb(120,120,120)';
    for (let k = 0; k < 12; k++) g.fillRect(300, 330 + k * 80, 520 - (k % 3) * 90, 22);
    window.__g1Quad = q;
    return c;
  };
  // the block B photo: 4000 x 3000, table 40, page 225 (QUAD), a bright floor strip 215 over the bottom-right
  window.__stripPhoto = async () => {
    const c = document.createElement('canvas'); c.width = 4000; c.height = 3000;
    const g = c.getContext('2d'); g.fillStyle = 'rgb(40,40,40)'; g.fillRect(0, 0, 4000, 3000);
    const s = ${JSON.stringify(STRIP)}; g.fillStyle = 'rgb(215,215,215)'; g.fillRect(s[0], s[1], s[2] - s[0], s[3] - s[1]);
    const q = ${JSON.stringify(QUAD)};
    g.fillStyle = 'rgb(225,225,225)'; g.beginPath(); q.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.fill();
    return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
  };
  // block AF (2): a 3060 x 4080 photo of a tilted page with dark blue text
  window.__afPhoto = () => {
    const w = 3060, h = 4080, c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); const gr = g.createLinearGradient(0, 0, w, h); gr.addColorStop(0, '#555'); gr.addColorStop(1, '#222'); g.fillStyle = gr; g.fillRect(0, 0, w, h);
    g.fillStyle = '#e8e4da'; g.beginPath(); g.moveTo(w * 0.08, h * 0.06); g.lineTo(w * 0.93, h * 0.08); g.lineTo(w * 0.95, h * 0.95); g.lineTo(w * 0.06, h * 0.93); g.fill();
    g.fillStyle = '#1a2a8a'; g.font = Math.round(h / 60) + 'px sans-serif';
    for (let y = h * 0.15; y < h * 0.85; y += h * 0.025) g.fillText('Delivery order 12345 Jebco qty 2 pcs', w * 0.14, y);
    window.__afCorners = [{ x: w * 0.08, y: h * 0.06 }, { x: w * 0.93, y: h * 0.08 }, { x: w * 0.95, y: h * 0.95 }, { x: w * 0.06, y: h * 0.93 }];
    return c;
  };
  window.__exported = null;
  const realOU = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (b) => { try { if (b && b.type === 'application/json') b.text().then((t) => { window.__exported = t; }); } catch (e) { /* ignore */ } return realOU(b); };
  window.__feedBlob = (blob, name) => {
    const inp = document.getElementById('proofFile');
    const dt = new DataTransfer(); dt.items.add(new File([blob], name, { type: 'image/jpeg' }));
    inp.files = dt.files; inp.dispatchEvent(new Event('change'));
    return true;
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
  let id = 0; const pending = new Map(); const logs = []; const requests = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { const { res, rej } = pending.get(msg.id); pending.delete(msg.id); msg.error ? rej(new Error(msg.error.message)) : res(msg.result); }
    else if (msg.method === 'Network.requestWillBeSent') requests.push(msg.params.request.url);
    else if (msg.method === 'Runtime.exceptionThrown') logs.push('EXCEPTION ' + JSON.stringify(msg.params.exceptionDetails.exception && msg.params.exceptionDetails.exception.description || msg.params.exceptionDetails.text));
    else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') logs.push('console.error ' + msg.params.args.map((a) => a.value || a.description).join(' '));
  };
  const opened = new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('websocket error')); });
  const send = (method, params) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params: params || {} })); });
  return { opened, send, close: () => ws.close(), logs, requests };
}

async function main() {
  const exe = BROWSERS.find((b) => fs.existsSync(b));
  if (!exe) { console.log('No Chrome / Edge found (set CHROME=<path>).'); process.exit(2); }
  const srv = await serve();
  const origin = 'http://127.0.0.1:' + srv.address().port;
  const appUrl = origin + '/index.html';
  const dbgPort = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-smoke-'));
  const proc = spawn(exe, ['--headless=new', '--enable-unsafe-swiftshader', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=384,860',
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
    await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 384, height: 800, deviceScaleFactor: 1, mobile: false });
    await send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Kuala_Lumpur' }).catch(() => {});
    await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
    const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('page error: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; };
    const waitFor = async (expr, what, ms) => { const end = Date.now() + (ms || 10000); while (Date.now() < end) { if (await ev('(async () => !!(await (' + expr + ')))()').catch(() => false)) return true; await sleep(100); } throw new Error('timeout waiting for ' + what + (page.logs.length ? ' [page: ' + page.logs.join(' | ') + ']' : '')); };
    const click = (sel) => ev('(() => { const e = document.querySelector(' + JSON.stringify(sel) + '); if (!e) throw new Error("no " + ' + JSON.stringify(sel) + '); e.click(); return true; })()');
    const offsite = () => page.requests.filter((u) => !u.startsWith(origin + '/') && !/^(data|blob|about|chrome-extension|devtools):/.test(u));

    console.log('load (clock pinned to 15 Dec 2026 10:30 MYT)');
    await send('Page.navigate', { url: appUrl });
    await waitFor('document.querySelector("#planBtn") && window.WaypointDebug', 'the app');
    check(await ev('new Date().toISOString()') === '2026-12-15T02:30:00.000Z', 'clock pinned');

    await rest({ ev, waitFor, click, send, appUrl, offsite });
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

async function rest({ ev, waitFor, click }) {
  const quiet = async () => { await waitFor('!WaypointDebug.S.busy && (window.__lastTT == null || performance.now() - window.__lastTT > 1200)', 'a quiet queue', 30000); };
  console.log('(0) PLAN five errands at 10:30');
  await click('#planBtn');
  await waitFor('WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && document.querySelectorAll(".timeline .card.stop").length === 5 && !WaypointDebug.S.busy', 'the planned route', 40000);
  await quiet();
  const nPlans = await ev('WaypointDebug.S.plan.result.plans.length');
  check(nPlans >= 3, 'PLAN kept alternatives (' + nPlans + ' plans)', nPlans);
  check(await ev('!!WaypointDebug.S.plan.result.plans[0].lunch'), 'the plan in use has the lunch hour in');
  check(await ev('!!document.querySelector("#altList") && !document.querySelector("#altList").open'), 'Alternatives drawn, closed at first');

  console.log('(1) road note 87: each card is timed with the lunch hour in');
  const cards = await ev(`(() => { const S = WaypointDebug.S, P = S.plan; return [...document.querySelectorAll('#altList .alt-plan')].map((c) => {
    const i = Number(c.dataset.alt), p = P.result.plans[i];
    return { i, text: c.querySelector('.times').textContent, untimed: p.endArrival, lunch: !!p.lunch }; }); })()`);
  check(cards.length === nPlans - 1 && cards.every((c) => !c.lunch), 'one card per alternative; the stored alternatives carry no lunch (the card times them)', cards);
  const fmtOf = (ms) => ev('Clock.hm(' + ms + ')');
  const c0 = cards[0];
  const untimedText = '→ ' + (await fmtOf(c0.untimed));
  const plusHour = '→ ' + (await fmtOf(c0.untimed + 3600000));
  check(c0.text !== untimedText && c0.text === plusHour, 'card ' + (c0.i + 1) + ' reads the untimed end + 60 min (' + plusHour + ', not ' + untimedText + ')', c0);

  console.log('(2) road note 90: the list keeps its open / closed state across re-renders');
  await ev('(() => { const d = document.querySelector("#altList"); d.open = true; d.dispatchEvent(new Event("toggle")); return true; })()');
  await ev('WaypointDebug.render(), true');
  check(await ev('document.querySelector("#altList").open === true'), 'opened, then a re-render: still open');
  await ev('WaypointDebug.render(), WaypointDebug.render(), true');
  check(await ev('document.querySelector("#altList").open === true'), 'two more re-renders: still open');
  await ev('(() => { const d = document.querySelector("#altList"); d.open = false; d.dispatchEvent(new Event("toggle")); return true; })()');
  await ev('WaypointDebug.render(), true');
  check(await ev('document.querySelector("#altList").open === false'), 'closed by him, then a re-render: stays closed');
  await ev('(() => { const d = document.querySelector("#altList"); d.open = true; d.dispatchEvent(new Event("toggle")); return true; })()');

  console.log('(3) road note 91: Use this plan checks the picked plan live, then shows the card\'s time');
  const pick = c0.i;
  const order = await ev('WaypointDebug.S.plan.result.plans[' + pick + '].order.join()');
  const n0 = await ev('window.__ttN || 0');
  await ev('(() => { const b = document.querySelector(\'#altList .alt-plan[data-alt="' + pick + '"] button\'); b.click(); return true; })()');
  await waitFor('!WaypointDebug.S.busy && WaypointDebug.S.plan.idx === ' + pick, 'the picked plan in use', 30000);
  await quiet();
  const n1 = await ev('window.__ttN || 0');
  check(n1 > n0, 'TomTom was asked for the picked plan\'s legs (' + (n1 - n0) + ' requests)', { n0, n1 });
  check(await ev('WaypointDebug.S.plan.result.plans[' + pick + '].order.join()') === order, 'the order is the card\'s order');
  check(await ev('!!WaypointDebug.S.plan.result.plans[' + pick + '].lunch'), 'the picked plan in use has the lunch hour in');
  const arr = await ev('document.querySelector("#endArrive").textContent');
  check(arr === c0.text.replace('→ ', ''), 'the Route strip arrives at the card\'s time (' + arr + ')', { arr, card: c0.text });
  check(await ev('[...document.querySelectorAll(".timeline .card.stop")].length === 5'), 'five stop cards');
  check(await ev('!!document.querySelector("#altList") && document.querySelector("#altList").open === true && !document.querySelector(\'#altList .alt-plan[data-alt="' + pick + '"]\')'), 'the list is still open and no longer offers the plan in use');
  const n2 = await ev('window.__ttN || 0');
  await ev('(() => { const b = document.querySelector(\'#altList .alt-plan[data-alt="0"] button\'); b.click(); return true; })()');
  await waitFor('!WaypointDebug.S.busy && WaypointDebug.S.plan.idx === 0', 'back to plan 1', 30000);
  await quiet();
  const n3 = await ev('window.__ttN || 0');
  check(n3 - n2 <= 1, 'back to plan 1 at once: its legs were checked minutes ago and are reused (' + (n3 - n2) + ' new requests)', { n2, n3 });
}

main();

#!/usr/bin/env node
/* Mocked browser smoke for block AC, item 75 (no screenshots, no network, no real keys).
 *   node tools/smoke-blockac.js
 * The harness and world of tools/smoke-blocki.js (his 2 Dec day, PINNED clock 2 Dec 2026 08:00 MYT, TomTom mocked, 384 px, MOBILE,
 * touch on), plus two just-collect jobs: a Belt sample collected at Eastern Press (a destination: joins "→ Eastern Press") and an urgent
 * Pallet collected at Kumpulan Jebco (M) (a destination: joins "→ Kumpulan Jebco (M)"; the widest row: URGENT badge + COLLECT + park + bin).
 * Checks: the headers (no Just collect group), the COLLECT pill on the Belt sample row only (not on the urgent Pallet row: choice A1, the
 * URGENT badge leaves no room), every row 48..56 px in Roboto and Inter, line 1 never cut on a row without URGENT, the urgent Pallet
 * row's line 1 as wide as the urgent Fuse row's (the pill takes nothing from it), the pills inside the card, and a REAL touch on the
 * joined row opens Edit job.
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
  'waypoint:jobs:jEpc': job('jEpc', { pickups: [pk('eastern', 'Belt sample')], createdAt: '2026-12-02T00:00:10.000Z' }),
  'waypoint:jobs:jPal': job('jPal', { pickups: [pk('jebco', 'Pallet')], urgent: true, urgentRank: 2, createdAt: '2026-12-02T00:00:11.000Z' }),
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

    // ---------- Block AC: the Plan list ----------
    console.log('Block AC: just-collect jobs join their place\'s group, with a COLLECT pill');
    await tab('plan');
    const groups = await ev('[...document.querySelectorAll("#view > .job-group-h")].map((g) => g.textContent)');
    check(groups.some((t) => t === '→ Eastern Press (4)') && groups.some((t) => t === '→ Kumpulan Jebco (M) (3)') && !groups.some((t) => /^Just collect/.test(t)), 'headers "→ Eastern Press (4)" and "→ Kumpulan Jebco (M) (3)"; no Just collect group', groups);
    const inGroup = (place) => ev('(() => { const out = []; let g = [...document.querySelectorAll("#view > .job-group-h")].find((x) => x.dataset.place === ' + JSON.stringify(place) + ').nextElementSibling; while (g && g.classList.contains("job")) { out.push(g.dataset.job); g = g.nextElementSibling; } return out; })()');
    check((await inGroup('eastern')).includes('jEpc') && (await inGroup('jebco')).includes('jPal'), 'the Belt sample sits under Eastern Press, the Pallet under Kumpulan Jebco (M)', { e: await inGroup('eastern'), j: await inGroup('jebco') });
    const pills = await ev('[...document.querySelectorAll("#view > .card.job .pill.collect")].map((p) => ({ job: p.closest(".card.job").dataset.job, t: p.textContent }))');
    check(pills.length === 1 && pills[0].t === 'COLLECT' && pills[0].job === 'jEpc', 'COLLECT on the Belt sample row only; none on the urgent Pallet row', pills);
    for (const font of ['Roboto', 'Inter']) {
      await ev('(() => { let s = document.getElementById("__font"); if (!s) { s = document.createElement("style"); s.id = "__font"; document.head.append(s); } s.textContent = "html, body, body * { font-family: ' + font + ', sans-serif !important; }"; return true; })()');
      await sleep(250);
      const rows = await ev('[...document.querySelectorAll("#view > .card.job")].map((c) => { const l1 = c.querySelector(".job-l1"), cr = c.getBoundingClientRect(); return { id: c.dataset.job, urgent: c.classList.contains("urgent"), h: Math.round(cr.height), l1: l1.textContent, cut: l1.scrollWidth > l1.clientWidth, w: [l1.scrollWidth, l1.clientWidth], pillsIn: [...c.querySelectorAll(".pill")].every((p) => p.getBoundingClientRect().right <= cr.right - 1 && p.scrollWidth <= p.clientWidth + 0.5) }; })');
      check(rows.length === 11, font + ': eleven rows', rows.map((r) => r.id));
      check(rows.every((r) => r.h >= 48 && r.h <= 56), font + ': every row 48..56 px tall', rows.map((r) => r.id + ':' + r.h));
      check(rows.every((r) => !r.cut), font + ': no line 1 is cut on any row, urgent rows too (block AE: "Kumpulan Jebco (M)" in full beside the urgent badge; "Eastern Press" beside COLLECT)', rows.filter((r) => r.cut));
      const wOf = (id) => (rows.find((r) => r.id === id) || { w: [0, -1] }).w[1];
      check(Math.abs(wOf('jPal') - wOf('jFuse')) <= 4 && wOf('jPal') > 60, font + ': the urgent Pallet row\'s line 1 is as wide as the urgent Fuse row\'s, within 4 px (badge "2" vs "1" glyphs) (' + wOf('jPal') + ' / ' + wOf('jFuse') + ' px)', rows.filter((r) => r.urgent));
      check(rows.every((r) => r.pillsIn), font + ': every pill whole and inside its card', rows.filter((r) => !r.pillsIn));
    }
    await ev('(document.getElementById("__font") || {}).remove && document.getElementById("__font").remove(), true');
    await touch('.card.job[data-job="jEpc"] .job-main');
    await waitFor('document.getElementById("editJobSheet")', 'Edit job after a real touch on the Belt sample row');
    check(await ev('[...document.querySelectorAll("#editJobSheet input")].some((i) => i.value === "Belt sample")'), 'a REAL touch on the joined row opens Edit job for it (its item "Belt sample")');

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

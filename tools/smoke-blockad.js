#!/usr/bin/env node
/* Block AD (road note 79, 11 Dec 2026): the fuel sheet's two lists. Mocked browser smoke (no network, no real keys).
 *   node tools/smoke-blockad.js
 * World: three stops. A Caltex on the left of leg 0 and one on the left of leg 1 are "On your side", in driving order; one on
 * the right and one far off are "Other stations". Leg 0 starts where the phone is (never a stale start); a fix under 30 s
 * old is used as it is; leg 1's stations are timed at the stop's planned departure; a tap on a row picks it and Add adds that
 * one; with nothing on your side the heading is hidden. Needs Node 22+ and Chrome / Edge (CHROME=<path>).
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

// ---------- the world seeded into the page ----------
const SEED = {
  'waypoint:settings:main': { googleKey: 'test-google', tomtomKey: 'test-tomtom', seeded: true, defaultLang: 'ms', nav: 'waze', driverName: 'Calvin' },
  'waypoint:places:home': { id: 'home', name: 'Home (Bloomsvale)', address: 'Bloomsvale', lat: 3.0757673, lng: 101.6609445, type: 'home', dwellMin: 0, closedWindows: [] },
  'waypoint:places:pA': { id: 'pA', name: 'Alpha Bank', address: 'A St', lat: 3.10, lng: 101.66, type: 'other', dwellMin: 10, closedWindows: [] },
  'waypoint:places:pB': { id: 'pB', name: 'Beta Customer', address: 'B St', lat: 3.125, lng: 101.705, type: 'factory', dwellMin: 15, closedWindows: [] },
  'waypoint:places:pC': { id: 'pC', name: 'Gamma Works', address: 'C St', lat: 3.17, lng: 101.62, type: 'factory', dwellMin: 15, closedWindows: [] },
  'waypoint:jobs:j1': { id: 'j1', pickups: [], inHandItem: 'Urgent part', deliveryPlaceId: 'pB', notes: '', urgent: true, urgentRank: 1, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null, createdAt: '2026-11-23T01:00:00.000Z' },
  'waypoint:jobs:j2': { id: 'j2', pickups: [], inHandItem: 'Spare', deliveryPlaceId: 'pC', notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null, createdAt: '2026-11-23T01:01:00.000Z' },
  'waypoint:jobs:j3': { id: 'j3', pickups: [], deliveryPlaceId: null, errandPlaceId: 'pA', dwellMin: 10, notes: 'Pay bill', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null, createdAt: '2026-11-23T01:02:00.000Z' },
};
const GPS = { lat: 3.07, lng: 101.65 };

// runs in the page before anything else: mocks + seed
const INIT = `(() => {
  const RealDate = Date;
  // world 2 (the 26 Nov Nilai case) is configured through localStorage.__world: its clock, GPS, Places results, leg minutes
  let W = null; try { W = JSON.parse(localStorage.getItem('__world') || 'null'); } catch (e) { W = null; }
  window.__world = W;
  // the clock is pinned (never the real date): world 1 at 26 Nov 2026 09:00 MYT, world 2 at its own minute
  window.__off = (W && W.at ? W.at : RealDate.UTC(2026, 10, 26, 1, 0, 0)) - RealDate.now(); window.__online = true;
  window.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + window.__off); else super(...a); }
    static now() { return RealDate.now() + window.__off; }
  };
  Object.defineProperty(Navigator.prototype, 'onLine', { get() { return window.__online !== false; }, configurable: true });
  try { delete Navigator.prototype.serviceWorker; } catch (e) { /* ignore */ }
  window.__gps = (W && W.gps) || ${JSON.stringify(GPS)};
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
    getCurrentPosition(ok) { const g = window.__gps; setTimeout(() => ok({ coords: { latitude: g.lat, longitude: g.lng, accuracy: 20 }, timestamp: Date.now() }), 0); },
  } });
  try { navigator.permissions.query = async () => ({ state: 'granted', addEventListener() {} }); } catch (e) { /* ignore */ }
  const km = (a, b) => { const r = Math.PI / 180, dl = (b.lat - a.lat) * r, dg = (b.lng - a.lng) * r;
    const x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dg / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
  window.__calls = { places: 0, tomtom: 0 };
  const realFetch = window.fetch.bind(window);
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, init) => {
    url = String(url);
    if (url.includes('places.googleapis.com')) {
      window.__calls.places++;
      if (W && W.places) return json({ places: W.places });
      const b = JSON.parse(init.body), c = b.locationBias.circle.center, rad = b.locationBias.circle.radius / 1000;
      const out = [];
      for (let gi = Math.floor((c.latitude - 0.05) / 0.02); gi <= Math.ceil((c.latitude + 0.05) / 0.02); gi++) {
        for (let gj = Math.floor((c.longitude - 0.05) / 0.02); gj <= Math.ceil((c.longitude + 0.05) / 0.02); gj++) {
          const loc = { latitude: gi * 0.02 + 0.007, longitude: gj * 0.02 + 0.004 };
          if (km({ lat: loc.latitude, lng: loc.longitude }, { lat: c.latitude, lng: c.longitude }) <= rad) out.push({ id: 'ChIJ' + gi + '_' + gj, displayName: { text: 'Caltex Station ' + gi + '_' + gj }, formattedAddress: 'Jalan ' + gi + ', Selangor', location: loc });
        }
      }
      out.push({ id: 'petron' + Math.round(c.latitude * 1000), displayName: { text: 'Petron Decoy' }, formattedAddress: 'Elsewhere', location: { latitude: c.latitude, longitude: c.longitude } });
      return json({ places: out });
    }
    if (url.includes('api.tomtom.com')) {
      window.__calls.tomtom++;
      if (url.includes('/calculateRoute/')) { // the Routing API: one leg per request, coordinates in the path
        (window.__urls = window.__urls || []).push(url);
        // road note 120: a hop (from : station : to) is its straight pieces long, plus W.hops' extra metres for that station; -1 = no route
        const hp = url.split('/calculateRoute/')[1].split('/')[0].split(':').map((x) => ({ lat: +x.split(',')[0], lng: +x.split(',')[1] }));
        if (hp.length === 3) {
          window.__calls.hops = (window.__calls.hops || 0) + 1;
          const hx = W && W.hops && W.hops.find((o) => km(o.at, hp[1]) < 0.2);
          if (hx && hx.extra === -1) return new Response('{}', { status: 400 });
          const hm = (km(hp[0], hp[1]) + km(hp[1], hp[2])) * 1000 + (hx ? hx.extra : 0);
          return json({ routes: [{ summary: { travelTimeInSeconds: 120, lengthInMeters: Math.round(hm) } }] });
        }
        const q = [0].concat(url.split('/calculateRoute/')[1].split('/')[0].split(/[,:]/).map(Number));
        const qa = { lat: +q[1], lng: +q[2] }, qb = { lat: +q[3], lng: +q[4] };
        const k = km(qa, qb);
        // item 76: a polyline request gets W.roads' road for that leg, else the straight line; W.dropShape > 0 = that many of
        // the next road requests FROM W.dropFrom lose their connection (fetch throws, as with no signal)
        const poly = /routeRepresentation=polyline/.test(url);
        if (poly) window.__calls.shapes = (window.__calls.shapes || 0) + 1;
        if (poly && W && W.dropShape > 0 && W.dropFrom && km(W.dropFrom, qa) < 0.03) { W.dropShape--; window.__calls.dropped = (window.__calls.dropped || 0) + 1; throw new TypeError('Failed to fetch'); }
        const rd = poly && W && W.roads ? W.roads.find((r) => km(r.a, qa) < 0.03 && km(r.b, qb) < 0.03) : null;
        const road = poly ? [{ points: (rd ? rd.pts : [qa, qb]).map((p) => ({ latitude: p.lat, longitude: p.lng })) }] : undefined;
        const fixed = W && W.legs && W.legs.find((l) => km(l.a, qa) < 0.03 && km(l.b, qb) < 0.03); // world 2: the minutes Google showed
        if (fixed) { window.__calls.legs = (window.__calls.legs || []).concat([fixed.name]); return json({ routes: [{ summary: { travelTimeInSeconds: fixed.min * 60, historicTrafficTravelTimeInSeconds: fixed.min * 60, lengthInMeters: Math.round(k * 1300) }, legs: road }] }); }
        return json({ routes: [{ summary: { travelTimeInSeconds: Math.round(k * 1.3 / 40 * 3600), historicTrafficTravelTimeInSeconds: Math.round(k * 1.3 / 40 * 3600), lengthInMeters: Math.round(k * 1300) }, legs: road }] });
      }
      const b = JSON.parse(init.body), data = [];
      b.origins.forEach((o, i) => b.destinations.forEach((d, j) => {
        const k = km({ lat: o.point.latitude, lng: o.point.longitude }, { lat: d.point.latitude, lng: d.point.longitude });
        data.push({ originIndex: i, destinationIndex: j, routeSummary: { travelTimeInSeconds: Math.round(k * 1.3 / 40 * 3600), lengthInMeters: Math.round(k * 1300) } });
      }));
      return json({ data });
    }
    return realFetch(url, init);
  };
  try {
    if (!localStorage.getItem('__seeded')) {
      const d = new Date(), today = d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
      const seed = ${JSON.stringify(SEED)};
      seed['waypoint:settings:main'].placesCallsToday = { date: today, count: 0 };
      Object.keys(seed).forEach((k) => localStorage.setItem(k, JSON.stringify(seed[k])));
      localStorage.setItem('__seeded', '1');
    }
  } catch (e) { /* ignore */ }
})();`;

// ---------- static server ----------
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

// ---------- DevTools protocol ----------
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
  const proc = spawn(exe, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=420,900',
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
    await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
    const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('page error: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; };
    const waitFor = async (expr, what, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { if (await ev('!!(' + expr + ')')) return true; await sleep(100); } const bn = await ev('(document.getElementById("banner") || {}).textContent || ""').catch(() => ''); throw new Error('timeout waiting for ' + what + (bn ? ' [banner: ' + bn + ']' : '') + (page.logs.length ? ' [page: ' + page.logs.join(' | ') + ']' : '')); };
    const click = (sel) => ev('(() => { const e = document.querySelector(' + JSON.stringify(sel) + '); if (!e) throw new Error("no " + ' + JSON.stringify(sel) + '); e.click(); return true; })()');
    const text = (sel) => ev('(() => { const e = document.querySelector(' + JSON.stringify(sel) + '); return e ? e.textContent : null; })()');
    const calls = () => ev('window.__calls.places');
    const advance = (min) => ev('window.__off += ' + (min * 60000));
    const sheetText = () => ev('(() => { const b = document.querySelector(".backdrop"); return b ? b.innerText : ""; })()');
    let sheetsSeen = 0, sheetsDirty = [];
    const tap = async () => {
      await click('#fuelBtn'); await waitFor('document.querySelector("#fuelAdd")', 'the fuel preview');
      const t = await sheetText(); sheetsSeen++; // C: the sheet never prints a missing value
      if (/null|undefined/.test(t)) sheetsDirty.push(t.replace(/\n/g, ' | '));
    };
    const cancelSheet = async () => { await click('#fuelCancel'); await waitFor('!document.querySelector(".backdrop")', 'the sheet to close'); };
    // item 59 (7 Dec 2026): every fuel search in the day's record (day.fuelSearches)
    const searches = () => ev('(() => { const d = Object.values(WaypointDebug.S.days).find((x) => Array.isArray(x.fuelSearches)); return d ? JSON.parse(JSON.stringify(d.fuelSearches)) : []; })()');
    const searchedN = async () => Number(/Searched (\d+) points/.exec(await text('#fuelSearched'))[1]);

    // ---------- block AD world: 11 Dec 2026, road note 79 ----------
    // Synthetic. Leg 0: his live position O south to Tung Lim Press (S1); leg 1: S1 due west to Kumpulan Jebco (S2); leg 2: S2 north to Home.
    // Malaysia drives on the left: southbound, left = east; westbound, left = south.
    const O = { lat: 3.1010, lng: 101.7440 };                   // where the phone is
    const OFF = { lat: 3.1300, lng: 101.7600 };                 // a stale start point (where the day began), 3.6 km away
    const O2 = { lat: 3.0990, lng: 101.7436 };                  // a fix taken 10 s before the tap
    const S1 = { lat: 3.0500, lng: 101.7000 }, S2 = { lat: 3.0500, lng: 101.6000 }, H = { lat: 3.1500, lng: 101.6000 };
    const R0 = [O, { lat: 3.0800, lng: 101.7400 }, S1];
    const R1 = [S1, { lat: 3.0500, lng: 101.6500 }, S2];
    const R2 = [S2, H];
    const A = { lat: 3.0900, lng: 101.7434 };                   // leg 0, ~150 m east of the road (left), ~1.2 km ahead
    const B = { lat: 3.0490, lng: 101.6500 };                   // leg 1, ~110 m south of the road (left)
    const C = { lat: 3.0510, lng: 101.6600 };                   // leg 1, ~110 m north of the road (right)
    const D = { lat: 3.0200, lng: 101.6800 };                   // ~3 km south of leg 1: far off every road
    const pl = (id, name, p) => ({ id, displayName: { text: name }, formattedAddress: name + ', 12, Jalan ' + id + ', Taman Segar, 56100 Kuala Lumpur, Wilayah Persekutuan Kuala Lumpur, Malaysia', location: { latitude: p.lat, longitude: p.lng } });
    const ALL = [pl('cA', 'Caltex Leg Zero Left', A), pl('cB', 'Caltex Leg One Left', B), pl('cC', 'Caltex Leg One Right', C), pl('cD', 'Caltex Far Away', D)];
    const W = { at: Date.UTC(2026, 11, 11, 1, 0, 0), gps: O, places: ALL, roads: [
      { a: O, b: S1, pts: R0 }, { a: O2, b: S1, pts: [O2].concat(R0.slice(1)) }, { a: S1, b: S2, pts: R1 }, { a: S2, b: H, pts: R2 },
    ] };
    const SEED4 = {
      'waypoint:settings:main': { googleKey: 'test-google', tomtomKey: 'test-tomtom', seeded: true, defaultLang: 'ms', nav: 'waze', driverName: 'Calvin' },
      'waypoint:places:home': { id: 'home', name: 'Home (Bloomsvale)', address: 'Bloomsvale', lat: H.lat, lng: H.lng, type: 'home', dwellMin: 0, closedWindows: [] },
      'waypoint:places:pS1': { id: 'pS1', name: 'Tung Lim Press Sdn Bhd', address: 'Cheras', lat: S1.lat, lng: S1.lng, type: 'factory', dwellMin: 30, closedWindows: [] },
      'waypoint:places:pS2': { id: 'pS2', name: 'Kumpulan Jebco (M) Sdn Bhd', address: 'Shah Alam', lat: S2.lat, lng: S2.lng, type: 'factory', dwellMin: 30, closedWindows: [] },
      'waypoint:jobs:j1': { id: 'j1', pickups: [], inHandItem: 'Gas spring', deliveryPlaceId: 'pS1', notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null, createdAt: '2026-12-11T00:30:00.000Z' },
      'waypoint:jobs:j2': { id: 'j2', pickups: [], inHandItem: 'Pallet', deliveryPlaceId: 'pS2', notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null, createdAt: '2026-12-11T00:31:00.000Z' },
    };
    const seedWorld = async (w) => {
      await ev('(() => { localStorage.clear(); const s = ' + JSON.stringify(SEED4) + '; Object.keys(s).forEach((k) => localStorage.setItem(k, JSON.stringify(s[k]))); localStorage.setItem("__seeded", "1"); localStorage.setItem("__world", ' + JSON.stringify(JSON.stringify(w)) + '); return true; })()');
      await send('Page.navigate', { url: appUrl });
      await waitFor('document.querySelector("#planBtn") && window.__world', 'the Plan tab');
      await click('#planBtn');
      await waitFor('window.WaypointDebug && WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && document.querySelector("#fuelBtn")', 'the planned route');
    };
    // the start the app holds is OFF (fresh by its own clock), the phone is at O, and no recent fix is kept: the tap must take a new one
    const staleStart = () => ev('(() => { window.__gps = ' + JSON.stringify(O) + '; WaypointDebug.S.loc.origin = { lat: ' + OFF.lat + ', lng: ' + OFF.lng + ', usedAt: Date.now() }; WaypointDebug.S.loc.lastFix = null; return true; })()');
    const openFuel = async () => {
      await sleep(400);
      await click('#fuelBtn');
      await waitFor('document.querySelector("#fuelAdd")', 'the fuel preview', 15000);
    };
    const cancel = async () => { await click('#fuelCancel'); await waitFor('!document.querySelector(".backdrop")', 'the sheet to close'); };
    const rows = () => ev('[...document.querySelectorAll(".fuel-row")].map((r) => ({ k: r.dataset.k, sel: r.classList.contains("sel"), name: r.querySelector(".fuel-nm").textContent, dt: r.querySelector(".fuel-dt").textContent, href: r.querySelector("a.fuel-map").href, label: r.querySelector("a.fuel-map").getAttribute("aria-label") }))');
    const heads = () => ev('[...document.querySelectorAll(".fuel-h")].map((x) => x.id + ":" + x.textContent)');
    const ll = (p) => Number(p.lat).toFixed(6) + ',' + Number(p.lng).toFixed(6);

    console.log('1. three stops: on your side on leg 0 AND leg 1, in driving order; the rest by minutes');
    await send('Page.navigate', { url: appUrl }); // the app's origin first (localStorage)
    await waitFor('document.querySelector("#planBtn")', 'the app');
    await seedWorld(W);
    check((await ev('WaypointDebug.S.plan.result.plans[0].stops.map((s) => s.placeId).join()')) === 'pS1,pS2', 'the route: Tung Lim, Kumpulan Jebco, then Home');
    await staleStart();
    await ev('window.__urls = []');
    await openFuel();
    const h1 = await heads(), r1 = await rows();
    check(h1.join(' | ') === 'fuelOnSide:On your side (2) | fuelOther:Other stations (2)', 'headings "On your side (2)" then "Other stations (2)"', h1);
    check(r1.map((r) => r.name).join() === 'Caltex Leg Zero Left,Caltex Leg One Left,Caltex Leg One Right,Caltex Far Away', 'order: leg 0 left, leg 1 left, then the right-side and the far one by minutes', r1.map((r) => r.name));
    check(/^\+\d+ min · 1\.[0-9] km ahead$/.test(r1[0].dt), 'leg 0 row reads "+N min · X km ahead" (about 1.2 km)', r1[0].dt);
    check(/^\+\d+ min · after Tung Lim$/.test(r1[1].dt), 'leg 1 row reads "+N min · after Tung Lim" (the stop before it, short name)', r1[1].dt);
    const addrAt = () => ev('(() => { const a = document.querySelectorAll("#fuelAddr"); const prev = a[0] && a[0].previousElementSibling; return { n: a.length, t: a[0] ? a[0].textContent : "", afterSel: !!(prev && prev.classList.contains("fuel-row") && prev.classList.contains("sel")) }; })()');
    const a1 = await addrAt();
    check(a1.n === 1 && a1.afterSel && a1.t === 'Jalan cA, Taman Segar, 56100 Kuala Lumpur', 'block AE: the picked row has its address right under it, cleaned ("Jalan cA, Taman Segar, 56100 Kuala Lumpur")', a1);
    check(/^\+\d+ min · after Tung Lim$/.test(r1[2].dt), 'the right-side leg 1 row also reads "after Tung Lim"', r1[2].dt);
    check(r1[0].sel && r1.filter((r) => r.sel).length === 1, 'the first on-side row is picked already, and only it', r1.map((r) => r.sel));
    check(r1[0].href === 'https://www.google.com/maps/dir/?api=1&destination=' + ll(S1).replace(',', '%2C') + '&waypoints=' + ll(A).replace(',', '%2C') + '&travelmode=driving' ||
      (r1[0].href.includes('destination=') && !r1[0].href.includes('origin=') && r1[0].href.includes('waypoints=')), 'leg 0 map link: no start, through the station, to Tung Lim', r1[0].href);
    check(r1.every((r) => r.label === 'Open in Google Maps'), 'every map button is labelled "Open in Google Maps" (an existing string)');
    // planned departures: leg 0 priced "now", leg 1 at Tung Lim's planned departure
    const urls = await ev('window.__urls');
    const dep = (from, to) => { const u = urls.find((x) => x.includes('/calculateRoute/' + ll(from) + ':' + ll(to) + '/')); return u ? decodeURIComponent(/departAt=([^&]+)/.exec(u)[1]) : null; };
    check(dep(O, A) === 'now', 'leg 0 station (O -> A) is timed for now', dep(O, A));
    const s1Dep = await ev('new Date(WaypointDebug.S.plan.result.plans[0].stops[0].departAt + 8 * 3600e3).toISOString().slice(0, 16)');
    check(dep(S1, B) && dep(S1, B) !== 'now' && dep(S1, B).slice(0, 16) === s1Dep, 'leg 1 station (Tung Lim -> B) is timed at Tung Lim\'s planned departure ' + s1Dep, dep(S1, B));
    check(dep(B, S2) === dep(S1, B), 'and B -> Kumpulan Jebco at the same planned hour', dep(B, S2));
    // live start: the app held OFF, the phone was at O
    await cancel();
    const rec1 = (await searches()).slice(-1)[0];
    check(rec1 && Math.abs(rec1.route[0].lat - O.lat) < 1e-6 && Math.abs(rec1.route[0].lng - O.lng) < 1e-6, 'record: leg 0 starts at the phone\'s position, not the stale start', rec1 && rec1.route[0]);
    check(rec1 && rec1.stages.live === true, 'record: stages.live = true');
    check(rec1 && rec1.stages.onSideUnpriced === 0, 'record: no on-side station left unpriced', rec1 && rec1.stages.onSideUnpriced);
    const sA = rec1 && rec1.shortlist.find((x) => x.name === 'Caltex Leg Zero Left'), sC = rec1 && rec1.shortlist.find((x) => x.name === 'Caltex Leg One Right');
    check(sA && sA.side && sA.side.side === 'left' && sA.side.on === true && sA.side.alongKm > 1 && sA.side.alongKm < 1.4, 'record: A carries side left, on, ~1.2 km along', sA && sA.side);
    check(sC && sC.side && sC.side.side === 'right' && sC.side.on === false, 'record: C carries side right, not on', sC && sC.side);
    check(rec1 && rec1.roads[0].src === 'fresh' && rec1.roads[1].src === 'plan', 'record: leg 0 road fresh (from the phone), leg 1 road from PLAN', rec1 && rec1.roads);

    console.log('2. a fix taken within 30 s is used as it is');
    await ev('(() => { window.__gps = ' + JSON.stringify(O) + '; WaypointDebug.S.loc.lastFix = { ok: true, lat: ' + O2.lat + ', lng: ' + O2.lng + ', at: Date.now() - 10000 }; return true; })()');
    await openFuel();
    await cancel();
    const rec2 = (await searches()).slice(-1)[0];
    check(rec2 && Math.abs(rec2.route[0].lat - O2.lat) < 1e-6, 'record: leg 0 starts at the 10 s old fix', rec2 && rec2.route[0]);

    console.log('3. a tap on a row picks it; Add adds that one');
    await staleStart();
    await openFuel();
    await click('.fuel-row[data-k="1"] .fuel-pick');
    check((await rows())[1].sel && (await text('#fuelName')) === 'Caltex Leg One Left', 'row 2 picked (Caltex Leg One Left)');
    const a3 = await addrAt();
    check(a3.n === 1 && a3.afterSel && a3.t === 'Jalan cB, Taman Segar, 56100 Kuala Lumpur', 'block AE: the address moves with the pick (under row 2)', a3);
    await click('#fuelAdd');
    await waitFor('!document.querySelector(".backdrop")', 'the sheet to close');
    const stops3 = await ev('WaypointDebug.S.plan.result.plans[0].stops.map((s) => s.fuel ? "FUEL" : s.placeId).join()');
    check(stops3 === 'pS1,FUEL,pS2', 'the fuel stop goes after Tung Lim (on leg 1)', stops3);
    await waitFor('document.querySelector(".card.stop.fuel .fuel-addr")', 'the fuel card address');
    const fa3 = await ev('document.querySelector(".card.stop.fuel .fuel-addr").textContent');
    check(fa3 === 'Jalan cB, Taman Segar, 56100 Kuala Lumpur', 'block AE: the Route fuel card shows the same cleaned address', fa3);
    const rec3 = (await searches()).slice(-1)[0];
    check(rec3 && rec3.outcome === 'added' && rec3.addedRank === 2, 'record: added, rank 2', rec3 && { o: rec3.outcome, r: rec3.addedRank });

    console.log('4. nothing on your side: the heading is hidden and the first other row is picked');
    await seedWorld(Object.assign({}, W, { places: [ALL[2], ALL[3]] }));
    await staleStart();
    await openFuel();
    const h4 = await heads(), r4 = await rows();
    check(h4.join(' | ') === 'fuelOther:Other stations (2)', 'only "Other stations (2)"', h4);
    check(r4[0].sel && r4[0].name === 'Caltex Leg One Right', 'the first other row is picked', r4.map((r) => r.name + (r.sel ? '*' : '')));
    const sheet4 = await sheetText();
    check(!/null|undefined|NaN/.test(sheet4), 'the sheet prints no missing value');
    await cancel();

    console.log('5. road note 120: a left station he cannot turn into (its hop is 900 m longer) goes to Other stations');
    await seedWorld(Object.assign({}, W, { hops: [{ at: A, extra: 900 }] }));
    await staleStart();
    await ev('window.__calls.hops = 0; window.__urls = []; true');
    await openFuel();
    const h5 = await heads(), r5 = await rows();
    check(h5.join(' | ') === 'fuelOnSide:On your side (1) | fuelOther:Other stations (3)' && r5[0].name === 'Caltex Leg One Left', 'only the one he can turn into is on his side', { h5, r5: r5.map((r) => r.name) });
    const hopU = (await ev('window.__urls')).filter((u) => u.split('/calculateRoute/')[1].split('/')[0].split(':').length === 3);
    check((await ev('window.__calls.hops')) === 2 && hopU.length === 2 && hopU.every((u) => /traffic=false/.test(u) && /vehicleHeading=/.test(u)), 'one hop request each for the two left stations, traffic off', hopU);
    await cancel();
    const rec5 = (await searches()).slice(-1)[0], sA5 = rec5.shortlist.find((x) => x.name === 'Caltex Leg Zero Left');
    check(sA5.side.on === false && sA5.side.by === 'tomtom' && sA5.side.extraKm > 0.85 && rec5.stages.hops === 2, 'record: not on, by TomTom, the extra km', sA5.side);
    await staleStart();
    await openFuel();
    check((await ev('window.__calls.hops')) === 3 && (await heads()).join(' | ') === h5.join(' | '), 'the next search: B is remembered; A (its run-up is cut at his position) is asked again', await ev('window.__calls.hops'));
    await cancel();
    await seedWorld(Object.assign({}, W, { hops: [{ at: A, extra: -1 }, { at: B, extra: -1 }] }));
    await staleStart();
    await openFuel();
    check((await heads()).join(' | ') === 'fuelOther:Other stations (4)', 'no answer from TomTom: all four are still listed, under Other stations', await heads());
    await cancel();

    check(page.logs.length === 0, 'no page errors', page.logs);
  } finally {
    await cleanup();
  }
}

main().then(() => {
  console.log('\n' + passes + ' passed, ' + fails + ' failed');
  process.exit(fails ? 1 : 0);
}).catch((e) => {
  console.log('SMOKE ERROR: ' + (e && e.stack || e));
  console.log('\n' + passes + ' passed, ' + (fails + 1) + ' failed');
  process.exit(1);
});

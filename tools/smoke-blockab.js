#!/usr/bin/env node
/* Block AB (item 76, 11 Dec 2026): the fuel shortlist on the real road. Mocked browser smoke (no network, no real keys).
 *   node tools/smoke-blockab.js
 * World: Calvin just north of Caltex Taman Segar on Jalan Cheras, next stop a Shah Alam factory, then Home. The road goes south
 * past Taman Segar, then west; eleven Caltex stations sit on the straight line from him to Shah Alam, each more than 1 km off the road.
 * The old straight-line ranking puts Taman Segar 12th (never priced); on the road it is the closest and is offered first.
 * Then: a lost connection on the road request is retried once; two lost requests = that leg falls back, silently, and the
 * search still offers a station. Needs Node 22+ and Chrome / Edge (CHROME=<path>).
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
      if (url.includes('/calculateRoute/')) { 
        // road note 120: a hop (from : station : to) is its straight pieces long, plus W.hops' extra metres for that station; -1 = no route
        const hp = url.split('/calculateRoute/')[1].split('/')[0].split(':').map((x) => ({ lat: +x.split(',')[0], lng: +x.split(',')[1] }));
        if (hp.length === 3) {
          window.__calls.hops = (window.__calls.hops || 0) + 1;
          const hx = W && W.hops && W.hops.find((o) => km(o.at, hp[1]) < 0.2);
          if (hx && hx.extra === -1) return new Response('{}', { status: 400 });
          const hm = (km(hp[0], hp[1]) + km(hp[1], hp[2])) * 1000 + (hx ? hx.extra : 0);
          return json({ routes: [{ summary: { travelTimeInSeconds: 120, lengthInMeters: Math.round(hm) } }] });
        } // the Routing API: one leg per request, coordinates in the path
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

    // ---------- world 3: 10 Dec 2026, item 76 ----------
    const H = { lat: 3.1500, lng: 101.6000 };                   // the end (synthetic: north of Shah Alam, so its leg is clear of the test stations)
    const GS = { lat: 3.0450, lng: 101.5600 };                  // the Shah Alam factory (synthetic position)
    const O = { lat: 3.1010, lng: 101.7440 };                   // his position, just north of Taman Segar on Jalan Cheras
    const TS = { lat: 3.0885, lng: 101.7452 };                  // Caltex Taman Segar, beside the road
    const ROAD = [O, { lat: 3.0880, lng: 101.7445 }, { lat: 3.0760, lng: 101.7300 }, { lat: 3.0650, lng: 101.6900 }, { lat: 3.0550, lng: 101.6200 }, GS];
    // eleven stations on the straight line O -> GS (the old ranking's favourites), each 1.4-2.6 km from the road
    const RULER = [];
    for (let k = 0; k < 11; k++) { const f = 0.10 + k * 0.05; RULER.push({ lat: O.lat + (GS.lat - O.lat) * f, lng: O.lng + (GS.lng - O.lng) * f }); }
    const places = [{ id: 'caltexSegar', displayName: { text: 'Caltex Taman Segar' }, formattedAddress: 'Jalan Cheras, Taman Segar, 56100 Kuala Lumpur', location: { latitude: TS.lat, longitude: TS.lng } }]
      .concat(RULER.map((p, k) => ({ id: 'caltexRuler' + k, displayName: { text: 'Caltex Ruler ' + (k + 1) }, formattedAddress: 'Jalan Lurus ' + (k + 1), location: { latitude: p.lat, longitude: p.lng } })));
    const W3 = { at: Date.UTC(2026, 11, 10, 4, 10, 0), gps: O, places,
      roads: [{ a: O, b: GS, pts: ROAD }],
      legs: [{ name: 'O>GS', a: O, b: GS, min: 30 }, { name: 'O>TS', a: O, b: TS, min: 2 }, { name: 'TS>GS', a: TS, b: GS, min: 28.4 }] };
    const SEED3 = {
      'waypoint:settings:main': { googleKey: 'test-google', tomtomKey: 'test-tomtom', seeded: true, defaultLang: 'ms', nav: 'waze', driverName: 'Calvin' },
      'waypoint:places:home': { id: 'home', name: 'Home (Bloomsvale)', address: 'Bloomsvale', lat: H.lat, lng: H.lng, type: 'home', dwellMin: 0, closedWindows: [] },
      'waypoint:places:pGS': { id: 'pGS', name: 'Gas Spring Manufacturer', address: 'Shah Alam', lat: GS.lat, lng: GS.lng, type: 'supplier', dwellMin: 10, closedWindows: [] },
      'waypoint:jobs:jG': { id: 'jG', pickups: [], inHandItem: 'Gas spring', deliveryPlaceId: 'pGS', notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null, createdAt: '2026-12-10T00:30:00.000Z' },
    };
    const seedWorld = async (w) => {
      await ev('(() => { localStorage.clear(); const s = ' + JSON.stringify(SEED3) + '; Object.keys(s).forEach((k) => localStorage.setItem(k, JSON.stringify(s[k]))); localStorage.setItem("__seeded", "1"); localStorage.setItem("__world", ' + JSON.stringify(JSON.stringify(w)) + '); return true; })()');
      await send('Page.navigate', { url: appUrl });
      await waitFor('document.querySelector("#planBtn") && window.__world', 'the Plan tab');
      await click('#planBtn');
      await waitFor('window.WaypointDebug && WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && document.querySelector("#fuelBtn")', 'the planned route');
    };
    const liveAt = async () => ev('(() => { window.__gps = ' + JSON.stringify(O) + '; WaypointDebug.S.loc.origin = { lat: ' + O.lat + ', lng: ' + O.lng + ', usedAt: Date.now() }; return true; })()');
    const openFuel = async () => {
      await liveAt(); await sleep(400); await liveAt();
      const t0 = await ev('window.__calls.tomtom');
      await click('#fuelBtn');
      await waitFor('document.querySelector("#fuelAdd")', 'the fuel preview', 15000);
      return (await ev('window.__calls.tomtom')) - t0;
    };
    const cancel = async () => { await click('#fuelCancel'); await waitFor('!document.querySelector(".backdrop")', 'the sheet to close'); };

    console.log('1. the 10 Dec case: Taman Segar is on the road');
    await send('Page.navigate', { url: appUrl }); // the app's origin first (localStorage)
    await waitFor('document.querySelector("#planBtn")', 'the app');
    await seedWorld(W3);
    check((await ev('WaypointDebug.S.plan.result.plans[0].stops.map((s) => s.placeId).join()')) === 'pGS', 'the route: Gas Spring Manufacturer, then Home');
    const req1 = await openFuel();
    check(/^Caltex Taman Segar$/.test(await text('#fuelName')), 'the first station offered is Caltex Taman Segar', await text('#fuelName'));
    check(/^\+0 min · [\d.]+ km ahead$/.test(await text('#fuelDetour')), 'its line reads "+0 min · X km ahead" (2 + 28.4 - 30; block AD)', await text('#fuelDetour'));
    const sheet1 = await sheetText();
    check(!/null|undefined/.test(sheet1), 'the sheet prints no missing value');
    check(/^Add fuel stop/.test(sheet1) && !/road|shape/i.test(sheet1), 'no new words on the sheet (nothing about roads)', sheet1);
    await cancel();
    const s1 = (await searches()).slice(-1)[0];
    check(s1 && s1.shortlist.length === 10, 'ten stations priced (was at most 8)', s1 && s1.shortlist.length);
    check(s1 && s1.shortlist[0].name === 'Caltex Taman Segar' && s1.shortlist[0].offRoadKm != null && s1.shortlist[0].offRoadKm < 0.2, 'record: Taman Segar first, under 0.2 km from the road', s1 && s1.shortlist[0]);
    const rulerOff = s1 ? s1.shortlist.filter((r) => /Ruler/.test(r.name)).map((r) => r.offRoadKm) : [];
    check(rulerOff.length === 9 && rulerOff.every((d) => d > 1), 'record: the nine straight-line stations priced are each more than 1 km from the road', rulerOff);
    check(s1 && Array.isArray(s1.roads) && s1.roads.length === 2 && s1.roads[0].src === 'fresh' && s1.roads[0].points === ROAD.length, 'record: leg 0 (your location -> Gas Spring) took its road fresh, ' + ROAD.length + ' points', s1 && s1.roads);
    check(s1 && s1.roads[1].src === 'plan', 'record: leg 1 (Gas Spring -> Home) took the road PLAN\'s check kept (no request)', s1 && s1.roads);
    check(req1 <= 2 + 20, 'TomTom requests for the search (' + req1 + ') within legs + 20 = 22', req1);
    const oldRank = await ev('(() => { const r = WaypointDebug.S.days && Object.values(WaypointDebug.S.days).find((x) => Array.isArray(x.fuelSearches)).fuelSearches.slice(-1)[0].route; const a = r[0], b = r[1]; const st = WaypointDebug.S.fuelStations.filter((x) => /Caltex/.test(x.name)); const e = st.map((x) => ({ n: x.name, e: Fuel.estAddedMin(a, x, b, Budget.speedFor, Budget.ROAD_FACTOR) })).sort((p, q) => p.e - q.e); return e.findIndex((x) => x.n === "Caltex Taman Segar") + 1; })()');
    check(oldRank > 10, 'the old straight-line estimate ranks Taman Segar ' + oldRank + 'th of 12, outside the ten priced (the 10 Dec miss)', oldRank);
    check((await ev('window.__calls.dropped || 0')) === 0, 'no lost connection in this search');

    console.log('2. a lost connection on the road request: retried once');
    await seedWorld(Object.assign({}, W3, { dropShape: 1, dropFrom: O }));
    const sh0 = await ev('window.__calls.shapes || 0');
    await openFuel();
    check((await ev('window.__calls.dropped')) === 1, 'the first road request for your location -> Gas Spring lost its connection');
    check(/^Caltex Taman Segar$/.test(await text('#fuelName')), 'after the retry Taman Segar is still offered first', await text('#fuelName'));
    await cancel();
    const s2 = (await searches()).slice(-1)[0];
    check(s2 && s2.roads[0].src === 'fresh' && s2.roads[0].points === ROAD.length, 'record: leg 0 road fresh, from the retry', s2 && s2.roads);
    check(((await ev('window.__calls.shapes || 0')) - sh0) >= 2, 'two road requests for that leg (the lost one and the retry)');

    console.log('3. two lost connections: that leg falls back to the straight line, silently');
    await seedWorld(Object.assign({}, W3, { dropShape: 2, dropFrom: O }));
    await openFuel();
    check((await ev('window.__calls.dropped')) === 2, 'both road requests for that leg lost their connection');
    const name3 = await text('#fuelName');
    check(/^Caltex /.test(name3), 'a station is still offered (' + name3 + ')', name3);
    const sheet3 = await sheetText();
    check(!/road|shape|null|undefined/i.test(sheet3), 'nothing new on the sheet about the fallback', sheet3);
    await cancel();
    const s3 = (await searches()).slice(-1)[0];
    check(s3 && s3.roads[0].src === 'none' && s3.roads[0].points === 0, 'record: leg 0 src "none" (fell back)', s3 && s3.roads);
    check(s3 && s3.shortlist.length > 0 && s3.shortlist.every((r) => r.offRoadKm != null), 'record: every priced station still has a distance (to the straight line on the fallback leg)', s3 && s3.shortlist.map((r) => r.offRoadKm));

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

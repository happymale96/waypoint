#!/usr/bin/env node
/* Mocked browser smoke for "From Notion" (relay slice 1, the phone's side; no screenshots, no network, no real keys).
 *   node tools/smoke-notion.js
 * PINNED clock 16 Dec 2026 08:00 MYT, TomTom mocked, 384 px, MOBILE, touch on, and a mocked relay at https://relay.test answering
 * GET /phone/changes (first sync: eight rows; later: its change log). Every place, person and status here is invented.
 * Checks: the first sync's eight cards (Same as your job, a "Deliver to:" pick, "Item is at:", TOMORROW collect-only, a first-word place
 * preselected, Office preselected for IN OFFICE, IN OFFICE ignored on a put-office row, collect-only = collect only), Accept greyed until
 * a pick is made, what each Accept does to the jobs, Decline / Undo, "Other place", a later poll (REMOVED, CHANGED with "was:",
 * learned words preselected, collect-only -> collect-and-send), the Settings card (status line, address cleaned, a poll never
 * redraws under his typing), the records and the export, and that no card is wider than the screen in Roboto and Inter.
 * Exit 1 on failure. Needs Node 22+ and Chrome or Edge (set CHROME=<path> to choose one).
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

const PIN = Date.UTC(2026, 11, 16, 0, 0, 0); // 16 Dec 2026 08:00 MYT
const HOME = { id: 'home', name: 'Home (Riverside)', address: 'Riverside', lat: 3.076, lng: 101.661, type: 'home', dwellMin: 0, closedWindows: [] };
const place = (id, name, lat, lng, type) => ({ id, name, address: name + ' St', lat, lng, type: type || 'factory', dwellMin: 10, closedWindows: [] });
const job = (id, o) => Object.assign({ id, pickups: [], inHandItem: '', deliveryPlaceId: null, notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'pending', doneAt: null }, o);
const CS = 'Me: collect then send', COL = 'Me: collect only', PUT = 'Me: collect put office', SEND = 'Me: to send', COLT = 'Collect tomorrow';
const SEED = {
  'waypoint:settings:main': { googleKey: '', tomtomKey: 'test-tomtom', relayAddress: 'https://relay.test', relayKey: 'k-0123456789abcdef', seeded: true, defaultLang: 'ms', nav: 'waze', driverName: 'Driver', autoReach: false, keepScreenOn: false, lunchBreakOn: false, afterStop: 'off', homePlaceId: 'home' },
  'waypoint:places:home': HOME,
  'waypoint:places:office': Object.assign(place('office', 'Office (Works)', 3.10, 101.72, 'office'), { pinned: true }),
  'waypoint:places:kestrel': place('kestrel', 'Kestrel Press Sdn Bhd', 3.10, 101.661, 'supplier'),
  'waypoint:places:marlin': place('marlin', 'Marlin Supplies', 3.12, 101.661, 'supplier'),
  'waypoint:places:gale': place('gale', 'Gale Spring Works', 3.14, 101.661, 'supplier'),
  'waypoint:places:sinora': place('sinora', 'Sinora Hardware', 3.09, 101.70, 'supplier'),
  'waypoint:places:kobalt': place('kobalt', 'Kobalt', 3.095, 101.71, 'supplier'),
  'waypoint:places:asterion': place('asterion', 'Asterion Steel Sdn Bhd', 3.16, 101.661),
  'waypoint:places:borealis': place('borealis', 'Borealis International Sdn Bhd', 3.12, 101.73),
  'waypoint:places:borealishq': place('borealishq', 'Borealis HQ', 3.02, 101.62),
  'waypoint:places:vantor': place('vantor', 'Vantor Plastics', 3.04, 101.60),
  'waypoint:jobs:jK': job('jK', { pickups: [{ placeId: 'kestrel', item: 'Valve', done: false }], deliveryPlaceId: 'asterion', createdAt: '2026-12-16T00:00:01.000Z' }),
  'waypoint:jobs:jIn': job('jIn', { inHandItem: 'Fuse', deliveryPlaceId: 'vantor', createdAt: '2026-12-16T00:00:02.000Z' }),
};
const ROWS = [
  { pageId: 'p1', customer: 'Asterion Rahim', supplier: 'Kestrel Press valve 5/2', status: CS, tracking: '' },
  { pageId: 'p2', customer: 'Borealis Yusuf', supplier: 'IN OFFICE Relay 24V', status: CS, tracking: '' },
  { pageId: 'p3', customer: 'Vantor Plastics', supplier: 'Ribbon 110', status: SEND, tracking: '' },
  { pageId: 'p4', customer: 'Vantor Plastics', supplier: 'Newshop bearing 6204', status: COLT, tracking: '' },
  { pageId: 'p5', customer: 'Asterion Steel', supplier: 'Sinora Lighting cable 3 core', status: CS, tracking: '' },
  { pageId: 'p6', customer: 'Asterion Steel', supplier: 'IN OFFICE Marlin Supplies motor 1HP', status: SEND, tracking: '' },
  { pageId: 'p7', customer: 'Keep stock', supplier: 'IN OFFICE Gale Spring Works spring 200N', status: PUT, tracking: '' },
  { pageId: 'p8', customer: 'Asterion Steel Rahim', supplier: 'Kestrel Press belt 2m', status: COL, tracking: '' },
];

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
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
  Object.defineProperty(navigator, 'share', { configurable: true, value: () => Promise.resolve() });
  window.__perm = 'default';
  Object.defineProperty(window, 'Notification', { configurable: true, writable: true, value: { get permission() { return window.__perm; }, requestPermission: async () => 'granted' } });
  window.__exported = null;
  const realCreate = URL.createObjectURL;
  URL.createObjectURL = (b) => { try { b.text().then((t) => { if (/"app": "waypoint"/.test(t)) window.__exported = t; }); } catch (e) { /* ignore */ } return realCreate.call(URL, b); };
  const realAClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute('download')) return; return realAClick.call(this); };
  const km = (a, b) => { const r = Math.PI / 180, dl = (b.lat - a.lat) * r, dg = (b.lng - a.lng) * r;
    const x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dg / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
  const realFetch = window.fetch.bind(window);
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  window.__relayCalls = []; window.__relayDown = false;
  window.__relayData = { seq: 7, log: [], rows: ${JSON.stringify(ROWS)} };
  window.fetch = async (url, init) => {
    url = String(url);
    if (url.includes('api.tomtom.com')) {
      if (url.includes('/calculateRoute/')) {
        const q = url.split('/calculateRoute/')[1].split('/')[0].split(/[,:]/).map(Number);
        const k = km({ lat: q[0], lng: q[1] }, { lat: q[2], lng: q[3] }), s = Math.round(k * 1.3 / 40 * 3600) + 60;
        return json({ routes: [{ summary: { travelTimeInSeconds: s, historicTrafficTravelTimeInSeconds: s, lengthInMeters: Math.round(k * 1300) } }] });
      }
      return new Response('{}', { status: 500 });
    }
    if (url.startsWith('https://relay.test')) {
      window.__relayCalls.push({ url, auth: init && init.headers && init.headers.authorization });
      if (window.__relayDown) throw new TypeError('Failed to fetch');
      const since = Number(new URL(url).searchParams.get('since')) || 0, R = window.__relayData;
      if (!(since > 0) || since > R.seq) return json({ seq: R.seq, first: true, ready: true, rows: R.rows });
      return json({ seq: R.seq, first: false, ready: true, changes: R.log.filter((c) => c.seq > since), tracking: R.tracking || {} });
    }
    if (url.includes('googleapis.com')) return new Response('{}', { status: 500 });
    return realFetch(url, init);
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
    const waitFor = async (expr, what, ms) => { const end = Date.now() + (ms || 10000); while (Date.now() < end) { if (await ev('(async () => !!(await (' + expr + ')))()').catch(() => false)) return true; await sleep(100); } throw new Error('timeout waiting for ' + what + (page.logs.length ? ' [page: ' + page.logs.join(' | ') + ']' : '')); };
    const click = (sel) => ev('(() => { const e = document.querySelector(' + JSON.stringify(sel) + '); if (!e) throw new Error("no " + ' + JSON.stringify(sel) + '); e.click(); return true; })()');
    const text = (sel) => ev('(() => { const e = document.querySelector(' + JSON.stringify(sel) + '); return e ? e.textContent : null; })()');
    const advance = (ms) => ev('window.__advance(' + ms + ')');
    const tab = async (name) => { await click('#tabs button[data-tab="' + name + '"]'); await sleep(200); };
    const S = (x) => ev('WaypointDebug.S.' + x);
    const cardSel = (pid) => '.fn-card[data-card^="n_' + pid + '_"]';
    const cardTxt = (pid) => ev('(() => { const c = document.querySelector(' + JSON.stringify(cardSel(pid)) + '); if (!c) return null; return { tag: c.querySelector(".fn-tag").textContent, route: c.querySelector(".fn-route").textContent, l2: [...c.querySelectorAll(".fn-l2")].map((e) => e.textContent), same: (c.querySelector(".fn-same") || {}).textContent || "", raw: c.querySelector(".fn-raw").textContent, picks: [...c.querySelectorAll(".fn-pick")].map((p) => p.querySelector(".fn-pick-l").textContent + [...p.querySelectorAll("button")].map((b) => (b.classList.contains("on") ? "*" : "") + b.textContent).join("|")), acc: c.querySelector("[data-act=accept]") ? c.querySelector("[data-act=accept]").disabled : null, cls: c.className }; })()');
    const poll = async () => { await advance(130000); await ev('document.dispatchEvent(new Event("visibilitychange")), true'); await sleep(600); };
    const jobBy = (pid) => S('jobs.find((j) => j.notionPageId === ' + JSON.stringify(pid) + ')');

    await send('Page.navigate', { url: base + '/index.html' });
    await waitFor('window.WaypointDebug && document.getElementById("fromNotion")', 'the From Notion section after the first sync');
    const jobs0 = await S('jobs.length');
    console.log('1. First sync: eight cards');
    check(await text('#fromNotion h2') === 'From Notion (8)', 'heading "From Notion (8)"', await text('#fromNotion h2'));
    const c0 = await ev('window.__relayCalls[0]');
    check(c0.url === 'https://relay.test/phone/changes?since=0' && c0.auth === 'Bearer k-0123456789abcdef', 'the relay was asked once, with the key', c0);
    check(await ev('document.getElementById("fromNotion").nextElementSibling.id === "jobsHead"'), 'the section sits right above "Jobs (N)"');
    let c = await cardTxt('p1');
    check(c.tag === 'NEW' && c.route === 'Kestrel Press → Asterion Steel' && c.l2[0] === 'valve 5/2' && c.same === 'Same as your job: Kestrel Press → Asterion Steel · Valve' && c.raw === 'Notion: Asterion Rahim · Kestrel Press valve 5/2' && c.acc === false && !c.picks.length, 'p1: Same as your job, the job\'s own route, Accept ready, no pick rows', c);
    c = await cardTxt('p2');
    check(c.route === 'Office (Works) → ?' && c.l2[0] === 'Relay 24V' && c.picks.length === 1 && c.picks[0] === 'Deliver to:Borealis International|Borealis HQ|Other place' && c.acc === true, 'p2: IN OFFICE -> the office; "Borealis" fits two places: a pick row, none picked, "Other place", Accept greyed', c);
    c = await cardTxt('p3');
    check(c.route === '? → Vantor Plastics' && c.picks[0] === 'Item is at:Office|With you' && c.acc === true, 'p3: send row asks "Item is at:", nothing preselected, Accept greyed', c);
    c = await cardTxt('p4');
    check(c.tag === 'TOMORROW' && c.route === '? → With you' && c.picks.length === 1 && c.picks[0] === 'Collect from:Vantor Plastics|Other place' && c.acc === true, 'p4: collect tomorrow = collect only; the customer offered as the pickup, not preselected', c);
    c = await cardTxt('p5');
    check(c.route === 'Sinora Hardware → Asterion Steel' && c.l2[0] === 'Lighting cable 3 core' && c.picks[0] === 'Collect from:*Sinora Hardware|Other place' && c.acc === false, 'p5 (12E): a place from its first word alone is filled in, its row shown preselected, Accept ready', c);
    c = await cardTxt('p6');
    check(c.route === 'Office (Works) → Asterion Steel' && c.l2[0] === 'motor 1HP' && c.picks[0] === 'Item is at:*Office|With you' && c.acc === false, 'p6 (12F): IN OFFICE on a send row: Office preselected, the supplier name out of the item', c);
    c = await cardTxt('p7');
    check(c.route === 'Gale Spring Works → Office (Works)' && c.l2[0] === 'spring 200N' && /IN OFFICE/.test(c.raw) && !c.picks.length && c.acc === false, 'p7 (13:04): IN OFFICE on a put-office row is ignored: supplier -> Office; the raw line keeps it', c);
    c = await cardTxt('p8');
    check(c.tag === 'NEW' && c.route === 'Kestrel Press → With you' && c.l2[0] === 'belt 2m' && !c.picks.length && c.acc === false, 'p8 (13:04): collect-only = collect only, no "Deliver to"', c);
    for (const font of ['Roboto', 'Inter']) {
      await ev('(() => { let s = document.getElementById("__font"); if (!s) { s = document.createElement("style"); s.id = "__font"; document.head.append(s); } s.textContent = "body, button, input { font-family: ' + font + ', sans-serif !important; }"; return true; })()');
      await sleep(150);
      const w = await ev('[...document.querySelectorAll(".fn-card")].map((c) => { const r = c.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), over: [...c.querySelectorAll("*")].some((e) => e.getBoundingClientRect().right > r.right + 0.5) }; })');
      check(w.length === 8 && w.every((x) => x.l >= 0 && x.r <= 384 && !x.over) && await ev('document.documentElement.scrollWidth <= 384'), font + ': every card and everything in it inside 384 px', w);
    }
    await ev('document.getElementById("__font").remove(), true');

    console.log('2. Accept, Decline, Undo, Other place');
    await click(cardSel('p1') + ' [data-act=accept]'); await sleep(300);
    check(await S('jobs.length') === jobs0 && await S('jobs.find((j) => j.id === "jK").notionPageId') === 'p1' && await S('jobs.find((j) => j.id === "jK").notionRow.customer') === 'Asterion Rahim' && await S('notion.links.p1') === 'jK' && !(await cardTxt('p1')) && await text('#fromNotion h2') === 'From Notion (7)', 'p1 Accept: the typed job gets the row (and remembers it), no second job, the card goes');
    await click(cardSel('p3') + ' [data-pick=at] button:nth-child(2)'); await sleep(250);
    c = await cardTxt('p3');
    check(c.route === 'With you → Vantor Plastics' && c.acc === false && c.picks[0] === 'Item is at:Office|*With you', 'p3: "With you" picked: the route says so, Accept ready', c);
    await click(cardSel('p3') + ' [data-act=accept]'); await sleep(300);
    let j = await jobBy('p3');
    check(j && j.pickups.length === 0 && j.inHandItem === 'Ribbon 110' && j.deliveryPlaceId === 'vantor' && j.status === 'pending' && await S('jobs.length') === jobs0 + 1, 'p3 Accept: an in-hand job to Vantor Plastics', j);
    check(await ev('!!document.querySelector(".card.job[data-job=" + JSON.stringify(WaypointDebug.S.jobs.find((j) => j.notionPageId === "p3").id) + "]")'), 'the new job is a row on the Plan tab');
    await click(cardSel('p2') + ' [data-pick=to] .seg button:nth-child(1)'); await sleep(250);
    c = await cardTxt('p2');
    check(c.route === 'Office (Works) → Borealis International' && c.acc === false, 'p2: a place picked, Accept ready', c);
    await click(cardSel('p2') + ' [data-act=accept]'); await sleep(300);
    j = await jobBy('p2');
    check(j && j.pickups[0].placeId === 'office' && j.pickups[0].item === 'Relay 24V' && j.deliveryPlaceId === 'borealis', 'p2 Accept: Office -> Borealis International, item "Relay 24V"', j);
    check(JSON.stringify(await S('notion.aliases')) === JSON.stringify({ 'borealis yusuf': ['borealis'] }), 'the whole customer text is remembered, never a single word (decision 2)', await S('notion.aliases'));
    await click(cardSel('p4') + ' [data-act=decline]'); await sleep(250);
    c = await cardTxt('p4');
    check(c.tag === 'DECLINED' && /declined/.test(c.cls) && c.acc === null && await text(cardSel('p4') + ' [data-act=undo]') === 'Undo' && await text('#fromNotion h2') === 'From Notion (4)', 'p4 Decline: greyed, tag DECLINED, one Undo, not counted', c);
    await click(cardSel('p4') + ' [data-act=undo]'); await sleep(250);
    check((await cardTxt('p4')).tag === 'TOMORROW' && await text('#fromNotion h2') === 'From Notion (5)', 'Undo brings it back');
    await click(cardSel('p4') + ' [data-pick=from] .fn-other'); await sleep(400);
    const picked = await ev('(() => { const sh = document.querySelector(".sheet.picker"); if (!sh) return "no picker"; const row = [...sh.querySelectorAll("button, [role=button], li, .card")].find((e) => /^Kobalt/.test(e.textContent.trim())); if (!row) return "no Kobalt row: " + sh.textContent.slice(0, 120); row.click(); return "ok"; })()');
    await sleep(400);
    c = await cardTxt('p4');
    check(picked === 'ok' && c && c.route === 'Kobalt → With you' && c.acc === false && c.picks[0] === 'Collect from:Vantor Plastics|*Kobalt', '"Other place" opens the place search; the place chosen takes its button', { picked, c });
    await click(cardSel('p4') + ' [data-act=accept]'); await sleep(300);
    j = await jobBy('p4');
    check(j && j.status === 'parked' && j.pickups[0].placeId === 'kobalt' && j.pickups[0].item === 'Newshop bearing 6204' && j.deliveryPlaceId === null && j.notes === 'Vantor Plastics', 'p4 Accept: a parked just-collect job, the customer in its notes', j);
    check((await S('notion.aliases["newshop bearing"]') || []).join() === 'kobalt', 'the pickup text\'s first two words are remembered', await S('notion.aliases'));
    for (const pid of ['p5', 'p6', 'p7', 'p8']) { await click(cardSel(pid) + ' [data-act=accept]'); await sleep(300); }
    const J5 = await jobBy('p5'), J6 = await jobBy('p6'), J7 = await jobBy('p7'), J8 = await jobBy('p8');
    check(J5.pickups[0].placeId === 'sinora' && J5.deliveryPlaceId === 'asterion' && J6.pickups[0].placeId === 'office' && J6.pickups[0].item === 'motor 1HP'
      && J7.pickups[0].placeId === 'gale' && J7.deliveryPlaceId === 'office' && J8.pickups[0].placeId === 'kestrel' && J8.deliveryPlaceId === null && J8.notes === 'Asterion Steel Rahim', 'p5–p8 Accept: each job as its card showed', [J5, J6, J7, J8]);
    check(!(await ev('document.getElementById("fromNotion")')), 'no cards left: the section is gone');

    console.log('3. A later poll');
    const calls0 = await ev('window.__relayCalls.length');
    await ev('(() => { const R = window.__relayData; R.seq = 12; R.log = [' +
      '{ seq: 8, kind: "removed", pageId: "p3", customer: "Vantor Plastics", supplier: "Ribbon 110", status: "Me: to send", now: "Sent", at: 1 },' +
      '{ seq: 9, kind: "changed", pageId: "p2", customer: "Borealis HQ Nadia", supplier: "IN OFFICE Relay 24V", status: "Me: collect then send", was: { customer: "Borealis Yusuf", supplier: "IN OFFICE Relay 24V", status: "Me: collect then send" }, at: 2 },' +
      '{ seq: 10, kind: "new", pageId: "p9", customer: "Borealis Yusuf", supplier: "Newshop bearing seal kit", status: "Me: collect then send", at: 3 },' +
      '{ seq: 11, kind: "changed", pageId: "p8", customer: "Asterion Steel Rahim", supplier: "Kestrel Press belt 2m", status: "Me: collect then send", statusOnly: true, was: { customer: "Asterion Steel Rahim", supplier: "Kestrel Press belt 2m", status: "Me: collect only" }, at: 4 },' +
      '{ seq: 12, kind: "changed", pageId: "p7", customer: "Keep stock", supplier: "Gale Spring Works spring 200N", status: "Me: collect put office", at: 5 }]; R.tracking = { p9: "SF555" }; return true; })()');
    await poll();
    await waitFor('document.getElementById("fromNotion")', 'cards after the later poll');
    check(await ev('window.__relayCalls.length') === calls0 + 1 && /since=7$/.test((await ev('window.__relayCalls[window.__relayCalls.length - 1]')).url), 'one more request, asking from the last number seen (7)');
    c = await cardTxt('p3');
    check(c.tag === 'REMOVED' && /removed/.test(c.cls) && c.route === 'With you → Vantor Plastics' && c.acc === false, 'p3: REMOVED card showing his job', c);
    c = await cardTxt('p2');
    check(c.tag === 'CHANGED' && c.route === 'Office (Works) → Borealis HQ' && c.l2.includes('Relay 24V') && c.l2.includes('was: Office (Works) → Borealis International') && !c.picks.length && c.acc === false, 'p2: CHANGED: his job after Accept, "was:" his job now', c);
    c = await cardTxt('p9');
    check(c.tag === 'NEW' && c.route === 'Kobalt → Borealis International' && c.l2[0] === 'seal kit' && c.picks.join(' / ') === 'Collect from:*Kobalt|Other place / Deliver to:*Borealis International|Other place' && c.acc === false, 'p9 (decision 2): both places filled in from his words, each row preselected', c);
    c = await cardTxt('p8');
    check(c.tag === 'CHANGED' && c.route === 'Kestrel Press → Asterion Steel' && c.l2.includes('was: Kestrel Press → With you') && !c.picks.length, 'p8: collect-only -> collect-and-send: the customer becomes the delivery', c);
    check(!(await cardTxt('p7')), 'p7: IN OFFICE taken off a put-office row: no card');
    check(await S('notion.cards.find((c) => c.pageId === "p9").row.tracking') === 'SF555', 'a tracking number typed later reaches the card');
    const before = await S('jobs.length');
    await click(cardSel('p3') + ' [data-act=accept]'); await sleep(300);
    check(await S('jobs.length') === before - 1 && !(await jobBy('p3')) && !(await S('notion.links.p3')), 'REMOVED Accept: the job is taken off');
    await click(cardSel('p2') + ' [data-act=accept]'); await sleep(300);
    j = await jobBy('p2');
    check(j.deliveryPlaceId === 'borealishq' && j.pickups[0].placeId === 'office' && j.notionRow.customer === 'Borealis HQ Nadia' && await S('jobs.length') === before - 1, 'CHANGED Accept: the same job moves to Borealis HQ and keeps the new row', j);
    await click(cardSel('p8') + ' [data-act=accept]'); await sleep(300);
    j = await jobBy('p8');
    check(j.deliveryPlaceId === 'asterion' && j.pickups[0].placeId === 'kestrel' && j.pickups[0].item === 'belt 2m', 'CHANGED Accept: the just-collect job now delivers, its pickup kept', j);
    await click(cardSel('p9') + ' [data-act=decline]'); await sleep(250);
    const recs = await S('notion.records.map((r) => r.action + ":" + r.kind + ":" + ((r.guess && r.guess.op) || ""))');
    check(recs.join() === 'accept:new:link,accept:new:add,accept:new:add,decline:new:add,undo:new:,accept:new:add,accept:new:add,accept:new:add,accept:new:add,accept:new:add,accept:removed:remove,accept:changed:update,accept:changed:update,decline:new:add', 'every tap left a record (guess, pick, action)', recs);

    console.log('4. Settings, the export, the next day');
    const n1 = await ev('window.__relayCalls.length');
    await ev('document.dispatchEvent(new Event("visibilitychange")), true'); await sleep(300);
    check(await ev('window.__relayCalls.length') === n1, 'back to the front within 2 minutes: the relay is not asked again');
    await tab('settings');
    check(await text('#notionCard h2') === 'Notion' && await ev('[...document.querySelectorAll("#notionCard label.field")].map((l) => l.textContent).join("|")') === 'Relay address|Relay key' && await text('#notionLine') === 'Notion: connected' && await ev('document.getElementById("relayKey").type') === 'password', 'Settings: card "Notion", two boxes, "Notion: connected"');
    await ev('(() => { const k = document.getElementById("relayKey"); k.focus(); k.value = "half-typed"; return true; })()');
    await ev('window.__relayDown = true'); await poll();
    check(await text('#notionLine') === "Notion: can't reach the relay" && await ev('document.getElementById("relayKey").value') === 'half-typed' && await ev('document.activeElement && document.activeElement.id') === 'relayKey', 'minor (a): a poll updates the line in place and never wipes what he is typing', await text('#notionLine'));
    await ev('(() => { const k = document.getElementById("relayKey"); k.value = "k-0123456789abcdef"; k.blur(); return true; })()');
    await ev('window.__relayDown = false'); await poll();
    check(await text('#notionLine') === 'Notion: connected', 'and connected again on the next answer');
    await ev('(() => { const a = document.getElementById("relayAddress"); a.value = "relay.test/status"; a.dispatchEvent(new Event("change")); return true; })()'); await sleep(500);
    check(await S('settings.relayAddress') === 'https://relay.test' && await ev('document.getElementById("relayAddress").value') === 'https://relay.test' && await text('#notionLine') === 'Notion: connected', 'minor (b): an address typed without https is cleaned', await S('settings.relayAddress'));
    await ev('(() => { const a = document.getElementById("relayAddress"); a.value = "not an address"; a.dispatchEvent(new Event("change")); return true; })()'); await sleep(500);
    check(await text('#notionLine') === 'Notion: not set up', 'a still-bad address reads "Notion: not set up"', await text('#notionLine'));
    await ev('(() => { const a = document.getElementById("relayAddress"); a.value = "https://relay.test"; a.dispatchEvent(new Event("change")); return true; })()'); await sleep(500);
    await ev('[...document.querySelectorAll("button")].find((b) => b.textContent === "Export JSON").click(), true');
    await waitFor('window.__exported', 'the export');
    const ex = JSON.parse(await ev('window.__exported'));
    check(Array.isArray(ex.notionRecords) && ex.notionRecords.length === 14 && ex.notionWords && ex.notionWords['borealis yusuf'] && !('relayKey' in ex.settings) && !('relayAddress' in ex.settings) && !JSON.stringify(ex).includes('k-0123456789abcdef'), 'Export JSON: records and words in, the relay address and key never', Object.keys(ex));
    await tab('plan');
    check((await cardTxt('p9')).tag === 'DECLINED', 'the declined card is still there, greyed, the same day');
    await advance(24 * 3600e3); await poll(); await sleep(300);
    check(!(await cardTxt('p9')), 'the next day the greyed card is gone');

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

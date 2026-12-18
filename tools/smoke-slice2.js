#!/usr/bin/env node
/* Mocked browser smoke for relay slice 2 (17 Dec): DONE writes the office's Notion row back (no network, no real keys).
 *   node tools/smoke-slice2.js
 * The same world as smoke-notion (every name and status invented), plus a mocked POST /phone/write that behaves as the relay
 * does (written / already / changed / deleted against a pretend Notion row). Checks: Accept keeps the row's status and starts a
 * write cycle; a collection's DONE writes "collected" only after the 10 s hold, the delivery's DONE writes "sent" expecting that
 * write; Undo of the DONE puts the row back; a row the office changed is left and said so; with the relay down the write waits
 * quietly; the End day card ("Not yet in Notion: N", "Not written to Notion" + lines) and the CSV's notion column; Export JSON
 * carries notionWrites. Exit 1 on failure. Needs Node 22+ and Chrome or Edge (set CHROME=<path> to choose one).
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
const GOT = 'Got It', OVER = 'Handed Over'; // the invented names the pretend relay writes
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
  // his answer 17 Dec 14:21: a Notion job delivered BEFORE the update (no write record yet on the phone) is never written
  'waypoint:jobs:jOld': job('jOld', { pickups: [{ placeId: 'gale', item: 'Spring', done: true }], deliveryPlaceId: 'borealis', status: 'done', doneAt: '2026-12-15T08:00:00.000Z', createdAt: '2026-12-15T00:00:01.000Z', notionPageId: 'pOld', notionBase: CS, notionCycle: 1, notionRow: { pageId: 'pOld', customer: 'Borealis Yusuf', supplier: 'Gale Spring spring', status: CS, tracking: '' } }),
};
const ROWS = [
  { pageId: 'p1', customer: 'Asterion Rahim', supplier: 'Kestrel Press valve 5/2', status: CS, tracking: '' },
  { pageId: 'pOld', customer: 'Borealis Yusuf', supplier: 'Gale Spring spring', status: CS, tracking: '' },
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
  URL.createObjectURL = (b) => { try { b.text().then((t) => { window.__blobs.push(t); if (/"app": "waypoint"/.test(t)) window.__exported = t; }); } catch (e) { /* ignore */ } return realCreate.call(URL, b); };
  const realAClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute('download')) return; return realAClick.call(this); };
  const km = (a, b) => { const r = Math.PI / 180, dl = (b.lat - a.lat) * r, dg = (b.lng - a.lng) * r;
    const x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dg / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
  const realFetch = window.fetch.bind(window);
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  window.__relayCalls = []; window.__relayDown = false; window.__writes = []; window.__nrow = { p1: '${CS}', p9: 'Me: Something else', pOld: '${CS}' }; window.__blobs = [];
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
      if (url.endsWith('/phone/write')) { // the relay's slice-2 route, played against a pretend Notion row
        const b = JSON.parse(init.body), N = window.__nrow, NAMES = { collected: '${GOT}', sent: '${OVER}', office: 'At Base', tosend: '${SEND}' };
        window.__writes.push(b);
        const cur = N[b.pageId], to = b.op === 'revert' ? b.back : NAMES[b.kind];
        if (cur === undefined) return json({ ok: true, result: 'deleted' });
        if (cur === to) return json({ ok: true, result: 'already', now: cur });
        if (typeof b.expect === 'string' && cur !== b.expect) return json({ ok: true, result: 'changed', now: cur });
        N[b.pageId] = to; return json({ ok: true, result: 'written', now: to, prev: cur });
      }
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
    const advance = (ms) => ev('window.__advance(' + ms + ')');
    const tab = async (name) => { await click('#tabs button[data-tab="' + name + '"]'); await sleep(200); };
    const S = (x) => ev('WaypointDebug.S.' + x);
    const cardSel = (pid) => '.fn-card[data-card^="n_' + pid + '_"]';

    await send('Page.navigate', { url: base + '/index.html' });
    await waitFor('window.WaypointDebug && document.getElementById("fromNotion")', 'the From Notion section after the first sync');
    const W = () => ev('window.__writes');
    const run = async () => { await ev('WaypointDebug.nwRun().then(() => true)'); await sleep(150); };
    const doneAt = (id) => ev('(async () => { const p = WaypointDebug.S.plan.result.plans[0], i = p.stops.findIndex((s) => s.placeId === ' + JSON.stringify(id) + '), s = p.stops[i]; await WaypointDebug.markReached(s, i); await WaypointDebug.markDone(s, i, { noProof: true }); return i; })()');
    const closeSheets = () => ev('(() => { document.querySelectorAll(".backdrop").forEach((b) => b.remove()); return true; })()');

    console.log('0. A job done before the update (17 Dec 14:21: only a DONE after the update writes)');
    check(((await S('nw.pages.pOld')) || {}).floor === 'sent', 'first open with no write record: the row of a job delivered before is recorded as already sent', await S('nw.pages.pOld'));
    await advance(15000); await run();
    check(!(await W()).some((x) => x.pageId === 'pOld') && await ev('window.__nrow.pOld') === CS, 'nothing is written to that row, also after the 10 s', await W());

    console.log('1. Accept keeps what the row said and starts a write cycle');
    await click(cardSel('p1') + ' [data-act=accept]'); await sleep(400);
    const jK = await S('jobs.find((j) => j.id === "jK")');
    check(jK.notionPageId === 'p1' && jK.notionBase === CS && jK.notionCycle > 0, 'Same as your job: jK carries the row, the status at Accept and a cycle', { id: jK.notionPageId, base: jK.notionBase, cycle: jK.notionCycle });
    check((await W()).length === 0, 'accepting writes nothing to Notion');

    console.log('2. The collection: written only after 10 s');
    await click('#planBtn');
    await waitFor('WaypointDebug.S.plan && WaypointDebug.S.plan.result && !WaypointDebug.S.busy', 'PLAN', 20000);
    await closeSheets();
    await doneAt('kestrel');
    await sleep(500);
    await advance(5000); await run();
    check((await W()).length === 0, 'DONE at Kestrel: nothing written in the first 10 s (a quick Undo would never reach Notion)', await W());
    await advance(6000); await run();
    let w = await W();
    check(w.length === 1 && w[0].op === 'write' && w[0].pageId === 'p1' && w[0].kind === 'tosend' && w[0].expect === CS, 'after 10 s: to send (block 5, a collect-and-send row), expecting the status at Accept', w);
    check(await ev('window.__nrow.p1') === SEND, 'the pretend row now reads ' + SEND);

    console.log('3. The delivery: sent');
    await doneAt('asterion');
    await sleep(500); await advance(11000); await run();
    w = await W();
    check(w.length === 2 && w[1].kind === 'sent' && w[1].expect === SEND, 'DONE at Asterion: sent, expecting its own to send', w[1]);

    console.log('4. A row the office changed: left as it is, said so');
    await ev('(async () => { const j = WaypointDebug.S.jobs.find((x) => x.id === "jIn"); j.notionPageId = "p9"; j.notionBase = ' + JSON.stringify(SEND) + '; return true; })()');
    await doneAt('vantor');
    await sleep(500); await advance(11000); await run();
    w = await W();
    check(w.length === 3 && w[2].pageId === 'p9' && w[2].expect === SEND && await ev('window.__nrow.p9') === 'Me: Something else', 'the row says something else now: not written', w[2]);
    check(await ev('WaypointDebug.S.nw.pages.p9.stopped.why') === 'changed', 'and Waypoint stops writing that row');

    console.log('5. Undo of a DONE with the relay down: waits quietly');
    await ev('window.__relayDown = true');
    await tab('route');
    await click('button.undo[aria-label="Undo done"]'); await sleep(500); // the last done stop: Vantor (its row is stopped)
    await advance(11000); await run();
    check((await W()).length === 3, 'Vantor\'s row was never written: its undo writes nothing');
    await click('button.undo[aria-label="Undo done"]'); await sleep(500); // now Asterion's DONE
    await advance(11000); await run();
    check((await W()).length === 3 && await ev('WaypointDebug.S.nw.pages.p1.want && WaypointDebug.S.nw.pages.p1.tries') === 1, 'the undo at Asterion: the relay cannot be reached, it waits (one try, no write)', await ev('WaypointDebug.S.nw.pages.p1'));

    console.log('6. End day: the Notion card');
    await doneAt('asterion'); // delivered again: the wanted status is sent again, which the row still shows
    await doneAt('vantor');
    await sleep(500); await advance(11000); await run();
    check((await W()).length === 3 && await ev('WaypointDebug.S.nw.pages.p1.doubt.op') === 'revert', 'delivered again while the relay is down: the lost undo is held in doubt, nothing sent', await ev('WaypointDebug.S.nw.pages.p1'));
    await ev('(async () => { const j = WaypointDebug.S.jobs.find((x) => x.id === "jK"); j.pickups[0].done = false; j.status = "pending"; return true; })()');
    await ev('WaypointDebug.nwPlan(), true'); await sleep(200);
    await waitFor('document.getElementById("routeEndDay")', 'End day on Route');
    await click('#routeEndDay');
    await waitFor('document.getElementById("sumLines")', 'the day summary');
    const card = await ev('(() => { const c = document.getElementById("sumNotion"); return c ? { retry: (c.querySelector(".retry") || {}).textContent || "", head: (c.querySelector(".eyebrow") || {}).textContent || "", lines: [...c.querySelectorAll(".nl")].map((l) => l.textContent), after: c.previousElementSibling && c.previousElementSibling.classList.contains("notdone") } : null; })()');
    check(card && card.retry === 'Not yet in Notion: 1', '"Not yet in Notion: 1" (the undone row waiting)', card);
    check(card && card.head === 'Not written to Notion' && card.lines.length === 1 && card.lines[0] === '• Vantor Plastics: Fuse – row now Me: Something else', 'one line: "• Vantor Plastics: Fuse – row now Me: Something else"', card);
    check(card && card.after, 'the card sits right below "Not done"');
    const sendText = await ev('document.getElementById("sumText").textContent');
    check(!/Notion/.test(sendText), 'the group text says nothing about Notion', sendText);
    await ev('[...document.querySelectorAll("button")].find((b) => b.textContent === "Download CSV").click(), true'); await sleep(400);
    const csv = (await ev('window.__blobs.find((t) => t.startsWith("date,"))') || '').split('\r\n');
    check(csv[0].endsWith(',proof,notion'), 'CSV: a "notion" column last', csv[0]);
    const row = (item) => csv.find((l) => l.split(',')[3] === item) || '';
    check(row('Fuse').endsWith(',row now Me: Something else'), 'CSV: Fuse -> "row now Me: Something else"', row('Fuse'));
    check(row('Valve').endsWith(',not yet in Notion'), 'CSV: Valve -> "not yet in Notion"', row('Valve'));
    await ev('window.__relayDown = false');
    await advance(31000); await run();
    w = await W();
    check(w.length === 4 && w[3].op === 'revert' && w[3].expect === OVER && w[3].back === SEND && !(await ev('WaypointDebug.S.nw.pages.p1.doubt')), 'relay back: the held undo goes out (the collection was undone too, so it is still wanted)', w[3]);
    await advance(11000); await run(); // then the collection's own write is put back
    w = await W();
    check(w.length === 5 && w[4].op === 'revert' && w[4].expect === SEND && w[4].back === CS, 'then the collection\'s undo: back to the status at Accept', w[4]);
    await sleep(300);
    const after = await ev('(() => { const c = document.getElementById("sumNotion"); return c ? (c.querySelector(".retry") || {}).textContent || "" : null; })()');
    check(after === '', 'the open summary redraws when the write lands: "Not yet in Notion" gone', after);
    await closeSheets();
    await tab('settings');
    await ev('[...document.querySelectorAll("button")].find((b) => b.textContent === "Export JSON").click(), true');
    await waitFor('window.__exported', 'the export');
    const ex = JSON.parse(await ev('window.__exported'));
    check(ex.notionWrites && ex.notionWrites.pages && ex.notionWrites.pages.p1 && Array.isArray(ex.notionWrites.log) && ex.notionWrites.log.length >= 5 && Object.keys(ex).indexOf('notionWrites') > Object.keys(ex).indexOf('notionWords'), 'Export JSON: notionWrites (rows + every try), after notionWords', Object.keys(ex));

    console.log('7. Import JSON of an older build export (no write record): its finished Notion jobs are never written');
    const old = JSON.parse(JSON.stringify(ex)); delete old.notionWrites;
    old.jobs.push({ id: 'jImp', pickups: [{ placeId: 'gale', item: 'Coil', done: true }], inHandItem: '', deliveryPlaceId: 'borealis', notes: '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null, status: 'done', doneAt: '2026-12-15T09:00:00.000Z', createdAt: '2026-12-15T00:00:02.000Z', notionPageId: 'pImp', notionBase: CS, notionCycle: 1, notionRow: { pageId: 'pImp', customer: 'Borealis Yusuf', supplier: 'Gale Spring coil', status: CS, tracking: '' } });
    await ev('window.__nrow.pImp = ' + JSON.stringify(CS) + ', true');
    await ev('(async () => { window.confirm = () => true; await WaypointDebug.importJson(new File([' + JSON.stringify(JSON.stringify(old)) + '], "old.json")); return true; })()');
    check(((await S('nw.pages.pImp')) || {}).floor === 'sent', 'the imported row of a delivered job is recorded as already sent', await S('nw.pages.pImp'));
    // (the export carries no relay key, so after Import no write could go anyway: the floor above is the check)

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

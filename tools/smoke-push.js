#!/usr/bin/env node
/* Mocked browser smoke for the From Notion push, the phone's side (relay 1B-2; no network, no real keys, no screenshots).
 *   node tools/smoke-push.js
 * PINNED clock 16 Dec 2026 20:00 MYT, 384 px, MOBILE, touch on. window.Capacitor is tools/fake-capacitor.js; a mocked relay at
 * https://relay.test answers GET /phone/changes and POST /phone/token. Every place and name here is invented.
 * Checks: the real Waypoint (app id my.com.ltech.waypoint) sends its push token to the relay once, with the key, and not again on the
 * next open; a push while the app is open asks the relay at once; a tap on the push opens the Plan tab at From Notion, also from the
 * Route tab; the emulator's test copy (my.com.ltech.probe) never sends a token; an APK older than 1B-2 (no push plugin) calls nothing
 * and the app still works; with no relay set nothing is sent until the relay is set. Exit 1 on failure. Needs Node 22+ and Chrome or Edge.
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

const PIN = Date.UTC(2026, 11, 16, 12, 0, 0); // 16 Dec 2026 20:00 MYT
const HOME = { id: 'home', name: 'Home (Riverside)', address: 'Riverside', lat: 3.076, lng: 101.661, type: 'home', dwellMin: 0, closedWindows: [] };
const place = (id, name, lat, lng, type) => ({ id, name, address: name + ' St', lat, lng, type: type || 'factory', dwellMin: 10, closedWindows: [] });
const KEY = 'k-0123456789abcdef';
const SETTINGS = { googleKey: '', tomtomKey: 'test-tomtom', relayAddress: 'https://relay.test', relayKey: KEY, seeded: true, defaultLang: 'ms', nav: 'waze', driverName: 'Driver', autoReach: false, keepScreenOn: false, lunchBreakOn: false, afterStop: 'off', homePlaceId: 'home' };
const SEED = {
  'waypoint:places:home': HOME,
  'waypoint:places:office': Object.assign(place('office', 'Office (Works)', 3.10, 101.72, 'office'), { pinned: true }),
  'waypoint:places:kestrel': place('kestrel', 'Kestrel Press Sdn Bhd', 3.10, 101.661, 'supplier'),
  'waypoint:places:asterion': place('asterion', 'Asterion Steel Sdn Bhd', 3.16, 101.661),
};
const ROWS = [{ pageId: 'p1', customer: 'Asterion Rahim', supplier: 'Kestrel Press valve 5/2', status: 'Me: collect then send', tracking: '' }];

// sessionStorage "__cap" = the fake shell's state for this world; "__noRelay" = settings without the relay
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
  window.Capacitor = (${makeCapacitor.toString()})(JSON.parse(sessionStorage.getItem('__cap') || '{}'));
  window.__gps = { lat: ${HOME.lat}, lng: ${HOME.lng}, accuracy: 20 };
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
    getCurrentPosition(ok) { setTimeout(() => ok({ coords: { latitude: window.__gps.lat, longitude: window.__gps.lng, accuracy: window.__gps.accuracy, speed: 3 }, timestamp: Date.now() }), 0); },
    watchPosition() { return 1; }, clearWatch() {},
  } });
  window.open = () => null;
  const realFetch = window.fetch.bind(window);
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  window.__relayCalls = JSON.parse(sessionStorage.getItem('__calls') || '[]');
  const keep = () => sessionStorage.setItem('__calls', JSON.stringify(window.__relayCalls));
  window.fetch = async (url, init) => {
    url = String(url && url.url || url);
    if (url.startsWith('https://relay.test')) {
      const u = new URL(url), h = (init && init.headers) || {};
      window.__relayCalls.push({ path: u.pathname, method: (init && init.method) || 'GET', auth: h.authorization || null, body: init && init.body || null }); keep();
      if (u.pathname === '/phone/token') return json({ ok: true });
      return json({ seq: 3, first: true, ready: true, rows: ${JSON.stringify(ROWS)} });
    }
    if (url.includes('api.tomtom.com') || url.includes('googleapis.com')) return new Response('{}', { status: 500 });
    return realFetch(url, init);
  };
  try {
    if (!localStorage.getItem('__seeded')) {
      const seed = ${JSON.stringify(SEED)};
      Object.keys(seed).forEach((k) => localStorage.setItem(k, JSON.stringify(seed[k])));
      const set = ${JSON.stringify(SETTINGS)};
      if (sessionStorage.getItem('__noRelay')) { set.relayAddress = ''; set.relayKey = ''; }
      localStorage.setItem('waypoint:settings:main', JSON.stringify(set));
      localStorage.setItem('waypoint-native', JSON.stringify({ locAsked: true, noteAsked: true, notes: {} })); // the first-open sheets were answered long ago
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

    const calls = () => ev('window.__relayCalls');
    const tokenPosts = async () => (await calls()).filter((c) => c.path === '/phone/token');
    // a world: a fresh page (storage wiped) with this fake shell
    const world = async (cap, noRelay) => {
      await send('Page.navigate', { url: base + '/blank.txt' }); await sleep(200);
      await ev('localStorage.clear(), sessionStorage.clear(), sessionStorage.setItem("__cap", ' + JSON.stringify(JSON.stringify(cap)) + '), ' + (noRelay ? 'sessionStorage.setItem("__noRelay", "1"), ' : '') + 'true');
      await ev('new Promise((r) => { const q = indexedDB.deleteDatabase("waypoint"); q.onsuccess = q.onerror = q.onblocked = () => r(true); })').catch(() => {});
      await send('Page.navigate', { url: base + '/index.html' });
      await waitFor('window.WaypointDebug && document.getElementById("view")', 'the app');
      await sleep(800);
    };

    console.log('1. The real Waypoint with the 1B-2 APK');
    await world({ push: true });
    await waitFor('window.__relayCalls.some((c) => c.path === "/phone/token")', 'the token sent to the relay');
    let tp = await tokenPosts();
    check(tp.length === 1 && tp[0].method === 'POST' && tp[0].auth === 'Bearer ' + KEY && JSON.parse(tp[0].body).token === 'fake-fcm-token-0123456789abcdef', 'the push token goes to the relay once, with the key', tp);
    const sent = await ev('JSON.parse(localStorage.getItem("waypoint-native")).pushSent');
    check(sent && sent.token === 'fake-fcm-token-0123456789abcdef' && sent.address === 'https://relay.test', 'kept as sent on this phone (outside the stores and Export JSON)', sent);
    check(await ev('Capacitor.__.calls("PushNotifications", "requestPermissions").length') === 0, 'no new permission prompt');
    await send('Page.reload'); await waitFor('window.WaypointDebug && document.getElementById("view")', 'the app again'); await sleep(1200);
    check((await tokenPosts()).length === 1, 'the next open does not send it again (same token, same relay, same day)', (await tokenPosts()).length);
    await ev('Capacitor.__.calls("PushNotifications", "addListener").length') ;
    let before = (await calls()).filter((c) => c.path === '/phone/changes').length;
    await ev('Capacitor.__.pushMsg()'); await sleep(600);
    check((await calls()).filter((c) => c.path === '/phone/changes').length === before + 1, 'a push while the app is open asks the relay at once');
    await click('#tabs button[data-tab="route"]'); await sleep(300);
    check(await S('tab') === 'route', 'on the Route tab');
    await ev('Capacitor.__.pushTap()'); await sleep(700);
    check(await S('tab') === 'plan' && await ev('!!document.getElementById("fromNotion")'), 'a tap on the push opens the Plan tab at From Notion', await S('tab'));
    check(!page.logs.some((l) => /EXCEPTION/.test(l)), 'no page exceptions so far', page.logs);

    console.log('2. A cold start from a tap on the push');
    await world({ push: true });
    await ev('Capacitor.__.pushTap()'); await sleep(300);
    await click('#tabs button[data-tab="settings"]'); await sleep(200);
    await send('Page.reload');
    await waitFor('window.WaypointDebug && document.getElementById("view")', 'the app'); await sleep(200);
    await ev('Capacitor.__.pushTap()'); await sleep(900);
    check(await S('tab') === 'plan' && await ev('!!document.getElementById("fromNotion")'), 'the tap that opened the app lands on From Notion', await S('tab'));

    console.log('3. The emulator\'s test copy never sends a token');
    await world({ push: true, appId: 'my.com.ltech.probe' });
    await sleep(1500);
    check((await tokenPosts()).length === 0 && await ev('Capacitor.__.calls("PushNotifications", "register").length') === 1 && await ev('Capacitor.__.calls("App", "getInfo").length') >= 1, 'my.com.ltech.probe registers but never sends its token to the relay', await tokenPosts());

    console.log('4. An APK older than 1B-2 (no push plugin)');
    await world({});
    await sleep(1200);
    check(await ev('Capacitor.__.calls("PushNotifications").length') === 0 && (await tokenPosts()).length === 0, 'nothing is called and no token is sent');
    check(await ev('!!document.getElementById("fromNotion")') && (await calls()).some((c) => c.path === '/phone/changes'), 'From Notion still works by asking the relay');

    console.log('5. No relay set yet');
    await world({ push: true }, true);
    await sleep(1500);
    check((await tokenPosts()).length === 0 && (await calls()).length === 0, 'no relay: nothing sent');
    await click('#tabs button[data-tab="settings"]'); await sleep(300);
    await ev('(() => { const a = document.getElementById("relayAddress"); a.value = "https://relay.test"; a.dispatchEvent(new Event("change")); const k = document.getElementById("relayKey"); k.value = "' + KEY + '"; k.dispatchEvent(new Event("change")); return true; })()');
    await waitFor('window.__relayCalls.some((c) => c.path === "/phone/token")', 'the token after the relay was set', 8000).catch(() => {});
    tp = await tokenPosts();
    check(tp.length === 1 && tp[0].auth === 'Bearer ' + KEY, 'once the relay is set, the token is sent', await calls());

    console.log('6. Push sound (road note 98): Settings "Push sound: Main / Spare", only with an APK that has the sounds');
    const segNow = () => ev('(() => { const s = document.getElementById("pushSound"); if (!s) return null; return { label: s.previousElementSibling ? s.previousElementSibling.textContent : "", btns: [...s.querySelectorAll("button")].map((b) => (b.classList.contains("on") ? "*" : "") + b.textContent).join("|") }; })()');
    await world({ push: true });
    await click('#tabs button[data-tab="settings"]'); await sleep(400);
    check(await segNow() === null, 'an APK without the sounds (1B-2b): no Push sound row', await segNow());
    await world({ push: true, sound: 'main' });
    await click('#tabs button[data-tab="settings"]'); await sleep(400);
    let sg = await segNow();
    check(sg && sg.label === 'Push sound' && sg.btns === '*Main|Spare', 'the row "Push sound" with Main picked (as the APK says)', sg);
    check(await ev('!!document.querySelector("#notionCard #pushSound")'), 'it sits in the Notion card');
    await click('#pushSound button[data-sound="spare"]'); await sleep(300);
    sg = await segNow();
    check(sg && sg.btns === 'Main|*Spare' && await ev('Capacitor.__.state.sound') === 'spare', 'a tap on Spare stores it in the APK and shows it picked', sg);
    // the fake shell starts fresh on a reload, so the read-back is shown this way: the APK's stored value changes, Settings is drawn again
    await click('#tabs button[data-tab="plan"]'); await sleep(200);
    await ev('Capacitor.__.state.sound = "main", true');
    await click('#tabs button[data-tab="settings"]'); await sleep(400);
    sg = await segNow();
    check(sg && sg.btns === '*Main|Spare' && await ev('Capacitor.__.calls("WaypointSound", "get").length') >= 2, 'each time Settings is drawn the row reads what the APK holds', sg);
    await click('#pushSound button[data-sound="spare"]'); await sleep(300);
    await click('#pushSound button[data-sound="main"]'); await sleep(300);
    check(await ev('Capacitor.__.state.sound') === 'main' && (await segNow()).btns === '*Main|Spare', 'back to Main');
    check(await ev('(() => { const r = document.getElementById("pushSound").parentElement; return r.scrollWidth <= r.clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth; })()'), 'the row fits at this width, no sideways scroll');
    if (process.env.SHOT) { const b = await ev('(() => { const r = document.getElementById("notionCard").getBoundingClientRect(); return { x: r.x, y: r.y + window.scrollY, w: r.width, h: r.height }; })()'); await ev('document.getElementById("notionCard").scrollIntoView(), true'); await sleep(200); const r2 = await ev('(() => { const r = document.getElementById("notionCard").getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()'); const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: Math.max(0, r2.y + (await ev("window.scrollY")) - 8), width: 384, height: r2.h + 16, scale: 2 } }); fs.writeFileSync(process.env.SHOT, Buffer.from(shot.data, 'base64')); }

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

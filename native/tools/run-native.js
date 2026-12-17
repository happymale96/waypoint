#!/usr/bin/env node
/* Block Q emulator driver: the debug build of the Android shell (my.com.ltech.probe) on the waypoint36 emulator.
 *   node native/tools/run-native.js --phase=1   E1..E18 (first open, permissions, Settings, notifications, a day, share, End day)
 *   node native/tools/run-native.js --phase=2   U1..U3 (the update list against the live site)
 *   node native/tools/run-native.js --phase=3   F1..F8 (block R: the OLD app installed fresh takes the live update by itself; then the
 *                                               fixes in the real shell). --apk=<old debug APK> --old=<its build stamp>; defaults:
 *                                               ~/android-toolchain/out/waypoint-debug-1b2b.apk and ab21d8b3 (the phone's APK since
 *                                               17 Dec, relay 1B-2b; before it waypoint-debug-49ed61a0.apk / 49ed61a0). Results: *-q-3.*
 * The driver talks to the app's page over the web view's DevTools socket (a debug build's web view is debuggable) and drives
 * Android's own screens with uiautomator dump + input tap. Writes native/out/results-q[-2].json and RESULTS-Q[-2].md, keeps
 * native/out/logcat-q.txt and the screenshots, and copies native/out to ~/android-toolchain/probe/out/q/.
 * Exit 0 only when every check of the phase has a verdict and every [must] check is "yes".
 * Needs only the toolchain in ~/android-toolchain (adb, emulator, the waypoint36 AVD) and Node 22+ (global WebSocket / fetch).
 * Flags while writing it: --only=E1,E2 (partial run; implies the setup of the phase), --no-boot (use the running emulator, keep the app).
 */
'use strict';
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SEED, TT_MOCK } = require('../../tools/smoke-native.js');

const REPO = path.resolve(__dirname, '..', '..');
const T = path.join(os.homedir(), 'android-toolchain');
const OUT = path.join(REPO, 'native', 'out');
const ADB = path.join(T, 'sdk', 'platform-tools', 'adb.exe');
const EMU = path.join(T, 'sdk', 'emulator', 'emulator.exe');
const APK = path.join(REPO, 'native', 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
const PKG = 'my.com.ltech.probe';
const ACT = PKG + '/my.com.ltech.waypoint.MainActivity';
const BG_CHANNEL = 'com.equimaps.capacitor_background_geolocation';
const ENV = Object.assign({}, process.env, {
  JAVA_HOME: path.join(T, 'jdk-21'), ANDROID_HOME: path.join(T, 'sdk'), ANDROID_SDK_ROOT: path.join(T, 'sdk'),
  ANDROID_AVD_HOME: path.join(T, 'avd'), MSYS_NO_PATHCONV: '1',
});
const SW_STAMP = (fs.readFileSync(path.join(REPO, 'sw.js'), 'utf8').match(/const BUILD = '([0-9a-f]{8})'/) || [])[1];

const args = process.argv.slice(2);
const PHASE = Number((args.find((a) => a.startsWith('--phase=')) || '--phase=1').split('=')[1]);
const ONLY = (args.find((a) => a.startsWith('--only=')) || '').split('=')[1];
const NO_BOOT = args.includes('--no-boot');
const CHECKS = PHASE === 1
  ? [['E1', 1], ['E2', 1], ['E3', 1], ['E4', 1], ['E5', 1], ['E6', 1], ['E7', 1], ['E8', 1], ['E9', 1], ['E10', 1], ['E11', 1], ['E12', 1], ['E13', 1], ['E14', 1], ['E15', 1], ['E16', 0], ['E17', 0], ['E18', 1]]
  : PHASE === 3
    ? [['F1', 1], ['F2', 1], ['F3', 1], ['F4', 1], ['F5', 1], ['F6', 1], ['F7', 1], ['F8', 1]]
    : [['U1', 1], ['U2', 1], ['U3', 1]];
const MUST = Object.fromEntries(CHECKS);
const want = (id) => !ONLY || ONLY.split(',').includes(id);
const SUF = PHASE === 1 ? '' : '-' + PHASE;

fs.mkdirSync(OUT, { recursive: true });
const DLOG = path.join(OUT, 'driver-q' + SUF + '.log');
fs.writeFileSync(DLOG, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = (v) => JSON.stringify(v);
const short = (s, n) => { s = String(s); return s.length > (n || 200) ? s.slice(0, n || 200) + '…' : s; };
function say(s) { const l = new Date().toISOString().slice(11, 19) + ' ' + s; console.log(l); fs.appendFileSync(DLOG, l + '\n'); }

// ---------- results ----------
const results = {};
const notes = {};
function verdict(id, v, evidence) {
  results[id] = { id, must: !!MUST[id], verdict: v, evidence: String(evidence).replace(/\s+/g, ' ').trim() };
  say('VERDICT ' + id + ' ' + v + ' - ' + results[id].evidence);
}
const yn = (ok) => (ok ? 'yes' : 'no');
async function check(id, fn) {
  if (!want(id)) return;
  say('--- ' + id);
  try { await fn(); } catch (e) {
    say('ERROR in ' + id + ': ' + (e.stack || e));
    if (!results[id]) verdict(id, 'could not be tested', 'driver error: ' + (e.message || e));
  }
  if (!results[id] && !(id === 'E1' && deferredE1())) verdict(id, 'could not be tested', 'no verdict reached');
}
let deferredE1 = () => false;

// ---------- processes ----------
function run(cmd, argv, opt) {
  const r = cp.spawnSync(cmd, argv, Object.assign({ env: ENV, encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024 }, opt || {}));
  return { code: r.status, out: (r.stdout || '') + '', err: (r.stderr || '') + '' };
}
function adb(...a) { return run(ADB, a).out; }
function sh(c) { return run(ADB, ['shell', c]).out; }
function adbBuf(...a) { const r = cp.spawnSync(ADB, a, { env: ENV, timeout: 60000, maxBuffer: 128 * 1024 * 1024 }); return Buffer.from(r.stdout || []); }
function adbUtf8(...a) { return adbBuf(...a).toString('utf8'); }

let emuProc = null, logcatProc = null;
const LOGCAT = path.join(OUT, 'logcat-q.txt');
function startLogcat(fresh) {
  if (fresh) { adb('logcat', '-c'); fs.writeFileSync(LOGCAT, ''); }
  const fd = fs.openSync(LOGCAT, 'a');
  logcatProc = cp.spawn(ADB, ['logcat', '-v', 'epoch'], { env: ENV, stdio: ['ignore', fd, fd] });
}
const { StringDecoder } = require('string_decoder');
let lc = { off: 0, rest: '', raw: [], dec: new StringDecoder('utf8') };
function refreshLogcat() {
  let fd;
  try { fd = fs.openSync(LOGCAT, 'r'); } catch (e) { return; }
  try {
    const size = fs.fstatSync(fd).size;
    if (size < lc.off) lc = { off: 0, rest: '', raw: [], dec: new StringDecoder('utf8') };
    if (size > lc.off) {
      const buf = Buffer.alloc(size - lc.off);
      fs.readSync(fd, buf, 0, buf.length, lc.off);
      lc.off = size;
      const parts = (lc.rest + lc.dec.write(buf)).split(/\r?\n/);
      lc.rest = parts.pop();
      for (const l of parts) lc.raw.push(l);
    }
  } finally { fs.closeSync(fd); }
}
function rawMark() { refreshLogcat(); return lc.raw.length; }
function rawSince(m) { refreshLogcat(); return lc.raw.slice(Math.max(0, m)); }
async function waitRaw(m, re, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const l = rawSince(m).find((x) => re.test(x)); if (l) return l; await sleep(500); }
  return null;
}

// ---------- the page (DevTools over adb forward) ----------
function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0; const pending = new Map(); const logs = [];
  const c = { closed: false, logs };
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { const { res, rej } = pending.get(msg.id); pending.delete(msg.id); msg.error ? rej(new Error(msg.error.message)) : res(msg.result); }
    else if (msg.method === 'Runtime.exceptionThrown') logs.push('EXCEPTION ' + JSON.stringify(msg.params.exceptionDetails.exception && msg.params.exceptionDetails.exception.description || msg.params.exceptionDetails.text));
    else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') logs.push('console.error ' + msg.params.args.map((a) => a.value || a.description).join(' '));
  };
  ws.onclose = () => { c.closed = true; pending.forEach(({ rej }) => rej(new Error('page connection closed'))); pending.clear(); };
  c.opened = new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('websocket error')); });
  c.send = (method, params) => new Promise((res, rej) => {
    if (c.closed) { rej(new Error('page connection closed')); return; }
    const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params: params || {} }));
  });
  c.close = () => { try { ws.close(); } catch (e) { /* ignore */ } };
  return c;
}
let page = null;
const TT_SRC = '(() => { if (window.__ttMock) return; window.__ttMock = 1;\n' + TT_MOCK + '\n})()';
function pidof() { return sh('pidof ' + PKG).trim().split(/\s+/)[0] || ''; }
async function attach(timeoutMs) {
  if (page) { page.close(); page = null; }
  const end = Date.now() + (timeoutMs || 30000);
  let last = '';
  while (Date.now() < end) {
    const pid = pidof();
    if (pid) {
      run(ADB, ['forward', '--remove', 'tcp:9333']);
      run(ADB, ['forward', 'tcp:9333', 'localabstract:webview_devtools_remote_' + pid]);
      try {
        const list = await (await fetch('http://127.0.0.1:9333/json')).json();
        const t = list.find((x) => /^https:\/\/localhost/.test(x.url || '') && x.webSocketDebuggerUrl);
        if (t) {
          const c = cdp(t.webSocketDebuggerUrl);
          await c.opened;
          await c.send('Runtime.enable'); await c.send('Page.enable');
          c.pid = pid; c.url = t.url;
          page = c;
          if (ttWanted) await page.send('Page.addScriptToEvaluateOnNewDocument', { source: TT_SRC });
          return c;
        }
        last = 'no https://localhost page in ' + J(list.map((x) => x.url));
      } catch (e) { last = e.message; }
    } else last = 'no pid';
    await sleep(700);
  }
  throw new Error('could not attach to the page: ' + last);
}
let ttWanted = false;
async function ev(expr, ms) {
  if (!page || page.closed) throw new Error('not attached');
  const p = page.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  const r = await Promise.race([p, sleep(ms || 30000).then(() => { throw new Error('evaluate timed out: ' + short(expr, 80)); })]);
  if (r.exceptionDetails) throw new Error('page error: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
  return r.result.value;
}
async function waitFor(expr, ms) {
  const end = Date.now() + (ms || 10000);
  while (Date.now() < end) {
    try { if (await ev('(async () => !!(await (' + expr + ')))()', 10000)) return true; } catch (e) { /* not yet */ }
    await sleep(250);
  }
  return false;
}
async function waitPage(expr, ms) { // the page, whichever instance: re-attach when the old one went away
  const end = Date.now() + (ms || 30000);
  while (Date.now() < end) {
    if (!page || page.closed) { try { await attach(Math.max(3000, end - Date.now())); } catch (e) { await sleep(500); continue; } }
    try { if (await ev('(async () => !!(await (' + expr + ')))()', 8000)) return true; } catch (e) { /* reload in progress */ }
    await sleep(300);
  }
  return false;
}
const APP_READY = 'document.querySelector("#tabs") && window.WaypointDebug && WaypointDebug.S.settings && window.Native';
async function touch(sel) { // a real touch (CDP touchStart + touchEnd at the element's centre), as tools/smoke-native.js does
  const c = await ev('(() => { const e = document.querySelector(' + J(sel) + '); if (!e) throw new Error("no " + ' + J(sel) + '); e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()');
  await sleep(200);
  await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: c.x, y: c.y }] });
  await sleep(60);
  await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(200);
}
async function touchText(text, scope) { // a button (or link) by its exact text
  const ok = await ev('(() => { document.querySelectorAll("[data-qtap]").forEach((e) => e.removeAttribute("data-qtap")); const b = [...document.querySelectorAll(' + J((scope ? scope + ' ' : '') + 'button') + ')].find((x) => x.textContent.trim() === ' + J(text) + ' && x.offsetParent !== null); if (!b) return false; b.setAttribute("data-qtap", "1"); return true; })()');
  if (!ok) throw new Error('no button "' + text + '"');
  await touch('[data-qtap="1"]');
}
async function tab(name) { await touch('#tabs button[data-tab="' + name + '"]'); await sleep(400); }
const flagsX = 'JSON.parse(localStorage.getItem("waypoint-native") || "{}")';
const stopsX = 'WaypointDebug.S.plan.result.plans[0].stops';
const planStop = (pid) => stopsX + '.find((s) => s.placeId === ' + J(pid) + ')';
async function cardSel(pid) { return '.timeline .card.stop[data-i="' + (await ev(stopsX + '.findIndex((s) => s.placeId === ' + J(pid) + ')')) + '"]'; }
const toastX = '(() => { const t = document.getElementById("toast"); return t && !t.hidden ? t.textContent : null; })()';
const bannerX = '(() => { const b = document.getElementById("banner"); return b && !b.hidden ? b.textContent : null; })()';

// ---------- Android's own screens ----------
function decodeXml(s) { return s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#10;/g, '\n').replace(/&amp;/g, '&'); }
function parseNodes(xml) {
  const nodes = [];
  const re = /<node\b([^>]*?)\/?>/g;
  let m;
  while ((m = re.exec(xml))) {
    const a = {};
    const ar = /([\w:-]+)="([^"]*)"/g;
    let x;
    while ((x = ar.exec(m[1]))) a[x[1]] = decodeXml(x[2]);
    const b = (a.bounds || '').match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
    a.b = b ? b.slice(1).map(Number) : [0, 0, 0, 0];
    a.cx = Math.round((a.b[0] + a.b[2]) / 2); a.cy = Math.round((a.b[1] + a.b[3]) / 2);
    nodes.push(a);
  }
  return nodes;
}
async function ui() {
  for (let i = 0; i < 3; i++) { // up to three dumps
    const o = sh('uiautomator dump /sdcard/ui.xml');
    if (/dumped to/i.test(o)) return parseNodes(adbUtf8('exec-out', 'cat', '/sdcard/ui.xml'));
    await sleep(1000);
  }
  return [];
}
async function dismissAnr() {
  const f = sh('dumpsys window | grep mCurrentFocus');
  if (!/Not Responding/.test(f)) return false;
  const nodes = await ui();
  const w = nodes.find((n) => /aerr_wait$/.test(n['resource-id'] || '') || n.text === 'Wait');
  if (w) tap(w); else sh('input keyevent KEYCODE_BACK');
  notes.anr = (notes.anr || []).concat(f.trim().replace(/\s+/g, ' '));
  say('dismissed an ANR window: ' + f.trim());
  await sleep(1500);
  return true;
}
function tap(n) { sh('input tap ' + n.cx + ' ' + n.cy); }
async function waitNode(pred, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await dismissAnr();
    const nodes = await ui();
    const n = nodes.find(pred);
    if (n) return { n, nodes };
    await sleep(700);
  }
  return null;
}
const isPermNode = (n) => /permissioncontroller/.test(n.package || '') && /:id\/permission_(allow|deny)\w*_button$/.test(n['resource-id'] || '');
function permButtons(nodes) { return nodes.filter((n) => /permissioncontroller/.test(n.package || '') && n.class === 'android.widget.Button' && n.text).map((n) => n.text); }
function permMessage(nodes) { const m = nodes.find((n) => /:id\/permission_message$/.test(n['resource-id'] || '')); return m ? m.text : ''; }
async function anyPermDialog(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const nodes = await ui(); if (nodes.some(isPermNode)) return nodes; await sleep(800); }
  return null;
}
// one Android permission dialog: wait, record its words and buttons, tap the button with this id suffix, then look for a second one
async function handlePerm(idSuffix, ms) {
  const w = await waitNode(isPermNode, ms || 20000);
  if (!w) return { seen: false };
  const buttons = permButtons(w.nodes), msg = permMessage(w.nodes);
  const btn = w.nodes.find((n) => (n['resource-id'] || '').endsWith(':id/' + idSuffix));
  if (!btn) return { seen: true, buttons, msg, tapped: false };
  tap(btn);
  await sleep(1500);
  const second = await anyPermDialog(5000);
  return { seen: true, buttons, msg, tapped: btn.text, second: second ? { buttons: permButtons(second), msg: permMessage(second) } : null };
}
function topActivity() { return ((sh('dumpsys activity activities').match(/topResumedActivity=\S+ \S+ (\S+)/) || [])[1]) || 'none'; }
function screencap(name) { const f = path.join(OUT, name); fs.writeFileSync(f, adbBuf('exec-out', 'screencap', '-p')); return fs.statSync(f).size; }
function front() { sh('am start -n ' + ACT); }
function home() { sh('input keyevent KEYCODE_HOME'); }
function inRecents() { return new RegExp('A=\\d+:' + PKG.replace(/\./g, '\\.') + '\\b').test(sh('dumpsys activity recents')); }
let screen = null;
function screenSize() { if (!screen) { const m = sh('wm size').match(/(\d+)x(\d+)/); screen = m ? { w: +m[1], h: +m[2] } : { w: 1080, h: 2400 }; } return screen; }
async function swipeAway() {
  const s = screenSize();
  // Quickstep's overview shows the app's card centred (about x 173-907, y 380-2010 on 1080x2400); uiautomator often sees no card
  // nodes there, so the fling starts on the card's lower half. A fast fling (about 120 ms) removes it; a slow drag does not.
  const gone = async (ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (!inRecents()) return true; await sleep(500); } return false; };
  const x = Math.round(s.w / 2), y0 = Math.round(s.h * 0.58), y1 = Math.round(s.h * 0.08);
  for (let attempt = 1; attempt <= 3; attempt++) {
    front(); await sleep(2500);
    sh('input keyevent KEYCODE_APP_SWITCH');
    await sleep(3500);
    sh('input touchscreen swipe ' + x + ' ' + y0 + ' ' + x + ' ' + y1 + ' 120');
    if (await gone(5000)) { home(); await sleep(1000); return { attempt, card: 'fling 1' }; }
    sh('input touchscreen swipe ' + x + ' ' + y0 + ' ' + x + ' ' + y1 + ' 200'); // still in the overview: once more
    if (await gone(4000)) { home(); await sleep(1000); return { attempt, card: 'fling 2' }; }
    say('swipe attempt ' + attempt + ' left the task in recent apps (top ' + topActivity() + ')');
    home(); await sleep(1500);
  }
  return null;
}
function geo(lng, lat) { adb('emu', 'geo', 'fix', String(lng), String(lat)); }

// ---------- notifications ----------
function notifDump() { return adbUtf8('exec-out', 'dumpsys', 'notification', '--noredact'); }
function myNotifications() {
  const list = notifDump().split(/\n  mArchive=|\n  Notification attention state:/)[0];
  return list.split('NotificationRecord(').slice(1).filter((r) => r.includes('pkg=' + PKG)).map((r) => ({
    id: +((r.match(/\bid=(-?\d+)/) || [])[1] || 0),
    title: (r.match(/android\.title=String \((.*)\)/) || [])[1] || null,
    text: (r.match(/android\.text=String \((.*)\)/) || [])[1] || null,
    flags: (r.match(/flags=(\S+)/) || [])[1] || '',
    channel: (r.match(/channel=(\S+)/) || [])[1] || ((r.match(/mChannelId=(\S+)/) || [])[1]) || '',
  }));
}
const ONGOING_TITLE = 'Waypoint · day in progress';
const ongoing = () => myNotifications().find((n) => n.title === ONGOING_TITLE) || null;
async function waitNotif(pred, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const n = myNotifications().find(pred); if (n) return n; await sleep(700); }
  return null;
}
function channels() { // id -> name, as Android keeps them for the app
  const d = notifDump();
  const i = d.indexOf('AppSettings: ' + PKG);
  if (i < 0) return {};
  const rest = d.slice(i + 10);
  const j = rest.indexOf('AppSettings: ');
  const sec = j >= 0 ? rest.slice(0, j) : rest;
  const out = {};
  const re = /NotificationChannel\{mId='([^']*)', mName=([^,]*),([^}]*)/g;
  let m;
  while ((m = re.exec(sec))) if (!/mDeleted=true/.test(m[3])) out[m[1]] = m[2];
  return out;
}
function channelsAll() { // every channel Android keeps for the app, deleted ones too: [{id, name, deleted}]
  const d = notifDump();
  const i = d.indexOf('AppSettings: ' + PKG);
  if (i < 0) return [];
  const rest = d.slice(i + 10);
  const j = rest.indexOf('AppSettings: ');
  const sec = j >= 0 ? rest.slice(0, j) : rest;
  fs.writeFileSync(path.join(OUT, 'r-appsettings-last.txt'), sec);
  const out = [];
  const re = /NotificationChannel\{mId='([^']*)', mName=([^,]*),([^}]*)/g;
  let m;
  while ((m = re.exec(sec))) out.push({ id: m[1], name: m[2], deleted: /mDeleted=true/.test(m[3]) });
  return out;
}
async function tapNotification(title) {
  sh('cmd statusbar expand-notifications');
  await sleep(2000);
  // Android groups an app's notifications (the ongoing one + an arrival): in a COLLAPSED group each child is only a one-line
  // summary (systemui:id/notification_title) and a tap there fires the group summary's plain launch intent, not the notification.
  // So: open the group, then tap the notification's own row (android:id/title).
  const own = (n) => n.text === title && /android:id\/title$/.test(n['resource-id'] || '');
  let w = await waitNode((n) => n.text === title, 6000);
  if (w && !own(w.n)) {
    const ex = w.nodes.filter((n) => /:id\/expand_button$/.test(n['resource-id'] || '') && /Expand/i.test(n['content-desc'] || '') && n.b[1] <= w.n.b[1])
      .sort((a, b) => b.b[1] - a.b[1])[0];
    if (ex) { tap(ex); await sleep(1500); }
    w = await waitNode(own, 5000);
  }
  if (!w) { sh('cmd statusbar collapse'); return false; }
  notes.tapped = (notes.tapped || []).concat(title + ' @' + w.n.cx + ',' + w.n.cy + ' ' + w.n['resource-id']);
  tap(w.n);
  return true;
}

// ---------- emulator ----------
async function bootEmulator() {
  const afd = fs.openSync(path.join(OUT, 'adb-start.log'), 'w');
  cp.spawnSync(ADB, ['start-server'], { env: ENV, stdio: ['ignore', afd, afd], timeout: 60000 });
  fs.closeSync(afd);
  if (/emulator-\d+\s+device/.test(adb('devices'))) { say('an emulator is already running: killing it'); adb('emu', 'kill'); await sleep(8000); }
  await memoryGate(); // after an old emulator is gone, so its memory is not counted
  const fd = fs.openSync(path.join(OUT, 'emulator-q' + SUF + '.log'), 'w');
  emuProc = cp.spawn(EMU, ['-avd', 'waypoint36', '-no-window', '-no-audio', '-no-boot-anim', '-no-snapshot-save'], { env: ENV, stdio: ['ignore', fd, fd] });
  run(ADB, ['wait-for-device'], { timeout: 240000 });
  for (let i = 0; i < 120; i++) { if (sh('getprop sys.boot_completed').trim() === '1') break; await sleep(2000); }
  if (sh('getprop sys.boot_completed').trim() !== '1') throw new Error('emulator did not boot');
  await sleep(20000);
  await dismissAnr();
  say('emulator booted: Android ' + sh('getprop ro.build.version.release').trim() + ' / sdk ' + sh('getprop ro.build.version.sdk').trim() + ', timezone ' + sh('getprop persist.sys.timezone').trim());
}
function freeMemGB() {
  const r = run('powershell.exe', ['-NoProfile', '-Command', '(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory']);
  return Math.round((parseInt(r.out.trim(), 10) || 0) / 1048576 * 10) / 10;
}
async function memoryGate() {
  let gb = freeMemGB();
  say('free memory: ' + gb + ' GB');
  notes.memory = gb + ' GB free before the emulator';
  if (gb < 3) {
    say('under 3 GB free: waiting up to 2 min');
    const end = Date.now() + 120000;
    while (Date.now() < end && gb < 3) { await sleep(10000); gb = freeMemGB(); }
    notes.memory += '; low, after waiting: ' + gb + ' GB';
    say('free memory now: ' + gb + ' GB');
  }
}
async function launchAndAttach() {
  front();
  await attach(45000);
  await waitPage(APP_READY, 30000);
}

// ---------- phase 1 ----------
async function phase1() {
  if (!NO_BOOT) {
    await bootEmulator();
    const u = run(ADB, ['uninstall', PKG]);
    const r = run(ADB, ['install', APK], { timeout: 180000 });
    if (!/Success/.test(r.out)) throw new Error('install failed: ' + r.out + r.err);
    say('uninstall: ' + (u.out + u.err).trim() + '; fresh install of ' + path.basename(APK) + ': Success (no pm grant)');
    sh('rm -f /sdcard/Download/waypoint-*');
    startLogcat(true);
  } else startLogcat(false);
  geo(101.661, 3.076); // the Home point
  const m0 = rawMark();
  let tE1 = Date.now();
  if (!NO_BOOT) { front(); tE1 = Date.now(); }
  await attach(45000);
  await waitPage(APP_READY, 30000);
  const e1 = {};
  deferredE1 = () => !!e1.deferred;

  await check('E1', async () => {
    const w = await waitNode((n) => (n.text || n['content-desc'] || '').trim() === 'L-Tech Waypoint', 20000);
    const nodes = w ? w.nodes : await ui();
    const label = (n) => (n.text || n['content-desc'] || '').trim();
    const tabs = ['Plan', 'Route', 'Places', 'Settings'].filter((t) => nodes.some((n) => n.package === PKG && (label(n) === t || label(n).startsWith(t + ' ') || label(n).endsWith(' ' + t))));
    const p = await ev('(async () => ({ inShell: Native.inShell === true, origin: location.origin, sw: (await navigator.serviceWorker.getRegistrations()).length }))()');
    await sleep(4000);
    const all = rawSince(m0).filter((l) => /E Capacitor\/Console/.test(l));
    // Capacitor's own SystemBars plugin evaluates its safe-area script before the first document exists (documentElement null):
    // framework noise, not the app's start-up (the app reads env(safe-area-inset-*), not those variables). Recorded, not counted.
    const sysbars = all.filter((l) => /Error injecting safe area CSS: TypeError: Cannot read properties of null \(reading 'style'\)/.test(l));
    const errs = all.filter((l) => sysbars.indexOf(l) < 0);
    await ev('window.__probe = 1');
    e1.base = { title: !!w, tabs, p, errs, sysbars: sysbars.length };
    e1.deferred = true;
    // the build stamp shown in Settings is read in E3 (the first-open sheet is up now); the verdict is written there
  });

  await check('E2', async () => {
    const up = await waitFor('document.querySelector("#bgSheet h3")', 15000);
    const h3 = up ? await ev('document.querySelector("#bgSheet h3").textContent') : null;
    await sleep(800);
    screencap('q-e2-location-sheet.png');
    if (!up) { verdict('E2', 'no', 'the location sheet did not open by itself'); return; }
    await touch('#bgSheet [data-act="turn-on"]');
    const loc = await handlePerm('permission_allow_foreground_only_button', 20000);
    notes.locDialog = loc;
    const up2 = await waitFor('document.querySelector("#noteSheet h3")', 15000);
    const h3b = up2 ? await ev('document.querySelector("#noteSheet h3").textContent') : null;
    await sleep(800);
    screencap('q-e2-notification-sheet.png');
    let note = { seen: false };
    if (up2) { await touch('#noteSheet [data-act="turn-on"]'); note = await handlePerm('permission_allow_button', 20000); }
    notes.noteDialog = note;
    await waitFor('!document.querySelector(".backdrop")', 8000);
    const pg = await ev('({ bg: Native.bg.on(), note: Notification.permission })');
    const dp = sh('dumpsys package ' + PKG);
    const fine = /android\.permission\.ACCESS_FINE_LOCATION: granted=true/.test(dp), coarse = /android\.permission\.ACCESS_COARSE_LOCATION: granted=true/.test(dp);
    const bgReq = /ACCESS_BACKGROUND_LOCATION/.test(dp);
    fs.writeFileSync(path.join(OUT, 'e2-dumpsys-package.txt'), dp);
    const ok = h3 === 'Mark Reached in the background' && loc.seen && loc.tapped === 'While using the app' && !loc.second &&
      h3b === 'Notify you at each stop' && note.seen && note.tapped === 'Allow' && !note.second && pg.bg === true && pg.note === 'granted' && fine && coarse && !bgReq;
    verdict('E2', yn(ok), 'location sheet "' + h3 + '"; dialog ' + (loc.seen ? '"' + loc.msg + '" [' + loc.buttons.join(' / ') + '], tapped "' + loc.tapped + '", second dialog ' + (loc.second ? J(loc.second) : 'none') : 'NOT seen') +
      '; notification sheet "' + h3b + '"; dialog ' + (note.seen ? '"' + note.msg + '" [' + note.buttons.join(' / ') + '], tapped "' + note.tapped + '", second dialog ' + (note.second ? J(note.second) : 'none') : 'NOT seen') +
      '; page: Native.bg.on() ' + pg.bg + ', Notification.permission ' + pg.note + '; dumpsys FINE ' + fine + ', COARSE ' + coarse + ', ACCESS_BACKGROUND_LOCATION requested ' + bgReq);
  });

  await check('E3', async () => {
    await tab('settings');
    await waitFor('document.getElementById("bgLine") && document.getElementById("notifyLine")', 8000);
    await sleep(1500); // the lines repaint after the permission read
    const s = await ev('(() => { const v = document.getElementById("view"); const stamp = [...document.querySelectorAll("#view .muted")].map((e) => e.textContent).find((t) => /· build [0-9a-f]{8}/.test(t)) || "";' +
      ' return { bg: document.getElementById("bgLine").textContent, btn: document.getElementById("bgBtn").textContent, notify: document.getElementById("notifyLine").textContent,' +
      ' auto: document.getElementById("autoReach").parentElement.textContent.trim(), swBuild: !!document.getElementById("swBuild"), sw: /Service worker/i.test(v.innerText), stamp: (stamp.match(/build ([0-9a-f]{8})/) || [])[1] || null }; })()');
    await ev('document.getElementById("reachedCard").scrollIntoView({ block: "center" })');
    await sleep(800);
    screencap('q-e3-settings.png');
    e1.stamp = s.stamp;
    const ok = s.bg === 'Background location: on' && s.btn === 'Turn off' && s.notify === 'Notifications: allowed' && /and stopped$/.test(s.auto) && !/\(app open\)/.test(s.auto) && !s.swBuild && !s.sw;
    verdict('E3', yn(ok), '#bgLine "' + s.bg + '" [' + s.btn + ']; #notifyLine "' + s.notify + '"; tick box "' + s.auto + '"; #swBuild ' + s.swBuild + '; "Service worker" on the tab ' + s.sw + '; build ' + s.stamp);
  });

  if (want('E1') && e1.base) {
    const b = e1.base;
    const ok = b.title && b.tabs.length === 4 && b.p.inShell && b.p.origin === 'https://localhost' && b.p.sw === 0 && e1.stamp === SW_STAMP && !b.errs.length;
    verdict('E1', yn(ok), 'uiautomator: title ' + (b.title ? 'drawn' : 'NOT found') + ', tabs [' + b.tabs.join(', ') + ']; Native.inShell ' + b.p.inShell + '; origin ' + b.p.origin + '; service worker registrations ' + b.p.sw +
      '; Settings build ' + e1.stamp + ' vs sw.js ' + SW_STAMP + '; E/Capacitor/Console lines at start-up: ' + (b.errs.length ? b.errs.length + ': ' + short(b.errs.join(' // '), 300) : 'none') +
      ' (apart from ' + b.sysbars + ' x Capacitor SystemBars "Error injecting safe area CSS" before the document existed)');
  }

  await check('E4', async () => {
    const wait = tE1 + 45000 - Date.now();
    if (wait > 0) await sleep(wait);
    const alive = page && !page.closed;
    const pr = alive ? await ev('window.__probe') : null;
    const cur = alive ? await ev('Capacitor.Plugins.CapacitorUpdater.current()') : null;
    const lines = rawSince(m0).filter((l) => /CapgoUpdater|CapacitorUpdater/.test(l));
    const bad = lines.filter((l) => /notifyAppReady was not called|roll ?back/i.test(l));
    const b = cur && cur.bundle || {};
    const ok = pr === 1 && b.id === 'builtin' && !bad.length;
    verdict('E4', yn(ok), Math.round((Date.now() - tE1) / 1000) + ' s after open: window.__probe ' + pr + '; current() bundle id ' + b.id + ' version ' + b.version + ' status ' + b.status + '; rollback / notifyAppReady lines: ' + (bad.length ? short(bad.join(' // '), 300) : 'none') + ' (' + lines.length + ' updater lines)');
  });

  let chans = {};
  await check('E5', async () => {
    chans = channels();
    const names = Object.values(chans);
    const ok = ['Day in progress', 'Reached a stop', 'Send reminders'].every((n) => names.includes(n)) && !names.includes('Background Tracking');
    verdict('E5', yn(ok), 'channels (id -> name): ' + Object.keys(chans).map((k) => k + ' -> ' + chans[k]).join('; '));
  });
  const chName = (id) => (chans[id] || (chans = channels())[id] || '?');

  await check('E6', async () => {
    if (!(await ev('document.getElementById("notifyTest") ? true : false'))) await tab('settings');
    await touch('#notifyTest');
    const n = await waitNotif((x) => x.title === 'Test notification', 10000);
    sh('cmd statusbar expand-notifications');
    await sleep(2500);
    screencap('q-e6-shade.png');
    sh('cmd statusbar collapse');
    await sleep(1000);
    verdict('E6', yn(n && chName(n.channel) === 'Send reminders'), n ? 'posted "' + n.title + '" / "' + n.text + '" on channel ' + n.channel + ' ("' + chName(n.channel) + '"); shade saved as q-e6-shade.png' : 'no "Test notification" within 10 s');
  });

  await check('E7', async () => {
    if (topActivity().indexOf(PKG) < 0) { front(); await sleep(1500); }
    if (!(await ev('[...document.querySelectorAll("button")].some((b) => b.textContent === "Export JSON")'))) await tab('settings');
    const date = await ev('new Date().toISOString().slice(0, 10)');
    const name = 'waypoint-' + date + '.json';
    sh('rm -f /sdcard/Download/' + name);
    await touchText('Export JSON');
    let found = false, dlg = null;
    const end = Date.now() + 10000;
    while (Date.now() < end && !found) {
      found = sh('ls /sdcard/Download').split(/\s+/).includes(name);
      if (!found) await sleep(500);
    }
    const nodes = await ui();
    dlg = nodes.some((n) => /permissioncontroller|documentsui|intentresolver/.test(n.package || '')) ? nodes.filter((n) => n.text).map((n) => n.text).slice(0, 6).join(' | ') : null;
    let parsed = null;
    if (found) { try { parsed = JSON.parse(adbUtf8('exec-out', 'cat', '/sdcard/Download/' + name)); } catch (e) { parsed = { err: e.message }; } }
    const toast = await ev(toastX), banner = await ev(bannerX);
    const ok = found && parsed && parsed.app === 'waypoint' && !dlg && toast === null && banner === null;
    verdict('E7', yn(ok), '/sdcard/Download/' + name + ' ' + (found ? 'exists' : 'NOT there in 10 s') + (parsed ? ', app=' + J(parsed.app) + (parsed.places ? ', ' + parsed.places.length + ' places' : '') : '') +
      '; Android dialog: ' + (dlg || 'none') + '; toast ' + J(toast) + '; banner ' + J(banner) + '; top ' + topActivity());
  });

  // ---- the day ----
  const hm = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  if (want('E8') && hm() >= 23 * 60 + 35) {
    say('MIDNIGHT: waiting until 00:01 before E8');
    while (hm() >= 23 * 60 + 35 || hm() < 1) await sleep(15000);
  }

  await check('E8', async () => {
    ttWanted = true;
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: TT_SRC });
    const keys = Object.keys(SEED);
    // the first open created the app's own two starter places: the seed replaces every place and job (as in tools/smoke-native.js,
    // where the seed is written before the app's first load)
    const removed = await ev('(() => { const seed = ' + J(keys) + '; const gone = []; Object.keys(localStorage).filter((k) => /^waypoint:(places|jobs):/.test(k) && !seed.includes(k)).forEach((k) => { localStorage.removeItem(k); gone.push(k); });' +
      ' const S = ' + J(SEED) + '; Object.keys(S).forEach((k) => localStorage.setItem(k, JSON.stringify(S[k]))); return gone; })()');
    await ev('setTimeout(() => location.reload(), 50); true');
    await sleep(2500);
    await attach(30000);
    await waitPage(APP_READY, 30000);
    await sleep(3000);
    const seeded = await ev('({ key: WaypointDebug.S.settings.tomtomKey, places: Object.keys(WaypointDebug.S.places).sort(), jobs: WaypointDebug.S.jobs.map((j) => j.id), tt: !!window.__ttMock, sheet: !!document.querySelector(".backdrop") })');
    await tab('plan');
    await touch('#planBtn');
    const planned = await waitFor('WaypointDebug.S.plan && WaypointDebug.S.tab === "route" && !WaypointDebug.S.busy && document.querySelectorAll(".timeline .card.stop").length >= 3', 60000);
    await sleep(2000);
    const st = await ev('({ cards: [...document.querySelectorAll(".timeline .card.stop")].map((c) => (c.querySelector("h3, .stop-name, strong") || c).textContent.trim().slice(0, 40)), stops: WaypointDebug.S.plan ? ' + stopsX + '.map((s) => s.placeId) : [], bgWanted: WaypointDebug.bgWanted(), running: Native.bg.running(), tt: window.__tt, today: WaypointDebug.todayRunning(), banner: ' + bannerX + ' })');
    const og = ongoing();
    const ok = planned && !seeded.sheet && st.stops.length === 3 && st.bgWanted === false && st.running === false && !og;
    verdict('E8', yn(ok), 'seeded (removed ' + removed.length + ' starter keys: ' + removed.join(', ') + '); after reload: key ' + seeded.key + ', places [' + seeded.places.join(', ') + '], jobs [' + seeded.jobs.join(', ') + '], TomTom answered in the page ' + seeded.tt + ', sheet open ' + seeded.sheet +
      '; PLAN ' + (planned ? 'done' : 'NOT done in 60 s') + ': stops [' + st.stops.join(', ') + '], todayRunning ' + st.today + ', TomTom calls answered ' + st.tt + '; bgWanted ' + st.bgWanted + ', bg.running ' + st.running + '; ongoing notification ' + (og ? 'PRESENT' : 'none') + (st.banner ? '; banner: ' + short(st.banner, 100) : ''));
  });

  await check('E9', async () => {
    await ev('window.__probe = 2');
    const sel = (await cardSel('camozzi')) + ' a[target="_blank"]';
    const link = await ev('(() => { const a = document.querySelector(' + J(sel) + '); return a ? { text: a.textContent.trim(), href: a.href } : null; })()');
    const m = rawMark();
    await touch(sel);
    const view = await waitRaw(m, /act=android\.intent\.action\.VIEW.*waze\.com|waze\.com.*act=android\.intent\.action\.VIEW/, 10000);
    const og = await waitNotif((n) => n.title === ONGOING_TITLE, 15000);
    const topAfter = topActivity();
    await sleep(1500);
    front();
    await sleep(2500);
    let same = null, running = null;
    try { same = await ev('window.__probe'); running = await ev('Native.bg.running()'); } catch (e) { same = 'page gone: ' + e.message; }
    const ok = link && /waze/i.test(link.href) && view && og && og.text === 'Marks Reached when you arrive' && chName(og.channel) === 'Day in progress' && same === 2 && running === true;
    verdict('E9', yn(ok), 'touched "' + (link && link.text) + '" (' + (link && short(link.href, 60)) + '); logcat: ' + (view ? short(view.replace(/^\S+\s+\d+\s+\d+\s+\w\s+/, ''), 220) : 'NO VIEW intent for waze.com') + '; top after ' + topAfter +
      '; ongoing: ' + (og ? '"' + og.title + '" / "' + og.text + '" on ' + og.channel + ' ("' + chName(og.channel) + '")' : 'NOT within 15 s') + '; back in front: window.__probe ' + same + ', Native.bg.running() ' + running);
  });

  await check('E10', async () => {
    home();
    await sleep(2000);
    const t0 = Date.now();
    let n = null, topAt = null, k = 0;
    while (Date.now() - t0 < 60000) {
      geo(101.661, 3.14); k++;
      n = myNotifications().find((x) => x.title === 'Reached Camozzi Malaysia');
      if (n) { topAt = topActivity(); break; }
      await sleep(1000);
    }
    const secs = Math.round((Date.now() - t0) / 100) / 10;
    notes.e10secs = secs;
    let st = null;
    try { st = await ev('(() => { const s = ' + planStop('camozzi') + '; return { reachedAt: s.reachedAt, src: s.reachedSource, vis: document.visibilityState }; })()'); } catch (e) { st = { err: e.message }; }
    const og = ongoing();
    const ok = n && n.text === 'Collect: Belt' && chName(n.channel) === 'Reached a stop' && topAt && topAt.indexOf(PKG) < 0 && st && st.reachedAt && st.src === 'auto' && !!og;
    verdict('E10', yn(ok), (n ? '"' + n.title + '" / "' + n.text + '" on ' + n.channel + ' ("' + chName(n.channel) + '") after ' + secs + ' s (' + k + ' fixes), top then ' + topAt : 'no "Reached Camozzi Malaysia" in 60 s (' + k + ' fixes)') +
      '; page: ' + J(st) + '; ongoing still there ' + !!og);
  });

  await check('E11', async () => {
    if (topActivity().indexOf(PKG) >= 0) { home(); await sleep(1500); }
    await ev('WaypointDebug.S.tab = "plan"; WaypointDebug.render(); true');
    const tabBefore = await ev('WaypointDebug.S.tab');
    const m = rawMark();
    const tapped = await tapNotification('Reached Camozzi Malaysia');
    const t0 = Date.now();
    let route = false;
    while (Date.now() - t0 < 5000) { try { if (await ev('WaypointDebug.S.tab') === 'route') { route = true; break; } } catch (e) { /* */ } await sleep(250); }
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    await sleep(1000);
    screencap('q-e11-after-tap.png');
    const top = topActivity();
    const lis = rawSince(m).find((l) => /Notifying listeners for event localNotificationActionPerformed/.test(l));
    let reloaded = false;
    try { reloaded = (await ev('window.__probe')) !== 2; } catch (e) { reloaded = 'page gone'; }
    verdict('E11', yn(tapped && route && top.indexOf(PKG) >= 0), 'tab before ' + tabBefore + '; tapped ' + tapped + '; top ' + top + '; S.tab "route" ' + (route ? 'after ' + secs + ' s' : 'NOT within 5 s') +
      '; listener line: ' + (lis ? short(lis.replace(/^\S+\s+\d+\s+\d+\s+/, ''), 160) : 'absent') + '; page reloaded ' + reloaded);
  });

  // ---- share ----
  const JPEG = "const jpeg = (tag) => { const c = document.createElement('canvas'); c.width = 1280; c.height = 960; const g = c.getContext('2d'); const gr = g.createLinearGradient(0, 0, 1280, 960); gr.addColorStop(0, '#1b4f72'); gr.addColorStop(1, '#f5b041'); g.fillStyle = gr; g.fillRect(0, 0, 1280, 960);" +
    " for (let i = 0; i < 3000; i++) { g.fillStyle = 'hsl(' + ((i * 37) % 360) + ',70%,' + (30 + (i % 40)) + '%)'; g.fillRect((i * 97) % 1280, (i * 53) % 960, 6 + (i % 13), 6 + (i % 7)); }" +
    " g.fillStyle = '#fff'; g.font = 'bold 80px sans-serif'; g.fillText('PROBE ' + tag, 60, 480); return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9)); };";
  async function chooserTap(label) {
    for (let i = 0; i < 3; i++) {
      const w = await waitNode((n) => n.text === label, i === 0 ? 15000 : 4000);
      if (w) { tap(w.n); return { pkg: w.n.package, attempt: i + 1 }; }
      const s = screenSize();
      sh('input swipe ' + Math.round(s.w / 2) + ' ' + Math.round(s.h * 0.8) + ' ' + Math.round(s.w / 2) + ' ' + Math.round(s.h * 0.3) + ' 400');
      await sleep(1500);
    }
    return null;
  }
  const catchLine = (m) => { const l = rawSince(m).find((x) => /PROBECATCH: PROBECATCH /.test(x)); return l ? l.replace(/^.*?PROBECATCH: /, '') : null; };
  async function waitCatch(m, ms) { const end = Date.now() + ms; while (Date.now() < end) { const c = catchLine(m); if (c) return c; await sleep(500); } return null; }
  async function startShare(files, text) {
    await ev('(async () => { ' + JPEG + ' window.__sh = null; const files = []; for (let i = 1; i <= ' + files + '; i++) files.push(new File([await jpeg("Q" + i)], ' + (files === 1 ? '"probe.jpg"' : '"probe-" + i + ".jpg"') + ', { type: "image/jpeg" }));' +
      ' const d = { files }; ' + (text ? 'd.text = ' + J(text) + ';' : '') + ' navigator.share(d).then(() => { window.__sh = "resolved"; }, (e) => { window.__sh = "rejected: " + (e && e.message); }); return true; })()', 30000);
  }
  async function shareResult(ms) { const end = Date.now() + ms; while (Date.now() < end) { const v = await ev('window.__sh').catch(() => null); if (v) return v; await sleep(400); } return null; }
  const SHARE_TEXT = 'Delivered: Probe Customer, test item';
  async function shareCheck(id, files, text, want) {
    if (topActivity().indexOf(PKG) < 0) { front(); await sleep(2000); }
    const m = rawMark();
    await startShare(files, text);
    const c = await chooserTap('Probe Catcher');
    if (!c) { sh('input keyevent KEYCODE_BACK'); verdict(id, 'could not be tested', 'the chooser did not show "Probe Catcher"'); return; }
    const line = await waitCatch(m, 10000);
    await sleep(2500); // the catcher closes itself 2 s after it is shown
    const top = topActivity();
    const r = await shareResult(15000);
    notes['catch' + id] = line;
    verdict(id, yn(line && want(line) && r === 'resolved' && top.indexOf(PKG) >= 0), (line || 'no PROBECATCH line') + '; chooser ' + c.pkg + '; top after the catcher closed ' + top + '; window.__sh ' + J(r));
  }
  await check('E12', () => shareCheck('E12', 1, SHARE_TEXT, (l) => /action=android\.intent\.action\.SEND /.test(l) && /type=image\/jpeg/.test(l) && l.includes('text=' + SHARE_TEXT) && /streams=1 /.test(l) && /bytes=\[\d+\]/.test(l)));
  await check('E13', () => shareCheck('E13', 3, null, (l) => /action=android\.intent\.action\.SEND_MULTIPLE /.test(l) && /streams=3 /.test(l) && /text=none/.test(l)));
  await check('E14', async () => {
    if (topActivity().indexOf(PKG) < 0) { front(); await sleep(2000); }
    const m = rawMark();
    await startShare(1, SHARE_TEXT);
    const w = await waitNode((n) => n.text === 'Probe Catcher', 15000);
    if (!w) { sh('input keyevent KEYCODE_BACK'); verdict('E14', 'could not be tested', 'the chooser did not show'); return; }
    sh('input keyevent KEYCODE_BACK');
    const r = await shareResult(15000);
    const line = catchLine(m);
    await sleep(1000);
    if (topActivity().indexOf(PKG) < 0) { front(); await sleep(1500); }
    verdict('E14', yn(r && /^rejected/.test(r) && !line), 'BACK on the chooser; window.__sh ' + J(r) + '; PROBECATCH ' + (line ? 'UNEXPECTED ' + line : 'none'));
  });

  await check('E15', async () => {
    const sw = await swipeAway();
    if (!sw) { verdict('E15', 'could not be tested', 'the task stayed in recent apps after three swipes'); front(); await sleep(2000); await attach(30000); return; }
    const t0 = Date.now();
    let gone = false;
    while (Date.now() - t0 < 10000) { if (!ongoing()) { gone = true; break; } await sleep(700); }
    const goneSecs = ((Date.now() - t0) / 1000).toFixed(1);
    const pidAfter = pidof();
    const t1 = Date.now();
    front();
    await attach(30000);
    await waitPage(APP_READY, 20000);
    await ev(TT_SRC);
    let back = null;
    while (Date.now() - t1 < 20000) { back = ongoing(); if (back) break; await sleep(700); }
    const running = await ev('Native.bg.running()');
    const sheet = await ev('!!document.querySelector(".backdrop")');
    const ok = gone && back && running === true && !sheet;
    verdict('E15', yn(ok), 'swiped away (attempt ' + sw.attempt + ', ' + sw.card + '); ongoing notification ' + (gone ? 'gone after ' + goneSecs + ' s' : 'STILL THERE after 10 s') + '; pid after swipe ' + (pidAfter || 'none') +
      '; reopened (new pid ' + page.pid + '): ongoing ' + (back ? 'back after ' + ((Date.now() - t1) / 1000).toFixed(1) + ' s' : 'NOT back in 20 s') + ', Native.bg.running() ' + running + ', sheet open ' + sheet);
  });

  await check('E16', async () => {
    if (topActivity().indexOf(PKG) < 0) { front(); await sleep(2000); }
    home();
    await sleep(2000);
    const t0 = Date.now();
    let n = null, k = 0;
    while (Date.now() - t0 < 60000) {
      geo(101.73, 3.12); k++;
      n = myNotifications().find((x) => x.title === 'Reached Carrier International');
      if (n) break;
      await sleep(1000);
    }
    if (!n) { verdict('E16', 'could not be tested', 'no "Reached Carrier International" within 60 s (' + k + ' fixes)'); return; }
    notes.e16text = n.text;
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    const sw = await swipeAway();
    if (!sw) { verdict('E16', 'could not be tested', 'posted "' + n.text + '" after ' + secs + ' s; the swipe failed three times'); return; }
    await sleep(2000);
    const still = myNotifications().some((x) => x.title === 'Reached Carrier International');
    const m = rawMark();
    const tapped = await tapNotification('Reached Carrier International');
    let opened = false, tabv = null;
    try {
      await attach(30000);
      opened = await waitPage(APP_READY, 20000);
      await sleep(3000);
      tabv = await ev('WaypointDebug.S.tab');
      await ev(TT_SRC);
    } catch (e) { tabv = 'error ' + e.message; }
    const lis = rawSince(m).find((l) => /Notifying listeners for event localNotificationActionPerformed/.test(l));
    const top = topActivity();
    verdict('E16', yn(n.text.startsWith('Deliver: Fuse') && tapped && opened && tabv === 'route'), 'posted "' + n.title + '" / "' + n.text + '" after ' + secs + ' s; swiped away (attempt ' + sw.attempt + '); notification still there ' + still + '; tapped ' + tapped +
      '; app opened ' + opened + ' (top ' + top + '); S.tab after load ' + J(tabv) + '; listener line: ' + (lis ? short(lis.replace(/^\S+\s+\d+\s+\d+\s+/, ''), 140) : 'absent'));
  });

  await check('E17', async () => {
    if (topActivity().indexOf(PKG) < 0) { front(); await sleep(2000); }
    if (!page || page.closed) await attach(30000);
    await tab('route');
    await sleep(1000);
    const csel = await cardSel('carrier');
    const btn = csel + ' .stop-btns button.ok';
    const label0 = await ev('(document.querySelector(' + J(btn) + ') || {}).textContent || null');
    if (label0 && /REACHED/.test(label0)) { await touch(btn); await sleep(1500); }
    const label1 = await ev('(document.querySelector(' + J(btn) + ') || {}).textContent || null');
    if (!label1 || !/PROOF/.test(label1)) { verdict('E17', 'could not be tested', 'the Carrier card reads ' + J(label0) + ' then ' + J(label1) + ', no PROOF'); return; }
    await touch(btn);
    if (!(await waitFor('document.getElementById("proofSheet") && document.getElementById("proofItemBtn")', 10000))) { verdict('E17', 'could not be tested', 'the proof sheet did not open'); return; }
    const before = sh('ls /sdcard/Download').split(/\s+/).filter(Boolean);
    await touch('#proofItemBtn');
    const cam = await handlePerm('permission_allow_foreground_only_button', 15000);
    const live = await waitFor('(() => { const v = document.getElementById("camVideo"); return v && v.videoWidth > 0 && v.readyState >= 2 && !document.getElementById("camShutter").disabled; })()', 20000);
    const vsize = await ev('(() => { const v = document.getElementById("camVideo"); return v ? v.videoWidth + "x" + v.videoHeight : null; })()');
    if (live) { await sleep(1500); screencap('q-e17-camera.png'); await touch('#camShutter'); await sleep(2500); }
    if (await ev('!!document.getElementById("camDone")')) await touch('#camDone');
    const thumb = await waitFor('document.querySelectorAll("#proofThumbs .proof-thumb").length >= 1', 15000);
    let jpg = null;
    const end = Date.now() + 10000;
    while (Date.now() < end && !jpg) { jpg = sh('ls /sdcard/Download').split(/\s+/).filter(Boolean).find((f) => /\.jpe?g$/i.test(f) && !before.includes(f)) || null; if (!jpg) await sleep(500); }
    let dims = null;
    if (jpg) {
      const b = adbBuf('exec-out', 'cat', '/sdcard/Download/' + jpg);
      for (let i = 2; i < b.length - 9;) { // the JPEG's SOF marker
        if (b[i] !== 0xFF) { i++; continue; }
        const mk = b[i + 1];
        if (mk >= 0xC0 && mk <= 0xCF && mk !== 0xC4 && mk !== 0xC8 && mk !== 0xCC) { dims = b.readUInt16BE(i + 7) + 'x' + b.readUInt16BE(i + 5); break; }
        i += 2 + b.readUInt16BE(i + 2);
      }
      dims = (dims || '?') + ', ' + b.length + ' bytes';
    }
    await sleep(500);
    screencap('q-e17-proof-sheet.png');
    try { await touchText('Cancel', '#proofSheet'); } catch (e) { say('E17: no Cancel button: ' + e.message); }
    await waitFor('!document.getElementById("proofSheet")', 8000);
    const ok = cam.seen && cam.tapped === 'While using the app' && !cam.second && live && thumb && jpg;
    verdict('E17', yn(ok), 'card ' + J(label0) + ' -> ' + J(label1) + '; camera dialog ' + (cam.seen ? '"' + cam.msg + '" [' + cam.buttons.join(' / ') + '], tapped "' + cam.tapped + '", second ' + (cam.second ? J(cam.second) : 'none') : 'NOT seen') +
      '; live picture ' + live + ' (' + vsize + '); thumbnail ' + thumb + '; Download: ' + (jpg ? jpg + ' (' + dims + ')' : 'no new .jpg in 10 s') + '; proof sheet closed with Cancel');
  });

  await check('E18', async () => {
    if (topActivity().indexOf(PKG) < 0) { front(); await sleep(2000); }
    if (!page || page.closed) await attach(30000);
    await tab('route');
    await sleep(800);
    await touch('#routeEndDay');
    if (!(await waitFor('document.getElementById("closeDay")', 15000))) { verdict('E18', 'no', 'no Close day after End day'); return; }
    await touch('#closeDay');
    const t0 = Date.now();
    let gone = false;
    while (Date.now() - t0 < 10000) { if (!ongoing() && !(await ev('Native.bg.running()'))) { gone = true; break; } await sleep(600); }
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    const running = await ev('Native.bg.running()');
    const date = await ev('(() => { const d = new Date(), p = (n) => String(n).padStart(2, "0"); return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()); })()');
    const name = 'waypoint-' + date + '.csv';
    sh('rm -f /sdcard/Download/' + name);
    let csv = false;
    if (await waitFor('[...document.querySelectorAll("button")].some((b) => b.textContent === "Download CSV" && b.offsetParent !== null)', 8000)) {
      await touchText('Download CSV');
      const end = Date.now() + 10000;
      while (Date.now() < end && !csv) { csv = sh('ls /sdcard/Download').split(/\s+/).includes(name); if (!csv) await sleep(500); }
    }
    const toast = await ev(toastX);
    verdict('E18', yn(gone && running === false && csv), 'End day -> Close day: ongoing notification ' + (gone ? 'gone, watcher stopped after ' + secs + ' s' : 'STILL THERE or watcher running after 10 s') + ', Native.bg.running() ' + running +
      '; Download CSV -> /sdcard/Download/' + name + ' ' + (csv ? 'exists' : 'NOT there in 10 s') + (toast ? '; toast ' + J(toast) : ''));
  });
}

// ---------- phase 2 ----------
async function phase2() {
  if (!/emulator-\d+\s+device/.test(adb('devices'))) await bootEmulator();
  startLogcat(false);
  const m0 = rawMark();
  sh('am force-stop ' + PKG);
  await sleep(1500);
  await launchAndAttach();
  const live = await (async () => { try { const t = await (await fetch('https://happymale96.github.io/waypoint/update.json?v=' + Date.now())).json(); return t.version; } catch (e) { return null; } })();
  say('live update.json version: ' + live);
  const counts = () => ev('(() => { const k = Object.keys(localStorage); return { places: k.filter((x) => x.indexOf("waypoint:places:") === 0).length, jobs: k.filter((x) => x.indexOf("waypoint:jobs:") === 0).length }; })()');
  let before = null;

  await check('U1', async () => {
    await sleep(3000);
    const day = await ev('WaypointDebug.todayRunning()');
    before = await counts();
    const m = rawMark();
    let r = null, tries = 0;
    const end = Date.now() + 12 * 60000;
    while (true) {
      tries++;
      r = await ev('Native.update.check("00000000")', 600000);
      say('U1 try ' + tries + ': ' + r);
      if (r !== 'failed' || Date.now() + 60000 > end) break;
      await sleep(60000);
    }
    const pend = await ev(flagsX + '.pending || null');
    const lines = rawSince(m).filter((l) => /CapgoUpdater|CapacitorUpdater/.test(l)).map((l) => l.replace(/^\S+\s+\d+\s+\d+\s+/, ''));
    fs.writeFileSync(path.join(OUT, 'u1-updater-lines.txt'), lines.join('\n'));
    const dl = lines.filter((l) => /download(ed|ing)? (file|from)|Downloading|fetch/i.test(l));
    // per-file lines ("using builtin asset", "already cached") are debug level in the updater and do not reach logcat
    const ts = (re) => { const l = lines.find((x) => re.test(x)); return l ? parseFloat(l) : null; };
    const tA = ts(/CapgoUpdater: .*Downloading https/), tB = ts(/CapgoUpdater: .*Download succeeded/);
    const prog = lines.filter((l) => /Notifying listeners for event download$/.test(l)).length;
    notes.u1 = { tries, lines: lines.length, downloadSecs: tA && tB ? +(tB - tA).toFixed(2) : null, progressEvents: prog };
    say('U1 download: ' + J(notes.u1));
    verdict('U1', yn(day === false && r === 'downloaded' && pend && pend.version === live && live === SW_STAMP), 'day running ' + day + '; check("00000000") -> ' + r + ' after ' + tries + ' tr' + (tries === 1 ? 'y' : 'ies') + '; pending ' + J(pend) + '; live list version ' + live +
      '; download of the 51-file list ' + (notes.u1.downloadSecs != null ? 'took ' + notes.u1.downloadSecs + ' s' : 'not timed') + ', ' + notes.u1.progressEvents + ' progress events; files fetched: not logged (the updater logs per-file lines at debug level only)' +
      '; updater lines ' + lines.length + ' (download-looking ' + dl.length + ', see u1-updater-lines.txt): ' + short(dl.join(' // '), 300));
  });

  await check('U2', async () => {
    // the web view commits localStorage to disk lazily: a force-stop one second after U1 lost the "pending" flag (run 1).
    // A phone is not killed a second after the check, so the app goes to the background and the driver waits first.
    home();
    await sleep(15000);
    notes.u2pendingBeforeStop = await ev(flagsX + '.pending || null').catch((e) => 'error ' + e.message);
    sh('am force-stop ' + PKG);
    await sleep(1500);
    front();
    await attach(45000);
    // the page swaps itself into the downloaded bundle (set()), then reloads: wait for the new one
    await sleep(6000);
    await waitPage(APP_READY + ' && Capacitor.Plugins.CapacitorUpdater.current().then((c) => c.bundle && c.bundle.id !== "builtin")', 40000);
    await waitPage(APP_READY, 20000);
    const t0 = Date.now();
    const cur = await ev('Capacitor.Plugins.CapacitorUpdater.current()');
    const w = await waitNode((n) => (n.text || n['content-desc'] || '').trim() === 'L-Tech Waypoint', 15000);
    const nodes = w ? w.nodes : [];
    const lab = (n) => (n.text || n['content-desc'] || '').trim();
    const tabs = ['Plan', 'Route', 'Places', 'Settings'].filter((t) => nodes.some((n) => n.package === PKG && (lab(n) === t || lab(n).startsWith(t + ' ') || lab(n).endsWith(' ' + t))));
    await tab('settings');
    await sleep(1200);
    const stamp = await ev('(([...document.querySelectorAll("#view .muted")].map((e) => e.textContent).find((t) => /· build [0-9a-f]{8}/.test(t)) || "").match(/build ([0-9a-f]{8})/) || [])[1] || null');
    await ev('window.__u2 = 1');
    const wait = t0 + 45000 - Date.now();
    if (wait > 0) await sleep(wait);
    let cur2 = null, same = null, tried = 'n/a';
    try { cur2 = await ev('Capacitor.Plugins.CapacitorUpdater.current()'); same = await ev('window.__u2'); tried = await ev(flagsX + '.tried'); } catch (e) { cur2 = { err: e.message }; }
    const b = cur.bundle || {}, b2 = (cur2 && cur2.bundle) || {};
    const bad = rawSince(m0).filter((l) => /CapgoUpdater|CapacitorUpdater/.test(l) && /notifyAppReady was not called|roll ?back/i.test(l)); // updater lines only
    const ok = b.version === live && b.id !== 'builtin' && !!w && tabs.length === 4 && stamp === live && b2.id === b.id && same === 1 && tried === undefined && !bad.length;
    verdict('U2', yn(ok), 'current() bundle id ' + b.id + ' version ' + b.version + '; title ' + (w ? 'drawn' : 'NOT found') + ', tabs [' + tabs.join(', ') + ']; Settings build ' + stamp + '; 45 s later: bundle ' + b2.id + ' ' + b2.version + ', same page ' + (same === 1) + ', flags.tried ' + J(tried) + '; rollback lines: ' + (bad.length ? short(bad.join(' // '), 200) : 'none'));
  });

  await check('U3', async () => {
    const after = await counts();
    if (!(await ev('!!document.getElementById("bgLine")'))) { await tab('settings'); await sleep(1200); }
    const bgl = await ev('(document.getElementById("bgLine") || {}).textContent || null');
    verdict('U3', yn(before && after.places === before.places && after.jobs === before.jobs && bgl === 'Background location: on'), 'before U1 ' + J(before) + ', after the swap ' + J(after) + '; Settings "' + bgl + '"');
  });
}

// The app looks for an update once when it opens; its next look is 30 min later. Block R: the emulator's network came up about 15 s
// after that first look. So wait (up to 90 s) until Android reports a validated network before the app is opened. Never fatal.
async function waitNetwork() {
  const t0 = Date.now();
  let up = false;
  while (Date.now() - t0 < 90000) {
    const d = sh('dumpsys connectivity');
    if (/&VALIDATED\b|\bVALIDATED&/.test(d)) { up = true; break; }
    await sleep(3000);
  }
  notes.network = (up ? 'validated' : 'NOT seen as validated') + ' after ' + Math.round((Date.now() - t0) / 1000) + ' s';
  say('emulator network before the first open: ' + notes.network);
  if (up) await sleep(3000);
}

// ---------- phase 3 (blocks R, S): the road an app-only fix takes to the phone ----------
// The OLD app (the build inside the APK that is on the phone) is installed fresh, takes the live update list by itself and, after a
// restart, runs the new build. Then block R's three fixes are looked at in the real shell. No Android dialog is driven here: the two
// first-open sheets are answered "Not now" inside the page.
async function phase3() {
  const OLD_BUILD = (args.find((a) => a.startsWith('--old=')) || '').slice(6) || 'ab21d8b3'; // relay 1B-2b: the app files inside the phone's APK
  const OLD_APK = (args.find((a) => a.startsWith('--apk=')) || '').slice(6) || path.join(T, 'out', OLD_BUILD === 'ab21d8b3' ? 'waypoint-debug-1b2b.apk' : 'waypoint-debug-' + OLD_BUILD + '.apk');
  if (!fs.existsSync(OLD_APK)) throw new Error('the old debug APK is not there: ' + OLD_APK);
  if (SW_STAMP === OLD_BUILD) throw new Error('the repo is still on the old build ' + OLD_BUILD + ': nothing to update to');
  const WANT = ['Day in progress', 'From Notion', 'Other', 'Reached a stop', 'Send reminders']; // block S: the plugin's own channel stays, renamed "Other"; relay 1B-2b adds "From Notion" (made by the APK at start); nothing may be deleted
  const liveNames = (list) => list.filter((c) => !c.deleted).map((c) => c.name).sort();
  const chanText = (list) => list.map((c) => c.id + ' -> ' + c.name + (c.deleted ? ' (deleted)' : '')).join('; ') || 'none';
  const same = (a, b) => J(a) === J(b);
  const stampX = '(([...document.querySelectorAll("#view .muted")].map((e) => e.textContent).find((t) => /· build [0-9a-f]{8}/.test(t)) || "").match(/build ([0-9a-f]{8})/) || [])[1] || null';
  const strayX = '(() => { const out = []; const w = document.createTreeWalker(document.getElementById("view"), NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { const t = n.textContent.trim(); if (t === "null" || t === "undefined") out.push(t + " in <" + n.parentElement.tagName.toLowerCase() + ">"); } return out; })()';
  const pageChannelsX = 'Capacitor.Plugins.LocalNotifications.listChannels().then((r) => (r.channels || []).map((c) => c.name).sort())';
  const bundleX = 'Capacitor.Plugins.CapacitorUpdater.current()';
  // a first-open sheet still up is answered "Not now" (a touch inside the page: no Android dialog follows). -> true when no sheet is left
  const closeSheets = async () => {
    for (let i = 0; i < 3; i++) {
      if (!(await ev('!!document.querySelector(".backdrop [data-act=\\"not-now\\"]")'))) break;
      await touch('.backdrop [data-act="not-now"]');
      await sleep(900);
    }
    return ev('!document.querySelector(".backdrop")');
  };
  const settings = async () => { await tab('settings'); await waitFor('document.getElementById("notifyLine")', 8000); await sleep(1500); };

  await bootEmulator();
  const u = run(ADB, ['uninstall', PKG]);
  const r = run(ADB, ['install', OLD_APK], { timeout: 180000 });
  if (!/Success/.test(r.out)) throw new Error('install failed: ' + r.out + r.err);
  say('uninstall: ' + (u.out + u.err).trim() + '; fresh install of ' + path.basename(OLD_APK) + ': Success (no pm grant)');
  startLogcat(true);
  const m0 = rawMark();
  const live = await (async () => { try { const t = await (await fetch('https://happymale96.github.io/waypoint/update.json?v=' + Date.now())).json(); return t.version; } catch (e) { return null; } })();
  say('live update.json version: ' + live + '; repo sw.js: ' + SW_STAMP + '; old build: ' + OLD_BUILD);
  await waitNetwork();
  front();
  await attach(45000);
  await waitPage(APP_READY, 30000);

  // F1: the starting point is the app as it is on the phone today (old build, both faults there to be seen)
  await check('F1', async () => {
    const sheet = await waitFor('document.getElementById("bgSheet")', 12000);
    const closed = await closeSheets();
    await settings();
    const stamp = await ev(stampX), stray = await ev(strayX), cur = await ev(bundleX);
    const ch = channelsAll();
    await ev('Capacitor.Plugins.LocalNotifications.deleteChannel({ id: "default" }).then(() => 1)'); // the phone's state after build 3ca91f91
    await sleep(1500);
    const ch1 = channelsAll();
    notes.f1 = { stamp, stray, channels: ch, afterDelete: ch1 };
    verdict('F1', yn(stamp === OLD_BUILD && cur.bundle && cur.bundle.id === 'builtin' && closed && ch1.filter((c) => c.deleted).length === 1), 'fresh install of the old app: Settings build ' + stamp + ', bundle ' + (cur.bundle && cur.bundle.id) +
      '; first-open sheet ' + (sheet ? 'came up' : 'did NOT come up') + ', sheets answered "Not now" and closed: ' + closed + '; the faults as on the phone - stray words on Settings: ' + J(stray) + '; channels: ' + chanText(ch) + '; after the driver deleted "default" inside the page (the phone\'s state on 3ca91f91): ' + chanText(ch1));
  });

  // F2: the old app takes the new build from the live list by itself (its own check at open)
  await check('F2', async () => {
    let pend = null, tries = 0, last = 'n/a';
    const t0 = Date.now();
    while (Date.now() - t0 < 90000) { pend = await ev(flagsX + '.pending || null'); if (pend) break; await sleep(3000); }
    const bySelf = !!pend, secs = Math.round((Date.now() - t0) / 1000);
    if (!pend) { // GitHub Pages can serve an older copy of a file for some minutes after a push: ask again, once a minute, for up to 12 minutes
      const end = Date.now() + 12 * 60000;
      while (true) {
        tries++;
        last = await ev('Native.update.check(' + J(OLD_BUILD) + ')', 600000);
        say('F2 asked-for try ' + tries + ': ' + last);
        pend = await ev(flagsX + '.pending || null');
        if (pend || Date.now() + 60000 > end) break;
        await sleep(60000);
      }
    }
    const lines = rawSince(m0).filter((l) => /CapgoUpdater|CapacitorUpdater/.test(l)).map((l) => l.replace(/^\S+\s+\d+\s+\d+\s+/, ''));
    fs.writeFileSync(path.join(OUT, 'f2-updater-lines.txt'), lines.join('\n'));
    notes.f2 = { bySelf, secs, tries, last, lines: lines.length };
    verdict('F2', yn(pend && pend.version === live && live === SW_STAMP), 'waiting build ' + J(pend) + ' ' + (bySelf ? 'taken by the app itself within ' + secs + ' s of the first look' : 'NOT by itself in 90 s; after ' + tries + ' asked-for tr' + (tries === 1 ? 'y' : 'ies') + ' (last answer ' + last + ')') +
      '; live list version ' + live + ', repo ' + SW_STAMP + '; updater lines ' + lines.length + ' (f2-updater-lines.txt)');
  });

  // F3: after a restart the app runs the new build and keeps it
  await check('F3', async () => {
    home();
    await sleep(15000); // the web view writes localStorage to disk lazily (block Q, U2)
    notes.f3pendingBeforeStop = await ev(flagsX + '.pending || null').catch((e) => 'error ' + e.message);
    sh('am force-stop ' + PKG);
    await sleep(1500);
    front();
    await attach(45000);
    await sleep(6000); // the page swaps itself into the downloaded bundle (set()), then reloads
    await waitPage(APP_READY + ' && ' + bundleX + '.then((c) => c.bundle && c.bundle.id !== "builtin")', 40000);
    await waitPage(APP_READY, 20000);
    const t0 = Date.now();
    const cur = await ev(bundleX);
    const noSheet = await closeSheets();
    await settings();
    const stamp = await ev(stampX);
    await ev('window.__f3 = 1');
    const wait = t0 + 45000 - Date.now();
    if (wait > 0) await sleep(wait);
    let cur2 = null, samePage = null, tried = 'n/a';
    try { cur2 = await ev(bundleX); samePage = await ev('window.__f3'); tried = await ev(flagsX + '.tried'); } catch (e) { cur2 = { err: e.message }; }
    const b = cur.bundle || {}, b2 = (cur2 && cur2.bundle) || {};
    const bad = rawSince(m0).filter((l) => /CapgoUpdater|CapacitorUpdater/.test(l) && /notifyAppReady was not called|roll ?back/i.test(l)); // updater lines only: Android's RollbackManager logs the uninstall
    const ok = b.version === live && b.id !== 'builtin' && stamp === live && b2.id === b.id && samePage === 1 && tried === undefined && !bad.length && noSheet;
    verdict('F3', yn(ok), 'after the restart: bundle id ' + b.id + ' version ' + b.version + '; Settings build ' + stamp + '; no sheet left open ' + noSheet + '; 45 s later: bundle ' + b2.id + ' ' + b2.version + ', same page ' + (samePage === 1) +
      ', flags.tried ' + J(tried) + '; rollback lines: ' + (bad.length ? short(bad.join(' // '), 300) : 'none'));
  });

  // F4 (item 56): nothing reads "null" on the Settings tab; the build line is the last thing on it
  await check('F4', async () => {
    if (!(await ev('!!document.getElementById("notifyLine")'))) await settings();
    const stray = await ev(strayX);
    const last = await ev('(() => { const n = document.getElementById("view").lastChild; return { text: n ? n.textContent : null, el: !!(n && n.nodeType === 1) }; })()');
    const sw = await ev('!!document.getElementById("swBuild") || /Service worker/i.test(document.getElementById("view").innerText)');
    await ev('window.scrollTo(0, document.documentElement.scrollHeight)');
    await sleep(900);
    screencap('r-f4-settings-bottom.png');
    verdict('F4', yn(stray.length === 0 && last.el && /· build [0-9a-f]{8}$/.test(last.text || '') && !sw), 'stray words on Settings: ' + J(stray) + '; last thing on the tab: ' + J(last) + '; Service worker line ' + sw + '; r-f4-settings-bottom.png');
  });

  // F5 (the "Default" category, block S): EVERYTHING Android holds for the app is listed; live must be the three named categories and "Other"; none deleted
  await check('F5', async () => {
    await sleep(2000);
    const ch = channelsAll(), names = liveNames(ch), del = ch.filter((c) => c.deleted);
    fs.copyFileSync(path.join(OUT, 'r-appsettings-last.txt'), path.join(OUT, 'r-f5-appsettings.txt'));
    const inPage = await ev(pageChannelsX);
    notes.f5 = { channels: ch, inPage };
    verdict('F5', yn(same(names, WANT) && same(inPage, WANT) && del.length === 0), 'every channel Android holds for the app: ' + chanText(ch) + '; live [' + names.join(', ') + ']; the plugin\'s own list [' + inPage.join(', ') + ']; deleted ' + del.length +
      ' (Android\'s own settings screen would add the line "' + del.length + (del.length === 1 ? ' category' : ' categories') + ' deleted")');
  });

  // F6: the plugin makes "Default" again at every start; after another start the list is the same four, still none deleted
  await check('F6', async () => {
    const g = run(ADB, ['shell', 'pm', 'grant', PKG, 'android.permission.POST_NOTIFICATIONS']); // for F7 (the sheet was answered "Not now")
    sh('am force-stop ' + PKG);
    await sleep(1500);
    front();
    await attach(45000);
    await waitPage(APP_READY, 30000);
    await sleep(8000);
    const ch = channelsAll(), names = liveNames(ch), del = ch.filter((c) => c.deleted);
    const inPage = await ev(pageChannelsX);
    const stamp = await (async () => { await closeSheets(); await settings(); return ev(stampX); })();
    verdict('F6', yn(same(names, WANT) && same(inPage, WANT) && del.length === 0 && stamp === live), 'second start (build ' + stamp + '): ' + chanText(ch) + '; live [' + names.join(', ') + ']; the plugin\'s own list [' + inPage.join(', ') + ']; deleted ' + del.length + '; pm grant: ' + ((g.out + g.err).trim() || 'ok'));
  });

  // F7: a notification still posts, on "Send reminders"
  await check('F7', async () => {
    if (!(await ev('!!document.getElementById("notifyTest")'))) await settings();
    const line = await ev('(document.getElementById("notifyLine") || {}).textContent || null');
    await touch('#notifyTest');
    const n = await waitNotif((x) => x.title === 'Test notification', 10000);
    const all = channelsAll();
    const name = n ? ((all.find((c) => c.id === n.channel) || {}).name || '?') : null;
    verdict('F7', yn(n && name === 'Send reminders'), 'Settings "' + line + '"; ' + (n ? 'posted "' + n.title + '" on channel ' + n.channel + ' ("' + name + '")' : 'no "Test notification" within 10 s'));
  });

  // F8 (item 57): the two full-height sheets pad their top by 14 px + the status-bar inset the web view reports
  await check('F8', async () => {
    const p = await ev('(() => { const now = (cls, css) => { const b = document.createElement("div"); b.className = "backdrop"; b.style.visibility = "hidden"; const e = document.createElement("div"); e.className = cls; if (css) e.style.cssText = css; b.appendChild(e); document.body.appendChild(b); const v = parseFloat(getComputedStyle(e).paddingTop); b.remove(); return v; };' +
      ' return { inset: now("", "padding-top: env(safe-area-inset-top)"), picker: now("sheet picker"), proof: now("sheet proof-sheet"), plain: now("sheet"), topbar: parseFloat(getComputedStyle(document.querySelector(".topbar")).paddingTop), webview: (navigator.userAgent.match(/Chrome\\/([0-9.]+)/) || [])[1] || null, dpr: devicePixelRatio }; })()');
    await tab('places');
    await sleep(600);
    await touchText('+ Add');
    const up = await waitFor('document.querySelector(".sheet.picker h3")', 8000);
    await sleep(800);
    const h3 = up ? await ev('(() => { const h = document.querySelector(".sheet.picker h3"); return { text: h.textContent, top: Math.round(h.getBoundingClientRect().top * 10) / 10 }; })()') : null;
    screencap('r-f8-picker.png');
    if (up) { await touchText('Cancel', '.sheet.picker'); await sleep(500); }
    const near = (a, b) => Math.abs(a - b) < 0.6;
    const ok = near(p.picker, 14 + p.inset) && near(p.proof, 14 + p.inset) && near(p.plain, 14) && near(p.topbar, 2 + p.inset) && h3 && h3.top >= p.inset + 13;
    notes.f8 = { p, h3 };
    verdict('F8', yn(ok), 'status-bar inset the web view reports: ' + p.inset + ' px (web view ' + p.webview + '); padding-top: picker ' + p.picker + ', proof sheet ' + p.proof + ', a plain sheet ' + p.plain + ', the header ' + p.topbar +
      '; the picker\'s title ' + (h3 ? J(h3.text) + ' starts ' + h3.top + ' px from the top' : 'did NOT open') + '; r-f8-picker.png');
  });
}


// ---------- report ----------
function writeResults(fatal) {
  const ids = CHECKS.map((c) => c[0]).filter(want);
  ids.forEach((id) => { if (!results[id]) verdict(id, 'could not be tested', fatal ? 'not reached: ' + fatal : 'not run'); });
  const list = ids.map((id) => results[id]);
  fs.writeFileSync(path.join(OUT, 'results-q' + SUF + '.json'), J({ phase: PHASE, at: new Date().toISOString(), stamp: SW_STAMP, notes, results: list }, null, 2));
  const md = ['# Emulator checks (run-native.js), phase ' + PHASE + ' (' + new Date().toISOString() + ')', '', '| id | must | verdict | evidence |', '|---|---|---|---|']
    .concat(list.map((r) => '| ' + r.id + ' | ' + (r.must ? 'must' : 'finding') + ' | ' + r.verdict + ' | ' + r.evidence.replace(/\|/g, '/') + ' |'))
    .concat(['', 'notes: ' + J(notes)]);
  fs.writeFileSync(path.join(OUT, 'RESULTS-Q' + SUF + '.md'), md.join('\n') + '\n');
  const pass = list.every((r) => r.verdict !== 'could not be tested' || !r.must) && list.every((r) => !r.must || r.verdict === 'yes') && list.every((r) => r.verdict);
  return pass;
}
function copyOut() {
  const dest = path.join(T, 'probe', 'out', 'q');
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(OUT, dest, { recursive: true, force: true });
}

(async () => {
  let fatal = null;
  try { if (PHASE === 1) await phase1(); else if (PHASE === 2) await phase2(); else if (PHASE === 3) await phase3(); else throw new Error('--phase must be 1, 2 or 3'); } catch (e) { fatal = e.message || String(e); say('FATAL: ' + (e.stack || e)); }
  if (page && page.logs.length) say('page errors seen on the last connection: ' + short(page.logs.join(' | '), 600));
  if (page) page.close();
  if (logcatProc) { try { logcatProc.kill(); } catch (e) { /* ignore */ } }
  const pass = writeResults(fatal);
  copyOut();
  say('phase ' + PHASE + ': ' + (pass ? 'PASS' : 'FAIL') + ' - ' + Object.values(results).map((r) => r.id + '=' + r.verdict).join(' '));
  process.exit(pass ? 0 : 1);
})();

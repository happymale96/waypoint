#!/usr/bin/env node
/* Block AJ smoke (road note 92): the first camera open after the app starts moves to the kind's lens. Real Chrome, the real app page,
 * Chrome's fake camera behind a stand-in that behaves like his S23 Ultra's web view: the camera list has no labels until a stream has
 * run, the facing-mode chain opens "camera 2, facing back" (the 0.6x wide lens), a device id asked for opens that camera.
 *   node tools/smoke-blockaj.js
 * (1) labels unknown, DO: the wide lens opens first, then camera 0 - before the preview shows; only one stream at a time; the shutter
 *     is live afterwards; the lens record holds the move; (2) labels known, DO: camera 0 at once, no move; (3) labels unknown, item:
 *     the wide lens, no move; (4b) Done while the list is read: nothing left running; (4) the move refused (camera busy): the chain opens a back camera, the shutter is live, the record says so;
 *     (5) Switch lens and a return to the app never move; (6) nothing new on screen, nothing off the local server.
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

const INIT = `(() => {
  if (location.protocol !== 'http:') return;
  try { delete Navigator.prototype.serviceWorker; } catch (e) { /* ignore */ }
  window.open = () => null;
  const md = navigator.mediaDevices; if (!md) return;
  const realGum = md.getUserMedia.bind(md);
  const LIST = [['f1', 'camera 1, facing front'], ['f3', 'camera 3, facing front'], ['w2', 'camera 2, facing back'], ['m0', 'camera 0, facing back']];
  const LABEL = Object.fromEntries(LIST);
  const S = window.__cam = { known: false, gum: [], live: 0, liveAtAsk: [], failExact: false, slowEnum: 0 };
  md.enumerateDevices = async () => { if (S.slowEnum && S.known) { const w = S.slowEnum; S.slowEnum = 0; S.inSlow = S.live; await new Promise((r) => setTimeout(r, w)); } return S.known ? LIST.map(([deviceId, label]) => ({ kind: 'videoinput', deviceId, label, groupId: '' }))
    : [{ kind: 'videoinput', deviceId: '', label: '', groupId: '' }]; };
  md.getUserMedia = async (c) => {
    const v = (c && c.video) || {};
    S.gum.push(v.deviceId ? 'id:' + v.deviceId.exact : v.facingMode ? 'facing:' + JSON.stringify(v.facingMode) : 'any');
    S.liveAtAsk.push(S.live);
    if (v.deviceId && S.failExact) throw new DOMException('Could not start video source', 'NotReadableError');
    const dev = v.deviceId && v.deviceId.exact ? v.deviceId.exact : 'w2';
    const s = await realGum({ video: true, audio: false });
    const t = s.getVideoTracks()[0];
    Object.defineProperty(t, 'label', { value: LABEL[dev] || '' });
    const gs = t.getSettings.bind(t); t.getSettings = () => Object.assign(gs(), { deviceId: dev });
    S.live++; let stopped = false; const st = t.stop.bind(t); t.stop = () => { if (!stopped) { stopped = true; S.live--; } st(); };
    S.known = true;
    return s;
  };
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
const CDP_WAIT = 90000;
function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0; const pending = new Map(); const logs = []; const requests = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { const { res, rej } = pending.get(msg.id); pending.delete(msg.id); msg.error ? rej(new Error(msg.error.message)) : res(msg.result); }
    else if (msg.method === 'Network.requestWillBeSent') requests.push(msg.params.request.url);
    else if (msg.method === 'Runtime.exceptionThrown') logs.push('EXCEPTION ' + JSON.stringify(msg.params.exceptionDetails.exception && msg.params.exceptionDetails.exception.description || msg.params.exceptionDetails.text));
  };
  const opened = new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('websocket error')); });
  const send = (method, params) => new Promise((res, rej) => {
    const i = ++id;
    const timer = setTimeout(() => { if (pending.delete(i)) rej(new Error('DevTools call got no answer in ' + (CDP_WAIT / 1000) + ' s: ' + method)); }, CDP_WAIT);
    pending.set(i, { res: (v) => { clearTimeout(timer); res(v); }, rej: (e) => { clearTimeout(timer); rej(e); } });
    ws.send(JSON.stringify({ id: i, method, params: params || {} }));
  });
  return { opened, send, close: () => ws.close(), logs, requests };
}

async function main() {
  const exe = BROWSERS.find((b) => fs.existsSync(b));
  if (!exe) { console.log('No Chrome / Edge found (set CHROME=<path>).'); process.exit(2); }
  const srv = await serve();
  const origin = 'http://127.0.0.1:' + srv.address().port;
  const dbgPort = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-smoke-'));
  const proc = spawn(exe, ['--headless=new', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=384,860',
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
    await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
    const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('page error: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; };
    const waitFor = async (expr, what, ms) => { const end = Date.now() + (ms || 10000); while (Date.now() < end) { if (await ev('(async () => !!(await (' + expr + ')))()').catch(() => false)) return true; await sleep(100); } throw new Error('timeout waiting for ' + what); };
    const offsite = () => page.requests.filter((u) => !u.startsWith(origin + '/') && !/^(data|blob|about|chrome-extension|devtools):/.test(u));

    await send('Page.navigate', { url: origin + '/index.html' });
    await waitFor('document.querySelector("#planBtn") && window.Camera && window.WaypointDebug', 'the app');
    const J = async (expr) => JSON.parse(await ev('(async () => JSON.stringify(await (' + expr + ')))()'));
    const openCam = (kind) => ev(`(() => { window.__info = null; window.__cam.gum = []; window.__cam.liveAtAsk = [];
      Camera.open('${kind}', { count: () => 0, max: 12, label: 'Test', onOpened: (ms, info) => { window.__info = info; } }); return true; })()`);
    const state = () => J(`({ info: window.__info, gum: window.__cam.gum, liveAtAsk: window.__cam.liveAtAsk, live: window.__cam.live,
      shutter: !!document.querySelector('#camShutter') && !document.querySelector('#camShutter').disabled,
      playing: !!document.querySelector('#camVideo') && !!document.querySelector('#camVideo').srcObject })`);
    const shutterLive = 'document.querySelector("#camShutter") && !document.querySelector("#camShutter").disabled && window.__info';

    console.log('1. first open after the app starts (no labels), DO: moves to camera 0');
    const textBefore = await ev('document.body.innerText');
    await ev('(() => { window.__cam.known = false; window.__shutterSeen = []; return true; })()');
    // watch the shutter and the preview while the view starts: neither may be live on the wide lens
    await ev(`(() => { const mo = new MutationObserver(() => { const s = document.querySelector('#camShutter'); const v = document.querySelector('#camVideo');
      if (v && v.srcObject) { const t = v.srcObject.getVideoTracks()[0]; window.__shutterSeen.push((t && t.label) + '|' + (s && !s.disabled)); } });
      mo.observe(document.body, { subtree: true, childList: true, attributes: true }); window.__mo = mo; return true; })()`);
    await openCam('do');
    await waitFor(shutterLive, 'the camera (DO)');
    const s1 = await state();
    await ev('(() => { window.__mo.disconnect(); return true; })()');
    const seen = await J('window.__shutterSeen');
    check(s1.gum.length === 2 && /^facing:/.test(s1.gum[0]) && s1.gum[1] === 'id:m0', 'the chain opens the default camera, then camera 0 is asked for by id', s1.gum);
    check(s1.liveAtAsk[1] === 0, 'the first stream is stopped before the second is asked for (one stream at a time)', s1.liveAtAsk);
    check(s1.info && s1.info.lens && s1.info.lens.want === null && s1.info.lens.got === 'camera 0, facing back', 'the lens record: none picked before the stream, camera 0 running', s1.info && s1.info.lens);
    check(s1.info && s1.info.lens.swap && s1.info.lens.swap.from === 'camera 2, facing back' && s1.info.lens.swap.to === 'camera 0, facing back' && s1.info.lens.swap.step === 0 && typeof s1.info.lens.swap.ms === 'number', 'the move is recorded: from the wide lens to camera 0, step 0, its ms', s1.info && s1.info.lens.swap);
    check(s1.shutter && s1.playing && s1.live === 1, 'the shutter is live, the preview shows, one stream running', s1);
    check(!seen.some((x) => /^camera 2/.test(x)), 'the wide lens never reached the preview', seen);
    await ev('(() => { Camera.close(); return true; })()');
    await sleep(200);
    check((await J('window.__cam.live')) === 0, 'Done: no stream left running');

    console.log('2. labels known (a later open), DO: camera 0 at once, no move');
    await openCam('do');
    await waitFor(shutterLive, 'the camera (DO, labels known)');
    const s2 = await state();
    check(s2.gum.length === 1 && s2.gum[0] === 'id:m0' && s2.info.lens.swap === null && s2.info.lens.want === 'camera 0, facing back', 'one ask, by id; no move recorded', { gum: s2.gum, lens: s2.info.lens });

    console.log('5a. Switch lens: never a move');
    await ev('(() => { document.querySelector("#camSwitch").click(); return true; })()');
    await sleep(800);
    const s5 = await J('({ gum: window.__cam.gum, live: window.__cam.live, label: document.querySelector("#camVideo").srcObject.getVideoTracks()[0].label })');
    check(s5.gum.length === 2 && s5.gum[1] !== 'id:m0' && s5.live === 1, 'Switch lens asks for the next back lens only, one stream', s5);
    await ev('(() => { Camera.close(); return true; })()');
    await sleep(200);

    console.log('3. no labels, item: the wide lens is its lens, no move');
    await ev('(() => { window.__cam.known = false; return true; })()');
    await openCam('item');
    await waitFor(shutterLive, 'the camera (item)');
    const s3 = await state();
    check(s3.gum.length === 1 && s3.info.lens.swap === null && s3.info.lens.got === 'camera 2, facing back', 'one ask, the wide lens, no move', { gum: s3.gum, lens: s3.info.lens });
    await ev('(() => { Camera.close(); return true; })()');
    await sleep(200);

    console.log('4. no labels, DO, camera 0 refuses (busy): the chain opens a back camera');
    await ev('(() => { window.__cam.known = false; window.__cam.failExact = true; return true; })()');
    await openCam('do');
    await waitFor(shutterLive, 'the camera (DO, move refused)');
    const s4 = await state();
    check(s4.shutter && s4.playing && s4.live === 1, 'the camera still works: shutter live, preview showing', s4);
    check(s4.info.lens.swap && s4.info.lens.swap.step >= 1 && s4.info.lens.got === 'camera 2, facing back', 'the record says the move did not get camera 0 (step >= 1)', s4.info.lens);
    check(!(await ev('!!document.querySelector("#camFallback")')), 'no "Use phone camera" message');
    await ev('(() => { window.__cam.failExact = false; return true; })()');

    console.log('4b. closed while the list is read after the first stream: no stream left running');
    await ev('(() => { Camera.close(); return true; })()'); await sleep(300); // (the close's history.back() lands before the next open)
    await ev('(() => { window.__cam.known = false; window.__cam.slowEnum = 600; return true; })()');
    await openCam('do');
    await waitFor('window.__cam.inSlow != null', 'the list read after the first stream (close test)');
    await ev('(() => { Camera.close(); return true; })()');
    await sleep(1200);
    const s4b = await J('({ live: window.__cam.live, gum: window.__cam.gum, view: !!document.querySelector("#camView") })');
    check((await J('window.__cam.inSlow')) === 1 && s4b.live === 0 && !s4b.view && s4b.gum.length === 1, 'Done during that moment: the camera is stopped, no second ask, no view', s4b);
    await ev('(() => { window.__cam.known = true; return true; })()');
    await openCam('do');
    await waitFor(shutterLive, 'the camera after the close test');
    const s4c = await state();
    check(s4c.live === 1 && s4c.info.lens.got === 'camera 0, facing back', 'the next open works on camera 0, one stream', { live: s4c.live, lens: s4c.info.lens });
    await ev('(() => { Camera.close(); return true; })()');
    await sleep(200);

    console.log('5b. leaving the app and coming back: no move');
    await openCam('do'); await waitFor(shutterLive, 'the camera (5b)');
    await ev(`(() => { window.__cam.gum = []; window.__cam.known = true;
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange')); return true; })()`);
    await sleep(800);
    const s6 = await J('({ gum: window.__cam.gum, live: window.__cam.live })');
    check(s6.gum.length === 1 && s6.live === 1, 'one ask (the same camera), one stream', s6);
    await ev('(() => { Camera.close(); return true; })()');
    await sleep(200);

    console.log('6. nothing new on screen, nothing off the local server');
    const textAfter = await ev('document.body.innerText');
    check(textAfter === textBefore, 'the page text is as it was');
    check(offsite().length === 0, 'no request left the local server', offsite());
    check(!page.logs.some((l) => /EXCEPTION/.test(l)), 'no page exceptions', page.logs);
  } catch (e) {
    fails++;
    console.log('  ERROR ' + (e && e.stack || e));
  } finally {
    await cleanup();
  }
  console.log('\n' + passes + ' passed, ' + fails + ' failed');
  process.exit(fails ? 1 : 0);
}

main();

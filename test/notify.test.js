'use strict';
// Block F Part 3: the "Send the rest" notification (notify.js) on mocked Notification / registration, and sw.js's notificationclick
// on mocked clients (sw.js run in a vm with a fake `self`). Run: node test/notify.test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Notify = require('../notify.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
function fakeReg() {
  const shown = [];
  const reg = {
    shown,
    showNotification(title, o) { shown.push({ title, o, closed: false, tag: o.tag, close() { this.closed = true; } }); return Promise.resolve(); },
    getNotifications(f) { return Promise.resolve(shown.filter((n) => !n.closed && (!f || !f.tag || n.tag === f.tag))); },
  };
  return reg;
}

(async () => {
  // ---- state mapping ----
  const reg = fakeReg();
  ok(Notify.state({ Notification: undefined, registration: reg }) === 'unsupported', 'no Notification API -> unsupported');
  ok(Notify.state({ Notification: { permission: 'granted' }, registration: null }) === 'unsupported', 'no service worker registration -> unsupported');
  ok(Notify.state({ Notification: { permission: 'granted' }, registration: reg }) === 'granted', 'granted');
  ok(Notify.state({ Notification: { permission: 'denied' }, registration: reg }) === 'denied', 'denied');
  ok(Notify.state({ Notification: { permission: 'default' }, registration: reg }) === 'default', 'default');
  Notify.setRegistration(reg);
  global.Notification = { permission: 'default' };
  ok(Notify.state() === 'default' && Notify.registration() === reg, 'the page globals and the registration the app set');
  delete global.Notification;

  // ---- the line shows only in "default"; granted posts; denied / unsupported: nothing ----
  ok(Notify.flow('default') === 'line' && Notify.flow('granted') === 'post' && Notify.flow('denied') === 'none' && Notify.flow('unsupported') === 'none', 'flow: the line only in default');
  ok(Notify.LINE === 'Allow notifications so you can tap back here to send the rest.', 'the line text');
  const pf = { counts: { item: 1, do: 1 }, sendStep: 0, sentAt: null };
  ok(Notify.isTwoStep(pf, true), 'two-step send: item + DO photos, 2 steps on, step 1 now');
  ok(!Notify.isTwoStep(pf, false) && !Notify.isTwoStep(Object.assign({}, pf, { counts: { item: 2, do: 0 } }), true) && !Notify.isTwoStep(Object.assign({}, pf, { sendStep: 1 }), true), 'not two-step: setting off / only item photos / step 2 already due');

  // the decision the app makes before step 1's share (sendTap): post / line / nothing, then share
  const send = async (permission, r) => {
    const log = [];
    const st = Notify.state({ Notification: { permission }, registration: r });
    const f = Notify.isTwoStep(pf, true) ? Notify.flow(st) : 'none';
    if (f === 'post') { await Notify.post(r, { stopId: 'pC', body: 'Carrier International' }); log.push('post'); }
    if (f === 'line') log.push('line');
    log.push('share');
    return log;
  };
  const rg = fakeReg();
  ok(JSON.stringify(await send('granted', rg)) === '["post","share"]', 'granted: notification posted just before the share');
  ok(rg.shown.length === 1 && rg.shown[0].title === 'Send the rest' && rg.shown[0].o.tag === 'step2-pC' && rg.shown[0].o.body === 'Carrier International'
    && rg.shown[0].o.data.stopId === 'pC' && rg.shown[0].o.icon === 'icon-v2-192.png', 'showNotification once: title, tag step2-<stopId>, body = the customer place, data.stopId, a pack icon', rg.shown.map((x) => x.o));
  const rd = fakeReg();
  ok(JSON.stringify(await send('denied', rd)) === '["share"]' && rd.shown.length === 0, 'denied: the share, no notification');
  ok(JSON.stringify(await send('default', fakeReg())) === '["line","share"]', 'default: the line first');
  ok(JSON.stringify(await send('granted', null)) === '["share"]', 'unsupported (no registration): the share only');

  // ---- clearStep2 closes only its own tag; clearSent on load ----
  const rc = fakeReg();
  await Notify.post(rc, { stopId: 'pC', body: 'Carrier' });
  await Notify.post(rc, { stopId: 'pE', body: 'Eastern' });
  const n = await Notify.clearStep2(rc, 'pC');
  ok(n === 1 && rc.shown.find((x) => x.tag === 'step2-pC').closed && !rc.shown.find((x) => x.tag === 'step2-pE').closed, 'clearStep2 closes only step2-pC');
  await Notify.post(rc, { stopId: 'pK', body: 'Kumpulan' });
  rc.shown.push({ tag: 'other', closed: false, close() { this.closed = true; } });
  const m = await Notify.clearSent(rc, (id) => id === 'pK');
  ok(m === 1 && rc.shown.find((x) => x.tag === 'step2-pK').closed && !rc.shown.find((x) => x.tag === 'step2-pE').closed && !rc.shown.find((x) => x.tag === 'other').closed, 'on load: only a step2-* whose rest is sent is closed');
  ok(Notify.fromHash('#step2=pC%232') === 'pC#2' && Notify.fromHash('#x=1') === null && Notify.fromHash('') === null, '#step2=<stopId> read from the hash');

  // ---- sw.js notificationclick ----
  const src = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  function runClick(windows) {
    const handlers = {}, log = [];
    const self = {
      addEventListener: (t, fn) => { handlers[t] = fn; },
      registration: { scope: 'https://example.test/waypoint/' },
      clients: {
        matchAll: (o) => { log.push(['matchAll', o]); return Promise.resolve(windows.map((id) => ({ focus: () => { log.push(['focus', id]); return Promise.resolve(); }, postMessage: (msg) => log.push(['post', id, msg]) }))); },
        openWindow: (u) => { log.push(['open', u]); return Promise.resolve(); },
      },
      location: { origin: 'https://example.test' },
    };
    vm.runInNewContext(src, { self, caches: {}, fetch: () => {}, URL, Request: function () {}, Response: function () {}, Promise, console });
    let waited = null, closed = false;
    handlers.notificationclick({ notification: { data: { stopId: 'pC' }, close: () => { closed = true; } }, waitUntil: (p) => { waited = p; } });
    return waited.then(() => ({ log, closed }));
  }
  const a = await runClick(['w1']);
  ok(a.closed, 'sw: the notification is closed');
  ok(JSON.stringify(a.log[0]) === JSON.stringify(['matchAll', { type: 'window', includeUncontrolled: true }]), 'sw: clients.matchAll({type: window, includeUncontrolled: true})', a.log[0]);
  ok(JSON.stringify(a.log.slice(1)) === JSON.stringify([['focus', 'w1'], ['post', 'w1', { type: 'open-step2', stopId: 'pC' }]]), 'sw: a window -> focus, then postMessage({type: open-step2, stopId})', a.log);
  const b = await runClick([]);
  ok(JSON.stringify(b.log.slice(1)) === JSON.stringify([['open', 'https://example.test/waypoint/#step2=pC']]), 'sw: no window -> openWindow(<scope>#step2=<stopId>)', b.log);

  console.log('\n' + passes + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
})();

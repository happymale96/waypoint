'use strict';
// Relay 1B-2: the From Notion push on the phone's side. native.js's push object against tools/fake-capacitor.js (with and without the
// push plugin: an APK older than 1B-2 has none), and notion.js's tokenDue / sendToken. Run: node test/push.test.js
const NativeLib = require('../native.js');
const N = require('../notion.js');
const { makeCapacitor } = require('../tools/fake-capacitor.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function makeWin(capInit) {
  const store = {};
  return {
    Capacitor: capInit === null ? undefined : makeCapacitor(capInit),
    navigator: { onLine: true, permissions: { query: (q) => Promise.resolve({ state: 'prompt', name: q && q.name, addEventListener() {} }) } },
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
    document: { visibilityState: 'visible', addEventListener() {} },
    setTimeout, btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    fetch: () => Promise.reject(new Error('no network in this test')),
  };
}

(async () => {
  console.log('native.js push');
  {
    const nat = NativeLib.create(makeWin(null));
    ok(nat.push && nat.push.available() === false && (await nat.push.start({})) === 'none' && nat.push.token() === null && (await nat.push.appId()) === null, 'a browser: push is a quiet no-op');
  }
  {
    const w = makeWin({}), nat = NativeLib.create(w);
    ok(nat.push.available() === false && (await nat.push.start({ onToken() {} })) === 'none' && w.Capacitor.__.calls('PushNotifications').length === 0, 'an APK older than 1B-2 (no plugin): nothing is called');
  }
  {
    const w = makeWin({ push: true }), nat = NativeLib.create(w);
    const got = { tok: [], msg: 0, tap: 0 };
    const r = await nat.push.start({ onToken: (t) => got.tok.push(t), onMessage: () => got.msg++, onTap: () => got.tap++ });
    await sleep(20);
    const order = w.Capacitor.__.calls('PushNotifications').map((x) => x.m + (x.o && x.o.ev ? ':' + x.o.ev : ''));
    ok(r === 'registered', 'notifications allowed: registered', r);
    ok(order.join(',') === 'addListener:registration,addListener:pushNotificationReceived,addListener:pushNotificationActionPerformed,checkPermissions,register', 'listeners first, then the permission read, then register (no prompt asked)', order);
    ok(got.tok.join() === 'fake-fcm-token-0123456789abcdef' && nat.push.token() === 'fake-fcm-token-0123456789abcdef', 'the token reaches app.js and is kept', got.tok);
    ok(w.Capacitor.__.pushMsg() === 1 && got.msg === 1, 'a push while the app is open reaches app.js');
    ok(w.Capacitor.__.pushTap() === 1 && got.tap === 1, 'a tap on the push reaches app.js');
    ok((await nat.push.appId()) === 'my.com.ltech.waypoint', 'the app id is read from the App plugin');
    await nat.push.start({});
    ok(w.Capacitor.__.calls('PushNotifications', 'addListener').length === 3, 'a second start adds no second set of listeners');
  }
  {
    const w = makeWin({ push: true, pushPerm: 'prompt' }), nat = NativeLib.create(w);
    const r = await nat.push.start({});
    ok(r === 'prompt' && w.Capacitor.__.calls('PushNotifications', 'register').length === 0 && w.Capacitor.__.calls('PushNotifications', 'requestPermissions').length === 0, 'notifications not answered yet: no register, no new prompt', r);
  }
  {
    const w = makeWin({ push: true, pushPerm: 'denied' }), nat = NativeLib.create(w);
    ok((await nat.push.start({})) === 'denied' && w.Capacitor.__.calls('PushNotifications', 'register').length === 0, 'notifications blocked: no register');
  }
  {
    const w = makeWin({ push: true, appId: 'my.com.ltech.probe' }), nat = NativeLib.create(w);
    w.Capacitor.__.pushTap(); // the tap that opened the app, before app.js listens (a cold start from the push)
    let taps = 0;
    await nat.push.start({ onTap: () => taps++ });
    await sleep(20);
    ok(taps === 1, 'a tap that opened the app is delivered once the app listens', taps);
    ok((await nat.push.appId()) === 'my.com.ltech.probe', 'the test copy reports its own id (app.js then never sends the token)');
  }

  console.log('notion.js tokenDue / sendToken');
  const A = 'https://relay.test', T = 'tok-0123456789abcdef', now = 1797400000000;
  ok(N.tokenDue(null, T, A, now) === true, 'nothing sent yet: due');
  ok(N.tokenDue({ token: T, address: A, at: now - 3600e3 }, T, A, now) === false, 'same token, same relay, an hour ago: not due');
  ok(N.tokenDue({ token: T, address: A, at: now - N.TOKEN_EVERY_MS }, T, A, now) === true, 'a day old: due again');
  ok(N.tokenDue({ token: 'old', address: A, at: now }, T, A, now) === true, 'a new token: due');
  ok(N.tokenDue({ token: T, address: 'https://other.test', at: now }, T, A, now) === true, 'a new relay address: due');
  ok(N.tokenDue(null, null, A, now) === false, 'no token: never due');
  const saved = global.fetch; let seen = null;
  global.fetch = async (u, o) => { seen = { u, o }; return { status: 200, ok: true, json: async () => ({ ok: true }) }; };
  const r1 = await N.sendToken(A + '/', 'key-1', T);
  ok(r1.ok === true && seen.u === A + '/phone/token' && seen.o.method === 'POST' && seen.o.headers.authorization === 'Bearer key-1' && seen.o.headers['content-type'] === 'application/json' && JSON.parse(seen.o.body).token === T, 'the token goes to /phone/token with the key', seen);
  global.fetch = async () => ({ status: 200, ok: true, json: async () => ({ ok: false }) }); ok((await N.sendToken(A, 'k', T)).ok === false, 'the relay refuses the token: not ok');
  global.fetch = async () => ({ status: 401, ok: false }); ok((await N.sendToken(A, 'k', T)).why === 'key', 'wrong key');
  global.fetch = async () => { throw new TypeError('x'); }; ok((await N.sendToken(A, 'k', T)).why === 'net', 'offline');
  ok((await N.sendToken('http://relay.test', 'k', T)).why === 'setup' && (await N.sendToken(A, '', T)).why === 'setup', 'no https address or no key: not sent');
  global.fetch = saved;

  console.log('push.test: ' + passes + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
})();

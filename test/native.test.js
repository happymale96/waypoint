'use strict';
// Block Q: native.js against a stand-in for the Android shell's plugins (tools/fake-capacitor.js). Run: node test/native.test.js
// In a browser (no Capacitor) native.js is a no-op; in the shell it supplies share, notifications, the location-permission state,
// file saving, the background watcher and the update list. Nothing here touches the network or a real plugin.
const NativeLib = require('../native.js');
const Notify = require('../notify.js');
const { makeCapacitor } = require('../tools/fake-capacitor.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// a window for native.js: Capacitor (or none), a navigator, localStorage, a document with visibilitychange, fetch
function makeWin(capInit, extra) {
  const store = {};
  const docL = [];
  const w = Object.assign({
    Capacitor: capInit === null ? undefined : makeCapacitor(capInit),
    navigator: { onLine: true, permissions: { query: (q) => Promise.resolve({ state: 'prompt', name: q && q.name, addEventListener() {} }) } },
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
    document: { visibilityState: 'visible', addEventListener: (t, fn) => { if (t === 'visibilitychange') docL.push(fn); } },
    setTimeout, btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    fetch: () => Promise.reject(new Error('no network in this test')),
  }, extra || {});
  w.__store = store; w.__visible = () => docL.forEach((fn) => fn());
  return w;
}
const flagsOf = (w) => JSON.parse(w.__store['waypoint-native'] || '{}');
const blob = (text, type) => new Blob([text], { type: type || 'text/plain' });
const sha = (n) => String(n).repeat(64).slice(0, 64);
const LIST = (version, at) => ({ version, at, files: [
  { file_name: 'index.html', file_hash: sha('a'), download_url: 'https://happymale96.github.io/waypoint/index.html' },
  { file_name: 'vendor/scan/scanic-ort.wasm.min.js', file_hash: sha('b'), download_url: 'https://happymale96.github.io/waypoint/vendor/scan/scanic-ort.wasm.min.js' }] });
const fetchOf = (list, seen) => (url, o) => { if (seen) seen.push({ url: String(url), o }); return Promise.resolve({ ok: true, json: () => Promise.resolve(list) }); };

(async () => {
  // ---- pure helpers ----
  const T = NativeLib.arrivalText;
  ok(JSON.stringify(T('Camozzi', [{ kind: 'pickup', item: 'Fotek sensor' }, { kind: 'pickup', item: 'belt' }], false)) === JSON.stringify({ title: 'Reached Camozzi', body: 'Collect: Fotek sensor, belt' }), 'arrival text: a collection');
  ok(JSON.stringify(T('Kumpulan Jebco', [{ kind: 'deliver', item: 'Fuse' }], true)) === JSON.stringify({ title: 'Reached Kumpulan Jebco', body: 'Deliver: Fuse · proof due' }), 'arrival text: a delivery with its proof due');
  ok(T('Kumpulan Jebco', [{ kind: 'deliver', item: 'Fuse' }], false).body === 'Deliver: Fuse', 'arrival text: a delivery whose proof is kept: no "proof due"');
  ok(JSON.stringify(T('Maybank', [{ kind: 'errand', item: 'Bank in cheque' }], false)) === JSON.stringify({ title: 'Reached Maybank', body: 'Errand' }), 'arrival text: an errand');
  ok(T('Office', [{ kind: 'pickup', item: 'Belt' }, { kind: 'deliver', item: 'Fuse' }], true).body === 'Collect: Belt · Deliver: Fuse · proof due', 'arrival text: a stop that collects and delivers');
  ok(T('Camozzi', [{ kind: 'pickup', item: '' }], false).body === 'Collect: item', 'arrival text: an unnamed item reads "item"');
  ok(NativeLib.stamped('waypoint-2026-12-04.json', new Date(2026, 11, 4, 14, 5, 9)) === 'waypoint-2026-12-04-140509.json', 'stamped: the time goes before the extension');
  const idA = NativeLib.idOf('reached-camozzi');
  ok(Number.isInteger(idA) && idA > 0 && idA < 2147483647 && idA === NativeLib.idOf('reached-camozzi') && idA !== NativeLib.idOf('reached-camozzi#2') && idA !== NativeLib.idOf('step2-camozzi'), 'idOf: a stable positive 31-bit id, different per tag', idA);

  // ---- a browser: nothing changes ----
  {
    const w = makeWin(null);
    const q0 = w.navigator.permissions.query;
    const N = NativeLib.create(w);
    ok(N.inShell === false, 'browser: inShell is false');
    ok(w.navigator.share === undefined && w.navigator.canShare === undefined && w.Notification === undefined && w.navigator.permissions.query === q0, 'browser: no stand-in is installed');
    ok((await N.saveFile('x.json', blob('{}'))) === false && N.bg.on() === false && N.bg.running() === false && (await N.bg.start(() => {})) === false && N.registration === null, 'browser: every call is a quiet no-op');
    ok((await N.update.applyPending(true)) === false && (await N.update.check('86bcc055')) === 'browser', 'browser: no update call');
    await N.init({}); await N.ready(); await N.reached.keep([]);
    ok(w.__store['waypoint-native'] === undefined, 'browser: nothing is stored');
    const w2 = makeWin({ platform: 'web' });
    ok(NativeLib.create(w2).inShell === false, 'a Capacitor object that says "web" is not the shell');
  }

  // ---- the shell: permissions ----
  {
    const w = makeWin({ loc: 'prompt', note: 'prompt' });
    const C = w.Capacitor.__;
    const N = NativeLib.create(w);
    let permHits = 0;
    ok(N.inShell === true, 'shell: inShell is true');
    await N.init({ onPerm: () => { permHits++; } });
    ok(C.channels.length === 3 && C.channels.some((c) => c.id === 'reached' && c.name === 'Reached a stop' && c.visibility === 0 && c.importance === 4) && C.channels.some((c) => c.id === 'reminders' && c.name === 'Send reminders' && c.visibility === 0), 'the two notification channels: "Reached a stop" and "Send reminders", both private', C.channels);
    ok(C.calls('LocalNotifications', 'addListener').length === 1 && C.calls('LocalNotifications', 'addListener')[0].o === 'localNotificationActionPerformed', 'one tap listener');
    {
      const del = C.calls('LocalNotifications', 'deleteChannel'), made = C.calls('LocalNotifications', 'createChannel').map((x) => x.o), order = C.calls('LocalNotifications').map((x) => x.m).filter((m) => /Channel$/.test(m)).join(' ');
      ok(del.length === 0, 'no notification channel is ever deleted (Android would print "1 category deleted")', JSON.stringify(del.map((x) => x.o)));
      ok(order === 'createChannel createChannel createChannel' && made[2] && made[2].id === 'default' && made[2].name === 'Other' && made[2].importance === 3, 'the plugin\'s own "Default" channel is renamed "Other", after the two channels are made', order + ' ' + JSON.stringify(made[2]));
      ok(C.channels.map((c) => c.name).sort().join(' | ') === 'Other | Reached a stop | Send reminders', 'every channel the plugin holds: the two named ones and "Other" (no "Default")', C.channels.map((c) => c.id + ' -> ' + c.name).join('; '));
      await N.init();
      ok(C.calls('LocalNotifications', 'deleteChannel').length === 0 && C.calls('LocalNotifications', 'createChannel').length === 3, 'a second init() makes nothing again and deletes nothing');
    }
    ok(N.loc.state() === 'prompt' && w.Notification.permission === 'default', 'first read: location "prompt", notifications "default"');
    const st = await w.navigator.permissions.query({ name: 'geolocation' });
    let changes = 0;
    st.addEventListener('change', () => { changes++; });
    ok(st.state === 'prompt', 'permissions.query(geolocation) -> prompt (from the plugin, not the web view)');
    ok((await w.navigator.permissions.query({ name: 'camera' })).name === 'camera', 'permissions.query for another name goes to the web view');
    ok(Notify.state({ Notification: w.Notification, registration: N.registration }) === 'default', 'notify.js reads "default" through the stand-ins');
    ok(N.bg.on() === false, 'Background location: off before anything is granted');
    ok((await N.loc.request()) === 'granted' && st.state === 'granted' && changes === 1 && permHits === 1, 'requestPermissions -> granted: the query object follows, its change listener and onPerm fire once', { changes, permHits });
    ok(N.bg.on() === false, 'granted alone is not "on": Waypoint\'s own setting is still off');
    N.bg.setOn(true);
    ok(N.bg.on() === true && flagsOf(w).bg === true, 'setting on + permission granted -> on (kept in localStorage "waypoint-native")');
    ok((await w.Notification.requestPermission()) === 'granted' && w.Notification.permission === 'granted' && permHits === 2, 'Notification.requestPermission -> granted');
    ok(Notify.state({ Notification: w.Notification, registration: N.registration }) === 'granted', 'notify.js now reads "granted"');
    C.state.loc = 'denied';
    w.__visible(); await sleep(5);
    ok(N.loc.state() === 'denied' && N.bg.on() === false && changes === 2, 'permission taken away in Android settings: read again when the app comes back; Background location reads off');
    N.bg.setOn(false);
    ok(flagsOf(w).bg === undefined, 'Turn off clears Waypoint\'s setting');
    const w3 = makeWin({ note: 'prompt', noteAnswer: 'denied' });
    NativeLib.create(w3);
    ok((await w3.Notification.requestPermission()) === 'denied' && w3.Notification.permission === 'denied', 'Don\'t allow -> denied');
  }

  // ---- share ----
  {
    const w = makeWin({ loc: 'granted', note: 'granted' });
    const C = w.Capacitor.__;
    const N = NativeLib.create(w);
    await N.init({});
    ok(w.navigator.canShare({ files: [1] }) === true && w.navigator.canShare({ text: 'x' }) === true && w.navigator.canShare({}) === false && w.navigator.canShare() === false, 'canShare: files or text yes, nothing no');
    const f1 = new File(['one'], 'IMG_1.jpg', { type: 'image/jpeg' }), f2 = new File(['two!'], 'IMG_1.jpg', { type: 'image/jpeg' }), f3 = new File(['3'], 'DO 3.jpg', { type: 'image/jpeg' });
    const r1 = await w.navigator.share({ files: [f1], text: 'Delivered: Eastern Press, Belt' });
    const s1 = C.calls('Share', 'share')[0].o;
    const ls1 = N.lastShare(); // block AG: the copy into the share cache is timed (app work only)
    ok(ls1 && ls1.files === 1 && ls1.bytes === 3 && typeof ls1.copyMs === 'number' && ls1.copyMs >= 0 && typeof ls1.at === 'number', 'block AG: lastShare() = {at, copyMs, files 1, bytes 3}', ls1);
    ok(NativeLib.create(makeWin(null)).lastShare() === null, 'block AG: in a browser lastShare() is null');
    ok(r1 && r1.activityType === 'com.whatsapp', 'share resolves when a target took it');
    ok(JSON.stringify(s1) === JSON.stringify({ text: 'Delivered: Eastern Press, Belt', files: ['file:///data/user/0/app/cache/share/IMG_1.jpg'] }), 'one photo + caption: the file is written to the cache folder first, then shared with the text', s1);
    ok(C.files['CACHE/share/IMG_1.jpg'] === Buffer.from('one').toString('base64'), 'the bytes written are the file\'s own (base64)');
    const w1 = C.calls('Filesystem', 'writeFile')[0].o;
    ok(w1.directory === 'CACHE' && w1.recursive === true && w1.encoding === undefined, 'cache write: directory CACHE, recursive, no text encoding (binary)');
    await w.navigator.share({ files: [f1, f2, f3] });
    const s2 = C.calls('Share', 'share')[1].o;
    ok(s2.text === undefined && s2.files.length === 3 && new Set(s2.files).size === 3 && /\/share\/2-IMG_1\.jpg$/.test(s2.files[1]) && /\/share\/DO 3\.jpg$/.test(s2.files[2]), 'three photos, no text: three different files (a repeated name gets a number)', s2);
    ok(C.files['CACHE/share/IMG_1.jpg'] === Buffer.from('one').toString('base64') && C.files['CACHE/share/2-IMG_1.jpg'] === Buffer.from('two!').toString('base64'), 'the earlier share\'s folder was cleared and rewritten');
    await w.navigator.share({ text: 'Day done 5:54 pm · 1 Dec\n\nDelivered\n• Fotek → Kumpulan Jebco' });
    const s3 = C.calls('Share', 'share')[2].o;
    ok(s3.files === undefined && /^Day done/.test(s3.text) && s3.text.split('\n').length === 4, 'text only: no file call, every line kept', s3);
    C.state.shareCancel = true;
    let rejected = null;
    await w.navigator.share({ files: [f1], text: 'x' }).catch((e) => { rejected = e; });
    ok(rejected && rejected.message === 'Share canceled', 'backing out of the share sheet rejects (the proof stays unsent)');
    C.state.shareCancel = false;
    C.state.fsFail = ['*'];
    rejected = null;
    await w.navigator.share({ files: [f1] }).catch((e) => { rejected = e; });
    ok(rejected && C.calls('Share', 'share').length === 4, 'a photo that cannot be written rejects and nothing is shared');
  }

  // ---- saving files ----
  {
    const w = makeWin({ loc: 'granted', note: 'granted' });
    const C = w.Capacitor.__;
    const N = NativeLib.create(w);
    ok((await N.saveFile('waypoint-2026-12-04.json', blob('{"app":"waypoint"}', 'application/json'))) === true, 'saveFile -> true');
    const c1 = C.calls('Filesystem', 'writeFile')[0].o;
    ok(c1.path === 'Download/waypoint-2026-12-04.json' && c1.directory === 'EXTERNAL_STORAGE' && c1.recursive === undefined && c1.encoding === undefined, 'the call proven on the emulator: path Download/<name>, directory EXTERNAL_STORAGE', c1);
    ok(Buffer.from(C.files['EXTERNAL_STORAGE/Download/waypoint-2026-12-04.json'], 'base64').toString() === '{"app":"waypoint"}', 'the file\'s bytes arrive whole');
    C.state.fsFail = ['Download/waypoint-2026-12-04.csv'];
    ok((await N.saveFile('waypoint-2026-12-04.csv', blob('a,b\n1,2\n', 'text/csv'))) === true, 'a name another app owns: saved under the name with the time added');
    const again = C.calls('Filesystem', 'writeFile').map((x) => x.o.path).slice(1);
    ok(again.length === 2 && again[0] === 'Download/waypoint-2026-12-04.csv' && /^Download\/waypoint-2026-12-04-\d{6}\.csv$/.test(again[1]), 'one retry only, name-HHMMSS.ext', again);
    C.state.fsFail = ['*'];
    ok((await N.saveFile('photo.jpg', blob('x', 'image/jpeg'))) === false, 'both writes refused -> false (the app then shows "Could not save the file" for JSON / CSV only)');
  }

  // ---- notifications through notify.js ----
  {
    const w = makeWin({ loc: 'granted', note: 'granted' });
    const C = w.Capacitor.__;
    const N = NativeLib.create(w);
    const tapsSeen = [];
    await N.init({ onTap: (x) => tapsSeen.push(x) });
    const reg = N.registration;
    ok((await Notify.post(reg, { stopId: 'pC', body: 'Carrier International' })) === true, 'Notify.post through the stand-in registration');
    const sc = C.calls('LocalNotifications', 'schedule')[0].o.notifications[0];
    ok(sc.title === 'Send the rest' && sc.body === 'Carrier International' && sc.channelId === 'reminders' && sc.isExactNotification === false && sc.autoCancel === true && sc.id === NativeLib.idOf('step2-pC'), '"Send the rest" goes on the "Send reminders" channel, never as an exact alarm', sc);
    ok(sc.extra.kind === 'step2' && sc.extra.stopId === 'pC', 'its extra names the stop');
    ok((await Notify.postTest(reg)) === true && C.delivered.some((d) => d.title === 'Test notification' && d.body === '' && d.channelId === 'reminders'), 'the Test notification');
    await N.reached.post('camozzi', NativeLib.arrivalText('Camozzi', [{ kind: 'pickup', item: 'Belt' }], false));
    const ar = C.delivered.find((d) => d.title === 'Reached Camozzi');
    ok(ar && ar.body === 'Collect: Belt' && ar.channelId === 'reached' && ar.extra.kind === 'reached' && ar.extra.stopId === 'camozzi', 'the arrival notification goes on the "Reached a stop" channel', ar);
    const list = await reg.getNotifications({});
    ok(list.length === 2 && list.every((x) => typeof x.close === 'function') && list.map((x) => x.tag).sort().join() === 'step2-pC,waypoint-test', 'getNotifications: only the reminders, known by id (the tracking notice and the arrival one are not listed)', list.map((x) => x.tag));
    ok((await Notify.clearStep2(reg, 'other')) === 0 && C.delivered.length === 3, 'clearStep2 for another stop closes nothing');
    ok((await Notify.clearStep2(reg, 'pC')) === 1, 'clearStep2 closes that stop\'s notification');
    await sleep(5);
    ok(!C.delivered.some((d) => d.title === 'Send the rest') && C.delivered.length === 2 && C.calls('LocalNotifications', 'removeDeliveredNotifications')[0].o.notifications[0].id === NativeLib.idOf('step2-pC'), 'removed by id; the others stay');
    await Notify.post(reg, { stopId: 'pA', body: 'A' }); await Notify.post(reg, { stopId: 'pB', body: 'B' });
    ok((await Notify.clearSent(reg, (id) => id === 'pA')) === 1, 'clearSent closes the one whose rest is sent');
    await sleep(5);
    ok(C.delivered.some((d) => d.body === 'B') && !C.delivered.some((d) => d.body === 'A'), 'the unsent one stays');
    // taps
    ok(C.tap(NativeLib.idOf('step2-pB')) === true && tapsSeen.length === 1 && tapsSeen[0].kind === 'step2' && tapsSeen[0].stopId === 'pB', 'a tap on "Send the rest" reaches the app with its stop', tapsSeen);
    ok(C.tap(NativeLib.idOf('reached-camozzi'), false) === true && tapsSeen.length === 2 && tapsSeen[1].kind === 'reached' && tapsSeen[1].stopId === 'camozzi', 'a tap that arrives with no extra is still recognised by its id', tapsSeen);
    // keep(): arrival notifications follow the plan
    await N.reached.post('a', { title: 'Reached A', body: 'Errand' }); await N.reached.post('b', { title: 'Reached B', body: 'Errand' });
    const before = C.calls('LocalNotifications', 'removeDeliveredNotifications').length;
    await N.reached.keep(['a', 'b']);
    ok(C.calls('LocalNotifications', 'removeDeliveredNotifications').length === before, 'keep: both stops still reached and open -> no call');
    await N.reached.keep(['b']);
    ok(!C.delivered.some((d) => d.title === 'Reached A') && C.delivered.some((d) => d.title === 'Reached B'), 'keep: the stop that was done loses its notification, the other stays');
    await N.reached.keep([]);
    const n0 = C.log.length;
    await N.reached.keep([]);
    ok(!C.delivered.some((d) => /^Reached /.test(d.title)) && C.log.length === n0, 'keep([]) clears the rest; with none posted it makes no plugin call');
    // denied: nothing posted
    const w2 = makeWin({ loc: 'granted', note: 'denied' });
    const N2 = NativeLib.create(w2);
    await N2.init({});
    ok((await N2.reached.post('x', { title: 'Reached X', body: '' })) === false && w2.Capacitor.__.calls('LocalNotifications', 'schedule').length === 0, 'notifications not allowed: Reached is silent, nothing is posted');
    ok(Notify.state({ Notification: w2.Notification, registration: N2.registration }) === 'denied', 'notify.js reads "denied"');
    // a tap before the app is ready is kept, then delivered
    const w4 = makeWin({ loc: 'granted', note: 'granted' });
    const N4 = NativeLib.create(w4), got = [];
    await N4.init(null);
    await N4.reached.post('late', { title: 'Reached Late', body: '' });
    w4.Capacitor.__.tap(NativeLib.idOf('reached-late'));
    await N4.init({ onTap: (x) => got.push(x) });
    ok(got.length === 1 && got[0].stopId === 'late' && w4.Capacitor.__.calls('LocalNotifications', 'addListener').length === 1, 'a tap that came before the app was ready is delivered once it is; the listener is added once');
    // the id map survives a reload
    const w5 = makeWin({ loc: 'granted', note: 'granted' });
    const N5 = NativeLib.create(w5);
    await N5.init({});
    await Notify.post(N5.registration, { stopId: 'keep', body: 'K' });
    const w6 = makeWin({ loc: 'granted', note: 'granted' });
    w6.__store['waypoint-native'] = w5.__store['waypoint-native'];
    w5.Capacitor.__.delivered.forEach((d) => w6.Capacitor.__.delivered.push(d));
    const N6 = NativeLib.create(w6);
    await N6.init({});
    ok((await Notify.clearStep2(N6.registration, 'keep')) === 1, 'after a reload the notification is still known by its stored id');
  }

  // ---- the background watcher ----
  {
    const w = makeWin({ loc: 'granted', note: 'granted' });
    const C = w.Capacitor.__;
    const N = NativeLib.create(w);
    await N.init({});
    N.bg.setOn(true);
    await N.bg.stop();
    ok(C.calls('BackgroundGeolocation', 'removeWatcher').length === 0, 'stop with no watcher: removeWatcher is NOT called (it would crash the app)');
    const fixes = [];
    ok((await N.bg.start((f) => fixes.push(f))) === true && N.bg.running() === true, 'start -> running');
    const aw = C.calls('BackgroundGeolocation', 'addWatcher')[0].o;
    ok(aw.backgroundTitle === 'Waypoint · day in progress' && aw.backgroundMessage === 'Marks Reached when you arrive' && aw.requestPermissions === false && aw.stale === false && aw.distanceFilter === 0, 'the watcher carries the settled notice words and never prompts by itself', aw);
    await N.bg.start((f) => fixes.push(f));
    ok(C.calls('BackgroundGeolocation', 'addWatcher').length === 1, 'a second start while running adds no second watcher');
    C.fix(3.14, 101.661, { speed: 0.4, accuracy: 12, time: 1796400000000 });
    ok(fixes.length === 1 && JSON.stringify(fixes[0]) === JSON.stringify({ ok: true, lat: 3.14, lng: 101.661, accuracy: 12, speed: 0.4, at: 1796400000000 }), 'a location arrives in the app\'s own fix shape', fixes[0]);
    C.fix(3.14, 101.661, { speed: null });
    ok(fixes[1].speed === null, 'no speed -> null (counts as still for the 30 s rule)');
    await N.bg.stop();
    ok(N.bg.running() === false && C.calls('BackgroundGeolocation', 'removeWatcher').length === 1 && C.calls('BackgroundGeolocation', 'removeWatcher')[0].o.id === '1', 'stop removes the watcher by the id addWatcher gave');
    await N.bg.stop();
    ok(C.calls('BackgroundGeolocation', 'removeWatcher').length === 1, 'a second stop does nothing');
    // the service is not bound yet at the first call (right after the page loaded)
    const w2 = makeWin({ loc: 'granted', note: 'granted', serviceUp: false });
    const C2 = w2.Capacitor.__;
    const N2 = NativeLib.create(w2);
    await N2.init({});
    N2.bg.setOn(true);
    const got = [];
    await N2.bg.start((f) => got.push(f));
    await sleep(20);
    ok(N2.bg.running() === false && C2.calls('BackgroundGeolocation', 'removeWatcher').length === 0, '"Service not running.": the id is forgotten and removeWatcher is not called');
    C2.state.serviceUp = true;
    await sleep(1100);
    ok(N2.bg.running() === true && C2.calls('BackgroundGeolocation', 'addWatcher').length === 2, 'it tries again by itself a second later and holds the new watcher');
    C2.fix(1, 2);
    ok(got.length === 1, 'and locations flow');
    await N2.bg.stop();
    ok(C2.calls('BackgroundGeolocation', 'removeWatcher')[0].o.id === '2', 'stop removes the second id');
    // a stop while the service is still down cancels the retry
    const w3 = makeWin({ loc: 'granted', note: 'granted', serviceUp: false });
    const N3 = NativeLib.create(w3);
    await N3.init({}); N3.bg.setOn(true);
    await N3.bg.start(() => {}); await sleep(20); await N3.bg.stop(); w3.Capacitor.__.state.serviceUp = true; await sleep(1100);
    ok(N3.bg.running() === false && w3.Capacitor.__.calls('BackgroundGeolocation', 'addWatcher').length === 1, 'End day / Turn off during the retry wait: no watcher is started afterwards');
  }

  // ---- updates ----
  {
    // nothing new
    const seen = [];
    const w = makeWin({ loc: 'granted', note: 'granted' }, {});
    w.fetch = fetchOf(LIST('86bcc055', '2026-12-04T12:00:00.000Z'), seen);
    const C = w.Capacitor.__;
    const N = NativeLib.create(w);
    ok((await N.update.check('86bcc055')) === 'current' && C.calls('CapacitorUpdater', 'download').length === 0, 'the list names the build that is running: nothing is downloaded');
    ok(/^https:\/\/happymale96\.github\.io\/waypoint\/update\.json\?t=\d+$/.test(seen[0].url) && seen[0].o.cache === 'no-store', 'the list is fetched from the Pages site, uncached', seen[0]);
    // a newer build
    w.fetch = fetchOf(LIST('aaaa1111', '2026-12-05T12:00:00.000Z'));
    ok((await N.update.check('86bcc055')) === 'downloaded', 'a different build -> downloaded');
    const d = C.calls('CapacitorUpdater', 'download')[0].o;
    ok(d.url === NativeLib.create(makeWin(null)).UPDATE_URL && d.version === 'aaaa1111' && d.checksum === undefined && d.manifest.length === 2 && d.manifest[1].file_name === 'vendor/scan/scanic-ort.wasm.min.js' && Object.keys(d.manifest[0]).sort().join() === 'download_url,file_hash,file_name', 'download({url, version, manifest}) with NO checksum; each entry file_name / file_hash / download_url', d);
    ok(flagsOf(w).pending.version === 'aaaa1111' && C.state.sets === undefined, 'the bundle is only remembered: set() is not called now, next() never');
    ok((await N.update.check('86bcc055')) === 'pending' && C.calls('CapacitorUpdater', 'download').length === 1, 'the same list again: not downloaded twice');
    // next open, a day running: no swap
    const N2 = NativeLib.create(w);
    ok((await N2.update.applyPending(false)) === false && C.state.sets === undefined && flagsOf(w).pending.version === 'aaaa1111', 'next open with a day running: no swap, the bundle waits');
    // next open, no day running: swap
    ok((await N2.update.applyPending(true)) === true && C.state.sets === 1 && C.calls('CapacitorUpdater', 'set')[0].o.id === 'b1' && C.state.bundle.version === 'aaaa1111', 'next open with no day running: set() -> the new build', C.calls('CapacitorUpdater', 'set'));
    ok(flagsOf(w).pending === undefined && flagsOf(w).tried === 'aaaa1111' && flagsOf(w).at === '2026-12-05T12:00:00.000Z', 'pending cleared; "tried" kept until the new build says it has drawn');
    // the new build's page: draws, says ready
    const N3 = NativeLib.create(w);
    ok((await N3.update.applyPending(true)) === false && C.state.sets === 1, 'the reloaded page does not swap again');
    await N3.ready();
    ok(C.state.ready === 1 && flagsOf(w).tried === undefined && flagsOf(w).bad === undefined, 'ready(): notifyAppReady, "tried" cleared');
    ok((await N3.update.check('aaaa1111')) === 'current', 'the new build is current');
    // a stale copy of an older list must never take the app back
    w.fetch = fetchOf(LIST('86bcc055', '2026-12-04T12:00:00.000Z'));
    ok((await N3.update.check('aaaa1111')) === 'old' && C.calls('CapacitorUpdater', 'download').length === 1, 'an older list (a stale Pages copy) is ignored: never back to an older build');
    // a build that never draws is rolled back by the plugin; the app does not fetch it again
    w.fetch = fetchOf(LIST('bbbb2222', '2026-12-06T12:00:00.000Z'));
    ok((await N3.update.check('aaaa1111')) === 'downloaded', 'the next build is downloaded');
    const N4 = NativeLib.create(w);
    ok((await N4.update.applyPending(true)) === true && C.state.bundle.version === 'bbbb2222', 'and swapped in at the next open');
    C.state.bundle = { id: 'b1', version: 'aaaa1111' }; // the plugin's own rollback after ~30 s without notifyAppReady
    const N5 = NativeLib.create(w);
    ok((await N5.update.applyPending(true)) === false && flagsOf(w).bad === 'bbbb2222' && flagsOf(w).tried === undefined, 'back on the old build after a rollback: the failed build is remembered');
    ok((await N5.update.check('aaaa1111')) === 'bad' && C.calls('CapacitorUpdater', 'download').length === 2, 'and is not downloaded again');
    w.fetch = fetchOf(LIST('cccc3333', '2026-12-07T12:00:00.000Z'));
    ok((await N5.update.check('aaaa1111')) === 'downloaded', 'the build after it is taken as usual');
    // failures leave everything as it is
    const wf = makeWin({ loc: 'granted', note: 'granted', downloadFail: true });
    wf.fetch = fetchOf(LIST('dddd4444', '2026-12-08T12:00:00.000Z'));
    const NF = NativeLib.create(wf);
    ok((await NF.update.check('86bcc055')) === 'failed' && flagsOf(wf).pending === undefined, 'a refused download (a wrong hash while Pages still serves the old file): nothing remembered, tried again at the next open');
    wf.fetch = () => Promise.reject(new Error('offline'));
    ok((await NF.update.check('86bcc055')) === 'failed', 'no network: failed, quietly');
    wf.navigator.onLine = false;
    ok((await NF.update.check('86bcc055')) === 'offline', 'offline: no request');
    wf.navigator.onLine = true;
    wf.fetch = fetchOf({ version: 'eeee5555', files: [{ file_name: 'index.html', file_hash: 'short', download_url: 'https://x/index.html' }] });
    ok((await NF.update.check('86bcc055')) === 'failed', 'a list with a bad hash is refused');
    wf.fetch = fetchOf({ version: 'eeee5555', files: [{ file_name: 'index.html', file_hash: sha('c'), download_url: 'http://x/index.html' }] });
    ok((await NF.update.check('86bcc055')) === 'failed', 'a list with a non-https address is refused');
    // a bundle of that version already on the phone is reused
    const wr = makeWin({ loc: 'granted', note: 'granted', bundles: [{ id: 'have', version: 'ffff6666', status: 'success' }] });
    wr.fetch = fetchOf(LIST('ffff6666', '2026-12-09T12:00:00.000Z'));
    const NR = NativeLib.create(wr);
    ok((await NR.update.check('86bcc055')) === 'downloaded' && wr.Capacitor.__.calls('CapacitorUpdater', 'download').length === 0 && flagsOf(wr).pending.id === 'have', 'a bundle of that version already on the phone is reused, not fetched again');
    // a remembered bundle that no longer exists
    const wg = makeWin({ loc: 'granted', note: 'granted' });
    wg.__store['waypoint-native'] = JSON.stringify({ pending: { id: 'gone', version: 'zzzz', at: null } });
    const NG = NativeLib.create(wg);
    ok((await NG.update.applyPending(true)) === false && flagsOf(wg).pending === undefined && flagsOf(wg).tried === undefined, 'a remembered bundle that is gone (a new APK drops them): set() fails, pending is dropped, the app carries on');
    const NG2 = NativeLib.create(wg);
    wg.fetch = fetchOf(LIST('zzzz', '2026-12-10T12:00:00.000Z'));
    ok((await NG2.update.applyPending(true)) === false && flagsOf(wg).bad === undefined && (await NG2.update.check('86bcc055')) === 'downloaded', 'that build is not marked bad: it is downloaded again');
  }

  console.log('\n' + passes + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
})();

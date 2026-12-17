/* A stand-in for the Android shell's window.Capacitor, for tests only (test/native.test.js runs it in node; tools/smoke-native.js
 * injects it into the page before the app's scripts). It behaves the way the real plugins were seen to behave on the emulator
 * (blocks O and P) and in their sources:
 *  - plugins are reached as Capacitor.Plugins.<Name>; a callback method (addWatcher, addListener) returns its id at once and calls
 *    back with (data) or (null, error), as the bridge's generated JavaScript does;
 *  - BackgroundGeolocation: checkPermissions / requestPermissions -> {location}; addWatcher fails with "Service not running." while
 *    the service is not bound (state.serviceUp false); removeWatcher with an id it never gave throws (the real one crashes the app);
 *  - LocalNotifications: the delivered list carries id, title and body, never `extra`; a tap delivers {notification: {id, extra}};
 *  - Share: resolves {activityType} when a target took the share, rejects "Share canceled" when state.shareCancel is true;
 *  - Filesystem: writeFile -> {uri}; a path listed in state.fsFail rejects (a file another app owns);
 *  - CapacitorUpdater: download({url, version, manifest}) with no checksum -> a bundle; set({id}) records the swap (a real one reloads
 *    the page); notifyAppReady marks the current bundle good.
 *  - PushNotifications and App (relay 1B-2) exist only when state.push is true (an APK from 1B-2 on): checkPermissions -> {receive};
 *    register() answers 'registration' {value: state.pushToken}; a tap is kept until a listener for it is added (as the plugin does);
 *    App.getInfo -> {id: state.appId}. isPluginAvailable(name) says whether the plugin is there.
 *  - WaypointSound (push sound build, 17 Dec) exists only when state.sound is set ('main' | 'spare', the stored choice): get -> {sound},
 *    set({sound}) stores it (anything but 'spare' is 'main').
 * makeCapacitor() must stay self-contained (the smoke injects its source text).
 */
'use strict';
function makeCapacitor(init) {
  const state = Object.assign({
    platform: 'android',
    loc: 'prompt', locAnswer: 'granted', // the permission now, and what Android's prompt will answer
    note: 'prompt', noteAnswer: 'granted',
    serviceUp: true, shareCancel: false, fsFail: [],
    bundle: { id: 'builtin', version: 'builtin' }, bundles: [], downloadFail: false,
    push: false, sound: null, pushPerm: 'granted', pushToken: 'fake-fcm-token-0123456789abcdef', appId: 'my.com.ltech.waypoint',
  }, init || {});
  const log = []; // every plugin call: {p, m, o}
  const rec = (p, m, o) => { log.push({ p, m, o: o === undefined ? null : JSON.parse(JSON.stringify(o, (k, v) => (k === 'data' && typeof v === 'string' && v.length > 60 ? v.slice(0, 60) + '…(' + v.length + ')' : v))) }); };
  const later = (fn) => setTimeout(fn, 0);
  const watchers = {}; // id -> callback
  const listeners = {}; // event -> [fn]
  const delivered = []; // {id, title, body, channelId, extra}
  const channels = [{ id: 'default', name: 'Default', importance: 3 }]; // the real plugin makes this one itself, at every load
  const files = {}; // "DIRECTORY/path" -> base64
  let seq = 0;

  const BackgroundGeolocation = {
    checkPermissions() { rec('BackgroundGeolocation', 'checkPermissions'); return Promise.resolve({ location: state.loc }); },
    requestPermissions() { rec('BackgroundGeolocation', 'requestPermissions'); if (state.loc !== 'granted') state.loc = state.locAnswer; return Promise.resolve({ location: state.loc }); },
    addWatcher(o, cb) {
      rec('BackgroundGeolocation', 'addWatcher', o);
      const id = String(++seq);
      if (!state.serviceUp) { later(() => cb(null, Object.assign(new Error('Service not running.'), {}))); return id; }
      if (state.loc !== 'granted') { later(() => cb(null, Object.assign(new Error('Permission denied.'), { code: 'NOT_AUTHORIZED' }))); }
      watchers[id] = cb;
      return id;
    },
    removeWatcher(o) {
      rec('BackgroundGeolocation', 'removeWatcher', o);
      if (!o || !watchers[o.id]) throw new Error('CRASH: removeWatcher with an id addWatcher never gave: ' + (o && o.id));
      delete watchers[o.id];
      return Promise.resolve();
    },
  };
  const LocalNotifications = {
    checkPermissions() { rec('LocalNotifications', 'checkPermissions'); return Promise.resolve({ display: state.note }); },
    requestPermissions() { rec('LocalNotifications', 'requestPermissions'); if (state.note !== 'granted') state.note = state.noteAnswer; return Promise.resolve({ display: state.note }); },
    createChannel(c) { rec('LocalNotifications', 'createChannel', c); const i = channels.findIndex((x) => x.id === c.id); if (i >= 0) channels.splice(i, 1); channels.push(c); return Promise.resolve(); },
    deleteChannel(o) { rec('LocalNotifications', 'deleteChannel', o); const i = channels.findIndex((x) => x.id === (o && o.id)); if (i >= 0) channels.splice(i, 1); return Promise.resolve(); },
    listChannels() { rec('LocalNotifications', 'listChannels'); return Promise.resolve({ channels: channels.map((c) => Object.assign({}, c)) }); },
    schedule(o) {
      rec('LocalNotifications', 'schedule', o);
      (o.notifications || []).forEach((n) => {
        if (n.isExactNotification !== false) throw new Error('HANG: schedule without isExactNotification: false');
        const i = delivered.findIndex((d) => d.id === n.id);
        if (i >= 0) delivered.splice(i, 1);
        delivered.push({ id: n.id, title: n.title, body: n.body, channelId: n.channelId, extra: n.extra });
      });
      return Promise.resolve({ notifications: (o.notifications || []).map((n) => ({ id: n.id })) });
    },
    getDeliveredNotifications() { rec('LocalNotifications', 'getDeliveredNotifications'); return Promise.resolve({ notifications: delivered.map((d) => ({ id: d.id, title: d.title, body: d.body })).concat([{ id: 28351, title: 'Waypoint · day in progress', body: 'Marks Reached when you arrive' }]) }); },
    removeDeliveredNotifications(o) {
      rec('LocalNotifications', 'removeDeliveredNotifications', o);
      (o.notifications || []).forEach((n) => { const i = delivered.findIndex((d) => d.id === n.id); if (i >= 0) delivered.splice(i, 1); });
      return Promise.resolve();
    },
    addListener(ev, fn) { rec('LocalNotifications', 'addListener', ev); (listeners[ev] = listeners[ev] || []).push(fn); return { remove() {} }; },
  };
  const Share = {
    share(o) {
      rec('Share', 'share', o);
      return new Promise((res, rej) => later(() => (state.shareCancel ? rej(new Error('Share canceled')) : res({ activityType: 'com.whatsapp' }))));
    },
  };
  const Filesystem = {
    writeFile(o) {
      rec('Filesystem', 'writeFile', o);
      if (state.fsFail.indexOf(o.path) >= 0 || state.fsFail.indexOf('*') >= 0) return Promise.reject(new Error('EACCES (Permission denied)'));
      files[o.directory + '/' + o.path] = o.data;
      return Promise.resolve({ uri: 'file:///' + (o.directory === 'CACHE' ? 'data/user/0/app/cache/' : 'storage/emulated/0/') + o.path });
    },
    rmdir(o) {
      rec('Filesystem', 'rmdir', o);
      const p = o.directory + '/' + o.path + '/', had = Object.keys(files).filter((k) => k.indexOf(p) === 0);
      if (!had.length) return Promise.reject(new Error('Directory does not exist'));
      had.forEach((k) => delete files[k]);
      return Promise.resolve();
    },
  };
  const CapacitorUpdater = {
    current() { rec('CapacitorUpdater', 'current'); return Promise.resolve({ bundle: Object.assign({}, state.bundle), native: '1.0' }); },
    list() { rec('CapacitorUpdater', 'list'); return Promise.resolve({ bundles: state.bundles.map((b) => Object.assign({}, b)) }); },
    download(o) {
      rec('CapacitorUpdater', 'download', o);
      if (o.checksum !== undefined) return Promise.reject(new Error('this stand-in expects NO checksum with a manifest'));
      if (!o.url || !o.version || !Array.isArray(o.manifest) || !o.manifest.length) return Promise.reject(new Error('bad download call'));
      if (state.downloadFail) return Promise.reject(new Error('Failed to download from ' + o.manifest[0].download_url));
      const b = { id: 'b' + (++seq), version: o.version, status: 'pending', downloaded: new Date().toISOString(), checksum: '' };
      state.bundles.push(b);
      return Promise.resolve(Object.assign({}, b));
    },
    set(o) {
      rec('CapacitorUpdater', 'set', o);
      const b = state.bundles.find((x) => x.id === o.id);
      if (!b) return Promise.reject(new Error('Bundle does not exist'));
      state.bundle = { id: b.id, version: b.version };
      state.sets = (state.sets || 0) + 1;
      return Promise.resolve();
    },
    next() { throw new Error('next() must never be called'); },
    notifyAppReady() { rec('CapacitorUpdater', 'notifyAppReady'); state.ready = (state.ready || 0) + 1; return Promise.resolve({ bundle: Object.assign({}, state.bundle) }); },
  };
  const pushL = {}; let pushTapKept = 0;
  const PushNotifications = {
    checkPermissions() { rec('PushNotifications', 'checkPermissions'); return Promise.resolve({ receive: state.pushPerm }); },
    register() { rec('PushNotifications', 'register'); later(() => (pushL.registration || []).forEach((fn) => fn({ value: state.pushToken }))); return Promise.resolve(); },
    addListener(ev, fn) {
      rec('PushNotifications', 'addListener', { ev });
      (pushL[ev] = pushL[ev] || []).push(fn);
      if (ev === 'pushNotificationActionPerformed' && pushTapKept) { const n = pushTapKept; pushTapKept = 0; for (let i = 0; i < n; i++) later(() => fn({ actionId: 'tap', notification: { data: { kind: 'notion' } } })); }
      return Promise.resolve({ remove() {} });
    },
  };
  const App = { getInfo() { rec('App', 'getInfo'); return Promise.resolve({ id: state.appId, name: 'Waypoint', build: '1', version: '1.0' }); } };
  const plugins = { BackgroundGeolocation, LocalNotifications, Share, Filesystem, CapacitorUpdater };
  if (state.push) { plugins.PushNotifications = PushNotifications; plugins.App = App; }
  const WaypointSound = {
    get() { rec('WaypointSound', 'get'); return Promise.resolve({ sound: state.sound === 'spare' ? 'spare' : 'main' }); },
    set(o) { rec('WaypointSound', 'set', o); state.sound = o && o.sound === 'spare' ? 'spare' : 'main'; return Promise.resolve({ sound: state.sound }); },
  };
  if (state.sound) plugins.WaypointSound = WaypointSound;
  return {
    getPlatform: () => state.platform,
    isPluginAvailable: (name) => !!plugins[name],
    isNativePlatform: () => state.platform !== 'web',
    Plugins: plugins,
    // ---- test controls (not part of the real bridge) ----
    __: {
      state, log, delivered, channels, files, watchers,
      calls: (p, m) => log.filter((x) => x.p === p && (!m || x.m === m)),
      // relay 1B-2: a push while the app is open; a tap on a push (kept until the app listens, as after a cold start)
      pushMsg() { (pushL.pushNotificationReceived || []).forEach((fn) => fn({ title: 'Notion: 1 change', body: 'New: x', data: { kind: 'notion' } })); return (pushL.pushNotificationReceived || []).length; },
      pushTap() { const l = pushL.pushNotificationActionPerformed || []; if (!l.length) { pushTapKept++; return 0; } l.forEach((fn) => fn({ actionId: 'tap', notification: { data: { kind: 'notion' } } })); return l.length; },
      // a location from the plugin to every watcher (as the service sends it, in the foreground or the background)
      fix(lat, lng, o) { Object.keys(watchers).forEach((id) => watchers[id](Object.assign({ latitude: lat, longitude: lng, accuracy: 10, altitude: null, altitudeAccuracy: null, simulated: false, bearing: null, speed: 0, time: Date.now() }, o || {}))); return Object.keys(watchers).length; },
      // a tap on a delivered notification: Android removes it (autoCancel) and the plugin delivers the action, with its extra
      tap(id, withExtra) {
        const i = delivered.findIndex((d) => d.id === id);
        if (i < 0) return false;
        const d = delivered.splice(i, 1)[0];
        (listeners.localNotificationActionPerformed || []).forEach((fn) => fn({ actionId: 'tap', notification: withExtra === false ? { id: d.id } : { id: d.id, title: d.title, body: d.body, extra: d.extra } }));
        return true;
      },
    },
  };
}
if (typeof module === 'object' && module.exports) module.exports = { makeCapacitor };

/* L-Tech Waypoint — native.js
 * Everything the app needs from the Android shell (Capacitor 8), in one place. In a browser (Chrome, the installed web app) this
 * file changes NOTHING: Native.inShell is false and every call is a quiet no-op. Inside the shell (window.Capacitor says the platform
 * is "android") it supplies what an Android web view lacks, so app.js's own send / notify / watch code runs unchanged:
 *
 *  - navigator.share / navigator.canShare  -> @capacitor/filesystem (photos into the app's cache folder) + @capacitor/share.
 *      Resolves when another app's screen took over after the share sheet; rejects ("Share canceled") when he backed out.
 *  - window.Notification (permission, requestPermission) and Native.registration (showNotification / getNotifications, the two calls
 *      notify.js makes on a service worker registration) -> @capacitor/local-notifications. Notifications are known by ID only (the
 *      plugin never returns `extra` in the delivered list): the id -> tag map is kept in localStorage.
 *  - navigator.permissions.query({name: 'geolocation'}) -> BackgroundGeolocation.checkPermissions() (the web view's own answer stays
 *      "prompt" after a grant).
 *  - Native.saveFile(name, blob) -> Filesystem.writeFile({path: 'Download/<name>', directory: 'EXTERNAL_STORAGE'}): photo copies,
 *      CSV and JSON land in the phone's Download folder. -> true / false (a name already taken by another app: one retry with the
 *      time added to the name).
 *  - Native.bg: the background location watcher (the ongoing "Waypoint · day in progress" notice). Started only by app.js, only
 *      while the app is on screen; removeWatcher is only ever called with an id addWatcher gave in this page's life.
 *  - Native.reached: the arrival notification on its own private channel; a tap carries {kind: 'reached', stopId}.
 *  - Native.update: the per-file update list from the Pages site -> CapacitorUpdater.download({url, version, manifest}), remembered,
 *      and set() at the next open when no day is running. Never next(). Native.ready() = notifyAppReady().
 *
 * Notification channels (the names Android's own settings screen shows): "Reached a stop" (arrival), "Send reminders" (Send the
 * rest, Test); the tracking notice's channel "Day in progress" is named in the Android project's strings.xml. The notifications
 * plugin also makes a channel of its own, id "default", name "Default", every time it loads (LocalNotificationManager.kt); nothing
 * here posts on it, so init() deletes it again at every start. Android then lists three categories and counts one as deleted.
 * Exports: module.exports = {create, arrivalText, idOf, stamped} (node tests) or window.Native = create(window).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Native = api.create(root);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const UPDATE_URL = 'https://happymale96.github.io/waypoint/update.json';
  const FLAGS_KEY = 'waypoint-native'; // not under "waypoint:" (WPStore's prefix): Import JSON and the stores never touch it
  const CH_REACHED = 'reached', CH_REMIND = 'reminders';
  const BG_TITLE = 'Waypoint · day in progress', BG_TEXT = 'Marks Reached when you arrive';
  const NO_SERVICE = 'Service not running.';

  // a stable positive 31-bit id for a notification tag (FNV-1a)
  function idOf(tag) {
    let h = 0x811c9dc5;
    const s = String(tag);
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return (h >>> 1) % 2147483000 + 1;
  }
  // "waypoint-2026-12-04.json" + 14:05:09 -> "waypoint-2026-12-04-140509.json"
  function stamped(name, d) {
    const p = (n) => String(n).padStart(2, '0');
    const t = p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
    const i = String(name).lastIndexOf('.');
    return i > 0 ? name.slice(0, i) + '-' + t + name.slice(i) : name + '-' + t;
  }
  // The arrival notification's two lines. actions = [{kind: 'pickup' | 'deliver' | 'errand', item}], proofDue = a proof is still due here.
  //   collection: "Reached Camozzi" / "Collect: Fotek sensor, belt"       delivery: "Reached Kumpulan Jebco" / "Deliver: Fuse · proof due"
  //   errand:     "Reached Maybank" / "Errand"                            both:     "Collect: Belt · Deliver: Fuse · proof due"
  function arrivalText(placeName, actions, proofDue) {
    const of = (kind) => (actions || []).filter((a) => a && a.kind === kind).map((a) => String(a.item || '').trim() || 'item');
    const col = of('pickup'), del = of('deliver'), parts = [];
    if (col.length) parts.push('Collect: ' + col.join(', '));
    if (del.length) parts.push('Deliver: ' + del.join(', ') + (proofDue ? ' · proof due' : ''));
    if (!parts.length && (actions || []).some((a) => a && a.kind === 'errand')) parts.push('Errand');
    return { title: 'Reached ' + String(placeName || '').trim(), body: parts.join(' · ') };
  }

  function create(w) {
    const cap = w && w.Capacitor;
    let inShell = false;
    try { inShell = !!(cap && cap.Plugins && typeof cap.getPlatform === 'function' && cap.getPlatform() === 'android'); } catch (e) { inShell = false; }
    const yes = () => Promise.resolve(true), no = () => Promise.resolve(false), none = () => Promise.resolve();
    if (!inShell) {
      return { inShell: false, UPDATE_URL, arrivalText, init: none, ready: none, refresh: no, registration: null, saveFile: no, flag: () => undefined, setFlag() {},
        loc: { state: () => 'prompt', request: () => Promise.resolve('prompt') },
        bg: { on: () => false, setOn() {}, running: () => false, start: no, stop: none },
        reached: { post: no, keep: none },
        update: { applyPending: no, check: () => Promise.resolve('browser') }, lastShare: () => null,
        push: { available: () => false, token: () => null, appId: () => Promise.resolve(null), start: () => Promise.resolve('none'),
          sound: { available: () => false, get: () => Promise.resolve(null), set: () => Promise.resolve(null) } } };
    }

    const P = (name) => cap.Plugins[name];
    const nav = w.navigator, doc = w.document;
    const hooks = { onTap: null, onPerm: null };
    const taps = []; // taps that arrived before app.js was ready for them

    // ---- flags (this phone only; never exported) ----
    let flags = {};
    try { flags = JSON.parse(w.localStorage.getItem(FLAGS_KEY) || '{}') || {}; } catch (e) { flags = {}; }
    if (!flags.notes || typeof flags.notes !== 'object') flags.notes = {}; // notification id -> tag
    const saveFlags = () => { try { w.localStorage.setItem(FLAGS_KEY, JSON.stringify(flags)); } catch (e) { /* ignore */ } };
    const flag = (k) => flags[k];
    const setFlag = (k, v) => { if (v === undefined || v === null) delete flags[k]; else flags[k] = v; saveFlags(); };

    // ---- bytes -> base64 (the bridge carries strings) ----
    function b64(blob) {
      if (typeof w.FileReader === 'function') {
        return new Promise((res, rej) => {
          const r = new w.FileReader();
          r.onload = () => { const s = String(r.result || ''); res(s.slice(s.indexOf(',') + 1)); };
          r.onerror = () => rej(r.error || new Error('read failed'));
          r.readAsDataURL(blob);
        });
      }
      return blob.arrayBuffer().then((buf) => {
        const u = new Uint8Array(buf);
        let s = '';
        for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
        return w.btoa(s);
      });
    }

    // ---- permissions (read from the plugins; cached, because Notification.permission is read synchronously) ----
    const perm = { loc: 'prompt', note: 'default' };
    const locOf = (r) => { const s = r && r.location; return s === 'granted' ? 'granted' : s === 'denied' ? 'denied' : 'prompt'; };
    const noteOf = (r) => { const s = r && r.display; return s === 'granted' ? 'granted' : s === 'denied' ? 'denied' : 'default'; };
    const permListeners = []; // the 'change' listeners of permissions.query({name: 'geolocation'})
    function setPerm(loc, note) {
      const wasLoc = perm.loc, wasNote = perm.note;
      if (loc) perm.loc = loc;
      if (note) perm.note = note;
      const changed = wasLoc !== perm.loc || wasNote !== perm.note;
      if (wasLoc !== perm.loc) permListeners.slice().forEach((fn) => { try { fn(); } catch (e) { /* ignore */ } });
      if (changed && hooks.onPerm) { try { hooks.onPerm(); } catch (e) { /* ignore */ } }
      return changed;
    }
    // -> true when either answer changed
    function refresh() {
      return Promise.all([
        P('BackgroundGeolocation').checkPermissions().then(locOf, () => null),
        P('LocalNotifications').checkPermissions().then(noteOf, () => null),
      ]).then((r) => setPerm(r[0], r[1]), () => false);
    }
    const loc = {
      state: () => perm.loc,
      request: () => P('BackgroundGeolocation').requestPermissions().then(locOf, () => perm.loc).then((s) => { setPerm(s, null); return perm.loc; }),
    };

    // ---- stand-ins the app's own code finds ----
    function def(obj, name, value) {
      try { Object.defineProperty(obj, name, { configurable: true, writable: true, value }); } catch (e) { try { obj[name] = value; } catch (e2) { /* ignore */ } }
    }
    // block AG: the last share's app-side copy into the cache folder ({at, copyMs, files, bytes}; at / copyMs on performance.now)
    let lastShare = null;
    const tnow = () => (w.performance && w.performance.now ? w.performance.now() : Date.now());
    async function share(data) {
      const d = data || {}, files = d.files || [], o = {};
      const t0 = tnow();
      if (d.text) o.text = String(d.text);
      if (d.url) o.url = String(d.url);
      if (files.length) {
        const FS = P('Filesystem');
        try { await FS.rmdir({ path: 'share', directory: 'CACHE', recursive: true }); } catch (e) { /* nothing there yet */ }
        const seen = {};
        o.files = [];
        for (let i = 0; i < files.length; i++) {
          let name = String(files[i].name || 'photo-' + (i + 1) + '.jpg').replace(/[\\/:*?"<>|]/g, '_');
          if (seen[name]) name = (i + 1) + '-' + name;
          seen[name] = true;
          const r = await FS.writeFile({ path: 'share/' + name, data: await b64(files[i]), directory: 'CACHE', recursive: true });
          o.files.push(r.uri);
        }
      }
      lastShare = { at: t0, copyMs: tnow() - t0, files: files.length, bytes: files.reduce((a, f) => a + ((f && f.size) || 0), 0) };
      return P('Share').share(o);
    }
    const canShare = (d) => !!(d && ((d.files && d.files.length) || d.text || d.url));
    const NotificationStandIn = {
      get permission() { return perm.note; },
      requestPermission: () => P('LocalNotifications').requestPermissions().then(noteOf, () => perm.note).then((s) => { setPerm(null, s); return perm.note; }),
    };
    function installStandIns() {
      def(nav, 'share', share);
      def(nav, 'canShare', canShare);
      def(w, 'Notification', NotificationStandIn);
      const perms = nav.permissions || {};
      const realQuery = typeof perms.query === 'function' ? perms.query.bind(perms) : null;
      const query = (q) => {
        if (!q || q.name !== 'geolocation') return realQuery ? realQuery(q) : Promise.reject(new TypeError('not supported'));
        return P('BackgroundGeolocation').checkPermissions().then(locOf, () => perm.loc).then((s) => {
          setPerm(s, null);
          const st = { get state() { return perm.loc; }, addEventListener(type, fn) { if (type === 'change' && typeof fn === 'function') permListeners.push(fn); }, removeEventListener(type, fn) { const i = permListeners.indexOf(fn); if (i >= 0) permListeners.splice(i, 1); } };
          return st;
        });
      };
      if (nav.permissions) def(nav.permissions, 'query', query); else def(nav, 'permissions', { query });
    }

    // ---- notifications ----
    const LN = () => P('LocalNotifications');
    const fromTag = (tag) => {
      const t = String(tag || '');
      if (t.indexOf('reached-') === 0) return { kind: 'reached', stopId: t.slice(8) };
      if (t.indexOf('step2-') === 0) return { kind: 'step2', stopId: t.slice(6) };
      return { kind: 'test', stopId: null };
    };
    function post(tag, title, body, channelId) {
      const id = idOf(tag), x = fromTag(tag);
      flags.notes[id] = tag; saveFlags();
      return LN().schedule({ notifications: [{ id, title: String(title || ''), body: String(body || ''), channelId, extra: { kind: x.kind, stopId: x.stopId, tag }, autoCancel: true, isExactNotification: false }] });
    }
    // our notifications still showing: [{id, tag}] (ids the phone no longer shows are forgotten)
    function delivered() {
      return LN().getDeliveredNotifications().then((r) => {
        const live = {};
        ((r && r.notifications) || []).forEach((n) => { if (n && flags.notes[n.id]) live[n.id] = true; });
        let dropped = false;
        Object.keys(flags.notes).forEach((id) => { if (!live[id]) { delete flags.notes[id]; dropped = true; } });
        if (dropped) saveFlags();
        return Object.keys(live).map((id) => ({ id: Number(id), tag: flags.notes[id] }));
      });
    }
    function remove(id) {
      delete flags.notes[id]; saveFlags();
      return LN().removeDeliveredNotifications({ notifications: [{ id: Number(id) }] }).catch(() => {});
    }
    const registration = {
      showNotification(title, o) {
        const tag = String((o && o.tag) || title);
        return post(tag, title, (o && o.body) || '', CH_REMIND);
      },
      getNotifications(opts) {
        const want = opts && opts.tag;
        return delivered().then((list) => list.filter((n) => fromTag(n.tag).kind !== 'reached' && (!want || n.tag === want)).map((n) => ({ tag: n.tag, close() { remove(n.id); } })));
      },
    };
    const reachedTags = () => Object.keys(flags.notes).filter((id) => fromTag(flags.notes[id]).kind === 'reached');
    const reached = {
      // -> true when posted (notifications allowed), else false
      post(stopId, text) {
        if (perm.note !== 'granted') return Promise.resolve(false);
        return post('reached-' + stopId, text.title, text.body, CH_REACHED).then(() => true, () => false);
      },
      // every arrival notification whose stop is not in `stopIds` (done, skipped, Reached undone, day over) goes; none posted: no call
      keep(stopIds) {
        const ids = reachedTags().filter((id) => (stopIds || []).indexOf(fromTag(flags.notes[id]).stopId) < 0);
        if (!ids.length) return Promise.resolve();
        return Promise.all(ids.map(remove)).then(() => {});
      },
    };
    function onAction(ev) {
      const n = (ev && ev.notification) || {};
      let x = n.extra;
      if (typeof x === 'string') { try { x = JSON.parse(x); } catch (e) { x = null; } }
      if (!x || !x.kind) x = n.id != null && flags.notes[n.id] ? fromTag(flags.notes[n.id]) : null;
      if (n.id != null && flags.notes[n.id]) { delete flags.notes[n.id]; saveFlags(); } // tapped: Android has removed it (autoCancel)
      if (!x) return;
      if (hooks.onTap) { try { hooks.onTap(x); } catch (e) { /* ignore */ } } else taps.push(x);
    }

    // ---- saving files to the phone's Download folder ----
    async function saveFile(name, blob) {
      let data;
      try { data = await b64(blob); } catch (e) { return false; }
      const put = (n) => P('Filesystem').writeFile({ path: 'Download/' + n, data, directory: 'EXTERNAL_STORAGE' });
      try { await put(name); return true; } catch (e) {
        try { await put(stamped(name, new Date())); return true; } catch (e2) { return false; }
      }
    }

    // ---- the background location watcher ----
    const B = { id: null, starting: false, stopAsked: false, tries: 0 };
    const bg = {
      on: () => flags.bg === true && perm.loc === 'granted', // Waypoint's own setting AND the phone's permission
      setOn(v) { setFlag('bg', v ? true : null); },
      running: () => B.id != null || B.starting,
      // onFix({lat, lng, accuracy, speed, at}). -> true once a watcher id is held. Call only while the app is on screen.
      start(onFix) {
        if (B.id != null || B.starting) return Promise.resolve(B.id != null);
        B.starting = true; B.stopAsked = false;
        const BG = P('BackgroundGeolocation');
        let mine = null;
        const cb = (l, err) => {
          if (err) {
            const lost = mine != null && B.id === mine;
            if (lost) B.id = null;
            // "Service not running." = the plugin's service was not bound yet: no watcher exists, so no removeWatcher (it would crash)
            if (String((err && err.message) || '') !== NO_SERVICE && mine != null) { try { Promise.resolve(BG.removeWatcher({ id: mine })).catch(() => {}); } catch (e) { /* ignore */ } }
            else if (B.tries < 3 && !B.stopAsked) { B.tries++; w.setTimeout(() => { if (!B.stopAsked) bg.start(onFix); }, 1000); }
            return;
          }
          if (!l || mine == null || B.id !== mine) return;
          B.tries = 0;
          try { onFix({ ok: true, lat: l.latitude, lng: l.longitude, accuracy: l.accuracy, speed: l.speed != null && isFinite(l.speed) ? l.speed : null, at: l.time != null ? l.time : Date.now() }); } catch (e) { /* never break the page */ }
        };
        let r;
        try { r = BG.addWatcher({ backgroundTitle: BG_TITLE, backgroundMessage: BG_TEXT, requestPermissions: false, stale: false, distanceFilter: 0 }, cb); } catch (e) { B.starting = false; return Promise.resolve(false); }
        return Promise.resolve(r).then((id) => {
          B.starting = false;
          if (id == null) return false;
          mine = String(id); B.id = mine;
          if (B.stopAsked) { bg.stop(); return false; }
          return true;
        }, (e) => {
          B.starting = false;
          if (String((e && e.message) || '') === NO_SERVICE && B.tries < 3 && !B.stopAsked) { B.tries++; w.setTimeout(() => { if (!B.stopAsked) bg.start(onFix); }, 1000); }
          return false;
        });
      },
      stop() {
        B.stopAsked = true;
        if (B.id == null) return Promise.resolve();
        const id = B.id;
        B.id = null;
        try { return Promise.resolve(P('BackgroundGeolocation').removeWatcher({ id })).catch(() => {}); } catch (e) { return Promise.resolve(); }
      },
    };

    // ---- updates: the per-file list on the Pages site ----
    const CU = () => P('CapacitorUpdater');
    const validList = (l) => !!(l && typeof l.version === 'string' && l.version && Array.isArray(l.files) && l.files.length &&
      l.files.every((f) => f && typeof f.file_name === 'string' && /^[0-9a-f]{64}$/i.test(String(f.file_hash)) && /^https:\/\//.test(String(f.download_url))));
    const update = {
      // At open, before anything is drawn. canSwap = no day is running. -> true when set() was called (the page reloads into the new build).
      async applyPending(canSwap) {
        try {
          const cur = await CU().current(), now = cur && cur.bundle ? cur.bundle.version : null;
          if (flags.tried && now !== flags.tried) { setFlag('bad', flags.tried); setFlag('tried', null); } // the build tried last was rolled back
          const p = flags.pending;
          if (!p) return false;
          if (now === p.version) { setFlag('pending', null); return false; }
          if (!canSwap) return false;
          setFlag('tried', p.version); setFlag('at', p.at || null); setFlag('pending', null);
          await CU().set({ id: p.id });
          return true;
        } catch (e) { setFlag('pending', null); setFlag('tried', null); return false; } // the bundle is gone (a new APK drops them): not a bad build, it is fetched again
      },
      // After the app has drawn. build = the build stamp this page runs. -> 'current' | 'pending' | 'downloaded' | 'bad' | 'old' | 'offline' | 'failed'
      async check(build) {
        try {
          if (nav.onLine === false) return 'offline';
          const res = await w.fetch(UPDATE_URL + '?t=' + Date.now(), { cache: 'no-store' });
          const list = res && res.ok ? await res.json() : null;
          if (!validList(list)) return 'failed';
          if (list.version === build) return 'current';
          if (list.version === flags.bad) return 'bad';
          if (flags.at && list.at && String(list.at) <= String(flags.at)) return 'old'; // a stale copy of the list: never go back
          if (flags.pending && flags.pending.version === list.version) return 'pending';
          let b = null;
          try { b = (((await CU().list()) || {}).bundles || []).find((x) => x && x.version === list.version && x.status !== 'error') || null; } catch (e) { b = null; }
          if (!b) b = await CU().download({ url: UPDATE_URL, version: list.version, manifest: list.files.map((f) => ({ file_name: f.file_name, file_hash: f.file_hash, download_url: f.download_url })) });
          if (!b || !b.id) return 'failed';
          setFlag('pending', { id: b.id, version: list.version, at: list.at || null });
          return 'downloaded';
        } catch (e) { return 'failed'; }
      },
    };
    // the page has drawn: the running build is good (the updater keeps it; without this call it rolls back after about 30 s)
    function ready() {
      setFlag('tried', null);
      try { return Promise.resolve(CU().notifyAppReady()).catch(() => {}); } catch (e) { return Promise.resolve(); }
    }

    // ---- push (relay 1B-2): the "From Notion" push from the relay. The plugin is only inside an APK from 1B-2 on: with an older APK
    // these files reach the phone first and every call here is a quiet no-op. The channel "From Notion" (sound as an alarm, so it rings
    // on vibrate) is made by the APK itself when the app starts (WaypointApp.java), never here.
    const PN = () => P('PushNotifications');
    const pushHooks = { onToken: null, onMessage: null, onTap: null };
    let pushTaps = 0, pushToken = null, pushListening = false;
    const push = {
      available() {
        try { return typeof cap.isPluginAvailable === 'function' ? !!cap.isPluginAvailable('PushNotifications') : !!P('PushNotifications'); } catch (e) { return false; }
      },
      token: () => pushToken,
      // push sound build (road note 98, 17 Dec): Settings "Push sound: Main / Spare". The choice lives in the APK (WaypointSoundPlugin,
      // SharedPreferences), because the push is drawn by native code also with Waypoint swiped away. Only in an APK from that build on:
      // with an older APK available() is false and the Settings row is not drawn. get() / set() -> 'main' | 'spare' | null.
      sound: {
        available() {
          try { return typeof cap.isPluginAvailable === 'function' ? !!cap.isPluginAvailable('WaypointSound') : !!P('WaypointSound'); } catch (e) { return false; }
        },
        async get() { try { const r = await P('WaypointSound').get(); return r && r.sound === 'spare' ? 'spare' : 'main'; } catch (e) { return null; } },
        async set(s) { try { const r = await P('WaypointSound').set({ sound: s === 'spare' ? 'spare' : 'main' }); return r && r.sound === 'spare' ? 'spare' : 'main'; } catch (e) { return null; } },
      },
      async appId() { try { const i = await P('App').getInfo(); return (i && i.id) || null; } catch (e) { return null; } },
      // h = {onToken(token), onMessage(), onTap()}. Listeners first (a tap that opened the app waits for them), then register() only when
      // notifications are already allowed: no new prompt. -> 'none' | 'registered' | 'prompt' | 'denied' | 'failed'
      async start(h) {
        if (h) Object.assign(pushHooks, h);
        if (!push.available()) return 'none';
        if (!pushListening) {
          pushListening = true;
          try {
            await PN().addListener('registration', (t) => { pushToken = t && t.value ? String(t.value) : null; if (pushToken && pushHooks.onToken) { try { pushHooks.onToken(pushToken); } catch (e) { /* ignore */ } } });
            await PN().addListener('pushNotificationReceived', () => { if (pushHooks.onMessage) { try { pushHooks.onMessage(); } catch (e) { /* ignore */ } } });
            await PN().addListener('pushNotificationActionPerformed', () => { if (pushHooks.onTap) { try { pushHooks.onTap(); } catch (e) { /* ignore */ } } else pushTaps++; });
          } catch (e) { return 'failed'; }
        }
        if (pushHooks.onTap && pushTaps) { pushTaps = 0; try { pushHooks.onTap(); } catch (e) { /* ignore */ } }
        try {
          const p = await PN().checkPermissions();
          if (!p || p.receive !== 'granted') return p && p.receive === 'denied' ? 'denied' : 'prompt';
          await PN().register();
          return 'registered';
        } catch (e) { return 'failed'; }
      },
    };

    // ---- start ----
    installStandIns();
    let listening = false;
    // h = {onTap({kind, stopId}), onPerm()}. Resolves once the first permission read is in (never rejects).
    function init(h) {
      if (h) { hooks.onTap = h.onTap || null; hooks.onPerm = h.onPerm || null; }
      if (!listening) {
        listening = true;
        const quiet = (fn) => { try { Promise.resolve(fn()).catch(() => {}); } catch (e) { /* ignore */ } };
        quiet(() => LN().createChannel({ id: CH_REACHED, name: 'Reached a stop', importance: 4, visibility: 0 }));
        quiet(() => LN().createChannel({ id: CH_REMIND, name: 'Send reminders', importance: 4, visibility: 0 }));
        quiet(() => LN().createChannel({ id: 'default', name: 'Other', importance: 3 })); // the plugin's own "Default" (made again at every load, never used here) gets a plain name. Never deleted: Android would print "1 category deleted"
        try { LN().addListener('localNotificationActionPerformed', onAction); } catch (e) { /* ignore */ }
        if (doc && doc.addEventListener) doc.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'visible') refresh(); });
      }
      if (hooks.onTap) taps.splice(0).forEach((x) => { try { hooks.onTap(x); } catch (e) { /* ignore */ } });
      return refresh().then(() => {}, () => {});
    }

    return { inShell: true, UPDATE_URL, arrivalText, init, ready, refresh, registration, saveFile, flag, setFlag, loc, bg, reached, update, lastShare: () => lastShare, push };
  }

  return { create, arrivalText, idOf, stamped };
});

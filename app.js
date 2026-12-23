/* L-Tech Waypoint — app.js (UI). Depends on WPStore, Solver, Messages, Budget, TravelTimes, Providers. */
(function () {
  'use strict';

  const APP_VERSION = '1.0.0';
  const BUILD_STAMP = '76e94fa8'; // written by tools/stamp-sw.js (content hash of the app shell)
  const TYPES = ['factory', 'supplier', 'office', 'home', 'other'];
  const DEFAULT_DWELL = { factory: 30, supplier: 10, other: 10, office: 10, home: 0 };

  // ---------- tiny DOM helper ----------
  function h(tag, props, ...kids) {
    const e = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (v == null || v === false) return;
      if (k === 'class') e.className = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'checked' || k === 'selected' || k === 'disabled') e[k] = v;
      else if (v === true) e.setAttribute(k, '');
      else e.setAttribute(k, v);
    });
    kids.flat(Infinity).forEach((c) => {
      if (c == null || c === false) return;
      e.append(c.nodeType ? c : document.createTextNode(String(c)));
    });
    return e;
  }
  const uid = (p) => p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const byName = (a, b) => a.name.localeCompare(b.name);
  const fmt = (ms) => Clock.hm(ms); // every clock time drawn on screen: "4:12 pm" (clock.js); the CSV and inputs keep 24-hour
  const todayStr = () => { const d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };

  // ---------- state ----------
  const S = {
    tab: 'plan', places: {}, jobs: [], settings: null,
    startSel: 'gps', endSel: 'home', departTime: '',
    plan: null, busy: false, days: {}, loc: { lastAt: null, origin: null, busy: false, reason: null }, timesFrom: null,
    fuelStations: [], // permanent station memory (see FUEL STOP below); in Export / Import, never shown in the Places tab
    lunch: null, // today's lunch-break state {date, startedAt, endedAt, skipped} (LUNCH BREAK below); stored as meta:lunchBreak
    loose: [], // items collected by a collect-only job, still with the driver (ITEMS WITH YOU below); collection "loose", in Export / Import
    tt: { down: false, lastLiveAt: null, status: null, noRoute: 0, planSess: null, recent: TravelTimes.recentStore() }, // recent: answers of the last 10 min (memory only, never saved) // status: the last failed answer's HTTP status; noRoute: 400 answers seen // TomTom: out (limit / unavailable) since the last failed call; the last live re-time (TOMTOM below)
    mem: null, // the learned travel times (TravelTimes pair memory), meta:travelMemory, in Export / Import
    preview: null, // Plan for tomorrow (preview.js): meta/planPreview, never a day record, not in Export JSON
  };

  function defaultSettings() {
    return {
      googleKey: '', tomtomKey: '', defaultLang: 'ms',
      relayAddress: '', relayKey: '', // Settings -> Notion (relay slice 1): on this device only, never exported
      templates: Object.assign({}, Messages.DEFAULT_TEMPLATES),
      etaPaddingMin: 10, dwellDefaults: Object.assign({}, DEFAULT_DWELL),
      nav: 'waze', seeded: false, driverName: 'Calvin',
      usage: {}, // {routing, matrix, places}: requests per day and per UTC month on this device (Budget.bump), in Export / Import
      ttService: 'routing', // Settings -> TomTom service: 'routing' (default, Routing API) | 'matrix' (Matrix Routing v2)
      ttAllowance: Budget.ROUTING_ALLOWANCE, // TomTom Routing requests per month (free plan 20,000)
      afterStop: 'auto', // After each stop, look for a faster order: 'auto' (switch automatically) | 'ask' | 'off'
      fullRefreshMax: TravelTimes.FULL_REFRESH_MAX, // look-ahead: this many pending stops or fewer -> every needed pair is refreshed
      fuelBrand: 'Caltex', fuelDwellMin: 7, fuelMaxSearches: 50,
      autoReach: true, // mark Reached automatically within autoReachM metres and stopped (app open); stored on the device, in Export / Import
      autoReachM: Reached.RADIUS_M, // Settings -> Auto-Reached distance (m), whole number 30..300, default 80
      keepScreenOn: true, // Settings -> Keep screen on while a day is running (Screen Wake Lock; wakelock.js)
      proofCaptionFirst: false, // Settings -> Proof of delivery -> Send caption with first photo (2 steps): SEND TO GROUP in two shares
      // the driver's lunch break (Settings -> Lunch break; device-stored, in Export / Import)
      lunchBreakOn: LunchBreak.DEFAULTS.lunchBreakOn, lunchBreakFrom: LunchBreak.DEFAULTS.lunchBreakFrom, lunchBreakMin: LunchBreak.DEFAULTS.lunchBreakMin,
    };
  }
  const saveSettings = () => WPStore.set('settings', 'main', S.settings);
  const savePlace = (p) => { S.places[p.id] = p; return WPStore.set('places', p.id, p); };
  const saveJob = (j) => { const p = WPStore.set('jobs', j.id, j); nwSoon(); return p; }; // slice 2: a saved job may change what its Notion row should say

  async function load() {
    const stored = (await WPStore.get('settings', 'main')) || {};
    const s = Object.assign(defaultSettings(), stored);
    s.dwellDefaults = Object.assign({}, DEFAULT_DWELL, stored.dwellDefaults || {});
    s.templates = Object.assign({}, Messages.DEFAULT_TEMPLATES, stored.templates || {});
    S.settings = s;
    delete s.tomtomUsage; // the old daily counter (replaced by settings.usage)
    // once per device: the learned samples saved before the historic-only rule (03077b48 stored the live figure) can't be told
    // from the later ones, so all of them go once (flag meta/migrations.learnedClear2026_11_24); places, jobs, days and counters untouched
    try { await TravelTimes.runLearnedClearOnce(WPStore); } catch (e) { /* never block the launch */ }
    try { S.mem = TravelTimes.normaliseMemory(await WPStore.get('meta', 'travelMemory')); } catch (e) { S.mem = TravelTimes.emptyMemory(); }
    const fm = await WPStore.get('meta', 'fuelStations');
    S.fuelStations = fm && Array.isArray(fm.list) ? fm.list : [];
    const fsl = await WPStore.get('meta', 'fuelSearched'); // block AD: where Google was already asked (60 days)
    S.fuelSearched = fsl && Array.isArray(fsl.list) ? fsl.list : [];
    const fsd = await WPStore.get('meta', 'fuelSide'); // road note 120: TomTom's answers on which stations he can turn into (180 days)
    S.fuelSide = fsd && Array.isArray(fsd.list) ? fsd.list : [];
    try { S.fuelLastSearch = (await WPStore.get('meta', 'fuelLastSearch')) || null; } catch (e) { S.fuelLastSearch = null; }
    try { const st = await WPStore.get('meta', 'scanTimes'); S.scanTimes = st && Array.isArray(st.list) ? st.list : []; } catch (e) { S.scanTimes = []; } // road note 85
    try { const pt = await WPStore.get('meta', 'proofTimes'); S.proofTimes = pt && Array.isArray(pt.list) ? pt.list : []; } catch (e) { S.proofTimes = []; } // block AG
    try { S.notion = Notion.normaliseState(await WPStore.get('meta', 'notion')); } catch (e) { S.notion = Notion.emptyState(); } // From Notion
    let nwStored = true;
    try { const nw0 = await WPStore.get('meta', 'notionWrites'); nwStored = !!nw0; S.nw = Notion.normaliseWrites(nw0); } catch (e) { nwStored = false; S.nw = Notion.emptyWrites(); } // slice 2: what was written back
    (await WPStore.list('places')).forEach((p) => { S.places[p.id] = p; });
    if (!s.seeded && !Object.keys(S.places).length) {
      await savePlace(newPlace({ id: 'home', name: 'Home (Bloomsvale)', address: 'Bloomsvale', lat: 3.0757673, lng: 101.6609445, type: 'home' }));
      await savePlace(newPlace({ id: 'office', name: 'Office (L-Tech)', address: 'L-Tech Automation', lat: 3.09941, lng: 101.73900, type: 'office' }));
    }
    s.seeded = true;
    await saveSettings();
    S.jobs = (await WPStore.list('jobs')).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    if (!S.places[S.endSel]) S.endSel = Object.keys(S.places)[0] || '';
    await runMigrations();
    const dwellRes = await runDwellMigration(false); // once per device (flag in meta/migrations)
    await runPinMigration(false); // once per device: every office-type place is pinned (no toast)
    await runTomTomMigration(); // once per device: TomTom service = Routing; the Bahasa Malaysia template's old default -> the new one
    await runPlacesRepair(); // once per device: Google Places "this month" never below "today"
    await runAutoReachMigration(); // once per device: Auto-Reached distance = 80 m (2026-11-25), then 80 -> 150 m (item 62)
    try { await runFuelStationsClean(); } catch (e) { /* never block the launch */ } // once per device: no shops in the station memory
    await loadDays();
    S.loose = (await WPStore.list('loose')).filter((x) => x && x.id);
    await backfillLoose(); // once: today's / the latest closed day's collect-only jobs get their loose item
    // slice 2, his answer 17 Dec 14:21: the first open of this build records what is already done, so only a DONE after the update
    // writes to Notion (a phone with a write record, or one restored by Import JSON, keeps it)
    // nothing is planned before this line (nwReady): a job saved by a migration above cannot start a write that skips the baseline
    if (!nwStored) { try { S.nw = Notion.baseline(S.nw, S.jobs, nwCtx(), Date.now()); await saveNW(); } catch (e) { /* never in the way */ } }
    nwReady = true; nwSoon();
    await restorePlan(); // the Route tab comes back exactly as it was left
    try { const pv = await WPStore.get('meta', Preview.STORE_KEY); S.preview = pv && pv.v === 1 && pv.plan ? pv : null; } catch (e) { S.preview = null; } // Plan for tomorrow
    try { await runCleanup29(); } catch (e) { /* retried next launch */ } // once: the 29 Nov 2026 test leaves no trace
    if (dwellRes && dwellRes.changed) { dwellToPlan(); toast(dwellToastText(dwellRes)); }
    try { S.lunch = LunchBreak.forDay(await WPStore.get('meta', 'lunchBreak'), lunchDayKey()); } catch (e) { S.lunch = LunchBreak.fresh(lunchDayKey()); }
  }

  // One-time, guarded clean-up of the 29 Nov 2026 test (DayLog.cleanup29Plan decides, keyed by its ids; a step whose id is absent is
  // skipped). What it did is printed to the console and kept in meta (DayLog.C29.flag). An IndexedDB error leaves the flag unset.
  async function runCleanup29() {
    const C = DL.C29;
    if (await WPStore.get('meta', C.flag)) return null;
    let proofExists = false;
    try { proofExists = !!(await Proof.getProof(C.proofId)); } catch (e) { if (Proof.open && typeof indexedDB !== 'undefined') return null; }
    const plan = curPlan();
    // the jobs the active plan holds: every action on its stops (ctx.jobs also carries other jobs only for context)
    const planJobIds = S.plan && plan ? [...new Set(plan.stops.flatMap((s) => (s.actions || []).concat(s.leftOpen || []).map((a) => a.jobId)).filter(Boolean))] : null;
    const r = DL.cleanup29Plan({ jobs: S.jobs, loose: S.loose, days: S.days, planJobIds, proofExists, baseId });
    if (r.voidProof) await Proof.voidAndPurge(C.proofId, new Date().toISOString());
    if (r.removeLoose) await setLoose(S.loose.filter((x) => x.id !== C.looseId));
    if (r.cancelJob) {
      const j = S.jobs.find((x) => x.id === r.cancelJob);
      j.status = 'cancelled'; j.cancelledAt = new Date().toISOString(); // no OnBoard.addForCancel: its blank item does not go into With you
      await saveJob(j);
    }
    if (r.deleteDay) { delete S.days[C.day]; await WPStore.remove('daylogs', C.day); }
    if (r.clearPlan) { S.plan = null; S.loc.origin = null; await WPStore.remove('plan', 'current'); }
    r.log.forEach((l) => console.log('[waypoint] 29 Nov clean-up: ' + l));
    await WPStore.set('meta', C.flag, { ranAt: new Date().toISOString(), log: r.log, dayKept: r.dayKept });
    return r;
  }

  // ---------- closed windows: {days:[1..7] (ISO, Mon=1), from, to} ----------
  const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];
  function normalizeWindows(p) { // legacy entries (no days) -> every day. Returns true if anything changed.
    let changed = false;
    p.closedWindows = (p.closedWindows || []).map((w) => {
      if (Array.isArray(w.days)) return w;
      changed = true;
      return { days: ALL_DAYS.slice(), from: w.from, to: w.to };
    });
    return changed;
  }

  // One-time dwell migration (Geo.migrateDwell): supplier places 10 min, customer factories 30, the new-place defaults, ETA padding 10.
  // Guarded by the flag meta/migrations.dwell2026_11_23. force = an Import of data that predates the flag: runs on what was imported.
  // Returns null when it did not run, else {suppliers, customers, changed}.
  async function runDwellMigration(force) {
    const rec = (await WPStore.get('meta', 'migrations')) || { done: [] };
    if (rec[Geo.DWELL_FLAG] && !force) return null;
    const res = Geo.migrateDwell({ places: Object.values(S.places), settings: { dwellDefaults: S.settings.dwellDefaults, etaPaddingMin: S.settings.etaPaddingMin }, migrations: {} });
    for (const p of res.state.places) if (S.places[p.id].dwellMin !== p.dwellMin) await savePlace(p);
    S.settings.dwellDefaults = res.state.settings.dwellDefaults;
    S.settings.etaPaddingMin = res.state.settings.etaPaddingMin;
    await saveSettings();
    rec[Geo.DWELL_FLAG] = true;
    await WPStore.set('meta', 'migrations', rec);
    return res;
  }
  // One-time pin migration (Geo.migratePins): every saved place of type "office" gets pinned = true, nothing else. Flag meta/migrations.pinOffice2026_11_24.
  async function runPinMigration(force) {
    const rec = (await WPStore.get('meta', 'migrations')) || { done: [] };
    if (rec[Geo.PIN_FLAG] && !force) return null;
    const res = Geo.migratePins({ places: Object.values(S.places), migrations: {} });
    for (const p of res.state.places) if (!!S.places[p.id].pinned !== !!p.pinned) { S.places[p.id].pinned = true; await savePlace(S.places[p.id]); }
    const rec2 = (await WPStore.get('meta', 'migrations')) || { done: [] }; // read again: the dwell migration may have just written it
    rec2[Geo.PIN_FLAG] = true;
    await WPStore.set('meta', 'migrations', rec2);
    return res;
  }
  // One-time (2026-11-24): every existing device moves to the Routing API (Matrix Routing's monthly allowance is used up), and
  // the Bahasa Malaysia template becomes the owner's own wording if it is still exactly the old default (an edited one stays).
  const TT_FLAG = 'ttRouting2026_11_24';
  const PLACES_FLAG = 'placesMonth2026_11_24';
  async function runTomTomMigration() {
    const rec = (await WPStore.get('meta', 'migrations')) || { done: [] };
    let changed = false;
    if (!rec[TT_FLAG]) { S.settings.ttService = 'routing'; rec[TT_FLAG] = true; changed = true; }
    if (!rec[Messages.TEMPLATE_FLAG]) { S.settings.templates = Messages.migrateTemplates(S.settings.templates).templates; rec[Messages.TEMPLATE_FLAG] = true; changed = true; }
    if (!changed) return;
    await saveSettings();
    await WPStore.set('meta', 'migrations', rec);
  }
  // One-time (2026-11-25, flag meta/migrations.autoReach80_2026_11_25): the Auto-Reached distance is set to 80 m on every device that
  // already has the app (it behaved like 150 m before). A distance changed later in Settings is never touched again.
  // One-time (2026-12-08, item 62, flag meta/migrations.autoReach150_2026_12_08): a distance still at the old default 80 m becomes
  // 150 m (the new still-for-30-s rule makes 150 m safe); any other distance he set is left alone.
  async function runAutoReachMigration() {
    const rec = (await WPStore.get('meta', 'migrations')) || { done: [] };
    if (!rec[Reached.RADIUS_FLAG]) {
      S.settings.autoReachM = Reached.RADIUS_M;
      await saveSettings();
      rec[Reached.RADIUS_FLAG] = true;
      await WPStore.set('meta', 'migrations', rec);
    }
    if (rec[Reached.RADIUS_FLAG_150]) return;
    if (Reached.radiusOf(S.settings.autoReachM) === 80) { S.settings.autoReachM = 150; await saveSettings(); }
    rec[Reached.RADIUS_FLAG_150] = true;
    await WPStore.set('meta', 'migrations', rec);
  }
  // One-time (2026-11-26, flag meta/migrations.fuelStationsClean2026_11_26): the station memory (the app's own cache, never the
  // Places tab) loses the shops saved as stations ("ZUS Coffee - Caltex Pajam") and keeps one of two duplicate entries (40 m, or 150 m with the same name)
  // (Fuel.cleanStations). Only meta/fuelStations is written: a fuel stop in today's route (plan ctx.places) and the day history are untouched.
  async function runFuelStationsClean() {
    const r = await Fuel.cleanStationsOnce(WPStore, fuelBrand());
    if (r) S.fuelStations = r.list;
    const r2 = await Fuel.cleanStationsOnceList(WPStore, fuelBrand()); // 21 Dec: offices / workshops out, every entry marked against Caltex's own list
    if (r2) S.fuelStations = r2.list;
  }
  const dwellToastText = (r) => 'Updated: ' + r.suppliers + ' supplier places to 10 min, ' + r.customers + ' customer places to 30 min, ETA padding to 10 min';
  // An active plan: the stops not done take the new place dwell; the next re-time (existing path) moves the times. The order is kept.
  function dwellToPlan() {
    const plan = curPlan();
    if (!plan || !plan.model || !plan.model.dwellSec) return;
    plan.stops.forEach((s) => {
      const pl = S.places[s.placeId];
      if (!pl || s.fuel || s.status === 'done' || plan.model.dwellSec[s.placeId] == null) return;
      const placeDwell = Number(pl.dwellMin) * 60;
      let errand = null, hasOther = false;
      (s.actions || []).forEach((a) => {
        if (a.kind !== 'errand') { hasOther = true; return; }
        const j = S.jobs.find((x) => x.id === a.jobId);
        if (j && j.dwellMin != null && j.dwellMin !== '') errand = Math.max(errand || 0, Number(j.dwellMin));
      });
      plan.model.dwellSec[s.placeId] = errand != null ? (hasOther ? Math.max(placeDwell, errand * 60) : errand * 60) : placeDwell;
    });
  }

  // One-off seed migrations, recorded in storage (meta/migrations) so each runs once.
  const SEED_JEMARAMAS = 'seed-jemaramas-lunch-2026-11';
  async function runMigrations() {
    for (const p of Object.values(S.places)) if (normalizeWindows(p)) await savePlace(p);
    const rec = (await WPStore.get('meta', 'migrations')) || { done: [] };
    if (rec.done.includes(SEED_JEMARAMAS)) return;
    const p = Object.values(S.places).find((x) => /^Jemaramas Jaya/i.test(x.name || ''));
    if (!p) return; // not saved yet: stays pending until the place exists
    if (!(p.closedWindows || []).length) {
      p.closedWindows = [{ days: [1, 2, 3, 4], from: '12:30', to: '13:30' }, { days: [5], from: '13:00', to: '14:30' }];
      await savePlace(p);
    }
    rec.done.push(SEED_JEMARAMAS);
    await WPStore.set('meta', 'migrations', rec);
  }

  const placeCtx = () => ({ uid, dwellDefaults: S.settings.dwellDefaults, DEFAULT_DWELL });
  function newPlace(o) { return Geo.makePlace(o, placeCtx()); }

  // ---------- banner / toast ----------
  let toastTimer = null;
  function toast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3000); // every plain toast closes after 3 s (Undo's toast: 8 s)
  }
  // opts.autoCloseMs (only the PLAN's "Travel times: …" info banners use it): the banner closes itself that long after its latest
  // text change (a repaint with the same text keeps the timer). Any other banner, OK, or banner(null) cancels the timer.
  let bannerAuto = null; // {timer, text}
  function banner(msg, kind, action, opts) {
    const b = document.getElementById('banner');
    const auto = opts && opts.autoCloseMs > 0 ? opts.autoCloseMs : 0;
    const same = !!(auto && msg && bannerAuto && !b.hidden && bannerAuto.text === msg);
    if (!same && bannerAuto) { clearTimeout(bannerAuto.timer); bannerAuto = null; }
    if (!msg) { b.hidden = true; b.textContent = ''; return; }
    if (auto && !same) {
      const timer = setTimeout(() => { if (bannerAuto && bannerAuto.timer === timer) banner(null); }, auto);
      bannerAuto = { timer, text: msg };
    }
    b.className = 'banner' + (kind ? ' ' + kind : '');
    const text = action ? h('button', { class: 'banner-link', onclick: () => { banner(null); action(); } }, msg) : h('span', null, msg);
    b.replaceChildren(text, kind === 'busy' ? null : h('button', { onclick: () => { banner(null); if (opts && opts.onOk) opts.onOk(); } }, 'OK')); // opts.onOk: the notification line's OK
    b.hidden = false;
  }

  // ---------- sheets ----------
  function openSheet(title, onClose, opts) { // opts.stay: a tap outside does not close it
    const body = h('div');
    const sheet = h('div', { class: 'sheet', role: 'dialog' }, h('h3', null, title), body);
    const back = h('div', { class: 'backdrop', onclick: (e) => { if (e.target === back && !(opts && opts.stay)) close(); } }, sheet);
    document.body.append(back);
    function close() { back.remove(); if (onClose) onClose(); }
    return { body, close, sheet, back };
  }

  // ---------- Google calls counter ----------
  // One record (settings.usage.places) holds today AND this month, bumped through Budget like every TomTom request.
  function bumpPlacesCalls() {
    S.settings.usage = Budget.countPlaces(S.settings.usage, Date.now());
    saveSettings();
  }
  const placesCallsToday = () => Budget.placesCount(S.settings.usage, Date.now()).today;
  // One-time (flag meta/migrations.placesMonth2026_11_24): today used to come from the old settings.placesCallsToday and
  // this month from usage.places; raise this month to today where it is lower (never lowers), then drop the old counter.
  async function runPlacesRepair() {
    const rec = (await WPStore.get('meta', 'migrations')) || { done: [] };
    if (rec[PLACES_FLAG]) return;
    const r = Budget.repairPlacesMonth(S.settings.usage, S.settings.placesCallsToday, Date.now());
    S.settings.usage = r.usage;
    delete S.settings.placesCallsToday;
    await saveSettings();
    rec[PLACES_FLAG] = true;
    await WPStore.set('meta', 'migrations', rec);
  }

  // ---------- TOMTOM (rules: budget.js; travel times: traveltimes.js) ----------
  // Every TomTom response is counted per day and per UTC month (settings.usage: routing / matrix; Places in the same record).
  // From 90% of the monthly Routing allowance the automatic live re-times (visible, the 10-minute tick) and the after-stop
  // look-ahead pause for the rest of the month. A 401 / 403 / 429 (after retries) / 5xx / unreachable answer sets S.tt.down:
  // ONE notice on the Plan and Route tabs; PLAN uses estimated times; the next successful call clears it.
  const TT = TravelTimes;
  const ttAllowance = () => Budget.allowanceOf(S.settings.ttAllowance);
  const ttGuard = () => Budget.guardHit(S.settings.usage, Date.now(), ttAllowance());
  const ttService = () => (S.settings.ttService === 'matrix' ? 'matrix' : 'routing');
  function ttRepaint() { if ((S.tab === 'route' || S.tab === 'plan') && !S.busy && !document.querySelector('.backdrop')) render(); }
  Providers.setTomTomHook({
    count(kind, n) {
      const wasGuard = ttGuard();
      S.settings.usage = Budget.bump(S.settings.usage, kind === 'matrix' ? 'matrix' : 'routing', Date.now(), n);
      saveSettings();
      if (!wasGuard && ttGuard()) ttRepaint();
    },
    ok() {
      // a request went through: the plan made without TomTom no longer counts as out (estimatedOrder stays: the #estHeader chip)
      let changed = false;
      if (S.plan && S.plan.provider && S.plan.provider.refused) { S.plan.provider.refused = false; changed = true; savePlan(); }
      if (S.tt.down) { S.tt.down = false; changed = true; }
      if (changed) ttRepaint();
    },
    down(status) { S.tt.status = status != null ? status : null; if (!S.tt.down) { S.tt.down = true; ttRepaint(); } },
    bad() { S.tt.noRoute++; }, // a 400 (no route for that leg): that pair uses an estimate; the plan says so in the one notice
  });
  // TomTom counts as out while the last call failed, or while the current plan was made on estimates because TomTom refused
  const ttOut = () => S.tt.down || !!(S.plan && S.plan.provider && S.plan.provider.refused && S.plan.provider.estimatedOrder);
  function ttNotice() { // the ONE TomTom notice (down wins over the guard); the guard one only on the Route tab
    const pv = S.plan && S.plan.provider;
    const finished = !!(S.plan && !hasPendingStop(curPlan())); // a plan with no open stop: no down notice
    if (ttOut() && !finished) return h('div', { class: 'tt-notice down', id: 'ttNotice', role: 'status' }, Budget.downNotice(S.tt.down ? S.tt.status : pv && pv.downStatus));
    if (pv && pv.noRoute) return h('div', { class: 'tt-notice down', id: 'ttNotice', role: 'status' }, Budget.NO_ROUTE_MSG);
    if (S.tab === 'route' && ttGuard()) return h('div', { class: 'tt-notice', id: 'ttNotice', role: 'status' }, Budget.GUARD_MSG);
    return null;
  }
  // Is a live re-time (one TomTom request) allowed for this trigger now? Moves the throttle when it is.
  function liveDue(trigger) {
    const d = Budget.retimeDecision({ lastAt: S.tt.lastLiveAt }, { type: trigger, at: Date.now(), visible: document.visibilityState === 'visible', pending: hasPendingStop(curPlan()), guard: ttGuard() });
    if (d.call) S.tt.lastLiveAt = d.state.lastAt;
    return d.call;
  }
  // one leg from the chosen TomTom service -> {seconds, metres, typicalSeconds}; onCount(n) = every HTTP attempt (Routing)
  // o.shape (item 76): ask for the road too (PLAN's check of the chosen order, and the fuel search); a road between two saved
  // places (a.pid, b.pid) is kept in roadMem until the app closes, for the next fuel search
  const roadMem = Fuel.roadStore();
  function keepRoad(a, b, o, p) { // the answer's road, kept when it was asked for and both ends are saved places
    if (o && o.shape) p.then((r) => { if (r && r.shape && a && b && a.pid != null && b.pid != null) roadMem.put(a.pid, b.pid, r.shape); }, () => {});
    return p;
  }
  function ttLeg(a, b, departMs, onCount, o) {
    return ttService() === 'matrix' ? Providers.matrixLeg(a, b, departMs, S.settings.tomtomKey) : keepRoad(a, b, o, Providers.routeLeg(a, b, departMs, S.settings.tomtomKey, onCount, o));
  }
  // ONE PLAN's TomTom requests, from the PLAN tap to the end of the Route tab's first re-time (TT.planSession): the banner
  // number is every request it sent (a 429's retry included, as the Usage counter counts it), an identical request is
  // answered from memory, a learned sample is kept once per pair.
  // S.tt.recent: an answer another PLAN fetched 10 min ago or less, for a departure within 10 min, is reused (memory only).
  const planFetch = (sess) => TT.sessionFetch(sess, ttLeg, Providers.legKey, null, S.tt.recent);
  const TT_BANNER_MS = 3000; // the PLAN's "Travel times: …" banner closes itself 3 s after its latest text change
  function planBannerShow() { // (re)paint the PLAN banner with the session's count, only while it is still the one shown
    const pb = S.planBanner;
    if (!pb) return;
    const b = document.getElementById('banner'), text = TT.bannerText(pb.sess.requests, pb.live, pb.checked);
    if (pb.text != null && (!b || b.hidden || (b.firstChild && b.firstChild.textContent) !== pb.text)) return; // replaced or closed
    pb.text = text;
    banner(text, 'info', null, { autoCloseMs: TT_BANNER_MS });
  }
  // The learned travel times (meta:travelMemory, in Export / Import). A point within 150 m of a saved place IS that place.
  const saveMemory = () => WPStore.set('meta', 'travelMemory', S.mem).catch(() => {});
  function nodeOf(key, p, pid) {
    const id = pid != null && S.places[pid] ? pid : TT.snap(p, Object.values(S.places));
    return { key, pid: id, lat: p.lat, lng: p.lng };
  }
  // a delivery never goes before its own (pending) pickup: those reversed pairs are never fetched (stop keys: a second visit
  // to the First stop's place is its own key)
  const linksOf = (jobs, places) => Solver.linksOf(Solver.buildStops(jobs, places || S.places));

  // ---------- First stop / second visit (solver.js) ----------
  // A stop key '<placeId>#2' is a second visit to that saved place: same coordinates, its own card. Its place sits in
  // ctx.places under that key (a copy of the saved place), so every "S.places[id] || ctx.places[id]" lookup finds it.
  const baseId = (id) => Solver.baseId(id);
  function addVisitPlaces(places, stopIds) {
    (stopIds || []).forEach((k) => { const b = baseId(k); if (b !== k && places[b] && !places[k]) places[k] = Object.assign({}, places[b], { id: k }); });
    return places;
  }
  // The jobs the solver gets on a running day (copies; S.jobs untouched): a First stop already made or skipped has no further
  // effect (its job's flag is dropped), and a delivery that sits in a pending second visit keeps that visit (visit2).
  function planJobs(jobs, plan) {
    if (!plan) return jobs;
    const spent = new Set(), v2 = {};
    plan.stops.forEach((s) => {
      if (s.first && s.status) (s.actions || []).forEach((a) => spent.add(a.jobId));
      // a pending second visit whose first visit is done or skipped keeps its '#2' key (any action: a pickup or errand moved there by
      // an After rule too, item 42); while the first visit is still open the solver splits the place again by itself
      if (!s.status && s.visitOf && !plan.stops.some((x) => !x.status && x.placeId === s.visitOf)) (s.actions || []).forEach((a) => { v2[a.jobId] = s.visitOf; });
    });
    return jobs.map((j) => {
      const drop = j.firstStop && spent.has(j.id);
      if (!drop && !v2[j.id]) return j;
      const c = Object.assign({}, j);
      if (drop) delete c.firstStop;
      if (v2[j.id]) c.visit2 = v2[j.id];
      return c;
    });
  }
  let curEst = { stops: new Set(), end: false }; // which ETAs on the Route tab carry "est." (set by renderRoute)
  const estMark = (on) => (on ? ' est.' : '');

  // ---------- place picker (single autocomplete box) ----------
  const searchDup = (r) => Object.values(S.places).find((p) => Math.abs(p.lat - r.lat) < 1e-4 && Math.abs(p.lng - r.lng) < 1e-4);
  // A NEW place from Google search is saved with the type the driver taps (askPlaceType); its stop time is that type's
  // default (newPlace), and MSG follows the type as everywhere. A place already saved is returned as it is.
  async function savePlaceFromSearch(r, type) {
    const dup = searchDup(r);
    if (dup) return dup;
    const p = newPlace({ name: r.name, address: r.address, lat: r.lat, lng: r.lng, type });
    await savePlace(p);
    return p;
  }
  // One sheet titled with the place name, one button per place type of the place form (TYPES, Messages.typeLabel), nothing
  // preselected. A tap -> onType(type); dismissing (backdrop / Cancel) calls nothing, so nothing is saved.
  const capFirst = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);
  function askPlaceType(name, onType) {
    let picked = false;
    const sh = openSheet(name || 'New place');
    sh.sheet.id = 'placeTypeSheet';
    sh.body.append(h('div', { class: 'muted' }, 'What kind of place is this?'),
      h('div', { class: 'type-btns' }, TYPES.map((t) => h('button', { type: 'button', class: 'type-btn', 'data-type': t,
        onclick: () => { if (picked) return; picked = true; sh.close(); onType(t); } }, capFirst(Messages.typeLabel(t))))),
      h('button', { type: 'button', class: 'type-cancel', style: 'margin-top:8px', onclick: sh.close }, 'Cancel'));
  }

  function openPlacePicker(onPick, title, extras) {
    // Single autocomplete box: saved places filter instantly; Google is searched automatically
    // (800 ms debounce) only when the query is >= 3 chars and nothing saved matches; Enter searches at once.
    let timer = null, token = 0, closed = false, busy = false, sh = null;
    let g = { state: 'idle', results: [], error: '' };
    const vv = window.visualViewport;
    const fit = () => {
      if (!vv || !sh) return; // size the sheet to what the on-screen keyboard leaves visible
      const b = sh.back.style;
      b.inset = 'auto'; b.top = vv.offsetTop + 'px'; b.left = vv.offsetLeft + 'px';
      b.width = vv.width + 'px'; b.height = vv.height + 'px';
    };
    function cleanup() {
      closed = true; token++; clearTimeout(timer);
      if (vv) { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); }
    }
    sh = openSheet(title || 'Pick a place', cleanup);
    sh.sheet.classList.add('picker');
    sh.body.className = 'picker-body';
    if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); fit(); }

    const input = h('input', { type: 'search', placeholder: 'Type a place name…', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search' });
    const status = h('div', { class: 'muted picker-status', role: 'status' });
    const list = h('div', { class: 'picker-list' });
    // pinned places first (name order, also while typing), then the normal matches without repeating a pinned place
    const localMatches = (q) => Geo.pickerOrder(Object.values(S.places), q);
    const textMatches = (q) => { // how many saved places match the text itself (a pinned place that does not match does not count)
      const ql = q.toLowerCase();
      return Object.values(S.places).filter((p) => !ql || (p.name + ' ' + p.address).toLowerCase().includes(ql)).length;
    };
    const choose = (p) => { sh.close(); onPick(p); };
    const row = (name, sub, fn, pinned) => h('button', { class: 'pick-row' + (pinned ? ' pinned' : ''), onclick: fn },
      h('span', { class: 'title' }, pinned ? h('span', { class: 'pin-glyph', 'aria-label': 'Pinned', title: 'Pinned' }, '📌') : null, pinned ? ' ' : null, name), h('span', { class: 'muted' }, sub || ''));

    function paint() {
      const q0 = input.value.trim();
      // optional fixed rows (e.g. "Use my location" for the start chip) shown while the box is empty
      const kids = (extras && !q0 ? extras.map((x) => row(x.label, '', () => { sh.close(); x.fn(); })) : [])
        .concat(localMatches(q0).map((p) => row(p.name, Messages.typeLabel(p.type) + (p.address ? ' · ' + p.address : ''), () => choose(p), !!p.pinned)));
      if (g.state === 'done' && g.results.length) {
        kids.push(h('div', { class: 'divider' }, 'Google'));
        g.results.forEach((r) => kids.push(row(r.name, r.address, () => {
          if (busy) return;
          const dup = searchDup(r);
          if (dup) { choose(dup); return; } // already saved: not asked again, not changed
          sh.close(); // then ask the type; dismissing saves nothing and onPick is never called (the field stays empty)
          askPlaceType(r.name, async (t) => {
            if (busy) return;
            busy = true;
            try { onPick(await savePlaceFromSearch(r, t)); } finally { busy = false; }
          });
        })));
      }
      list.replaceChildren(...kids);
      status.className = 'muted picker-status' + (g.state === 'error' ? ' error' : '');
      status.textContent = g.state === 'searching' ? 'Searching Google…' : g.state === 'error' ? g.error : (g.state === 'done' && !g.results.length) ? 'No results' : '';
    }

    function googleSearch(q) {
      clearTimeout(timer);
      const mine = ++token;
      if (!S.settings.googleKey) { g = { state: 'error', results: [], error: 'Google Places key missing — add it in Settings.' }; paint(); return; }
      g = { state: 'searching', results: [], error: '' };
      paint();
      const current = () => !closed && mine === token && input.value.trim() === q; // ignore stale responses
      Providers.searchGoogle(q, S.settings.googleKey, bumpPlacesCalls).then((res) => {
        if (!current()) return;
        g = { state: 'done', results: res, error: '' }; paint();
      }).catch((e) => {
        if (!current()) return;
        g = { state: 'error', results: [], error: e.message }; paint();
      });
    }

    input.addEventListener('input', () => {
      clearTimeout(timer); token++;
      g = { state: 'idle', results: [], error: '' };
      paint();
      const q = input.value.trim();
      if (q.length >= 3 && !textMatches(q)) timer = setTimeout(() => googleSearch(q), 800);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const q = input.value.trim();
      if (q) googleSearch(q);
    });

    // pinned outside the scrolling list, just above Cancel: always visible (zero results, failed search, offline...)
    const manual = h('button', { class: 'pick-row manual', id: 'addManual', onclick: () => { const q = input.value.trim(); sh.close(); openManualPlace(q, (p) => onPick(p)); } },
      h('span', { class: 'title' }, "Can't find it? Add manually"));
    sh.body.append(input, status, list, manual, h('button', { style: 'margin-top:8px', onclick: sh.close }, 'Cancel'));
    paint();
    setTimeout(() => input.focus(), 50);
  }

  // ---------- manual place entry (no Google Places, no routing: a fix or pasted coordinates only) ----------
  const FIX_MSG = {
    denied: 'Location permission is off for this app. Paste the coordinates below instead.',
    timeout: "Couldn't get a location in time. Try again, or paste the coordinates below.",
    unavailable: "Couldn't get a location. Try again, or paste the coordinates below.",
  };
  const fmtLL = (lat, lng) => Number(lat).toFixed(5) + ', ' + Number(lng).toFixed(5);

  function openManualPlace(prefill, onSaved) {
    const sh = openSheet('Add place manually');
    let loc = null; // {lat, lng, accuracy|null}
    const name = h('input', { id: 'manualName', value: prefill || '', placeholder: 'Place name', autocomplete: 'off' });
    const addr = h('input', { id: 'manualAddr', placeholder: 'Optional - shown only, never looked up', autocomplete: 'off' });
    const type = h('select', { id: 'manualType', onchange: () => { salBox.hidden = type.value === 'supplier'; } }, TYPES.map((t) => h('option', { value: t, selected: t === 'other' }, Messages.typeLabel(t))));
    const sal = h('select', { id: 'manualSal' }, ['Encik', 'Puan', 'Cik'].map((t) => h('option', { value: t }, t)));
    const lang = h('select', { id: 'manualLang' }, [['default', 'Default (' + S.settings.defaultLang + ')'], ['ms', 'Bahasa Malaysia'], ['en', 'English']].map(([val, lab]) => h('option', { value: val }, lab)));
    const salBox = h('div', null, h('label', { class: 'field' }, 'Salutation'), sal, h('label', { class: 'field' }, 'Message language'), lang);
    const locStatus = h('div', { class: 'muted', id: 'manualLocStatus', role: 'status' });
    const check = h('a', { class: 'btn small', id: 'manualCheck', target: '_blank', rel: 'noopener', hidden: true }, 'Check in Google Maps');
    const nowBtn = h('button', { id: 'manualNow', type: 'button' }, 'Use where I am now');
    const pin = h('input', { type: 'checkbox', id: 'manualPin', style: 'width:auto;min-height:0' });
    const paste = h('input', { id: 'manualPaste', placeholder: '3.1234, 101.5678  or a Google Maps link', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });

    function setLoc(l, msg, isError) {
      loc = l;
      locStatus.className = 'muted' + (isError ? ' error-text' : '');
      locStatus.textContent = msg || '';
      check.hidden = !l;
      if (l) check.href = Geo.mapsCheckUrl(l.lat, l.lng);
    }
    nowBtn.onclick = async () => {
      nowBtn.disabled = true; locStatus.className = 'muted'; locStatus.textContent = 'Getting your location…';
      const f = await Geo.getFix(navigator.geolocation);
      nowBtn.disabled = false;
      if (!f.ok) { setLoc(loc, FIX_MSG[f.code] || FIX_MSG.unavailable, true); return; } // the paste field stays usable
      paste.value = '';
      const acc = Math.round(f.accuracy);
      const poor = !(f.accuracy <= Geo.GOOD_ACCURACY_M);
      setLoc({ lat: f.lat, lng: f.lng, accuracy: f.accuracy }, 'Got it, accurate to about ' + acc + ' m' + (poor ? ' - that is not very accurate. Try again, or save it anyway.' : ''));
      nowBtn.textContent = poor ? 'Try again' : 'Use where I am now';
    };
    paste.addEventListener('input', () => {
      const t = paste.value.trim();
      if (!t) return;
      nowBtn.textContent = 'Use where I am now';
      const r = Geo.parseCoords(t);
      if (r.ok) setLoc({ lat: r.lat, lng: r.lng, accuracy: null }, 'Location: ' + fmtLL(r.lat, r.lng) + (r.outsideMalaysia ? ' (outside Malaysia)' : ''));
      else setLoc(null, r.error, true);
    });
    async function save() {
      if (!name.value.trim()) { toast('Name is required'); return; }
      if (!loc || !Geo.inRange(loc.lat, loc.lng)) { toast('Set the location first: use where you are now, or paste coordinates.'); return; }
      if (Geo.outsideMalaysia(loc.lat, loc.lng) && !confirm('This is outside Malaysia. Save anyway?')) return;
      const p = Geo.manualPlace({ name: name.value, address: addr.value, type: type.value, salutation: sal.value, lang: lang.value, lat: loc.lat, lng: loc.lng, accuracy: loc.accuracy }, placeCtx());
      if (pin.checked) p.pinned = true;
      await savePlace(p);
      sh.close();
      toast('Saved ' + p.name);
      if (onSaved) onSaved(p);
    }
    salBox.hidden = type.value === 'supplier';
    sh.body.append(
      h('label', { class: 'field' }, 'Name'), name,
      h('label', { class: 'field' }, 'Type'), type, salBox,
      h('label', { class: 'field' }, 'Location'),
      h('div', { class: 'row' }, h('div', { class: 'grow' }, nowBtn)),
      h('label', { class: 'field' }, 'or paste coordinates / a Google Maps link'), paste,
      locStatus, h('div', { class: 'row', style: 'margin-top:6px' }, check),
      h('label', { class: 'field' }, 'Address / landmark note'), addr,
      h('label', { class: 'check-row' }, pin, ' Pin to top of search'),
      h('div', { class: 'sticky-actions' }, h('button', { onclick: sh.close }, 'Cancel'), h('button', { class: 'primary', id: 'manualSave', onclick: save }, 'Save place')));
    setTimeout(() => { if (!name.value) name.focus(); }, 50);
  }

  // ---------- job helpers ----------
  const pName = (id) => (S.places[id] ? S.places[id].name : (S.plan && S.plan.ctx.places[id]) ? S.plan.ctx.places[id].name : '(deleted place)');
  const openStops = new Set(); // place ids of expanded Route cards (in memory only, not persisted)
  // DISPLAY-only: drop a trailing company suffix (Sdn Bhd / Sdn. Bhd. / S/B / Bhd, any case, dots optional). Stored names are untouched.
  const SUFFIX_RE = /[\s,]+(?:sdn\.?\s*bhd\.?|s\/b\.?|bhd\.?)\s*$/i;
  const dName = (n) => { const s = String(n == null ? '' : n); const t = s.replace(SUFFIX_RE, '').trim(); return t || s; };
  function jobTitle(j) {
    if (j.errandPlaceId) return h('span', null, 'Errand @ ', pName(j.errandPlaceId), ' (', j.dwellMin != null ? j.dwellMin : S.places[j.errandPlaceId] ? S.places[j.errandPlaceId].dwellMin : 10, ' min)');
    const pk = (j.pickups || []).map((p) => (p.done ? '✓ ' : '') + pName(p.placeId) + (p.item ? ' (' + si(p.item) + ')' : ''));
    const left = pk.length ? pk.join(' + ') : 'In hand' + (j.inHandItem ? ' (' + si(j.inHandItem) + ')' : '');
    return h('span', null, left, ' → ', j.deliveryPlaceId ? pName(j.deliveryPlaceId) : 'collect only');
  }
  const pendingJobs = () => S.jobs.filter((j) => !j.status || j.status === 'pending');
  const urgentSorted = () => pendingJobs().filter((j) => j.urgent).sort((a, b) => (a.urgentRank || 0) - (b.urgentRank || 0));

  // Toggle urgent from the card: on = next rank (max + 1); off = clear and renumber the rest 1..n. Persisted.
  async function setUrgent(j, on) {
    if (on) {
      const max = Math.max(0, ...S.jobs.filter((x) => x !== j && x.urgent && x.status !== 'done').map((x) => x.urgentRank || 0));
      j.urgent = true; j.urgentRank = max + 1;
      await saveJob(j);
    } else {
      j.urgent = false; j.urgentRank = 0;
      const rest = S.jobs.filter((x) => x.urgent && x.status !== 'done').sort((a, b) => (a.urgentRank || 0) - (b.urgentRank || 0));
      rest.forEach((x, i) => { x.urgentRank = i + 1; });
      await Promise.all([j].concat(rest).map(saveJob));
    }
    render();
  }

  async function moveUrgent(j, dir) {
    const list = urgentSorted();
    list.forEach((x, i) => { x.urgentRank = i + 1; });
    const i = list.indexOf(j), k = i + dir;
    if (k < 0 || k >= list.length) return;
    const t = list[i].urgentRank; list[i].urgentRank = list[k].urgentRank; list[k].urgentRank = t;
    await Promise.all(list.map(saveJob));
    render();
  }

  // ---------- ITEMS WITH YOU (the rules live in onboard.js) ----------
  // A slim bar on the Plan and Route tabs: "With you: N item(s)", tap to expand. A collect-only job marked DONE leaves a LOOSE
  // item (not a job, never counted as one, not cleared by End day) with two buttons: Dropped off (Undo) and Deliver to… (opens the
  // add-job form in in-hand mode; saving it converts the loose item into that job). Items of a pending delivery job show "→ destination".
  const placeNameOf = (id) => dName(pName(id));
  const boardState = () => ({ jobs: S.jobs, loose: S.loose, nameOf: placeNameOf });
  const onBoardNow = () => OnBoard.onBoard(boardState(), Date.now());
  async function setLoose(next) { // keep S.loose and the stored collection in step (changed items written, removed ones deleted)
    const before = S.loose;
    S.loose = next;
    for (const it of next) { const old = before.find((x) => x.id === it.id); if (!old || JSON.stringify(old) !== JSON.stringify(it)) await WPStore.set('loose', it.id, it); }
    for (const old of before) if (!next.some((x) => x.id === old.id)) await WPStore.remove('loose', old.id);
    nwSoon(); // Took back / Dropped off change what a Notion row should say
  }
  let boardOpen = false;
  // after a job was edited on a day that has a plan: the route is NOT re-planned by itself; this line stays until the next PLAN
  const JOBS_CHANGED_TEXT = 'Jobs changed - tap PLAN to update the route';
  // the After rules the last PLAN could not keep (Solver afterRules): the red banner, one line per impossible rule, until the next PLAN
  const afterBanner = () => (S.plan && (S.plan.afterConflicts || []).length && !routeClosed()
    ? h('div', { class: 'violations after-banner', id: 'afterBanner', role: 'alert' }, S.plan.afterConflicts.map((t) => h('div', null, t))) : null);
  const jobsChangedNote = () => (S.plan && S.plan.jobsChanged ? h('div', { class: 'jobs-changed', id: 'jobsChangedNote', role: 'status' }, JOBS_CHANGED_TEXT) : null);
  // the groups of the list (OnBoard.groupBoard): closed = today's day closed with nothing planned since; plan = today's plan
  function boardCtx() {
    const now = Date.now(), today = DL.dateKey(now);
    if (OnBoard.closedRouteCard(S.days[today])) return { mode: 'closed', jobs: S.jobs };
    const cur = curPlan();
    if (cur && planDayKey() === today) return { mode: 'plan', plan: cur, jobs: S.jobs };
    return { mode: 'none', jobs: S.jobs };
  }
  // "Took back an item": the items of deliveries marked done on today's open day (OnBoard.takeBackCandidates)
  const todayRec = () => S.days[DL.dateKey(Date.now())] || null;
  const takeBackCands = () => OnBoard.takeBackCandidates({ jobs: S.jobs, loose: S.loose }, { day: todayRec(), nameOf: placeNameOf, dateKey: DL.dateKey });
  function onBoardBar() {
    const items = onBoardNow();
    const cands = takeBackCands();
    if (!items.length && !cands.length) return null;
    const list = () => [].concat(...OnBoard.groupBoard(items, boardCtx()).map((g) => [h('div', { class: 'ob-group' }, g.title)].concat(g.items.map(boardRow))),
      cands.length ? [h('button', { class: 'ob-takeback', id: 'takeBackBtn', type: 'button', onclick: () => openTakeBackSheet() }, 'Took back an item')] : []);
    return h('div', { class: 'onboard', id: 'onBoardBar' },
      h('button', { class: 'ob-head', id: 'onBoardToggle', type: 'button', 'aria-expanded': String(boardOpen), onclick: () => { boardOpen = !boardOpen; render(); } },
        h('span', null, OnBoard.barLabel(items.length)), h('span', { class: 'ob-chev', 'aria-hidden': 'true' }, boardOpen ? '▴' : '▾')),
      boardOpen ? h('div', { class: 'ob-list', id: 'onBoardList' }, list()) : null);
  }
  // one tap on a row applies it: the item is with him again (a loose item, Just with me), a day event; the stop, plan, proof and
  // Signed DO are untouched, nothing is shared. Undo reverses it completely.
  function openTakeBackSheet() {
    const cands = takeBackCands();
    if (!cands.length) return;
    const sh = openSheet('Took back an item');
    sh.sheet.id = 'takeBackSheet';
    const places = [];
    cands.forEach((c) => { let g = places.find((x) => x.place === c.place); if (!g) { g = { place: c.place, list: [] }; places.push(g); } g.list.push(c); });
    sh.body.append(...[].concat(...places.map((g) => [h('div', { class: 'ob-group' }, g.place)].concat(g.list.map((c) =>
      h('button', { class: 'pick-row takeback-row', type: 'button', 'data-id': c.id, onclick: () => { sh.close(); applyTakeBack(c); } }, (si(c.item) || '(item)') + ' — ' + c.place + ' ' + Clock.hm(Date.parse(c.at))))))),
    h('button', { type: 'button', onclick: sh.close }, 'Back'));
  }
  async function applyTakeBack(c) {
    const now = Date.now();
    if (S.loose.some((x) => x.id === c.id)) return;
    await setLoose(OnBoard.takeBack(S.loose, c, now));
    try { const d = todayRec(); if (d) { DL.recordTakeBack(d, { nowIso: iso(now), jobId: c.jobId, item: c.item, place: c.place, looseId: c.id }); bgSaveDay(d); } } catch (e) { /* the item is with him either way */ }
    render();
    toastUndo('Took back: ' + (si(c.item) || '(item)'), () => undoTakeBackTap(c.id));
  }
  // item 48: a DONE with items crossed out on the proof sheet: each one taken back as applyTakeBack does it (one setLoose, one day
  // save, no toast). No candidate for a job (no day record): built from the job in takeBackCandidates' shape, so it is never lost.
  async function recordNotAccepted(jobIds) {
    try {
      const now = Date.now(), cands = takeBackCands(), d = todayRec();
      let loose = S.loose, changed = false, logged = false;
      for (const jid of jobIds) {
        let mine = cands.filter((c) => c.jobId === jid);
        if (!mine.length) mine = takeBackOfJob(jid, now);
        for (const c of mine) {
          if (loose.some((x) => x.id === c.id)) continue;
          loose = OnBoard.takeBack(loose, c, now); changed = true;
          if (d) { DL.recordTakeBack(d, { nowIso: iso(now), jobId: c.jobId, item: c.item, place: c.place, looseId: c.id }); logged = true; }
        }
      }
      if (changed) await setLoose(loose);
      if (logged) bgSaveDay(d);
    } catch (e) { /* never break DONE */ }
  }
  function takeBackOfJob(jid, now) {
    const j = S.jobs.find((x) => x.id === jid);
    if (!j || !j.deliveryPlaceId || j.errandPlaceId) return [];
    const base = { jobId: j.id, notes: j.notes || '', place: placeNameOf(j.deliveryPlaceId), placeId: j.deliveryPlaceId, at: j.doneAt || iso(now) };
    const one = (idx, item, from) => Object.assign({ id: OnBoard.takeBackId(j.id, idx), idx, item: item || '', from: from || '' }, base);
    const pk = j.pickups || [];
    return pk.length ? pk.map((p, k) => one(k, p.item, placeNameOf(p.placeId))) : [one('inhand', j.inHandItem)];
  }
  async function undoTakeBackTap(id) {
    await setLoose(OnBoard.undoTakeBack(S.loose, id));
    try { Object.values(S.days).forEach((d) => { if ((d.events || []).some((e) => e.type === 'takeback' && e.looseId === id)) { DL.removeTakeBack(d, id); bgSaveDay(d); } }); } catch (e) { /* ignore */ }
    render();
  }
  // the buttons a With you row has (a loose item: Dropped off, Deliver to…; an invoice or Signed DO line: Handed in). A tap on that item's Still with
  // me line in the day summary offers the same buttons, same handlers; after() runs once the handler is done.
  function boardBtns(it, after) {
    if (it.kind !== 'loose') return null;
    const run = (fn) => async () => { await fn(); if (after) after(); };
    if (it.invoice || it.signedDo) return h('div', { class: 'ob-btns' }, h('button', { class: 'small', type: 'button', 'data-act': 'handin', onclick: run(() => looseHandIn(it.looseId)) }, 'Handed in'));
    return h('div', { class: 'ob-btns' },
      h('button', { class: 'small', type: 'button', 'data-act': 'drop', onclick: run(() => looseDrop(it.looseId)) }, 'Dropped off'),
      h('button', { class: 'small', type: 'button', 'data-act': 'deliver', onclick: run(() => looseDeliver(it.looseId)) }, 'Deliver to…'));
  }
  function boardRow(it) {
    if (it.invoice) { // "Invoice: <supplier> · <collected time>", one line, its only action Handed in
      const lo = S.loose.find((x) => x.id === it.looseId);
      return h('div', { class: 'ob-row', 'data-kind': it.kind, 'data-invoice': '1' }, h('div', { class: 'ob-text' }, h('div', { class: 'ob-name' }, OnBoard.invoiceText(lo || it))), boardBtns(it));
    }
    if (it.signedDo) { // item 52: "Signed DO: <customer> · <collected time>", one line, its only action Handed in (like an invoice line)
      const lo = S.loose.find((x) => x.id === it.looseId);
      return h('div', { class: 'ob-row', 'data-kind': it.kind, 'data-signeddo': '1' }, h('div', { class: 'ob-text' }, h('div', { class: 'ob-name' }, OnBoard.signedDoText(lo || it))), boardBtns(it));
    }
    const when = it.fromAt ? OnBoard.whenLabel(it.fromAt) : '';
    const src = it.takenBack ? OnBoard.takenBackLine(it.takenBack) // "not accepted at Carrier International · today 16:43"
      : it.from ? 'from ' + dName(it.from) + (when ? ' · ' + when : '') : (it.kind === 'inhand' ? 'in hand' : '');
    const sub = [src, it.to ? '→ ' + dName(it.to) : ''].filter(Boolean).join(' ');
    return h('div', { class: 'ob-row', 'data-kind': it.kind },
      h('div', { class: 'ob-text' }, h('div', { class: 'ob-name' }, (it.item && (it.kind === 'inhand' ? si(it.item) : fullNode(it.item))) || '(item)'), sub ? h('div', { class: 'muted ob-sub' }, sub) : null), // road note 118: full
      boardBtns(it));
  }
  // Handed in (an invoice line): ONLY from his tap; it leaves With you, Undo puts it back
  async function looseHandIn(id) {
    const it = S.loose.find((x) => x.id === id);
    if (!it || it.status !== 'with-me' || tapsQuiet()) return;
    await setLoose(OnBoard.handIn(S.loose, id, Date.now()));
    toastUndo('Handed in', () => looseUndoHandIn(id));
    render();
  }
  async function looseUndoHandIn(id) {
    const it = S.loose.find((x) => x.id === id);
    if (!it || it.status !== 'handed') return;
    await setLoose(OnBoard.undoHandIn(S.loose, id));
    render();
  }
  // the day event of a drop-off (only when the day has a record; the summary's "Dropped off" line comes from the loose store itself)
  function logDropoff(kind, it, at, place) {
    try {
      const day = dayFor(at, false);
      if (!day) return null;
      const info = { nowIso: iso(at), looseId: it.id, item: it.item, place: place || '' };
      const ev = kind === 'drop' ? DL.recordDropoff(day, info) : DL.recordUndoDropoff(day, info);
      bgSaveDay(day);
      return { day, ev };
    } catch (e) { return null; }
  }
  // Right after the page comes back (from WhatsApp, the phone's share sheet) or a share settles, the layout can still move under a
  // finger: a Dropped off tap in that moment is ignored (performance.now: the real elapsed time, whatever the wall clock says).
  let quietUntil = 0;
  function quietTaps(ms) { try { quietUntil = performance.now() + (ms || 800); } catch (e) { /* ignore */ } }
  const tapsQuiet = () => { try { return performance.now() < quietUntil; } catch (e) { return false; } };
  // Dropped off: ONLY from his tap on the visible Dropped off button of that row (boardRow). The place is the saved place within
  // 150 m of a fresh fix, found after the tap; until then (or with none) it is stored as "place not recorded" (OnBoard.NO_PLACE).
  async function looseDrop(id) {
    const it = S.loose.find((x) => x.id === id);
    if (!it || it.status === 'dropped' || tapsQuiet()) return;
    const at = Date.now();
    await setLoose(OnBoard.dropOff(S.loose, id, at, ''));
    const logged = logDropoff('drop', it, at, OnBoard.NO_PLACE);
    toastUndo('Dropped off: ' + (si(it.item) || '(item)'), () => looseUndoDrop(id, at));
    render();
    try { // where it was left: a fresh fix within 150 m of a saved place (never prompts, never blocks the tap)
      const f = await quickFix(false, true);
      const pl = f.ok ? OnBoard.nearestPlace(f, Object.values(S.places), OnBoard.DROP_RADIUS_M) : null;
      if (!pl) return;
      await setLoose(OnBoard.setDropPlace(S.loose, id, at, pl.name));
      if (logged) { logged.ev.place = pl.name; bgSaveDay(logged.day); }
    } catch (e) { /* the item is dropped off either way */ }
  }
  async function looseUndoDrop(id, at) {
    const it = S.loose.find((x) => x.id === id);
    if (!it || it.status !== 'dropped' || Date.parse(it.droppedAt) !== at) return;
    await setLoose(OnBoard.undoDrop(S.loose, id));
    logDropoff('undo', it, Date.now(), '');
    render();
  }
  function looseDeliver(id) {
    const it = S.loose.find((x) => x.id === id);
    if (it) openJobSheet({ looseId: it.id, item: it.item, notes: it.notes });
  }
  // once, on the first load after this update: collect-only jobs done today / on the most recent closed day get their loose item
  async function backfillLoose() {
    try {
      const keys = OnBoard.backfillKeys(DL.dateKey(Date.now()), Object.values(S.days).map((d) => ({ date: d.date, closed: !!d.closed })));
      const rows = [];
      keys.forEach((k) => {
        if (!S.days[k]) return;
        DL.summarise(S.days[k], S.jobs, S.places).rows.forEach((r) => { if (r.type === 'collect' && r.complete && r.doneMs != null) rows.push({ jobId: r.jobId, item: r.item, from: r.from, doneMs: r.doneMs, notes: r.notes }); });
      });
      const added = await OnBoard.runBackfillOnce(WPStore, { jobs: S.jobs, loose: S.loose }, { keys, dateKey: DL.dateKey, nameOf: placeNameOf, rows }, new Date().toISOString());
      if (added && added.length) S.loose = S.loose.concat(added);
    } catch (e) { /* retried on the next launch */ }
  }

  // ---------- run state: a RUNNING day, a CLOSED day (the predicates live in onboard.js) ----------
  const dayRunning = () => OnBoard.isDayRunning(curPlan(), S.plan ? S.days[planDayKey()] : null);
  function routeClosed() { // the Route tab of a closed day with no plan made since: {closedAtMs, dayKey}, else null
    if (!S.plan) return null;
    const day = dayFor(Date.now(), false), c = OnBoard.closedRouteCard(day);
    return c ? { closedAtMs: c.closedAtMs, dayKey: day.date } : null;
  }
  // opening the Plan tab on a running day: the chips tell the truth (PLAN then re-solves from where you are, now)
  function openPlanTab() { if (dayRunning()) { S.startSel = 'gps'; S.departTime = ''; } }
  function openTab(tab) {
    S.tab = tab;
    if (tab === 'plan') openPlanTab();
    window.scrollTo(0, 0);
    render();
    if (S.plan) savePlan(); // the stored plan remembers which tab you were on
    // opening the Route tab: no TomTom request (the times count down from the last live re-time; TOMTOM BUDGET)
  }

  // ---------- PLAN tab ----------
  function openDepartSheet() {
    const sh = openSheet('Depart at');
    const t = h('input', { type: 'time', value: S.departTime });
    sh.body.append(h('label', { class: 'field' }, 'Time today (empty = now)'), t,
      h('div', { class: 'sticky-actions' },
        h('button', { onclick: () => { S.departTime = ''; sh.close(); render(); } }, 'Now'),
        h('button', { class: 'primary', onclick: () => { S.departTime = t.value; sh.close(); render(); } }, 'Set')));
  }

  function renderPlan(v) {
    const startLabel = S.startSel === 'gps' ? '📍 My location' : '📍 ' + (S.places[S.startSel] ? S.places[S.startSel].name : 'Pick start');
    const endLabel = '→ ' + (S.places[S.endSel] ? S.places[S.endSel].name : 'Pick end');
    const departLabel = S.departTime || 'Now';
    const chip = (label, cls, fn) => h('button', { class: 'chip-btn ' + cls, title: label, onclick: fn }, h('span', null, label));

    const bar = onBoardBar();
    if (bar) v.append(bar);
    const ttn = ttNotice();
    if (ttn) v.append(ttn);
    const note = jobsChangedNote();
    if (note) v.append(note);
    { const ab = afterBanner(); if (ab) v.append(ab); }
    v.append(
      h('div', { class: 'chips-row', id: 'headerChips' },
        chip(startLabel, 'start', () => openPlacePicker((p) => { S.startSel = p.id; render(); }, 'Start from',
          [{ label: '📍 Use my location', fn: () => { S.startSel = 'gps'; render(); } }])),
        chip(endLabel, 'end', () => openPlacePicker((p) => { S.endSel = p.id; render(); }, 'Drive to')),
        chip(departLabel, 'depart', () => openDepartSheet())),
      h('button', { class: 'primary big', id: 'planBtn', disabled: S.busy, onclick: () => doPlan({}) }, S.busy ? 'PLANNING…' : 'PLAN')
    );
    if (openDayKey()) v.append(h('button', { class: 'end-day', id: 'endDayBtn', onclick: endDayTap }, 'End day'));

    const pending = pendingJobs().sort((a, b) => (b.urgent - a.urgent) || ((a.urgentRank || 0) - (b.urgentRank || 0)) || String(a.createdAt).localeCompare(String(b.createdAt)));
    const parked = S.jobs.filter((j) => j.status === 'parked');
    const done = S.jobs.filter((j) => j.status === 'done');
    const urgentList = urgentSorted();

    { let fn = null; try { fn = fromNotion(); } catch (e) { fn = null; } if (fn) v.append(fn); } // a bad card never takes the Plan tab with it
    v.append(h('div', { class: 'row spread', id: 'jobsHead' }, h('h2', null, 'Jobs (' + pending.length + ')'), h('button', { class: 'primary', onclick: () => openJobSheet() }, '+ Add job')));
    if (!pending.length) v.append(h('div', { class: 'empty card' }, 'No pending jobs. Tap “Add job”.'));
    // grouped by destination, in the order of the last plan's stops (JobEdit.planGroups); Just collect last
    const cp = curPlan();
    JobEdit.planGroups(pending, cp ? cp.stops : [], { baseOf: baseId }).forEach((g) => {
      v.append(h('div', { class: 'job-group-h', 'data-place': g.place || '' }, (g.place == null ? 'Just collect — stays with you' : '→ ' + dName(pName(g.place))) + ' (' + g.jobs.length + ')'));
      // block AC (item 75): a just-collect job that joined a destination's group carries a COLLECT pill (under Just collect the header
      // says it); not on an urgent row, where the URGENT badge leaves no room (his choice A1, 11 Dec)
      g.jobs.forEach((j) => v.append(jobCard(j, urgentList, { collect: g.place != null && !j.deliveryPlaceId && !j.errandPlaceId && !j.urgent })));
    });
    // road note 102 (17 Dec): parked jobs sit under the same "→ <destination> (N)" / "Just collect — stays with you" headings as the jobs above
    if (parked.length) {
      const pk = [];
      // 17 Dec: groups and rows by park time (oldest parked first; a job parked before this build uses its created time)
      JobEdit.planGroups(parked, [], { baseOf: baseId, atOf: (j) => String(j.parkedAt || j.createdAt || '') }).forEach((g) => {
        pk.push(h('div', { class: 'job-group-h', 'data-place': g.place || '' }, (g.place == null ? 'Just collect — stays with you' : '→ ' + dName(pName(g.place))) + ' (' + g.jobs.length + ')'));
        g.jobs.forEach((j) => pk.push(jobCard(j, urgentList, { collect: g.place != null && !j.deliveryPlaceId && !j.errandPlaceId && !j.urgent })));
      });
      v.append(h('details', null, h('summary', null, 'Parked (' + parked.length + ')'), pk));
    }
    if (done.length) {
      v.append(h('details', null, h('summary', null, 'Done (' + done.length + ')'),
        done.map((j) => h('div', { class: 'card muted' }, jobTitle(j), h('div', null, 'Done ' + (j.doneAt ? new Date(j.doneAt).toLocaleString() : '')))),
        h('button', { class: 'danger', onclick: async () => { if (!confirm('Delete all done jobs?')) return; for (const j of done) await WPStore.remove('jobs', j.id); S.jobs = S.jobs.filter((j) => j.status !== 'done'); render(); } }, 'Clear done')));
    }
  }

  // ---------- From Notion (relay slice 1; notion.js holds the rules) ----------
  // The phone asks the relay for the office's Notion changes: at launch, each time the app comes back to the front and every
  // 2 minutes while it is on screen. Each change is a card on the Plan tab; nothing joins, moves or leaves a job without Accept.
  const saveNotion = () => WPStore.set('meta', 'notion', S.notion).catch(() => {});
  const notionSet = () => !!(S.settings && S.settings.relayAddress && S.settings.relayKey);
  const officeId = () => Notion.officeOf(S.places);
  const looseOfJob = (j) => S.loose.find((x) => x.id === 'loose_' + j.id) || null;
  const notionCtx = () => ({ places: S.places, aliases: S.notion.aliases, jobs: S.jobs, links: Notion.rebuildLinks(Notion.normaliseState(S.notion), S.jobs).links, now: Date.now(), uid,
    // where the item of a done collection job is now (16 Dec 14:55): delivered to the office, dropped off at the office, still with
    // him, or not known (dropped elsewhere, or no place saved): then neither is picked
    itemAt: (j) => {
      const o = officeId();
      if (o && j.deliveryPlaceId === o) return 'office';
      const lo = looseOfJob(j);
      if (!lo) return null;
      if (lo.status === 'with-me') return 'with';
      return lo.status === 'dropped' && o && S.places[o] && lo.droppedPlace === S.places[o].name ? 'office' : null;
    },
    looseOf: (j) => { const lo = looseOfJob(j); return lo && lo.status === 'with-me' ? lo.id : null; } });
  const typing = () => { const a = document.activeElement; return !!a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName); };
  // a poll repaints only the From Notion cards (Plan tab) or the status line (Settings), never under a sheet or while he types
  function notionRepaint() {
    if (S.tab === 'settings') { const l = document.getElementById('notionLine'); if (l) l.textContent = Notion.statusLine(S.settings, S.notion); return; }
    if (S.tab !== 'plan' || document.querySelector('.backdrop') || typing()) return;
    const old = document.getElementById('fromNotion'), nu = fromNotionSafe();
    if (old && nu) old.replaceWith(nu);
    else if (old) old.remove();
    else if (nu) { const head = document.getElementById('jobsHead'); if (head) head.before(nu); }
  }
  function fromNotionSafe() { try { return fromNotion(); } catch (e) { return null; }
  }
  let notionBusy = false, notionAt = 0;
  async function notionTick(force) {
    if (!notionSet() || notionBusy || navigator.onLine === false) return;
    if (Date.now() - notionAt < (force === 'front' ? 10000 : force ? 0 : Notion.POLL_MS - 5000)) return; // back in front (e.g. from the push): asked again unless asked in the last 10 s
    notionBusy = true; notionAt = Date.now();
    try {
      const before = JSON.stringify([S.notion.cards, Notion.statusLine(S.settings, S.notion)]);
      const today = DL.dateKey(Date.now());
      const gone = (c) => c.state === 'declined' && DL.dateKey(c.declinedAt || 0) !== today; // greyed cards last the day
      if (S.notion.cards.some(gone)) S.notion = Object.assign({}, S.notion, { cards: S.notion.cards.filter((c) => !gone(c)) });
      const r = await Notion.fetchChanges(S.settings.relayAddress, S.settings.relayKey, S.notion.since);
      if (r.ok) {
        const m = Notion.merge(S.notion, r.answer, { now: Date.now(), jobs: S.jobs, places: S.places, aliases: S.notion.aliases, ownRow: (pid) => Notion.ownRow(S.nw, pid) });
        for (const p of m.jobPatches) { // the row a job came from, kept up to date; a reused row lets go of a finished job
          const j = S.jobs.find((x) => x.id === p.jobId);
          if (!j) continue;
          const nb = p.set.notionRow ? Notion.followBase(S.nw, j, p.set.notionRow.status) : null; // slice 2 (his option A, 17 Dec 10:50)
          Object.keys(p.set).forEach((k) => { if (p.set[k] === null && k === 'notionPageId') delete j.notionPageId; else j[k] = p.set[k]; });
          if (nb != null) j.notionBase = nb;
          await saveJob(j);
        }
        S.notion = Object.assign(m.state, { lastOk: Date.now(), lastErr: '' });
        pushTokenTick(); // the relay answers: it also learns where to push (when due)
      } else S.notion = Object.assign({}, S.notion, { lastErr: r.why || 'net' });
      await saveNotion();
      if (before !== JSON.stringify([S.notion.cards, Notion.statusLine(S.settings, S.notion)])) notionRepaint();
    } catch (e) { /* never in the way of the day */ } finally { notionBusy = false; }
    nwRun(); // slice 2: a write still waiting is tried again
  }
  // ---------- Slice 2: DONE writes the Notion row back (notion.js holds the rules) ----------
  // Any saved job or With you change asks for a plan a moment later; a row's write goes out once its wanted status has held for
  // 10 s (so a quick Undo never reaches Notion), one row at a time; a failed write is tried again quietly (30 s, 1, 2, 5, 10 min,
  // and at every poll). Nothing here is ever on screen except the End day lines and the CSV column.
  const saveNW = () => WPStore.set('meta', 'notionWrites', S.nw).catch(() => {});
  const nwCtx = () => { const o = officeId(); return { office: o, officeName: o && S.places[o] ? S.places[o].name : '', loose: S.loose, jobs: S.jobs }; };
  let nwReady = false; // false while load() or Import JSON is still putting jobs in place (the baseline comes first)
  let nwOnChange = null; // the open day summary redraws when a write lands (End day within the 10 s shows the right count)
  let nwSoonT = null, nwRunT = null, nwBusy = false;
  function nwSoon() {
    if (!S.nw || !S.jobs) return;
    clearTimeout(nwSoonT);
    nwSoonT = setTimeout(() => { try { nwPlan(); } catch (e) { /* never in the way */ } }, 300);
  }
  function nwPlan() {
    if (!nwReady || !notionSet()) return null;
    const r = Notion.plan(S.nw, S.jobs, nwCtx(), Date.now());
    if (JSON.stringify(r.writes) !== JSON.stringify(S.nw)) { S.nw = r.writes; saveNW(); }
    if (r.due.length) nwRun(); else nwArm(r.next);
    return r;
  }
  function nwArm(at, slow) { // the next look: when the earliest wanted write falls due (offline / not set up: every 30 s at most)
    clearTimeout(nwRunT);
    if (at == null && !slow) return;
    const wait = slow ? 30000 : Math.max(1000, at - Date.now() + 300);
    nwRunT = setTimeout(() => { nwRun(); }, wait);
  }
  async function nwRun() {
    if (nwBusy || !nwReady) return;
    if (!notionSet()) return; // nothing to write to: looked at again when the relay is set up
    if (navigator.onLine === false) { if (Object.values(S.nw.pages).some((p) => p.want && !p.stopped)) nwArm(null, true); return; }
    nwBusy = true;
    const before = JSON.stringify(S.nw);
    try {
      for (let guard = 0; guard < 20; guard++) {
        const r = Notion.plan(S.nw, S.jobs, nwCtx(), Date.now());
        S.nw = r.writes;
        if (!r.due.length) break;
        const act = r.due[0];
        const res = await Notion.writeRow(S.settings.relayAddress, S.settings.relayKey, act);
        S.nw = Notion.applyWrite(S.nw, act, res, Date.now());
        await saveNW();
        if (!res.ok) continue; // tried again at its retry time; the other rows still go now
      }
      await saveNW();
    } catch (e) { /* never in the way of the day */ } finally {
      nwBusy = false;
      try { const r = Notion.plan(S.nw, S.jobs, nwCtx(), Date.now()); if (r.due.length) { clearTimeout(nwRunT); nwRunT = setTimeout(() => { nwRun(); }, 1000); } else nwArm(r.next); } catch (e) { /* ignore */ }
      if (nwOnChange && JSON.stringify(S.nw) !== before) try { nwOnChange(); } catch (e) { nwOnChange = null; }
    }
  }

  // relay 1B-2: the From Notion push. Only the real Waypoint tells the relay where to push (the relay keeps ONE phone): the emulator's
  // test copy (my.com.ltech.probe) never does, so it can never take the phone's place.
  const PUSH_APP_ID = 'my.com.ltech.waypoint';
  let pushSending = false;
  async function pushTokenTick() {
    if (pushSending || !Native.inShell || !Native.push) return;
    pushSending = true;
    try {
      const t = Native.push.token();
      if (!t || !notionSet()) return;
      if (!Notion.tokenDue(Native.flag('pushSent'), t, S.settings.relayAddress, Date.now())) return;
      if ((await Native.push.appId()) !== PUSH_APP_ID) return;
      const r = await Notion.sendToken(S.settings.relayAddress, S.settings.relayKey, t);
      if (r.ok) Native.setFlag('pushSent', { token: t, address: S.settings.relayAddress, at: Date.now() });
    } catch (e) { /* tried again at the next poll */ } finally { pushSending = false; }
  }
  function toFromNotion() { // a tap on the push: the Plan tab at From Notion (15 Dec), also on a running day
    try {
      openTab('plan');
      const go = () => { const el = document.getElementById('fromNotion'); if (el) el.scrollIntoView({ block: 'start' }); };
      go();
      Promise.resolve(notionTick(true)).then(go, go);
    } catch (e) { /* ignore */ }
  }
  function startPush() {
    if (!Native.inShell || !Native.push) return;
    Promise.resolve(Native.push.start({ onToken: () => { pushTokenTick(); }, onMessage: () => { notionTick(true); }, onTap: toFromNotion })).catch(() => {});
  }
  function fromNotion() {
    const cards = (S.notion && S.notion.cards) || [];
    if (!cards.length) return null;
    const ctx = notionCtx();
    const box = h('div', { class: 'from-notion', id: 'fromNotion' }, h('h2', null, 'From Notion (' + Notion.openCount(S.notion) + ')'));
    cards.filter((c) => c.state === 'open').concat(cards.filter((c) => c.state !== 'open')).forEach((c) => box.append(notionCard(c, ctx)));
    return box;
  }
  const notionJobText = (j) => { const it = Notion.itemOfJob(j); return Notion.routeOfJob(j, placeNameOf) + (it ? ' · ' + it : ''); };
  function notionCard(card, ctx) {
    const out = Notion.outcome(card, ctx);
    const L = Notion.lineOf(card, out, placeNameOf);
    const declined = card.state === 'declined';
    const cls = declined ? 'declined' : card.kind === 'removed' ? 'removed' : card.kind === 'changed' && !card.fromDone ? 'changed' : 'new';
    const pick = card.pick || {};
    const pickSet = async (which, value) => { S.notion = Notion.setPick(S.notion, card.id, which, value); await saveNotion(); render(); };
    const eff = (which, pre) => (pick[which] != null ? pick[which] : pre);
    // the places it fits, each a button, then "Other place" (the place search); a filled-in guess shows here preselected
    const pickRow = (label, which, ask) => {
      const on = eff(which, ask.pre), ids = ask.ids || [];
      const other = on && ids.indexOf(on) < 0;
      return h('div', { class: 'fn-pick', 'data-pick': which }, h('span', { class: 'fn-pick-l' }, label),
        h('div', { class: 'seg' }, ids.map((id) => h('button', { class: on === id ? 'on' : '', onclick: () => pickSet(which, id) }, placeNameOf(id))),
          h('button', { class: 'fn-other' + (other ? ' on' : ''), onclick: () => openPlacePicker((p) => pickSet(which, p.id), label.replace(/:$/, '')) }, other ? placeNameOf(on) : 'Other place')));
    };
    const rows = [];
    if (!declined && !out.same) {
      const a = out.asks || {};
      if (a.at) {
        const on = eff('at', a.at.pre);
        rows.push(h('div', { class: 'fn-pick', 'data-pick': 'at' }, h('span', { class: 'fn-pick-l' }, 'Item is at:'), h('div', { class: 'seg' },
          h('button', { class: on === 'office' ? 'on' : '', onclick: () => pickSet('at', 'office') }, 'Office'),
          h('button', { class: on === 'with' ? 'on' : '', onclick: () => pickSet('at', 'with') }, 'With you'))));
      }
      if (a.from) rows.push(pickRow('Collect from:', 'from', a.from));
      if (a.to) rows.push(pickRow('Deliver to:', 'to', a.to));
    }
    const g = !declined && (card.kind === 'new' || card.fromDone) ? Notion.guessOf(card.row, ctx) : null;
    const sameJob = g && g.sameJobId ? S.jobs.find((j) => j.id === g.sameJobId) : null;
    return h('div', { class: 'card fn-card ' + cls, 'data-card': card.id },
      h('div', { class: 'fn-l1' }, h('span', { class: 'pill fn-tag' }, L.tag), h('span', { class: 'fn-route' }, L.route)),
      L.line2 ? h('div', { class: 'fn-l2' }, L.line2) : null,
      L.was ? h('div', { class: 'fn-l2 fn-was' }, L.was) : null,
      // a tap on the line strikes it out: Accept then makes a new job instead of attaching the row to that one
      sameJob ? h('button', { class: 'fn-same' + (pick.same === false ? ' off' : ''), 'data-act': 'same', onclick: () => pickSet('same', pick.same === false ? true : false) }, 'Same as your job: ' + notionJobText(sameJob)) : null,
      h('div', { class: 'fn-raw' }, L.raw),
      rows,
      declined ? h('div', { class: 'fn-actions' }, h('button', { class: 'small', 'data-act': 'undo', onclick: () => notionUndo(card) }, 'Undo'))
        : h('div', { class: 'fn-actions' }, h('button', { class: 'small', 'data-act': 'decline', onclick: () => notionDecline(card) }, 'Decline'),
          h('button', { class: 'small fn-accept', 'data-act': 'accept', disabled: !!(out.missing && out.missing.length), onclick: () => notionAccept(card) }, 'Accept')));
  }
  // Decline changes nothing in Notion. On a REMOVED card it lets his job go of that row (the row now means another job); Undo hooks it back.
  async function notionDecline(card) {
    if (card.kind === 'removed' && card.jobId) { const j = S.jobs.find((x) => x.id === card.jobId); if (j && j.notionPageId === card.pageId) { delete j.notionPageId; await saveJob(j); } }
    S.notion = Notion.record(Notion.decline(S.notion, card.id, Date.now()), Notion.recordOf(card, Notion.outcome(card, notionCtx()), 'decline', Date.now()));
    await saveNotion(); render();
  }
  async function notionUndo(card) {
    if (card.kind === 'removed' && card.jobId) { const j = S.jobs.find((x) => x.id === card.jobId); if (j && !j.notionPageId) { j.notionPageId = card.pageId; await saveJob(j); } }
    S.notion = Notion.record(Notion.undoDecline(S.notion, card.id), Notion.recordOf(card, null, 'undo', Date.now()));
    await saveNotion(); render();
  }
  // A job leaves the list exactly as the bin on its row removes it (a running day records it as cancelled and asks for PLAN).
  async function removeJob(j) {
    try {
      const running = !!(S.plan && dayRunning()), day = running ? S.days[planDayKey()] : null;
      const c = OnBoard.cancelOnDelete({ job: j, plan: curPlan(), day, running, nameOf: placeNameOf });
      if (c) { DL.recordCancel(day, { nowIso: new Date().toISOString(), jobId: c.jobId, item: c.item, place: c.place, via: 'plan-delete' }); if (day.decisions[c.jobId]) delete day.decisions[c.jobId].reason; await saveDay(day); }
    } catch (e) { /* never block the delete */ }
    await WPStore.remove('jobs', j.id); S.jobs = S.jobs.filter((x) => x !== j);
    if (S.plan && dayRunning()) { S.plan.jobsChanged = true; await savePlan(); } // the Route is NOT changed: the "tap PLAN" notice
  }
  async function notionAccept(card) {
    const cur = S.notion.cards.find((c) => c.id === card.id);
    if (!cur || cur.state !== 'open') return;
    const a = Notion.outcome(cur, notionCtx());
    if (a.missing && a.missing.length) return;
    const links = Object.assign({}, S.notion.links);
    let moved = false;
    const base = String(cur.row.status || ''); // slice 2: the row is written only while it still shows this (or Waypoint's own write)
    const cycle = Date.now(); // slice 2: every Accept on a row starts a new write cycle on it (only this Accept's jobs count)
    if (a.op === 'add') {
      a.job.notionBase = base; a.job.notionCycle = cycle;
      S.jobs.push(a.job); await saveJob(a.job); moved = true;
      if (a.job.looseId) await setLoose(OnBoard.convert(S.loose, a.job.looseId, a.job.id, Date.now())); // the item with him now rides on this job
    } else if (a.op === 'update') {
      const i = S.jobs.findIndex((j) => j.id === a.jobId);
      if (i >= 0) { a.job.notionBase = base; a.job.notionCycle = cycle; S.jobs[i] = a.job; await saveJob(a.job); moved = true; try { const day = S.days[planDayKey()]; if (day && S.plan && dayRunning()) { DL.refreshSnap(day, a.job, S.places); await saveDay(day); } } catch (e) { /* the job is saved */ } }
    } else if (a.op === 'link') {
      const j = S.jobs.find((x) => x.id === a.jobId);
      if (j) { j.notionPageId = cur.pageId; j.notionRow = Object.assign({}, cur.row); j.notionBase = base; j.notionCycle = cycle; await saveJob(j); }
    } else if (a.op === 'remove') {
      const j = S.jobs.find((x) => x.id === a.jobId);
      if (j) await removeJob(j);
    } // 'none': a finished or deleted job is never touched; the card only goes
    if (a.link) links[a.link.pageId] = a.link.jobId;
    if (a.unlinkIf && links[cur.pageId] === a.unlinkIf) delete links[cur.pageId];
    if (moved && S.plan && dayRunning()) { S.plan.jobsChanged = true; await savePlan(); } // nothing on the Route moves until he taps PLAN
    S.notion = Notion.record(Object.assign(Notion.settle(S.notion, cur.id), { links, aliases: Notion.learn(S.notion.aliases, a.learn) }), Notion.recordOf(cur, a, 'accept', Date.now(), { jobId: a.jobId || null }));
    await saveNotion(); render();
  }
  function notionSettingsCard(s, field) {
    const inp = (key, type) => {
      const e = h('input', { type, autocomplete: 'off', id: key, value: s[key] || '' });
      e.addEventListener('change', async () => {
        const raw = e.value.trim();
        s[key] = key === 'relayAddress' ? Notion.cleanAddress(raw) || raw : raw; // https added, anything after the host cut
        if (e.value !== s[key]) e.value = s[key];
        await saveSettings();
        S.notion = Object.assign({}, S.notion, { lastOk: 0, lastErr: '' }); await saveNotion();
        notionRepaint(); notionTick(true);
      });
      return e;
    };
    return h('div', { class: 'card', id: 'notionCard' }, h('h2', { style: 'margin-top:0' }, 'Notion'),
      field('Relay address', inp('relayAddress', 'url')), field('Relay key', inp('relayKey', 'password')),
      h('div', { class: 'muted', id: 'notionLine' }, Notion.statusLine(s, S.notion)), pushSoundRow());
  }
  // push sound build (road note 98, 17 Dec, his A): which sound the From Notion push plays, "Push sound: Main / Spare". Drawn only in
  // an APK that has the sounds (Native.push.sound); the picked button is read back from the APK, so the screen shows what is stored.
  function pushSoundRow() {
    const snd = Native.inShell && Native.push && Native.push.sound;
    if (!snd || !snd.available()) return null;
    const btn = (k, t) => h('button', { 'data-sound': k, onclick: async () => { const got = await snd.set(k); mark(got); } }, t);
    const seg = h('div', { class: 'seg push-sound', id: 'pushSound' }, btn('main', 'Main'), btn('spare', 'Spare'));
    const mark = (k) => seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.getAttribute('data-sound') === k));
    Promise.resolve(snd.get()).then(mark, () => {});
    return h('div', { class: 'row', style: 'align-items:center;gap:8px;margin-top:8px' }, h('span', null, 'Push sound'), seg);
  }

  function svgIcon(d) {
    const ns = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(ns, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', '20'); s.setAttribute('height', '20');
    s.setAttribute('fill', 'currentColor'); s.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d); s.append(p);
    return s;
  }
  const ICON_PARK = 'M6 5h4v14H6zM14 5h4v14h-4z';
  const ICON_UNPARK = 'M7 4l13 8-13 8z';
  const ICON_TRASH = 'M9 3h6l1 2h4v2H4V5h4l1-2zM6 9h12l-1 12H7L6 9z';

  // A job's stops on today's RUNNING plan (none otherwise; the fuel stop never): {open: [{stop, i}], skipped: [{stop, i}]}
  function jobStopsToday(j) {
    const out = { open: [], skipped: [] };
    const cur = curPlan();
    if (!j || !cur || !dayRunning()) return out;
    cur.stops.forEach((s, i) => {
      if (s.fuel || !(s.actions || []).some((a) => a.jobId === j.id)) return;
      if (!s.status) out.open.push({ stop: s, i });
      else if (s.status === 'skipped') out.skipped.push({ stop: s, i });
    });
    return out;
  }
  // One row per job (block I): .job-main (a tap edits the job) = line 1, bold, the pickup places joined " + " (a done one "✓ "),
  // "IN HAND" or "ERRAND"; line 2, grey, the item(s) · the After line · the time window · notes · "Carried from …" (left out when
  // empty). .job-actions = FIRST, Skipped today, the urgent badge (label tap clears it, the arrows move the rank; parked: no
  // arrows), park, bin. The bin turns the whole row into "Delete this job?" Cancel Delete. The destination is the group header.
  function jobCard(j, urgentList, opts) {
    const parked = j.status === 'parked';
    const editIt = () => openJobSheet(null, j);
    const pk = j.pickups || [];
    const line1 = j.errandPlaceId ? 'ERRAND' : pk.length ? pk.map((p) => (p.done ? '✓ ' : '') + dName(pName(p.placeId))).join(' + ') : 'IN HAND';
    const dw = j.errandPlaceId ? (j.dwellMin != null ? j.dwellMin : (S.places[j.errandPlaceId] || {}).dwellMin) : null;
    // road note 100 (17 Dec): a job from Notion shows the item only (also a job accepted before the rule; the stored text is kept)
    const io0 = (t) => (j.notionPageId ? Notion.itemOnly(t, j.deliveryPlaceId && S.places[j.deliveryPlaceId] ? S.places[j.deliveryPlaceId].name : '') : t);
    const io = (t) => si(io0(t));
    // road note 118: a job with a pickup is a collection line: the full item; an in-hand job is a delivery: the short form
    const items = j.errandPlaceId ? (dw != null ? dw + ' min there' : '') : pk.length ? pk.map((p) => io0(String(p.item || '').trim())).filter(Boolean).map(fullNode).reduce((a, x) => (a.length ? a.concat([', ', x]) : [x]), []) : io(String(j.inHandItem || '').trim());
    const win = JobEdit.winLine(j, Clock.hmText); // "after 2:00 pm · before 4:00 pm"; a Collect window: "collect after 2:00 pm" (road note 83)
    const aft = JobEdit.afterLine(j, (id) => dName(pName(id))); // "collect after Camozzi, Autolub"
    const carried = j.carriedFrom ? 'Carried from ' + DayLog.fmtDate(j.carriedFrom) + (j.carryReason ? ' · ' + j.carryReason : '') : '';
    // road note 118: on a collection row the time window comes first, so a long full item cannot push it off the row
    const bits = (pk.length && !j.errandPlaceId ? [[win, 'win'], [items, 'items'], [aft, 'after-line']] : [[items, 'items'], [aft, 'after-line'], [win, 'win']])
      .concat([[j.notes, 'job-notes'], [carried, 'job-notes carried']]).filter((x) => x[0] && (!Array.isArray(x[0]) || x[0].length));
    const line2 = [];
    bits.forEach(([t, c], n) => { if (n) line2.push(' · '); line2.push(h('span', { class: c }, t)); });
    const main = h('div', { class: 'job-main', role: 'button', tabindex: '0', onclick: editIt, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); editIt(); } } },
      h('div', { class: 'job-l1' }, line1),
      line2.length ? h('div', { class: 'job-l2' }, line2) : null);
    const idx = urgentList.indexOf(j);
    // tapping the badge clears urgent; the arrows (stopPropagation) change the rank instead
    const badge = j.urgent ? h('div', { class: 'urgent-badge', onclick: () => setUrgent(j, false) },
      parked ? null : h('button', { 'aria-label': 'Raise urgent rank', onclick: (e) => { e.stopPropagation(); moveUrgent(j, -1); } }, '▲'),
      h('button', { class: 'urgent-label' + (parked ? '' : ' urgent-n'), 'aria-label': 'Urgent ' + (idx >= 0 ? idx + 1 : '') + ', tap to clear', title: 'Tap to clear urgent' }, (parked ? 'URGENT ' : '') + (idx >= 0 ? idx + 1 : '–')),
      parked ? null : h('button', { 'aria-label': 'Lower urgent rank', onclick: (e) => { e.stopPropagation(); moveUrgent(j, 1); } }, '▼')) : null;
    const skippedToday = !parked && (!j.status || j.status === 'pending') && jobStopsToday(j).skipped.length > 0; // running day only
    const row = h('div', { class: 'card job' + (parked ? ' parked' : '') + (j.urgent ? ' urgent' : ''), 'data-job': j.id });
    function draw(confirming) {
      if (confirming) {
        row.classList.add('confirming');
        row.replaceChildren(h('div', { class: 'job-actions job-confirm' }, h('span', { class: 'sub' }, 'Delete this job?'),
          h('button', { class: 'small', onclick: () => draw(false) }, 'Cancel'),
          h('button', { class: 'small danger', onclick: async () => {
            // deleted while the day runs and the job was in today's plan: the day log records it like Route -> Cancel job (status
            // "cancelled", no reason; never carried). No day running: simply deleted (OnBoard.cancelOnDelete says which).
            await removeJob(j);
            render();
          } }, 'Delete')));
        return;
      }
      row.classList.remove('confirming');
      const park = h('button', { class: 'icon-btn', 'aria-label': parked ? 'Unpark job' : 'Park job', title: parked ? 'Unpark' : 'Park',
        onclick: async () => { j.status = parked ? 'pending' : 'parked'; if (parked) delete j.parkedAt; else j.parkedAt = new Date().toISOString(); await saveJob(j); render(); } }, svgIcon(parked ? ICON_UNPARK : ICON_PARK));
      const del = h('button', { class: 'icon-btn danger', 'aria-label': 'Delete job', title: 'Delete', onclick: () => draw(true) }, svgIcon(ICON_TRASH));
      row.replaceChildren(main, h('div', { class: 'job-actions' },
        j.firstStop ? h('span', { class: 'pill first first-tag' }, 'FIRST') : null,
        opts && opts.collect ? h('span', { class: 'pill collect collect-tag' }, 'COLLECT') : null,
        skippedToday ? h('span', { class: 'pill skipped-today', title: 'Skipped today' }, 'Skipped today') : null,
        badge, park, del));
    }
    draw(false);
    return row;
  }

  // ---------- Add job sheet ----------
  // pre = {looseId, item, notes}: "Deliver to…" on a loose item. The form opens in in-hand mode (no pickup) with the item and notes
  // filled in and the focus on the destination; saving converts the loose item into the new job, cancelling changes nothing.
  // edit = a pending or held job: the same form in EDIT mode, every field pre-filled (jobedit.js holds the rules). A pickup already
  // collected is shown read-only ("Collected 11:02 - cannot change"); saving updates the SAME job.
  function openJobSheet(pre, edit) {
    if (edit && !JobEdit.isEditable(edit)) return;
    const f0 = edit ? JobEdit.formOf(edit) : null;
    let mode = f0 ? f0.mode : 'delivery';
    const st = f0
      ? { pickups: f0.pickups, deliveryPlaceId: f0.deliveryPlaceId, errandPlaceId: f0.errandPlaceId, dwellMin: f0.dwellMin, notes: f0.notes, urgent: f0.urgent, after: f0.after, before: f0.before, inHandItem: f0.inHandItem, firstStop: f0.firstStop, afterPlaces: f0.afterPlaces.slice(), afterWhich: f0.afterWhich, timeWhich: f0.timeWhich }
      : { pickups: [{ placeId: null, item: '' }], deliveryPlaceId: null, errandPlaceId: null, dwellMin: '', notes: pre ? pre.notes || '' : '', urgent: false, after: '', before: '', inHandItem: pre ? pre.item || '' : '', firstStop: false, afterPlaces: [], afterWhich: 'collect', timeWhich: 'deliver' };
    const hasDone = !!(edit && JobEdit.donePickups(edit).length);
    const sh = openSheet(edit ? 'Edit job' : 'Add job');
    if (edit) sh.sheet.id = 'editJobSheet';
    const formNow = () => ({ mode, pickups: st.pickups.map((p) => ({ ref: p.ref, placeId: p.placeId, item: p.item })), deliveryPlaceId: st.deliveryPlaceId, inHandItem: st.inHandItem,
      errandPlaceId: st.errandPlaceId, dwellMin: st.dwellMin, notes: st.notes, urgent: st.urgent, after: st.after, before: st.before, firstStop: !!st.firstStop, afterPlaces: st.afterPlaces.slice(), afterWhich: st.afterWhich === 'deliver' ? 'deliver' : 'collect', timeWhich: st.timeWhich === 'collect' ? 'collect' : 'deliver' });
    // After (today only): a multi-select of the places with an open job or errand today, not this entry's own place; empty = none
    function afterField() {
      const choices = JobEdit.afterChoices(S.jobs, formNow(), edit ? edit.id : null);
      const row = (pid) => {
        const on = st.afterPlaces.indexOf(pid) >= 0, pl = S.places[pid];
        return h('button', { type: 'button', class: 'pick-row after-opt' + (on ? ' on' : ''), 'aria-pressed': String(on), 'data-place': pid,
          onclick: () => { st.afterPlaces = on ? st.afterPlaces.filter((x) => x !== pid) : st.afterPlaces.concat([pid]); draw(); } },
        h('span', { class: 'title' }, (on ? '✓ ' : '') + dName(pName(pid))), h('span', { class: 'muted' }, pl ? Messages.typeLabel(pl.type) : ''));
      };
      // Collect | Deliver: which of this job's stops the rule moves; only with a place ticked and both a pickup and a delivery place
      const both = mode === 'delivery' && st.afterPlaces.length > 0 && !!st.deliveryPlaceId && st.pickups.some((p) => p.placeId);
      const which = (v, t) => h('button', { type: 'button', class: (st.afterWhich === 'deliver') === (v === 'deliver') ? 'on' : '', 'data-which': v, onclick: () => { st.afterWhich = v; draw(); } }, t);
      return [h('label', { class: 'field' }, 'After (optional) — comes after these places'),
        both ? h('div', { class: 'seg', id: 'afterWhich' }, which('collect', 'Collect'), which('deliver', 'Deliver')) : null,
        choices.length ? h('div', { class: 'after-list', id: 'afterList' }, choices.map(row)) : h('div', { class: 'muted', id: 'afterNone' }, 'No other place has an open job today')];
    }
    // the time window (road note 83): "Arrive after" / "Arrive before", and under them Collect | Deliver once the job has a pickup place,
    // a delivery place and a time; with Collect the labels read "Collect after" / "Collect before". Deliver (the default) = as before.
    const timeShown = () => mode === 'delivery' && JobEdit.timeWhichFits({ deliveryPlaceId: st.deliveryPlaceId, pickups: st.pickups, arriveAfter: st.after, arriveBefore: st.before });
    function timeField() {
      const shown = timeShown(), coll = shown && st.timeWhich === 'collect';
      const redrawIfFlips = () => { if (timeShown() !== shown) draw(); };
      const which = (v, t) => h('button', { type: 'button', class: (st.timeWhich === 'collect') === (v === 'collect') ? 'on' : '', 'data-which': v, onclick: () => { st.timeWhich = v; draw(); } }, t);
      return [h('div', { class: 'row', id: 'timeRow' },
          h('div', { class: 'grow' }, h('label', { class: 'field' }, coll ? 'Collect after' : 'Arrive after'), h('input', { type: 'time', id: 'jobAfter', value: st.after, oninput: (e) => { st.after = e.target.value; }, onchange: redrawIfFlips })),
          h('div', { class: 'grow' }, h('label', { class: 'field' }, coll ? 'Collect before' : 'Arrive before'), h('input', { type: 'time', id: 'jobBefore', value: st.before, oninput: (e) => { st.before = e.target.value; }, onchange: redrawIfFlips }))),
        shown ? h('div', { class: 'seg time-which', id: 'timeWhich' }, which('collect', 'Collect'), which('deliver', 'Deliver')) : null];
    }
    function placeBtn(id, placeholder, onPick, btnId) {
      return h('button', { id: btnId || null, style: 'width:100%;text-align:left', onclick: () => openPlacePicker((p) => { onPick(p); draw(); }) }, id ? pName(id) : placeholder);
    }
    function draw() {
      const body = sh.body;
      body.replaceChildren();
      if (!hasDone) body.append(h('div', { class: 'seg' },
        h('button', { class: mode === 'delivery' ? 'on' : '', onclick: () => { mode = 'delivery'; draw(); } }, 'Delivery'),
        h('button', { class: mode === 'errand' ? 'on' : '', onclick: () => { mode = 'errand'; draw(); } }, 'Errand')));
      if (mode === 'delivery') {
        body.append(h('label', { class: 'field' }, 'Pickups (none = item already in hand)'));
        st.pickups.forEach((p, i) => {
          if (p.done) { // already collected: shown, never changed
            body.append(h('div', { class: 'card done-pickup' }, h('div', { class: 'name' }, pName(p.placeId)), p.item ? h('div', { class: 'muted' }, p.item) : null,
              h('div', { class: 'muted' }, 'Collected ' + (p.doneAt ? Clock.hm(Date.parse(p.doneAt)) + ' ' : '') + '- cannot change')));
            return;
          }
          body.append(h('div', { class: 'card' },
            placeBtn(p.placeId, 'Pick pickup place', (pl) => { p.placeId = pl.id; }),
            h('input', { placeholder: 'Item (e.g. 2 pcs sensor)', value: p.item, style: 'margin-top:8px', oninput: (e) => { p.item = e.target.value; } }),
            st.pickups.length > 0 ? h('button', { class: 'small danger', style: 'margin-top:8px', onclick: () => { st.pickups.splice(i, 1); draw(); } }, 'Remove pickup') : null));
        });
        body.append(h('button', { onclick: () => { st.pickups.push({ placeId: null, item: '' }); draw(); } }, '+ Add pickup'),
          h('label', { class: 'field' }, 'Deliver to'),
          h('div', { class: 'row' }, h('div', { class: 'grow' }, placeBtn(st.deliveryPlaceId, 'Pick delivery place', (pl) => { st.deliveryPlaceId = pl.id; }, 'jobDest')),
            st.deliveryPlaceId ? h('button', { onclick: () => { st.deliveryPlaceId = null; draw(); } }, '✕') : null));
        // no delivery place = a "just collect" job: the item stays with you (the With you bar) until Dropped off / Deliver to…
        if (!st.deliveryPlaceId && st.pickups.some((p) => p.placeId || p.done)) body.append(h('div', { class: 'muted', id: 'justCollectHint' }, 'Just collect — stays with you'));
        // no pickup place chosen = the item is already in hand: optional item name for the delivery itself
        if (!st.pickups.some((p) => p.placeId)) {
          body.append(h('label', { class: 'field' }, 'Item (optional — already in hand)'),
            h('input', { placeholder: 'e.g. Test gasket', value: st.inHandItem, oninput: (e) => { st.inHandItem = e.target.value; } }));
        }
      } else {
        body.append(h('label', { class: 'field' }, 'Errand place (bank, meeting…)'),
          placeBtn(st.errandPlaceId, 'Pick errand place', (pl) => { st.errandPlaceId = pl.id; if (st.dwellMin === '') st.dwellMin = String(pl.dwellMin != null ? pl.dwellMin : 10); }),
          h('label', { class: 'field' }, 'Time needed there (minutes)'),
          h('input', { type: 'number', inputmode: 'numeric', min: '0', value: st.dwellMin, oninput: (e) => { st.dwellMin = e.target.value; } }));
      }
      body.append(...[
        h('label', { class: 'field' }, 'Notes'),
        h('input', { value: st.notes, placeholder: 'Optional', oninput: (e) => { st.notes = e.target.value; } }),
        mode === 'delivery' ? h('label', { class: 'toggle' }, h('input', { type: 'checkbox', checked: st.urgent, onchange: (e) => { st.urgent = e.target.checked; } }), 'Urgent') : null,
        // First stop (today only): this entry's first stop is the first visit after the start; only one entry has it at a time
        h('label', { class: 'toggle' }, h('input', { type: 'checkbox', id: 'firstStopToggle', checked: !!st.firstStop, onchange: (e) => { st.firstStop = e.target.checked; } }), 'First stop'),
        ...afterField(),
        ...timeField(),
        skipRow(),
        h('div', { class: 'sticky-actions' }, h('button', { onclick: sh.close }, 'Cancel'), h('button', { class: 'primary', id: 'saveJobBtn', onclick: save }, edit ? 'Save changes' : 'Save job'))].filter(Boolean));
    }
    // EDIT on a running day, the job on today's plan: "Skip for today" = Route's SKIP -> Skip for today (skipStop) on each of its open
    // stops; with a stop skipped today, "Undo skip" = the Route card's Undo skip (undoSkip) on each skipped one. Parked jobs: none.
    function skipRow() {
      if (!edit || edit.status === 'parked') return null;
      const js = jobStopsToday(edit);
      const run = (list, want, fn) => async () => {
        sh.close();
        for (const x of list) {
          const cur = curPlan();
          const i = cur ? cur.stops.findIndex((s) => s.placeId === x.stop.placeId && (want ? s.status === want : !s.status)) : -1;
          if (i >= 0) await fn(cur.stops[i], i);
        }
      };
      if (js.skipped.length) return h('button', { id: 'jobSkipToday', type: 'button', 'data-act': 'undo-skip', onclick: run(js.skipped, 'skipped', undoSkip) }, 'Undo skip');
      if (js.open.length) return h('button', { id: 'jobSkipToday', type: 'button', 'data-act': 'skip', onclick: run(js.open, null, skipStop) }, 'Skip for today');
      return null;
    }
    async function saveEdit() {
      const res = JobEdit.updateJob(S.jobs, edit.id, formNow(), { placeDwell: (id) => (S.places[id] && S.places[id].dwellMin != null ? S.places[id].dwellMin : 10) });
      if (!res.ok) { toast(res.error); return; }
      const before = S.jobs;
      S.jobs = res.jobs;
      for (const id of res.changedIds) await saveJob(S.jobs.find((x) => x.id === id));
      if (before.length !== S.jobs.length) throw new Error('job count changed');
      // items 72 / 73: today's open record keeps the edited job's snapshot current (prior-collected flags kept); never blocks the save
      try {
        const dk = S.plan ? planDayKey() : null, day = dk ? S.days[dk] : null;
        if (day && !day.closed) {
          let n = 0;
          for (const id of res.changedIds) if (DL.refreshSnap(day, S.jobs.find((x) => x.id === id), S.places)) n++;
          if (n) await saveDay(day);
        }
      } catch (e) { /* the job is saved; the record keeps its old snapshot */ }
      if (S.plan) { S.plan.jobsChanged = true; await savePlan(); } // the route is NOT re-planned: the owner taps PLAN
      sh.close();
      render();
      if (res.movedFrom) toast(JobEdit.firstStopToast(res.movedFrom, res.job, placeNameOf));
    }
    async function save() {
      if (edit) return saveEdit();
      const err = JobEdit.validate(formNow());
      if (err) { toast(err); return; }
      const j = {
        id: uid('j'), pickups: [], deliveryPlaceId: null, notes: st.notes.trim(), urgent: false, urgentRank: 0,
        arriveBefore: st.before || null, arriveAfter: st.after || null, status: 'pending', doneAt: null, createdAt: new Date().toISOString(),
      };
      if (mode === 'errand') {
        if (!st.errandPlaceId) { toast('Pick the errand place'); return; }
        j.errandPlaceId = st.errandPlaceId;
        j.dwellMin = st.dwellMin === '' ? (S.places[st.errandPlaceId].dwellMin || 10) : Number(st.dwellMin);
      } else {
        if (st.pickups.some((p) => !p.placeId && p.item.trim())) { toast('A pickup has an item but no place'); return; }
        j.pickups = st.pickups.filter((p) => p.placeId).map((p) => ({ placeId: p.placeId, item: p.item.trim(), done: false }));
        j.deliveryPlaceId = st.deliveryPlaceId;
        if (!j.pickups.length && !j.deliveryPlaceId) { toast('Add a pickup or a delivery place'); return; }
        if (!j.pickups.length) j.inHandItem = st.inHandItem.trim();
        if (st.urgent) { j.urgent = true; j.urgentRank = urgentSorted().length + 1; }
        if (pre && pre.looseId && !j.pickups.length) j.looseId = pre.looseId; // this in-hand job now tracks the loose item
      }
      const aft = JobEdit.afterToSave(Object.assign(formNow(), { mode })); // After (today only): stored only when chosen
      if (aft.length) j.afterPlaces = aft;
      if (JobEdit.afterWhichToSave(Object.assign(formNow(), { mode })) === 'deliver') j.afterWhich = 'deliver'; // Collect = no field
      if (JobEdit.timeWhichToSave(j, Object.assign(formNow(), { mode })) === 'collect') j.timeWhich = 'collect'; // road note 83; Deliver = no field
      S.jobs.push(j);
      let moved = null;
      if (st.firstStop) { // one First stop at a time: it leaves the entry that had it
        const r = JobEdit.setFirstStop(S.jobs, j.id, true);
        S.jobs = r.jobs; moved = r.movedFrom;
        for (const id of r.changedIds) if (id !== j.id) await saveJob(S.jobs.find((x) => x.id === id));
      }
      const j1 = S.jobs.find((x) => x.id === j.id);
      await saveJob(j1);
      if (j1.looseId) await setLoose(OnBoard.convert(S.loose, j1.looseId, j1.id, Date.now()));
      sh.close();
      render();
      if (moved) toast(JobEdit.firstStopToast(moved, j1, placeNameOf));
    }
    draw();
    if (pre) setTimeout(() => { const d = sh.body.querySelector('#jobDest'); if (d) d.focus(); }, 50); // the destination is what is left to choose
  }

  // ---------- planning ----------
  async function getGps() { // same fix rules as everywhere (Geo.getFix: high accuracy 10 s, then low accuracy 5 s)
    if (!navigator.geolocation) throw new Error('Location is not available on this device. Pick a start place instead.');
    const f = await Geo.getFix(navigator.geolocation);
    if (!f.ok) throw new Error('Could not get your location (' + FIX_ERR[f.code] + '). Pick a start place instead.');
    S.loc.lastFix = Object.assign({ at: Date.now() }, f); // the latest fix (a navigation tap right after PLAN carries it)
    return { lat: f.lat, lng: f.lng };
  }
  const FIX_ERR = { denied: 'permission denied', timeout: 'timed out', unavailable: 'no position available' };

  async function doPlan(opts) {
    if (S.busy) return;
    // PLAN after End day (today's record has an end time) plans TOMORROW as a preview: the closed record is never touched (only
    // Undo on the End day summary reopens it). No record today: a normal live plan, and a saved preview (any date) goes.
    const pa = Preview.planAction(S.days, DL.dateKey(Date.now()));
    if (pa === 'preview') return doPreview();
    if (S.preview) await dropPreview();
    // PLAN on a RUNNING day (a stop done / reached / skipped, or a navigation tap) is the old "Replan from here": it re-solves the
    // stops that are not done, keeps the done / reached stops, the fuel stop, the lunch state and the replan count (the code below).
    // The start / time chips are reset to "My location" / "Now" whenever the Plan tab opens on a running day (openPlanTab), so what
    // they show is what is used; a chip changed on purpose wins.
    const replan = !!opts.replan || dayRunning();
    const s = S.settings;
    banner(null);
    if (!s.tomtomKey) { banner('TomTom API key missing — add it in Settings. (Travel times come from the TomTom Routing API.)', 'error'); return; }
    const end = S.places[S.endSel];
    if (!end) { banner('Pick an end place.', 'error'); return; }
    const allJobs = JSON.parse(JSON.stringify(S.jobs));
    // on a running day a SKIPPED stop is left exactly as it is: what it holds is not solved again (only Undo skip brings it back)
    const jobs = replan ? planJobs(OnBoard.jobsForPlan(allJobs, curPlan()), curPlan()) : allJobs;
    const stopIds = Solver.buildStops(jobs, S.places).stopIds;
    if (!stopIds.length) { toast('No pending jobs to plan.'); return; }
    if (stopIds.length > Solver.MAX_STOPS) { banner('Too many stops: ' + stopIds.length + ' distinct places (max ' + Solver.MAX_STOPS + '). Park some jobs first.', 'error'); return; }
    S.busy = true;
    S.tt.planSess = TT.planSession(); S.planBanner = null; // this PLAN's requests (the banner number)
    if (S.tab === 'plan') render();
    try {
      let start;
      if (S.startSel === 'gps') {
        banner('Getting your location…', 'busy');
        start = await getGps();
      } else {
        const sp = S.places[S.startSel];
        if (!sp) throw new Error('Pick a start place.');
        start = { lat: sp.lat, lng: sp.lng };
      }
      let departAt = new Date();
      if (S.departTime) {
        const [hh, mm] = S.departTime.split(':').map(Number);
        const d = new Date(); d.setHours(hh, mm, 0, 0);
        if (d > departAt) departAt = d;
      }
      const places = addVisitPlaces(JSON.parse(JSON.stringify(S.places)), stopIds);
      const input = { start, end, jobs, places, departAtISO: departAt.toISOString(), noDetour: false };
      const points = Solver.pointsFor(input);
      const prevNoDetour = S.plan ? S.plan.noDetour : false;
      let got, routed = null;
      const noRoute0 = S.tt.noRoute;
      if (ttService() === 'matrix') { // Settings -> TomTom service: Matrix (the old path: 3 time slices)
        banner('Asking TomTom for travel times (Matrix, 3 time slices)…', 'busy');
        got = await Providers.getMatricesOrEstimate(points, input.departAtISO, s.tomtomKey, { force: replan });
        got.orderEstimated = !!got.estimated;
      } else { // the Routing API: learned / fetched table, order, then check the chosen route (TravelTimes)
        routed = await routingPlan(input, departAt, replan ? prevNoDetour : false);
        got = { matrices: routed.matrices, calls: routed.requests, fromCache: false, partial: false, estimated: routed.estimated, orderEstimated: routed.estimated };
      }
      const prevPlan = replan ? curPlan() : null; // a replan keeps the stops already done on top
      const carryLegs = prevPlan ? carriedLegs(prevPlan) : null; // the leg being driven stays held after this PLAN (End day km)
      const prevCtxPlaces = replan && S.plan ? S.plan.ctx.places : null; // (the fuel station lives there)
      // the run's day = local date it departed; a replan stays in its run's day (even past midnight)
      const dayKey = replan && planDayKey() ? planDayKey() : DL.dateKey(departAt.getTime());
      const fetchedAt = new Date().toISOString();
      got.matrices.forEach((x) => { if (!x.fetchedAt) x.fetchedAt = fetchedAt; });
      const msgAt = S.plan && S.plan.ctx && S.plan.ctx.msgAt && replan ? S.plan.ctx.msgAt : {}; // MSG taps of the day (look-ahead rule)
      const skipAck = S.plan && S.plan.ctx && S.plan.ctx.skipAck && replan ? S.plan.ctx.skipAck : []; // skips OK'd on the notice (kept stops keep their key)
      S.plan = { ctx: { start, end, jobs, places, departAtISO: input.departAtISO, matrices: got.matrices, dayKey, msgAt, skipAck }, noDetour: replan ? prevNoDetour : false, idx: 0, prompt: null, shiftMs: 0, alt: null, provider: { calls: got.calls, fromCache: got.fromCache, partial: !!got.partial, estimated: !!got.estimated, estimatedOrder: !!got.orderEstimated, refused: !!(routed ? routed.down : got.estimated), downStatus: routed ? (routed.down ? routed.down.status : null) : (got.error ? got.error.status : null), noRoute: S.tt.noRoute > noRoute0, service: ttService() } };
      if (routed) { S.plan.result = routed.res; S.plan.idx = 0; S.plan.alt = null; } else solveFresh();
      S.plan.afterConflicts = (S.plan.result && S.plan.result.afterConflicts) || []; // After rules left out (the red banner)
      if (jobs !== allJobs) S.plan.ctx.jobs = allJobs; // lookups by job id still find the whole job (the solve above used the trimmed copy)
      if (carryLegs) S.plan.ctx.carryLegs = carryLegs;
      if (prevPlan) {
        S.plan.result.plans = S.plan.result.plans.map((p) => compose(prevPlan, p));
        // a done second visit ('<place>#2') kept on top is not in this solve's stop set: give it its place too (item 41)
        S.plan.result.plans.forEach((p) => addVisitPlaces(S.plan.ctx.places, p.stops.map((s) => s.placeId)));
        await keepFuelAfterReplan(prevPlan, prevCtxPlaces, points); // silent: the chosen station only, no Places calls
      }
      if (got.estimated) banner(null); // the one TomTom notice / the "Estimated order" header say it; no second banner
      else if (routed) { S.planBanner = { sess: S.tt.planSess, live: !!routed.live, checked: !!routed.checks, text: null }; planBannerShow(); }
      if (routed && routed.runnerUp && routed.runnerUp.switched) toast(TT.fasterText(routed.runnerUp.saveSec, 'today')); // the runner-up ends sooner
      if (!routed && !got.estimated) banner('Travel times: TomTom Matrix — ' + (got.fromCache ? 'from session cache (0 calls)' : got.calls + ' calls') + (got.partial ? ' · some legs missing, treated as very long' : '') + '.', 'info', null, { autoCloseMs: TT_BANNER_MS });
      S.loc.origin = null; S.loc.lastAt = null; S.loc.reason = null;
      // the first leg was just fetched live from where you are (depart now): it is the live re-time, no second request
      const firstLive = routed && routed.firstLegLive && S.startSel === 'gps' && departAt.getTime() <= Date.now() + 60000 ? routed.firstLegLive : null;
      if (firstLive) {
        const p0 = curPlan(), nx = p0 && p0.stops.find((x) => !x.status), now = Date.now();
        if (nx && nx.placeId === firstLive.placeId) { S.loc.origin = { placeId: nx.placeId, lat: start.lat, lng: start.lng, arriveMs: now + firstLive.sec * 1000, usedAt: now }; S.tt.lastLiveAt = now; }
      }
      retimeNow(); // the shared timing path (the lunch break included)
      logPlan(replan, { start, departAt, places, points, matrices: got.matrices, jobs: Solver.buildStops(jobs, places).jobs });
      S.tab = 'route';
      await savePlan(); // after the tab switch, so a restore reopens the Route tab
    } catch (e) {
      banner(e.message || String(e), 'error');
    } finally {
      S.busy = false;
      render();
      wake.sync({ retry: true }).then(paintWake); // after PLAN: keep the screen on while the day runs
      const sess = S.tt.planSess;
      const first = S.tab === 'route' && S.plan && !(S.loc.origin && S.tt.lastLiveAt != null && Date.now() - S.tt.lastLiveAt < 5000)
        ? refreshFromLocation({ trigger: 'plan', sess }) : null; // the Route tab's first re-time is part of this PLAN
      Promise.resolve(first).catch(() => {}).then(() => {
        if (S.planBanner && S.planBanner.sess === sess) planBannerShow(); // its request (if one was sent) is in the number
        if (S.tt.planSess === sess) S.tt.planSess = null;
      });
    }
  }

  // PLAN with the Routing API (TravelTimes): the table for the plan's bucket (learned -> other bucket -> fetched), or live for
  // 5 stops or fewer; ORDER with the existing solver; CHECK the chosen order's legs at their planned departures (a live table too);
  // >15% off -> one re-solve (+ one check of a changed order); then the runner-up (#2) is checked once and kept only when it ends
  // more than a minute earlier (routed.runnerUp). Never mixed: a pair with no real time = the order on estimates for all.
  // Returns {res (solver result, plans timed on the timing table), matrices, estimated, requests, checks, live, firstLegLive}.
  let lastRouted = null; // the last routingPlan's request split {table, check, runnerUp, reused}: WaypointDebug only, never saved
  async function routingPlan(input, departAt, noDetour, po) {
    po = po || {}; // the preview: po.startPid (its start place), po.timed (tomorrow's lunch rule)
    const nowMs = Date.now(), t0 = departAt.getTime();
    // TomTom Routing is paced to one request start every 300 ms (Providers.createLimiter): a batch of more than 4 waits in its queue,
    // so the PLAN notice counts it ("Getting travel times 5 of 42…"); it goes when the PLAN's banner takes its place
    const progress = (d, n) => { if (n > 4) banner('Getting travel times ' + d + ' of ' + n + '…', 'busy'); };
    banner('Getting travel times…', 'busy');
    const sess = S.tt.planSess || (S.tt.planSess = TT.planSession());
    const r = await TT.planRoute({
      Solver, input: Object.assign({}, input, { noDetour }), nowMs, mem: S.mem, fetchLeg: planFetch(sess), seen: sess.learned, onProgress: progress,
      start: nodeOf('__start__', input.start, po.startPid !== undefined ? po.startPid : S.startSel !== 'gps' ? S.startSel : null),
      end: nodeOf('__end__', input.end, input.end.id),
      nodeOfStop: (pid) => nodeOf(pid, Solver.placeOf(input.places, pid), baseId(pid)), // a second visit = the same saved place (0 s, no request)
      timed: po.timed || ((p) => LunchBreak.applyBreak(p, curLunch(), S.settings, Date.now())),
    });
    saveMemory();
    lastRouted = { table: r.tableRequests, check: r.checkRequests, runnerUp: r.runnerUp, reused: sess.reused, checks: r.checks, solves: r.solves }; // smokes only (memory)
    let firstLegLive = null; // the plan's first leg, fetched for "now" from the start (live table, or the check of a plan departing now)
    const p0 = !r.res.error && r.res.plans[0];
    if (p0 && p0.order.length && !r.estimated && t0 <= nowMs + 60000) {
      const j = r.stopIds.indexOf(p0.order[0]) + 1;
      if (!r.matrices[0].est[0][j]) firstLegLive = { placeId: p0.order[0], sec: r.matrices[0].m[0][j] };
    }
    return Object.assign({}, r, { firstLegLive });
  }

  // ---------- PLAN FOR TOMORROW (preview.js) ----------
  // PLAN on a day whose record is closed: the same solver and rules (First stop / After / urgent; parked jobs out; today's skips
  // not applied) over every pending job, from the chosen start (current position -> home), departing 09:00 tomorrow (Malaysia):
  // TomTom gets that departAt (typical times), the learned buckets use the same clock, the requests count like any PLAN. Saved
  // under meta/planPreview (one at a time, replaced by the next); never a day record; the closed record is not touched. The Route
  // tab shows it with every control disabled until a PLAN on a date without a record makes the live plan (and drops it).
  const previewShowing = () => Preview.showing(S.preview, S.days, DL.dateKey(Date.now()));
  async function dropPreview() {
    S.preview = null;
    try { await WPStore.remove('meta', Preview.STORE_KEY); } catch (e) { /* the next PLAN replaces it anyway */ }
  }
  async function doPreview() {
    const s = S.settings;
    banner(null);
    if (!s.tomtomKey) { banner('TomTom API key missing — add it in Settings. (Travel times come from the TomTom Routing API.)', 'error'); return; }
    const end = S.places[S.endSel];
    if (!end) { banner('Pick an end place.', 'error'); return; }
    const date = Preview.nextDate(DL.dateKey(Date.now())), t0 = Preview.departMs(date);
    const jobs = JSON.parse(JSON.stringify(Preview.jobsFor(S.jobs)));
    const stopIds = Solver.buildStops(jobs, S.places).stopIds;
    if (!stopIds.length) { toast('No pending jobs to plan.'); return; }
    if (stopIds.length > Solver.MAX_STOPS) { banner('Too many stops: ' + stopIds.length + ' distinct places (max ' + Solver.MAX_STOPS + '). Park some jobs first.', 'error'); return; }
    const sp = Preview.startPlace(S.startSel, S.places);
    if (!sp) { banner('Pick a start place.', 'error'); return; }
    S.busy = true;
    S.tt.planSess = TT.planSession(); S.planBanner = null;
    if (S.tab === 'plan') render();
    const sess = S.tt.planSess;
    try {
      const start = { lat: sp.lat, lng: sp.lng };
      const places = addVisitPlaces(JSON.parse(JSON.stringify(S.places)), stopIds);
      const input = { start, end, jobs, places, departAtISO: iso(t0), noDetour: false };
      const lunch = LunchBreak.fresh(date); // tomorrow's break: assumed as on any morning plan (today's state never carries over)
      const timed = (p) => LunchBreak.applyBreak(p, lunch, S.settings, t0);
      let res, matrices, estimated = false, routed = null;
      if (ttService() === 'matrix') {
        banner('Asking TomTom for travel times (Matrix, 3 time slices)…', 'busy');
        const got = await Providers.getMatricesOrEstimate(Solver.pointsFor(input), input.departAtISO, s.tomtomKey, { force: false });
        matrices = got.matrices; estimated = !!got.estimated;
        res = Solver.solve(Object.assign({}, input, { matrices }));
      } else {
        routed = await routingPlan(input, new Date(t0), false, { startPid: sp.id, timed });
        res = routed.res; matrices = routed.matrices; estimated = !!routed.estimated;
      }
      if (res.error || !res.plans || !res.plans.length) throw new Error(res.error || 'No pending jobs to plan.'); // (an existing text: no new words)
      const p0 = res.plans[0];
      p0.model.matrices = matrices;
      if (p0.model && Array.isArray(p0.model.stopIds)) { p0.model.coords = p0.model.coords || {}; p0.model.stopIds.forEach((pid) => { const q = places[pid] || places[baseId(pid)]; if (q && !p0.model.coords[pid]) p0.model.coords[pid] = { lat: q.lat, lng: q.lng }; }); }
      const plan = timed(Solver.retime(p0, -1, iso(t0)));
      const used = {};
      plan.stops.forEach((x) => { const q = places[x.placeId] || places[baseId(x.placeId)]; if (q) used[x.placeId] = q; });
      S.preview = Preview.make({ date, nowMs: Date.now(), plan, places: used, jobs, end: { id: end.id, name: end.name, lat: end.lat, lng: end.lng }, estimated });
      await WPStore.set('meta', Preview.STORE_KEY, S.preview); // replaces any earlier preview
      saveMemory();
      if (estimated) banner(null);
      else if (routed) { S.planBanner = { sess, live: !!routed.live, checked: !!routed.checks, text: null }; planBannerShow(); }
      if (routed && routed.runnerUp && routed.runnerUp.switched) toast(TT.fasterText(routed.runnerUp.saveSec, 'tomorrow'));
      S.tab = 'route';
      if (S.plan) await savePlan();
    } catch (e) {
      banner(e.message || String(e), 'error');
    } finally {
      S.busy = false;
      if (S.tt.planSess === sess) S.tt.planSess = null;
      render();
    }
  }

  // ---------- plan state: persistence, live re-timing, re-solving from the cached matrices ----------
  // S.plan = { ctx:{start,end,jobs,places,departAtISO,matrices}, noDetour, idx, prompt, alt, provider,
  //            result:{plans:[plan,...]} }.  plan = solver plan + per-stop status ('done'|'skipped') / doneAt + plan.model.
  // Invariant: plan.model.matrices === ctx.matrices (the matrices the current problem was solved with).
  const curPlan = () => (S.plan && S.plan.result && !S.plan.result.error && S.plan.result.plans[S.plan.idx]) || null;
  const iso = (ms) => new Date(ms).toISOString();

  function lastDoneIdx(plan, skipFuel) { // stop most recently marked done; -1 = none yet (= the start point)
    let best = -1, bt = -1;
    plan.stops.forEach((s, i) => { if (s.status === 'done' && !(skipFuel && s.fuel)) { const t = Date.parse(s.doneAt) || 0; if (t >= bt) { bt = t; best = i; } } });
    return best;
  }

  // done/skipped stops stay at the top (old order); the freshly solved stops follow
  function compose(oldPlan, plan0) {
    // a stop reached (or flagged "no auto-reach", or with a navigation tap) but not done keeps that state through a re-solve;
    // so does the end point's navigation tap
    let plan = oldPlan ? Object.assign({}, plan0, { stops: Reached.keepStateOf(oldPlan.stops, plan0.stops) }) : plan0;
    if (oldPlan && oldPlan.endNavStartedAt != null) plan = Object.assign({}, plan, { endNavStartedAt: oldPlan.endNavStartedAt });
    // item 53: delivery lines a skip took off a pending stop stay with that stop through PLAN (Undo skip puts them back)
    const skipHeld = {};
    (oldPlan ? oldPlan.stops : []).forEach((s) => { if (!s.status && Array.isArray(s.skipHeld) && s.skipHeld.length) skipHeld[s.placeId] = s.skipHeld; });
    if (Object.keys(skipHeld).length) plan = Object.assign({}, plan, { stops: plan.stops.map((s) => (!s.status && skipHeld[s.placeId] ? Object.assign({}, s, { skipHeld: JSON.parse(JSON.stringify(skipHeld[s.placeId])) }) : s)) });
    const hist = oldPlan ? oldPlan.stops.filter((s) => s.status) : [];
    if (!hist.length) return plan;
    const t0 = oldPlan.model.t0ms;
    return Object.assign({}, plan, {
      order: hist.map((s) => s.placeId).concat(plan.order),
      stops: hist.map((s) => Object.assign({}, s)).concat(plan.stops),
      model: Object.assign({}, plan.model, { t0ms: t0 }),
      totalSec: Math.round((plan.endArrival - t0) / 1000),
    });
  }

  function solveFresh() { // PLAN: solve the whole problem held in ctx
    const P = S.plan, c = P.ctx;
    P.result = Solver.solve({ start: c.start, end: c.end, jobs: c.jobs, places: c.places, matrices: c.matrices, departAtISO: c.departAtISO, noDetour: P.noDetour });
    P.idx = 0; P.alt = null;
  }

  // Re-solve what is left (not done / skipped) from where we are, using the plan's OWN matrices — no API call.
  function resolveRemaining(opts) {
    opts = opts || {}; // opts.shiftMs: start the re-solve later/earlier (live-location offset)
    const P = S.plan, plan = curPlan(), m = plan.model;
    const from = lastDoneIdx(plan, true); // the fuel stop has no row in the matrices: anchor at the last real stop
    const live = new Set(plan.stops.filter((s) => !s.status).map((s) => baseId(s.placeId))); // saved places (a second visit = its place)
    const inModel = new Set(m.stopIds.map(baseId));
    let aIdx = 0, anchor = { lat: m.start.lat, lng: m.start.lng }; // where we are: last done stop, else the start
    if (from >= 0) {
      const pid = plan.stops[from].placeId, ix = m.stopIds.indexOf(pid), pl = S.places[pid] || P.ctx.places[pid];
      if (ix >= 0 && pl) { aIdx = ix + 1; anchor = { lat: pl.lat, lng: pl.lng }; }
    }
    const placesOf = (j) => (j.errandPlaceId ? [j.errandPlaceId]
      : (j.pickups || []).filter((p) => !p.done).map((p) => p.placeId).concat(j.deliveryPlaceId ? [j.deliveryPlaceId] : []));
    const jobs = planJobs(S.jobs.filter((j) => !j.status || j.status === 'pending').filter((j) => {
      const ps = placesOf(j); // only jobs the cached matrices cover, with something still to do at a live stop
      return ps.length && ps.every((p) => inModel.has(p)) && ps.some((p) => live.has(p));
    }), plan);
    const stopIds = Solver.buildStops(jobs, S.places).stopIds;
    addVisitPlaces(P.ctx.places, stopIds);
    const mi = (key) => { const x = m.stopIds.indexOf(key); return x >= 0 ? x : m.stopIds.findIndex((y) => baseId(y) === baseId(key)); }; // same coordinates
    const idxList = [aIdx].concat(stopIds.map((pid) => mi(pid) + 1), [m.stopIds.length + 1]);
    const matrices = Solver.reindexMatrices(m.matrices, idxList);
    const now = Date.now();
    const at = (from >= 0 ? now : Math.max(now, Date.parse(P.ctx.departAtISO))) + (opts.shiftMs || 0);
    const respect = opts.respect != null ? opts.respect : !!m.respectClosed;
    const sIn = { start: anchor, end: { lat: m.end.lat, lng: m.end.lng }, jobs, places: S.places, departAtISO: iso(at), noDetour: P.noDetour, respectClosedWindows: respect };
    let res;
    if (P.provider && P.provider.estimatedOrder) { // the plan was ordered on estimates: never mix when ordering again
      const pts = Solver.pointsFor(Object.assign({}, sIn, { matrices: [] }));
      const ordM = [{ departAt: iso(at), m: pts.map((a, i) => pts.map((b, j) => (i === j ? 0 : Budget.estSec(a, b)))) }];
      res = Solver.solve(Object.assign({}, sIn, { matrices: ordM }));
      if (!res.error) res = Object.assign({}, res, { plans: res.plans.map((p) => Solver.evaluate(Object.assign({}, sIn, { matrices }), p.order)) });
    } else res = Solver.solve(Object.assign({}, sIn, { matrices }));
    return { res, jobs: JSON.parse(JSON.stringify(jobs)), anchor, matrices, departAtISO: iso(at), from };
  }

  function adoptResult(r) { // make a resolveRemaining() result the current plan (done stops stay on top)
    const P = S.plan, old = curPlan();
    P.result = { plans: r.res.plans.map((p) => compose(old, p)), error: null, stats: r.res.stats, stopIds: r.res.stopIds };
    P.idx = 0; P.alt = null; P.shiftMs = 0;
    P.ctx = Object.assign({}, P.ctx, { start: r.anchor, jobs: r.jobs, matrices: r.matrices, departAtISO: r.departAtISO });
    P.result.plans = P.result.plans.map((p) => carryFuel(old, p)); // the fuel stop (if any) survives a re-solve from the cache
  }

  async function reSolveFromCache() { // No-detour toggle
    const r = resolveRemaining({});
    if (r.res.error) banner(r.res.error, 'error');
    else { adoptResult(r); S.loc.origin = null; retimeNow(); banner('Re-solved from cached travel times — 0 API calls.', 'info'); await logReplanVia('no-detour'); }
    await savePlan();
    render();
  }

  // Live re-timing from the last done stop (or the start) at the current time. Order never changes.
  // The live-location origin (S.loc.origin) only applies while it was measured for the CURRENT target (the next not-done
  // stop, or the end point once every stop is done / skipped) and is at most 5 minutes old.
  const END_ID = '__end__';
  const targetId = (plan) => { const nx = plan.stops.find((s) => !s.status); return nx ? nx.placeId : END_ID; };
  function originFor(plan, at) { // the last live TomTom time counts down until the next live re-time (Budget.originKept)
    const o = S.loc.origin, now = Date.now();
    if (!o || o.placeId !== targetId(plan) || at > now || !Budget.originKept(o, now)) return null;
    return { durationToNextSec: Math.max(0, (o.arriveMs - at) / 1000) };
  }
  // The ONE timing path: Solver.retime, then the driver's lunch break (assumed or real; LunchBreak.applyBreak), so the Route
  // ETAs, LATE, the end arrival and the WhatsApp ETA all see it.
  function timedPlan(plan, from, atIso, org) {
    ensureCoords(plan);
    return LunchBreak.applyBreak(Solver.retime(plan, from, atIso, org), curLunch(), S.settings, Date.now());
  }
  // a plan stored before model.coords existed: the stops' coordinates from the places (Solver.retime estimates a leg the table lacks)
  function ensureCoords(plan) {
    const m = plan && plan.model;
    if (!m || !Array.isArray(m.stopIds)) return;
    if (!m.coords) m.coords = {};
    m.stopIds.forEach((pid) => { if (m.coords[pid]) return; const p = S.places[pid] || (S.plan && S.plan.ctx.places[pid]) || S.places[baseId(pid)]; if (p && p.lat != null) m.coords[pid] = { lat: p.lat, lng: p.lng }; });
  }
  // block AH (road notes 87 / 91): a plan timed exactly as retimeNow would time it (lunch break, live origin), NOT saved: the
  // Alternatives cards. Untimed when it throws.
  function timedView(plan) {
    try {
      const from = lastDoneIdx(plan), now = Date.now();
      const at = from < 0 ? Math.max(now, Date.parse(S.plan.ctx.departAtISO)) : now;
      return timedPlan(plan, from, iso(at), originFor(plan, at));
    } catch (e) { return plan; }
  }
  // "Use this plan" (block AH): PLAN checked only #1 (and #2) live; the picked plan's legs are asked of TomTom at their planned
  // departures (an answer of the last 10 min for a departure within 10 min is reused: S.tt.recent), written into the plan's table,
  // then the plan is re-timed (lunch in) and saved (pickAlt; useAlt is the Avoid lunch card's). No key, TomTom out, Matrix mode or an order on estimates: re-timed only.
  async function pickAlt(i) {
    const P = S.plan;
    if (!P || S.busy || !P.result || !P.result.plans[i]) return;
    P.idx = i; P.alt = null;
    S.busy = true;
    render();
    try { await checkPicked(); } catch (e) { /* the stored figures stay */ }
    finally {
      S.busy = false;
      retimeNow();
      await savePlan();
      render();
    }
  }
  async function checkPicked() {
    const P = S.plan, plan = curPlan(), m = plan && plan.model;
    if (!m || !Array.isArray(m.stopIds) || !m.matrices || m.matrices.length !== 1) return;
    if (!S.settings.tomtomKey || ttService() === 'matrix' || S.tt.down || (P.provider && (P.provider.estimatedOrder || P.provider.estimated))) return;
    const q = timedView(plan), k = m.stopIds.length;
    const pend = q.stops.filter((x) => !x.status && !x.fuel && m.stopIds.indexOf(x.placeId) >= 0);
    if (!pend.length) return;
    const from = lastDoneIdx(q), now = Date.now();
    let at = from < 0 ? Math.max(now, Date.parse(P.ctx.departAtISO)) : now;
    const node = (ix) => (ix === 0 ? nodeOf('__start__', m.start, null) : ix === k + 1 ? nodeOf('__end__', P.ctx.end, P.ctx.end && P.ctx.end.id)
      : nodeOf(m.stopIds[ix - 1], Solver.placeOf(P.ctx.places, m.stopIds[ix - 1]) || S.places[baseId(m.stopIds[ix - 1])], baseId(m.stopIds[ix - 1])));
    const L = q.lunch, legs = [];
    let prev = 0;
    pend.concat([null]).forEach((x) => {
      const ix = x ? m.stopIds.indexOf(x.placeId) + 1 : k + 1;
      let dep = at;
      if (L && L.endMs != null && (L.beforePlaceId === (x ? x.placeId : null))) dep = Math.max(dep, L.endMs);
      const a = node(prev), b = node(ix);
      if (!(a.pid != null && a.pid === b.pid)) legs.push({ i: prev, j: ix, a, b, at: dep });
      if (x) at = x.departAt;
      prev = ix;
    });
    if (!legs.length) return;
    const sess = S.tt.planSess = TT.planSession();
    banner('Getting travel times…', 'busy');
    try {
      const got = await TT.checkLegs(legs.map((l) => ({ a: l.a, b: l.b, at: l.at })), planFetch(sess), S.mem, Date.now(),
        { onProgress: (d, n) => { if (n > 4) banner('Getting travel times ' + d + ' of ' + n + '…', 'busy'); }, seen: sess.learned });
      const sl = m.matrices[0];
      legs.forEach((l, n) => {
        const v = got.values[n];
        if (!v) return;
        sl.m[l.i][l.j] = v.s;
        if (sl.d && v.m != null) sl.d[l.i][l.j] = v.m;
        if (sl.est) sl.est[l.i][l.j] = false;
      });
      saveMemory();
    } finally {
      banner(null);
      if (S.tt.planSess === sess) S.tt.planSess = null;
    }
  }

  function retimeNow() { // also with nothing left to visit: the end arrival is then re-timed (from the last done stop, or the live origin)
    const P = S.plan, plan = curPlan();
    if (!plan) return false;
    const from = lastDoneIdx(plan), now = Date.now();
    const at = from < 0 ? Math.max(now, Date.parse(P.ctx.departAtISO)) : now; // before the planned departure: keep the planned times
    const org = originFor(plan, at);
    P.result.plans[P.idx] = timedPlan(plan, from, iso(at), org);
    S.timesFrom = org ? S.loc.origin.usedAt : null;
    P.alt = null; P.shiftMs = 0;
    return true;
  }

  // ---------- ETAs from the current location ----------
  // Geolocation fix under the shared rules (Geo.getFix). Without `prompt` it NEVER asks for permission (only if already
  // granted); a tap on the status line passes prompt. Returns {ok:true, lat, lng, accuracy} | {ok:false, code}.
  async function quickFix(prompt, fresh) { // fresh = no cached position (maximumAge 0)
    try {
      if (!navigator.geolocation) return { ok: false, code: 'unavailable' };
      if (navigator.permissions && navigator.permissions.query) {
        const st = await navigator.permissions.query({ name: 'geolocation' });
        if (st.state === 'denied' || (st.state !== 'granted' && !prompt)) return { ok: false, code: 'denied' };
      } else if (!prompt) return { ok: false, code: 'denied' };
      return await Geo.getFix(navigator.geolocation, { fresh: !!fresh });
    } catch (e) { return { ok: false, code: 'unavailable' }; }
  }
  // The LIVE RE-TIME. Fix -> ONE 1 x 1 routing request (fix -> next not-done stop, or the end point when every stop is done /
  // skipped; live traffic, depart now) -> first ETA = now + duration, later stops follow through the plan's own stop-to-stop
  // times and dwell (never the whole matrix again). No solver run, same order. Never blocks: on any failure it records WHY
  // (S.loc.reason) for the status line. opts.trigger (Budget.retimeDecision): 'plan' | 'done' | 'skip' | 'undo' | 'tap'
  // (always; these also bypass the 300 m "unmoved" rule), 'visible' | 'tick' (automatic: 5-min gap, stopped by the daily
  // guard), 'edit' (fuel added / removed: 5-min gap). A GPS-watch position never comes here. opts.prompt = may ask for permission.
  async function refreshFromLocation(opts) {
    if (previewShowing()) return; // Plan for tomorrow is showing: nothing on it can be done, reached, skipped or moved
    opts = opts || {};
    const P = S.plan, L = S.loc;
    if (!P || L.busy) return;
    if (routeClosed()) return; // a closed day with no plan since: no live times, no routing request
    const plan0 = curPlan();
    if (!plan0) return;
    if (S.tt.planSess && opts.sess !== S.tt.planSess) return; // a PLAN is still counting its own requests (seconds)
    if (!liveDue(opts.trigger || 'visible')) return;
    opts.force = Budget.isAlways(opts.trigger);
    const nx0 = plan0.stops.find((s) => !s.status), tid = targetId(plan0);
    const target = nx0 ? (S.places[nx0.placeId] || P.ctx.places[nx0.placeId]) : P.ctx.end;
    if (!target) return;
    L.busy = true; L.lastAt = Date.now();
    paintTimesLine(); // "getting location…" while the fix is fetched (e.g. location just came back on)
    const fail = async (reason) => {
      L.reason = reason;
      // denied, or a live origin older than 5 min: fall back to the last DONE (a fresher origin may still stand)
      if (L.origin && (reason === 'denied' || !Budget.originKept(L.origin, Date.now()))) { L.origin = null; if (S.plan === P) { retimeNow(); await savePlan(); } }
      if (S.tab === 'route') render();
    };
    try {
      const fix = opts.fix || await quickFix(!!opts.prompt); // opts.fix = a position the GPS watch / the foreground fix already took
      if (fix && fix.ok && !opts.fix) S.loc.lastFix = Object.assign({ at: Date.now() }, fix); // the latest fix (navigation taps, proof stamps)
      if (S.plan !== P) return;
      if (!fix.ok) return await fail(fix.code === 'denied' ? 'denied' : 'nofix');
      if (!opts.fix) autoReachCheck(fix); // every GPS update: auto-Reached when the rules in Reached.autoReachTarget hold (takeFix did it already)
      { const c0 = curPlan(), n0 = c0 && c0.stops.find((s) => !s.status); if (n0 && n0.reachedAt != null) { L.reason = null; L.origin = null; S.timesFrom = null; return; } } // on site: no routing to where we already are
      const o = L.origin && L.origin.placeId === tid ? L.origin : null;
      const verdict = Solver.judgeFix(fix, o && { lat: o.lat, lng: o.lng }, target, { force: !!opts.force });
      if (verdict === 'ignore') return await fail('nofix');
      if (verdict === 'unmoved') { o.usedAt = Date.now(); L.reason = null; S.timesFrom = o.usedAt; if (S.tab === 'route') render(); return; }
      let dur = 0;
      if (verdict === 'route') {
        if (navigator.onLine === false) return await fail('offline');
        try {
          const now0 = Date.now();
          const leg = opts.sess ? planFetch(opts.sess) : ttLeg; // the PLAN's re-time: an identical request it already sent is not sent again
          const r = await leg({ lat: fix.lat, lng: fix.lng }, { lat: target.lat, lng: target.lng }, null); // ONE request, depart now
          if (!r || r.seconds == null) throw new Error('no duration');
          dur = r.seconds;
          // a sample only between two saved places (the fix within 150 m of one); typical time when TomTom returns it
          const a = nodeOf('fix', fix, null), b = nodeOf('target', target, nx0 ? nx0.placeId : (P.ctx.end && P.ctx.end.id));
          TT.remember(S.mem, a, b, now0, r, now0, opts.sess ? opts.sess.learned : null); saveMemory(); // a sample only between saved places, only a typical time, once per pair per PLAN
        } catch (e) { return await fail(navigator.onLine === false || /network error/i.test(e.message || '') ? 'offline' : 'routing'); }
      }
      const cur = S.plan === P ? curPlan() : null;
      if (!cur || targetId(cur) !== tid) return; // the plan moved on while we waited
      const hadAlt = !!P.alt, now = Date.now();
      L.origin = { placeId: tid, lat: fix.lat, lng: fix.lng, arriveMs: now + dur * 1000, usedAt: now };
      L.reason = null;
      // (estimated legs further ahead keep their "est." until the next PLAN)
      if (S.plan !== P) return;
      retimeNow();
      if (hadAlt && cur.stops.some((s) => !s.status)) computeAvoidLunch(); // the Avoid-lunch delta follows the new times
      await savePlan();
      if (S.tab === 'route') render();
    } finally { L.busy = false; paintTimesLine(); }
  }
  // Location allowed again (permission flips to granted): fetch a fix at once; the line says "getting location…" meanwhile.
  function watchLocationPermission() {
    try {
      if (!navigator.permissions || !navigator.permissions.query) return;
      navigator.permissions.query({ name: 'geolocation' }).then((st) => {
        st.addEventListener('change', () => { if (st.state === 'granted' && S.plan) refreshFromLocation({ trigger: 'visible' }); });
      }).catch(() => {});
    } catch (e) { /* not supported */ }
  }
  // repaint only the status line (no full render): keeps it in step with S.loc.busy / reason
  function paintTimesLine() {
    const el = document.getElementById('timesFrom'), plan = curPlan();
    if (!el || !plan) return;
    el.textContent = timesLineFor(plan);
  }
  // The status line: "On site at <name> since 14:10" while a stop is reached and not done, else where the times come from.
  function timesLineFor(plan) {
    const lb = curLunch();
    if (LunchBreak.phase(lb, S.settings, Date.now()) === 'active') return 'Lunch break until ' + fmt(LunchBreak.untilMs(lb, S.settings));
    const os = Reached.onSiteStop(plan.stops);
    if (os) return 'On site at ' + dName(((S.places[os.placeId] || (S.plan && S.plan.ctx.places[os.placeId])) || {}).name || '') + ' since ' + fmt(os.reachedAt);
    const di = lastDoneIdx(plan);
    return Solver.timesLine({ liveAt: S.timesFrom, lastDoneAt: di >= 0 ? Date.parse(plan.stops[di].doneAt) : null, reason: S.loc.reason, busy: S.loc.busy });
  }

  // "Avoid lunch": re-solve what is left with closed windows respected (arrival inside a window waits it out)
  function computeAvoidLunch() {
    const P = S.plan, cur = stripFuel(curPlan()); // compare like with like: the alternative is solved without the fuel stop
    const from0 = lastDoneIdx(cur), at0 = from0 >= 0 ? Date.now() : Math.max(Date.now(), Date.parse(P.ctx.departAtISO));
    const org = originFor(cur, at0);
    const base = timedPlan(cur, from0, iso(at0), org); // current plan, timed from the same place and moment (live origin included)
    let shiftMs = 0;
    if (org) { // the alternative is solved from the last done stop: shift it by what the live fix changed for the next stop
      const b0 = timedPlan(cur, from0, iso(at0)), n0 = b0.stops.find((s) => !s.status), n1 = base.stops.find((s) => !s.status);
      if (n0 && n1) shiftMs = n1.arriveAt - n0.arriveAt;
    }
    const r = resolveRemaining({ respect: true, shiftMs });
    const alt = r.res.plans && r.res.plans[0] && LunchBreak.applyBreak(r.res.plans[0], curLunch(), S.settings, Date.now()); // the same lunch break as the current plan
    if (r.res.error || !alt) { P.alt = { ok: false, message: 'No feasible alternative: ' + (r.res.error || 'nothing left to re-plan') + '.' }; return; }
    if (alt.violations.length) { P.alt = { ok: false, message: 'No feasible alternative: avoiding the closed windows would break a time window (' + alt.violations[0] + ').' }; return; }
    P.alt = { ok: true, r, plan: alt, deltaMs: alt.endArrival - base.endArrival, baseEnd: base.endArrival };
  }
  async function useAlt() {
    adoptResult(S.plan.alt.r);
    S.loc.origin = null;
    retimeNow();
    await logReplanVia('avoid-lunch');
    await savePlan();
    banner('Using the avoid-lunch plan (closed windows respected).', 'info');
    render();
  }

  // ---- persistence: the plan survives closing the app and the service-worker reload ----
  function planSnapshot() {
    const P = S.plan, plan = curPlan();
    if (!P || !plan) return null;
    return {
      v: 1, savedAt: new Date().toISOString(), tab: S.tab, jobsChanged: !!P.jobsChanged, manualOrder: !!P.manualOrder, noDetour: P.noDetour, provider: P.provider || null, ctx: P.ctx, afterConflicts: P.afterConflicts || [],
      plan: Object.assign({}, plan, { model: Object.assign({}, plan.model, { matrices: null }) }), // matrices are stored once, in ctx
    };
  }
  async function savePlan() {
    if (Native.inShell) Native.reached.keep(reachedOpenIds()); // an arrival notification goes once its stop is done / skipped / not reached
    const snap = planSnapshot();
    if (!snap) return WPStore.remove('plan', 'current');
    return WPStore.set('plan', 'current', snap);
  }
  async function restorePlan() {
    let snap = null;
    try { snap = await WPStore.get('plan', 'current'); } catch (e) { snap = null; }
    if (!snap || snap.v !== 1 || !snap.plan || !snap.plan.model || !snap.ctx || !snap.ctx.matrices) return;
    snap.plan.model.matrices = snap.ctx.matrices;
    if (snap.ctx.places) addVisitPlaces(snap.ctx.places, snap.plan.stops.map((s) => s.placeId)); // repairs a plan saved without a done '#2' place (item 41)
    if (snap.savedAt && DayLog.dateKey(Date.parse(snap.savedAt)) !== DayLog.dateKey(Date.now())) { // a plan carried over to another day starts fresh
      snap.plan.stops = snap.plan.stops.map((s) => (s.status ? s : Reached.carryForward(s)));
      delete snap.plan.endNavStartedAt; // the end point's navigation tap belongs to that day too
    }
    S.plan = {
      ctx: snap.ctx, noDetour: !!snap.noDetour, jobsChanged: !!snap.jobsChanged, manualOrder: !!snap.manualOrder, idx: 0, prompt: null, shiftMs: 0, alt: null, provider: snap.provider || null, afterConflicts: Array.isArray(snap.afterConflicts) ? snap.afterConflicts : [],
      result: { plans: [snap.plan], error: null, stats: null, stopIds: snap.plan.model.stopIds },
    };
    if (['plan', 'route', 'places', 'settings'].includes(snap.tab)) S.tab = snap.tab;
  }
  async function clearPlan() {
    S.plan = null; S.loc.origin = null; S.loc.reason = null; S.timesFrom = null;
    await WPStore.remove('plan', 'current');
    banner(null);
    render();
  }

  // ---------- DAY LOG: record events, undo, close (model + maths live in daylog.js) ----------
  const DL = DayLog;
  const saveDay = (d) => { // activity merged into a closed record: its stored totals are recomputed
    if (d.closed) { try { DL.refreshTotals(d, S.jobs, S.places); } catch (e) { /* totals are a cache */ } }
    return WPStore.set('daylogs', d.date, d);
  };
  const bgSaveDay = (d) => { saveDay(d).catch(() => {}); };

  async function loadDays() {
    try { await DL.runRepairOnce(WPStore, S.jobs, S.places, new Date().toISOString()); } catch (e) { /* repair retries next launch */ }
    try { // once: the 27 Nov 2026 record moves to the navigation-tap day start (DayLog.repair27Nov); what it computed is printed + kept
      const r27 = await DL.runNov27RepairOnce(WPStore, S.jobs, S.places, new Date().toISOString());
      if (r27 && r27.changed) {
        const d27 = await WPStore.get('daylogs', '2026-11-27'), sp27 = d27 ? Reached.splitOfSummary(DL.summarise(d27, S.jobs, S.places), Date.now()) : null;
        r27.betweenMin = sp27 ? sp27.totals.betweenMin : null; r27.driveMin = sp27 ? sp27.totals.driveMin : null;
        const flag = await WPStore.get('meta', 'nov27Repair');
        if (flag) await WPStore.set('meta', 'nov27Repair', Object.assign({}, flag, { result: r27 }));
        console.log('[waypoint] 27 Nov repair: Started ' + DL.fmtTime(r27.startedAt) + ', ' + DL.fmtDur(r27.hoursOutMin) + ' out, ' + DL.fmtDur(r27.betweenMin) + ' between stops (was Started '
          + (r27.before && r27.before.startedAt != null ? DL.fmtTime(r27.before.startedAt) : '—') + ', ' + DL.fmtDur(r27.before && r27.before.hoursOutMin) + ' out)');
      }
    } catch (e) { /* retried next launch */ }
    S.days = {};
    (await WPStore.list('daylogs')).forEach((d) => { if (d && d.date && Array.isArray(d.events)) S.days[d.date] = d; });
    for (const k of DL.pruneDates(Object.keys(S.days), DL.dateKey(Date.now()))) { delete S.days[k]; await WPStore.remove('daylogs', k); } // keep 120 days
  }
  // The local date of the current plan run (the date it departed; a replan keeps its run's date).
  const planDayKey = () => (S.plan && S.plan.ctx ? (S.plan.ctx.dayKey || DL.dateKey(Date.parse(S.plan.ctx.departAtISO))) : null);
  // The record activity at nowMs belongs to: the current run's date (even past midnight), else that moment's local date.
  // A closed record is NOT reopened: the activity is merged into it. create=false never makes a record.
  function dayFor(nowMs, create) {
    const key = DL.activityKey(nowMs, planDayKey());
    if (S.days[key] || !create) return S.days[key] || null;
    return DL.recordFor(S.days, key, S.settings.driverName || 'Calvin');
  }
  const openDayKey = () => DL.openDayKey(S.days, planDayKey());
  function endDayTap() { // End day closes the open day whenever it is tapped; with nothing open it saves nothing
    const k = openDayKey();
    if (k) openSummary(k, { recap: true }); else toast('Nothing to close — no open day with activity.'); // one tap: the summary, the recap at its top, Close day in it
  }
  // The recap (what was done today, what is still with him): ARRIVED's own sheet, and the top of the summary End day opens
  function recapBlocks(s) {
    const hm = Clock.hm;
    const block = (id, title, rows, empty) => h('div', { class: 'card sum-sec recap-sec', id }, h('div', { class: 'eyebrow' }, title + ' (' + rows.length + ')'),
      rows.length ? rows : h('div', { class: 'muted' }, empty));
    const row = (text, t) => h('div', { class: 'sum-line' }, h('div', { class: 'sl-main' }, text), t != null ? h('div', { class: 'sl-time' }, hm(t)) : null);
    const withRows = s.stillWithYou.map((r) => row((si(r.item) || '(item)') + (r.to ? ' → ' + r.to : '')));
    return [
      block('recapDelivered', 'Delivered', s.delivered.map((d) => row((si(d.item) || '(item)') + ' - ' + d.place, d.t)), 'No deliveries'),
      block('recapCollected', 'Collected', s.collected.map((c) => row((si(c.item) || '(item)') + ' - ' + c.place, c.t)), 'Nothing collected'),
      block('recapErrands', 'Errands', s.errands.map((e) => row((e.item || 'Errand') + ' - ' + e.place, e.t)), 'No errands'),
      h('div', { class: 'card sum-sec inhand recap-sec', id: 'recapWithYou' }, h('div', { class: 'eyebrow' }, 'Still with you'),
        withRows.length ? withRows : h('div', { class: 'muted', id: 'recapNothing' }, 'Nothing is with you.'))];
  }
  // what was with the driver at the day's close (now, while it is open): the summary's own rule (OnBoard.summaryExtra)
  function dayExtra(day) {
    const closeMs = day.closed ? (Date.parse(day.closedAt != null ? day.closedAt : day.endedAt) || Date.now()) : Date.now();
    return OnBoard.summaryExtra(boardState(), closeMs, DL.dayStartMs(day.date), DL.dayStartMs(DL.addDaysKey(day.date, 1)));
  }
  // ARRIVED at the end point: its own sheet with what was done today (deliveries, collections, errands) and what is still with
  // him (the signed DOs included), or that nothing is. "Day summary" opens the full summary (Close day is there).
  function openDayRecap(date) {
    const day = S.days[date];
    if (!day) return;
    const s = DL.summarise(day, S.jobs, S.places, dayExtra(day));
    const sh = openSheet('Today · ' + DL.fmtDate(date));
    sh.sheet.id = 'dayRecap';
    sh.body.append(...recapBlocks(s),
      h('div', { class: 'sticky-actions' },
        h('button', { id: 'recapClose', type: 'button', onclick: sh.close }, 'Close'),
        h('button', { class: 'primary', id: 'recapSummary', type: 'button', onclick: () => { sh.close(); openSummary(date); } }, 'Day summary')));
  }
  async function reopenDay(day) { // undo of "Close day": carried / dropped jobs go back exactly as they were
    const changed = DL.reopenDay(day, S.jobs, new Date().toISOString());
    for (const j of changed) await saveJob(j);
    await saveDay(day);
  }

  async function logReplanVia(via) { // "No detour" / "Avoid lunch" re-solves count as replans in the day log
    try {
      const d = dayFor(Date.now(), false);
      if (!d) return;
      DL.recordReplan(d, { nowIso: new Date().toISOString(), via });
      bgSaveDay(d);
    } catch (e) { /* never break planning */ }
  }

  function logPlan(replan, o) {
    try {
      const now = Date.now(), day = dayFor(now, true);
      const plan = curPlan();
      const order = plan ? plan.order : [];
      let pk = { plannedKm: null, plannedDriveMin: null };
      if (!day.planSnapshot && plan) {
        const seq = [o.start].concat(order.map((id) => o.places[id]).filter(Boolean).map((p) => ({ lat: p.lat, lng: p.lng })));
        pk = DL.plannedFromMatrices(o.matrices, o.points, seq, o.departAt.getTime());
      }
      DL.recordPlan(day, { nowIso: new Date(now).toISOString(), replan: !!replan, start: o.start, departAtIso: o.departAt.toISOString(), jobs: o.jobs, places: o.places, stopOrder: order, plannedKm: pk.plannedKm, plannedDriveMin: pk.plannedDriveMin });
      bgSaveDay(day);
    } catch (e) { /* never break planning */ }
  }

  const coordPlace = (id) => S.places[id] || (S.plan && S.plan.ctx.places[id]) || null;
  function coordOf(id, day) { const p = S.places[id] || (S.plan && S.plan.ctx.places[id]) || day.places[id]; return p ? { lat: p.lat, lng: p.lng } : null; }
  // A leg between two saved places from the learned memory (metres + seconds, any part of the day), else null. No request.
  function learnedLeg(a, b) {
    const list = Object.values(S.places), pa = TT.snap(a, list), pb = TT.snap(b, list);
    if (pa == null || pb == null) return null;
    if (pa === pb) return { m: 0, s: 0 };
    const l = TT.learned(S.mem, pa, pb, TT.bucketOf(Date.now()));
    return l && l.m != null ? { m: l.m, s: l.s } : null;
  }
  // The leg just driven (DONE / ARRIVED) into the day record: the plan's matrices, else the legs carried across a PLAN on a
  // running day (the plan made from a live position no longer holds the done stop), else the learned memory. Before this,
  // only the first was tried, so the first leg after such a PLAN was never held and the day's km stayed blank.
  function holdDriven(day, plan, prev, to, coord, nowMs) {
    const m = plan.model, pts = [m.start].concat(m.stopIds.map(coord), [m.end]);
    return DL.holdLeg(day, prev, to, { matrices: pts.every(Boolean) ? m.matrices : null, points: pts, atMs: nowMs, carry: S.plan && S.plan.ctx.carryLegs, learned: learnedLeg });
  }
  // PLAN on a running day: the previous plan's own legs from where you left (its last done stop, else its start) to every stop
  // not done and its end, kept with the new plan (ctx.carryLegs, with what an earlier PLAN carried).
  function carriedLegs(plan) {
    const prev = (S.plan && S.plan.ctx && S.plan.ctx.carryLegs) || {};
    const m = plan && plan.model;
    if (!m || !m.matrices) return prev;
    const c = (id) => { const p = coordPlace(id); return p ? { lat: p.lat, lng: p.lng } : null; };
    const pts = [m.start].concat(m.stopIds.map(c), [m.end]);
    if (!pts.every(Boolean)) return prev;
    const di = lastDoneIdx(plan, true), from = di >= 0 ? c(plan.stops[di].placeId) : { lat: m.start.lat, lng: m.start.lng };
    const tos = plan.stops.filter((s) => !s.status && !s.fuel).map((s) => c(s.placeId)).concat([{ lat: m.end.lat, lng: m.end.lng }]);
    return Object.assign({}, prev, DL.legsFrom(m.matrices, pts, from, tos, Date.now()));
  }
  // the delivery proof's summary for the day log: a combined proof whose Delivered section has no photo and no "No photo" reason
  // (only collected photos were saved) leaves no delivery proof record (its delivery's CSV cell stays empty, not "no photo: ")
  function proofSumForLog(proof) {
    if (!proof) return null;
    const s = Proof.summaryOf(proof);
    return Proof.isCombined(proof) && !s.photos && !s.noPhotoReason ? null : s;
  }
  function logDone(stop, nowIso, proof) {
    try {
      const nowMs = Date.parse(nowIso), day = dayFor(nowMs, true);
      const groups = DL.doneGroups(day), lastG = groups[groups.length - 1];
      const coord = (id) => coordOf(id, day);
      const prev = lastG ? coord(lastG.stopId) : (day.planSnapshot && day.planSnapshot.start);
      const to = coord(stop.placeId), plan = curPlan();
      const dsec = plan && plan.model && plan.model.dwellSec ? plan.model.dwellSec[stop.placeId] : null; // planned dwell, for the on-site split
      const rch = { reachedAt: stop.reachedAt != null ? stop.reachedAt : null, reachedSource: stop.reachedSource || null, navStartedAt: stop.navStartedAt != null ? stop.navStartedAt : null,
        dwellMin: dsec != null ? dsec / 60 : ((coordPlace(stop.placeId) || {}).dwellMin != null ? coordPlace(stop.placeId).dwellMin : null) };
      const evs = stop.fuel // the fuel stop is logged as a stop (kind 'fuel'), never as a job action
        ? [DL.recordFuel(day, Object.assign({ nowIso, stopId: stop.placeId, name: (coordPlace(stop.placeId) || {}).name || '', places: Object.assign({}, S.plan && S.plan.ctx.places, S.places) }, rch))]
        : DL.recordDone(day, Object.assign({ nowIso, stopId: stop.placeId, actions: stop.actions, places: Object.assign({}, S.plan && S.plan.ctx.places, S.places),
          proof: proofSumForLog(proof), proofJobIds: proof ? proof.jobIds || [] : [], proofKind: proof && Proof.isCollection(proof) ? 'collect' : 'deliver',
          collectProof: proof ? Proof.collectSummaryOf(proof) : null, collectJobIds: proof && Proof.isCombined(proof) ? proof.collect.jobIds || [] : [] }, rch)); // item 78
      if (stop.fuel) { // item 59: the real times go on the search that added this station (the next stop's Reached is in its own DONE)
        const fp = coordPlace(stop.placeId) || {}, fi = plan ? plan.stops.findIndex((x) => x.fuel) : -1;
        const nx = fi >= 0 ? plan.stops.slice(fi + 1).find((x) => !x.status && !x.fuel) : null;
        DL.fuelSearchDone(day, { placeId: fp.placeId || null, name: fp.name || '', doneAt: nowIso, reachedAt: rch.reachedAt, reachedSource: rch.reachedSource, navStartedAt: rch.navStartedAt,
          prevStopId: lastG ? lastG.stopId : null, prevDoneAt: lastG ? lastG.t : null, nextStopId: nx ? nx.placeId : 'end' });
      }
      if (plan && prev && to) holdDriven(day, plan, prev, to, coord, nowMs); // keep the leg just driven (zero requests)
      bgSaveDay(day);
      attachFix(evs, day);
    } catch (e) { /* never break DONE */ }
  }
  // Geolocation fix for a DONE / ARRIVED: only if the permission is ALREADY granted (never prompts), shared fix rules,
  // fire-and-forget (never blocks the tap).
  function attachFix(evs, day) {
    quickFix(false).then((f) => {
      if (!f.ok) return;
      evs.forEach((e) => { e.lat = f.lat; e.lng = f.lng; e.accuracy = f.accuracy; });
      bgSaveDay(day);
    }).catch(() => {});
  }

  // Undo the most recent DONE: the job actions go back to pending, the day log gets an `undo`, the summary recomputes.
  // item 53: the plan's pickup lines of job `from` (at those places; null = any) on stops other than `except` now belong to job `to`
  // (a DONE that split a job, and its Undo)
  function relinkJob(from, to, placeIds, except) {
    const cur = curPlan();
    if (!cur) return;
    cur.stops.forEach((s) => {
      if (s === except) return;
      (s.actions || []).forEach((a) => { if (a.jobId === from && a.kind === 'pickup' && (!placeIds || placeIds.indexOf(baseId(s.placeId)) >= 0)) a.jobId = to; });
    });
  }
  async function undoDone(stop0, i0) {
    if (previewShowing()) return; // Plan for tomorrow is showing: nothing on it can be done, reached, skipped or moved
    const P = S.plan, cur = curPlan();
    if (!cur) return;
    const li = lastDoneIdx(cur);
    if (li < 0 || li !== i0) return;
    const stop = cur.stops[li];
    const day = Object.values(S.days).find((d) => DL.hasActiveDone(d, stop.placeId, stop.doneAt));
    if (day && day.closed) await reopenDay(day); // reopening restores carried / dropped jobs first
    for (const a of stop.actions) {
      const j = S.jobs.find((x) => x.id === a.jobId);
      if (!j) continue;
      if (a.kind === 'pickup') {
        const mine = (j.pickups || []).filter((p) => p.placeId === stop.placeId && p.done);
        const p = mine.filter((q) => (q.item || '') === (a.item || '')).pop() || mine.pop();
        if (p) { p.done = false; delete p.doneAt; }
        if (j.status === 'done') { j.status = 'pending'; j.doneAt = null; }
        if (OnBoard.isCollectOnly(j)) await setLoose(OnBoard.removeForJob(S.loose, j.id)); // the DONE is undone: it was never collected
      } else { j.status = 'pending'; j.doneAt = null; }
      if (stop.proofId && j.proofId === stop.proofId) delete j.proofId;
      await saveJob(j);
    }
    // its take-back items and events go too (the job tracks the item again)
    const delJobs = stop.actions.filter((a) => a.kind === 'deliver').map((a) => a.jobId);
    if (delJobs.length && S.loose.some((x) => x.takenBack && delJobs.indexOf(x.takenBack.jobId) >= 0)) await setLoose(OnBoard.removeTakeBacks(S.loose, delJobs));
    if (day && delJobs.length) DL.removeTakeBacksOf(day, delJobs);
    // item 53: a DONE that delivered what he had merges back: the rest job goes, its pickups return to the job (pending again)
    for (const pr of stop.partial || []) {
      S.jobs = OnBoard.mergeRest(S.jobs, pr);
      try { await WPStore.remove('jobs', pr.restId); } catch (e) { /* ignore */ }
      const j = S.jobs.find((x) => x.id === pr.jobId);
      if (j) await saveJob(j);
      relinkJob(pr.restId, pr.jobId, null, null);
      if (day) DL.unsplitSnap(day, pr.jobId, pr.restId, pr.snap);
    }
    if (day) { DL.recordUndo(day, { nowIso: new Date().toISOString(), stopId: stop.placeId }); bgSaveDay(day); }
    if (stop.proofId) { voidProof(stop.proofId); await setLoose(OnBoard.removeInvoice(OnBoard.removeSignedDo(S.loose, stop.proofId), stop.proofId)); } // its photos stay; no SEND any more; a later PROOF makes a new one (its Signed DO entry goes too, unless handed in or dropped off)
    cur.stops[li] = Reached.undoDone(stop); // pending again; reachedAt / reachedSource stay (the stop is back to "reached")
    delete cur.stops[li].proofId;
    if (stop.leftOpen) { cur.stops[li].actions = stop.actions.concat(stop.leftOpen); delete cur.stops[li].leftOpen; } // the deliveries left open are back on the card
    if (stop.partial) { // their lines name every item again
      cur.stops[li].actions = cur.stops[li].actions.map((a) => { const pr = a.kind === 'deliver' && stop.partial.find((x) => x.jobId === a.jobId); return pr ? Object.assign({}, a, { item: pr.item0 }) : a; });
      delete cur.stops[li].partial;
    }
    S.loc.origin = null;
    P.prompt = null;
    retimeNow();
    banner(null);
    await savePlan();
    render();
    refreshFromLocation({ trigger: 'undo' });
  }

  // ARRIVED at the end point: a day-log event (+ a never-blocking fix), the final leg for the summary, the Day complete
  // banner. It does NOT close the day (Close day stays its own tap) and works with stops still undone / skipped.
  async function markArrivedEnd() {
    if (previewShowing()) return; // Plan for tomorrow is showing: nothing on it can be done, reached, skipped or moved
    const P = S.plan;
    if (!P) return;
    const nowMs = Date.now(), nowIso = new Date(nowMs).toISOString(), end = P.ctx.end;
    const day = dayFor(nowMs, true);
    if (DL.arrivedEnd(day)) return;
    const cp = curPlan();
    const ev = DL.recordArrivedEnd(day, { nowIso, endPoint: { lat: end.lat, lng: end.lng, name: end.name || '' }, navStartedAt: cp && cp.endNavStartedAt != null ? cp.endNavStartedAt : null });
    try { // keep the final leg if the plan's own routing matrices cover that exact pair (else the summary routes it once)
      const plan = curPlan(), groups = DL.doneGroups(day), lastG = groups[groups.length - 1];
      const prev = lastG ? coordOf(lastG.stopId, day) : (day.planSnapshot && day.planSnapshot.start);
      if (plan && prev) holdDriven(day, plan, prev, { lat: end.lat, lng: end.lng }, (id) => coordOf(id, day), nowMs);
    } catch (e) { /* the summary falls back to one routing request */ }
    bgSaveDay(day);
    attachFix([ev], day);
    banner('Day complete - view summary', 'info', () => openSummary(day.date));
    render();
    openDayRecap(day.date); // what was done today and what is still with you
  }
  async function undoArrivedEnd() {
    const day = dayFor(Date.now(), false);
    if (!day || !DL.arrivedEnd(day)) return;
    if (day.closed) await reopenDay(day);
    DL.recordUndoArrivedEnd(day, { nowIso: new Date().toISOString() });
    bgSaveDay(day);
    banner(null);
    render();
  }

  function dayCompleteBanner() {
    try {
      if (pendingJobs().length) return;
      const d = dayFor(Date.now(), false);
      if (d && !d.closed && DL.summarise(d, S.jobs, S.places).jobsDone > 0) banner('Day complete - view summary', 'info', () => openSummary(d.date));
    } catch (e) { /* ignore */ }
  }

  // ---------- DAY SUMMARY screen ----------
  function openSummary(date, opts) {
    opts = opts || {};
    const day = S.days[date];
    if (!day) return;
    const sh = openSheet('Day summary · ' + DL.fmtDate(date));
    sh.sheet.classList.add('summary');
    nwOnChange = () => { if (sh.sheet.isConnected) draw(); else nwOnChange = null; }; // slice 2: a write landing redraws the Notion card
    let routing = false;
    // STILL WITH YOU = what was with the driver when the day closed (now, while open): the day's own rows + loose items;
    // "Dropped off" = loose items dropped off on this date. Closed days are re-rendered with the same rule.
    const extraOf = () => dayExtra(day);
    const nRange = () => [DL.dayStartMs(day.date), DL.dayStartMs(DL.addDaysKey(day.date, 1)), Date.now()]; // slice 2: that day's results only
    const notionOf = (jobId) => Notion.writeNote(S.nw, S.jobs.find((j) => j.id === jobId), nRange()).cell; // slice 2: the CSV's Notion column
    const sum = () => Object.assign(DL.summarise(day, S.jobs, S.places, extraOf()), { notionOf });
    const ro = () => !!opts.readOnly;
    const hm = Clock.hm;

    // km of the day: the legs not held yet, first from the learned times (no request, also when the summary opens); then, on the
    // TAP (manual), each leg still missing is fetched from TomTom (one request per leg, through the shared limiter) and kept per
    // pair. The tap never does nothing: it shows the km, or a specific reason (no TomTom key, monthly limit reached, offline,
    // a TomTom error, a stop whose location is not stored). Before, the tap only looked in the learned memory, which can never
    // hold a leg to or from a fuel station (not a saved place), and with an unknown point it returned silently.
    async function routeNow(manual) {
      const s = sum();
      if (routing || s.km.status !== 'unavailable') return;
      const say = (t) => { if (manual) toast(t); };
      if (!s.route.pointsOk) {
        const ids = s.route.unknown || [];
        say(ids.length ? 'km unavailable: the location of ' + ids.map((id) => dName(pName(id)) || 'a stop').join(', ') + ' is not stored' : 'km unavailable: no stop visited yet');
        return;
      }
      const missing = DL.missingLegs(day, s);
      let added = 0;
      const still = [];
      missing.forEach((g) => {
        const l = learnedLeg(g.a, g.b), held = day.legs[g.key] || {};
        if (!l) { still.push(g); return; }
        day.legs[g.key] = { m: held.m != null ? held.m : l.m, s: held.s != null ? held.s : (l.s != null ? l.s : null) };
        added++;
      });
      if (added) await saveDay(day);
      if (!still.length) { draw(); const k = sum().km; say(k.status === 'ok' ? 'km: ' + k.value.toFixed(1) + ' km' : 'km unavailable: no leg left to fetch'); return; }
      if (!manual) { if (added) draw(); return; } // opening the summary sends no request
      if (!S.settings.tomtomKey) { draw(); say('km unavailable: no TomTom key - add it in Settings'); return; }
      if (ttGuard()) { draw(); say('km unavailable: TomTom monthly limit reached'); return; }
      if (navigator.onLine === false) { draw(); say('km unavailable: offline - try again when online'); return; }
      routing = true; draw();
      let fetched = 0, err = null;
      try {
        for (const g of still) {
          try {
            const r = await ttLeg(g.a, g.b, null); // one leg, through the shared limiter
            if (r && (r.metres != null || r.seconds != null)) {
              const held = day.legs[g.key] || {};
              day.legs[g.key] = { m: held.m != null ? held.m : (r.metres != null ? r.metres : null), s: held.s != null ? held.s : (r.seconds != null ? r.seconds : null) };
              fetched++;
            }
          } catch (e) { err = e; if (e && e.kind === 'limit') break; }
        }
      } finally { routing = false; }
      if (fetched) await saveDay(day);
      draw();
      const after = sum();
      if (after.km.status === 'ok') toast('km: ' + after.km.value.toFixed(1) + ' km');
      else if (err && err.kind === 'limit') toast('km unavailable: TomTom monthly limit reached');
      else if (navigator.onLine === false || (err && /network error/i.test(err.message || ''))) toast('km unavailable: offline - try again when online');
      else toast('km unavailable: TomTom gave no distance for ' + (still.length - fetched) + ' leg(s)' + (err && err.message ? ' (' + err.message + ')' : ''));
    }

    function editTime(field, current) {
      const e = openSheet(field === 'startedAt' ? 'Started at' : 'Finished at');
      const inp = h('input', { type: 'time', value: current != null ? DL.fmtTime(current) : '' });
      e.body.append(h('label', { class: 'field' }, '24-hour time (Asia/Kuala_Lumpur)'), inp, h('div', { class: 'sticky-actions' },
        h('button', { onclick: e.close }, 'Cancel'),
        h('button', { onclick: async () => { delete day.edits[field]; await saveDay(day); e.close(); draw(); } }, 'Reset'),
        h('button', { class: 'primary', onclick: async () => {
          if (!inp.value) { toast('Pick a time'); return; }
          const [hh, mm] = inp.value.split(':').map(Number), s = sum();
          const baseMs = (current != null ? current : DL.dayStartMs(day.date));
          const dayMs = DL.dayStartMs(DL.dateKey(baseMs));
          let t = dayMs + (hh * 60 + mm) * 60000;
          if (field === 'finishedAt' && s.startedAt != null && t < s.startedAt) t += 86400000; // finished after midnight
          day.edits[field] = new Date(t).toISOString();
          await saveDay(day); e.close(); draw();
        } }, 'Save')));
    }

    const tile = (label, value, cls, fn) => h('div', { class: 'tile ' + (cls || '') + (fn ? ' tappable' : ''), role: fn ? 'button' : null, tabindex: fn ? '0' : null, onclick: fn || null },
      h('div', { class: 'tv' }, value), h('div', { class: 'tl' }, label));
    const sec = (title, cls, kids, empty) => h('div', { class: 'card sum-sec ' + cls }, h('div', { class: 'eyebrow' }, title),
      kids.length ? kids : h('div', { class: 'muted' }, empty || 'None'));
    const line = (main, time, chips) => h('div', { class: 'sum-line' }, h('div', { class: 'sl-main' }, main, chips || null), time ? h('div', { class: 'sl-time' }, time) : null);

    function draw() {
      const s = sum();
      const kmVal = s.km.status === 'ok' ? s.km.value.toFixed(1) + ' km' : s.km.status === 'none' ? '0.0 km' : routing ? 'Routing…' : 'km unavailable - tap to retry';
      const kmTile = tile('Est. km (road route between stops, not odometer)', kmVal, 'wide km' + (s.km.status === 'unavailable' ? ' unavailable' : ''),
        s.km.status === 'unavailable' && !routing ? () => routeNow(true) : null);
      const total = s.hoursOutMin, drv = s.driveMin;
      // ONE driving figure: a day with time-split data shows the four buckets of its timeline (the older estimate is not shown);
      // a day without it keeps the old "Drive (est.) vs at stops/other" bar.
      const sp = Reached.splitOfSummary(s, Date.now());
      let splitTile;
      if (sp && sp.v === 2) {
        const t = sp.totals;
        const buckets = [['Driving', t.driveMin, 'b-drive'], ['On site', t.onSiteMin, 'b-site'], ['Between stops', t.betweenMin, 'b-between'], ['Lunch', t.lunchMin, 'b-lunch']];
        splitTile = h('div', { class: 'tile split', id: 'sumSplitTile' }, h('div', { class: 'tl' }, 'Time split'),
          h('div', { class: 'split-bar four', 'aria-hidden': 'true' }, buckets.filter((b) => b[1] > 0.0001).map((b) => h('span', { class: b[2], style: 'flex:' + b[1] }))),
          h('div', { class: 'split-legend' }, buckets.map((b) => h('span', { class: 'lg' }, h('i', { class: 'sw ' + b[2] }), b[0] + ' ' + DL.fmtDur(b[1])))));
      } else {
        const bar = total && drv != null ? h('div', { class: 'split-bar', 'aria-hidden': 'true' },
          h('span', { class: 'drive', style: 'flex:' + Math.max(drv, 0.01) }), h('span', { class: 'stops', style: 'flex:' + Math.max(total - drv, 0.01) })) : null;
        splitTile = h('div', { class: 'tile split' }, h('div', { class: 'tl' }, 'Drive (est.) vs at stops/other'),
          h('div', { class: 'tv2' }, h('span', { class: 'dv' }, DL.fmtDur(s.driveMin) + ' est.'), h('span', { class: 'sv' }, DL.fmtDur(s.atStopsMin))), bar);
      }
      const tiles = h('div', { class: 'tiles' },
        tile('Jobs done', s.jobsDone + ' of ' + s.jobsTotal, 'jobs'),
        tile('Stops visited', String(s.stopsVisited), 'stops'),
        kmTile,
        tile('Hours out', DL.fmtDur(s.hoursOutMin), 'hours'),
        splitTile);
      const replansLine = s.plan.replans > 0 ? h('div', { class: 'muted sum-replans', id: 'sumReplans' }, 'Replans: ' + s.plan.replans) : null;
      const timeRow = h('div', { class: 'row time-edit' },
        h('button', { class: 'small grow', disabled: ro(), onclick: () => editTime('startedAt', s.startedAt) }, 'Started ' + (s.startedAt != null ? hm(s.startedAt) : '—') + (ro() ? '' : ' ✎')),
        h('button', { class: 'small grow', disabled: ro(), onclick: () => editTime('finishedAt', s.finishedAt) }, 'Finished ' + (s.finishedAt != null ? hm(s.finishedAt) : '—') + (ro() ? '' : ' ✎')));

      // driving vs on site: only for days where a stop has a Reached time (days closed before this feature show nothing, nothing is backfilled)
      // days recorded with the navigation-tap timing (v2): driving / on site / between stops (+ lunch), per stop
      // "left prev · nav · arr · done"; days closed before it keep the old driving-vs-on-site card (v1)
      // each stop is a block: its name on its own full-width line (normal wrapping), its times on the line below
      const tsStop = (name, times) => h('div', { class: 'ts-stop' }, h('div', { class: 'ts-name' }, name), h('div', { class: 'ts-times' }, times));
      const ae = DL.arrivedEnd(day), endName = (ae && ae.endPoint && ae.endPoint.name) || 'End';
      const endLine = sp && sp.v === 2 && sp.totals.end ? tsStop(dName(endName), Reached.stopLine(sp.totals.end, 2, hm)) : null;
      const splitCard = sp ? h('div', { class: 'card sum-sec split', id: 'sumSplit' }, h('div', { class: 'eyebrow' }, sp.v === 2 ? 'Time split' : 'Driving vs on site'),
        h('div', { class: 'sum-split', id: 'sumSplitLine' }, Reached.splitLine(sp, DL.fmtDur)),
        sp.stops.filter((x) => !(x.skipped && x.arrivalMs == null)).map((x) => tsStop(x.name, Reached.stopLine(x, sp.v, hm))), endLine) : null;

      // the day as one line per item (summary.js): Delivered / Collected only / Still with me / Not accepted / Cancelled, the same text
      // SEND TO GROUP shares (navigator.share({text}); nothing is recorded as sent). It replaces the old Collected / Delivered / Still
      // with you / Cancelled lists (and the recap End day used to put on top).
      const sumLines = Summary.lines(day, { jobs: S.jobs, places: S.places, loose: S.loose, sum: s, nowMs: Date.now() });
      const sumText = Summary.text(day, { jobs: S.jobs, places: S.places, loose: S.loose, sum: s, nowMs: Date.now() }); // the group text (no Not accepted / Cancelled / Invoice lines); the screen keeps them
      // a Still with me line whose item is in With you right now (and has buttons there) opens those same buttons; the rest is plain
      const nowBoard = onBoardNow();
      const tapRow = (ref) => (ref && ref.looseId ? nowBoard.find((x) => x.kind === 'loose' && x.looseId === ref.looseId) || null : null);
      const textKids = [];
      sumLines.forEach((l, k) => {
        if (k) textKids.push('\n');
        const r = tapRow(l.ref);
        textKids.push(r ? h('span', { class: 'sum-tap', role: 'button', tabindex: '0', 'data-loose': r.looseId, onclick: () => openLineActions(r) }, l.text) : l.text);
      });
      function openLineActions(r) {
        const lo = S.loose.find((x) => x.id === r.looseId);
        const ls = openSheet(r.invoice ? OnBoard.invoiceText(lo || r) : r.signedDo ? OnBoard.signedDoText(lo || r) : (si(r.item) || '(item)'));
        ls.sheet.id = 'sumLineSheet';
        ls.body.append(boardBtns(r, () => { ls.close(); draw(); }), h('button', { type: 'button', onclick: ls.close }, 'Back'));
      }
      const linesCard = h('div', { class: 'card sum-sec sum-lines', id: 'sumLines' }, h('div', { class: 'sum-text', id: 'sumText' }, textKids),
        h('button', { class: 'wa-big sum-send', id: 'sumSend', type: 'button', onclick: () => shareSummary(sumText) },
          h('img', { class: 'wa-glyph', src: WA_GLYPH, alt: '', 'aria-hidden': 'true' }), 'SEND TO GROUP'));
      const errands = sec('Errands done', 'errand', s.errands.map((e) => line(h('span', null, e.item, ' - ', e.place), hm(e.t))), 'No errands');
      const fuelLine = s.fuel ? h('div', { class: 'card sum-sec fuel', id: 'sumFuel' }, line('Fuel: ' + s.fuel.place + ' ' + hm(s.fuel.t))) : null;
      const droppedRows = (s.droppedOff || []).map((d) => h('div', { class: 'muted sum-dropped' }, 'Dropped off: ' + (si(d.item) || '(item)') + ' ' + hm(d.t) + (d.place ? ' (' + dName(d.place) + ')' : '')));
      const droppedCard = droppedRows.length ? h('div', { class: 'card sum-sec inhand', id: 'sumDropped' }, droppedRows) : null;
      // slice 2: rows still being written ("Not yet in Notion: N") and the jobs whose row was left as the office had it
      const dayRows = (s.rows || []).concat(s.cancelledRows || []);
      const nn = Notion.endDayNotes(S.nw, dayRows.map((r) => S.jobs.find((j) => j.id === r.jobId)).filter(Boolean), nRange());
      const shortP = Summary.shortener(dayRows.map((r) => r.to || r.from));
      const nLine = (l) => { const r = dayRows.find((x) => x.jobId === l.jobId) || {}; return h('div', { class: 'nl' }, '• ' + shortP(r.to || r.from) + ': ' + (si(r.item) || '(item)') + ' – ' + l.reason); };
      const notionCard = nn.waiting || nn.lines.length ? h('div', { class: 'card sum-sec notion', id: 'sumNotion' },
        nn.waiting ? h('div', { class: 'retry' }, 'Not yet in Notion: ' + nn.waiting) : null,
        nn.lines.length ? [h('div', { class: 'eyebrow' }, 'Not written to Notion'), nn.lines.map(nLine)] : null) : null;

      const notDone = sec('Not done', 'notdone', s.notDone.map((r) => {
        const dec = () => (day.decisions[r.jobId] = day.decisions[r.jobId] || {});
        const chips = h('div', { class: 'reasons' }, DL.REASONS.map((rs) => h('button', { type: 'button', class: 'chip-btn-r' + (r.reason === rs ? ' on' : ''), disabled: ro(), 'aria-pressed': r.reason === rs ? 'true' : 'false',
          onclick: (ev) => {
            const d = dec(); d.reason = d.reason === rs ? '' : rs; bgSaveDay(day);
            chips.querySelectorAll('button').forEach((b) => { const on = b.textContent === d.reason; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
          } }, rs)));
        const carry = h('label', { class: 'toggle carry' }, h('input', { type: 'checkbox', checked: r.carry, disabled: ro(), onchange: (ev) => { dec().carry = ev.target.checked; bgSaveDay(day); } }), 'Carry to tomorrow');
        return h('div', { class: 'nd-job' },
          h('div', { class: 'sl-main' }, h('b', null, ((r.type === 'errand' ? r.item : si(r.item)) || (r.type === 'errand' ? 'Errand' : '(item)')) + (r.to ? ' → ' + r.to : '')), r.urgent ? h('span', { class: 'chip urgent' }, 'URGENT') : null,
            r.withYou ? h('span', { class: 'chip inhand' }, 'WITH YOU') : null),
          h('div', { class: 'muted' }, r.from && r.from !== 'in hand' ? 'from ' + r.from : r.type === 'in-hand' ? 'in hand' : ''), chips, carry);
      }), 'Every job is done 🎉');

      // (the stored plan-vs-actual data stays in the day log; the section itself is no longer shown)
      const copyBtn = h('button', { class: 'grow', onclick: async () => {
        const cs = sum(); // exactly the text SEND TO GROUP shares (DL.toWhatsApp, the old long text, is no longer used)
        toast((await copyText(Summary.text(day, { jobs: S.jobs, places: S.places, loose: S.loose, sum: cs, nowMs: Date.now() }))) ? 'Summary copied — paste into WhatsApp' : 'Could not copy');
      } }, 'Copy summary');
      const csvBtn = h('button', { class: 'grow', onclick: () => downloadCsv(sum()) }, 'Download CSV');
      // an open day that is not today (End day cannot reach it once a newer day exists): ONE button, Close this day; it ends the
      // day at its last event, never now, and only on this tap
      const pastOpen = DL.isPastOpen(day, DL.dateKey(Date.now()));
      const main = pastOpen
        ? h('button', { class: 'primary big grow', id: 'closePastDay', onclick: async () => {
          const res = DL.closePastDay(S.days, day.date, { jobs: S.jobs, places: S.places, todayKey: DL.dateKey(Date.now()) });
          if (!res.key) { toast('Nothing to close on this day. Nothing saved.'); return; }
          for (const j of res.changed) await saveJob(j);
          await saveDay(day); render(); draw();
          toast('Day closed at ' + hm(Date.parse(res.endedAt)) + (day.carried.length ? ' · ' + day.carried.filter((c) => c.mode !== 'dropped').length + ' job(s) carried' : ''));
        } }, 'Close this day')
        : ro() ? null : day.closed
        ? h('button', { class: 'big grow', id: 'reopenDay', onclick: async () => { await reopenDay(day); render(); draw(); toast('Day reopened'); } }, 'Reopen day')
        : h('button', { class: 'primary big grow', id: 'closeDay', onclick: async () => {
          const res = DL.endDay(S.days, { key: day.date, jobs: S.jobs, places: S.places, nowIso: new Date().toISOString() });
          if (!res.key) { toast('Nothing to close — no activity on this day. Nothing saved.'); sh.close(); return; }
          const changed = res.changed;
          for (const j of changed) await saveJob(j);
          await saveDay(day); banner(null); render(); draw();
          toast('Day closed' + (day.carried.length ? ' · ' + day.carried.filter((c) => c.mode !== 'dropped').length + ' job(s) carried' : ''));
        } }, 'Close day');
      // replaceChildren() turns a null into the text "null": only real nodes go in
      sh.body.replaceChildren(...[
        h('div', { class: 'muted sum-sub' }, day.driverId + ' · ' + (day.closed ? 'closed ' + (day.endedAt ? DL.fmtDate(DL.dateKey(Date.parse(day.endedAt))) + ' ' + hm(Date.parse(day.endedAt)) : '') : 'open') + (ro() ? ' · read-only' : '')),
        linesCard, // End day and View summary: the summary lines (+ SEND TO GROUP) first
        tiles, timeRow, replansLine, splitCard, errands, fuelLine, droppedCard, notDone, notionCard,
        h('div', { class: 'sum-actions' }, h('div', { class: 'row' }, copyBtn, csvBtn), h('div', { class: 'row' }, main, h('button', { onclick: sh.close }, 'Back')))].filter(Boolean));
    }
    draw();
    if (!ro() && !day.closed) routeNow(false);
  }

  // SEND TO GROUP on the day summary: the summary lines exactly, as text (no files); he reads it in the share sheet first
  function shareSummary(text) {
    if (navigator.share) { navigator.share({ text }).then(() => quietTaps(), () => { /* backed out: nothing changes */ }); return; }
    copyText(text).then((ok) => toast(ok ? 'Summary copied — paste into WhatsApp' : 'Could not copy'));
  }
  function downloadCsv(s) {
    const blob = new Blob([DL.toCSV(s)], { type: 'text/csv;charset=utf-8' }), name = 'waypoint-' + s.date + '.csv';
    if (Native.inShell) { nativeSave(blob, name, true); return; } // the native app: into the phone's Download folder
    const a = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click(); a.remove();
  }

  // Settings: current-week totals (Mon–Sun) + the last 30 days; a row reopens that day's summary read-only
  function historyCard() {
    const today = DL.dateKey(Date.now());
    const sums = Object.values(S.days).map((d) => ({ d, s: DL.summarise(d, S.jobs, S.places) }));
    const rowOf = (x) => ({ date: x.d.date, jobsDone: x.s.jobsDone, jobsTotal: x.s.jobsTotal, km: x.s.km.status === 'ok' ? x.s.km.value : x.s.km.status === 'none' ? 0 : null, hoursOutMin: x.s.hoursOutMin });
    const w = DL.weekTotals(sums.map(rowOf), today);
    const keys = DL.historyKeys(Object.keys(S.days), today, 30);
    return h('div', { class: 'card', id: 'historyCard' }, h('h2', { style: 'margin-top:0' }, 'Day history'),
      h('div', { class: 'week', id: 'weekTotals' }, h('div', { class: 'muted' }, 'This week · ' + DL.fmtDate(w.from) + ' – ' + DL.fmtDate(w.to)),
        h('div', { class: 'title' }, w.jobsDone + ' of ' + w.jobsTotal + ' jobs · ' + w.km.toFixed(1) + ' km' + (w.kmMissing ? '*' : '') + ' · ' + DL.fmtDur(w.hoursOutMin) + ' out'),
        w.kmMissing ? h('div', { class: 'muted' }, '* ' + w.kmMissing + ' day(s) without km') : null),
      keys.length ? keys.map((k) => { const x = sums.find((y) => y.d.date === k), r = rowOf(x);
        return h('button', { class: 'hist-row', onclick: () => openSummary(k, { readOnly: true }) },
          h('span', { class: 'hd' }, DL.fmtDate(k)), h('span', { class: 'hj' }, r.jobsDone + '/' + r.jobsTotal), h('span', { class: 'hk' }, r.km == null ? 'km —' : r.km.toFixed(1) + ' km'), h('span', { class: 'hh' }, DL.fmtDur(r.hoursOutMin))); })
        : h('div', { class: 'muted' }, 'No days recorded yet.'));
  }

  // ---------- messaging ----------
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {
      const ta = h('textarea', { style: 'position:fixed;opacity:0' }, text);
      document.body.append(ta); ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      ta.remove();
      return ok;
    }
  }
  async function shareMessage(place, text) {
    const link = Messages.waLink(place.whatsapp, text);
    if (link) { window.open(link, '_blank', 'noopener'); return; }
    const ok = await copyText(text);
    toast(ok ? 'Copied — paste into WhatsApp' : 'Could not copy. Add a WhatsApp number to the place.');
  }
  // The solver only knows pickup items; an in-hand job carries its own item on the job (inHandItem).
  // road note 106 (18 Dec): every item he sees or sends is the short form (Notion.shortItem); the stored text stays whole.
  function deliverRaw(a) {
    if (a.item) return a.item;
    const j = ((S.plan && S.plan.ctx.jobs) || []).find((x) => x.id === a.jobId) || S.jobs.find((x) => x.id === a.jobId);
    return (j && j.inHandItem) || '';
  }
  function deliverItem(a) { return si(deliverRaw(a)); }
  function si(t) { return Notion.shortItem(t); }
  const siList = (arr) => Notion.shortItems(arr);
  // Road note 118 (21 Dec): his own collection lines (Plan rows of a job with a pickup, the Route card's collect line, the With you
  // rows) show the full item - part numbers and sizes - so he knows what to ask for at the counter. FULL_STYLE (his pick):
  // 'C' = the short item, then what the short form leaves out in bold (span.item-code); 'A' = the full text as it is.
  // (his pick 21 Dec: C) the item as typed, with the part numbers and sizes the short form leaves out in bold where they stand
  // (Notion.itemMarks; an invoice number and a company before the quantity still go), so each code stays beside its own item.
  function fullNode(t) {
    const marks = Notion.itemMarks(t);
    if (!marks.length) return '';
    if (!marks.some((m) => m.cut)) return marks.map((m) => m.w).join(' ');
    const out = [];
    marks.forEach((m, i) => {
      if (i) out.push(' ');
      if (!m.cut) { out.push(m.w); return; }
      const mk = /[,;]$/.test(m.w) ? m.w.slice(-1) : ''; // a comma stays plain, after the bold code
      out.push(h('b', { class: 'item-code' }, mk ? m.w.slice(0, -1) : m.w));
      if (mk) out.push(mk);
    });
    // join the plain runs back into text nodes
    return out.reduce((a, x) => { if (typeof x === 'string' && typeof a[a.length - 1] === 'string') a[a.length - 1] += x; else a.push(x); return a; }, []);
  }
  function stopMessage(stop, shiftMs) {
    const place = S.plan.ctx.places[stop.placeId] || S.places[stop.placeId];
    const items = siList(stop.actions.filter((a) => a.kind === 'deliver').map(deliverRaw)).filter(Boolean).join(', ');
    const live = S.places[baseId(stop.placeId)] || place; // latest edits to number/salutation win (a second visit: its saved place)
    const text = Messages.buildMessage({ place: live, settings: S.settings, arriveAt: new Date(stop.arriveAt + (shiftMs || 0)), items });
    return { place: live, text };
  }

  // ---------- ROUTE tab ----------
  const mapsLl = (p) => p.lat + ',' + p.lng;
  // origin null: Google Maps starts from the phone's own location (item 61: the whole-route button and Leg 1)
  function gmapsUrl(origin, dest, waypoints) {
    return 'https://www.google.com/maps/dir/?api=1' + (origin ? '&origin=' + mapsLl(origin) : '') + '&destination=' + mapsLl(dest) +
      (waypoints.length ? '&waypoints=' + waypoints.map(mapsLl).join('%7C') : '') + '&travelmode=driving';
  }
  const wazeUrl = (p) => 'https://waze.com/ul?ll=' + mapsLl(p) + '&navigate=yes';

  function renderRoute(v) {
    const P = S.plan;
    const bar = onBoardBar();
    if (bar) v.append(bar);
    const ttn = ttNotice();
    if (ttn) v.append(ttn);
    if (previewShowing()) { renderPreview(v); return; } // Plan for tomorrow: disabled cards, then the closed day's card
    if (!P) { v.append(h('div', { class: 'empty card' }, 'No plan yet. Add jobs on the Plan tab and tap PLAN.')); return; }
    const closed = routeClosed();
    if (closed) { v.append(closedDayCard(closed)); return; } // the day was closed and nothing has been planned since: one card, no live route
    const rbox = reorderBox();
    if (rbox) v.append(rbox);
    if (orderChecked) v.append(h('div', { class: 'order-checked', id: 'reorderChecked', role: 'status' }, 'Order checked. Kept as it is.'));
    const note = jobsChangedNote();
    if (note) v.append(note);
    { const ab = afterBanner(); if (ab) v.append(ab); }
    const r = P.result;
    if (r.error) {
      v.append(h('div', { class: 'violations' }, r.error), h('button', { onclick: () => { S.tab = 'plan'; render(); } }, 'Back to Plan'));
      return;
    }
    const plan = r.plans[P.idx];
    const ctx = P.ctx;
    const now = Date.now();
    // everything below follows the CURRENT re-timed plan (never the first snapshot); nothing may show a time in the past
    const view = Solver.liveView(plan, now);
    const remaining = view.stops.filter((s) => !s.status);
    const day = dayFor(now, false), arrEv = day ? DL.arrivedEnd(day) : null;
    const departMs = day && day.startedAt ? Date.parse(day.startedAt) : Date.parse(ctx.departAtISO);
    // days on the navigation-tap rule: "Not departed yet" until the day start is locked (first REACHED / DONE), or a live fix is more
    // than 200 m from the tap he started from; then "Departed <that tap>" (PLAN never sets it)
    const reachedNow = plan.stops.filter((s) => !s.status && s.reachedAt != null).reduce((m, s) => Math.min(m, s.reachedAt), Infinity);
    const navDep = day && DL.navRuleOn(day) ? DL.departState(day, freshPos(now), isFinite(reachedNow) ? reachedNow : null) : null;
    const departText = navDep ? (navDep.departed ? 'Departed ' + fmt(navDep.startMs) : 'Not departed yet') : (departMs > now ? 'Departs ' : 'Departed ') + fmt(departMs);
    // estimated times (TomTom was out at PLAN): which ETAs depend on an estimated leg carry "est."
    curEst = Budget.estStops(plan, lastDoneIdx(plan), S.timesFrom != null);
    const estimated = curEst.stops.size > 0 || curEst.end || !!(P.provider && P.provider.estimated);
    // the pinned strip under the app header (block I: the totals card is gone): "6 stops · 3 h 10 min · arrive 5:40 pm" and under it
    // "Departed 8:05 am · Home"; drawn whenever the live route shows, 0 stops left included
    {
      const hd = document.querySelector('.topbar');
      if (hd) document.documentElement.style.setProperty('--topbar-h', Math.round(hd.getBoundingClientRect().height) + 'px');
      v.prepend(h('div', { class: 'route-strip', id: 'routeStrip' },
        h('div', { class: 'strip-main' }, h('span', { id: 'stopsLeft' }, String(view.left)), view.left === 1 ? ' stop · ' : ' stops · ',
          h('span', { id: 'minLeft' }, Solver.formatDuration(view.leftSec)), ' · arrive ', h('span', { id: 'endArrive' }, fmt(view.endArrival) + estMark(curEst.end))),
        h('div', { class: 'strip-sub' }, h('span', { id: 'departedAt' }, departText), ' · ', h('span', { id: 'endName' }, ctx.end && ctx.end.name ? dName(ctx.end.name) : 'end'))));
    }

    // which anchor the times come from (and why not the phone's location); a tap retries at once, bypassing the throttle
    v.append(h('button', { class: 'times-from', id: 'timesFrom', type: 'button', onclick: () => { if (S.loc.busy) toast('Checking your location…'); else refreshFromLocation({ trigger: 'tap', prompt: true }); } },
      timesLineFor(plan)));
    // right after #timesFrom, each on its own line and only when it applies (no card around them): the estimated chip, the
    // "Running N min behind plan" chip, the lunch-skipped line
    [P.provider && P.provider.estimatedOrder ? h('div', { class: 'chip est', id: 'estHeader' }, Budget.ESTIMATED_ORDER) : estimated ? h('div', { class: 'chip est', id: 'estHeader' }, 'Estimated times') : null,
      P.shiftMs > 60000 ? h('div', { class: 'chip detour' }, 'Running ' + Math.round(P.shiftMs / 60000) + ' min behind plan') : null,
      lunchSkippedLine()].forEach((x) => { if (x) { x.classList.add('route-line'); v.append(x); } });
    v.append(
      manualOrderNote() || '',
      h('label', { class: 'toggle card' }, h('input', { type: 'checkbox', checked: P.noDetour, onchange: (e) => { P.noDetour = e.target.checked; reSolveFromCache(); } }), 'No detour (urgent deliveries first, nothing else in between)'));

    if (plan.violations.length) v.append(h('div', { class: 'violations' }, h('b', null, 'No plan meets every time window:'), plan.violations.map((t) => h('div', null, '• ' + t))));

    // navigation
    const wps = remaining.map((s) => S.places[s.placeId] || ctx.places[s.placeId]);
    const navRow = h('div', { class: 'row' });
    if (wps.length <= 9) {
      navRow.append(h('a', { class: 'btn primary grow', href: gmapsUrl(null, ctx.end, wps), target: '_blank', rel: 'noopener' }, 'Open in Google Maps'));
    } else {
      const half = Math.ceil(wps.length / 2);
      navRow.append(
        h('a', { class: 'btn primary grow', href: gmapsUrl(null, wps[half - 1], wps.slice(0, half - 1)), target: '_blank', rel: 'noopener' }, 'Google Maps — Leg 1'),
        h('a', { class: 'btn primary grow', href: gmapsUrl(wps[half - 1], ctx.end, wps.slice(half)), target: '_blank', rel: 'noopener' }, 'Google Maps — Leg 2'));
    }
    const fuelNow = plan.stops.find((s) => s.fuel);
    if (!(fuelNow && fuelNow.status === 'done')) { // one fuel stop per plan; once it is done there is nothing to add or change
      navRow.append(h('button', { class: 'grow', id: 'fuelBtn', onclick: () => fuelTap() }, fuelNow ? 'Change fuel stop' : 'Add fuel stop'));
    }
    // a CLOSED stop still ahead: offer the closed-windows-respected alternative (re-solved from the cached matrices)
    if (!P.alt && remaining.some((s) => s.closedWarning)) navRow.append(h('button', { class: 'grow', id: 'avoidLunch', onclick: () => { computeAvoidLunch(); render(); } }, 'Avoid lunch'));
    v.append(navRow);
    if (P.alt) v.append(altCard(P));

    // the skip notice: until every skipped stop is OK'd (OnBoard.skipNoticeDue; the OK'd keys ride on the plan, ctx.skipAck)
    if (view.left > 0 && OnBoard.skipNoticeDue(plan, P.ctx.skipAck)) v.append(h('div', { class: 'prompt', id: 'skipPrompt' }, 'A stop was skipped. PLAN leaves it skipped; tap Undo skip on it to bring it back. ', h('button', { class: 'small', onclick: () => openTab('plan') }, 'Go to Plan'), ' ',
      h('button', { class: 'small', id: 'skipPromptOk', type: 'button', onclick: () => skipNoticeOk() }, 'OK')));
    // (the "Send ETA to ...?" card after a DONE is gone: the ETA goes only through the stop card's MSG button)

    // timeline
    const lbar = lunchBar(plan);
    if (lbar) v.append(lbar); // above the stop list, never over a card
    // open stops first (plan order, the lunch marker as before), then the end point, then the done / skipped stops (plan order);
    // a card keeps its plan number
    const tl = h('div', { class: 'timeline' });
    const fin = h('div', { class: 'timeline finished', id: 'finishedStops' });
    const lm = lunchMarker(plan), lmBefore = plan.lunch ? plan.lunch.beforePlaceId : null;
    view.stops.forEach((stop, i) => {
      const card = stopCard(stop, i);
      card.dataset.i = String(i); // its plan index (the cards are no longer in plan order)
      if (stop.status) { fin.append(card); return; }
      if (lm && lmBefore != null && stop.placeId === lmBefore) tl.append(lm);
      tl.append(card);
    });
    if (lm && lmBefore == null) tl.append(lm); // the break is after the last stop (before the end point)
    v.append(tl);
    v.append(endCard(view.endArrival, arrEv));
    if (fin.childNodes.length) v.append(fin);
    v.append(h('button', { class: 'end-day', id: 'routeEndDay', onclick: endDayTap }, 'End day'));
    v.append(h('button', { class: 'text-btn', id: 'clearPlan', onclick: () => { if (confirm('Clear the current plan? Stops marked done will be forgotten.')) clearPlan(); } }, 'Clear plan'));

    // alternatives (block AH, road notes 87 / 90 / 91): each card's times as the Route tab would show them (the same re-time, lunch
    // break in); the list stays open across re-renders until he closes it (S.altOpen, memory only); "Use this plan" checks the
    // picked plan's legs live before it shows (pickAlt)
    if (r.plans.length > 1) {
      v.append(h('details', { id: 'altList', open: S.altOpen ? true : null, ontoggle: (e) => { S.altOpen = !!e.target.open; } }, h('summary', null, 'Alternatives (' + (r.plans.length - 1) + ')'),
        r.plans.map((alt0, i) => {
          if (i === P.idx) return null;
          const alt = timedView(alt0);
          return h('div', { class: 'card alt-plan', 'data-alt': String(i) },
            h('div', { class: 'row spread' }, h('b', null, 'Plan ' + (i + 1) + ' · ' + Solver.formatDuration(alt.totalSec)), h('span', { class: 'times' }, '→ ' + fmt(alt.endArrival))),
            h('div', { class: 'muted' }, alt.order.map((id) => dName(pName(id))).join(' → ')),
            alt.violations.length ? h('div', { class: 'chip closed' }, alt.violations.length + ' window issue(s)') : null,
            h('button', { class: 'small', style: 'margin-top:8px', disabled: !!S.busy, onclick: () => pickAlt(i) }, 'Use this plan'));
        })));
    }
  }

  function closedDayCard(closed) { // "Day closed HH:MM" + View summary
    const when = DL.dateKey(closed.closedAtMs) === DL.dateKey(Date.now()) ? Clock.hm(closed.closedAtMs) : DL.fmtDate(DL.dateKey(closed.closedAtMs)) + ' ' + Clock.hm(closed.closedAtMs);
    return h('div', { class: 'card day-closed', id: 'dayClosedCard' }, h('div', { class: 'title' }, 'Day closed ' + when),
      h('button', { class: 'primary', id: 'viewSummary', style: 'margin-top:10px', onclick: () => openSummary(closed.dayKey) }, 'View summary'));
  }
  // Plan for tomorrow on the Route tab: the pinned strip with the preview's figures, directly under it "Plan for tomorrow · Tue 1 Dec ·
  // leaving 09:00", the stop cards in plan order (data-i = plan index), the end-point card, then the closed day's card. Every control
  // on them is disabled and has no handler (WAZE, MSG, REACHED, SKIP, ▲ / ▼, ARRIVED); nothing is watched, reached or kept awake.
  function renderPreview(v) {
    const pv = S.preview, plan = pv.plan;
    const hd = document.querySelector('.topbar');
    if (hd) document.documentElement.style.setProperty('--topbar-h', Math.round(hd.getBoundingClientRect().height) + 'px');
    v.prepend(h('div', { class: 'route-strip', id: 'routeStrip' }, Preview.stripText(plan, pv.departMs, Solver.formatDuration, fmt)),
      h('div', { class: 'preview-line', id: 'previewLine' }, Preview.lineText(pv.date)));
    const tl = h('div', { class: 'timeline', id: 'previewStops' });
    (plan.stops || []).forEach((stop, i) => { const c = previewCard(stop, i, pv); c.dataset.i = String(i); tl.append(c); });
    v.append(tl, previewEndCard(pv));
    const closed = routeClosed();
    if (closed) v.append(closedDayCard(closed));
  }
  const offBtn = (cls, label, extra) => h('button', Object.assign({ class: cls, type: 'button', disabled: true }, extra || {}), label);
  function previewNav() {
    const nav = S.settings.nav || 'waze', btns = [];
    if (nav === 'waze' || nav === 'both') btns.push(offBtn('small nav-btn', 'WAZE'));
    if (nav === 'google' || nav === 'both') btns.push(offBtn('small nav-btn', 'MAPS'));
    return btns;
  }
  // item 50: the DETOUR / CLOSED / LATE / FIRST pills leave the title row for the right end of the card's first item line, which
  // becomes one line (the item text, the contact tail when the place has one, then the pills; the tail gives way first, then the
  // item text; the pills are never cut). Returns the pills still for the title row: none, unless the card has no item line.
  function pillsToLine(lines, pills) {
    if (!pills.length || !lines.length) return pills;
    const l0 = lines[0];
    const tail = l0.querySelector('.contact-tail');
    if (tail) tail.remove();
    const kids = Array.from((l0.querySelector('.act-t') || l0).childNodes); // road note 118: the bold code is kept
    const cls = l0.className.split(' ').filter((c) => c && c !== 'has-contact').join(' ');
    lines[0] = h('div', { class: cls + ' has-pills' }, h('span', { class: 'act-t' }, kids), tail, h('span', { class: 'act-pills' }, pills));
    return [];
  }
  function previewCard(stop, i, pv) { // the stop card's own layout (same lines), every control disabled
    const place = pv.places[stop.placeId] || S.places[baseId(stop.placeId)] || { name: '' };
    const jobOf = (id) => (pv.jobs || []).find((x) => x.id === id) || S.jobs.find((x) => x.id === id);
    const customerOf = (a) => { const j = jobOf(a.jobId), pid = j && j.deliveryPlaceId; return pid ? ((pv.places[pid] || S.places[pid] || {}).name || '(unknown)') : '(no delivery)'; };
    const ofKind = (k) => (stop.actions || []).filter((a) => a.kind === k);
    const line = (cls, t) => h('div', { class: 'act ' + cls }, t);
    const pkT = siList(ofKind('pickup').map((a) => a.item)), dlT = siList(ofKind('deliver').map((a) => a.item || ((jobOf(a.jobId) || {}).inHandItem)));
    const lines = [].concat(
      ofKind('pickup').map((a, k) => line('collect', [a.item ? fullNode(a.item) : (pkT[k] || 'items'), ' → ' + dName(customerOf(a))])),
      ofKind('deliver').map((a, k) => line('deliver', dlT[k] || '—')),
      ofKind('errand').map((a) => line('errand', a.item || 'Errand')));
    const contactName = String(((S.places[baseId(stop.placeId)] || place || {}).contactName) || '').trim();
    if (contactName && lines.length) { const l0 = lines[0]; lines[0] = h('div', { class: l0.className + ' has-contact' }, h('span', { class: 'act-t' }, Array.from(l0.childNodes)), h('span', { class: 'muted contact-tail' }, ' · ' + contactName)); }
    const pills = [];
    if (stop.detour) pills.push(h('span', { class: 'pill detour' }, 'DETOUR'));
    if (stop.closedWarning) pills.push(h('span', { class: 'pill closed' }, 'CLOSED'));
    if (stop.late) pills.push(h('span', { class: 'pill closed' }, 'LATE'));
    if (stop.first) pills.push(h('span', { class: 'pill first' }, 'FIRST'));
    const headPills = pillsToLine(lines, pills);
    const head = h('div', { class: 'stop-head' }, h('span', { class: 'num' }, (i + 1) + '.'), h('span', { class: 'nm' }, dName(place.name)), headPills,
      h('span', { class: 'times' }, fmt(stop.arriveAt)),
      h('span', { class: 'move-btns' }, offBtn('move-btn', '▲', { 'data-move': 'up', 'aria-label': 'Move up' }), offBtn('move-btn', '▼', { 'data-move': 'down', 'aria-label': 'Move down' })));
    const btns = previewNav();
    if (ofKind('deliver').length && (S.places[baseId(stop.placeId)] || place).type !== 'supplier') btns.push(offBtn('small', 'MSG'));
    btns.push(offBtn('small ok', 'REACHED', { 'data-act': 'reached' }), offBtn('small', 'SKIP'));
    return h('div', { class: 'card stop preview' }, head, lines.length ? h('div', { class: 'stop-acts' }, lines) : null, h('div', { class: 'stop-btns' }, btns));
  }
  function previewEndCard(pv) {
    const end = pv.end || {};
    return h('div', { class: 'card stop endcard preview', id: 'endCard' },
      h('div', { class: 'stop-head' }, h('span', { class: 'nm' }, dName(end.name || 'End')), h('span', { class: 'times', id: 'endCardTime' }, fmt(pv.plan.endArrival))),
      h('div', { class: 'muted end-label' }, 'End of route'),
      h('div', { class: 'stop-btns' }, previewNav().concat([offBtn('small ok', 'ARRIVED', { id: 'arrivedBtn' })])));
  }

  function altCard(P) { // the "Avoid lunch" alternative, next to the current plan
    const A = P.alt, dismiss = () => { P.alt = null; render(); };
    if (!A.ok) {
      return h('div', { class: 'prompt', id: 'altCard' }, h('div', { class: 'title' }, 'Avoid lunch'), h('div', null, A.message),
        h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { class: 'small', onclick: dismiss }, 'OK')));
    }
    const d = Math.round(A.deltaMs / 60000);
    const delta = d === 0 ? 'same total time' : (d > 0 ? '+' + d : '−' + Math.abs(d)) + ' min total';
    return h('div', { class: 'card alt', id: 'altCard' },
      h('div', { class: 'row spread' }, h('div', { class: 'title' }, 'Avoid lunch alternative'), h('span', { class: 'chip alt-delta' + (d > 0 ? ' detour' : '') }, delta)),
      h('div', { class: 'muted' }, 'Arrive ' + ((P.ctx.end && P.ctx.end.name) || 'end') + ' ' + fmt(A.plan.endArrival) + ' (now ' + fmt(A.baseEnd) + ')'),
      A.plan.stops.map((s, i) => h('div', { class: 'alt-stop' },
        h('div', { class: 'row spread' }, h('b', null, (i + 1) + '. ' + dName(pName(s.placeId))), h('span', { class: 'times' }, fmt(s.arriveAt) + ' → ' + fmt(s.departAt))),
        s.waitSec >= 60 ? h('div', { class: 'muted' }, 'wait ' + Math.round(s.waitSec / 60) + ' min at ' + dName(pName(s.placeId))) : null)),
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', { class: 'primary grow', onclick: () => useAlt() }, 'Use this'),
        h('button', { class: 'grow', onclick: dismiss }, 'Keep current')));
  }

  // WAZE / MAPS per the Settings choice (same on stop cards and the end card). onTap = stamps the stop's navStartedAt
  // (the whole-route "Open in Google Maps" button has none: it never starts a stop's travel time).
  function navButtons(place, onTap) {
    const nav = S.settings.nav || 'waze', btns = [];
    if (nav === 'waze' || nav === 'both') btns.push(h('a', { class: 'btn small nav-btn', href: wazeUrl(place), target: '_blank', rel: 'noopener', onclick: onTap || null }, 'WAZE'));
    if (nav === 'google' || nav === 'both') btns.push(h('a', { class: 'btn small nav-btn', href: gmapsUrl(null, place, []), target: '_blank', rel: 'noopener', onclick: onTap || null }, 'MAPS'));
    return btns;
  }
  // The previous departure for travel timing: the last done stop's done time, else the day's start / the plan's departure.
  function prevDepartureMs(plan) {
    const di = lastDoneIdx(plan);
    if (di >= 0) return Date.parse(plan.stops[di].doneAt);
    const day = dayFor(Date.now(), false);
    return day && day.startedAt ? Date.parse(day.startedAt) : Date.parse(S.plan.ctx.departAtISO);
  }
  // A tap on a stop's own WAZE / MAPS: the FIRST one after the previous departure is that stop's navStartedAt (the link
  // still opens). Later taps, and taps on a reached / done / skipped stop, change nothing (Reached.stampNav).
  // Every tap is also a day-log event (type nav) - the day's timeline (Reached.dayTimeline) decides what it means.
  // the latest GPS fix when it is fresh (the app's own rule: at most 5 minutes old), else null: a tap stored with no position
  function freshPos(nowMs) {
    const f = S.loc.lastFix;
    return f && f.ok && f.lat != null && f.at != null && Solver.originFresh({ usedAt: f.at }, nowMs) ? { lat: f.lat, lng: f.lng } : null;
  }
  function logNav(stopId, nowMs, isEnd) {
    try {
      const day = dayFor(nowMs, false);
      if (!day) return;
      const pos = freshPos(nowMs); // the day start / each leg starts at the tap he drove away from (DayLog.navStart)
      DL.recordNav(day, { nowIso: new Date(nowMs).toISOString(), at: nowMs, stopId, end: isEnd, lat: pos ? pos.lat : null, lng: pos ? pos.lng : null });
      bgSaveDay(day);
    } catch (e) { /* never block the navigation link */ }
  }
  function navTap(stop0, i0) {
    if (previewShowing()) return; // Plan for tomorrow is showing: nothing on it can be done, reached, skipped or moved
    stopTapped();
    try {
      const ls = liveStop(stop0, i0);
      if (!ls) return;
      const nowMs = Date.now();
      if (!ls.stop.status) logNav(ls.stop.placeId, nowMs, false);
      syncWatch(); // native app: the day has started, so the background watcher starts from this tap
      const cur = curPlan(), next = Reached.stampNav(ls.stop, nowMs, prevDepartureMs(cur));
      if (next === ls.stop) return;
      ls.stop.navStartedAt = next.navStartedAt;
      savePlan();
    } catch (e) { /* never block the navigation link */ }
  }
  function navTapEnd() {
    if (previewShowing()) return; // Plan for tomorrow is showing: nothing on it can be done, reached, skipped or moved
    try {
      const cur = curPlan(), day = dayFor(Date.now(), false);
      if (!cur || (day && DL.arrivedEnd(day))) return; // after ARRIVED: ignored
      const nowMs = Date.now();
      logNav(null, nowMs, true);
      const next = Reached.stampNav({ navStartedAt: cur.endNavStartedAt }, nowMs, prevDepartureMs(cur));
      if (next.navStartedAt === cur.endNavStartedAt) return;
      cur.endNavStartedAt = next.navStartedAt;
      savePlan();
    } catch (e) { /* never block the navigation link */ }
  }

  // The end point is a real card: re-timed arrival, WAZE and ARRIVED (arrived = a day-log event + "arrived HH:MM" with Undo)
  function endCard(endArrival, arrEv) {
    const end = S.plan.ctx.end;
    const arrivedMs = arrEv ? Date.parse(arrEv.t) : null;
    const btns = navButtons(end, () => navTapEnd());
    btns.push(arrEv
      ? h('button', { class: 'small undo', id: 'undoArrived', 'aria-label': 'Undo arrived', onclick: () => undoArrivedEnd() }, 'Undo')
      : h('button', { class: 'small ok', id: 'arrivedBtn', onclick: () => markArrivedEnd() }, 'ARRIVED'));
    return h('div', { class: 'card stop endcard' + (arrEv ? ' arrived' : ''), id: 'endCard' },
      h('div', { class: 'stop-head' },
        h('span', { class: 'nm' }, dName(end.name || 'End')),
        h('span', { class: 'times', id: 'endCardTime' }, arrEv ? 'arrived ' + fmt(arrivedMs) : fmt(endArrival) + estMark(curEst.end))),
      h('div', { class: 'muted end-label' }, 'End of route'),
      h('div', { class: 'stop-btns' }, btns));
  }

  function stopCard(stop, i) {
    const P = S.plan;
    const place = S.places[stop.placeId] || P.ctx.places[stop.placeId] || S.places[baseId(stop.placeId)] || { name: '(place)' }; // never throws (item 41)
    const st = stop.status;
    const tag = stop.fuel ? 'Fuel · ' : '';
    if (st === 'skipped') { // greyed, no ETA (it is out of the re-time chain), Undo skip puts it back
      return h('div', { class: 'card stop skipped compact' }, h('div', { class: 'row spread' },
        h('div', { class: 'title' }, (i + 1) + '. ' + tag + dName(place.name)),
        h('span', { class: 'chip' }, 'Skipped'),
        h('button', { class: 'small undo', 'aria-label': 'Undo skip', onclick: () => undoSkip(stop, i) }, 'Undo skip')));
    }
    if (st === 'done') { // done stops collapse to one row (block H): [lead 36 px] [N. place] [time on site | Undo]
      // the lead slot: the WhatsApp-glyph send button / grey ✓ (sent) when the proof has one, else a plain green ✓ (not a button)
      // the right end: Undo on the last done stop, else the time ("25 min" with a Reached time, else the done time) - never both
      const undoable = i === lastDoneIdx(curPlan());
      const send = sendButton(stop);
      return h('div', { class: 'card stop done compact' + (send ? ' has-send' : '') }, h('div', { class: 'row spread' + (send ? ' send-row' : '') },
        send || h('span', { class: 'done-lead plain', 'aria-hidden': 'true' }, '✓'),
        h('div', { class: 'title' }, (i + 1) + '. ' + tag + dName(place.name)),
        undoable ? h('button', { class: 'small undo', 'aria-label': 'Undo done', onclick: () => undoDone(stop, i) }, 'Undo')
          : h('div', { class: 'muted times' }, Reached.doneLine(stop, fmt))));
    }
    if (stop.fuel) return fuelCard(stop, i, place);
    const hasDelivery = stop.actions.some((a) => a.kind === 'deliver');
    // Actions as boxes (same tokens as the Plan cards): COLLECT "item → customer", DELIVER items, ERRAND.
    const jobOf = (id) => (P.ctx.jobs || []).find((x) => x.id === id) || S.jobs.find((x) => x.id === id);
    const customerOf = (a) => {
      const j = jobOf(a.jobId), pid = j && j.deliveryPlaceId;
      return pid ? ((P.ctx.places[pid] || S.places[pid] || {}).name || '(unknown)') : '(no delivery)';
    };
    // one line per action; colour rule + arrow carry the meaning (amber pickup, teal delivery, green errand)
    const ofKind = (k) => stop.actions.filter((a) => a.kind === k);
    const line = (cls, t) => h('div', { class: 'act ' + cls }, t);
    // road note 106: one stop's items are shortened together, so two that differ only by a code keep their full text
    const pkT = siList(ofKind('pickup').map((a) => a.item)), dlT = siList(ofKind('deliver').map((a) => deliverRaw(a)));
    const lines = [].concat(
      ofKind('pickup').map((a, k) => line('collect', [a.item ? fullNode(a.item) : (pkT[k] || 'items'), ' → ' + dName(customerOf(a))])),
      ofKind('deliver').map((a, k) => line('deliver', dlT[k] || '—')),
      ofKind('errand').map((a) => line('errand', a.item || 'Errand')));
    // the place's contact name: small muted text at the end of the card's second line (the first job line), " · " before it,
    // cut with an ellipsis rather than wrapping (no new line)
    const contactName = String(((S.places[baseId(stop.placeId)] || place || {}).contactName) || '').trim();
    if (contactName && lines.length) {
      const l0 = lines[0];
      lines[0] = h('div', { class: l0.className + ' has-contact' }, h('span', { class: 'act-t' }, Array.from(l0.childNodes)), h('span', { class: 'muted contact-tail' }, ' · ' + contactName));
    }
    const pills = [];
    if (stop.detour) pills.push(h('span', { class: 'pill detour' }, 'DETOUR'));
    if (stop.closedWarning) pills.push(h('span', { class: 'pill closed' }, 'CLOSED'));
    if (stop.late) pills.push(h('span', { class: 'pill closed' }, 'LATE'));
    if (stop.first) pills.push(h('span', { class: 'pill first' }, 'FIRST')); // the First stop visit (a later second visit has none)
    const headPills = pillsToLine(lines, pills); // item 50: on the first item line
    // expanded section (state lives in openStops for this session only, keyed by place; not persisted)
    const wd = (() => { const d = new Date(stop.arriveAt).getDay(); return d === 0 ? 7 : d; })();
    const todays = (place.closedWindows || []).filter((w) => (Array.isArray(w.days) ? w.days : ALL_DAYS).indexOf(wd) >= 0);
    const more = h('div', { class: 'stop-more', hidden: !openStops.has(stop.placeId) },
      place.address ? h('div', null, place.address) : null,
      h('div', { class: 'times' }, fmt(stop.arriveAt) + ' → ' + fmt(stop.departAt) + estMark(curEst.stops.has(stop.placeId))),
      todays.length ? h('div', null, 'Closed today: ' + todays.map((w) => Clock.range(w.from, w.to)).join(', ')) : null,
      stop.waitSec > 60 ? h('div', null, 'Wait ~' + Math.round(stop.waitSec / 60) + ' min here before service starts.') : null,
      stop.detour ? h('div', null, 'Detour: not urgent, but visited before the last urgent delivery.') : null,
      stop.closedWarning ? h('div', null, 'Closed: expected arrival falls inside a closed window.') : null);
    const head = h('div', { class: 'stop-head', role: 'button', tabindex: '0', 'aria-expanded': String(openStops.has(stop.placeId)) },
      h('span', { class: 'num' }, (i + 1) + '.'),
      h('span', { class: 'nm' }, dName(place.name)),
      headPills,
      h('span', { class: 'times' }, fmt(stop.arriveAt) + estMark(curEst.stops.has(stop.placeId))),
      moveButtons(stop, i)); // ▲ ▼ at the right end of the title row (no extra line)
    const toggle = () => {
      const on = more.hidden; more.hidden = !on;
      head.setAttribute('aria-expanded', String(on));
      if (on) openStops.add(stop.placeId); else openStops.delete(stop.placeId);
    };
    head.onclick = toggle;
    head.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } };
    const btns = navButtons(place, () => navTap(stop, i));
    // the ETA message goes to customers only: a stop with no delivery (a just-collect pickup) or a supplier place has no MSG
    if (hasDelivery && (S.places[baseId(stop.placeId)] || place).type !== 'supplier') btns.push(h('button', { class: 'small', onclick: () => { stopTapped(); noteMsg(stop.placeId); const m = stopMessage(stop, P.shiftMs); shareMessage(m.place, m.text); } }, 'MSG'));
    btns.push(primaryBtn(stop, i)); // REACHED, then DONE: one button, the place and size DONE always had
    btns.push(h('button', { class: 'small', onclick: () => openSkipSheet(stop, i) }, 'SKIP')); // Skip for today / Cancel job
    const rin = reachedInline(stop, i); // "Reached 14:10 · auto  Undo" at the end of the card's action lines (no extra row)
    const keptSend = rin && keptProof(stop) ? sendButton(stop, true) : null; // Save & send, still here: SEND / SEND REST / SENT ✓ on that same line
    // ... and "Add photos" after it (the proof sheet in add mode for that proof): same line, no new row
    const addLink = rin && keptProof(stop) ? h('button', { class: 'link-undo add-photos', id: 'addPhotos-' + i, type: 'button', onclick: () => { const m = keptProof(stop); if (m) openProofSheet(stop, i, null, m); } }, 'Add photos') : null;
    return h('div', { class: 'card stop ' + (st || '') + (stop.detour ? ' detour' : '') + (rin ? ' reached' : '') },
      head, more,
      lines.length || rin ? h('div', { class: 'stop-acts' }, lines, rin ? (addLink
        // with Add photos the line stays ONE line: "Reached h:mm[ · auto]" · the send button · Add photos (item 49: no Undo here;
        // only the "Reached …" words could shrink, ellipsis)
        ? h('div', { class: 'muted reached-line has-add' }, h('span', { class: 'rl-text' }, rin[0]),
          keptSend ? [h('span', { class: 'rl-sep' }, ' · '), keptSend] : null, h('span', { class: 'rl-sep' }, ' · '), addLink)
        : h('div', { class: 'muted reached-line' }, rin, keptSend ? ' · ' : null, keptSend)) : null) : null,
      h('div', { class: 'stop-btns' }, btns));
  }

  // ---------- ▲ / ▼: the driver's own order (TravelTimes.moveStop) ----------
  // On every pending ordinary stop card (not done / skipped / fuel / end point). ▲ is off on the first pending stop, ▼ on the
  // last one before the end point. A tap swaps with the pending neighbour that way (a fuel stop keeps its place by moveStop's
  // rule), refuses a delivery before its own pickup (the notice names the item), re-times through the one timing path (learned
  // times, then only the missing legs fetched through the shared limiter; no re-solve) and turns the automatic re-order after
  // DONE / SKIP off until the next PLAN (P.manualOrder).
  function moveButtons(stop, i) {
    const cur = curPlan();
    if (!cur) return null;
    const pos = cur.stops.map((s, k) => (!s.status && !s.fuel ? k : -1)).filter((k) => k >= 0);
    const stopKey = (e) => { e.stopPropagation(); };
    const b = (dir, glyph, label, off) => h('button', { type: 'button', class: 'move-btn', 'data-move': dir < 0 ? 'up' : 'down', 'aria-label': label, disabled: off,
      onclick: (e) => { e.stopPropagation(); moveTap(stop, i, dir); }, onkeydown: stopKey }, glyph);
    return h('span', { class: 'move-btns' }, b(-1, '▲', 'Move up', i === pos[0]), b(1, '▼', 'Move down', i === pos[pos.length - 1]));
  }
  const moveRefusedText = (r) => "Can't move: " + si(r.item) + ' is collected at ' + dName(pName(r.pickupId)) + ', so ' + dName(pName(r.deliverId)) + ' must come after it';
  const MANUAL_ORDER_TEXT = 'Manual order — tap PLAN to let the app reorder';
  const manualOrderNote = () => (S.plan && S.plan.manualOrder ? h('div', { class: 'muted manual-order', id: 'manualOrderNote', role: 'status' }, MANUAL_ORDER_TEXT) : null);
  // a second ▲ / ▼ tap within 350 ms of the previous one is ignored (block G item 30: on the phone one press once moved a stop
  // more than one place; not reproduced by click, real touch, a mid-day PLAN or a tap during a leg fetch - tools/smoke-blockg.js)
  const MOVE_GUARD_MS = 350;
  let lastMoveTapAt = -Infinity;
  async function moveTap(stop0, i0, dir) {
    if (previewShowing()) return; // Plan for tomorrow is showing: nothing on it can be done, reached, skipped or moved
    const tNow = performance.now();
    if (tNow - lastMoveTapAt < MOVE_GUARD_MS) return;
    lastMoveTapAt = tNow;
    stopTapped();
    const P = S.plan, cur = curPlan();
    const ls = liveStop(stop0, i0);
    if (!P || !cur || !ls) return;
    const jobs = {};
    ((P.ctx && P.ctx.jobs) || []).forEach((j) => { jobs[j.id] = j; });
    S.jobs.forEach((j) => { jobs[j.id] = j; });
    const r = TT.moveStop(cur.stops, ls.i, dir, jobs, baseId);
    if (!r) return;
    if (r.refused) { banner(moveRefusedText(r.refused), 'info'); return; }
    banner(null);
    P.result.plans = [Object.assign({}, cur, { stops: r.stops, order: r.stops.filter((s) => !s.fuel).map((s) => s.placeId) })]; P.idx = 0;
    P.alt = null; P.reorder = null; P.manualOrder = true;
    const toFetch = fillMoveLegs(P); // learned now; estimates for the rest until TomTom answers
    retimeNow();
    await savePlan();
    render();
    if (!toFetch.length) return;
    const now = Date.now();
    for (const f of toFetch) {
      if (S.plan !== P || !S.settings.tomtomKey || navigator.onLine === false || ttOut()) break;
      try {
        const res = await ttLeg(f.a, f.b, null); // through the shared limiter (one request start every 300 ms)
        if (res && res.seconds != null) { setLeg(curPlan().model, f.i, f.j, res.seconds, false); TT.remember(S.mem, f.a, f.b, now, res, now); }
      } catch (e) { /* that leg keeps its estimate */ }
    }
    saveMemory();
    if (S.plan !== P) return;
    retimeNow();
    await savePlan();
    if (S.tab === 'route') render();
  }
  function setLeg(m, i, j, sec, est) { // into every slice where that cell is missing / estimated
    m.matrices.forEach((x) => {
      const v = x.m[i] && x.m[i][j], bad = v == null || !isFinite(v) || v < 0 || !!(x.est && x.est[i] && x.est[i][j]);
      if (!bad || !x.m[i]) return;
      x.m[i][j] = sec;
      if (est && !x.est) x.est = x.m.map((row) => row.map(() => false));
      if (x.est && x.est[i]) x.est[i][j] = !!est;
    });
  }
  // The legs the new order needs that the plan's table lacks: a learned time (this part of the day) goes in at once; the rest
  // get the straight-line estimate now and are returned to be fetched. -> [{i, j, a, b}]
  function fillMoveLegs(P) {
    const plan = curPlan(), m = plan.model, k = m.stopIds.length;
    const miss = TT.missingOrderLegs(plan, lastDoneIdx(plan));
    const nodeAt = (x) => {
      if (x === 0) return nodeOf('start', m.start, P.ctx.start && P.ctx.start.id);
      if (x === k + 1) return nodeOf('end', m.end, P.ctx.end && P.ctx.end.id);
      const key = m.stopIds[x - 1], pl = S.places[baseId(key)] || P.ctx.places[key];
      return pl ? nodeOf(key, pl, baseId(key)) : null;
    };
    const bucket = TT.bucketOf(Date.now()), out = [];
    miss.forEach(({ i, j }) => {
      const a = nodeAt(i), b = nodeAt(j);
      if (!a || !b) return;
      const l = a.pid != null && b.pid != null ? TT.learned(S.mem, a.pid, b.pid, bucket) : null;
      if (l) { setLeg(m, i, j, l.s, false); return; }
      setLeg(m, i, j, Budget.estSec(a, b), true);
      out.push({ i, j, a, b });
    });
    return out;
  }

  // ---------- REACHED before DONE ----------
  // Reached on a proof stop (the DONE tap would complete a delivery whose item is collected: Proof.isProofStop over the same
  // OnBoard.doneSplit markDone uses): "📷 PROOF" (amber) in the DONE spot; every other stop keeps "✓ DONE".
  // a reached collection at a supplier (Proof.isCollectionStop: a pickup to collect, no delivery on the stop) takes PROOF too
  const stopPlaceType = (stop) => ((S.places[baseId(stop.placeId)] || placeOfStop(stop) || {}).type || '');
  // item 53: the plan's skipped stops (a delivery whose every missing pickup is skipped today is delivered with what he has)
  const skippedPlaceIds = () => { const p = curPlan(); return p ? p.stops.filter((s) => s.status === 'skipped' && !s.fuel).map((s) => s.placeId) : []; };
  const doneSplitOf = (stop) => OnBoard.doneSplit(stop, S.jobs, placeNameOf, skippedPlaceIds());
  const proofKindNow = (stop) => (stop.fuel ? null : Proof.proofKindOf(stop, doneSplitOf(stop), stopPlaceType(stop)));
  const isProofStopNow = (stop) => !!proofKindNow(stop);
  const primaryBtn = (stop, i) => {
    const reached = Reached.isReached(stop), proof = reached && isProofStopNow(stop) && !keptProof(stop); // a kept proof: plain DONE
    return h('button', { class: 'small ok', 'data-act': proof ? 'proof' : reached ? 'done' : 'reached', onclick: () => primaryTap(stop, i) }, proof ? '📷 PROOF' : Reached.buttonLabel(stop));
  };
  function reachedInline(stop, i) { // text + a small Undo, or null while the stop is not reached
    return Reached.isReached(stop)
      ? [Reached.reachedText(stop, fmt), ' ', h('button', { class: 'link-undo', type: 'button', 'aria-label': 'Undo reached', onclick: () => undoReachedTap(stop, i) }, 'Undo')]
      : null;
  }
  const placeOfStop = (s) => S.places[s.placeId] || (S.plan && S.plan.ctx.places[s.placeId]) || null;

  async function afterReachChange() { // shared tail of Reached / Undo reached: re-time (on site = departure from reached + dwell), repaint, save
    S.loc.origin = null;
    retimeNow();
    if (S.tab === 'route') render();
    await savePlan();
  }
  function reachStop(stop, source, at) { // stamps the live stop; false when it cannot be reached (done, skipped, already reached)
    if (!stop || stop.status || Reached.isReached(stop)) return false;
    const now = Date.now(), t = at != null && isFinite(at) && at <= now ? at : now; // auto: the time he stopped (item 62)
    Object.assign(stop, Reached.stampReached(stop, t, source));
    delete stop.noAutoReach; // a REACHED (tap or auto) lifts an earlier Undo's hold (stampReached has none; assign keeps old keys)
    return true;
  }
  async function markReached(stop0, i0) { // REACHED: nothing but the stamp, the re-time and the repaint (no message, no day-log entry)
    if (previewShowing()) return; // Plan for tomorrow is showing: nothing on it can be done, reached, skipped or moved
    const ls = liveStop(stop0, i0);
    if (!ls || !reachStop(ls.stop, 'tap')) return;
    await afterReachChange();
  }
  async function undoReachedTap(stop0, i0) { // back to REACHED; no auto-Reached here until he has been more than the distance away (or taps REACHED)
    if (previewShowing()) return; // Plan for tomorrow is showing: nothing on it can be done, reached, skipped or moved
    const ls = liveStop(stop0, i0);
    if (!ls || ls.stop.status || !Reached.isReached(ls.stop)) return;
    Object.assign(ls.stop, Reached.undoReached(ls.stop));
    await afterReachChange();
    refreshFromLocation({ trigger: 'undo' });
  }
  // The one primary button: REACHED first, then DONE. For 500 ms after the stop became reached it ignores taps. An auto-Reached is
  // stamped with the time he stopped (item 62), so its guard runs from the moment it fired (arFired), not from that stamp.
  let arFired = null; // {id, at}: the last auto-Reached and when it fired (memory only)
  function primaryTap(stop0, i0) {
    if (previewShowing()) return; // Plan for tomorrow is showing: nothing on it can be done, reached, skipped or moved
    stopTapped();
    const ls = liveStop(stop0, i0);
    if (!ls) return;
    if (!Reached.isReached(ls.stop)) return markReached(stop0, i0);
    if (Reached.tapIgnored(ls.stop, Date.now())) return;
    if (arFired && arFired.id === ls.stop.placeId && Date.now() - arFired.at >= 0 && Date.now() - arFired.at < Reached.TAP_GUARD_MS) return;
    if (isProofStopNow(ls.stop) && !keptProof(ls.stop)) return openProofSheet(stop0, i0); // the proof sheet completes it (markDone with the proof)
    return markDone(stop0, i0); // (a proof kept with "Save & send, still here" completes it here)
  }
  function toastUndo(msg, fn) {
    const t = document.getElementById('toast');
    t.replaceChildren(msg + ' · ', h('button', { class: 'toast-undo', type: 'button', onclick: () => { t.hidden = true; fn(); } }, 'Undo'));
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 8000);
  }
  // Auto-reach (setting on, app open): called with every fresh GPS fix. Reached.autoReachTarget holds the rules.
  function autoReachCheck(fix) {
    if (previewShowing()) return false; // Plan for tomorrow is showing: nothing on it can be done, reached, skipped or moved
    try {
      const P = S.plan, plan = curPlan();
      if (!P || !plan || !fix || !fix.ok) return false;
      const stops = plan.stops.map((s) => { const pl = placeOfStop(s); return pl ? { id: s.placeId, lat: pl.lat, lng: pl.lng, status: s.status, reachedAt: s.reachedAt, noAutoReach: s.noAutoReach, fuel: !!s.fuel, actions: s.actions || [] } : null; }).filter(Boolean);
      if (P.ctx.end) stops.push({ id: END_ID, lat: P.ctx.end.lat, lng: P.ctx.end.lng, isEnd: true });
      const jobs = {}; // the jobs as they are NOW (a pickup's done flag is set by DONE at that pickup): Reached.canAutoReach
      ((P.ctx && P.ctx.jobs) || []).forEach((j) => { jobs[j.id] = j; });
      S.jobs.forEach((j) => { jobs[j.id] = j; });
      // within the Auto-Reached distance AND still (below 1.4 m/s, or no speed) for 20 s; never while he is within the distance of a stop he
      // reached and has not marked DONE: Reached.autoReachStep (item 62). The Reached time is when he stopped (step.at).
      const step = Reached.autoReachStep(S.arTrack, fix, stops, { enabled: S.settings.autoReach !== false, visible: document.visibilityState === 'visible' || Native.bg.running(), now: Date.now(), jobs, radiusM: Reached.radiusOf(S.settings.autoReachM) });
      S.arTrack = step.track;
      // an Undo of Reached holds auto-Reached off for that stop until a fix puts the driver more than the distance away
      if (step.rearm && step.rearm.length) {
        let lifted = false;
        plan.stops.forEach((s) => { if (s.noAutoReach && !s.status && step.rearm.indexOf(s.placeId) >= 0) { delete s.noAutoReach; lifted = true; } });
        if (lifted) savePlan();
      }
      const id = step.id;
      if (!id) return false;
      const idx = plan.stops.findIndex((s) => s.placeId === id && !s.status), live = plan.stops[idx];
      if (!reachStop(live, 'auto', step.at)) return false;
      arFired = { id: live.placeId, at: Date.now() };
      afterReachChange();
      toastUndo('Reached ' + dName((placeOfStop(live) || {}).name || '') + ' ' + fmt(live.reachedAt) + ' (auto)', () => undoReachedTap(live, idx));
      arrivalNote(live); // native app: the arrival notification
      return true;
    } catch (e) { return false; }
  }
  // ---------- GPS WATCH: auto-reach while the app stays open ----------
  // Before this, positions came only from one-off getCurrentPosition calls (Route tab opened, launch, back in the foreground,
  // DONE / SKIP / Undo, status-line tap; at most one per 2 min) and the minute tick only repainted, so with the app left
  // open no new fix arrived and auto-reach never re-ran. Now ONE navigator.geolocation.watchPosition runs while the page is
  // visible, a stop is pending and the day is open (Reached.shouldWatch), and is cleared otherwise: never in the background,
  // never two. It starts only when the location permission is already granted (it never prompts). Every position takes
  // the same path as any fix (takeFix): stored with its time, auto-reach evaluated at once, the route re-timed at most
  // once per 30 s (an auto-reach re-times at once). Errors never toast: denied / unavailable stop it until the next
  // visibility change; a timeout leaves it running (the platform keeps trying).
  const W = { id: null, starting: false, blocked: false, lastRetimeAt: null };
  // ---------- KEEP THE SCREEN ON while a day is running (wakelock.js) ----------
  // A day is running for the lock: a plan exists for TODAY and End day has not closed it (any tab counts). The browser drops the
  // lock whenever the page is hidden: it is asked again on visible, after PLAN, and kept in step on every render (End day releases).
  function lockWanted() {
    if (!S.settings || S.settings.keepScreenOn === false || !S.plan || !curPlan()) return false;
    if (previewShowing()) return false; // no wake lock while Plan for tomorrow is showing
    const k = planDayKey();
    if (k !== DL.dateKey(Date.now())) return false;
    const d = S.days[k];
    return !(d && d.closed);
  }
  const wake = WakeKeep.create({ nav: () => navigator, wanted: lockWanted, visible: () => document.visibilityState === 'visible', onChange: () => paintWake() });
  const wakeText = () => (S.settings.keepScreenOn === false ? '' : WakeKeep.STATUS_TEXT[wake.state()] || '');
  function paintWake() { const el = document.getElementById('wakeState'); if (el) el.textContent = wakeText(); }
  function watchWanted() {
    if (previewShowing()) return false; // no GPS watch while Plan for tomorrow is showing
    const day = S.plan ? S.days[planDayKey()] : null;
    return Reached.shouldWatch({ visible: document.visibilityState === 'visible', hasPendingStop: hasPendingStop(curPlan()), dayClosed: !!(day && day.closed) });
  }
  // ---------- NATIVE APP: background location, the arrival notification, its tap (native.js) ----------
  // today's plan is on the Route (not Plan for tomorrow) and End day has not closed its day; started or not
  function todayRunning() {
    if (!S.plan || !curPlan() || previewShowing()) return false;
    const k = planDayKey();
    if (k !== DL.dateKey(Date.now())) return false;
    const d = S.days[k];
    return !(d && d.closed);
  }
  // The plugin's watcher is wanted while Background location is on (Waypoint's setting AND the phone's permission) and the running
  // day has started (its first navigation tap, or a Reached / Done / Skip): from then until End day it feeds takeFix in place of the page's
  // own watchPosition, on screen and in the background alike. It is only ever STARTED while the app is on screen.
  function bgWanted() {
    return Native.inShell && Native.bg.on() && todayRunning() && dayRunning(); // dayRunning: started (a navigation tap, a Reached, a Done or a Skip)
  }
  function onBgFix(fix) { try { if (bgWanted()) takeFix(fix, 'watch'); } catch (e) { /* never break the page */ } }
  function syncBg() { // -> true while the plugin's watcher is (being) used
    if (!Native.inShell) return false;
    if (!bgWanted()) { if (Native.bg.running()) Native.bg.stop(); return false; }
    if (!Native.bg.running() && document.visibilityState === 'visible') Native.bg.start(onBgFix);
    return Native.bg.running();
  }
  // "Reached Camozzi" / "Collect: Fotek sensor, belt" (Native.arrivalText), posted when auto-Reached marks a stop. It goes when the
  // stop is done, skipped or its Reached is undone, and when the day closes (savePlan -> Native.reached.keep).
  function arrivalNote(stop) {
    if (!Native.inShell || !stop) return;
    try {
      const acts = (stop.actions || []).map((a) => ({ kind: a.kind === 'pickup' || a.kind === 'deliver' ? a.kind : 'errand', item: a.kind === 'deliver' ? deliverItem(a) : si(a.item) }));
      Native.reached.post(stop.placeId, Native.arrivalText(dName((placeOfStop(stop) || {}).name || ''), acts, isProofStopNow(stop) && !keptProof(stop)));
    } catch (e) { /* Reached is recorded either way */ }
  }
  function reachedOpenIds() { // the stops whose arrival notification may stay: reached, still open, day not closed
    const p = curPlan();
    return p && todayRunning() ? p.stops.filter((s) => !s.status && Reached.isReached(s)).map((s) => s.placeId) : [];
  }
  function openStopCard(stopId) { // a tap on the arrival notification: the Route tab, with that stop's card in view
    const p = curPlan();
    if (!p) return;
    if (S.tab !== 'route') openTab('route');
    const i = p.stops.findIndex((s) => s.placeId === stopId);
    const el = i >= 0 ? document.querySelector('.card.stop[data-i="' + i + '"]') : null;
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center' });
  }
  function stopWatch() {
    if (W.id == null) return;
    try { navigator.geolocation.clearWatch(W.id); } catch (e) { /* ignore */ }
    W.id = null;
  }
  async function syncWatch() {
    try {
      const geo = navigator.geolocation;
      if (syncBg()) { stopWatch(); return; } // native app, day started: the plugin's watcher is the one watch
      if (!watchWanted()) { stopWatch(); return; }
      if (W.id != null || W.starting || W.blocked || !geo || typeof geo.watchPosition !== 'function') return;
      W.starting = true;
      let granted = false;
      try { granted = !!(navigator.permissions && navigator.permissions.query) && (await navigator.permissions.query({ name: 'geolocation' })).state === 'granted'; } catch (e) { granted = false; }
      W.starting = false;
      if (!granted || W.id != null || !watchWanted()) return;
      W.id = geo.watchPosition(onWatchPosition, onWatchError, Reached.WATCH_OPTS);
    } catch (e) { W.starting = false; }
  }
  function onWatchPosition(p) {
    try {
      if (W.id == null || !watchWanted() || !p || !p.coords) return; // a late callback after clearWatch
      takeFix({ ok: true, lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, at: p.timestamp != null ? p.timestamp : Date.now(), speed: p.coords.speed != null && isFinite(p.coords.speed) ? p.coords.speed : null }, 'watch');
    } catch (e) { /* never break the page */ }
  }
  function onWatchError(e) {
    const code = e && e.code;
    if (code === 3) return; // TIMEOUT: the watch keeps trying by itself
    stopWatch(); W.blocked = true; // denied / unavailable: retried on the next visibility change
    const reason = code === 1 ? 'denied' : 'nofix';
    if (S.loc.reason !== reason) { S.loc.reason = reason; paintTimesLine(); } // the status line says why, as before (no toast)
  }
  // One fix (watch update, or the fresh foreground fix): store it, auto-reach, then re-time. A WATCH position never calls
  // TomTom: it only re-times locally (at most once per 30 s), counting the ETAs down from the last TomTom-based times.
  function takeFix(fix, src) {
    S.loc.lastFix = fix;
    const now = Date.now();
    if (autoReachCheck(fix)) { W.lastRetimeAt = now; return; } // auto-reach re-times at once (afterReachChange)
    if (src === 'watch') {
      if (!Reached.retimeDue(W.lastRetimeAt, now)) return;
      W.lastRetimeAt = now;
      if (S.plan && retimeNow()) { savePlan(); if (S.tab === 'route' && !document.querySelector('.backdrop')) render(); }
      return;
    }
    refreshFromLocation({ fix, trigger: 'visible' }); // the foreground fix: a live re-time if Budget allows (5-min gap, guard)
  }
  // The minute timer's live re-time: while visible with a stop pending, once every 10 minutes (Budget.PERIOD_MS), using the
  // watch's last fix when it is under a minute old (else one quick fix). Stopped by the daily guard.
  function liveTick() {
    if (!S.plan || S.loc.busy || document.visibilityState !== 'visible' || !hasPendingStop(curPlan()) || routeClosed()) return;
    const fx = S.loc.lastFix, fresh = fx && fx.ok && Date.now() - (fx.at || 0) <= 60000;
    refreshFromLocation({ trigger: 'tick', fix: fresh ? fx : undefined });
  }
  // Back in the foreground: one immediate FRESH fix (no cached position); auto-reach is evaluated when it arrives.
  async function freshFixNow() {
    const P = S.plan;
    if (!P) return;
    const fix = await quickFix(false, true);
    if (S.plan !== P) return;
    if (fix.ok) takeFix(fix, 'visible'); else refreshFromLocation({ fix, trigger: 'visible' });
  }

  // ---------- LUNCH BREAK (the driver's; the rules live in lunchbreak.js) ----------
  // Today's state {date, startedAt, endedAt, skipped} survives reloads (meta:lunchBreak). The day log gets the REAL break
  // only (breakStartedAt / breakEndedAt on the day record); an assumed break that never started is not logged.
  function lunchDayKey() { return planDayKey() || DL.dateKey(Date.now()); }
  function curLunch() {
    const k = lunchDayKey();
    if (!S.lunch || S.lunch.date !== k) S.lunch = LunchBreak.forDay(S.lunch, k);
    return S.lunch;
  }
  const saveLunch = () => WPStore.set('meta', 'lunchBreak', S.lunch).catch(() => {});
  const hasPendingStop = (plan) => !!(plan && plan.stops.some((s) => !s.status));
  async function lunchChanged() { // re-time from now with the new break state, repaint, save
    retimeNow(); // a live origin stays valid: the break only moves the departure
    await saveLunch();
    await savePlan();
    if (S.tab === 'route') render();
  }
  async function lunchStart() {
    const st = curLunch(), now = Date.now();
    if (LunchBreak.phase(st, S.settings, now) !== 'assumed') return;
    S.lunch = LunchBreak.start(st, now);
    try { const d = dayFor(now, true); DL.recordBreakStart(d, { nowIso: iso(now) }); bgSaveDay(d); } catch (e) { /* never break the bar */ }
    await lunchChanged();
  }
  async function lunchEnd(auto) { // End break (or the length elapsed: auto)
    const st = curLunch(), now = Date.now();
    if (st.startedAt == null || st.endedAt != null) return;
    S.lunch = auto ? LunchBreak.autoEnd(st, S.settings, now) : LunchBreak.end(st, S.settings, now);
    if (S.lunch.endedAt == null) return;
    try { const d = dayFor(st.startedAt, false) || dayFor(now, true); DL.recordBreakEnd(d, { nowIso: iso(S.lunch.endedAt) }); bgSaveDay(d); } catch (e) { /* ignore */ }
    await lunchChanged();
    if (!auto) { const t = LunchBreak.takenText(S.lunch); if (t) toast(t); } // his End break tap: "Break: 42 min"
  }
  async function lunchSkip() { S.lunch = LunchBreak.skip(curLunch()); await lunchChanged(); }
  async function lunchUndoSkip() { S.lunch = LunchBreak.unskip(curLunch()); await lunchChanged(); }
  // once a minute, on launch and back in the foreground: a break whose length elapsed ends by itself
  function lunchTick() {
    const st = curLunch();
    if (st.startedAt != null && st.endedAt == null && LunchBreak.phase(st, S.settings, Date.now()) === 'taken') lunchEnd(true);
  }
  // The slim bar above the stop list (never a modal): Start / Skip today, then "Lunch until 13:20 · End break".
  function lunchBar(plan) {
    const b = LunchBreak.bar(curLunch(), S.settings, Date.now(), hasPendingStop(plan));
    if (!b || b.kind === 'skipped') return null;
    if (b.kind === 'active') {
      return h('div', { class: 'lunch-bar active', id: 'lunchBar' }, h('span', { class: 'lunch-text' }, 'Lunch until ' + fmt(b.untilMs)),
        ' · ', h('button', { class: 'link-btn', type: 'button', id: 'lunchEnd', onclick: () => lunchEnd(false) }, 'End break'));
    }
    return h('div', { class: 'lunch-bar', id: 'lunchBar' },
      h('button', { class: 'small lunch-start', type: 'button', id: 'lunchStart', onclick: () => lunchStart() }, b.label),
      h('button', { class: 'link-btn', type: 'button', id: 'lunchSkip', onclick: () => lunchSkip() }, 'Skip today'));
  }
  // "Lunch skipped · Undo" in the Route header area, until End day closes the day
  function lunchSkippedLine() {
    const day = S.days[lunchDayKey()];
    if (LunchBreak.phase(curLunch(), S.settings, Date.now()) !== 'skipped' || (day && day.closed)) return null;
    return h('div', { class: 'muted lunch-skipped', id: 'lunchSkipped' }, 'Lunch skipped · ',
      h('button', { class: 'link-undo', type: 'button', id: 'lunchUndoSkip', 'aria-label': 'Undo lunch skipped', onclick: () => lunchUndoSkip() }, 'Undo'));
  }
  // where the break sits in the timeline (assumed: "Lunch break ~12:40–13:40"; real: "Lunch break until 13:20")
  function lunchMarker(plan) {
    const L = plan && plan.lunch;
    if (!L) return null;
    return h('div', { class: 'muted lunch-marker', id: 'lunchMarker' }, L.kind === 'active' ? 'Lunch break until ' + fmt(L.endMs) : 'Lunch break ~' + fmt(L.startMs) + '–' + fmt(L.endMs));
  }

  // the stop object a button was rendered with may belong to an older plan object (re-timing replaces them): re-find it
  function liveStop(stop, i) {
    const cur = curPlan();
    if (!cur) return null;
    const ci = cur.stops[i] && cur.stops[i].placeId === stop.placeId ? i : cur.stops.findIndex((s) => s.placeId === stop.placeId && !s.status);
    return ci < 0 ? null : { stop: cur.stops[ci], i: ci };
  }

  // opts.proof: the saved proof of delivery (the proof sheet's Save & done / No photo). A proof stop is never completed without one:
  // without it the tap opens the proof sheet instead.
  async function markDone(stop0, i0, opts) {
    if (previewShowing()) return; // Plan for tomorrow is showing: nothing on it can be done, reached, skipped or moved
    const P = S.plan;
    const ls = liveStop(stop0, i0);
    if (!ls) return;
    const stop = ls.stop, i = ls.i;
    // a proof saved earlier with "Save & send, still here" completes the stop now (never asked for again); its DONE time is this tap
    const kept = !(opts && opts.proof) ? keptProof(stop) : null;
    const proof = (opts && opts.proof) || kept || null;
    const nowIso = (!kept && proof && proof.doneAt) || new Date().toISOString();
    // a delivery whose item is not collected yet is never completed: it stays open on its job (OnBoard.doneSplit); a card holding
    // nothing else completes nothing and stays as it is. Either way the notice names the item and where it is collected.
    const split = stop.fuel ? { apply: stop.actions || [], held: [], partial: [], notice: null } : doneSplitOf(stop);
    if (split.held.length && !split.apply.length) { banner(split.notice, 'info'); return; }
    if (!proof && !(opts && opts.noProof) && Proof.proofKindOf(stop, split, stopPlaceType(stop))) { openProofSheet(stop0, i0); return; } // noProof: No photo at a collection
    if (split.held.length) { stop.leftOpen = split.held; stop.actions = split.apply; } // Undo of this DONE puts them back on the card
    // item 53: a delivery whose missing pickups are all skipped today delivers what he has: its job splits in two on this tap (it
    // keeps the collected pickups and is done below; a rest job holds the others, pending, and rolls to tomorrow). Undo merges back.
    const parts = [];
    if ((split.partial || []).length) {
      stop.actions = split.apply; // the lines name only the collected items (the proof, caption and day log follow)
      for (const pr of split.partial) {
        const res = OnBoard.splitRest(S.jobs, pr.jobId, pr.idx);
        if (!res) continue;
        S.jobs = res.jobs;
        await saveJob(res.rest);
        relinkJob(pr.jobId, res.rest.id, res.rest.pickups.map((p) => p.placeId), stop);
        parts.push({ jobId: pr.jobId, restId: res.rest.id, pickups: res.prev.pickups, item0: pr.item0, rest: res.rest });
      }
    }
    const proofJobs = new Set(proof ? proof.jobIds || [] : []);
    if (proof) stop.proofId = proof.id; // the done card's SEND TO GROUP; Undo voids it
    for (const a of stop.actions) {
      const j = S.jobs.find((x) => x.id === a.jobId);
      if (!j) continue;
      if (a.kind === 'pickup') {
        const mine = (j.pickups || []).filter((p) => p.placeId === stop.placeId && !p.done);
        const p = mine.find((q) => (q.item || '') === (a.item || '')) || mine[0];
        if (p) { p.done = true; p.doneAt = nowIso; } // when it was collected (the "With you" bar shows it)
        if (!j.deliveryPlaceId && !j.errandPlaceId && j.pickups.every((q) => q.done)) { j.status = 'done'; j.doneAt = nowIso; }
      } else { j.status = 'done'; j.doneAt = nowIso; }
      if (a.kind === 'deliver' && proofJobs.has(j.id)) j.proofId = proof.id; // history / export find the proof from the job
      await saveJob(j);
      // a collect-only job marked DONE leaves a loose item with the driver (not a job: job counts never change)
      if (a.kind === 'pickup' && OnBoard.isCollectOnly(j) && j.status === 'done') await setLoose(OnBoard.addForJob(S.loose, j, { nameOf: placeNameOf, at: Date.parse(nowIso) }));
    }
    stop.status = 'done';
    stop.doneAt = nowIso;
    S.loc.origin = null;
    logDone(stop, nowIso, proof); // synchronous, in memory: never delays DONE (save + geolocation fix happen in the background)
    if (parts.length) { // item 53: the day's snapshot follows the split (Delivered: the collected items; the rest job: Not done)
      let sday = null;
      try { sday = dayFor(Date.parse(nowIso), false); } catch (e) { sday = null; }
      stop.partial = parts.map((p) => ({ jobId: p.jobId, restId: p.restId, pickups: p.pickups, item0: p.item0, snap: sday ? DL.splitSnap(sday, p.jobId, p.rest) : null }));
      if (sday) bgSaveDay(sday);
    }
    // item 48: the items crossed out on the proof sheet stayed with him: recorded as "Took back an item" records them (no toast)
    const notAcc = proof && !Proof.isCollection(proof) ? (proof.notAccepted || []) : [];
    if (notAcc.length) await recordNotAccepted(notAcc);
    P.alt = null;
    P.result.plans = [P.result.plans[P.idx]]; P.idx = 0; // alternatives pre-date this DONE: drop them
    // live re-timing: from this stop, at the DONE time, order unchanged - shown at once, never waiting for the network
    P.result.plans[0] = timedPlan(P.result.plans[0], i, nowIso);
    P.shiftMs = 0;
    render();
    // (no whole-matrix refresh at a DONE: the live re-time below asks TomTom for the next leg only)
    const plan = P.result.plans[0];
    P.prompt = null; // no "Send ETA to ...?" card any more (MSG on the card stays)
    if (!plan.stops.some((s) => !s.status)) toast('Run complete 🎉');
    await savePlan();
    render();
    if (split.notice) banner(split.notice, 'info'); else dayCompleteBanner();
    afterStop('done'); // after DONE: the live look-ahead (Part F) or one next-stop re-time; never blocks
    // a proof with photos not yet fully sent: the send sheet for it at once (nothing is shared until he taps; closing it leaves the
    // SEND link on the done card). Not after No photo (no photos).
    const pm = proof ? PF.meta.get(proof.id) || proof : null;
    if (pm && pm.state === 'done' && (pm.photoIds || []).length && (!pm.sentAt || Proof.extrasDue(pm)) && !PF.sendSheet) openSendSheet(pm.id);
  }

  // ---------- PROOF OF DELIVERY (proof.js) ----------
  // PROOF on a reached proof stop opens a full-screen sheet: Item photo / DO photo (the in-app camera, camera.js; at most 6 of each,
  // each saved to IndexedDB under a draft the moment it is taken; a DO shot goes through the corner screen, scan.js, first),
  // "Received by", Save & done (item photos stamped, DO photos re-encoded without a band, then markDone with the proof), No photo
  // (a reason chip, then markDone), Cancel (deletes the draft). A done card with an unsent proof shows SEND TO GROUP.
  const PF = { meta: new Map(), files: new Map(), extra: new Map(), sheet: null, sendSheet: null }; // extra: proofId -> [File] (Add photos after the send) // meta: proofId -> record (no blobs); files: proofId -> [File] (today's unsent); sendSheet: {sh, id}
  const WA_GLYPH = 'whatsapp-glyph.svg'; // copied byte-for-byte from the brand pack (README); never drawn by the app
  const proofDayKey = () => DL.dateKey(Date.now());
  const stopItems = (split, coll) => siList(coll ? Proof.proofPickups(split).map((a) => a.item) : Proof.proofDeliveries(split).map((a) => deliverRaw(a))).map((t) => t || 'Item');
  const stopJobIds = (split, coll) => (coll ? Proof.proofPickups(split) : Proof.proofDeliveries(split)).map((a) => a.jobId);
  function voidProof(id) {
    const m = PF.meta.get(id);
    if (m) m.state = 'void';
    PF.files.delete(id);
    Proof.getProof(id).then((p) => { if (p) { p.state = 'void'; return Proof.putProof(p); } }).catch(() => {});
  }
  // inline = on an open stop's "Reached" line (Save & send, still here): a small link, so the card gains no line
  // SENT ✓ opens the viewer of that proof's photos; SEND THE REST (step 2 due) reopens the step-2 sheet, never step 1. On an open
  // stop (inline) the SEND link opens the send sheet (SEND TO GROUP, View photos, Later); on a done stop SEND TO GROUP shares at once.
  // the send state of a stop's proof (the one place this is decided): 'to-send' (SEND TO GROUP), 'rest' (SEND THE REST: step 2
  // due), 'sent' (SENT ✓), or null (no proof, or not a done one: no send control)
  function sendStateOf(stop) {
    const m = stop.proofId && PF.meta.get(stop.proofId);
    return m ? Proof.sendStateOf(m, !!S.settings.proofCaptionFirst) : null; // photos added after the send (extraIds): 'to-send'
  }
  // inline (the Reached line with Add photos, item 49): a 30 x 18 px button; the done card's lead slot (block H): a 36 px button.
  // Both: the WhatsApp glyph only ('to-send' / 'rest', green) or a grey ✓ ('sent'); data-send carries the state
  function sendButton(stop, inline) {
    const state = sendStateOf(stop);
    if (!state) return null;
    const m = PF.meta.get(stop.proofId);
    const sent = state === 'sent', rest = state === 'rest';
    const glyph = () => h('img', { class: 'wa-glyph', src: WA_GLYPH, alt: '', 'aria-hidden': 'true' });
    return h('button', { class: (inline ? 'send-inline' : 'small send-group lead') + (sent ? ' sent' : '') + (rest ? ' send-rest' : ''), type: 'button', 'data-act': 'send', 'data-proof': m.id,
      'data-send': state,
      'aria-label': sent ? 'Sent to group, view the photos' : rest ? 'Send the rest of the photos to the group' : 'Send to group',
      onclick: () => (sent ? openProofViewer(m.id) : rest || inline ? openSendSheet(m.id) : sendTap(m.id)) },
      sent ? '✓' : glyph());
  }
  // The send sheet. Step 2 due: "Step 2 of 2 - send the DO photos", one large WhatsApp-green SEND THE REST (the remaining files, no
  // text, no title; the proof is marked sent only when that share settles), a small Later. Otherwise (an open stop's SEND link):
  // the place name and SEND TO GROUP. Both carry "View photos" (the viewer: view, Delete this proof). A tap outside does not close
  // it (only Later / View photos / the share), so a stray tap cannot lose step 2.
  function openSendSheet(id) {
    const m = PF.meta.get(id);
    if (!m || m.state !== 'done') return;
    closeSendSheet();
    const n = (m.photoIds || []).length, two = !!S.settings.proofCaptionFirst;
    const rest = Proof.restDue(n, two, m.sendStep === 1 ? 1 : 0, m.sentAt);
    const sh = openSheet(rest ? Proof.step2Title(m) : (m.placeName || 'Send to group'), () => { // item 78: "Step 2 of 2 - send the rest" at a combined stop
      if (PF.sendSheet && PF.sendSheet.sh === sh) PF.sendSheet = null;
      if (orderChecked) orderCheckedShow(); // "Order checked" stays 3 s more once the sheet is closed
      if (rest) clearStep2(m); // the Step 2 sheet closed: its "Send the rest" notification goes
    }, { stay: true });
    sh.sheet.id = 'sendSheet'; sh.sheet.classList.add('send-sheet'); sh.sheet.dataset.step = rest ? '2' : '1';
    PF.sendSheet = { sh, id };
    const go = h('button', { class: 'wa-big', id: 'sendSheetGo', type: 'button', onclick: () => sendTap(id) },
      h('img', { class: 'wa-glyph', src: WA_GLYPH, alt: '', 'aria-hidden': 'true' }), rest ? 'SEND THE REST' : 'SEND TO GROUP');
    const later = h('button', { class: 'link-undo', id: 'sendSheetLater', type: 'button', onclick: () => { laterProof(id); sh.close(); } }, 'Later');
    const view = h('button', { class: 'link-undo', id: 'sendSheetView', type: 'button', onclick: () => { sh.close(); openProofViewer(id); } }, 'View photos');
    sh.body.append(
      h('div', { class: 'muted send-sheet-sub' }, rest ? (n - 1) + (n - 1 === 1 ? ' photo' : ' photos') + ' still to send · ' + (m.placeName || '') : Proof.caption(m)),
      go, h('div', { class: 'send-sheet-links' }, view, later));
  }
  function closeSendSheet() { if (PF.sendSheet) { const s = PF.sendSheet.sh; PF.sendSheet = null; s.close(); } }
  // "Later" on the step-2 sheet: it no longer opens by itself for this proof (SEND THE REST still reopens it)
  function laterProof(id) {
    const m = PF.meta.get(id);
    if (!m) return;
    m.laterAt = new Date().toISOString();
    Proof.getProof(id).then((p) => { if (p) { p.laterAt = m.laterAt; return Proof.putProof(p); } }).catch(() => {});
  }
  // Back in the app after step 1 (the share settled, the page became visible again, or a fresh load): the step-2 sheet for a
  // today's proof whose step 2 is due, unless he tapped Later on it or another sheet is open. Shows the sheet only, never shares.
  function step2Check() {
    try {
      if (document.visibilityState === 'hidden' || PF.sendSheet || document.querySelector('.backdrop')) return false;
      const today = proofDayKey(), two = !!S.settings.proofCaptionFirst;
      const due = [...PF.meta.values()].filter((p) => Proof.step2Auto(p, two, today)).sort((a, b) => String(b.doneAt).localeCompare(String(a.doneAt)))[0];
      if (!due) return false;
      openSendSheet(due.id);
      return true;
    } catch (e) { return false; }
  }
  // the shared files, in the exact share order (item photos in capture order, then DO photos): Proof.shareFiles names them
  // "01_<name>", "02_<name>", ... and gives the first the earliest lastModified, each next one 1000 ms later
  const filesOf = (proof, phs) => Proof.shareFiles(proof, phs).map((x) => new File([x.photo.blob], x.name, { type: 'image/jpeg', lastModified: x.lastModified }));
  async function proofFiles(proof) {
    if (PF.files.has(proof.id)) return PF.files.get(proof.id);
    const phs = await Proof.photosOf(proof.id);
    const files = filesOf(proof, phs);
    if (!proof.sentAt && proof.dayKey === proofDayKey()) PF.files.set(proof.id, files);
    return files;
  }
  // SEND TO GROUP: the caption to the clipboard, then navigator.share({files, text}) once canShare says yes. Resolved: sentAt set,
  // the button reads SENT ✓ (tap = send again). Rejected (backed out): nothing changes. canShare no: a notice, nothing changes.
  // Settings "Send caption with first photo (2 steps)" and 2+ photos (Proof.sendStep): tap 1 shares the first file with the caption
  // (the clipboard copy and its notice on this tap only) and the button reads SEND REST (<n>); tap 2 shares the rest with no text,
  // then SENT ✓ and sentAt. Backing out of either keeps the button on that step (proof.sendStep, stored with the proof).
  // block AG: elapsed ms (performance.now; never the wall clock) and a send's app-side times onto that proof's newest proofTimes
  // entry: toShareMs = the tap to the share call, copyMs = the copy into the share cache (native app). Nothing after the share sheet
  // opens is timed; shared = whether the share went through.
  const tnowP = () => (window.performance && performance.now ? performance.now() : Date.now());
  function noteSend(id, step, data, t0, callAt, shared) {
    try {
      const ls = Native.lastShare ? Native.lastShare() : null, mine = ls && ls.at >= callAt - 1;
      const L = Proof.addSend(S.proofTimes || [], id, { step, files: (data.files || []).length, toShareMs: Proof.msOf(callAt - t0),
        copyMs: mine ? Proof.msOf(ls.copyMs) : null, bytes: mine ? ls.bytes : null, shared: !!shared });
      if (!L) return;
      S.proofTimes = L;
      WPStore.set('meta', 'proofTimes', { list: S.proofTimes }).catch(() => {});
    } catch (e) { /* never block the send */ }
  }
  // again (road note 112, the photo viewer's SEND TO GROUP): the whole send from step 1, also after it was marked sent - he may have
  // discarded the message inside WhatsApp, which the phone cannot tell. Backed out: the proof stays as it was.
  function sendTap(id, again) {
    const m = PF.meta.get(id);
    if (!m) return;
    let t0 = tnowP(); // block AG
    if (!again && Proof.extrasDue(m)) { sendExtras(m); return; } // Add photos after the send: only those files go
    const text = Proof.caption(m);
    const cached = PF.files.get(id);
    const two = !!S.settings.proofCaptionFirst;
    const step = !again && m.sendStep === 1 ? 1 : 0;
    const go = (files) => {
      const st = Proof.sendStep(files.length, two, step);
      if (st.copy) copyText(text).then((ok) => { if (ok) toast('Caption copied - paste it if WhatsApp shows none'); });
      const part = files.slice(st.from, st.to);
      const data = part.length ? (st.text ? { files: part, text } : { files: part }) : { text };
      if (!navigator.share || (navigator.canShare && !navigator.canShare(data)) || (part.length && !navigator.canShare)) { banner('This browser cannot share photos', 'info'); return; }
      // a two-step send (item AND DO photos, 2 steps on, step 1 now): the "Send the rest" notification (notify.js) is posted just
      // before step 1's share when notifications are allowed; still undecided: the app's own line first (OK asks the phone)
      const nf = files.length >= 2 && Notify.isTwoStep(m, two) ? Notify.flow(Notify.state()) : 'none';
      if (nf === 'post') postStep2(m);
      if (nf === 'line') { askNotify(m, () => { t0 = tnowP(); share(data, files); }); return; } // block AG: his OK is not timed
      share(data, files);
    };
    const share = (data, files) => {
      const callAt = tnowP(); let noted = false; // block AG
      const note = (ok) => { if (!noted) { noted = true; noteSend(id, step + 1, data, t0, callAt, ok); } };
      navigator.share(data).then(async () => {
        note(true);
        const nx = Proof.afterShare(files.length, two, step, true);
        const p = (await Proof.getProof(id).catch(() => null)) || m;
        p.sendStep = nx.step; m.sendStep = nx.step;
        if (again) { p.extraIds = []; m.extraIds = []; PF.extra.delete(id); if (!nx.sent) { p.sentAt = null; m.sentAt = null; } } // all photos go; step 2 is due again
        if (nx.sent) { p.sentAt = new Date().toISOString(); m.sentAt = p.sentAt; PF.files.delete(id); clearStep2(m); } // the rest went: its notification goes
        else { PF.files.set(id, files); delete p.laterAt; delete m.laterAt; } // tap 2 shares from memory, inside the tap; step 1 again: the sheet comes back
        await Proof.putProof(p).catch(() => {});
        quietTaps();
        if (nx.sent && PF.sendSheet && PF.sendSheet.id === id) closeSendSheet();
        if (!nx.sent && PF.sendSheet && PF.sendSheet.id === id) closeSendSheet(); // the step-1 sheet becomes the step-2 one
        if (S.tab === 'route') render();
        if (!nx.sent) step2Check(); // step 1 settled: step 2 of 2 (hidden now: when the page is visible again)
      }).catch(() => { note(false); if (again && m.sentAt) clearStep2(m); /* backed out: nothing changes (the same step; an open step-2 sheet stays) */ });
    };
    if (cached || !(m.photoIds || []).length) { go(cached || []); return; } // inside the tap: share() runs before any await
    proofFiles(m).then(go).catch(() => banner('Could not read the photos on this phone', 'error'));
  }
  // Photos added to a proof already sent (Add photos -> proof.extraIds): ONLY those files are shared - no text, no clipboard copy, no
  // two steps, no notification. Resolved: extraIds cleared and sentAt = now (SENT ✓). Backed out: nothing changes.
  function sendExtras(m) {
    const id = m.id;
    const t0 = tnowP(); // block AG
    const go = (files) => {
      const data = { files };
      if (!files.length || !navigator.share || !navigator.canShare || !navigator.canShare(data)) { banner('This browser cannot share photos', 'info'); return; }
      const callAt = tnowP(); let noted = false;
      const note = (ok) => { if (!noted) { noted = true; noteSend(id, 'extra', data, t0, callAt, ok); } };
      navigator.share(data).then(async () => {
        note(true);
        const at = new Date().toISOString();
        const p = Proof.extrasSent((await Proof.getProof(id).catch(() => null)) || m, at);
        m.extraIds = []; m.sentAt = at; PF.extra.delete(id);
        await Proof.putProof(p).catch(() => {});
        quietTaps();
        if (PF.sendSheet && PF.sendSheet.id === id) closeSendSheet();
        if (S.tab === 'route') render();
      }).catch(() => { note(false); /* backed out: nothing changes */ });
    };
    const cached = PF.extra.get(id);
    if (cached) { go(cached); return; } // inside the tap: share() runs before any await
    Proof.photosOf(id).then((phs) => go(filesOf(m, phs.filter((ph) => m.extraIds.indexOf(ph.id) >= 0)))).catch(() => banner('Could not read the photos on this phone', 'error'));
  }
  // ---------- "Send the rest" notification (notify.js) ----------
  // Posted just before step 1 of a two-step send (notifications allowed): a tap on it brings the app back with the Step 2 of 2 sheet
  // for that stop (sw.js: focus + {type: 'open-step2', stopId}, or a new window at #step2=<stopId>). Closed when SEND THE REST
  // completes, when the Step 2 sheet closes, and on load for a stop whose rest is already sent.
  const postStep2 = (m) => Notify.post(Notify.registration(), { stopId: m.stopKey, body: m.placeName || '' });
  const clearStep2 = (m) => { if (m && m.stopKey != null) Notify.clearStep2(Notify.registration(), m.stopKey).catch(() => {}); };
  // the proof of that stop whose rest is still unsent (step 1 went), else null
  function restPending(stopId) {
    const two = !!S.settings.proofCaptionFirst;
    return [...PF.meta.values()].filter((p) => p.stopKey === stopId && p.state === 'done' && !p.sentAt && Proof.restDue((p.photoIds || []).length, two, p.sendStep === 1 ? 1 : 0))
      .sort((a, b) => String(b.doneAt).localeCompare(String(a.doneAt)))[0] || null;
  }
  function openStep2(stopId) { // the notification's tap (message or #step2=): the existing Step 2 of 2 sheet, only while that rest is unsent
    const p = restPending(stopId);
    if (!p) return false;
    if (PF.sendSheet && PF.sendSheet.id === p.id) return true;
    if (S.tab !== 'route') { S.tab = 'route'; render(); }
    openSendSheet(p.id);
    return true;
  }
  // notifications still undecided: the app's own line in the banner with the existing OK. OK asks the phone (from that tap), then the
  // share goes on whatever the answer (granted: the notification first). A tap outside the banner closes it and the share goes on
  // without one; the line comes back on the next two-step send while the answer is still undecided.
  function askNotify(m, cont) {
    let settled = false;
    const off = () => document.removeEventListener('click', outside, true);
    const shown = () => { const b = document.getElementById('banner'); return !!(b && !b.hidden && b.firstChild && b.firstChild.textContent === Notify.LINE); };
    function outside(e) {
      const b = document.getElementById('banner');
      if (b && b.contains(e.target)) return;
      off();
      if (settled || !shown()) { settled = true; return; } // the line was replaced meanwhile: nothing goes by itself
      settled = true;
      banner(null);
      cont();
    }
    banner(Notify.LINE, 'info', null, { onOk: () => {
      off();
      if (settled) return;
      settled = true;
      let asked;
      try { asked = Promise.resolve(window.Notification.requestPermission()); } catch (e) { asked = Promise.resolve('default'); }
      asked.catch(() => 'default').then((ans) => { if (ans === 'granted') postStep2(m); cont(); });
    } });
    setTimeout(() => { if (!settled) document.addEventListener('click', outside, true); }, 0);
  }
  // the fix for a photo: the last GPS fix when it is at most 2 minutes old at capture, else null ("GPS not available")
  function proofFix(at) {
    const f = S.loc.lastFix;
    return f && f.ok && f.at != null && Math.abs(at - f.at) <= Proof.GPS_MAX_AGE_MS ? { lat: f.lat, lon: f.lng, acc: f.accuracy, at: f.at } : null;
  }
  function newDraft(stop, split, coll) {
    const place = placeOfStop(stop) || {}, saved = S.places[baseId(stop.placeId)] || place;
    return Object.assign(coll ? { kind: 'collect' } : {}, { id: uid('pf'), state: 'draft', dayKey: proofDayKey(), stopKey: stop.placeId, doneAt: null, placeId: baseId(stop.placeId), placeName: dName(saved.name || place.name || ''),
      address: saved.address || place.address || '', jobIds: stopJobIds(split, coll), items: stopItems(split, coll), receiver: '', noPhotoReason: '', gps: null, photoIds: [], sentAt: null, driveAt: null });
  }
  async function findDraft(stopKey) {
    const all = await Proof.listProofs();
    return all.filter((p) => p.state === 'draft' && p.stopKey === stopKey && p.dayKey === proofDayKey()).sort((a, b) => (b.photoIds || []).length - (a.photoIds || []).length)[0] || null;
  }
  // addTo (Add photos): a proof kept with "Save & send, still here" - the sheet in add mode: the two photo buttons, thumbnails of the
  // NEW photos only (the per-kind limit counts old + new), no Received by, no No photo; Cancel / Save & send, still here / Save & done
  async function openProofSheet(stop0, i0, draft0, addTo) {
    if (previewShowing()) return; // Plan for tomorrow is showing: nothing on it can be done, reached, skipped or moved
    stopTapped();
    const ls = liveStop(stop0, i0);
    if (!ls || PF.sheet) return;
    const stop = ls.stop, split = doneSplitOf(stop);
    const pkind = addTo ? (Proof.isCollection(addTo) ? 'collect' : 'deliver') : Proof.proofKindOf(stop, split, stopPlaceType(stop));
    if (!pkind) return;
    if (window.Scan && Scan.mlLoad) Scan.mlLoad(); // block J: the page finder starts loading now, before the first DO photo (never awaited, never throws)
    const coll = pkind === 'collect'; // a collection at a supplier: Item photo + Invoice / DO photo, no Received by, No photo = done
    const adding = !!addTo;
    // item 78 (block AA): a combined stop (it delivers AND has a pickup to collect, place type not office / home): the sheet has a
    // "Delivered" section (as a delivery's sheet today) above a "Collected" one (items, Item photo, Invoice / DO photo); one Save.
    // Add photos on a combined proof shows both sections too. Every other stop: the sheet as before.
    const both = !coll && (adding ? Proof.isCombined(addTo) : Proof.combinedPickups(stop, split, stopPlaceType(stop)).length > 0);
    let draft = draft0 || null;
    if (!draft && !adding) { try { draft = await findDraft(stop.placeId); } catch (e) { draft = null; } }
    let oldPh = []; // add mode: the proof's saved photos (counted for the limit, never shown or changed)
    if (adding) { try { oldPh = (await Proof.photosOf(addTo.id)).filter((ph) => (addTo.photoIds || []).indexOf(ph.id) >= 0); } catch (e) { oldPh = []; } }
    if (PF.sheet) return;
    const proof = adding ? Object.assign({}, addTo) : draft || newDraft(stop, split, coll);
    if (!adding) {
      if (coll) proof.kind = 'collect'; else delete proof.kind;
      proof.items = stopItems(split, coll); proof.jobIds = stopJobIds(split, coll);
      if (both) proof.collect = { items: stopItems(split, true), jobIds: stopJobIds(split, true) }; else delete proof.collect; // item 78
    }
    // item 48: a delivery of 2 or more items (not a collection, not Add photos): a tap crosses out an item that stays with him
    // (proof.notAccepted, saved with the draft); the last item left can never be crossed. At Save the crossed items leave the
    // caption and the proof's jobIds; at DONE they are recorded as "Took back an item" records them.
    const crossable = !coll && !adding && (proof.jobIds || []).length >= 2;
    if (!adding) {
      const na0 = crossable ? (proof.notAccepted || []).filter((id) => proof.jobIds.indexOf(id) >= 0) : [];
      if (na0.length && na0.length < proof.jobIds.length) proof.notAccepted = na0; else delete proof.notAccepted;
    }
    let photos = [];
    if (draft) { try { photos = (await Proof.photosOf(draft.id)).sort((a, b) => (a.takenAt || 0) - (b.takenAt || 0)); } catch (e) { photos = []; } }
    if (!both) photos.forEach((ph) => { delete ph.part; }); // a draft from a stop no longer combined: every photo is a Delivered one
    const urls = [];
    let busy = false;
    const sh = openSheet(proof.placeName || dName((placeOfStop(stop) || {}).name || ''), () => {
      Camera.close(); Scan.closeCornerScreen(); // closing the sheet stops every camera track
      urls.forEach((u) => URL.revokeObjectURL(u)); PF.sheet = null;
    });
    PF.sheet = sh;
    // block AG (11m): this sheet's waits, kept at Save in meta proofTimes (Export JSON only; nothing on screen)
    const PT = Proof.newTimes({ id: proof.id, at: new Date().toISOString(), stop: both ? 'both' : coll ? 'collect' : 'deliver', add: adding });
    Proof.takeEncodes(); // block AI: this sheet's encode notes start empty
    sh.sheet.id = 'proofSheet'; sh.sheet.classList.add('proof-sheet'); sh.back.classList.add('proof-back'); // full screen: Cancel / Save / No photo close it
    const close = () => sh.close();
    const MAXK = Proof.MAX_PER_KIND;
    // per kind AND per section (item 78: 12 + 12 in each section); add mode: old + new
    const isK = (k, pt) => (p) => Proof.kindOf(p) === k && Proof.partOf(p) === (pt || 'deliver');
    const nOf = (k, pt) => photos.filter(isK(k, pt)).length + oldPh.filter(isK(k, pt)).length;
    // the phone's own camera app (the in-app camera's fallback when it cannot open): one shot per pick
    const fileIn = h('input', { type: 'file', id: 'proofFile', accept: 'image/*', capture: 'environment', hidden: true });
    // "From gallery" in the DO camera view: already-scanned pages (no capture attribute; several at once, up to the DO limit).
    // They skip the corner screen and the clean-up; only orientation and the 2000 px cap apply (Proof.composeDo at Save & done).
    const galleryIn = h('input', { type: 'file', id: 'proofGallery', accept: 'image/*', multiple: true, hidden: true });
    let fileKind = 'item', filePart = 'deliver', galleryPart = 'deliver'; // the section a fallback / gallery pick goes to (item 78)
    const pickFile = (k, pt) => { fileKind = k; filePart = pt || 'deliver'; fileIn.value = ''; fileIn.click(); };
    // two capture buttons side by side: each opens the in-app camera (camera.js) for that kind
    const itemBtn = h('button', { class: 'primary', id: 'proofItemBtn', type: 'button', 'data-kind': 'item', onclick: () => openCamera('item') }, 'Item photo');
    const doLabel = coll ? 'Invoice / DO photo' : 'DO photo';
    const doBtn = h('button', { class: 'primary', id: 'proofDoBtn', type: 'button', 'data-kind': 'do', onclick: () => openCamera('do') }, doLabel);
    const thumbs = h('div', { class: 'proof-thumbs', id: 'proofThumbs' });
    // item 78: the Collected section's own buttons and thumbnails (a combined stop only)
    const collDoLabel = 'Invoice / DO photo';
    const collItemBtn = both ? h('button', { class: 'primary', id: 'proofCollItemBtn', type: 'button', 'data-kind': 'item', 'data-part': 'collect', onclick: () => openCamera('item', 'collect') }, 'Item photo') : null;
    const collDoBtn = both ? h('button', { class: 'primary', id: 'proofCollDoBtn', type: 'button', 'data-kind': 'do', 'data-part': 'collect', onclick: () => openCamera('do', 'collect') }, collDoLabel) : null;
    const collThumbs = both ? h('div', { class: 'proof-thumbs', id: 'proofCollThumbs' }) : null;
    const rcv = h('input', { id: 'proofReceiver', maxlength: String(Proof.RECEIVER_MAX), autocomplete: 'off', value: proof.receiver || '', placeholder: 'Name (optional)' });
    const saveBtn = h('button', { class: 'ok', id: 'proofSave', type: 'button' }, 'Save & done');
    // Save & send, still here: the same save and the same WhatsApp share, but the stop stays open (he taps DONE when he leaves; the
    // DONE then uses this proof and never asks for one again)
    const stayBtn = h('button', { id: 'proofStay', type: 'button' }, 'Save & send, still here');
    const status = h('div', { class: 'muted', id: 'proofStatus', role: 'status' });
    const reasons = h('div', { class: 'proof-reasons', id: 'proofReasons', hidden: true },
      h('div', { class: 'muted' }, 'Why is there no photo?'),
      Proof.REASONS.map((r) => h('button', { class: 'chip-btn-r proof-reason', type: 'button', 'data-reason': r, onclick: () => finish(r) }, r)));
    // No photo: a delivery asks why (the reason chips); a collection is completed at once (no proof is kept)
    const noPhoto = h('button', { class: 'link-undo proof-nophoto', id: 'proofNoPhoto', type: 'button', onclick: () => { if (coll) noPhotoCollect(); else reasons.hidden = !reasons.hidden; } }, 'No photo');
    async function noPhotoCollect() {
      if (busy) return;
      close();
      try { if (draft || photos.length) await Proof.deleteProof(proof.id); } catch (e) { /* ignore */ }
      await markDone(stop0, i0, { noProof: true });
    }
    const cancelBtn = h('button', { id: 'proofCancel', type: 'button', onclick: async () => {
      if (busy) return;
      close();
      if (adding) { for (const ph of photos) await Proof.deletePhoto(ph.id).catch(() => {}); return; } // add mode: only the new photos go
      try { if (draft || photos.length) await Proof.deleteProof(proof.id); } catch (e) { /* ignore */ }
    } }, 'Cancel');
    function paint() {
      urls.splice(0).forEach((u) => URL.revokeObjectURL(u));
      const thumb = (ph) => {
        const u = URL.createObjectURL(ph.blob); urls.push(u);
        return h('div', { class: 'proof-thumb', 'data-kind': Proof.kindOf(ph) }, h('img', { src: u, alt: (Proof.kindOf(ph) === 'do' ? 'DO photo ' : 'Item photo ') + fmt(ph.takenAt) }),
          h('button', { class: 'proof-del', type: 'button', 'aria-label': 'Remove photo', onclick: () => removePhoto(ph.id) }, '×'));
      };
      const group = (k, title, pt) => {
        const list = photos.filter(isK(k, pt));
        return list.length ? h('div', Object.assign({ class: 'proof-group', 'data-kind': k }, pt === 'collect' ? { 'data-part': 'collect' } : {}), h('div', { class: 'proof-group-h' }, title), h('div', { class: 'proof-grid' }, list.map(thumb))) : null;
      };
      thumbs.replaceChildren(...[group('item', 'Item'), group('do', 'DO')].filter(Boolean));
      if (collThumbs) collThumbs.replaceChildren(...[group('item', 'Item', 'collect'), group('do', 'DO', 'collect')].filter(Boolean));
      [[itemBtn, 'item', 'Item photo'], [doBtn, 'do', doLabel], [collItemBtn, 'item', 'Item photo', 'collect'], [collDoBtn, 'do', collDoLabel, 'collect']].forEach(([b, k, t, pt]) => {
        if (!b) return;
        b.disabled = busy || nOf(k, pt) >= MAXK;
        b.textContent = nOf(k, pt) >= MAXK ? t + ' (' + MAXK + ' max)' : t;
      });
      saveBtn.disabled = busy || !photos.length;
      stayBtn.disabled = busy || !photos.length;
    }
    // Item 66: every accepted photo is prepared once, in the background, one at a time, while he takes the next one: a DO / invoice
    // photo -> Proof.composeDo (final), every item photo (delivery or, since road note 101, collection) ->
    // Proof.shrink to 1600 px (the stamp is drawn at Save, because "Received by" is typed last). Save then only waits for what is
    // not ready yet and stamps the small copy. A photo restored from a draft is prepared on demand at Save.
    const prepQ = new Map();
    const prepDone = new Set(); // block AG: photos whose preparation has finished (the Save wait counts the rest)
    let prepChain = Promise.resolve();
    function prepOf(ph) {
      let p = prepQ.get(ph.id);
      if (!p) {
        const k = Proof.kindOf(ph);
        const run = () => (k === 'do' ? Proof.composeDo(ph.blob) : Proof.shrink(ph.blob)); // road note 101 (17 Dec): a collection's item photo is stamped too, at Save
        const tq = tnowP();
        const timed = () => { // block AG: queue wait (behind earlier photos) and the work itself
          const ts = tnowP();
          const fin = (ok) => { prepDone.add(ph.id); PT.prep.push({ k, ms: Proof.msOf(tnowP() - ts), waitMs: Proof.msOf(ts - tq), ok }); };
          return Promise.resolve().then(run).then((b) => { fin(true); return b; }, (e) => { fin(false); throw e; });
        };
        p = prepChain.then(timed, timed);
        prepChain = p.catch(() => {});
        prepQ.set(ph.id, p);
      }
      return p;
    }
    // the photo as it is sent: the prepared copy, stamped when it is a delivery's item photo; the photo as taken when it cannot be read
    // road note 101 (17 Dec): a collection's item photo carries the stamp too: place, address, date and time, the collected items;
    // never a "Received by" line (a combined stop's Collected section stamps the collected items)
    const stampOf = (ph) => (Proof.partOf(ph) === 'collect' ? Object.assign({}, proof, { items: (proof.collect && proof.collect.items) || [], receiver: '' })
      : coll ? Object.assign({}, proof, { receiver: '' }) : proof);
    async function finalOf(ph) {
      try {
        const src = await prepOf(ph);
        return Proof.kindOf(ph) === 'do' ? src : await Proof.compose(src, stampOf(ph), { takenAt: ph.takenAt, gps: ph.gps || null }, { now: true }); // block AI: the stamp at Save is encoded at once
      } catch (e) { return ph.blob; }
    }
    // a photo of kind k into the draft (IndexedDB) the moment it is taken; at = the capture time; src = {srcW, srcH}: the pixel
    // size of the still the camera (or the picked file) gave
    async function addPhoto(blob, k, at, src, copy, pt) {
      if (!blob || nOf(k, pt) >= MAXK || !PF.sheet) return null;
      // add mode: the raw photo waits under "<proofId>:add" (never in the proof's own photos) until Save replaces it with the stamped one
      const ph = { id: uid('ph'), proofId: adding ? proof.id + ':add' : proof.id, kind: k, blob, bytes: blob.size, takenAt: at, gps: proofFix(at), srcW: (src && src.srcW) || null, srcH: (src && src.srcH) || null };
      if (both && pt === 'collect') ph.part = 'collect'; // item 78: taken under Collected
      if (ph.gps) proof.gps = ph.gps;
      photos.push(ph);
      paint();
      try { await Proof.putPhoto(ph); await saveDraft(); status.textContent = ''; } catch (e) { status.textContent = 'Could not save the photo on this phone'; }
      prepOf(ph).catch(() => { /* Save falls back to the photo as taken */ });
      if (copy) galleryCopy(ph); // after the photo is safe in the draft; never awaited, never blocks or loses it
      return ph;
    }
    // The gallery copy at the shutter: the moment a photo is accepted into the sheet it is also downloaded (<a download>: the phone's
    // Download album). Item photo = the stamped photo without the "Received by" line; DO photo = the cleaned, straightened page (or
    // the photo as shot after "Keep as shot"). A DO picked "From gallery" is already on the phone: no copy (its caller passes none).
    // Name: Waypoint_<yyyymmdd>_<hhmm>_<customer>_<item|DO><n>.jpg. Any failure is swallowed: the proof photo is already saved.
    function galleryCopy(ph) {
      try {
        const n = photos.filter((p) => Proof.kindOf(p) === Proof.kindOf(ph)).indexOf(ph) + 1 || 1; // counts across both sections: names never clash
        const name = Proof.galleryName(proof, Proof.kindOf(ph), n, ph.takenAt);
        const make = Proof.kindOf(ph) === 'do' ? Promise.resolve(ph.blob) : prepOf(ph).then((b) => Proof.compose(b, Object.assign({}, stampOf(ph), { receiver: '' }), { takenAt: ph.takenAt, gps: ph.gps || null }));
        make.then((b) => downloadBlob(b, name)).catch(() => { /* no gallery copy; the proof photo is kept */ });
      } catch (e) { /* never block the proof */ }
    }
    // road note 85: the last 50 straightenings, newest last (meta scanTimes; Export JSON only; never imported)
    function noteScanTime(r) {
      try {
        const t = r.timing;
        S.scanTimes = (S.scanTimes || []).concat([{ at: new Date().toISOString(), srcW: r.srcW || null, srcH: r.srcH || null, outW: t.outW, outH: t.outH, cleaned: !!r.cleaned,
          gpu: !!t.gpu, enc: t.enc || null, ms: { crop: t.crop, warp: t.warp, clean: t.clean, jpeg: t.jpeg, total: t.total } }]).slice(-50);
        WPStore.set('meta', 'scanTimes', { list: S.scanTimes }).catch(() => {});
      } catch (e) { /* never block the photo */ }
    }
    // block AG: the sheet's times into meta proofTimes at Save (the last Proof.TIMES_MAX sheets; Export JSON only; never imported)
    function noteProofTimes(save) {
      try {
        PT.save = { ms: Proof.msOf(save.ms), photos: save.photos, notReady: save.notReady, noPhoto: !!save.noPhoto };
        PT.enc = Proof.takeEncodes(); // block AI: every JPEG encode of this sheet {k, how, ms}
        S.proofTimes = Proof.keepTimes(S.proofTimes || [], JSON.parse(JSON.stringify(PT)), Proof.TIMES_MAX);
        WPStore.set('meta', 'proofTimes', { list: S.proofTimes }).catch(() => {});
      } catch (e) { /* never block the proof */ }
    }
    // a DO shot: the corner screen first (Use = straightened, Keep as shot, Retake = discarded) -> true when a photo was kept
    async function doShot(blob, at, parent, pt) {
      const r = await Scan.cornerScreen(blob, { parent, maxLong: Proof.DO_LONG });
      if (r.timing) noteScanTime(r); // road note 85: how long "Straightening…" took (Export JSON: scanTimes; nothing on screen)
      if (r.find) PT.corners.push({ ms: Proof.msOf(r.find.ms), waitMs: Proof.msOf(r.find.waitMs), source: r.find.source || null }); // block AG
      if (r.action === 'retake' || !r.blob) return false;
      await addPhoto(r.blob, 'do', at, { srcW: r.srcW, srcH: r.srcH }, true, pt);
      return true;
    }
    // pt: the section the camera fills ('collect' = Collected, item 78; else Delivered)
    function openCamera(k, pt) {
      if (busy || nOf(k, pt) >= MAXK) return;
      Camera.open(k, {
        label: k === 'do' ? (pt === 'collect' ? collDoLabel : doLabel) : 'Item photo', max: MAXK, count: (kk) => nOf(kk, pt),
        onOpened: (ms, info) => { PT.cam.push(Object.assign({ k, ms: Proof.msOf(ms), step: info && info.step != null ? info.step : null }, info && info.lens ? { lens: info.lens } : {})); }, // block AH: + the lens (92) // block AG
        onShot: async (blob, kk, src) => { const at = Date.now(); if (src && src.shotMs != null) PT.shots.push({ k: kk, ms: Proof.msOf(src.shotMs), from: src.from || null }); if (kk === 'do') await doShot(blob, at, Camera.view(), pt); else await addPhoto(blob, 'item', at, src, true, pt); },
        onFallback: (kk) => pickFile(kk, pt), // inside the tap: the file input opens the phone's camera app
        onGallery: k === 'do' ? () => { galleryPart = pt || 'deliver'; galleryIn.value = ''; galleryIn.click(); } : null, // inside the tap
        onClose: () => { if (PF.sheet === sh) paint(); },
      });
    }
    galleryIn.addEventListener('change', async () => {
      const fs = [...(galleryIn.files || [])];
      galleryIn.value = '';
      const at = Date.now();
      const gp = galleryPart;
      let added = 0;
      for (let i = 0; i < fs.length && nOf('do', gp) < MAXK && PF.sheet === sh; i++) {
        const size = await Scan.sizeOf(fs[i]);
        await addPhoto(fs[i], 'do', at + i, size ? { srcW: size.w, srcH: size.h } : null, false, gp); // picked order = capture order
        added++;
        Camera.refresh();
      }
      if (added < fs.length) status.textContent = 'DO photos: ' + MAXK + ' max - ' + (fs.length - added) + ' not added';
    });
    async function saveDraft() {
      if (adding) return; // add mode: the kept proof changes only at Save
      proof.photoIds = photos.map((p) => p.id);
      proof.receiver = coll ? '' : rcv.value.trim().slice(0, Proof.RECEIVER_MAX);
      await Proof.putProof(proof);
      draft = proof;
    }
    async function removePhoto(id) {
      if (busy) return;
      photos = photos.filter((p) => p.id !== id);
      prepQ.delete(id);
      paint();
      try { await Proof.deletePhoto(id); await saveDraft(); } catch (e) { /* ignore */ }
    }
    fileIn.addEventListener('change', async () => {
      const f = fileIn.files && fileIn.files[0];
      const k = fileKind, pt = filePart;
      fileKind = 'item'; filePart = 'deliver';
      if (!f || nOf(k, pt) >= MAXK) return;
      const at = Date.now();
      if (k !== 'do') { const size = await Scan.sizeOf(f); await addPhoto(f, 'item', at, size ? { srcW: size.w, srcH: size.h } : null, true, pt); return; }
      // a DO photo from the phone's camera app still goes through the corner screen; Retake opens the phone camera again
      const kept = await doShot(f, at, null, pt);
      if (!kept && PF.sheet === sh) pickFile('do', pt);
    });
    rcv.addEventListener('change', () => { if (draft) saveDraft().catch(() => {}); });
    saveBtn.onclick = () => finish(null);
    stayBtn.onclick = () => finish(null, true);
    // Save & done (reason null) or No photo (a reason): the stamped photos replace the raw ones, state "done", then the stop is
    // completed through markDone, the one path the DONE tap uses. stay (Save & send, still here): the same save, then the share
    // opens (sendTap: the one SEND TO GROUP path) and the stop stays open with this proof on it.
    // Add photos: the new photos stamped exactly as below, added with saveStamped (old photos stay), the record from Proof.addPhotos
    // (photoIds old + new, counts over all; sent already -> extraIds). Save & send, still here: the share (only the extras when it
    // was sent), the stop stays open; Save & done: markDone with this proof (the kept one), the send sheet follows.
    // item 78: a Collected photo keeps its section on the saved photo
    const partField = (ph) => (both && Proof.partOf(ph) === 'collect' ? { part: 'collect' } : {});
    async function finishAdd(stay) {
      if (busy || !photos.length) return;
      busy = true; paint();
      status.textContent = 'Stamping photos…';
      const ts0 = tnowP(), notReady = photos.filter((ph) => !prepDone.has(ph.id)).length; // block AG
      let rec;
      try {
        const stamped = [];
        for (const ph of photos) {
          const k = Proof.kindOf(ph);
          const blob = await finalOf(ph); // item 66: the prepared copy (made while he took the photos)
          stamped.push(Object.assign({ id: ph.id, proofId: proof.id, kind: k, blob, bytes: blob.size, takenAt: ph.takenAt, gps: ph.gps || null, srcW: ph.srcW || null, srcH: ph.srcH || null }, partField(ph)));
        }
        const base = (await Proof.getProof(addTo.id).catch(() => null)) || addTo;
        rec = Proof.addPhotos(base, oldPh, stamped);
        await Proof.saveStamped(rec, stamped);
        PF.meta.set(rec.id, Object.assign({}, rec));
        const all = oldPh.concat(stamped);
        if (Proof.extrasDue(rec)) PF.extra.set(rec.id, filesOf(rec, all.filter((x) => rec.extraIds.indexOf(x.id) >= 0)));
        else PF.files.set(rec.id, filesOf(rec, all));
      } catch (e) {
        busy = false; paint();
        status.textContent = 'Could not save the proof on this phone - try again';
        return;
      }
      noteProofTimes({ ms: tnowP() - ts0, photos: photos.length, notReady, noPhoto: false }); // block AG
      close();
      if (stay) sendTap(rec.id); // the share first, while the tap still counts as the user's gesture
      // a first DO / invoice photo: the one Signed DO / Invoice entry (addSignedDo / addInvoice never add a second)
      if (!((addTo.counts || {}).do > 0) && rec.counts.do > 0) { try { await setLoose(coll ? OnBoard.addInvoice(S.loose, { proofId: rec.id, supplier: rec.placeName, at: Date.parse(rec.doneAt) || Date.now() }) : OnBoard.addSignedDo(S.loose, { proofId: rec.id, customer: rec.placeName, at: Date.parse(rec.doneAt) || Date.now() })); } catch (e) { /* never block the proof */ } }
      // item 78: a first invoice / DO photo under Collected: the one "Invoice: <place>" line, as at a collection
      if (both && !(((addTo.collect || {}).counts || {}).do > 0) && ((rec.collect || {}).counts || {}).do > 0) { try { await setLoose(OnBoard.addInvoice(S.loose, { proofId: rec.id, supplier: rec.placeName, at: Date.parse(rec.doneAt) || Date.now() })); } catch (e) { /* never block the proof */ } }
      if (stay) { if (S.tab === 'route') render(); return; }
      await markDone(stop0, i0); // the kept proof (now with the new photos) completes the stop
    }
    async function finish(reason, stay) {
      if (adding) return finishAdd(stay);
      if (busy) return;
      if (reason == null && !photos.length) return;
      busy = true; paint();
      status.textContent = reason == null ? 'Stamping photos…' : 'Saving…';
      const ts0 = tnowP(), notReady = photos.filter((ph) => !prepDone.has(ph.id)).length; // block AG
      try {
        proof.receiver = coll ? '' : rcv.value.trim().slice(0, Proof.RECEIVER_MAX);
        proof.doneAt = new Date().toISOString();
        const ls2 = liveStop(stop0, i0), split2 = ls2 && doneSplitOf(ls2.stop);
        if (split2) { proof.items = stopItems(split2, coll); proof.jobIds = stopJobIds(split2, coll); }
        if (both && split2 && Proof.proofPickups(split2).length) proof.collect = { items: stopItems(split2, true), jobIds: stopJobIds(split2, true) }; // item 78
        if (!coll) { // item 48: the crossed items stay with him: out of the caption, kept as notAccepted for DONE
          const na = (proof.notAccepted || []).filter((id) => (proof.jobIds || []).indexOf(id) >= 0);
          if (na.length && na.length < proof.jobIds.length) {
            const keep = proof.jobIds.map((id) => na.indexOf(id) < 0);
            proof.items = proof.items.filter((x, k) => keep[k]); proof.jobIds = proof.jobIds.filter((x, k) => keep[k]);
            proof.notAccepted = na;
          } else delete proof.notAccepted;
        }
        let stamped = [];
        if (reason == null) {
          for (const ph of photos) {
            const k = Proof.kindOf(ph);
            // item: the band, logo and stamp lines (1600 px; at a collection no stamp); DO / invoice: no band, no text (2000 px);
            // item 66: from the copy prepared at the shutter; undecodable: kept as taken
            const blob = await finalOf(ph);
            stamped.push(Object.assign({ id: ph.id, proofId: proof.id, kind: k, blob, bytes: blob.size, takenAt: ph.takenAt, gps: ph.gps || null, srcW: ph.srcW || null, srcH: ph.srcH || null }, partField(ph)));
          }
          proof.noPhotoReason = '';
        } else {
          // No photo is about the delivery (item 78): at a combined stop the Collected photos already taken are kept and sent with
          // the Collected line only; every Delivered photo goes
          for (const ph of photos) {
            if (both && Proof.partOf(ph) === 'collect') {
              const blob = await finalOf(ph);
              stamped.push(Object.assign({ id: ph.id, proofId: proof.id, kind: Proof.kindOf(ph), blob, bytes: blob.size, takenAt: ph.takenAt, gps: ph.gps || null, srcW: ph.srcW || null, srcH: ph.srcH || null }, partField(ph)));
            } else await Proof.deletePhoto(ph.id).catch(() => {});
          }
          proof.noPhotoReason = reason;
        }
        proof.photoIds = stamped.map((p) => p.id);
        if (both) { // item 78: each section counts its own photos ({item, do}); the Delivered ones stay proof.counts
          const cp = Proof.countParts(stamped);
          proof.counts = cp.deliver;
          proof.collect = Object.assign({}, proof.collect, { counts: cp.collect });
        } else proof.counts = Proof.countKinds(stamped); // {item, do}: the CSV "proof" text
        proof.state = 'done'; proof.sentAt = null; proof.driveAt = null;
        await Proof.saveStamped(proof, stamped);
        Proof.persistOnce(); // asked once, on the first saved proof; never awaited
        PF.meta.set(proof.id, Object.assign({}, proof));
        PF.files.set(proof.id, filesOf(proof, stamped));
      } catch (e) {
        busy = false; paint();
        status.textContent = 'Could not save the proof on this phone - try again';
        return;
      }
      noteProofTimes({ ms: tnowP() - ts0, photos: photos.length, notReady, noPhoto: reason != null }); // block AG
      close();
      if (stay) sendTap(proof.id); // the share first, while the tap still counts as the user's gesture
      // a delivery with at least one DO photo: ONE "Signed DO - <customer>" entry under With you (either button)
      // a collection with at least one invoice photo: ONE "Invoice: <supplier>" line under With you (Supplier invoices)
      if (proof.counts && proof.counts.do > 0) { try { await setLoose(coll ? OnBoard.addInvoice(S.loose, { proofId: proof.id, supplier: proof.placeName, at: Date.parse(proof.doneAt) }) : OnBoard.addSignedDo(S.loose, { proofId: proof.id, customer: proof.placeName, at: Date.parse(proof.doneAt) })); } catch (e) { /* never block the proof */ } }
      // item 78: an invoice / DO photo under Collected: ONE "Invoice: <place>" line under Supplier invoices, as at a collection
      if (both && proof.collect && proof.collect.counts && proof.collect.counts.do > 0) { try { await setLoose(OnBoard.addInvoice(S.loose, { proofId: proof.id, supplier: proof.placeName, at: Date.parse(proof.doneAt) })); } catch (e) { /* never block the proof */ } }
      if (stay) { await keepProofOnStop(stop0, i0, proof); return; }
      await markDone(stop0, i0, { proof });
    }
    // item 48: the rows (their text never changes); crossable -> role button, aria-pressed, data-job, a tap toggles "crossed"
    const itemsBox = h('div', { class: 'proof-items', id: 'proofItems' }, proof.items.map((t, k) => {
      if (!crossable) return h('div', { class: coll ? 'act collect' : 'act deliver' }, t);
      const jid = proof.jobIds[k], on = (proof.notAccepted || []).indexOf(jid) >= 0;
      return h('div', { class: 'act deliver' + (on ? ' crossed' : ''), role: 'button', tabindex: '0', 'aria-pressed': String(on), 'data-job': jid,
        onclick: () => toggleCross(jid), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleCross(jid); } } }, t);
    }));
    function toggleCross(jid) {
      if (busy) return;
      const set = new Set(proof.notAccepted || []);
      if (set.has(jid)) set.delete(jid);
      else if (proof.jobIds.filter((id) => !set.has(id)).length <= 1) return; // at least one item is always delivered
      else set.add(jid);
      if (set.size) proof.notAccepted = proof.jobIds.filter((id) => set.has(id)); else delete proof.notAccepted;
      itemsBox.querySelectorAll('[data-job]').forEach((r) => { const c = set.has(r.dataset.job); r.classList.toggle('crossed', c); r.setAttribute('aria-pressed', String(c)); });
      if (draft) saveDraft().catch(() => {});
    }
    // item 78: the Collected section's items (plain rows, never crossable) under its own heading; the Delivered heading above the rest
    const collSection = both ? [
      h('div', { class: 'proof-sec-h', id: 'proofSecCollected' }, 'Collected'),
      h('div', { class: 'proof-items', id: 'proofCollItems' }, ((proof.collect && proof.collect.items) || []).map((t) => h('div', { class: 'act collect' }, t))),
      h('div', { class: 'proof-take' }, collItemBtn, collDoBtn), collThumbs] : [];
    sh.body.replaceChildren(...[ // (replaceChildren turns a null into the text "null": only real nodes go in)
      both ? h('div', { class: 'proof-sec-h', id: 'proofSecDelivered' }, 'Delivered') : null,
      crossable ? h('div', { class: 'muted proof-hint', id: 'proofItemsHint' }, 'Tap an item that stays with you') : null,
      itemsBox,
      h('div', { class: 'proof-take' }, itemBtn, doBtn), fileIn, galleryIn, thumbs,
      coll || adding ? null : h('label', { class: 'field', for: 'proofReceiver' }, 'Received by'), coll || adding ? null : rcv,
      ...collSection,
      status, adding ? null : reasons,
      adding ? null : h('div', { class: 'proof-foot' }, noPhoto),
      h('div', { class: 'sticky-actions proof-actions' }, cancelBtn, stayBtn, saveBtn)].filter(Boolean));
    paint();
  }
  // "Save & send, still here": the saved proof rides on the open stop (stop.proofId); DONE later completes it with this proof
  async function keepProofOnStop(stop0, i0, proof) {
    const ls = liveStop(stop0, i0);
    if (!ls) return;
    ls.stop.proofId = proof.id;
    await savePlan();
    if (S.tab === 'route') render();
  }
  // the saved proof of an open stop (Save & send, still here), or null
  const keptProof = (stop) => { const m = stop && !stop.status && stop.proofId ? PF.meta.get(stop.proofId) : null; return m && m.state === 'done' ? m : null; };
  // SENT ✓ on a done stop: the proof's photos, item photos first then DO photos, view only
  async function openProofViewer(id) {
    const m = PF.meta.get(id);
    let phs = [];
    try { phs = Proof.shareList(m || { id }, await Proof.photosOf(id)).map((x) => x.photo); } catch (e) { phs = []; }
    const sh = openSheet((m && m.placeName) || 'Photos');
    sh.sheet.id = 'proofViewer'; sh.sheet.classList.add('proof-viewer');
    const urls = [];
    const img = (ph) => { const u = URL.createObjectURL(ph.blob); urls.push(u); return h('img', { class: 'pv-img', 'data-kind': Proof.kindOf(ph), src: u, alt: (Proof.kindOf(ph) === 'do' ? 'DO photo ' : 'Item photo ') + fmt(ph.takenAt) }); };
    const close = () => { urls.forEach((u) => URL.revokeObjectURL(u)); sh.close(); };
    sh.back.onclick = (e) => { if (e.target === sh.back) close(); };
    // Delete this proof: a confirm step first (Delete / Keep); never the delivery's own done record
    const del = h('div', { class: 'pv-delete', id: 'proofDeleteRow' });
    const ask = () => del.replaceChildren(h('div', { class: 'muted' }, 'Delete this proof and its photos from this phone? The delivery stays done.'),
      h('div', { class: 'row' }, h('button', { id: 'proofDeleteKeep', type: 'button', onclick: idle }, 'Keep'),
        h('button', { class: 'danger', id: 'proofDeleteYes', type: 'button', onclick: async () => { await deleteProofTap(id); close(); } }, 'Delete')));
    function idle() { del.replaceChildren(h('button', { class: 'link-undo', id: 'proofDelete', type: 'button', onclick: ask }, 'Delete this proof')); }
    if (m && m.state === 'done') idle();
    sh.body.append(
      phs.length ? h('div', { class: 'pv-list', id: 'proofViewerList' }, phs.map(img)) : h('div', { class: 'muted' }, 'No photos on this phone for this delivery.'),
      del,
      h('div', { class: 'sticky-actions' },
        m && m.state === 'done' && phs.length ? h('button', { class: 'wa-big', id: 'proofViewerSend', type: 'button', onclick: () => { close(); sendTap(id, true); } }, // road note 112: send again
          h('img', { class: 'wa-glyph', src: WA_GLYPH, alt: '', 'aria-hidden': 'true' }), 'SEND TO GROUP') : null,
        h('button', { id: 'proofViewerClose', type: 'button', onclick: close }, 'Close')));
  }
  // Delete this proof (confirmed in the viewer): the proof becomes void, its photos leave storage, its Signed DO line goes (unless
  // handed in), it leaves the Settings counts (Proof.usage counts done proofs only). The delivery's done record, its job and the
  // day log are left as they are; an open stop that carried it gets PROOF again.
  async function deleteProofTap(id) {
    const m = PF.meta.get(id);
    if (!m) return;
    const atIso = new Date().toISOString();
    let v = null;
    try { v = await Proof.voidAndPurge(id, atIso); } catch (e) { v = null; }
    PF.meta.set(id, v || Proof.voided(m, atIso));
    PF.files.delete(id);
    if (PF.sendSheet && PF.sendSheet.id === id) closeSendSheet();
    await setLoose(OnBoard.removeInvoice(S.loose.filter((x) => !(x.id === OnBoard.signedDoId(id) && x.status !== 'handed')), id)); // an invoice / Signed DO line not yet handed in goes too
    const cur = curPlan();
    const open = cur ? cur.stops.find((s) => !s.status && s.proofId === id) : null;
    if (open) { delete open.proofId; await savePlan(); }
    toast('Proof deleted');
    render();
  }
  // The native app has no <a download>: native.js writes the file into the phone's Download folder. A save that works shows nothing.
  // loud (Export JSON, Download CSV): a save that failed says so, and the notice waits for a tap. A photo copy stays silent.
  // The notice is the toast kept until OK, not the banner: both buttons sit far down a long screen, where the banner (at the top
  // of the page) is out of view.
  function toastOk(msg) {
    const t = document.getElementById('toast');
    t.replaceChildren(msg + ' · ', h('button', { class: 'toast-undo', type: 'button', onclick: () => { t.hidden = true; } }, 'OK'));
    t.hidden = false;
    clearTimeout(toastTimer); // no timer: it stays until OK (or the next message)
  }
  function nativeSave(blob, name, loud) { // loud = Export JSON / Download CSV: "Saved to Download" for 3 s (item 63), or the failure with OK
    const failed = () => { if (loud) toastOk('Could not save the file'); };
    Native.saveFile(name, blob).then((ok) => { if (!ok) failed(); else if (loud) toast('Saved to Download'); }, failed);
  }
  // a file to the phone's Download album (<a download>); throws nothing
  function downloadBlob(blob, name) {
    try {
      if (Native.inShell) { nativeSave(blob, name, false); return; } // the native app: into the phone's Download folder
      const u = URL.createObjectURL(blob);
      const a = h('a', { href: u, download: name, hidden: true });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(u), 60000);
    } catch (e) { /* the proof is kept either way */ }
  }
  // After load: proofs of today's plan into memory (the SEND buttons), today's unsent photos as Files, a draft for a stop still
  // pending reopens its sheet; retention once per load. Never blocks the launch.
  async function proofsOnLoad() {
    try {
      const all = await Proof.listProofs(), plan = curPlan();
      all.forEach((p) => { if (p.state !== 'draft') PF.meta.set(p.id, p); });
      const today = proofDayKey();
      for (const p of all) if (p.state === 'done' && !p.sentAt && p.dayKey === today && (p.photoIds || []).length) await proofFiles(p).catch(() => {});
      if (plan && plan.stops.some((s) => s.proofId) && S.tab === 'route' && !document.querySelector('.backdrop')) render();
      const draft = plan && all.filter((p) => p.state === 'draft' && p.dayKey === today && (p.photoIds || []).length).find((p) => plan.stops.some((s) => s.placeId === p.stopKey && !s.status));
      if (draft) {
        const i = plan.stops.findIndex((s) => s.placeId === draft.stopKey && !s.status);
        if (S.tab !== 'route') { S.tab = 'route'; render(); }
        await openProofSheet(plan.stops[i], i, draft);
      } else step2Check(); // a reload after step 1 (the phone dropped the page while WhatsApp was open): step 2 of 2
    } catch (e) { /* no IndexedDB: proof capture still opens; nothing to restore */ }
    try { await Proof.runRetention(Date.now()); } catch (e) { /* ignore */ }
  }
  // ---------- the scanner's page finder (block B): five self-hosted files, downloaded once per phone, then offline ----------
  // 5 s after load, once, when idle and online: Scan.mlPrefetch fetches the files missing from the model cache (scan.js owns the
  // model and its files; app.js itself sends no request). Nothing else depends on it: without it the corner screen uses the old method.
  const SCAN_MODEL_CACHE = 'waypoint-scanmodel-1'; // the same name as sw.js's MODEL_CACHE
  let scanModel = 'downloading'; // 'ready' | 'downloading' | 'unavailable'
  function scanModelText() {
    const failed = window.Scan && Scan.mlState && Scan.mlState() === 'failed';
    if (scanModel === 'ready' && !failed) return 'Scanner: page finder ready';
    if (scanModel === 'downloading' && !failed) return 'Scanner: page finder downloading (3.5 MB, once)';
    return 'Scanner: page finder not available - corners by the old method';
  }
  function scanModelShow(state) {
    scanModel = state;
    const el = document.getElementById('scanModelLine');
    if (el) el.textContent = scanModelText();
  }
  const scanModelCached = () => (window.Scan && Scan.mlCached ? Scan.mlCached(SCAN_MODEL_CACHE) : Promise.resolve(false));
  async function scanModelPrefetch() {
    try {
      if (await scanModelCached()) { scanModelShow('ready'); return; }
      if (!('caches' in window) || typeof WebAssembly !== 'object' || !navigator.onLine || !window.Scan || !Scan.mlPrefetch) { scanModelShow('unavailable'); return; }
      scanModelShow('downloading');
      scanModelShow((await Scan.mlPrefetch(SCAN_MODEL_CACHE)) ? 'ready' : 'unavailable');
    } catch (e) { scanModelShow('unavailable'); }
  }
  function scheduleScanModel() {
    scanModelCached().then((hit) => scanModelShow(hit ? 'ready' : ('caches' in window && typeof WebAssembly === 'object' && navigator.onLine) ? 'downloading' : 'unavailable')).catch(() => scanModelShow('unavailable'));
    setTimeout(() => {
      const go = () => { scanModelPrefetch(); };
      if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(go, { timeout: 10000 }); else go();
    }, 5000);
  }
  function proofSettingsCard(s) {
    const line = h('div', { class: 'muted', id: 'proofLine' }, 'Checking…');
    Promise.all([Proof.usage().catch(() => ({ count: 0, bytes: 0 })), Proof.persisted()]).then(([u, prot]) => {
      line.textContent = u.count + (u.count === 1 ? ' delivery' : ' deliveries') + ' · ' + (u.bytes / 1048576).toFixed(1) + ' MB on this phone · kept 2 years' + (Native.inShell ? '' : ' · storage: ' + (prot ? 'protected' : 'not protected')); // item 58: the WebView can never grant persist(), so the native app ends at "kept 2 years"
    });
    return h('div', { class: 'card', id: 'proofCard' }, h('h2', { style: 'margin-top:0' }, 'Proof of delivery'), line,
      h('div', { class: 'muted', id: 'scanModelLine' }, scanModelText()),
      h('label', { class: 'check-row' },
        h('input', { type: 'checkbox', id: 'proofCaptionFirst', checked: !!s.proofCaptionFirst, style: 'width:auto;min-height:0', onchange: (e) => { s.proofCaptionFirst = e.target.checked; saveSettings(); } }),
        ' Send caption with first photo (2 steps)'),
      notifyRow());
  }
  // "Notifications: allowed / blocked / not asked yet / not available here" (Notify.state) and Test: not asked yet -> ask the phone
  // from this tap, then post if allowed; allowed -> post; blocked / not available -> the button is off. The line is repainted after.
  function notifyRow() {
    const line = h('span', { id: 'notifyLine' });
    const btn = h('button', { class: 'small', id: 'notifyTest', type: 'button' }, 'Test');
    const paint = () => { const st = Notify.state(); line.textContent = Notify.stateText(st); btn.disabled = st === 'denied' || st === 'unsupported'; return st; };
    btn.onclick = () => {
      const st = paint();
      if (st === 'granted') { Notify.postTest(Notify.registration()).then(paint, paint); return; }
      if (st !== 'default') return;
      let asked;
      try { asked = Promise.resolve(window.Notification.requestPermission()); } catch (e) { asked = Promise.resolve('default'); }
      asked.catch(() => 'default').then((ans) => (ans === 'granted' ? Notify.postTest(Notify.registration()) : false)).then(paint, paint);
    };
    paint();
    return h('div', { class: 'row notify-row', style: 'align-items:center;gap:8px;margin-top:8px' }, line, btn);
  }

  // ---------- SKIP: "Skip for today" or "Cancel job" ----------
  // SKIP on a Route card asks first: Skip for today (exactly what SKIP did: the stop is skipped, its jobs roll to tomorrow) or Cancel
  // job (the office no longer needs it: OnBoard.cancelJobs). One job on the card = that one; several = a list to tick.
  function cardJobLabel(stop, r) {
    const j = S.jobs.find((x) => x.id === r.jobId) || ((S.plan && S.plan.ctx.jobs) || []).find((x) => x.id === r.jobId);
    const a = (stop.actions || []).find((x) => x.jobId === r.jobId) || {};
    if (a.kind === 'pickup') return 'Collect ' + (si(a.item) || 'items') + (j && j.deliveryPlaceId ? ' → ' + dName(pName(j.deliveryPlaceId)) : '');
    if (a.kind === 'deliver') return 'Deliver ' + (deliverItem(a) || 'item');
    return 'Errand: ' + (a.item || 'Errand');
  }
  function openSkipSheet(stop0, i0) {
    if (previewShowing()) return; // Plan for tomorrow is showing: nothing on it can be done, reached, skipped or moved
    stopTapped();
    const ls = liveStop(stop0, i0);
    if (!ls) return;
    const stop = ls.stop, list = OnBoard.jobsOnCard(stop);
    const sh = openSheet('SKIP · ' + dName((placeOfStop(stop) || {}).name || ''));
    sh.sheet.id = 'skipSheet';
    const ticked = new Set();
    function draw(picking) {
      if (!picking) {
        sh.body.replaceChildren(
          h('button', { class: 'pick-row', id: 'skipToday', onclick: () => { sh.close(); skipStop(stop0, i0); } },
            h('span', { class: 'title' }, 'Skip for today'), h('span', { class: 'muted' }, 'Stays pending and rolls to tomorrow')),
          h('button', { class: 'pick-row', id: 'cancelJob', disabled: !list.length, onclick: () => { if (list.length === 1) { sh.close(); cancelOnRoute([list[0].jobId]); } else draw(true); } },
            h('span', { class: 'title' }, 'Cancel job'), h('span', { class: 'muted' }, 'No longer needed: off the route, not carried to tomorrow')),
          h('button', { onclick: sh.close }, 'Back'));
        return;
      }
      const go = h('button', { class: 'primary', id: 'cancelTicked', disabled: !ticked.size, onclick: () => { sh.close(); cancelOnRoute(Array.from(ticked)); } }, 'Cancel ticked');
      sh.body.replaceChildren(h('div', { class: 'muted' }, 'Tick the jobs to cancel. The others stay on the card.'),
        h('div', { id: 'cancelList' }, list.map((r) => h('label', { class: 'check-row cancel-row' },
          h('input', { type: 'checkbox', 'data-job': r.jobId, style: 'width:auto;min-height:0', onchange: (e) => { if (e.target.checked) ticked.add(r.jobId); else ticked.delete(r.jobId); go.disabled = !ticked.size; } }),
          ' ' + cardJobLabel(stop, r)))),
        h('div', { class: 'sticky-actions' }, h('button', { onclick: () => draw(false) }, 'Back'), go));
    }
    draw(false);
  }
  async function cancelOnRoute(ids) {
    if (previewShowing()) return; // Plan for tomorrow is showing: nothing on it can be done, reached, skipped or moved
    const P = S.plan, cur = curPlan();
    if (!P || !cur || !ids.length) return;
    const now = Date.now(), nowIso = iso(now);
    const r = OnBoard.cancelJobs({ jobs: S.jobs, plan: cur, loose: S.loose }, ids, { nameOf: placeNameOf, at: now });
    if (!r.cancelled.length) return;
    S.jobs = r.jobs;
    for (const c of r.cancelled) await saveJob(S.jobs.find((x) => x.id === c.jobId));
    await setLoose(r.loose); // an item already collected: With you
    try { const d = dayFor(now, true); r.cancelled.forEach((c) => DL.recordCancel(d, { nowIso, jobId: c.jobId, item: c.item, place: c.place })); bgSaveDay(d); } catch (e) { /* never break the cancel */ }
    P.result.plans = [r.plan]; P.idx = 0; P.alt = null; S.loc.origin = null;
    retimeNow(); // the same path SKIP uses: re-time, then the after-stop re-check
    await savePlan();
    render();
    toastUndo('Cancelled: ' + r.cancelled.map((c) => (si(c.item) || 'job') + (c.place ? ' (' + dName(c.place) + ')' : '')).join(', '), () => undoCancelTap(r));
    afterStop('skip');
  }
  async function undoCancelTap(r) {
    const P = S.plan, cur = curPlan();
    if (!P || !cur) return;
    const u = OnBoard.undoCancel({ jobs: S.jobs, plan: cur, loose: S.loose }, r.prev);
    S.jobs = u.jobs;
    for (const id of Object.keys(r.prev.jobs)) await saveJob(S.jobs.find((x) => x.id === id));
    await setLoose(u.loose);
    try { const d = dayFor(Date.now(), false); if (d) { Object.keys(r.prev.jobs).forEach((id) => DL.recordUndoCancel(d, { nowIso: iso(Date.now()), jobId: id })); bgSaveDay(d); } } catch (e) { /* ignore */ }
    P.result.plans = [u.plan]; P.idx = 0; P.alt = null; P.reorder = null; S.loc.origin = null;
    retimeNow();
    await savePlan();
    render();
    refreshFromLocation({ trigger: 'undo' });
  }

  // A stop becomes skipped ONLY by this explicit tap (nothing else - DONE order, timing, replan - ever sets it).
  async function skipStop(stop0, i0) { // actions stay pending; skipped stops leave the re-time chain and the header counts
    if (previewShowing()) return; // Plan for tomorrow is showing: nothing on it can be done, reached, skipped or moved
    stopTapped();
    const P = S.plan;
    const ls = liveStop(stop0, i0);
    if (!ls) return;
    if (ls.stop.reachedAt != null) { // a stop skipped after it was reached is a departure; one skipped without Reached changes nothing
      try {
        const now = Date.now(), day = dayFor(now, false);
        if (day) { DL.recordSkip(day, { nowIso: new Date(now).toISOString(), stopId: ls.stop.placeId, name: ls.stop.fuel ? 'Fuel: ' + ((coordPlace(ls.stop.placeId) || {}).name || '') : '', reachedAt: ls.stop.reachedAt, places: Object.assign({}, S.plan && S.plan.ctx.places, S.places) }); bgSaveDay(day); }
      } catch (e) { /* never break SKIP */ }
    }
    ls.stop.status = 'skipped';
    // item 53, on this same tap: a delivery whose job now has nothing collected and nothing else open today leaves its stop (the
    // stop is skipped too when that was all it held); Undo skip here puts it back
    if (!ls.stop.fuel) OnBoard.skipCascade(curPlan().stops, ls.stop.placeId, S.jobs);
    S.loc.origin = null;
    P.alt = null;
    P.result.plans = [P.result.plans[P.idx]]; P.idx = 0;
    retimeNow(); // from the last DONE (never from the skipped stop: we did not go there)
    toast(ls.stop.fuel ? 'Fuel stop skipped. Undo skip to bring it back.' : 'Skipped — actions stay pending. Undo skip to bring it back.');
    await savePlan();
    render();
    afterStop('skip');
  }
  // OK on the skip notice: every stop skipped now is acknowledged (saved with the plan; survives PLAN and a reload)
  async function skipNoticeOk() {
    const P = S.plan, cur = curPlan();
    if (!P || !cur) return;
    P.ctx.skipAck = OnBoard.ackSkips(cur, P.ctx.skipAck);
    await savePlan();
    render();
  }
  async function undoSkip(stop0, i0) { // puts the stop back in the chain and re-times
    if (previewShowing()) return; // Plan for tomorrow is showing: nothing on it can be done, reached, skipped or moved
    stopTapped();
    const P = S.plan, cur = curPlan();
    const stop = cur && cur.stops[i0] && cur.stops[i0].placeId === stop0.placeId ? cur.stops[i0] : null;
    if (!stop || stop.status !== 'skipped') return;
    if (stop.reachedAt != null) { try { const d = dayFor(Date.now(), false); if (d) { DL.recordUndoSkip(d, { nowIso: new Date().toISOString(), stopId: stop.placeId }); bgSaveDay(d); } } catch (e) { /* ignore */ } }
    delete stop.status;
    delete stop.skipBy;
    if (P.ctx.skipAck) P.ctx.skipAck = OnBoard.unackSkip(P.ctx.skipAck, stop.placeId); // skipped again later = the notice again
    // item 53: exactly what this stop's skip did comes back (stops it skipped, delivery lines it held)
    OnBoard.undoSkipCascade(cur.stops, stop.placeId).forEach((pid) => { if (P.ctx.skipAck) P.ctx.skipAck = OnBoard.unackSkip(P.ctx.skipAck, pid); });
    S.loc.origin = null;
    P.alt = null;
    retimeNow();
    banner(null);
    await savePlan();
    render();
    refreshFromLocation({ trigger: 'undo' });
  }

  // ---------- AFTER EACH STOP: LIVE LOOK-AHEAD (TravelTimes.lookAhead) ----------
  // DONE / SKIP with at least 2 stops pending (end point not counted) and the setting not Off: live times for NOW from where
  // you are (a first-leg probe over the stops that may come next, or every needed pair when 5 or fewer are pending), a re-solve
  // of the pending stops with every rule, and a switch only when the best order is different AND at least 10 minutes earlier
  // at the end point. It only RE-ORDERS pending stops (never adds, removes, skips or un-skips one). TomTom out / the allowance
  // guard / Matrix service / setting Off: the single next-stop re-time instead.
  const todayMsg = (pid) => { const t = S.plan && S.plan.ctx.msgAt && S.plan.ctx.msgAt[pid]; return t != null && DL.dateKey(t) === DL.dateKey(Date.now()); };
  function noteMsg(pid) { try { const c = S.plan.ctx; c.msgAt = Object.assign({}, c.msgAt || {}, { [pid]: Date.now() }); savePlan(); } catch (e) { /* never block MSG */ } }
  function stopTapped() { // the "Order updated" notice stays until the next tap on a stop button
    const P = S.plan;
    if (P && P.reorder && P.reorder.kind === 'notice') P.reorder = null;
  }
  const pendingStops = (plan) => plan.stops.filter((s) => !s.status && !s.fuel);
  // "Order checked. Kept as it is." (#reorderChecked, where reorderBox renders): the re-check after a DONE / SKIP ran to the end and
  // neither switched nor offered a switch. 3 s, then removed; never saved, never in place of another notice.
  let orderChecked = false, orderCheckedTimer = null;
  function orderCheckedShow() {
    clearTimeout(orderCheckedTimer);
    orderChecked = true;
    const off = () => { if (PF.sendSheet) { orderCheckedTimer = setTimeout(off, ORDER_CHECKED_MS); return; } orderChecked = false; const el = document.getElementById('reorderChecked'); if (el) el.remove(); };
    orderCheckedTimer = setTimeout(off, ORDER_CHECKED_MS); // the send sheet after DONE is open: the line waits for it
  }
  const ORDER_CHECKED_MS = 3000;
  async function afterStop(trigger) {
    const P = S.plan, plan = curPlan();
    if (!P || !plan) return;
    if (orderChecked) { clearTimeout(orderCheckedTimer); orderChecked = false; const el = document.getElementById('reorderChecked'); if (el) el.remove(); } // that line was about the previous stop
    if (P.reorder && P.reorder.kind === 'card') P.reorder = null; // an unanswered suggestion belongs to the previous stop
    P.noSwitch = false; // an Undo holds switches only until the next DONE / SKIP
    const pend = pendingStops(plan);
    // manual: the driver moved a stop himself (▲ / ▼): no automatic re-order until the next PLAN
    const mode = Budget.afterStopMode({ setting: S.settings.afterStop || 'auto', pending: pend.length, guard: ttGuard(), down: ttOut(), service: ttService(), manual: !!P.manualOrder });
    if (mode !== 'lookahead' || !S.settings.tomtomKey || navigator.onLine === false || pend.some((s) => s.reachedAt != null)) return refreshFromLocation({ trigger });
    S.tt.lastLiveAt = Date.now();
    try { await lookAheadNow(P); } catch (e) { /* never break DONE: the plan keeps its times */ }
  }
  async function lookAheadNow(P) {
    const plan0 = curPlan(), m = plan0.model, now = Date.now(), nowIso = iso(now);
    const placeOf = (id) => S.places[id] || P.ctx.places[id];
    // where you are: the fix (as the saved place when within 150 m), else the last DONE stop, else the plan's start
    const fix = await quickFix(false);
    if (S.plan !== P) return;
    if (fix.ok && autoReachCheck(Object.assign({ at: Date.now() }, fix))) return; // on site at the next stop already: no look-ahead
    const di = lastDoneIdx(plan0, true), ds = di >= 0 ? placeOf(plan0.stops[di].placeId) : null;
    const here = fix.ok && fix.accuracy <= Solver.LOC.MAX_ACCURACY_M ? { lat: fix.lat, lng: fix.lng } : ds ? { lat: ds.lat, lng: ds.lng } : { lat: m.start.lat, lng: m.start.lng };
    const plan = curPlan(), pend = pendingStops(plan);
    const pendIds = new Set(pend.map((s) => s.placeId));
    const pendPlaces = new Set(pend.map((s) => baseId(s.placeId))); // a second visit '<place>#2' is that saved place
    // the jobs still to do at the pending stops (skipped stops stay skipped: OnBoard.jobsForPlan)
    const placesOfJob = (j) => (j.errandPlaceId ? [j.errandPlaceId] : (j.pickups || []).filter((p) => !p.done).map((p) => p.placeId).concat(j.deliveryPlaceId ? [j.deliveryPlaceId] : []));
    const jobs = planJobs(OnBoard.jobsForPlan(JSON.parse(JSON.stringify(S.jobs.filter((j) => !j.status || j.status === 'pending'))), plan), plan)
      .filter((j) => { const ps = placesOfJob(j); return ps.length && ps.every((p) => pendPlaces.has(p)); });
    const places = Object.assign({}, P.ctx.places, S.places);
    const base = { start: here, end: { lat: m.end.lat, lng: m.end.lng }, jobs, places, departAtISO: nowIso, noDetour: P.noDetour, respectClosedWindows: !!m.respectClosed };
    const prec = Solver.precedence(base);
    if (prec.stopIds.length !== pend.length || !prec.stopIds.every((id) => pendIds.has(id))) return refreshFromLocation({ trigger: 'done' }); // never add / drop a stop
    const origin = nodeOf(TT.ORIGIN, here, null);
    const endPid = P.ctx.end && P.ctx.end.id && S.places[P.ctx.end.id] ? P.ctx.end.id : null;
    const end = nodeOf(TT.END, m.end, endPid);
    const nodes = new Map([[TT.ORIGIN, origin], [TT.END, end]]);
    const pendNodes = pend.map((s) => { const pl = placeOf(s.placeId) || placeOf(baseId(s.placeId)); const n = nodeOf(s.placeId, pl, baseId(s.placeId)); nodes.set(s.placeId, n); return n; });
    const bucket = TT.bucketOf(now);
    // the plan's own table (indices: 0 start, 1..k stops, k+1 end) for any leg neither fetched nor learned
    const k = m.stopIds.length, sl = m.matrices[0];
    const midx = (key) => (key === TT.ORIGIN ? (di >= 0 && m.stopIds.indexOf(plan0.stops[di].placeId) >= 0 ? m.stopIds.indexOf(plan0.stops[di].placeId) + 1 : 0) : key === TT.END ? k + 1 : m.stopIds.indexOf(key) + 1);
    const fallback = (a, b) => {
      const i = midx(a), j = midx(b);
      if (i > 0 || a === TT.ORIGIN) { const v = sl.m[i] && sl.m[i][j]; if (j > 0 && v != null && isFinite(v)) return v; }
      return Budget.estSec(nodes.get(a), nodes.get(b));
    };
    const learnedSec = (a, b) => { const x = nodes.get(a), y = nodes.get(b); if (!x || !y || x.pid == null || y.pid == null) return null; const l = TT.learned(S.mem, x.pid, y.pid, bucket); return l ? l.s : null; };
    const post = (p) => LunchBreak.applyBreak(Solver.retime(p, -1, nowIso), curLunch(), S.settings, Date.now());
    const ad = TT.solverAdapter(Solver, base, post);
    const fullMax = Number.isFinite(Number(S.settings.fullRefreshMax)) ? Number(S.settings.fullRefreshMax) : TT.FULL_REFRESH_MAX;
    const res = await TT.lookAhead({
      origin, pending: pendNodes, end, links: linksOf(jobs, places), before: prec.before, current: pend.map((s) => s.placeId), fullRefreshMax: fullMax,
      learned: learnedSec, fallback,
      fetchLive: async (a, b) => { // an answer for "now" fetched 10 min ago or less is reused (S.tt.recent)
        const t = Date.now(), hit = S.tt.recent.get(a, b, null, t);
        const r = hit || await ttLeg(a, b, null);
        if (r && !hit) S.tt.recent.put(a, b, null, t, r);
        if (r) TT.remember(S.mem, a, b, now, r, now);
        return r;
      },
      solve: (leg) => ad.solve((x, y) => leg(x === TT.ORIGIN ? TT.ORIGIN : x, y)),
      arrival: (order, leg) => ad.arrival(order, leg),
    });
    saveMemory();
    if (S.plan !== P || curPlan() !== plan) return; // the plan moved on while we waited
    if (res.aborted) { retimeNow(); await savePlan(); if (S.tab === 'route') render(); return; } // TomTom out: estimates (one notice)
    // the times returned for now refresh the ETAs: stop -> stop / end legs into the plan's table, the first leg as the live origin
    res.live.forEach((sec, key) => {
      const [a, b] = key.split('>');
      if (a === TT.ORIGIN) return;
      const i = midx(a), j = midx(b);
      if (i > 0 && j > 0) m.matrices.forEach((x) => { x.m[i][j] = sec; if (x.est) x.est[i][j] = false; });
    });
    const firstOf = (order) => order[0];
    const setOrigin = (order) => {
      const nx = firstOf(order), sec = res.live.get(TT.ORIGIN + '>' + nx);
      if (sec != null) { const t = Date.now(); S.loc.origin = { placeId: nx, lat: here.lat, lng: here.lng, arriveMs: t + sec * 1000, usedAt: t }; S.timesFrom = t; S.loc.reason = null; }
    };
    const cur = pend.map((s) => s.placeId);
    const setting = S.settings.afterStop || 'auto';
    const d = TT.decide({ res, setting, current: cur, messagedNext: todayMsg(cur[0]), held: P.noSwitch });
    if (d.action === 'none') { setOrigin(cur); retimeNow(); orderCheckedShow(); await savePlan(); if (S.tab === 'route') render(); return; }
    const text = TT.reorderText(cur, res.best, res.saveSec, (id) => dName(pName(id)));
    if (d.action === 'switch' && applyOrder(res.best, 'auto', text)) {
      setOrigin(res.best);
      retimeNow();
    } else {
      P.reorder = { kind: 'card', order: res.best, text, extra: d.messaged ? dName((placeOf(cur[0]) || {}).name || '') + ' was already messaged' : null };
      setOrigin(cur);
      retimeNow();
    }
    await savePlan();
    if (S.tab === 'route') render();
  }
  // Put the pending stops in `order` (done / skipped stops keep their places); a pending fuel stop is put back by its own rule.
  function applyOrder(order, via, text) {
    const P = S.plan, cur = curPlan();
    const prev = { stops: JSON.parse(JSON.stringify(cur.stops)), order: cur.order.slice(), origin: S.loc.origin ? Object.assign({}, S.loc.origin) : null };
    const base = stripFuel(cur);
    const stops = TT.reorderStops(base.stops, order);
    if (!stops) return false; // never adds, removes, skips or un-skips a stop
    let next = Object.assign({}, base, { stops, order: stops.map((s) => s.placeId) });
    const fuelPending = cur.stops.find((s) => s.fuel && !s.status), fz = cur.model.fuelT, place = P.ctx.places[FUEL_ID];
    if (fuelPending && fz && place) next = reinsertFuel(cur, next, fz, place);
    P.result.plans = [next]; P.idx = 0; P.alt = null;
    P.reorder = { kind: 'notice', text, prev };
    logReplanVia(via);
    return true;
  }
  async function reorderUndo() {
    const P = S.plan, R = P && P.reorder;
    if (!R || !R.prev) return;
    const cur = curPlan();
    P.result.plans = [Object.assign({}, cur, { stops: R.prev.stops, order: R.prev.order })]; P.idx = 0;
    S.loc.origin = R.prev.origin;
    P.reorder = null; P.noSwitch = true; // no further switch until the next DONE / SKIP
    retimeNow();
    await savePlan();
    render();
  }
  async function reorderAccept() {
    const P = S.plan, R = P && P.reorder;
    if (!R || R.kind !== 'card') return;
    applyOrder(R.order, 'suggested', R.text);
    S.loc.origin = null;
    retimeNow();
    await savePlan();
    render();
  }
  function reorderBox() { // the notice at the top of the Route tab, or the "Ask me" card
    const R = S.plan && S.plan.reorder;
    if (!R) return null;
    if (R.kind === 'notice') {
      return h('div', { class: 'prompt reorder-notice', id: 'reorderNotice', role: 'status' }, h('span', null, R.text + ' · '),
        h('button', { class: 'link-undo', type: 'button', id: 'reorderUndo', onclick: () => reorderUndo() }, 'Undo'));
    }
    return h('div', { class: 'prompt', id: 'reorderCard' }, h('div', { class: 'title' }, R.text.replace(/^Order updated: /, 'Faster order: ')),
      R.extra ? h('div', { class: 'muted', id: 'reorderExtra' }, R.extra) : null,
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', { class: 'primary grow', id: 'reorderSwitch', onclick: () => reorderAccept() }, 'Switch'),
        h('button', { class: 'grow', id: 'reorderKeep', onclick: () => { S.plan.reorder = null; render(); } }, 'Keep mine')));
  }
  // ---------- FUEL STOP ----------
  // "Add fuel stop": the station of the chosen brand, and the place in today's remaining route, that adds the fewest minutes.
  // The maths lives in fuel.js. The stop is a normal plan stop with stop.fuel = true and placeId FUEL_ID; its place sits in the
  // plan's ctx.places (never in S.places, so it is not in the Places tab) and its travel times in plan.model.fuelT (see
  // Solver.retime). Nothing is ever added without the tap on "Add".
  const FUEL_ID = Fuel.FUEL_ID;
  const FUEL_RADIUS_M = 3000;
  let fuelBusy = false;
  let fuelRun = null; // {key, at, searched}: the last finished search; reused for 10 minutes for the same remaining route
  let forgetAsk = false;
  const llKey = (p) => Number(p.lat).toFixed(5) + ',' + Number(p.lng).toFixed(5);
  const saveStations = () => WPStore.set('meta', 'fuelStations', { list: S.fuelStations });
  const saveSide = () => WPStore.set('meta', 'fuelSide', { list: S.fuelSide || [] }).catch(() => {});
  const saveSearched = () => WPStore.set('meta', 'fuelSearched', { list: S.fuelSearched || [] }).catch(() => {});
  const fuelBrand = () => (S.settings.fuelBrand || '').trim() || 'Caltex';
  const fuelDwell = () => { const d = Number(S.settings.fuelDwellMin); return isFinite(d) && d >= 0 ? d : 7; };
  const keyed = (pts) => pts.map((p) => Object.assign({}, p, { key: llKey(p) }));
  const estimateSec = (a, b) => Math.round(Fuel.haversineKm(a, b) * 1.4 / 35 * 3600); // last resort: 35 km/h x 1.4
  const stripFuel = (plan) => (plan.stops.some((s) => s.fuel && s.status !== 'done')
    ? Object.assign({}, plan, { stops: plan.stops.filter((s) => !(s.fuel && s.status !== 'done')) }) : plan);
  const urgentHere = (stop) => stop.actions.some((a) => {
    if (a.kind !== 'deliver') return false;
    const j = S.jobs.find((x) => x.id === a.jobId) || ((S.plan && S.plan.ctx.jobs) || []).find((x) => x.id === a.jobId);
    return !!(j && j.urgent);
  });
  const nearestSlice = (slices, ms, at) => slices.reduce((b, s) => (b == null || Math.abs(at(s) - ms) < Math.abs(at(b) - ms) ? s : b), null);

  // The remaining route for the fuel maths: origin (live fix if fresh, else the last done stop, else the plan origin),
  // each stop not done / skipped (urgent = an urgent delivery still pending there), the end point. The fuel stop itself is left out.
  function fuelRouteOf(plan, live) { // live = {lat, lng}: a GPS fix taken at the tap (road note 79: never a stale start)
    const P = S.plan, m = plan.model, now = Date.now();
    const placeOf = (id) => S.places[id] || P.ctx.places[id];
    let origin = live && isFinite(live.lat) && isFinite(live.lng) ? { lat: live.lat, lng: live.lng, id: 'live', name: 'your location' } : null;
    const lo = S.loc.origin;
    if (!origin && lo && Solver.originFresh(lo, now)) origin = { lat: lo.lat, lng: lo.lng, id: 'live', name: 'your location' };
    if (!origin) {
      const di = lastDoneIdx(plan), ds = di >= 0 ? plan.stops[di] : null;
      const pl = ds && (ds.fuel || m.stopIds.indexOf(ds.placeId) >= 0) ? placeOf(ds.placeId) : null;
      origin = pl ? { lat: pl.lat, lng: pl.lng, id: ds.placeId, name: dName(pl.name) } : { lat: m.start.lat, lng: m.start.lng, id: 'start', name: 'the start' };
    }
    const stops = plan.stops.filter((s) => !s.fuel).map((s) => {
      const pl = placeOf(s.placeId) || {};
      return { id: s.placeId, name: dName(pl.name || ''), lat: pl.lat, lng: pl.lng, status: s.status, urgent: urgentHere(s), departAt: s.departAt || null };
    }).filter((s) => s.lat != null);
    const e = P.ctx.end;
    return { origin, stops, end: { lat: e.lat, lng: e.lng, id: 'end', name: dName(e.name || 'the end') } };
  }

  // seconds between two model points of the plan (nearest time slice), or null when either is not one of its points
  function planLegSec(plan, a, b, nowMs) {
    const m = plan.model;
    if (!m || !m.matrices || !m.matrices.length) return null;
    const idx = new Map([[llKey(m.start), 0]]);
    m.stopIds.forEach((id, i) => { const pl = S.places[id] || S.plan.ctx.places[id]; if (pl && !idx.has(llKey(pl))) idx.set(llKey(pl), i + 1); });
    if (!idx.has(llKey(m.end))) idx.set(llKey(m.end), m.stopIds.length + 1);
    const ia = idx.get(a.key), ib = idx.get(b.key);
    if (ia == null || ib == null) return null;
    const sl = nearestSlice(m.matrices, nowMs, (s) => Date.parse(s.departAt));
    const v = sl && sl.m[ia] ? sl.m[ia][ib] : null;
    return v == null || !isFinite(v) ? null : v;
  }
  const fuelCellSec = (fz, a, b, nowMs) => { // a or b is the station
    const other = a.fuel ? b : a, sl = nearestSlice(fz.slices, nowMs, (s) => s.at);
    const v = sl ? (a.fuel ? sl.from : sl.to)[other.key] : null;
    return v == null || !isFinite(v) ? null : v;
  };
  // travel minutes for Fuel.pickInsertion. t(A,B): the plan's own matrices where both are its points, else the fresh table.
  function makeTT(plan, nowMs, fzOf, tableGet) {
    return (a, b) => {
      if (a.key === b.key) return 0;
      let sec;
      if (a.fuel || b.fuel) { const fz = fzOf(a.fuel ? a : b); sec = fz ? fuelCellSec(fz, a, b, nowMs) : null; }
      else { sec = planLegSec(plan, a, b, nowMs); if (sec == null && tableGet) sec = tableGet(a.key, b.key, nowMs); }
      return (sec == null ? estimateSec(a, b) : sec) / 60;
    };
  }
  // the station's fetched times (Fuel.realTimeShortlist: minutes by "a.key>b.key") to / from the route points, keyed by
  // coordinates (what Solver.retime reads; any other leg is estimated there)
  function makeFuelT(st, times, pts, plan) {
    const P = S.plan, sk = llKey(st), now = Date.now();
    const ll = {}, pid2key = {}, to = {}, from = {};
    pts.forEach((p) => { ll[p.key || llKey(p)] = { lat: p.lat, lng: p.lng }; });
    plan.model.stopIds.forEach((id) => { const pl = S.places[id] || P.ctx.places[id]; if (pl) pid2key[id] = llKey(pl); });
    (times || new Map()).forEach((min, k) => {
      const [a, b] = k.split('>');
      if (b === sk && a !== sk) to[a] = Math.round(min * 60);
      if (a === sk && b !== sk) from[b] = Math.round(min * 60);
    });
    return { lat: st.lat, lng: st.lng, pid2key, ll, slices: [{ at: now, to, from }] };
  }
  // the plan with the fuel stop put in front of point b (b = the leg's destination; the end point = after the last stop)
  function withFuel(plan, b, fz, place) {
    let idx = b && b.role === 'stop' ? plan.stops.findIndex((s) => s.placeId === b.id && !s.status) : -1;
    if (idx < 0) idx = plan.stops.length;
    const stop = { placeId: FUEL_ID, fuel: true, arriveAt: 0, departAt: 0, waitSec: 0, actions: [], detour: false, closedWarning: false };
    const stops = plan.stops.slice(); stops.splice(idx, 0, stop);
    const m = plan.model;
    const model = Object.assign({}, m, { fuelT: fz, dwellSec: Object.assign({}, m.dwellSec, { [FUEL_ID]: (place.dwellMin || 0) * 60 }), names: Object.assign({}, m.names, { [FUEL_ID]: place.name }) });
    return Object.assign({}, plan, { stops, model });
  }
  function retimeLocal(plan) { // like retimeNow(), for a plan that is not (yet) the current one
    const P = S.plan, from = lastDoneIdx(plan), now = Date.now();
    return timedPlan(plan, from, iso(from < 0 ? Math.max(now, Date.parse(P.ctx.departAtISO)) : now));
  }
  // the already chosen station put back by the same rule (lowest detour over the allowed legs), from its stored times only
  function insertBestFuel(plan, fz, place) {
    const route = fuelRouteOf(plan), pts = keyed(Fuel.remainingPoints(route)), legs = Fuel.allowedLegs(route);
    const st = { placeId: FUEL_ID, name: place.name, lat: place.lat, lng: place.lng, fuel: true, key: llKey(place) };
    const sorted = Fuel.pickInsertion(legs.map((l) => ({ station: st, a: pts[l.from], b: pts[l.to], legIndex: l.index })), makeTT(plan, Date.now(), () => fz, null));
    return sorted.length ? withFuel(plan, sorted[0].b, fz, place) : plan;
  }
  // after a re-solve from the cache (No detour / Avoid lunch): carry the fuel times and put a pending fuel stop back
  function carryFuel(old, p) {
    const fz = old && old.model && old.model.fuelT, place = S.plan.ctx.places[FUEL_ID];
    if (!fz) return p;
    let q = Object.assign({}, p, { model: Object.assign({}, p.model, { fuelT: fz }) });
    if (place && old.stops.some((s) => s.fuel && !s.status)) q = retimeLocal(reinsertFuel(old, q, fz, place));
    return q;
  }
  // The pending fuel stop put back into a re-solved plan. Reached (you are at the station) = it goes first among the
  // pending stops; else the lowest-detour leg. Its reached / navigation state is kept (Reached.keepStateOf).
  function reinsertFuel(prevPlan, q, fz, place) {
    const old = prevPlan.stops.find((s) => s.fuel && !s.status);
    let r;
    if (old && old.reachedAt != null) {
      const first = q.stops.find((s) => !s.status);
      r = withFuel(q, first ? { role: 'stop', id: first.placeId } : null, fz, place);
    } else r = insertBestFuel(q, fz, place);
    return Object.assign({}, r, { stops: Reached.keepStateOf(prevPlan.stops, r.stops) });
  }
  // Replan from here: keep the fuel stop, silently re-placed from its stored times (estimated where none): no request, no Places call
  async function keepFuelAfterReplan(prevPlan, prevPlaces) {
    const P = S.plan, place = prevPlaces && prevPlaces[FUEL_ID], fz = prevPlan.model && prevPlan.model.fuelT;
    if (!place || !fz) return;
    P.ctx.places = Object.assign({}, P.ctx.places, { [FUEL_ID]: place });
    const pending = prevPlan.stops.some((s) => s.fuel && !s.status);
    P.result.plans = P.result.plans.map((p) => {
      const q = Object.assign({}, p, { model: Object.assign({}, p.model, { fuelT: fz }) });
      return pending ? retimeLocal(reinsertFuel(prevPlan, q, fz, place)) : q;
    });
  }

  async function fuelTap() {
    if (previewShowing()) return; // Plan for tomorrow is showing: nothing on it can be done, reached, skipped or moved
    if (fuelBusy) return;
    const P = S.plan, plan0 = curPlan();
    banner(null);
    if (!P || !plan0) { toast('Make a plan first, then add a fuel stop.'); return; }
    const s = S.settings, brand = fuelBrand();
    const base = stripFuel(plan0); // a stop being replaced is not part of the route we plan around
    // road note 79: leg 0 starts where the phone IS (a fix at most 30 s old, else a new one, waited for up to 4 s)
    let live = null;
    try {
      const lf = S.loc.lastFix;
      if (lf && lf.ok && lf.lat != null && lf.at != null && Date.now() - lf.at <= 30000) live = { lat: lf.lat, lng: lf.lng };
      else { const f = await Promise.race([quickFix(false, true), new Promise((res) => setTimeout(() => res(null), 4000))]); if (f && f.ok) { live = { lat: f.lat, lng: f.lng }; S.loc.lastFix = f; } }
    } catch (e) { live = null; }
    const route = fuelRouteOf(base, live);
    const pts = keyed(Fuel.remainingPoints(route));
    const legs = Fuel.allowedLegs(route);
    if (!legs.length) { banner('No part of the route can take a fuel stop right now.', 'error'); return; }
    if (!s.tomtomKey) { banner('TomTom API key missing — add it in Settings. (The fuel stop is chosen by travel time.)', 'error'); return; }
    fuelBusy = true;
    let cancelled = false;
    // item 59: ONE record per search in that day's record (day.fuelSearches), written when the sheet closes: Add, Cancel or a failure
    const change = plan0.stops.some((x) => x.fuel);
    const lg = { at: new Date().toISOString(), done: false, stages: null, reuse: false, sorted: [], times: null, estAdded: null, cur: 0, taps: 0 };
    const endSearch = (outcome, note) => {
      if (lg.done) return;
      lg.done = true;
      try {
        const now = Date.now(), day = dayFor(now, true);
        const rec = Fuel.searchRecord({ at: lg.at, brand, change, reused: lg.reuse, pts, legs, stages: lg.stages || {}, sorted: lg.sorted, times: lg.times, estAdded: lg.estAdded, offKm: lg.offKm, roads: lg.roads, side: lg.side });
        rec.outcome = outcome; rec.addedRank = outcome === 'added' ? lg.cur + 1 : null; rec.nextBestTaps = lg.taps; rec.note = note || ''; rec.endedAt = new Date(now).toISOString();
        DL.recordFuelSearch(day, rec);
        bgSaveDay(day);
      } catch (e) { /* never break the fuel sheet */ }
    };
    const sh = openSheet(change ? 'Change fuel stop' : 'Add fuel stop', () => { cancelled = true; fuelBusy = false; endSearch('cancelled'); });
    const status = h('div', { class: 'muted', id: 'fuelStatus', role: 'status' }, 'Starting…');
    sh.body.append(status, h('div', { class: 'sticky-actions' }, h('button', { onclick: sh.close }, 'Cancel')));
    const fail = (msg) => { endSearch('failed', msg); sh.close(); banner(msg, 'error'); };
    try {
      // --- 4a (item 76): the road of every leg of the remaining route. A leg between two saved places takes the road PLAN's
      // check kept (roadMem); any other leg is fetched now (TomTom, departing now: the same one request that gives that leg's
      // direct time), retried once about 1 s later. A leg with no road falls back to the straight line, silently; the search
      // record says which (roads: plan / fresh / none). The whole search makes at most (legs + 20) TomTom requests.
      const nLeg = pts.length - 1, capReq = nLeg + Fuel.FUEL_EXTRA_REQUESTS;
      const depOf = (p) => (p && p.role === 'stop' && p.departAt && p.departAt > Date.now() + 60000 ? p.departAt : null); // block AD: a later leg at its planned hour
      let usedReq = 0;
      const shapes = new Array(Math.max(0, nLeg)).fill(null), roads = [], legNow = new Map();
      const pidOf = (p) => nodeOf(p.key, p, p.role === 'end' ? (P.ctx.end && P.ctx.end.id) : p.role === 'stop' ? baseId(p.id) : (p.id && p.id !== 'live' && p.id !== 'start' ? baseId(p.id) : null)).pid;
      const pids = pts.map(pidOf);
      const toFetch = [];
      for (let i = 0; i < nLeg; i++) {
        if (pts[i].key === pts[i + 1].key) { roads.push({ leg: i, src: 'none', points: 0 }); continue; } // the same point: no road
        const kept = roadMem.get(pids[i], pids[i + 1]);
        if (kept) { shapes[i] = kept; roads.push({ leg: i, src: 'plan', points: kept.length }); } else toFetch.push(i);
      }
      if (toFetch.length && navigator.onLine !== false) {
        await Fuel.mapLimit(toFetch, 4, async (i) => {
          let r = null;
          for (let t = 0; t < 2 && !r && !cancelled; t++) {
            if (t) await new Promise((res) => setTimeout(res, 1000));
            try { r = await ttLeg(pts[i], pts[i + 1], depOf(pts[i]), (n) => { usedReq += n; }, { shape: true }); } catch (e) { r = null; if (e && e.kind === 'limit' && e.status) break; } // TomTom refused (not a lost connection): no retry
          }
          if (r && r.seconds != null && isFinite(r.seconds)) legNow.set(pts[i].key + '>' + pts[i + 1].key, r.seconds / 60);
          if (r && r.shape) { shapes[i] = r.shape; roadMem.put(pids[i], pids[i + 1], r.shape); roads.push({ leg: i, src: 'fresh', points: r.shape.length }); }
          else roads.push({ leg: i, src: 'none', points: 0 });
        }, null, () => cancelled);
        if (cancelled) return;
      } else toFetch.forEach((i) => roads.push({ leg: i, src: 'none', points: 0 }));
      roads.sort((x, y) => x.leg - y.leg);
      lg.roads = roads;
      // --- 4b: search the whole remaining route (unless a search of this same route finished under 10 minutes ago), along each
      // leg's road where it has one ---
      const samples = Fuel.samplePoints(pts, 4, 50, shapes);
      const maxPerTap = Math.min(50, Math.max(1, Math.round(Number(s.fuelMaxSearches)) || 50));
      // block AD: a point within 2 km of one Google was asked in the last 60 days is not asked again (its stations are remembered)
      const fresh = Fuel.unsearched(samples, S.fuelSearched, Date.now());
      const budget = Fuel.searchBudget(fresh.length, maxPerTap, placesCallsToday());
      const limited = budget < Math.min(fresh.length, maxPerTap);
      const rkey = brand.toLowerCase() + '|' + Fuel.sameRouteKey(pts);
      const reuse = !!(fuelRun && fuelRun.key === rkey && Date.now() - fuelRun.at < Fuel.REUSE_MS);
      let searched = reuse ? fuelRun.searched : 0, rememberedOnly = false, failNote = '';
      // stage counts of this search (Export JSON: fuelLastSearch; no UI): found -> after the name filter -> after the merge -> shortlisted -> timed
      const stages = { at: new Date().toISOString(), brand, live: !!live, routePoints: pts.length, searchPoints: samples.length, known: samples.length - fresh.length, searched: 0, found: 0, afterFilter: 0, afterMerge: null, candidates: 0, shortlisted: 0, timed: 0, requests: 0, reused: reuse };
      lg.stages = stages; lg.reuse = reuse;
      if (!reuse) {
        if (!fresh.length) { searched = 0; fuelRun = { key: rkey, at: Date.now(), searched: 0 }; } // every point asked recently: the memory answers
        else if (!s.googleKey || navigator.onLine === false || budget < 1) rememberedOnly = true;
        else {
          const targets = Fuel.evenIndices(fresh.length, Math.min(budget, fresh.length)).map((i) => fresh[i]);
          const found = [], asked = [];
          const run = await Fuel.mapLimit(targets, 5, async (pt) => {
            const res = await Providers.searchGoogle(brand, s.googleKey, bumpPlacesCalls, { bias: { lat: pt.lat, lng: pt.lng, radius: FUEL_RADIUS_M } });
            asked.push(pt); stages.found += res.length;
            const kept = res.filter((r) => Fuel.listMatch(r, brand) || (Fuel.nameHasBrand(r.name, brand) && Fuel.isStationName(r.name, brand))); // a listed station whatever its name (21 Dec)
            stages.afterFilter += kept.length;
            kept.forEach((r) => found.push({ placeId: r.id || ('ll:' + llKey(r)), name: r.name, address: r.address, lat: r.lat, lng: r.lng, brand }));
          }, (d, n) => { status.textContent = 'Searching ' + d + ' of ' + n + '…'; }, () => cancelled);
          if (cancelled) return;
          if (run.errors.length >= targets.length) { rememberedOnly = true; failNote = 'Google search failed (' + (run.errors[0].message || 'error') + ')'; }
          else { fuelRun = { key: rkey, at: Date.now(), searched: targets.length }; S.fuelSearched = Fuel.addSearched(S.fuelSearched, asked, Date.now()); saveSearched(); }
          searched = targets.length; stages.searched = targets.length;
          S.fuelStations = Fuel.cleanStations(Fuel.mergeStations(S.fuelStations, found), brand); // duplicates (within 40 m, or 150 m with the same name): one stays
          await saveStations();
        }
      }
      // --- 4c: every (station, position) ranked by the estimator, then real times for the best 8 only (2 requests each) ---
      status.textContent = 'Getting travel times…';
      const known = Fuel.stationsOfBrand(S.fuelStations, brand); // remembered stations count as candidates too
      stages.afterMerge = known.length;
      const saveStages = () => { S.fuelLastSearch = stages; WPStore.set('meta', 'fuelLastSearch', stages).catch(() => {}); };
      if (!known.length) { saveStages(); fail('No ' + brand + ' found near this route.'); return; }
      const stationPts = known.map((st) => Object.assign({}, st, { fuel: true, key: llKey(st) }));
      const cands = Fuel.allCandidates(pts, stationPts, legs); // every station x every allowed leg of the whole remaining route
      stages.candidates = cands.length;
      const estMin = (a, b) => (a.key === b.key ? 0 : Budget.estSec(a, b) / 60);
      // item 76: the shortlist ranks the stations CLOSEST TO THE ROAD of their leg (Fuel.offKmOf: the distance to the leg's road,
      // or half the straight-line detour where the leg has no road), one entry per station; the 10 closest are priced with TomTom
      // now: in, out and (unless 4a already has it) the direct leg; the whole search stays within legs + 20 requests
      const offKm = (c) => Fuel.offKmOf(c, shapes);
      const addedMin = (c) => Fuel.estAddedOff(offKm(c), c.a, c.b, Budget.speedFor, Budget.ROAD_FACTOR);
      // road note 120: which of the left-and-near stations he can turn into and straight out of - his own answer, a kept one, or one
      // short trip asked now (at most Fuel.MAX_HOPS, beside the cap above). Before the pricing, so a "no" takes no on-side place.
      let hopReq = 0;
      const vd = await Fuel.sideVerdicts(cands, shapes, S.fuelSide, (hop, st) => (cancelled ? null : Providers.hopMetres(hop.from, st, hop.to, hop.heading, s.tomtomKey, (n) => { hopReq += n; })), Date.now());
      if (vd.log !== S.fuelSide) { S.fuelSide = vd.log; saveSide(); }
      if (cancelled) return;
      const vOf = (c) => vd.verdicts.get(c.station.placeId + '|' + c.legIndex) || null;
      const okOf = (c) => { const v = vOf(c); return v ? v.ok : null; };
      stages.hops = vd.asked; stages.hopsUnasked = vd.unasked;
      const pick = await Fuel.realTimeShortlist(cands, estMin, async (a, b, c) => { const r = await ttLeg(a, b, depOf(c ? c.a : a)); return r && r.seconds != null ? r.seconds / 60 : null; }, Fuel.MAX_FUEL_ROWS, Math.max(0, capReq - usedReq), { rankKey: (c) => Fuel.sideRankKey(c, shapes, okOf), known: legNow });
      const infoOf = (c) => { const i = Fuel.sideOf(c.station, shapes[c.legIndex]), v = vOf(c); return i ? Object.assign(i, v ? { ok: v.ok, by: v.by, extraKm: v.extraKm } : { ok: null }) : null; };
      const geoOn = new Set(cands.filter((c) => Fuel.sideRankKey(c, shapes, okOf) < 1e6).map((c) => c.station.placeId));
      pick.sorted.forEach((c) => geoOn.delete(c.station.placeId));
      stages.onSideUnpriced = geoOn.size; // stations on his side that the 10-station limit left out
      stages.shortlisted = pick.sorted.length; stages.timed = pick.sorted.filter((c) => c.detourMin != null).length; stages.requests = pick.requests + usedReq + hopReq;
      const grp = Fuel.groupRows(pick.sorted, infoOf);
      lg.sorted = grp.on.concat(grp.other); lg.times = pick.times; lg.estAdded = addedMin; lg.offKm = offKm; lg.side = (c) => (c.info ? { side: c.info.side, alongKm: c.info.alongKm, on: grp.on.indexOf(c) >= 0, by: c.info.by, extraKm: c.info.extraKm } : null);
      saveStages();
      if (cancelled) return;
      const fzs = {};
      const fzOf = (st) => fzs[st.placeId] || (fzs[st.placeId] = makeFuelT(st, pick.times, pts, base));
      const sorted = lg.sorted;
      if (!sorted.length) { fail('Could not work out travel times to the ' + brand + ' stations.'); return; }
      // --- 4d (road note 79): two lists, "On your side (N)" in driving order and "Other stations (N)" by minutes. The first row
      // is picked already, so Add fuel stop -> Add stays two taps; a tap on a row picks it. Each row's map icon opens Google Maps
      // from here through the station to the end of its leg. ---
      const shortOf = Summary.shortener(pts.map((p) => p.name));
      const detailOf = (c) => Fuel.detourText(c) + (c.legIndex === 0 ? (c.info && !c.info.behind ? ' · ' + c.info.alongKm.toFixed(1) + ' km ahead' : '') : ' · after ' + shortOf(c.a.name || ''));
      let cur = 0;
      const draw = () => {
        const sel = sorted[cur];
        const row = (c) => {
          const k = sorted.indexOf(c), on = k === cur;
          return h('div', { class: 'fuel-row' + (on ? ' sel' : ''), 'data-k': String(k) },
            h('button', { class: 'fuel-pick', 'aria-pressed': on ? 'true' : 'false', onclick: () => { if (cur !== k) { cur = k; lg.cur = k; lg.taps++; draw(); } } },
              h('span', Object.assign({ class: 'fuel-nm' }, on ? { id: 'fuelName' } : {}), Fuel.shortStationName(c.station.name)),
              h('span', Object.assign({ class: 'fuel-dt muted' }, on ? { id: 'fuelDetour' } : {}), detailOf(c))),
            h('a', { class: 'btn small fuel-map', href: gmapsUrl(null, c.b, [c.station]), target: '_blank', rel: 'noopener', 'aria-label': 'Open in Google Maps' }, '\u{1F5FA}\uFE0E'));
        };
        // road note 82: the picked station's address, shortened, sits right under its row
        const addrOf = (c) => Fuel.cleanAddress(c.station.address, c.station.name, brand);
        const rowsOf = (c) => { const r = row(c), ad = c === sel ? addrOf(c) : ''; return ad ? [r, h('div', { class: 'muted fuel-small fuel-sel-addr', id: 'fuelAddr' }, ad)] : [r]; };
        const list = (title, rows, id) => (rows.length ? [h('div', { class: 'fuel-h', id }, title + ' (' + rows.length + ')'), ...rows.flatMap(rowsOf)] : []);
        sh.body.replaceChildren(...[
          ...list('On your side', grp.on, 'fuelOnSide'),
          ...list('Other stations', grp.other, 'fuelOther'),
          h('div', { class: 'muted fuel-small', id: 'fuelSearched' }, 'Searched ' + searched + ' points · ' + S.fuelStations.length + ' stations remembered' + (reuse ? ' (recent search reused)' : '')),
          rememberedOnly ? h('div', { class: 'muted fuel-small', id: 'fuelNote' }, (failNote ? failNote + ' - ' : '') + 'Using remembered stations only') : null,
          limited && !reuse ? h('div', { class: 'muted fuel-small', id: 'fuelLimited' }, 'Search limited today (Places daily guard) - result may not be the best') : null,
          h('div', { class: 'sticky-actions' },
            h('button', { class: 'primary', id: 'fuelAdd', onclick: async () => { const pick = sorted[cur]; lg.cur = cur; endSearch('added'); sh.close(); await commitFuel(pick, fzOf(pick.station)); } }, 'Add'),
            h('button', { id: 'fuelCancel', onclick: sh.close }, 'Cancel')),
        ].filter(Boolean));
      };
      draw();
    } catch (e) {
      if (!cancelled) fail(e.message || String(e));
    }
  }

  // --- 4e: the tap on "Add": insert, re-time with the existing logic (LATE / lunch warnings follow), persist ---
  async function commitFuel(c, fz) {
    const P = S.plan, cur = curPlan();
    if (!P || !cur) return;
    const st = c.station;
    const place = { id: FUEL_ID, name: st.name, address: st.address || '', lat: st.lat, lng: st.lng, type: 'fuel', dwellMin: fuelDwell(), closedWindows: [], placeId: st.placeId };
    P.ctx = Object.assign({}, P.ctx, { places: Object.assign({}, P.ctx.places, { [FUEL_ID]: place }) });
    P.result.plans = [withFuel(stripFuel(cur), c.b, fz, place)]; P.idx = 0; // alternatives pre-date the fuel stop: dropped (as at DONE)
    P.alt = null; S.loc.origin = null;
    retimeNow();
    toast('Fuel stop added: ' + dName(st.name));
    await savePlan();
    render();
    refreshFromLocation({ trigger: 'edit' });
  }
  async function removeFuel() {
    const P = S.plan, cur = curPlan();
    if (!P || !cur) return;
    const next = stripFuel(cur);
    if (!next.stops.some((s) => s.fuel)) { // none left (a done one would stay): forget its place and times
      const places = Object.assign({}, P.ctx.places); delete places[FUEL_ID];
      P.ctx = Object.assign({}, P.ctx, { places });
      const model = Object.assign({}, next.model); delete model.fuelT;
      next.model = model;
    }
    P.result.plans = [next]; P.idx = 0; P.alt = null; S.loc.origin = null;
    retimeNow();
    toast('Fuel stop removed.');
    await savePlan();
    render();
    refreshFromLocation({ trigger: 'edit' });
  }

  function fuelCard(stop, i, place) { // fuel tag, station, ETA, navigation, DONE / SKIP / REMOVE (no WhatsApp message)
    const btns = navButtons(place, () => navTap(stop, i));
    btns.push(primaryBtn(stop, i));
    btns.push(h('button', { class: 'small', onclick: () => skipStop(stop, i) }, 'SKIP'));
    btns.push(h('button', { class: 'small danger', 'aria-label': 'Remove fuel stop', onclick: () => removeFuel() }, 'REMOVE'));
    const rin = reachedInline(stop, i); // shares the card's address line (no extra row)
    const addr = Fuel.cleanAddress(place.address, place.name, fuelBrand()); // road note 82
    return h('div', { class: 'card stop fuel' + (rin ? ' reached' : '') },
      h('div', { class: 'stop-head' }, h('span', { class: 'num' }, (i + 1) + '.'), h('span', { class: 'nm' }, dName(Fuel.shortStationName(place.name))), h('span', { class: 'pill fuel' }, 'FUEL'), h('span', { class: 'times' }, fmt(stop.arriveAt) + estMark(curEst.stops.has(stop.placeId)))),
      addr || rin ? h('div', { class: 'muted fuel-addr' }, addr || '', addr && rin ? ' · ' : '', rin) : null,
      h('div', { class: 'stop-btns' }, btns));
  }

  function fuelSettingsCard(s, field) {
    const brand = h('input', { id: 'fuelBrand', value: s.fuelBrand || '', autocomplete: 'off' });
    brand.addEventListener('change', () => { s.fuelBrand = brand.value.trim() || 'Caltex'; brand.value = s.fuelBrand; saveSettings(); });
    const num = (id, key, min, max, def) => {
      const el = h('input', { id, type: 'number', inputmode: 'numeric', min: String(min), max: max != null ? String(max) : null, value: String(s[key]) });
      el.addEventListener('change', () => {
        let v = Math.round(Number(el.value));
        if (!isFinite(v)) v = def;
        v = Math.max(min, max != null ? Math.min(max, v) : v);
        s[key] = v; el.value = String(v); saveSettings();
      });
      return el;
    };
    const n = S.fuelStations.length;
    const forget = forgetAsk
      ? h('div', { class: 'row', id: 'forgetConfirm', style: 'margin-top:8px' }, h('span', { class: 'grow' }, 'Forget ' + n + ' remembered stations?'),
        h('button', { class: 'small', id: 'forgetNo', onclick: () => { forgetAsk = false; render(); } }, 'Cancel'),
        h('button', { class: 'small danger', id: 'forgetYes', onclick: async () => { S.fuelStations = []; S.fuelSearched = []; S.fuelSide = []; fuelRun = null; await saveStations(); await saveSearched(); await saveSide(); forgetAsk = false; toast('Stations forgotten'); render(); } }, 'Forget'))
      : h('button', { id: 'forgetBtn', style: 'margin-top:8px', disabled: !n, onclick: () => { forgetAsk = true; render(); } }, 'Forget stations');
    return h('div', { class: 'card', id: 'fuelCard' }, h('h2', { style: 'margin-top:0' }, 'Fuel'),
      field('Fuel brand', brand),
      field('Fuel stop dwell (minutes)', num('fuelDwell', 'fuelDwellMin', 0, null, 7)),
      field('Max searches per tap', num('fuelMax', 'fuelMaxSearches', 1, 50, 50)),
      h('div', { class: 'muted', id: 'fuelCount' }, n + ' stations remembered'),
      forget);
  }

  // ---------- PLACES tab ----------
  let placeFilter = '';
  function renderPlaces(v) {
    const input = h('input', { type: 'search', placeholder: 'Search saved places…', value: placeFilter, oninput: (e) => { placeFilter = e.target.value; drawList(); } });
    const list = h('div');
    function drawList() {
      const q = placeFilter.trim().toLowerCase();
      const items = Geo.pinnedFirst(Object.values(S.places).filter((p) => !q || (p.name + ' ' + p.address).toLowerCase().includes(q)));
      const none = Object.keys(S.places).length ? 'No places match.' : 'No places yet.';
      list.replaceChildren(...(items.length ? items.map((p) => h('div', { class: 'card', onclick: () => openPlaceEditor(p) },
        h('div', { class: 'title place-name' }, p.name),
        h('div', { class: 'place-tag' }, h('span', { class: 'chip' }, Messages.typeLabel(p.type))),
        h('div', { class: 'muted' }, p.address || (p.lat.toFixed(4) + ', ' + p.lng.toFixed(4))),
        Geo.waCardText(p.contactName, p.whatsapp ? Messages.compactNumber(p.whatsapp) : '') ? h('div', { class: 'muted place-wa' }, Geo.waCardText(p.contactName, p.whatsapp ? Messages.compactNumber(p.whatsapp) : '')) : null,
        Geo.lunchCardText(p.closedWindows) ? h('div', { class: 'place-closed' }, 'Lunch ' + Geo.lunchCardText(p.closedWindows)) : null)) : [h('div', { class: 'empty card' }, none)]));
    }
    v.append(h('div', { class: 'row' }, h('div', { class: 'grow' }, input), h('button', { class: 'primary', onclick: () => openPlacePicker((p) => openPlaceEditor(p), 'Add place') }, '+ Add')), list);
    drawList();
  }

  function openPlaceEditor(p) {
    const sh = openSheet('Edit place');
    const simple0 = Geo.storedToSimple(p.closedWindows);
    let keepCustom = !simple0.fits; // stored hours do not fit the simple form: leave them untouched unless replaced
    const name = h('input', { value: p.name });
    const addr = h('input', { value: p.address });
    const dwell = h('input', { type: 'number', inputmode: 'numeric', min: '0', value: String(p.dwellMin) });
    const type = h('select', { onchange: (e) => { dwell.value = String(S.settings.dwellDefaults[e.target.value] != null ? S.settings.dwellDefaults[e.target.value] : 10); syncType(); } }, TYPES.map((t) => h('option', { value: t, selected: p.type === t }, Messages.typeLabel(t))));
    const contact = h('input', { id: 'placeContact', value: p.contactName || '', maxlength: String(Geo.CONTACT_MAX), autocomplete: 'off', placeholder: 'Optional' });
    const wa = h('input', { type: 'tel', inputmode: 'tel', value: Messages.compactNumber(p.whatsapp), placeholder: '+60123456789' });
    const pin = h('input', { type: 'checkbox', id: 'placePin', checked: !!p.pinned, style: 'width:auto;min-height:0' });
    const sal = h('select', null, ['Encik', 'Puan', 'Cik'].map((t) => h('option', { value: t, selected: (p.salutation || 'Encik') === t }, t)));
    const lang = h('select', null, [['default', 'Default (' + S.settings.defaultLang + ')'], ['ms', 'Bahasa Malaysia'], ['en', 'English']].map(([val, lab]) => h('option', { value: val, selected: (p.lang || 'default') === val }, lab)));
    // suppliers are collected from, never messaged: hide salutation + language for them (WhatsApp stays)
    const salBox = h('div', null, h('label', { class: 'field' }, 'Salutation'), sal, h('label', { class: 'field' }, 'Message language'), lang);
    function syncType() { salBox.hidden = type.value === 'supplier'; }
    syncType();
    // Lunch / closed window: one Mon-Fri window + an optional different Friday window (stored format unchanged: see Geo.simpleToStored)
    const timeIn = (v) => h('input', { type: 'time', value: v || '' });
    const lFrom = timeIn(simple0.from), lTo = timeIn(simple0.to), fFrom = timeIn(simple0.friFrom), fTo = timeIn(simple0.friTo);
    const friOn = h('input', { type: 'checkbox', id: 'friDiff', checked: !!(simple0.friFrom || simple0.friTo), style: 'width:auto;min-height:0' });
    const lunchErr = h('div', { class: 'error-text', role: 'alert', hidden: true });
    const quick = (picks, fi, ti) => h('div', { class: 'quick' }, picks.map((r) => h('button', { type: 'button', class: 'small', onclick: () => { const [x, y] = r.split('-'); fi.value = x; ti.value = y; lunchErr.hidden = true; } }, r.split('-').map(Clock.hmText).join('-'))));
    const fridayBox = h('div', { hidden: !friOn.checked },
      quick(['12:30-14:30', '13:00-14:30'], fFrom, fTo),
      h('div', { class: 'row' }, h('div', { class: 'grow' }, h('label', { class: 'field' }, 'Friday from'), fFrom), h('div', { class: 'grow' }, h('label', { class: 'field' }, 'Friday to'), fTo)));
    friOn.addEventListener('change', () => { fridayBox.hidden = !friOn.checked; });
    const simpleForm = h('div', null,
      h('label', { class: 'field' }, 'Lunch / closed window (Mon-Fri)'),
      quick(['12:00-13:00', '12:30-13:30', '13:00-14:00'], lFrom, lTo),
      h('div', { class: 'row' }, h('div', { class: 'grow' }, h('label', { class: 'field' }, 'From'), lFrom), h('div', { class: 'grow' }, h('label', { class: 'field' }, 'To'), lTo),
        h('button', { type: 'button', class: 'small', onclick: () => { lFrom.value = ''; lTo.value = ''; lunchErr.hidden = true; } }, 'Clear')),
      h('label', { class: 'check-row' }, friOn, ' Different on Friday'),
      fridayBox);
    const customBox = h('div', null,
      h('label', { class: 'field' }, 'Lunch / closed window'),
      h('div', null, 'Custom hours kept: ' + Geo.formatWindows(p.closedWindows)),
      h('button', { type: 'button', class: 'small', onclick: () => { keepCustom = false; syncLunch(); } }, 'Replace with simple window'));
    const lunchBox = h('div', null, customBox, simpleForm, lunchErr);
    function syncLunch() { customBox.hidden = !keepCustom; simpleForm.hidden = keepCustom; if (keepCustom) lunchErr.hidden = true; }
    syncLunch();
    // -> stored windows, or null (and an inline message) when the simple form is invalid
    function lunchValue() {
      const s = { from: lFrom.value, to: lTo.value, friFrom: friOn.checked ? fFrom.value : '', friTo: friOn.checked ? fTo.value : '' };
      const errs = Geo.validateSimple(s, friOn.checked);
      lunchErr.hidden = !errs.length; lunchErr.textContent = errs.join(' ');
      return errs.length ? null : Geo.simpleToStored(s);
    }
    // wrong pin? re-take it where you stand (saved at once; the old coordinates are kept so it can be undone once)
    const adopt = (np) => { Object.keys(p).forEach((k) => { delete p[k]; }); Object.assign(p, np); };
    const pinInfo = h('div', { class: 'muted', id: 'pinInfo' });
    const pinMsg = h('div', { class: 'muted', id: 'pinMsg', role: 'status' });
    const undoLoc = h('button', { class: 'small', id: 'undoLoc', type: 'button', hidden: !p.previousLocation }, 'Undo location update');
    const updLoc = h('button', { id: 'updateLoc', type: 'button' }, 'Update location to where I am now');
    const drawPin = () => { pinInfo.textContent = 'Pin: ' + fmtLL(p.lat, p.lng) + (p.accuracy != null ? ' (accuracy about ' + p.accuracy + ' m)' : ''); undoLoc.hidden = !p.previousLocation; };
    updLoc.onclick = async () => {
      updLoc.disabled = true; pinMsg.textContent = 'Getting your location…';
      const f = await Geo.getFix(navigator.geolocation);
      updLoc.disabled = false;
      if (!f.ok) { pinMsg.textContent = FIX_MSG[f.code] || FIX_MSG.unavailable; return; }
      pinMsg.textContent = '';
      const metres = Math.round(Solver.distanceM({ lat: p.lat, lng: p.lng }, f));
      if (!confirm('Move the pin of ' + p.name + ' by about ' + metres + ' m? (new fix accurate to about ' + Math.round(f.accuracy) + ' m)')) return;
      adopt(Geo.moveLocation(p, f, new Date().toISOString()));
      await savePlace(p); drawPin(); pinMsg.textContent = 'Pin moved ' + metres + ' m.';
    };
    undoLoc.onclick = async () => { adopt(Geo.undoMove(p)); await savePlace(p); drawPin(); pinMsg.textContent = 'Back to the old location.'; };
    drawPin();
    sh.body.append(
      h('label', { class: 'field' }, 'Name'), name, h('label', { class: 'field' }, 'Address'), addr,
      h('label', { class: 'field' }, 'Type'), type, h('label', { class: 'field' }, 'Dwell (minutes)'), dwell,
      h('label', { class: 'check-row' }, pin, ' Pin to top of search'),
      lunchBox,
      h('label', { class: 'field' }, 'Contact name'), contact,
      h('label', { class: 'field' }, 'WhatsApp number'), wa,
      salBox,
      h('label', { class: 'field' }, 'Location'), pinInfo, h('div', { class: 'row', style: 'margin-top:6px' }, h('div', { class: 'grow' }, updLoc), undoLoc), pinMsg,
      h('div', { class: 'sticky-actions' },
        h('button', { class: 'danger', onclick: async () => {
          const used = S.jobs.some((j) => j.status !== 'done' && (j.deliveryPlaceId === p.id || j.errandPlaceId === p.id || (j.pickups || []).some((x) => x.placeId === p.id)));
          if (used) { toast('Used by an open job — delete or finish that job first.'); return; }
          if (!confirm('Delete ' + p.name + '?')) return;
          delete S.places[p.id]; await WPStore.remove('places', p.id); sh.close(); render();
        } }, 'Delete'),
        h('button', { onclick: sh.close }, 'Cancel'),
        h('button', { class: 'primary', onclick: async () => {
          if (!name.value.trim()) { toast('Name is required'); return; }
          if (!keepCustom) { const cw = lunchValue(); if (!cw) return; p.closedWindows = cw; }
          Object.assign(p, { name: name.value.trim(), address: addr.value.trim(), type: type.value, dwellMin: Number(dwell.value) || 0, whatsapp: Messages.compactNumber(wa.value), salutation: sal.value, lang: lang.value, pinned: pin.checked });
          const cn = Geo.cleanContact(contact.value);
          if (cn) p.contactName = cn; else delete p.contactName; // places without it stay exactly as before
          await savePlace(p); sh.close(); render();
        } }, 'Save')));
  }

  // ---------- SETTINGS tab ----------
  function lastPlanText() {
    const res = S.plan && S.plan.result;
    if (!res) return 'Last plan: none yet';
    if (!res.stats) return 'Last plan: restored from storage';
    const st = res.stats;
    return 'Last plan: ' + st.nodes + ' nodes, ' + st.ms + ' ms (' + st.mode + (st.truncated ? ', time-limited — best found' : '') + ')';
  }
  function renderSettings(v) {
    const s = S.settings;
    const field = (label, el) => [h('label', { class: 'field' }, label), el];
    const bind = (el, key, conv) => { el.addEventListener('change', () => { s[key] = conv ? conv(el.value) : el.value; saveSettings(); }); return el; };
    const tplHelp = h('div', { class: 'muted' }, 'Placeholders: {salam} greeting · {salutation} Encik/Puan/Cik · {items} item names · {time} ETA · {name} place name');
    const tpl = (lang, label) => {
      const ta = h('textarea', { value: s.templates[lang] });
      ta.addEventListener('change', () => { s.templates[lang] = ta.value; saveSettings(); });
      return [h('label', { class: 'field' }, label), ta, h('button', { class: 'small', onclick: () => { s.templates[lang] = Messages.DEFAULT_TEMPLATES[lang]; saveSettings(); render(); } }, 'Reset to default')];
    };
    const dd = TYPES.map((t) => {
      const inp = h('input', { type: 'number', inputmode: 'numeric', min: '0', value: String(s.dwellDefaults[t]) });
      inp.addEventListener('change', () => { s.dwellDefaults[t] = Number(inp.value) || 0; saveSettings(); });
      return h('div', { class: 'grow' }, h('label', { class: 'field' }, Messages.typeLabel(t)), inp);
    });
    const fileIn = h('input', { type: 'file', accept: 'application/json,.json', hidden: true, onchange: (e) => importJson(e.target.files[0]) });
    v.append(
      h('div', { class: 'card' }, h('h2', { style: 'margin-top:0' }, 'API keys'),
        field('Google Places key (place search only)', bind(h('input', { type: 'password', autocomplete: 'off', value: s.googleKey }), 'googleKey')),
        field('TomTom key (all travel times: Routing API)', bind(h('input', { type: 'password', autocomplete: 'off', value: s.tomtomKey }), 'tomtomKey')),
        h('div', { class: 'muted' }, 'Keys stay on this device (never in the code, never exported).')),
      notionSettingsCard(s, field),
      usageCard(s),
      travelCard(s, field),
      h('div', { class: 'card' }, h('h2', { style: 'margin-top:0' }, 'Driver'),
        field('Driver name (day log + summary)', bind(h('input', { value: s.driverName || 'Calvin', autocomplete: 'off' }), 'driverName', (x) => x.trim() || 'Calvin'))),
      historyCard(),
      h('div', { class: 'card' }, h('h2', { style: 'margin-top:0' }, 'Messages'),
        field('Default language', bind(h('select', null, [['ms', 'Bahasa Malaysia'], ['en', 'English']].map(([val, lab]) => h('option', { value: val, selected: s.defaultLang === val }, lab))), 'defaultLang')),
        field('ETA padding (minutes)', bind(h('input', { type: 'number', inputmode: 'numeric', min: '0', value: String(s.etaPaddingMin) }), 'etaPaddingMin', (x) => Number(x) || 0)),
        tplHelp, tpl('ms', 'Template — Bahasa Malaysia'), tpl('en', 'Template — English')),
      h('div', { class: 'card' }, h('h2', { style: 'margin-top:0' }, 'Default dwell (minutes) for new places'), h('div', { class: 'row' }, dd)),
      h('div', { class: 'card' }, h('h2', { style: 'margin-top:0' }, 'Navigation'),
        field('Per-stop navigation button', bind(h('select', null, [['waze', 'Waze'], ['google', 'Google Maps'], ['both', 'Both']].map(([val, lab]) => h('option', { value: val, selected: s.nav === val }, lab))), 'nav'))),
      h('div', { class: 'card', id: 'reachedCard' }, h('h2', { style: 'margin-top:0' }, 'Reached'),
        h('label', { class: 'check-row' },
          h('input', { type: 'checkbox', id: 'autoReach', checked: s.autoReach !== false, style: 'width:auto;min-height:0', onchange: (e) => { s.autoReach = e.target.checked; saveSettings(); } }),
          " Mark Reached automatically when I'm within " + Reached.radiusOf(s.autoReachM) + ' m and stopped' + (Native.inShell ? '' : ' (app open)')),
        field('Auto-Reached distance (m)', h('input', { type: 'number', id: 'autoReachM', inputmode: 'numeric', min: String(Reached.RADIUS_MIN), max: String(Reached.RADIUS_MAX), step: '1', value: String(Reached.radiusOf(s.autoReachM)),
          onchange: (e) => { const n = Number(e.target.value); if (Number.isInteger(n) && n >= Reached.RADIUS_MIN && n <= Reached.RADIUS_MAX) { s.autoReachM = n; saveSettings(); } else toast('Auto-Reached distance: a whole number from ' + Reached.RADIUS_MIN + ' to ' + Reached.RADIUS_MAX); render(); } })),
        bgRow(),
        h('label', { class: 'check-row' },
          h('input', { type: 'checkbox', id: 'keepScreenOn', checked: s.keepScreenOn !== false, style: 'width:auto;min-height:0', onchange: (e) => { s.keepScreenOn = e.target.checked; saveSettings(); wake.sync({ retry: true }).then(paintWake); } }),
          ' Keep screen on while a day is running'),
        h('div', { class: 'muted', id: 'wakeState' }, wakeText())),
      lunchSettingsCard(s, field),
      fuelSettingsCard(s, field),
      proofSettingsCard(s),
      h('div', { class: 'card' }, h('h2', { style: 'margin-top:0' }, 'Data'),
        h('div', { class: 'row' }, h('button', { class: 'grow', onclick: exportJson }, 'Export JSON'), h('button', { class: 'grow', onclick: () => fileIn.click() }, 'Import JSON'), fileIn)),
      h('div', { class: 'muted', id: 'lastPlan', style: 'text-align:center;font-size:12px' }, lastPlanText()),
      h('div', { class: 'muted', style: 'text-align:center' }, 'L-Tech Waypoint v' + APP_VERSION + ' · build ' + BUILD_STAMP),
      ...(Native.inShell ? [] : [h('div', { class: 'muted', id: 'swBuild', style: 'text-align:center;font-size:12px' }, 'Service worker: checking…')])); // append() writes a bare null as the word "null"
    if (!Native.inShell) describeServiceWorker().then((t) => { const el = document.getElementById('swBuild'); if (el) el.textContent = t; });
  }

  // Settings -> Usage: TomTom Routing (and Matrix, only when used) and Google Places, today and this month, each with a thin bar.
  function usageCard(s) {
    const L = Budget.usageLines(s.usage, Date.now(), ttAllowance());
    const bar = (id, pct) => h('div', { class: 'usage-bar', id }, h('div', { class: 'usage-fill' + (pct >= 90 ? ' high' : ''), style: 'width:' + pct.toFixed(1) + '%' }));
    const allow = h('input', { type: 'number', id: 'ttAllowance', inputmode: 'numeric', min: '1', value: String(ttAllowance()) });
    allow.addEventListener('change', () => { s.ttAllowance = Budget.allowanceOf(allow.value); allow.value = String(s.ttAllowance); saveSettings(); render(); });
    return h('div', { class: 'card', id: 'usageCard' }, h('h2', { style: 'margin-top:0' }, 'Usage'),
      h('div', { class: 'usage-line', id: 'usageRouting' }, L.routing), bar('usageRoutingBar', L.routingPct),
      h('div', { class: 'usage-line', id: 'usagePlaces' }, L.places), bar('usagePlacesBar', L.placesPct),
      L.matrix ? h('div', { class: 'usage-line', id: 'usageMatrix' }, L.matrix) : null,
      h('label', { class: 'field' }, 'TomTom Routing allowance per month'), allow,
      h('div', { class: 'muted' }, 'Counted on this device only. TomTom\'s free allowance is per month and per API.'));
  }
  // Settings -> Travel times: the TomTom service, the after-stop look-ahead, the learned travel times (+ Forget, in-page confirm)
  let forgetTimesAsk = false;
  function travelCard(s, field) {
    const sel = (id, key, opts, def) => {
      const el = h('select', { id }, opts.map(([val, lab]) => h('option', { value: val, selected: (s[key] || def) === val }, lab)));
      el.addEventListener('change', () => { s[key] = el.value; saveSettings(); });
      return el;
    };
    const n = TT.pairCount(S.mem);
    const forget = forgetTimesAsk
      ? h('div', { class: 'row', id: 'forgetTimesConfirm', style: 'margin-top:8px' }, h('span', { class: 'grow' }, 'Forget ' + n + ' learned pairs?'),
        h('button', { class: 'small', id: 'forgetTimesNo', onclick: () => { forgetTimesAsk = false; render(); } }, 'Cancel'),
        h('button', { class: 'small danger', id: 'forgetTimesYes', onclick: async () => { S.mem = TT.emptyMemory(); await saveMemory(); forgetTimesAsk = false; toast('Learned travel times forgotten'); render(); } }, 'Forget'))
      : h('button', { class: 'small', id: 'forgetTimes', disabled: !n, onclick: () => { forgetTimesAsk = true; render(); } }, 'Forget');
    return h('div', { class: 'card', id: 'travelCard' }, h('h2', { style: 'margin-top:0' }, 'Travel times'),
      field('TomTom service', sel('ttServiceSel', 'ttService', [['routing', 'Routing (default)'], ['matrix', 'Matrix']], 'routing')),
      field('After each stop, look for a faster order', sel('afterStopSel', 'afterStop', [['auto', 'Switch automatically'], ['ask', 'Ask me'], ['off', 'Off']], 'auto')),
      h('div', { class: 'row', style: 'margin-top:10px;align-items:center' }, h('span', { class: 'grow', id: 'learnedCount' }, 'Learned travel times: ' + n + ' pair' + (n === 1 ? '' : 's')), forgetTimesAsk ? null : forget),
      forgetTimesAsk ? forget : null,
      h('div', { class: 'muted', id: 'learnedLine' }, TT.learnedLine(S.mem, Date.now())));
  }

  // Settings -> Lunch break (the driver's own break; a customer's lunch is the place's closed window). Device-stored, in Export / Import.
  function lunchSettingsCard(s, field) {
    const changed = () => { saveSettings(); if (S.plan && retimeNow()) savePlan(); };
    const cfg = LunchBreak.settingsOf(s);
    return h('div', { class: 'card', id: 'lunchCard' }, h('h2', { style: 'margin-top:0' }, 'Lunch break'),
      h('label', { class: 'check-row' },
        h('input', { type: 'checkbox', id: 'lunchOn', checked: cfg.on, style: 'width:auto;min-height:0', onchange: (e) => { s.lunchBreakOn = e.target.checked; changed(); } }),
        ' Plan a lunch break'),
      h('div', { class: 'row' },
        h('div', { class: 'grow' }, field('Available from', h('input', { type: 'time', id: 'lunchFrom', value: cfg.from, onchange: (e) => { if (/^\d{1,2}:\d{2}$/.test(e.target.value)) { s.lunchBreakFrom = e.target.value; changed(); } } }))),
        h('div', { class: 'grow' }, field('Length (minutes)', h('input', { type: 'number', id: 'lunchLen', inputmode: 'numeric', min: '5', max: '240', value: String(cfg.lenMin), onchange: (e) => { const n = Math.round(Number(e.target.value)); if (n > 0) { s.lunchBreakMin = n; changed(); } } })))));
  }

  // Native app, Settings -> Reached: "Background location: on" + Turn off / "Background location: off" + Turn on. on = Waypoint's own
  // setting AND the phone's permission. Turn off clears Waypoint's setting only (tracking stops at once). Turn on: straight back on
  // while the phone's permission is still granted, else the location sheet. The real permission is read each time Settings opens.
  function paintNativeLines() {
    const line = document.getElementById('bgLine'), btn = document.getElementById('bgBtn');
    if (line && btn) { const on = Native.bg.on(); line.textContent = 'Background location: ' + (on ? 'on' : 'off'); btn.textContent = on ? 'Turn off' : 'Turn on'; }
    const nl = document.getElementById('notifyLine'), nb = document.getElementById('notifyTest');
    if (nl && nb) { const st = Notify.state(); nl.textContent = Notify.stateText(st); nb.disabled = st === 'denied' || st === 'unsupported'; }
  }
  function bgRow() {
    if (!Native.inShell) return null;
    const on = Native.bg.on();
    const btn = h('button', { class: 'small', id: 'bgBtn', type: 'button', onclick: () => {
      if (Native.bg.on()) Native.bg.setOn(false);
      else if (Native.loc.state() === 'granted') Native.bg.setOn(true);
      else { openBgSheet(() => { paintNativeLines(); syncWatch(); }); return; }
      paintNativeLines(); syncWatch();
    } }, on ? 'Turn off' : 'Turn on');
    Native.refresh().then(paintNativeLines, () => {});
    return h('div', { class: 'row bg-row', style: 'align-items:center;gap:8px;margin-top:8px' }, h('span', { id: 'bgLine' }, 'Background location: ' + (on ? 'on' : 'off')), btn);
  }
  // The app's own two sheets ahead of Android's prompts. Each is shown by itself once, at the first open of the native app (never on
  // a running day); the location sheet also opens from Settings -> Turn on while the phone's permission is not granted.
  function nativeSheet(o, after) {
    const sh = openSheet(o.title, null, { stay: true });
    sh.sheet.id = o.id;
    const done = () => { Native.setFlag(o.flag, true); sh.close(); if (after) after(); };
    const go = h('button', { class: 'primary', 'data-act': 'turn-on', type: 'button', onclick: () => { go.disabled = true; Promise.resolve(o.ask()).then(done, done); } }, 'Turn on');
    sh.body.append(h('p', { class: 'native-body' }, o.body), h('p', { class: 'muted native-hint' }, o.hint),
      h('div', { class: 'sticky-actions' }, h('button', { 'data-act': 'not-now', type: 'button', onclick: done }, 'Not now'), go));
  }
  function openBgSheet(after) {
    nativeSheet({ id: 'bgSheet', flag: 'locAsked', title: 'Mark Reached in the background',
      body: 'Waypoint reads your location while a day is running, even when you are in another app or the phone is locked, so it can mark Reached when you arrive at a stop. It does this only from your first navigation tap until End day. Swiping Waypoint away from recent apps stops it until you open it again.',
      hint: 'Next, choose "While using the app".',
      ask: () => Native.loc.request().then((st) => { Native.bg.setOn(st === 'granted'); }) }, after);
  }
  function openNoteSheet(after) {
    nativeSheet({ id: 'noteSheet', flag: 'noteAsked', title: 'Notify you at each stop',
      body: 'Waypoint posts a notification when it marks Reached. One tap on it opens that stop.',
      hint: 'Next, choose "Allow".',
      ask: () => window.Notification.requestPermission() }, after);
  }
  function nativeIntro() {
    if (!Native.inShell || todayRunning() || document.querySelector('.backdrop')) return;
    const tail = () => { paintNativeLines(); syncWatch(); };
    const notes = () => { if (!Native.flag('noteAsked') && Notify.state() === 'default') openNoteSheet(tail); else tail(); };
    if (!Native.flag('locAsked')) openBgSheet(notes); else notes();
  }
  // The native app registers no service worker: notifications go through native.js's stand-in registration, a tap on one comes back
  // here, and updates come from the update list on the Pages site (downloaded now, used at the next open when no day is running).
  function startNative() {
    Notify.setRegistration(Native.registration);
    Native.ready(); // the app has drawn: this build is good
    Native.init({
      onTap: (x) => { if (x.kind === 'step2') proofsLoaded.then(() => openStep2(x.stopId)).catch(() => {}); else if (x.kind === 'reached') openStopCard(x.stopId); },
      onPerm: () => { paintNativeLines(); syncWatch(); },
    }).then(() => {
      proofsLoaded.then(() => Notify.clearSent(Native.registration, (stopId) => !restPending(stopId))).catch(() => {});
      startPush(); // relay 1B-2 (a no-op with an APK older than 1B-2)
      paintNativeLines();
      syncWatch(); // a running day reopened: the watcher starts again (the app is on screen)
      nativeIntro();
      updAt = Date.now();
      Native.update.check(BUILD_STAMP);
    });
  }
  // Back in the foreground (the app is rarely closed): a build already downloaded is swapped in now when no day is running and
  // nothing is open or busy (the page reloads into it), else it waits; otherwise the update list is read again, at most once in 30 min.
  let updAt = 0;
  function nativeUpdateTick() {
    if (!Native.inShell) return;
    if (Native.flag('pending')) { if (!todayRunning() && !S.busy && !document.querySelector('.backdrop')) Native.update.applyPending(true); return; }
    if (Date.now() - updAt < 30 * 60000) return;
    updAt = Date.now();
    Native.update.check(BUILD_STAMP);
  }

  // Which build is the service worker running? (compare with the build above; they match once an update has applied)
  async function describeServiceWorker() {
    if (!('serviceWorker' in navigator)) return 'Service worker: not supported here';
    const ctl = navigator.serviceWorker.controller;
    if (!ctl) return 'Service worker: not active (offline cache off)';
    try {
      const build = await new Promise((resolve, reject) => {
        const ch = new MessageChannel();
        const t = setTimeout(() => reject(new Error('timeout')), 1500);
        ch.port1.onmessage = (e) => { clearTimeout(t); resolve(e.data); };
        ctl.postMessage('build', [ch.port2]);
      });
      return 'Service worker: build ' + build + (build === BUILD_STAMP ? '' : ' (update pending)');
    } catch (e) { return 'Service worker: active'; }
  }

  async function exportJson() {
    const settings = Object.assign({}, S.settings); delete settings.googleKey; delete settings.tomtomKey; delete settings.relayKey; delete settings.relayAddress;
    let proofs = [];
    try { proofs = (await Proof.listProofs()).filter((p) => p.state !== 'draft'); } catch (e) { proofs = []; } // the records only: photos stay on the phone
    const data = Object.assign({ app: 'waypoint', version: APP_VERSION, exportedAt: new Date().toISOString(), dwellMigrated: true, pinMigrated: true, learnedCleared: true, places: Object.values(S.places), jobs: S.jobs, settings, fuelStations: S.fuelStations, travelTimes: S.mem },
      OnBoard.exportLoose(S.loose), // looseItems: the items still with you
      DL.exportPayload(S.days, S.jobs, S.places), // + dayLog (records) and dayHistory (per-day totals); keys never included
      { proofs, fuelLastSearch: S.fuelLastSearch || null, // the last fuel search's stage counts (found, after filter, after merge, shortlisted, timed)
        scanTimes: S.scanTimes || [], // road note 85: the last 50 straightenings (ms per step, GPU or not)
        proofTimes: S.proofTimes || [] }); // block AG: the last 30 proof sheets' waits (camera, shutter, corners, preparation, Save, send)
    data.notionRecords = (S.notion && S.notion.records) || []; // From Notion: each card, the guess, his picks and Accept / Decline (last 200)
    data.notionWords = (S.notion && S.notion.aliases) || {}; // the words he picked a place for (a reinstall keeps them)
    data.notionWrites = S.nw || Notion.emptyWrites(); // slice 2: each row written back (what it expects next) + the last 200 results
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), name = 'waypoint-' + new Date().toISOString().slice(0, 10) + '.json';
    if (Native.inShell) { nativeSave(blob, name, true); return; } // the native app: into the phone's Download folder
    const a = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click(); a.remove();
  }
  async function importJson(file) {
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (data.app !== 'waypoint' || !Array.isArray(data.places) || !Array.isArray(data.jobs)) throw new Error('Not a Waypoint export.');
      const dl = DL.importPayload(data); // older exports have no day log: the current one is kept
      if (!confirm('Replace current places and jobs with ' + data.places.length + ' places and ' + data.jobs.length + ' jobs' + (dl.present ? ' and ' + dl.records.length + ' day record(s)' : '') + ' from this file?')) return;
      nwReady = false; // no write is planned while the imported jobs go in (the baseline below comes first)
      await WPStore.clear('places'); await WPStore.clear('jobs');
      S.places = {}; S.jobs = [];
      for (const p of data.places) { normalizeWindows(p); await savePlace(p); }
      await WPStore.remove('plan', 'current');
      let firstSeen = false; // First stop: true only (older exports have no field = off), one entry at most
      for (const j of data.jobs) {
        if (j && j.firstStop === true && !firstSeen && j.status !== 'done') firstSeen = true; else if (j) delete j.firstStop;
        if (j) { const a = JobEdit.afterOf(j); if (a.length) j.afterPlaces = a; else delete j.afterPlaces; } // After: older exports have none = none
        if (j && (!j.afterPlaces || j.afterWhich !== 'deliver')) delete j.afterWhich; // Collect / Deliver: kept only as 'deliver'
        if (j && (j.timeWhich !== 'collect' || !JobEdit.timeWhichFits(j))) delete j.timeWhich; // the time window's Collect: kept only as 'collect'
        S.jobs.push(j); await saveJob(j);
      }
      if (dl.present) {
        await WPStore.clear('daylogs'); S.days = {};
        for (const d of dl.records) { S.days[d.date] = d; await WPStore.set('daylogs', d.date, d); }
      }
      if (data.settings) {
        const keep = { googleKey: S.settings.googleKey, tomtomKey: S.settings.tomtomKey, relayAddress: S.settings.relayAddress, relayKey: S.settings.relayKey };
        if (!data.settings.usage) keep.usage = S.settings.usage; // older exports have no counters: the device's are kept
        S.settings = Object.assign(defaultSettings(), data.settings, keep);
        delete S.settings.tomtomUsage;
        S.settings.templates = Messages.migrateTemplates(Object.assign({}, Messages.DEFAULT_TEMPLATES, S.settings.templates || {})).templates;
        await saveSettings();
      }
      if (data.travelTimes && typeof data.travelTimes === 'object') { // older exports have none: the learned times are kept
        S.mem = TT.normaliseMemory(data.travelTimes);
        if (!data.learnedCleared) S.mem = TT.clearSamples(S.mem); // an export from before the one-time clear may hold live figures
        await saveMemory();
      }
      if (Array.isArray(data.fuelStations)) { // older exports have none: the current memory is kept
        S.fuelStations = data.fuelStations.filter((x) => x && x.placeId != null && x.lat != null && x.lng != null);
        fuelRun = null; S.fuelSearched = []; saveSearched(); // the imported memory decides; Google is asked again where needed
        await saveStations();
      }
      if (data.notionWords && typeof data.notionWords === 'object') { // older exports have none: the device's words are kept
        const words = {};
        Object.keys(data.notionWords).forEach((k) => { const ids = (Array.isArray(data.notionWords[k]) ? data.notionWords[k] : []).filter((id) => S.places[id]); if (ids.length) words[k] = ids; });
        S.notion = Object.assign(Notion.normaliseState(S.notion), { aliases: words });
      }
      if (Array.isArray(data.notionRecords)) S.notion = Object.assign(Notion.normaliseState(S.notion), { records: data.notionRecords.slice(-Notion.RECORDS_MAX) });
      await saveNotion();
      if (data.notionWrites && typeof data.notionWrites === 'object') { S.nw = Notion.normaliseWrites(data.notionWrites); await saveNW(); } // older exports have none: the device's are kept
      const lo = OnBoard.importLoose(data); // older exports have no looseItems: the current ones are kept
      if (lo.present) {
        await WPStore.clear('loose'); S.loose = [];
        for (const it of lo.items) { S.loose.push(it); await WPStore.set('loose', it.id, it); }
      }
      // an export with no write record (an older build's): what its jobs already reached is never written, as at the first open
      try { if (!(data.notionWrites && typeof data.notionWrites === 'object')) { S.nw = Notion.baseline(S.nw, S.jobs, nwCtx(), Date.now()); await saveNW(); } } catch (e) { /* never in the way */ }
      nwReady = true; nwSoon();
      S.plan = null;
      const mig = data.dwellMigrated === true ? null : await runDwellMigration(true); // data that predates the flag gets the same migration
      if (data.pinMigrated !== true) await runPinMigration(true); // ... and so does data that predates pinned places
      toast(mig && mig.changed ? 'Imported. ' + dwellToastText(mig) : 'Imported.');
      render();
    } catch (e) { nwReady = true; toast('Import failed: ' + e.message); }
  }

  // ---------- shell ----------
  function render() {
    const v = document.getElementById('view');
    const scroll = window.scrollY;
    v.replaceChildren();
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === S.tab));
    if (S.tab === 'plan') renderPlan(v);
    else if (S.tab === 'route') renderRoute(v);
    else if (S.tab === 'places') renderPlaces(v);
    else renderSettings(v);
    window.scrollTo(0, scroll);
    syncWatch(); // the GPS watch follows the state (plan, pending stops, day closed) after every change
    wake.sync().then(paintWake); // the screen lock too (End day / no day running releases it)
  }

  document.getElementById('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    openTab(b.dataset.tab);
  });

  // Back in the foreground: re-time what is left from the last done stop (or the start) at the current time.
  // Hidden: the GPS watch stops. Visible: the watch starts again and one fresh fix is requested (auto-reach on it).
  // the signal is back: a plan made while TomTom was out is re-timed at once (the throttled 'visible' trigger: one request at most)
  window.addEventListener('online', () => { if (S.plan && ttOut()) refreshFromLocation({ trigger: 'visible' }); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') { stopWatch(); return; }
    quietTaps(); // back from WhatsApp / the share sheet: no Dropped off from a stray tap while the page settles
    W.blocked = false; // a watch stopped by an error is retried now
    wake.sync({ retry: true }).then(paintWake); // the browser dropped the screen lock when the page was hidden: ask again (day running only)
    step2Check(); // step 1 of a two-step send went: step 2 of 2 is offered (a sheet; the share still needs his tap)
    nativeUpdateTick(); // native app: a newer build, when no day is running
    notionTick('front'); // From Notion: back in front (a tap on the push included): ask the relay
    if (!S.plan) return;
    lunchTick();
    if (retimeNow()) { savePlan(); if (S.tab === 'route') render(); }
    syncWatch();
    freshFixNow(); // back in the foreground: one fresh fix -> auto-reach, then the live-origin path
  });

  // Service worker: register, look for updates on every launch and whenever the app comes back to the
  // foreground, and reload once when a NEW worker takes control (so the fresh code is what you see).
  function setupServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    const sw = navigator.serviceWorker;
    const hadController = !!sw.controller; // first install also fires controllerchange (clients.claim): nothing stale then
    let reloaded = false;
    const recentlyReloaded = () => { try { return Date.now() - Number(sessionStorage.getItem('wp-sw-reload') || 0) < 10000; } catch (e) { return false; } };
    function reloadOnce() {
      if (reloaded || recentlyReloaded()) return; // flag + sessionStorage stamp: never loop
      // don't wipe a sheet the user is typing in, or a plan that is being computed: wait until it is idle
      if (S.busy || document.querySelector('.backdrop')) { setTimeout(reloadOnce, 1500); return; }
      reloaded = true;
      try { sessionStorage.setItem('wp-sw-reload', String(Date.now())); } catch (e) { /* ignore */ }
      location.reload();
    }
    sw.addEventListener('controllerchange', () => { if (hadController) reloadOnce(); });
    // a tap on the "Send the rest" notification with the app open: sw.js focuses it and names the stop
    sw.addEventListener('message', (e) => { if (e.data && e.data.type === Notify.MSG_TYPE) openStep2(e.data.stopId); });
    sw.register('sw.js', { scope: './', updateViaCache: 'none' }).then((reg) => {
      Notify.setRegistration(reg);
      proofsLoaded.then(() => Notify.clearSent(reg, (stopId) => !restPending(stopId))).catch(() => {}); // on load: a rest already sent -> its notification goes
      const check = () => reg.update().catch(() => {});
      check(); // every launch
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    }).catch(() => {});
  }

  // Once a minute: re-render the Route tab (NO network call) so no time shown has slipped into the past; the 10-minute
  // live re-time (liveTick: Budget decides, one 1 x 1 request at most).
  function minuteTick() {
    if (S.plan) lunchTick(); // a lunch break whose length elapsed ends by itself
    if (S.tab === 'route' && S.plan && document.visibilityState === 'visible' && !document.querySelector('.backdrop')) render();
    liveTick();
  }
  setInterval(minuteTick, 60000);

  let proofsLoaded = Promise.resolve();
  // the app opened from the "Send the rest" notification: <scope>#step2=<stopId>; read once, then the hash is cleared
  const step2Hash = Notify.fromHash(location.hash);
  if (step2Hash) { try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* ignore */ } }
  load().then(async () => {
    if (Native.inShell && (await Native.update.applyPending(!todayRunning()))) return; // a newer build was waiting and no day is running: the page reloads into it
    if (S.plan) lunchTick();
    if (S.plan && retimeNow()) savePlan(); // restored plan: re-time from the last done stop (or start) at the current time
    if (S.tab === 'plan') openPlanTab(); // a running day restored on the Plan tab: the chips read "My location" / "Now"
    render();
    if (S.tab === 'route' && S.plan) refreshFromLocation({ trigger: 'visible' }); // launch = the page becoming visible
    watchLocationPermission();
    notionTick(true); setInterval(() => { if (document.visibilityState === 'visible') notionTick(); }, Notion.POLL_MS); // From Notion
    proofsLoaded = proofsOnLoad(); // SEND buttons, a draft proof's sheet, retention (once per load); never blocks
    if (Native.inShell) startNative(); else setupServiceWorker();
    proofsLoaded.then(() => { if (step2Hash) openStep2(step2Hash); }).catch(() => {}); // opened from the notification (#step2=<stopId>)
    scheduleScanModel(); // the scanner's page finder: one download per phone, 5 s after load, when idle and online
  }).catch((e) => banner('Startup failed: ' + e.message, 'error'));

  window.WaypointDebug = { S, bgWanted, todayRunning, doPlan, render, minuteTick, wake, banner, planBannerShow, markDone, markReached, skipStop, previewShowing, watchWanted, lockWanted, nwRun, nwPlan, importJson, get lastRouted() { return lastRouted; } };
})();

/* L-Tech Waypoint — daylog.js
 * End-of-day record + summary. Pure logic (no DOM, no network, no storage): the app owns I/O, this file owns the
 * data model and every number shown in the summary, so it can be unit tested and recomputed after an undo.
 *
 * One record per calendar date, keyed by the DEVICE'S LOCAL date of the activity (never UTC, never the date End day
 * is tapped). A plan run is keyed by the local date it departed (plan.ctx.dayKey); its DONE / ARRIVED taps belong to
 * that run's record even past midnight. Activity on a date whose record is closed is merged into it (totals recomputed).
 * Record:
 *   { schemaVersion, date, driverId, startedAt, endedAt, closed, planSnapshot, events[],
 *     jobsSnap{}, places{}, legs{}, routed, edits{}, decisions{}, carried[] }
 *   events: { t (ISO), type: plan|replan|done|undo|arrived_end|endday, jobId, stopId, lat, lng, accuracy, [kind, item, departAt, jobIds, of] }
 *   startedAt = depart time of the first plan; closedAt = when Close day was tapped (endedAt = same, kept for old records).
 *   Finished / Hours out come from the arrived_end event if there is one, else the LAST DONE event (edits.finishedAt beats both),
 *   never from closedAt. arrived_end {endPoint:{lat,lng,name}} also adds a final leg (last done stop -> end point) to km / drive time;
 *   it never closes the day. An undo with of:'arrived_end' cancels the latest one.
 *   done events also carry reachedAt (ms | null), reachedSource ('tap' | 'auto' | null) and dwellMin (the planned dwell):
 *   summarise().visits lists them per done stop; reached.js turns that into the driving / on-site split.
 *   edits.startedAt / edits.finishedAt = user overrides (ISO) of Started / Finished.
 *   legs  = per-leg metres/seconds already held from routing responses: "lat,lng>lat,lng" -> {m, s}
 *   routed = (older records) the legs filled at End Day for one sequence: {key, legs:[{m,s}], at}; read per pair (leg i =
 *            point i -> point i + 1 of its key), so a longer sequence later the same date still uses them. New fills go to legs{}.
 * Exports via module.exports (node) or window.DayLog.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DayLog = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SCHEMA = 1;
  const KEEP_DAYS = 120;
  const REPAIR_VERSION = 3; // one-time history repair (see repairHistory / repair25Nov / runRepairOnce)
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  // The reason chips of a not-done job. A reason is only ever what the driver tapped (day.decisions[jobId].reason): nothing infers one.
  const REASONS = ['Place closed', 'Item not ready', 'Ran out of time', 'Customer postponed', 'Other'];
  const CANCELLED = 'cancelled'; // the CSV status of a job cancelled that day (Route: SKIP -> Cancel job; deleted on Plan while the day runs)
  // "receiver" / "proof" (proof of delivery, proof.js) are always the last two columns: the earlier ones keep their order
  const CSV_HEADER = ['date', 'driver', 'type', 'item', 'from', 'to', 'collected time', 'done time', 'status', 'reason', 'urgent', 'late', 'receiver', 'proof', 'notion'];
  const SUFFIX_RE = /[\s,]+(?:sdn\.?\s*bhd\.?|s\/b\.?|bhd\.?)\s*$/i; // same display rule as the app's dName()
  const pad2 = (n) => (n < 10 ? '0' : '') + n;
  const clean = (n) => { const s = String(n == null ? '' : n); const t = s.replace(SUFFIX_RE, '').trim(); return t || s; };

  // ---------- date / time (device local) ----------
  function klParts(ms) {
    const d = new Date(ms);
    return { y: d.getFullYear(), mo: d.getMonth(), d: d.getDate(), h: d.getHours(), mi: d.getMinutes() };
  }
  const dateKey = (ms) => { const p = klParts(ms); return p.y + '-' + pad2(p.mo + 1) + '-' + pad2(p.d); };
  function parseKey(key) { const a = String(key).split('-').map(Number); return { y: a[0], m: a[1], d: a[2] }; }
  const keyDays = (key) => { const p = parseKey(key); return Math.round(Date.UTC(p.y, p.m - 1, p.d) / 86400000); };
  function addDaysKey(key, n) {
    const d = new Date((keyDays(key) + n) * 86400000);
    return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
  }
  const fmtDate = (key) => { const p = parseKey(key); return pad2(p.d) + ' ' + MON[p.m - 1] + ' ' + p.y; };
  const fmtTime = (ms) => { const p = klParts(ms); return pad2(p.h) + ':' + pad2(p.mi); };
  function fmtDur(min) {
    if (min == null || !isFinite(min)) return '—';
    min = Math.round(min);
    const h = Math.floor(min / 60), m = min % 60;
    return h ? h + ' h ' + pad2(m) + ' min' : m + ' min';
  }
  const fmtKm = (km) => (km == null ? '—' : km.toFixed(1) + ' km');
  const dayStartMs = (key) => { const p = parseKey(key); return new Date(p.y, p.m - 1, p.d).getTime(); }; // local midnight
  function hmToMin(hm) {
    if (!hm || typeof hm !== 'string') return null;
    const p = hm.split(':').map(Number);
    return isNaN(p[0]) ? null : p[0] * 60 + (p[1] || 0);
  }
  const ms = (iso) => (iso == null ? null : Date.parse(iso));

  // ---------- record ----------
  function newDay(o) {
    return {
      schemaVersion: SCHEMA, date: o.date, driverId: o.driverId || 'Calvin', startedAt: null, endedAt: null, closedAt: null, closed: false,
      planSnapshot: null, events: [], jobsSnap: {}, places: {}, legs: {}, routed: null, edits: {}, decisions: {}, carried: [],
    };
  }

  function appendEvent(day, ev) {
    const e = Object.assign({ t: new Date().toISOString(), type: '', jobId: null, stopId: null, lat: null, lng: null, accuracy: null }, ev);
    day.events.push(e);
    day.timeSplitV = TIME_SPLIT_V; // recorded with the navigation-tap timing (days closed before it keep the old split)
    return e;
  }

  function snapJob(j) {
    return {
      id: j.id, kind: j.errandPlaceId ? 'errand' : 'delivery',
      pickups: (j.pickups || []).map((p) => ({ placeId: p.placeId, item: p.item || '', done: !!p.done })),
      deliveryPlaceId: j.deliveryPlaceId || null, errandPlaceId: j.errandPlaceId || null,
      inHandItem: j.inHandItem || '', urgent: !!j.urgent, arriveBefore: j.arriveBefore || null, notes: j.notes || '',
      ...(j.timeWhich === 'collect' ? { timeWhich: 'collect' } : {}), // road note 83: only a Collect window adds the key
    };
  }
  // Item 53: a DONE delivering what he has split job J (OnBoard.splitRest): the day's snapshot follows, so J lists only its collected
  // items (Delivered) and the rest job its own pickups (Not done, carried as any). -> J's snapshot before (for unsplitSnap)
  function splitSnap(day, jobId, rest) {
    if (!day || !rest) return null;
    const prev = day.jobsSnap[jobId] ? JSON.parse(JSON.stringify(day.jobsSnap[jobId])) : null;
    if (prev) {
      const left = (rest.pickups || []).map((q) => ({ placeId: q.placeId, item: q.item || '' }));
      const sn = JSON.parse(JSON.stringify(prev));
      sn.pickups = sn.pickups.filter((p) => { const k = left.findIndex((q) => q.placeId === p.placeId && q.item === (p.item || '')); if (k < 0) return true; left.splice(k, 1); return false; });
      day.jobsSnap[jobId] = sn;
    }
    day.jobsSnap[rest.id] = snapJob(rest);
    return prev;
  }
  // Undo of that DONE: J's snapshot as before, the rest job's gone
  function unsplitSnap(day, jobId, restId, prev) {
    if (!day) return;
    if (prev) day.jobsSnap[jobId] = prev;
    delete day.jobsSnap[restId];
  }
  // Items 72 / 73: a job edited while today's record is open (not closed) and already holding its snapshot gets a fresh snapshot, so
  // the summary and the CSV show the job as it is now (an errand turned into a job, a pickup moved off a place he deleted). What
  // stays from the old snapshot: each pickup's prior-collected flag (collected BEFORE today). A pickup of the edited job matches an
  // old one by place + item, then by place alone, then by item alone (each old pickup used once) and keeps its flag; a pickup with no
  // match is prior-collected only when the live job says done AND no pickup event of this job at that place is in today's record
  // (collected today = never prior). The job's places go into the day's place list. -> true when the snapshot was refreshed.
  function refreshSnap(day, job, places) {
    if (!day || day.closed || !job || !job.id || !day.jobsSnap || !day.jobsSnap[job.id]) return false;
    const old = day.jobsSnap[job.id];
    const sn = snapJob(job);
    const left = (old.pickups || []).map((p) => ({ placeId: p.placeId, item: p.item || '', done: !!p.done, used: false }));
    const take = (test) => { const o = left.find((x) => !x.used && test(x)); if (o) o.used = true; return o; };
    const todayAt = new Set(day.events.filter((e) => e.type === 'done' && !e.voided && e.kind === 'pickup' && e.jobId === job.id).map((e) => e.stopId));
    const matched = sn.pickups.map((p) => take((x) => x.placeId === p.placeId && x.item === p.item));
    sn.pickups.forEach((p, i) => { if (!matched[i]) matched[i] = take((x) => x.placeId === p.placeId); });
    sn.pickups.forEach((p, i) => { if (!matched[i] && p.item) matched[i] = take((x) => x.item === p.item); });
    sn.pickups.forEach((p, i) => { p.done = matched[i] ? matched[i].done : !!p.done && !todayAt.has(p.placeId); });
    day.jobsSnap[job.id] = sn;
    const ids = [sn.deliveryPlaceId, sn.errandPlaceId].concat(sn.pickups.map((p) => p.placeId)).filter(Boolean);
    ids.forEach((id) => snapPlace(day, places, id));
    return true;
  }
  function snapPlace(day, places, id) {
    const p = places && places[id];
    if (p) day.places[id] = { name: p.name, lat: p.lat, lng: p.lng };
  }

  // A PLAN or REPLAN happened. info: {nowIso, replan, start:{lat,lng}, departAtIso, jobs[], places{}, stopOrder[], plannedKm, plannedDriveMin}
  function recordPlan(day, info) {
    const first = !day.planSnapshot;
    (info.jobs || []).forEach((j) => { if (!day.jobsSnap[j.id]) day.jobsSnap[j.id] = snapJob(j); }); // first sight wins (prior-collected flags)
    const ids = new Set(info.stopOrder || []);
    (info.jobs || []).forEach((j) => {
      if (j.errandPlaceId) ids.add(j.errandPlaceId);
      if (j.deliveryPlaceId) ids.add(j.deliveryPlaceId);
      (j.pickups || []).forEach((p) => ids.add(p.placeId));
    });
    ids.forEach((id) => snapPlace(day, info.places, id));
    if (first) {
      day.planSnapshot = {
        t: info.nowIso, departAt: info.departAtIso || info.nowIso, start: info.start ? { lat: info.start.lat, lng: info.start.lng } : null,
        stopOrder: (info.stopOrder || []).slice(), jobCount: (info.jobs || []).length,
        plannedKm: info.plannedKm == null ? null : info.plannedKm, plannedDriveMin: info.plannedDriveMin == null ? null : info.plannedDriveMin,
      };
      day.startedAt = day.planSnapshot.departAt;
    }
    return appendEvent(day, {
      t: info.nowIso, type: first ? 'plan' : (info.replan ? 'replan' : 'plan'),
      departAt: info.departAtIso || info.nowIso, jobIds: (info.jobs || []).map((j) => j.id),
    });
  }

  // A replan that is not a fresh PLAN: "Avoid lunch" adopted, or the "No detour" re-solve. via = 'avoid-lunch' | 'no-detour'.
  function recordReplan(day, info) { // info: {nowIso, via}
    return appendEvent(day, { t: info.nowIso, type: 'replan', via: info.via || null });
  }

  // A DONE tap: one event per action at the stop, all sharing t (the fix, if any, is patched in later).
  // The stop's Reached state rides on every event of the tap, raw: reachedAt (ms | null), reachedSource ('tap' | 'auto' | null)
  // and the planned dwell in minutes (what daySplit estimates an arrival with).
  const reachedFields = (info) => ({
    reachedAt: info.reachedAt != null ? info.reachedAt : null, reachedSource: info.reachedAt != null ? (info.reachedSource || 'tap') : null,
    dwellMin: info.dwellMin != null ? info.dwellMin : null,
    navStartedAt: info.navStartedAt != null ? info.navStartedAt : null, // first tap on the stop's navigation button (ms)
  });
  // 3 = every navigation tap is a day event (type 'nav') and the time split is the day's timeline (Reached.dayTimeline);
  // 2 = the previous format (one navStartedAt per done stop), converted into nav events when read; none = before any split.
  const TIME_SPLIT_V = 3;
  // A tap on a stop's own navigation button (WAZE / MAPS) or on the end point's (end: true). Every tap is recorded, not only the
  // first per stop; the whole-route "Open in Google Maps" button records nothing. info: {nowIso, at (ms), stopId, end?, lat?, lng?}
  // lat / lng = the latest GPS fix when it was fresh at the tap (the app decides), else null ("no position").
  function recordNav(day, info) {
    const pos = info.lat != null && info.lng != null && isFinite(info.lat) && isFinite(info.lng);
    return appendEvent(day, { t: info.nowIso, type: 'nav', stopId: info.end ? null : info.stopId, end: !!info.end, at: info.at != null ? info.at : Date.parse(info.nowIso),
      lat: pos ? Number(info.lat) : null, lng: pos ? Number(info.lng) : null });
  }

  // ---------- the day start from the navigation tap he drove away from ----------
  // Days from 28 Nov 2026 on (and the 27 Nov record once repaired: day.navStart === 1): the day start is the earliest navigation
  // tap, except that a later tap REPLACES the current one when (a) the two positions are within 200 m, (b) the straight-line speed
  // between them is under 3 km/h and the taps are 60 minutes or more apart, or (c) either tap has no position. It locks at the
  // first REACHED or DONE of the day; with no tap before that, the day start is that REACHED / DONE. PLAN never sets it. A Started
  // time edited by hand always wins (summarise). Days before 27 Nov keep the first plan's depart time, exactly as stored.
  const NAV_RULE_FROM = '2026-11-28';
  const NAV_SAME_M = 200, NAV_SLOW_KMH = 3, NAV_SLOW_GAP_MS = 60 * 60000;
  const navRuleOn = (day) => !!day && (day.navStart === 1 || String(day.date || '') >= NAV_RULE_FROM);
  function distM(a, b) { // haversine, metres
    const R = 6371000, rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
  }
  const hasPos = (t) => !!t && t.lat != null && t.lng != null && isFinite(t.lat) && isFinite(t.lng);
  // Does the later tap b replace the earlier tap a? ({at (ms), lat, lng}; lat / lng null = no position)
  function navReplaces(a, b) {
    if (!hasPos(a) || !hasPos(b)) return true;
    const d = distM(a, b);
    if (d <= NAV_SAME_M) return true;
    const dt = b.at - a.at;
    return dt >= NAV_SLOW_GAP_MS && (d / 1000) / (dt / 3600000) < NAV_SLOW_KMH;
  }
  // The tap he drove away from among taps (any order; only those at or before lockMs count when lockMs is finite) -> tap | null
  function navCandidate(taps, lockMs) {
    const lim = lockMs != null && isFinite(lockMs) ? lockMs : Infinity;
    const list = (taps || []).filter((t) => t && t.at != null && isFinite(t.at) && t.at <= lim).map((t, i) => ({ t, i })).sort((a, b) => a.t.at - b.t.at || a.i - b.i).map((x) => x.t);
    let cand = null;
    list.forEach((t) => { if (!cand || navReplaces(cand, t)) cand = t; });
    return cand;
  }
  // The day's first REACHED or DONE (ms) from its record (extraLockMs: a stop reached now, not done yet, on the live plan) -> ms | null
  function firstReachOrDone(day, extraLockMs) {
    let best = Infinity;
    doneGroups(day).forEach((g) => {
      if (isFinite(g.tMs)) best = Math.min(best, g.tMs);
      const r = g.events[0] && g.events[0].reachedAt;
      if (r != null && isFinite(r)) best = Math.min(best, r);
    });
    skipsOf(day).forEach((s) => { if (s.reachedAt != null && isFinite(s.reachedAt)) best = Math.min(best, s.reachedAt); });
    if (extraLockMs != null && isFinite(extraLockMs)) best = Math.min(best, extraLockMs);
    return isFinite(best) ? best : null;
  }
  const navTapsOf = (day) => (day.events || []).filter((e) => e.type === 'nav').map((e) => ({ at: e.at != null ? e.at : ms(e.t), lat: e.lat != null ? e.lat : null, lng: e.lng != null ? e.lng : null, stopId: e.end ? null : e.stopId, end: !!e.end }));
  // -> {startMs | null, locked, candidate: tap | null, lockMs | null}
  function navStart(day, extraLockMs) {
    const lockMs = firstReachOrDone(day, extraLockMs);
    const cand = navCandidate(navTapsOf(day), lockMs);
    return { startMs: cand ? cand.at : lockMs, locked: lockMs != null, candidate: cand, lockMs };
  }
  // The Route header: departed once the day start is locked, or once a candidate tap with a position exists and a live fix
  // (fix = {lat, lng} | null) is more than 200 m from it. -> {departed, startMs}
  function departState(day, fix, extraLockMs) {
    if (!day) return { departed: false, startMs: null };
    const ns = navStart(day, extraLockMs);
    const edited = ms(day.edits && day.edits.startedAt);
    if (edited != null && !isNaN(edited)) return { departed: true, startMs: edited };
    if (ns.locked) return { departed: true, startMs: ns.startMs };
    const c = ns.candidate;
    if (c && hasPos(c) && hasPos(fix) && distM(c, fix) > NAV_SAME_M) return { departed: true, startMs: c.at };
    return { departed: false, startMs: null };
  }
  // A stop skipped after it had been reached is a departure for the timeline (a skip without Reached changes nothing, so the
  // app only logs the former). info: {nowIso, stopId, name, reachedAt, places{}}
  // the day's skips of stops that had been reached, still standing (an Undo skip cancels the latest of that stop)
  function skipsOf(day) {
    const skips = [];
    (day.events || []).forEach((e) => {
      if (e.type === 'skip') skips.push({ stopId: e.stopId, name: e.name || '', at: ms(e.t), reachedAt: e.reachedAt != null ? e.reachedAt : null });
      else if (e.type === 'undo' && e.of === 'skip') { for (let i = skips.length - 1; i >= 0; i--) if (skips[i].stopId === e.skipStopId) { skips.splice(i, 1); break; } }
    });
    return skips;
  }
  function recordSkip(day, info) {
    snapPlace(day, info.places, info.stopId);
    return appendEvent(day, { t: info.nowIso, type: 'skip', stopId: info.stopId, name: info.name || '', reachedAt: info.reachedAt != null ? info.reachedAt : null });
  }
  function recordUndoSkip(day, info) { return appendEvent(day, { t: info.nowIso, type: 'undo', of: 'skip', skipStopId: info.stopId }); }
  // A loose item (collected by a collect-only job) dropped off, and its Undo. They carry no timing, so the day's time-split mark is left alone.
  // info: {nowIso, looseId, item, place?}
  function recordDropoff(day, info) {
    const e = { t: info.nowIso, type: 'dropoff', jobId: null, stopId: null, lat: null, lng: null, accuracy: null, looseId: info.looseId, item: info.item || '', place: String(info.place || '').trim() || 'place not recorded' }; // never a blank place
    day.events.push(e);
    return e;
  }
  // A job cancelled mid-day (Route card: SKIP -> Cancel job) and its Undo. info: {nowIso, jobId, item, place}. A cancelled job is out of
  // the day's rows (never Not done, never carried to tomorrow) and listed under "Cancelled" (item and place).
  // info.via: 'route' (default) | 'plan-delete' (the job was deleted on the Plan tab while the day was running) | 'repair'.
  function recordCancel(day, info) {
    const e = { t: info.nowIso, type: 'cancel', jobId: info.jobId, stopId: null, lat: null, lng: null, accuracy: null, item: info.item || '', place: info.place || '' };
    if (info.via && info.via !== 'route') e.via = info.via;
    day.events.push(e);
    return e;
  }
  function recordUndoCancel(day, info) {
    const e = { t: info.nowIso, type: 'undo', of: 'cancel', jobId: info.jobId, stopId: null, lat: null, lng: null, accuracy: null };
    day.events.push(e);
    return e;
  }
  // the day's cancels still standing (an Undo removes the latest cancel of that job)
  function cancelsOf(day) {
    const out = [];
    (day.events || []).forEach((e) => {
      if (e.type === 'cancel') out.push({ jobId: e.jobId, item: e.item || '', place: e.place || '', t: ms(e.t), via: e.via || 'route' });
      else if (e.type === 'undo' && e.of === 'cancel') { for (let i = out.length - 1; i >= 0; i--) if (out[i].jobId === e.jobId) { out.splice(i, 1); break; } }
    });
    return out;
  }
  // "Took back an item" (the customer did not accept it at a delivery marked done): one event per item, {t, jobId, item, place}
  // (+ looseId, the take-back item it made). Its Undo, and the Undo of that delivery's DONE, remove the event itself.
  function recordTakeBack(day, info) {
    const e = { t: info.nowIso, type: 'takeback', jobId: info.jobId, stopId: null, lat: null, lng: null, accuracy: null, item: info.item || '', place: info.place || '', looseId: info.looseId || null };
    day.events.push(e);
    return e;
  }
  function removeTakeBack(day, looseId) { day.events = (day.events || []).filter((e) => !(e.type === 'takeback' && e.looseId === looseId)); }
  function removeTakeBacksOf(day, jobIds) { const ids = new Set(jobIds || []); day.events = (day.events || []).filter((e) => !(e.type === 'takeback' && ids.has(e.jobId))); }
  const takeBacksOf = (day) => (day.events || []).filter((e) => e.type === 'takeback').map((e) => ({ jobId: e.jobId, item: e.item || '', place: e.place || '', t: ms(e.t), looseId: e.looseId || null }));
  function recordUndoDropoff(day, info) {
    const e = { t: info.nowIso, type: 'undo', of: 'dropoff', jobId: null, stopId: null, lat: null, lng: null, accuracy: null, looseId: info.looseId };
    day.events.push(e);
    return e;
  }
  // The driver's lunch break (Route tab bar): the real interval, on the day record. An assumed break never started is not logged.
  function recordBreakStart(day, info) { day.breakStartedAt = info.nowIso; day.breakEndedAt = null; day.timeSplitV = TIME_SPLIT_V; }
  function recordBreakEnd(day, info) { if (day.breakStartedAt) day.breakEndedAt = info.nowIso; }
  // A pickup's event also carries collectedAt (the time the item was collected: the CSV "collected time"); older records have none.
  // A delivery completed with a proof of delivery carries proofId + the proof's summary {id, photos, itemPhotos, doPhotos, noPhotoReason, receiver}
  // (info.proof; info.proofJobIds = the deliveries it covers, all of them when absent). The photos stay in IndexedDB (proof.js).
  // Item 69 (8 Dec 2026): a collection proof (info.proofKind 'collect') goes on the pickups it covers as collectProofId + collectProof
  // (the same summary), never as proof: nothing that reads a delivery's proof sees it. Without proofKind a proof is a delivery proof.
  function recordDone(day, info) { // info: {nowIso, stopId, actions:[{jobId,kind,item}], places{}, reachedAt?, reachedSource?, dwellMin?, proof?, proofJobIds?, proofKind?}
    snapPlace(day, info.places, info.stopId);
    const pj = info.proofJobIds && info.proofJobIds.length ? info.proofJobIds : null;
    const coll = info.proofKind === 'collect';
    const covers = (a) => !!info.proof && (!pj || pj.indexOf(a.jobId) >= 0);
    const proofOf = (a) => (!covers(a) ? {} : coll ? (a.kind === 'pickup' ? { collectProofId: info.proof.id, collectProof: Object.assign({}, info.proof) } : {})
      : a.kind === 'deliver' ? { proofId: info.proof.id, proof: Object.assign({}, info.proof) } : {});
    // item 78 (block AA): a combined stop's Collected section (info.collectProof, a collection summary, with collectJobIds) goes on
    // the pickups it covers exactly as a collection proof does; no collectProof (an empty Collected section) = no collection record
    const cj = info.collectJobIds || [];
    const collOf = (a) => (info.collectProof && a.kind === 'pickup' && cj.indexOf(a.jobId) >= 0 ? { collectProofId: info.collectProof.id, collectProof: Object.assign({}, info.collectProof) } : {});
    return info.actions.map((a) => appendEvent(day, Object.assign({ t: info.nowIso, type: 'done', jobId: a.jobId || null, stopId: info.stopId, kind: a.kind, item: a.item || '' },
      a.kind === 'pickup' ? { collectedAt: info.nowIso } : {}, proofOf(a), collOf(a), reachedFields(info))));
  }
  // the CSV "proof" cell: "<a> item photo(s), <b> DO photo(s)" (singular "photo" exactly when the number is 1: "1 item photo,
  // 2 DO photos") / "no photo: <reason>" ('' without a proof). A summary from before the two photo kinds ({photos} only) counts
  // every photo as item.
  const photosText = (n, kind) => n + ' ' + kind + (n === 1 ? ' photo' : ' photos');
  function proofCell(p) {
    if (!p) return '';
    if (p.photos > 0) {
      const dos = p.doPhotos > 0 ? p.doPhotos : 0;
      return photosText(p.itemPhotos != null ? p.itemPhotos : p.photos - dos, 'item') + ', ' + photosText(dos, 'DO');
    }
    return 'no photo: ' + String(p.noPhotoReason || '').trim();
  }
  // Item 69: the photos taken at a job's pickups (collectProof summaries, added up): "<a> item photo(s), <b> invoice photo(s)";
  // '' when none. A collect-only row's proof cell is this; a delivery row adds " · at pickup: " and this after its own cell.
  function collectCell(list) {
    const ps = (list || []).filter((p) => p && p.photos > 0);
    if (!ps.length) return '';
    const dos = ps.reduce((n, p) => n + (p.doPhotos > 0 ? p.doPhotos : 0), 0);
    const items = ps.reduce((n, p) => n + (p.itemPhotos != null ? p.itemPhotos : p.photos - (p.doPhotos > 0 ? p.doPhotos : 0)), 0);
    return photosText(items, 'item') + ', ' + photosText(dos, 'invoice');
  }
  function proofCellFor(r, pf) {
    const cc = collectCell(r.collectProofs);
    if (r.type === 'collect') return cc;
    const own = proofCell(pf);
    return cc ? (own ? own + ' · at pickup: ' : 'at pickup: ') + cc : own;
  }
  // The fuel stop: recorded as a stop with its done time (kind 'fuel', no job). It is never a job: job counts ignore it and
  // closeDay never carries it forward. info: {nowIso, stopId, name, places{}}
  const FUEL_KIND = 'fuel';
  function recordFuel(day, info) {
    snapPlace(day, info.places, info.stopId);
    return appendEvent(day, Object.assign({ t: info.nowIso, type: 'done', jobId: null, stopId: info.stopId, kind: FUEL_KIND, item: info.name || '' }, reachedFields(info)));
  }
  const isFuelGroup = (g) => g.events.some((e) => e.kind === FUEL_KIND);
  // Item 59 (7 Dec 2026): every fuel search of the day, added, cancelled or failed, in day.fuelSearches (made on first use, so
  // older records and newDay() are unchanged; Export / Import carry the record whole). rec = Fuel.searchRecord(...) with its
  // outcome filled in. Never an event: nothing that reads day.events sees it. -> rec
  function recordFuelSearch(day, rec) {
    if (!Array.isArray(day.fuelSearches)) day.fuelSearches = [];
    day.fuelSearches.push(rec);
    return rec;
  }
  // At the fuel stop's DONE: the real times go on the LAST added search whose added station is this one (by placeId, else by
  // name). info: {placeId, name, doneAt (ISO), reachedAt (ms|null), reachedSource, navStartedAt (ms|null), prevStopId,
  // prevDoneAt (ISO|null), nextStopId ('end' = the end point)}. A second DONE (after an Undo) overwrites it. -> the record | null
  function fuelSearchDone(day, info) {
    const list = (day && day.fuelSearches) || [];
    const iso = (v) => (v == null || !isFinite(v) ? null : new Date(v).toISOString());
    for (let i = list.length - 1; i >= 0; i--) {
      const r = list[i], a = r && r.outcome === 'added' && r.addedRank ? (r.shortlist || [])[r.addedRank - 1] : null;
      if (!a) continue;
      if (info.placeId ? a.placeId !== info.placeId : a.name !== info.name) continue;
      r.actual = { prevStopId: info.prevStopId || null, prevDoneAt: info.prevDoneAt || null, navAt: iso(info.navStartedAt),
        reachedAt: iso(info.reachedAt), reachedSource: info.reachedSource || null, doneAt: info.doneAt, nextStopId: info.nextStopId || null };
      return r;
    }
    return null;
  }
  function recordUndo(day, info) { // info: {nowIso, stopId}
    return appendEvent(day, { t: info.nowIso, type: 'undo', stopId: info.stopId });
  }

  // ARRIVED at the end point of the route. info: {nowIso, endPoint:{lat,lng,name}}. Never closes the day.
  function recordArrivedEnd(day, info) {
    return appendEvent(day, { t: info.nowIso, type: 'arrived_end', endPoint: info.endPoint ? { lat: info.endPoint.lat, lng: info.endPoint.lng, name: info.endPoint.name || '' } : null,
      navStartedAt: info.navStartedAt != null ? info.navStartedAt : null });
  }
  function recordUndoArrivedEnd(day, info) { return appendEvent(day, { t: info.nowIso, type: 'undo', of: 'arrived_end' }); }
  // the active (not undone) arrived_end event, or null
  function arrivedEnd(day) {
    let cur = null;
    (day.events || []).forEach((e) => {
      if (e.type === 'arrived_end') cur = e;
      else if (e.type === 'undo' && e.of === 'arrived_end') cur = null;
    });
    return cur;
  }

  // Groups of DONE events (one per tap), in tap order, after removing the ones an undo cancelled.
  function doneGroups(day) {
    const groups = [];
    (day.events || []).forEach((e) => {
      if (e.type === 'done') {
        const g = groups.find((x) => x.stopId === e.stopId && x.t === e.t);
        if (g) g.events.push(e); else groups.push({ stopId: e.stopId, t: e.t, tMs: ms(e.t), events: [e] });
      } else if (e.type === 'undo' && e.stopId) {
        for (let i = groups.length - 1; i >= 0; i--) if (groups[i].stopId === e.stopId) { groups.splice(i, 1); break; }
      }
    });
    return groups;
  }
  const hasActiveDone = (day, stopId, t) => doneGroups(day).some((g) => g.stopId === stopId && g.t === t);

  // ---------- legs / distance ----------
  const ptKey = (p) => Number(p.lat).toFixed(5) + ',' + Number(p.lng).toFixed(5);
  const legKey = (a, b) => ptKey(a) + '>' + ptKey(b);
  const seqKey = (pts) => pts.map(ptKey).join('|');

  // Metres/seconds for the exact pair (a,b) from routing matrices, if both points are in the matrices' point list.
  // matrices: [{departAt, m[][] seconds, d[][] metres?}], points in matrix index order. Nearest slice to atMs.
  function legFromMatrices(matrices, points, a, b, atMs) {
    if (!matrices || !matrices.length || !points) return null;
    const ia = points.findIndex((p) => ptKey(p) === ptKey(a)), ib = points.findIndex((p) => ptKey(p) === ptKey(b));
    if (ia < 0 || ib < 0) return null;
    if (ia === ib) return { m: 0, s: 0 };
    const ordered = matrices.slice().sort((x, y) => Math.abs(Date.parse(x.departAt) - atMs) - Math.abs(Date.parse(y.departAt) - atMs));
    let s = null, m = null;
    for (const sl of ordered) {
      if (s == null && sl.m && sl.m[ia] && sl.m[ia][ib] != null) s = sl.m[ia][ib];
      if (m == null && sl.d && sl.d[ia] && sl.d[ia][ib] != null) m = sl.d[ia][ib];
    }
    return s == null && m == null ? null : { m, s };
  }
  // keep the leg just driven (called at DONE, while the plan's matrices still cover it)
  function captureLeg(day, a, b, matrices, points, atMs) {
    if (!a || !b) return null;
    const leg = legFromMatrices(matrices, points, a, b, atMs);
    if (leg) day.legs[legKey(a, b)] = leg;
    return leg;
  }
  // The leg just driven, held from the day's OWN answers (zero requests), first that has it: the plan's matrices (exact
  // points), o.carry (the previous plan's legs kept across a PLAN on a running day: legKey -> {m, s}), o.learned(a, b) ->
  // {m, s} | null (the learned pair memory). o = {matrices, points, atMs, carry, learned}. -> {leg, via} | null
  function holdLeg(day, a, b, o) {
    if (!day || !a || !b) return null;
    o = o || {};
    const k = legKey(a, b);
    let leg = o.matrices && o.points ? legFromMatrices(o.matrices, o.points, a, b, o.atMs) : null, via = 'plan';
    if (!(leg && leg.m != null) && o.carry && o.carry[k] && o.carry[k].m != null) { leg = o.carry[k]; via = 'carry'; }
    if (!(leg && leg.m != null) && o.learned) { let l = null; try { l = o.learned(a, b); } catch (e) { l = null; } if (l && l.m != null) { leg = { m: l.m, s: l.s != null ? l.s : null }; via = 'learned'; } }
    if (!leg) return null;
    day.legs[k] = { m: leg.m != null ? leg.m : null, s: leg.s != null ? leg.s : null };
    return { leg: day.legs[k], via };
  }
  // {legKey: {m, s}} for from -> each of tos, from the matrices (exact points); pairs they don't cover are left out
  function legsFrom(matrices, points, from, tos, atMs) {
    const out = {};
    if (!from) return out;
    (tos || []).forEach((t) => { if (!t) return; const l = legFromMatrices(matrices, points, from, t, atMs); if (l && l.m != null) out[legKey(from, t)] = l; });
    return out;
  }
  // the legs of a summary's chain still without metres or seconds: [{i, a, b, key}]
  function missingLegs(day, sum) {
    const pts = (sum && sum.route && sum.route.points) || [], out = [];
    const byPair = routedPairs(day);
    for (let i = 0; i + 1 < pts.length; i++) {
      if (ptKey(pts[i]) === ptKey(pts[i + 1])) continue;
      const k = legKey(pts[i], pts[i + 1]), held = day.legs[k] || null, r = byPair[k] || null;
      const m = held && held.m != null ? held.m : r && r.m != null ? r.m : null;
      const s = held && held.s != null ? held.s : r && r.s != null ? r.s : null;
      if (m == null || s == null) out.push({ i, a: pts[i], b: pts[i + 1], key: k });
    }
    return out;
  }
  // day.routed (older records) per pair: leg i of its key = point i -> point i + 1
  function routedPairs(day) {
    const out = {}, R = day && day.routed;
    if (!R || typeof R.key !== 'string' || !Array.isArray(R.legs)) return out;
    const ks = R.key.split('|');
    for (let i = 0; i + 1 < ks.length; i++) if (R.legs[i]) out[ks[i] + '>' + ks[i + 1]] = R.legs[i];
    return out;
  }
  // planned km / drive minutes over start -> stops in order (null when the matrices hold no distances)
  function plannedFromMatrices(matrices, points, seq, atMs) {
    let m = 0, s = 0, mOk = true, sOk = true;
    for (let i = 0; i + 1 < seq.length; i++) {
      const l = legFromMatrices(matrices, points, seq[i], seq[i + 1], atMs);
      if (!l || l.m == null) mOk = false; else m += l.m;
      if (!l || l.s == null) sOk = false; else s += l.s;
    }
    return { plannedKm: mOk && seq.length > 1 ? m / 1000 : null, plannedDriveMin: sOk && seq.length > 1 ? s / 60 : null };
  }

  // ---------- summarise ----------
  function lis(a) { // length of the longest strictly increasing subsequence
    const best = [];
    for (let i = 0; i < a.length; i++) {
      best[i] = 1;
      for (let j = 0; j < i; j++) if (a[j] < a[i] && best[j] + 1 > best[i]) best[i] = best[j] + 1;
    }
    return best.reduce((x, y) => Math.max(x, y), 0);
  }

  // extra (optional, from OnBoard.summaryExtra): {withYou: [loose items with the driver at the day's close], dropped: [items dropped off that day]}.
  // A withYou entry whose jobId is already listed by the day's own rows is skipped.
  function summarise(day, jobs, places, extra) {
    const jobMap = {};
    (jobs || []).forEach((j) => { jobMap[j.id] = j; });
    // a second visit '<placeId>#2' is that saved place (same coordinates) when its own key was never snapshotted
    const baseOf = (id) => String(id == null ? '' : id).split('#')[0];
    const placeOf = (id) => (places && places[id]) || day.places[id] || (places && places[baseOf(id)]) || day.places[baseOf(id)] || null;
    const nameOf = (id) => (placeOf(id) ? clean(placeOf(id).name) : '(deleted place)');
    const groups = doneGroups(day);
    // a done event voided by a repair (e.voided) still counts as a visit (km, times, the stop order) but never completes a job
    const active = [].concat(...groups.map((g) => g.events)).filter((e) => !e.voided);
    const dayStart = dayStartMs(day.date);
    const snap = day.planSnapshot;

    // scope = every job planned that day (+ any job with a done event), minus the jobs cancelled that day (listed apart).
    // A cancel counts while its job is cancelled or gone (deleted); a repair's cancel (via 'repair') counts whatever the job says.
    const cancelled = cancelsOf(day);
    // a job with an active deliver event that day was delivered: a cancel standing next to it never counts (it would drop the done row
    // and list the job as cancelled too)
    const deliveredIds = new Set(active.filter((e) => e.kind === 'deliver' && e.jobId).map((e) => e.jobId));
    const cancelledIds = new Set(cancelled.filter((c) => !deliveredIds.has(c.jobId) && (c.via === 'repair' || !jobMap[c.jobId] || jobMap[c.jobId].status === 'cancelled')).map((c) => c.jobId));
    const ids = Object.keys(day.jobsSnap).filter((id) => !cancelledIds.has(id));
    active.forEach((e) => { if (e.jobId && ids.indexOf(e.jobId) < 0 && !cancelledIds.has(e.jobId)) ids.push(e.jobId); });

    const rowOf = (id) => {
      const live = jobMap[id], sn = day.jobsSnap[id];
      const base = sn || (live ? snapJob(live) : { id, kind: 'delivery', pickups: [], deliveryPlaceId: null, errandPlaceId: null, inHandItem: '', urgent: false, arriveBefore: null, notes: '' });
      const evs = active.filter((e) => e.jobId === id);
      const pk = evs.filter((e) => e.kind === 'pickup'), dl = evs.filter((e) => e.kind === 'deliver'), er = evs.filter((e) => e.kind === 'errand');
      const prior = base.pickups.filter((p) => p.done).length, total = base.pickups.length;
      const collectedCount = prior + pk.length;
      const collectedAny = collectedCount > 0, collectedAll = total === 0 || collectedCount >= total;
      const isErrand = base.kind === 'errand' || !!base.errandPlaceId;
      const type = isErrand ? 'errand' : total === 0 ? 'in-hand' : base.deliveryPlaceId ? 'delivery' : 'collect';
      const complete = isErrand ? er.length > 0 : type === 'collect' ? collectedAll : dl.length > 0;
      const doneEv = isErrand ? er[er.length - 1] : type === 'collect' ? pk[pk.length - 1] : dl[dl.length - 1];
      const items = [];
      const add = (x) => { if (x && items.indexOf(x) < 0) items.push(x); };
      if (isErrand) add(base.notes || (er[0] && er[0].item) || 'Errand');
      else { base.pickups.forEach((p) => add(p.item)); add(base.inHandItem); pk.forEach((e) => add(e.item)); }
      const fromIds = [];
      base.pickups.forEach((p) => { if (fromIds.indexOf(p.placeId) < 0) fromIds.push(p.placeId); });
      pk.forEach((e) => { if (fromIds.indexOf(e.stopId) < 0) fromIds.push(e.stopId); });
      const toId = isErrand ? base.errandPlaceId : base.deliveryPlaceId;
      const dec = day.decisions[id] || {};
      const doneMs = doneEv ? ms(doneEv.t) : null;
      const winMin = hmToMin(base.arriveBefore);
      // collected time = the latest pickup of this job that day that recorded one (blank: in hand, errands, older records)
      const colMs = pk.reduce((m, e) => { const c = ms(e.collectedAt || null); return c != null && !isNaN(c) && (m == null || c > m) ? c : m; }, null);
      // road note 83: a Collect window is late when the last collection that day came after "Collect before"
      const late = base.timeWhich === 'collect' && type === 'delivery'
        ? !!(winMin != null && colMs != null && Math.floor((colMs - dayStart) / 60000) > winMin)
        : !!(type !== 'errand' && dl.length && winMin != null && doneMs != null && Math.floor((doneMs - dayStart) / 60000) > winMin);
      const withYou = !complete && !isErrand && type !== 'collect' && (type === 'in-hand' || collectedAny);
      const carry = dec.carry !== false;
      return {
        jobId: id, type, item: items.join(', '), from: type === 'in-hand' ? 'in hand' : fromIds.map(nameOf).join(' + '), to: toId ? nameOf(toId) : '',
        fromIds, toId, doneMs, collectedMs: isErrand || type === 'in-hand' ? null : colMs, complete, withYou, collectedAll, collectedAny,
        urgent: live ? !!live.urgent : !!base.urgent, late, reason: dec.reason || '', carry,
        status: complete ? 'done' : withYou ? 'collected, not delivered' : 'not done',
        notes: (live && live.notes) || base.notes || '',
        proof: dl.length && dl[dl.length - 1].proof ? dl[dl.length - 1].proof : null, // the last active delivery's proof summary
        collectProofs: pk.filter((e) => e.collectProof).map((e) => e.collectProof), // item 69: the photos taken at its pickups
      };
    };
    // "Took back an item": a delivered job whose every item came back is not delivered (takenBack 'all'); some of them -> 'some'.
    // The row stays complete (done time, receiver, proof kept; never carried); the item is a loose item (STILL WITH YOU).
    const tbs = takeBacksOf(day);
    const rows = ids.map(rowOf).map((r) => {
      if (!r.complete || (r.type !== 'delivery' && r.type !== 'in-hand')) return r;
      const mine = tbs.filter((x) => x.jobId === r.jobId);
      if (!mine.length) return r;
      const sn = day.jobsSnap[r.jobId] || (jobMap[r.jobId] ? snapJob(jobMap[r.jobId]) : null);
      const total = Math.max(1, sn && sn.pickups ? sn.pickups.length : 0);
      const n = new Set(mine.map((x) => x.looseId || x.item)).size;
      return Object.assign(r, { takenBack: n >= total ? 'all' : 'some' });
    });
    // the cancelled jobs as rows too (the CSV lists them with status "cancelled"; they are never done, never carried)
    const cancelledRows = cancelled.filter((c, i, a) => cancelledIds.has(c.jobId) && a.findIndex((x) => x.jobId === c.jobId) === i).map((c) => {
      const r = Object.assign(rowOf(c.jobId), { complete: false, withYou: false, doneMs: null, carry: false, status: CANCELLED, cancelled: true });
      if (!r.item) r.item = c.item; // a job known only from its cancel event
      return r;
    });

    const collected = [], delivered = [], errands = [];
    active.forEach((e) => {
      const row = rows.find((r) => r.jobId === e.jobId);
      const t = ms(e.t);
      if (e.kind === 'pickup') collected.push({ jobId: e.jobId, item: e.item || (row && row.item) || '', place: nameOf(e.stopId), t });
      else if (e.kind === 'deliver' && row && row.takenBack === 'all') { /* every item came back: not delivered */ }
      else if (e.kind === 'deliver') delivered.push({ jobId: e.jobId, item: (row && row.item) || e.item || '', place: nameOf(e.stopId), t, urgent: !!(row && row.urgent), late: !!(row && row.late),
        from: row && row.type === 'delivery' ? row.from : '', collectedAt: row ? row.collectedMs : null });
      else if (e.kind === 'errand') errands.push({ jobId: e.jobId, item: (row && row.item) || e.item || 'Errand', place: nameOf(e.stopId), t });
    });

    // ---- time ----
    const lastDone = groups.reduce((acc, g) => Math.max(acc, g.tMs), -Infinity);
    // Started = first plan's depart, but never after the first DONE (a DONE can predate the first logged plan, e.g. backfilled)
    const firstDone = groups.reduce((acc, g) => Math.min(acc, g.tMs), Infinity);
    const planStart = snap ? ms(snap.departAt || snap.t) : null;
    const navRule = navRuleOn(day);
    const ns = navRule ? navStart(day, extra && extra.reachedNowMs) : null;
    const autoStart = navRule ? ns.startMs : planStart != null ? (isFinite(firstDone) ? Math.min(planStart, firstDone) : planStart) : null;
    const startedAt = ms(day.edits.startedAt) != null ? ms(day.edits.startedAt) : autoStart;
    const arrEv = arrivedEnd(day), arrivedAt = arrEv ? ms(arrEv.t) : null;
    const finishedAt = ms(day.edits.finishedAt) != null ? ms(day.edits.finishedAt) : arrivedAt != null ? arrivedAt : (isFinite(lastDone) ? lastDone : null);
    const hoursOutMin = startedAt != null && finishedAt != null ? Math.max(0, (finishedAt - startedAt) / 60000) : null;

    // ---- distance / drive time over: day start -> stops in the order DONE was tapped ----
    const doneSeq = [];
    groups.forEach((g) => { if (doneSeq.indexOf(g.stopId) < 0) doneSeq.push(g.stopId); });
    // the fuel stop is driven to (so it stays in the km chain) but is neither a job nor a planned stop
    const fuelIds = new Set(groups.filter(isFuelGroup).map((g) => g.stopId));
    const fuelGroup = groups.filter(isFuelGroup).pop() || null;
    const fuel = fuelGroup ? { place: (fuelGroup.events[0] && fuelGroup.events[0].item) || nameOf(fuelGroup.stopId), t: fuelGroup.tMs } : null;
    const visitSeq = doneSeq.filter((id) => !fuelIds.has(id));
    // The chain starts at the plan's start point only if that plan departed BEFORE the first visited stop; otherwise it
    // starts at the first visited stop (a plan that departed after the first DONE never drove a leg from its start).
    const pts = [];
    const planStartOk = !!(snap && snap.start && snap.start.lat != null && snap.start.lng != null);
    const useStart = planStartOk && (planStart == null || !isFinite(firstDone) || planStart < firstDone);
    if (useStart) pts.push({ lat: snap.start.lat, lng: snap.start.lng });
    // without a stored start point the chain starts at the first visited stop (as when the plan departed after it); before, a
    // missing start made the whole chain "unknown" and the retry did nothing
    let pointsOk = planStartOk || doneSeq.length > 0;
    const unknown = [];
    doneSeq.forEach((id) => { const p = placeOf(id); if (p && p.lat != null && p.lng != null) pts.push({ lat: p.lat, lng: p.lng }); else { pointsOk = false; unknown.push(id); } });
    if (arrEv && arrEv.endPoint && pointsOk && pts.length) pts.push({ lat: arrEv.endPoint.lat, lng: arrEv.endPoint.lng }); // final leg: last done stop -> end point
    const key = seqKey(pts);
    const routed = routedPairs(day); // filled legs of an older record, per pair (still valid when the sequence grew)
    let kmM = 0, driveS = 0, mOk = true, sOk = true;
    for (let i = 0; i + 1 < pts.length; i++) {
      const held = day.legs[legKey(pts[i], pts[i + 1])] || null;
      const r = routed[legKey(pts[i], pts[i + 1])] || null;
      const same = ptKey(pts[i]) === ptKey(pts[i + 1]);
      const m = same ? 0 : held && held.m != null ? held.m : r && r.m != null ? r.m : null;
      const s = same ? 0 : held && held.s != null ? held.s : r && r.s != null ? r.s : null;
      if (m == null) mOk = false; else kmM += m;
      if (s == null) sOk = false; else driveS += s;
    }
    const enough = pts.length > 1;
    const km = !enough && pointsOk ? { status: 'none', value: 0 } : (enough && pointsOk && mOk ? { status: 'ok', value: kmM / 1000 } : { status: 'unavailable', value: null });
    const driveMin = enough && pointsOk && sOk ? driveS / 60 : (!enough && pointsOk ? 0 : null);
    const atStopsMin = hoursOutMin != null && driveMin != null ? Math.max(0, hoursOutMin - driveMin) : null;

    // ---- plan vs actual ----
    const order = snap ? snap.stopOrder : [];
    const ranks = visitSeq.map((id) => order.indexOf(id));
    const inPlan = ranks.filter((r) => r >= 0);
    const outOfOrder = ranks.length - lis(inPlan);
    const firstPlanIdx = day.events.findIndex((e) => e.type === 'plan' || e.type === 'replan');
    const replans = day.events.filter((e, i) => e.type === 'replan' || (e.type === 'plan' && i !== firstPlanIdx)).length;

    // every done stop in tap order with its raw Reached data (Reached.splitOfSummary turns this into driving vs on site)
    const visits = groups.map((g) => {
      const e0 = g.events[0] || {};
      return { stopId: g.stopId, name: isFuelGroup(g) ? 'Fuel: ' + (e0.item || nameOf(g.stopId)) : nameOf(g.stopId), fuel: isFuelGroup(g), doneAt: g.tMs,
        reachedAt: e0.reachedAt != null ? e0.reachedAt : null, reachedSource: e0.reachedSource || null, dwellMin: e0.dwellMin != null ? e0.dwellMin : null,
        navStartedAt: e0.navStartedAt != null ? e0.navStartedAt : null };
    });

    // every navigation tap (v3 days; lat / lng = the fix at the tap, null = no position) and every skip of a stop that had been
    // reached (an Undo skip cancels the latest of that stop)
    const navs = navTapsOf(day);
    const skips = skipsOf(day).map((s) => Object.assign({}, s, { name: s.name || nameOf(s.stopId) }));

    const rowsWith = rows.filter((r) => r.withYou), listed = new Set(rowsWith.map((r) => r.jobId));
    const stillWithYou = rowsWith.concat(((extra && extra.withYou) || []).filter((x) => !(x.jobId && listed.has(x.jobId))));
    const droppedOff = ((extra && extra.dropped) || []).slice();

    return {
      visits, navs, skips, timeSplitV: day.timeSplitV || 1, navRule,
      arrivedEndNavAt: arrEv && arrEv.navStartedAt != null ? arrEv.navStartedAt : null,
      breakStartedAt: ms(day.breakStartedAt || null), breakEndedAt: ms(day.breakEndedAt || null),
      date: day.date, driverId: day.driverId, closed: !!day.closed, closedAt: ms(day.closedAt != null ? day.closedAt : day.endedAt),
      jobsDone: rows.filter((r) => r.complete).length, jobsTotal: rows.length,
      stopsVisited: visitSeq.length, doneSeq, fuel,
      km, driveMin, hoursOutMin, atStopsMin, startedAt, finishedAt, arrivedEndAt: arrivedAt,
      startedSource: ms(day.edits.startedAt) != null ? 'edited' : navRule ? (ns.candidate ? 'navigation tap' : ns.lockMs != null ? 'first reached or done' : '—') : snap ? 'first plan' : '—',
      collected, delivered, errands,
      stillWithYou, droppedOff,
      notAccepted: tbs.map((x) => ({ jobId: x.jobId, item: x.item, place: x.place, t: x.t })),
      cancelled: cancelled.filter((c) => cancelledIds.has(c.jobId)).map((c) => ({ jobId: c.jobId, item: c.item, place: c.place, t: c.t })),
      notDone: rows.filter((r) => !r.complete),
      plan: { plannedKm: snap ? snap.plannedKm : null, plannedDriveMin: snap ? snap.plannedDriveMin : null, replans, outOfOrder, stopsDone: visitSeq.length, stopsPlanned: order.length },
      rows, cancelledRows,
      route: { key, points: pts, needs: enough && pointsOk && (!mOk || !sOk), startDropped: planStartOk && !useStart, pointsOk, unknown },
    };
  }

  // ---------- carry forward ----------
  // Close the day: write endday, set closed, apply carry-forward IN PLACE on the same jobs (no copies, so two closes
  // cannot duplicate anything). Returns the jobs that changed (to be saved). Closing a closed day does nothing.
  function closeDay(day, jobs, places, nowIso) {
    if (day.closed) return [];
    const sum = summarise(day, jobs, places);
    const byId = {}; (jobs || []).forEach((j) => { byId[j.id] = j; });
    const changed = [];
    day.carried = [];
    sum.notDone.forEach((r) => {
      const j = byId[r.jobId];
      if (!j) return;
      const before = { status: j.status || 'pending', pickups: JSON.parse(JSON.stringify(j.pickups || [])), inHandItem: j.inHandItem || '', carryReason: j.carryReason || '', carriedFrom: j.carriedFrom || '',
        arriveAfter: j.arriveAfter || null, arriveBefore: j.arriveBefore || null, timeWhich: j.timeWhich || null };
      // block AH (road note 88, his option A): a job carried to tomorrow loses its time window (after / before / Collect | Deliver);
      // Undo of End day puts it back (reopenDay)
      const clearWindow = () => { j.arriveAfter = null; j.arriveBefore = null; delete j.timeWhich; };
      if (!r.carry) {
        j.status = 'dropped'; j.droppedOn = day.date; j.droppedReason = r.reason || '';
        day.carried.push({ jobId: j.id, mode: 'dropped', reason: r.reason, before });
      } else if (r.type === 'delivery' && r.collectedAll && j.deliveryPlaceId) {
        // collected but not delivered: tomorrow it is an in-hand deliver-only job (notes / urgent kept, reason attached)
        j.pickups = []; j.inHandItem = r.item; j.carryReason = r.reason || ''; j.carriedFrom = day.date; clearWindow();
        day.carried.push({ jobId: j.id, mode: 'inhand', reason: r.reason, before });
      } else {
        j.carryReason = r.reason || ''; j.carriedFrom = day.date; clearWindow();
        day.carried.push({ jobId: j.id, mode: 'keep', reason: r.reason, before });
      }
      changed.push(j);
    });
    // First stop is for one day only: End day (and so the carry-forward to tomorrow) clears it on every job
    (jobs || []).forEach((j) => { if (j && j.firstStop) { delete j.firstStop; if (changed.indexOf(j) < 0) changed.push(j); } });
    // so is the After rule (job.afterPlaces)
    (jobs || []).forEach((j) => { if (j && (j.afterPlaces !== undefined || j.afterWhich !== undefined)) { delete j.afterPlaces; delete j.afterWhich; if (changed.indexOf(j) < 0) changed.push(j); } });
    appendEvent(day, { t: nowIso, type: 'endday' });
    day.closed = true; day.endedAt = nowIso; day.closedAt = nowIso;
    refreshTotals(day, jobs, places);
    return changed;
  }

  // ---------- which record: open day, merge, End day ----------
  // Stored totals of a record (written at close and again whenever activity is merged into a closed record).
  function refreshTotals(day, jobs, places) {
    const s = summarise(day, jobs, places);
    day.totals = {
      jobsDone: s.jobsDone, jobsTotal: s.jobsTotal, stopsVisited: s.stopsVisited,
      km: s.km.status === 'ok' ? s.km.value : s.km.status === 'none' ? 0 : null, hoursOutMin: s.hoursOutMin,
    };
    return day.totals;
  }
  // The record for a local date: the existing one (closed or not: activity is merged into it), else a new one.
  function recordFor(days, key, driverId) {
    if (!days[key]) days[key] = newDay({ date: key, driverId });
    return days[key];
  }
  // Local date a piece of activity belongs to: its plan run's date when it happened inside a run, else its own local date.
  const activityKey = (atMs, planDayKey) => planDayKey || dateKey(atMs);
  // Anything worth closing: a plan, an active DONE, or an active ARRIVED.
  const hasActivity = (day) => !!(day && (day.planSnapshot || doneGroups(day).length || arrivedEnd(day)));
  // 0 jobs, 0 stops, no km, no start time (the repair removes these; End day never creates one)
  function isEmptyRecord(day, jobs, places) {
    const s = summarise(day, jobs, places);
    return s.jobsTotal === 0 && s.stopsVisited === 0 && !(s.km.status === 'ok' && s.km.value > 0) && s.startedAt == null;
  }
  // The open day End day closes, whenever it is tapped: the current plan run's record if it is open, else the latest
  // unclosed record with activity. null = nothing to close.
  function openDayKey(days, planDayKey) {
    const open = (d) => d && !d.closed && hasActivity(d);
    if (planDayKey && open(days[planDayKey])) return planDayKey;
    const keys = Object.keys(days).filter((k) => open(days[k])).sort();
    return keys.length ? keys[keys.length - 1] : null;
  }
  // End day: close the open day (opts.key = a specific record, else openDayKey). Never creates a record.
  // Returns {key|null, changed jobs[]}. key null = nothing saved.
  function endDay(days, opts) {
    const key = opts.key ? (days[opts.key] && !days[opts.key].closed && hasActivity(days[opts.key]) ? opts.key : null) : openDayKey(days, opts.planDayKey);
    if (!key) return { key: null, changed: [] };
    return { key, changed: closeDay(days[key], opts.jobs, opts.places, opts.nowIso) };
  }

  // ---------- Close this day: an open record of a past date that End day can no longer reach ----------
  // The time of the record's last event (any type), ISO, or null when it has none.
  function lastEventIso(day) {
    const t = ((day && day.events) || []).reduce((acc, e) => { const v = ms(e && e.t); return v != null && isFinite(v) && v > acc ? v : acc; }, -Infinity);
    return isFinite(t) ? new Date(t).toISOString() : null;
  }
  // Only on his tap on "Close this day" (the summary of an open day that is not today). The end time is that day's last event
  // (a Finished time edited by hand wins), never now; then the totals and the carry-forward exactly as End day (closeDay).
  // -> {key|null, changed jobs[], endedAt}
  function closePastDay(days, key, opts) {
    const o = opts || {}, day = days && days[key];
    if (!day || day.closed || key === o.todayKey) return { key: null, changed: [], endedAt: null };
    const edited = day.edits && ms(day.edits.finishedAt) != null ? day.edits.finishedAt : null;
    const end = edited || lastEventIso(day);
    if (!end) return { key: null, changed: [], endedAt: null };
    return { key, changed: closeDay(day, o.jobs, o.places, end), endedAt: end };
  }
  const isPastOpen = (day, todayKey) => !!(day && !day.closed && day.date && day.date !== todayKey);

  // ---------- one-time clean-up of the 29 Nov 2026 test (run once at launch; each step only when its id is present) ----------
  const C29 = { flag: 'cleanup29Nov2026', proofId: 'pf_mx1gywo7y6j3', looseId: 'signeddo_pf_mx1gywo7y6j3', jobId: 'j_mx1gxj6o9zi2', day: '2026-11-29' };
  // st: {jobs, loose, days, planJobIds (every job id of the active plan, or null with no plan), proofExists, baseId?}
  // -> {voidProof, removeLoose, cancelJob (job id | null), deleteDay, dayKept: [lines] | null, clearPlan, log: [lines]} (pure)
  function cleanup29Plan(st) {
    const s = st || {}, out = { voidProof: false, removeLoose: false, cancelJob: null, deleteDay: false, dayKept: null, clearPlan: false, log: [] };
    const base = typeof s.baseId === 'function' ? s.baseId : (x) => x;
    if (s.proofExists) { out.voidProof = true; out.log.push('proof ' + C29.proofId + ': voided, its photos deleted'); } else out.log.push('proof ' + C29.proofId + ': absent - skipped');
    if ((s.loose || []).some((x) => x && x.id === C29.looseId)) { out.removeLoose = true; out.log.push('loose entry ' + C29.looseId + ': removed'); } else out.log.push('loose entry ' + C29.looseId + ': absent - skipped');
    const j = (s.jobs || []).find((x) => x && x.id === C29.jobId);
    if (!j) out.log.push('job ' + C29.jobId + ': absent - skipped');
    else if ((j.status || 'pending') === 'pending') { out.cancelJob = j.id; out.log.push('job ' + C29.jobId + ': pending -> cancelled (its item not moved into With you)'); }
    else out.log.push('job ' + C29.jobId + ': ' + j.status + ' - left as it is');
    const day = s.days && s.days[C29.day];
    if (!day) out.log.push('day ' + C29.day + ': absent - skipped');
    else {
      const places = new Set(j ? [j.deliveryPlaceId, j.errandPlaceId].concat((j.pickups || []).map((p) => p.placeId)).filter(Boolean) : []);
      const jobOnly = (ids) => Array.isArray(ids) && ids.length > 0 && ids.every((x) => x === C29.jobId);
      const refers = (e) => !!e && (e.jobId === C29.jobId || e.proofId === C29.proofId || (e.proof && e.proof.id === C29.proofId) || e.looseId === C29.looseId
        || ((e.type === 'plan' || e.type === 'replan') && jobOnly(e.jobIds))
        || (!e.jobId && e.stopId != null && places.has(base(e.stopId)) && (e.type === 'nav' || e.type === 'skip' || e.type === 'undo'))
        || (e.type === 'undo' && e.skipStopId != null && places.has(base(e.skipStopId))));
      const other = (day.events || []).filter((e) => !refers(e));
      if (!other.length) { out.deleteDay = true; out.log.push('day ' + C29.day + ': every event (' + (day.events || []).length + ') is the test - record deleted'); }
      else {
        out.dayKept = other.map((e) => (e.t || '?') + ' ' + (e.type || '?') + (e.of ? ' of ' + e.of : '') + (e.jobId ? ' job ' + e.jobId : '') + (e.stopId ? ' stop ' + e.stopId : '') + (e.via ? ' via ' + e.via : '') + (e.jobIds ? ' jobs ' + e.jobIds.join('+') : ''));
        out.log.push('day ' + C29.day + ': left alone - ' + other.length + ' other event(s): ' + out.dayKept.join('; '));
      }
    }
    if (Array.isArray(s.planJobIds) && s.planJobIds.length && s.planJobIds.every((x) => x === C29.jobId)) { out.clearPlan = true; out.log.push('active plan: only that job - cleared'); }
    else out.log.push(Array.isArray(s.planJobIds) && s.planJobIds.length ? 'active plan: holds other jobs - left alone' : 'active plan: none - skipped');
    return out;
  }

  // ---------- one-time repair of stored history ----------
  // 1) remove empty records (0 jobs, 0 stops, no km, no start time);
  // 2) backfill DONEs that never reached the day log (jobs marked done whose doneAt local date has a non-empty record,
  //    and which no record shows as complete) as events at their doneAt. Never removes events, never shrinks a record.
  // 3) drops the stored route of any day whose km chain starts at its first visited stop instead of the plan start.
  // Pure + idempotent: a second run finds nothing to do. Returns {removed:[keys], backfilled:{key:[jobIds]}, changed:[keys], routeDropped:[keys]}.
  function repairHistory(days, jobs, places) {
    const out = { removed: [], backfilled: {}, changed: [], routeDropped: [] };
    Object.keys(days).forEach((k) => { if (isEmptyRecord(days[k], jobs, places)) { delete days[k]; out.removed.push(k); } });
    const completeSomewhere = new Set();
    Object.values(days).forEach((d) => summarise(d, jobs, places).rows.forEach((r) => { if (r.complete) completeSomewhere.add(r.jobId); }));
    (jobs || []).forEach((j) => {
      if (j.status !== 'done' || !j.doneAt || completeSomewhere.has(j.id)) return;
      const t = ms(j.doneAt);
      if (t == null || isNaN(t)) return;
      const key = dateKey(t), day = days[key];
      if (!day) return; // never create a record from job data alone
      if (cancelsOf(day).some((c) => c.jobId === j.id)) return; // cancelled that day: never backfilled as done
      const iso = new Date(t).toISOString();
      const ev = (stopId, kind, item) => ({ t: iso, type: 'done', jobId: j.id, stopId, lat: null, lng: null, accuracy: null, kind, item: item || '', backfill: true });
      let evs = [];
      const pickupOnly = !j.errandPlaceId && !j.deliveryPlaceId;
      if (!day.jobsSnap[j.id]) {
        const sn = snapJob(j);
        if (pickupOnly) sn.pickups.forEach((p) => { p.done = false; }); // its pickups ARE the job: count them as done that day
        day.jobsSnap[j.id] = sn;
      }
      if (j.errandPlaceId) evs = [ev(j.errandPlaceId, 'errand', j.notes || 'Errand')];
      else if (j.deliveryPlaceId) evs = [ev(j.deliveryPlaceId, 'deliver', '')];
      else {
        const logged = day.events.filter((e) => e.type === 'done' && e.jobId === j.id && e.kind === 'pickup').map((e) => e.stopId);
        evs = (j.pickups || []).filter((p) => logged.indexOf(p.placeId) < 0).map((p) => ev(p.placeId, 'pickup', p.item));
      }
      evs.forEach((e) => {
        snapPlace(day, places, e.stopId);
        const at = day.events.findIndex((x) => ms(x.t) > t); // chronological: the driven order stays the tap order
        if (at < 0) day.events.push(e); else day.events.splice(at, 0, e);
      });
      if (!evs.length) return;
      (out.backfilled[key] = out.backfilled[key] || []).push(j.id);
      if (out.changed.indexOf(key) < 0) out.changed.push(key);
    });
    // 3) km chain rule: a day whose chain no longer starts at the plan's start point (the plan departed after the first
    //    DONE) loses its stored route, so km is recomputed (tap-to-retry) instead of keeping the never-driven first leg.
    Object.keys(days).forEach((k) => {
      const d = days[k];
      if (!d.routed || !summarise(d, jobs, places).route.startDropped) return;
      d.routed = null;
      out.routeDropped.push(k);
      if (out.changed.indexOf(k) < 0) out.changed.push(k);
    });
    out.changed.forEach((k) => { if (days[k].closed) refreshTotals(days[k], jobs, places); });
    return out;
  }
  // Repair 3 (once): the 25 Nov 2026 record. The Office card was completed before the Pacific Klang item was collected, so the
  // delivery "Whole sample set with mech seal" (Pacific Klang Oil Seals -> Office) was marked done 11:01; the collect "Whole sample
  // set" (Pacific Klang Oil Seals) was deleted on the Plan tab and exported as "not done - carried" / "Closed". Both become cancelled,
  // reason "No longer needed"; the delivery's done event is voided (no done time; it stays a visit, so km and times are untouched).
  // Matched by date + item + place. Either one not found = nothing changes. Never throws. -> {changed: bool, jobIds: []}
  const R25 = { date: '2026-11-25', place: 'pacific klang oil seals', deliverItem: 'whole sample set with mech seal', collectItem: 'whole sample set', to: 'office', reason: 'No longer needed' };
  function repair25Nov(days, jobs, places, nowIso) {
    try {
      const day = days && days[R25.date];
      if (!day || !Array.isArray(day.events)) return { changed: false, jobIds: [] };
      const norm = (s) => String(s || '').trim().toLowerCase();
      const s = summarise(day, jobs, places);
      const del = s.rows.find((r) => r.type === 'delivery' && r.complete && norm(r.item) === R25.deliverItem && norm(r.from).indexOf(R25.place) >= 0 && norm(r.to).indexOf(R25.to) >= 0);
      const col = s.rows.find((r) => r.jobId !== (del && del.jobId) && r.type !== 'errand' && r.type !== 'in-hand' && !r.complete && norm(r.item) === R25.collectItem && norm(r.from).indexOf(R25.place) >= 0);
      if (!del || !col) return { changed: false, jobIds: [] };
      day.events.forEach((e) => { if (e.type === 'done' && e.jobId === del.jobId && e.kind === 'deliver' && !e.voided) e.voided = 'repair-2026-11-25'; });
      [[del, del.to], [col, col.from]].forEach(([r, place]) => {
        recordCancel(day, { nowIso: nowIso || new Date().toISOString(), jobId: r.jobId, item: r.item, place, via: 'repair' });
        day.decisions[r.jobId] = Object.assign({}, day.decisions[r.jobId], { reason: R25.reason });
      });
      return { changed: true, jobIds: [del.jobId, col.jobId] };
    } catch (e) { return { changed: false, jobIds: [], error: String(e && e.message || e) }; }
  }

  // Runs the repair once per REPAIR_VERSION over a WPStore-like store ({get,set,list,remove}). Before changing anything
  // it copies the whole stored history to backup:daylogs-repair-<v>. Returns the repair result, or null if already done.
  // A device already at version 2 runs only the new step (repair25Nov); the general repair (repairHistory) is not run again.
  async function runRepairOnce(store, jobs, places, nowIso) {
    const flag = await store.get('meta', 'daylogRepair');
    if (flag && flag.version >= REPAIR_VERSION) return null;
    const list = (await store.list('daylogs')).filter((d) => d && d.date && Array.isArray(d.events));
    const days = {};
    list.forEach((d) => { days[d.date] = d; });
    const fixed = JSON.parse(JSON.stringify(days)); // the repair works on a copy; storage is untouched until the backup exists
    const res = flag && flag.version >= 2 ? { removed: [], backfilled: {}, changed: [], routeDropped: [] } : repairHistory(fixed, jobs, places);
    res.nov25 = repair25Nov(fixed, jobs, places, nowIso);
    if (res.nov25.changed) {
      if (res.changed.indexOf(R25.date) < 0) res.changed.push(R25.date);
      if (fixed[R25.date].closed) refreshTotals(fixed[R25.date], jobs, places);
    }
    if (res.removed.length || res.changed.length) {
      const bk = 'daylogs-repair-' + REPAIR_VERSION;
      if (!(await store.get('backup', bk))) await store.set('backup', bk, { at: nowIso, days: list });
      for (const k of res.changed) await store.set('daylogs', k, fixed[k]);
      for (const k of res.removed) await store.remove('daylogs', k);
    }
    await store.set('meta', 'daylogRepair', { version: REPAIR_VERSION, at: nowIso, removed: res.removed, backfilled: res.backfilled, nov25: res.nov25.changed });
    return res;
  }

  // Repair (once, its own flag meta/nov27Repair): the 27 Nov 2026 record only. PLAN at 01:27 at home set Started 01:27, so the
  // day showed 14 h 35 out and 8 h 08 between stops. The record is switched to the navigation-tap day start (navStart = 1); its
  // stored taps have no position, so the "no position" branch applies (a later tap before the first REACHED / DONE replaces the
  // earlier one). Nothing is forced: the start and the time split are recomputed from the stored events. A Started time edited by
  // hand still wins. -> {changed, date, startedAt, finishedAt, hoursOutMin} (the figures it computed), never throws.
  const R27 = '2026-11-27';
  function repair27Nov(days, jobs, places) {
    try {
      const day = days && days[R27];
      if (!day || !Array.isArray(day.events) || day.navStart === 1) return { changed: false, date: R27 };
      const before = summarise(day, jobs, places);
      day.navStart = 1;
      const s = summarise(day, jobs, places);
      if (day.closed) refreshTotals(day, jobs, places);
      return { changed: true, date: R27, before: { startedAt: before.startedAt, hoursOutMin: before.hoursOutMin }, startedAt: s.startedAt, finishedAt: s.finishedAt, hoursOutMin: s.hoursOutMin, startedSource: s.startedSource };
    } catch (e) { return { changed: false, date: R27, error: String(e && e.message || e) }; }
  }
  // Runs repair27Nov once over a WPStore-like store, after a backup of that record (backup:daylog-2026-11-27-nav). -> result | null
  async function runNov27RepairOnce(store, jobs, places, nowIso) {
    const flag = await store.get('meta', 'nov27Repair');
    if (flag && flag.done) return null;
    const rec = await store.get('daylogs', R27);
    const days = {};
    if (rec && rec.date === R27 && Array.isArray(rec.events)) days[R27] = JSON.parse(JSON.stringify(rec));
    const res = repair27Nov(days, jobs, places);
    if (res.changed) {
      if (!(await store.get('backup', 'daylog-2026-11-27-nav'))) await store.set('backup', 'daylog-2026-11-27-nav', { at: nowIso, day: rec });
      await store.set('daylogs', R27, days[R27]);
    }
    await store.set('meta', 'nov27Repair', { done: true, at: nowIso, result: res });
    return res;
  }

  // ---------- Export / Import JSON (day log + day history) ----------
  // dayLog = the full records (everything the summary is computed from); dayHistory = their per-day totals.
  function exportPayload(days, jobs, places) {
    const recs = Object.keys(days).sort().map((k) => days[k]);
    return {
      dayLog: JSON.parse(JSON.stringify(recs)),
      dayHistory: recs.map((d) => { const s = summarise(d, jobs, places); return { date: d.date, closed: !!d.closed, jobsDone: s.jobsDone, jobsTotal: s.jobsTotal, stopsVisited: s.stopsVisited, km: s.km.status === 'ok' ? s.km.value : s.km.status === 'none' ? 0 : null, hoursOutMin: s.hoursOutMin }; }),
    };
  }
  // -> {present:false} for an export made before day logs were exported (keep the current ones), else
  //    {present:true, records:[valid records]} (dayHistory is derived from the records, so it comes back with them).
  function importPayload(data) {
    if (!data || !Array.isArray(data.dayLog)) return { present: false, records: [] };
    const records = data.dayLog.filter((d) => d && typeof d.date === 'string' && /^\d{4}-\d\d-\d\d$/.test(d.date) && Array.isArray(d.events))
      .map((d) => Object.assign(newDay({ date: d.date, driverId: d.driverId }), d));
    return { present: true, records };
  }

  // Undo the close: restore every carried / dropped job, reopen the day.
  function reopenDay(day, jobs, nowIso) {
    if (!day.closed) return [];
    const byId = {}; (jobs || []).forEach((j) => { byId[j.id] = j; });
    const changed = [];
    (day.carried || []).forEach((c) => {
      const j = byId[c.jobId];
      if (!j) return;
      j.status = c.before.status; j.pickups = c.before.pickups; j.inHandItem = c.before.inHandItem;
      delete j.droppedOn; delete j.droppedReason;
      if (c.before.carryReason) j.carryReason = c.before.carryReason; else delete j.carryReason;
      if (c.before.carriedFrom) j.carriedFrom = c.before.carriedFrom; else delete j.carriedFrom;
      if ('arriveAfter' in c.before) { // block AH: the window a carry cleared (records closed before block AH have none to restore)
        j.arriveAfter = c.before.arriveAfter || null; j.arriveBefore = c.before.arriveBefore || null;
        if (c.before.timeWhich) j.timeWhich = c.before.timeWhich; else delete j.timeWhich;
      }
      changed.push(j);
    });
    day.carried = [];
    day.closed = false; day.endedAt = null; day.closedAt = null;
    appendEvent(day, { t: nowIso, type: 'undo', of: 'endday' });
    return changed;
  }

  // ---------- retention / history ----------
  const ageDays = (key, todayKey) => keyDays(todayKey) - keyDays(key);
  // keys of records to delete: keep today + the 119 days before it (120 days), prune everything older
  const pruneDates = (keys, todayKey, keep) => keys.filter((k) => ageDays(k, todayKey) >= (keep || KEEP_DAYS));
  function weekRange(todayKey) { // Monday..Sunday containing todayKey
    const dow = (new Date(keyDays(todayKey) * 86400000).getUTCDay() + 6) % 7; // Mon = 0
    const from = addDaysKey(todayKey, -dow);
    return { from, to: addDaysKey(from, 6) };
  }
  // rows: [{date, jobsDone, jobsTotal, km (number|null), hoursOutMin (number|null)}]
  function weekTotals(rows, todayKey) {
    const w = weekRange(todayKey);
    const mine = rows.filter((r) => r.date >= w.from && r.date <= w.to);
    return {
      from: w.from, to: w.to, days: mine.length,
      jobsDone: mine.reduce((a, r) => a + (r.jobsDone || 0), 0), jobsTotal: mine.reduce((a, r) => a + (r.jobsTotal || 0), 0),
      km: mine.reduce((a, r) => a + (r.km || 0), 0), hoursOutMin: mine.reduce((a, r) => a + (r.hoursOutMin || 0), 0),
      kmMissing: mine.filter((r) => r.km == null).length,
    };
  }
  const historyKeys = (keys, todayKey, n) => keys.filter((k) => { const a = ageDays(k, todayKey); return a >= 0 && a < (n || 30); }).sort().reverse();

  // ---------- export ----------
  function csvCell(v) {
    const s = String(v == null ? '' : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  // CSV row order: rows with a done time first, by done time (equal times keep their order); then rows without one, in their order;
  // the day's cancelled jobs last
  function csvRows(sum) {
    const rows = sum.rows || [];
    const timed = rows.map((r, i) => ({ r, i })).filter((x) => x.r.doneMs != null && isFinite(x.r.doneMs)).sort((a, b) => a.r.doneMs - b.r.doneMs || a.i - b.i).map((x) => x.r);
    return timed.concat(rows.filter((r) => !(r.doneMs != null && isFinite(r.doneMs))), sum.cancelledRows || []);
  }
  function toCSV(sum) { // one row per job; the day's cancelled jobs last, status "cancelled"
    const lines = [CSV_HEADER.join(',')];
    const tm = (v) => (v != null ? fmtTime(v) : '');
    csvRows(sum).forEach((r) => {
      const status = r.cancelled ? CANCELLED : r.complete ? (r.takenBack === 'all' ? 'not accepted' : r.takenBack === 'some' ? 'done, part not accepted' : 'done') : r.status + (r.carry ? ' - carried' : ' - dropped');
      const pf = !r.cancelled && r.type !== 'errand' && r.type !== 'collect' && r.complete ? r.proof : null; // empty for non-deliveries
      const item = r.type !== 'errand' && !String(r.item || '').trim() ? '(item)' : r.item; // a blank item reads "(item)"
      lines.push([fmtDate(sum.date), sum.driverId, r.type, item, r.from, r.to, tm(r.collectedMs), tm(r.doneMs), status, r.reason, r.urgent ? 'yes' : 'no', r.late ? 'yes' : 'no',
        pf ? pf.receiver || '' : '', r.cancelled ? '' : proofCellFor(r, pf), typeof sum.notionOf === 'function' ? sum.notionOf(r.jobId) || '' : ''].map(csvCell).join(',')); // notion: slice 2's write for the job's row
    });
    return lines.join('\r\n') + '\r\n';
  }

  // timeSplitText = the day's time-split line (Reached.splitLine) when the day has time-split data: it replaces the older
  // "Drive (est.)" estimate, which is then not shown anywhere.
  function toWhatsApp(sum, timeSplitText) {
    const L = [];
    const t = (x) => fmtTime(x);
    L.push('*Waypoint day summary - ' + fmtDate(sum.date) + '*', 'Driver: ' + sum.driverId, '');
    L.push('*Totals*', 'Jobs done: ' + sum.jobsDone + ' of ' + sum.jobsTotal, 'Stops visited: ' + sum.stopsVisited);
    L.push('Est. km (road route between stops, not odometer): ' + (sum.km.status === 'ok' ? sum.km.value.toFixed(1) : sum.km.status === 'none' ? '0.0' : 'unavailable'));
    L.push('Hours out: ' + (sum.hoursOutMin == null ? '—' : fmtDur(sum.hoursOutMin)) + (sum.startedAt != null && sum.finishedAt != null ? ' (' + t(sum.startedAt) + '-' + t(sum.finishedAt) + ')' : ''));
    if (timeSplitText) L.push('Time split: ' + timeSplitText);
    else L.push('Drive (est.): ' + fmtDur(sum.driveMin) + ' | At stops/other: ' + fmtDur(sum.atStopsMin));
    if (sum.fuel) L.push('Fuel: ' + sum.fuel.place + ' ' + t(sum.fuel.t));
    const sec = (title, lines) => { if (lines.length) L.push('', '*' + title + '*', ...lines); };
    sec('Collected', sum.collected.map((c) => '- ' + t(c.t) + ' ' + c.item + ' - ' + c.place));
    sec('Delivered', sum.delivered.map((d) => '- ' + t(d.t) + ' ' + d.item + ' - ' + d.place + (d.urgent ? ' [URGENT]' : '') + (d.late ? ' [LATE]' : '')));
    (sum.notAccepted || []).forEach((x) => L.push('Not accepted: ' + (x.item || '(item)') + ' (' + x.place + ')'));
    sec('Errands done', sum.errands.map((e) => '- ' + t(e.t) + ' ' + e.item + ' - ' + e.place));
    sec('Still with me', sum.stillWithYou.map((r) => '- ' + (r.item || '(item)') + (r.loose && r.from ? ' (from ' + r.from + ')' : '') + (r.loose && !r.to ? '' : ' -> ' + r.to)));
    sec('Dropped off', (sum.droppedOff || []).map((d) => '- ' + t(d.t) + ' ' + (d.item || '(item)') + (d.place ? ' (' + d.place + ')' : '')));
    sec('Cancelled', (sum.cancelled || []).map((c) => '- ' + (c.item || '(item)') + (c.place ? ' - ' + c.place : '')));
    sec('Not done', sum.notDone.map((r) => '- ' + (r.item || r.type) + (r.to ? ' -> ' + r.to : '') + (r.urgent ? ' [URGENT]' : '') + (r.reason ? ' (' + r.reason + ')' : '') + (r.carry ? ' [carried to tomorrow]' : ' [dropped]')));
    return L.join('\n');
  }

  return {
    SCHEMA, KEEP_DAYS, REASONS, CSV_HEADER, CANCELLED, repair25Nov, repair27Nov, runNov27RepairOnce,
    NAV_RULE_FROM, NAV_SAME_M, navRuleOn, navReplaces, navCandidate, navStart, departState, firstReachOrDone, skipsOf, distM,
    dateKey, fmtDate, fmtTime, fmtDur, fmtKm, addDaysKey, dayStartMs, ageDays,
    newDay, appendEvent, recordPlan, recordReplan, recordDone, splitSnap, unsplitSnap, refreshSnap, recordFuel, recordFuelSearch, fuelSearchDone, recordUndo, recordArrivedEnd, recordUndoArrivedEnd, recordNav, recordSkip, recordUndoSkip, recordDropoff, recordUndoDropoff, recordTakeBack, removeTakeBack, removeTakeBacksOf, takeBacksOf, csvRows, proofCell, collectCell, recordCancel, recordUndoCancel, cancelsOf, recordBreakStart, recordBreakEnd, TIME_SPLIT_V, arrivedEnd, doneGroups, hasActiveDone,
    ptKey, legKey, seqKey, legFromMatrices, captureLeg, holdLeg, legsFrom, missingLegs, routedPairs, plannedFromMatrices,
    summarise, closeDay, reopenDay, refreshTotals, recordFor, activityKey, hasActivity, isEmptyRecord, openDayKey, endDay, lastEventIso, closePastDay, isPastOpen, C29, cleanup29Plan,
    REPAIR_VERSION, repairHistory, runRepairOnce, exportPayload, importPayload, pruneDates, weekRange, weekTotals, historyKeys, toCSV, csvCell, toWhatsApp,
  };
});

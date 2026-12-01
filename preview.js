/* L-Tech Waypoint — preview.js
 * "Plan for tomorrow": PLAN on a day whose record is CLOSED (End day done) builds a PREVIEW for the next date instead of reopening
 * the day. Pure rules (node + browser, no DOM, no storage, no network); every clock is passed in. Exports via module.exports (node)
 * or window.Preview.
 *
 *  - planAction(days, todayKey): what PLAN does on todayKey -> 'retime' (its record is open: re-solve today, as before) | 'live'
 *    (no record: a normal live plan; any saved preview is discarded) | 'preview' (its record has an end time: a preview for the
 *    next date, saved under its own key; the record is never touched).
 *  - The preview departs at 09:00 Malaysia time on the next date (departMs / departIso), from the chosen start (current position
 *    -> home), over every pending job that is not parked; a stop skipped today is not skipped in it.
 *  - showing(preview, days, todayKey): the Route tab shows it (disabled cards) while today's record is closed and it is for
 *    tomorrow, or it is for today and today has no record yet. Nothing on it can be done, reached, skipped or moved.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./clock.js'));
  else root.Preview = factory(root.Clock);
})(typeof self !== 'undefined' ? self : this, function (Clock) {
  'use strict';

  const MYT_MS = 8 * 3600e3;
  const DEPART_HM = '09:00'; // the preview's fixed departure, Malaysia time
  const STORE_KEY = 'planPreview'; // meta/planPreview: its own key (never a day record; not in Export JSON)
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const pad2 = (n) => (n < 10 ? '0' : '') + n;
  const parts = (key) => { const a = String(key).split('-').map(Number); return { y: a[0], m: a[1], d: a[2] }; };

  // the date after key (YYYY-MM-DD)
  function nextDate(key) {
    const p = parts(key), t = new Date(Date.UTC(p.y, p.m - 1, p.d + 1));
    return t.getUTCFullYear() + '-' + pad2(t.getUTCMonth() + 1) + '-' + pad2(t.getUTCDate());
  }
  // 09:00 Malaysia time on that date (ms) and as sent / shown: 2026-12-01T09:00:00+08:00
  const departMs = (key) => { const p = parts(key); return Date.UTC(p.y, p.m - 1, p.d, 9 - 8, 0); };
  const departIso = (key) => key + 'T' + DEPART_HM + ':00+08:00';

  // closed = the record for that date has an end time
  const isClosed = (rec) => !!(rec && rec.endedAt != null && rec.endedAt !== '');
  function planAction(days, todayKey) {
    const rec = days ? days[todayKey] : null;
    if (!rec) return 'live';
    return isClosed(rec) ? 'preview' : 'retime';
  }
  function showing(preview, days, todayKey) {
    if (!preview || !preview.date || !preview.plan) return false;
    const rec = days ? days[todayKey] : null;
    if (preview.date === nextDate(todayKey) && isClosed(rec)) return true;
    return preview.date === todayKey && !rec;
  }
  // the jobs a preview solves: every pending job that is not parked (done, cancelled, dropped and parked ones are not)
  const jobsFor = (jobs) => (jobs || []).filter((j) => j && (!j.status || j.status === 'pending'));
  // the start: the chosen place; "current position" -> home (the place with id home, else the first place of type home)
  function startPlace(startSel, places) {
    const P = places || {};
    if (startSel && startSel !== 'gps') return P[startSel] || null;
    return P.home || Object.values(P).find((p) => p && p.type === 'home') || null;
  }
  // "Plan for tomorrow · Tue 1 Dec · leaving 9:00 am"
  function lineText(key) {
    const p = parts(key), wd = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
    return 'Plan for tomorrow · ' + WD[wd] + ' ' + p.d + ' ' + MON[p.m - 1] + ' · leaving ' + Clock.hmText(DEPART_HM);
  }
  // the pinned strip of a preview: "<N> stops · <duration> · arrive <HH:MM>", duration from the 09:00 departure to the end arrival
  // (the same words and formatters as the live strip; fmtDur(sec), fmtTime(ms) are the app's)
  function stripText(plan, depMs, fmtDur, fmtTime) {
    const n = ((plan && plan.stops) || []).filter((s) => s && !s.fuel).length;
    const end = plan && plan.endArrival != null ? plan.endArrival : depMs;
    return n + (n === 1 ? ' stop' : ' stops') + ' · ' + fmtDur((end - depMs) / 1000) + ' · arrive ' + fmtTime(end);
  }
  // the record a preview stores: the date, when it was made, the departure, the plan (no matrices) and what its cards need
  function make(o) {
    const plan = Object.assign({}, o.plan, { model: o.plan && o.plan.model ? Object.assign({}, o.plan.model, { matrices: null }) : null });
    return { v: 1, date: o.date, madeAt: new Date(o.nowMs).toISOString(), departMs: departMs(o.date), plan, places: o.places || {}, jobs: o.jobs || [], end: o.end || null, estimated: !!o.estimated };
  }
  const mytKey = (ms) => new Date(ms + MYT_MS).toISOString().slice(0, 10);

  return { DEPART_HM, STORE_KEY, nextDate, departMs, departIso, isClosed, planAction, showing, jobsFor, startPlace, lineText, stripText, make, mytKey };
});

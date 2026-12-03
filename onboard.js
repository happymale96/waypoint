/* L-Tech Waypoint — onboard.js
 * Pure helpers (no DOM, no network, no storage): items "with you", the LOOSE-items store, and two run-state predicates.
 *
 * ON BOARD (onBoard(state, at)): an item is with the driver when it is
 *   - collected by a collect -> deliver job whose delivery is not done,
 *   - an in-hand job whose delivery is not done, or
 *   - a LOOSE item: collected by a collect-only job (no delivery) and not yet dropped off or converted.
 * state = {jobs, loose, nameOf(placeId)?}; at = ms (default now). Loose items are NOT jobs: they never change job counts.
 *
 * LOOSE ITEM (persisted in collection "loose", one doc per item; in Export / Import as `looseItems`):
 *   {id, item, notes, collectedFrom, collectedAt (ISO), sourceJobId, status: 'with-me' | 'dropped' | 'converted' | 'handed',
 *    droppedAt?, droppedPlace?, convertedJobId?, convertedAt?, signedDo?, invoice?, handedAt?, proofId?, takenBack?: {jobId, place, at}}
 *   invoice = a supplier's invoice / DO from a collection proof (id invoice_<proofId>); its only action is Handed in (status 'handed').
 *   takenBack = "Took back an item" (id takeback_<jobId>_<pickup index | 'inhand'>): the customer did not accept it at a delivery
 *   marked done; Undo of that DONE removes it.
 *   Created when a collect-only job is marked DONE (id loose_<jobId>; undo of that DONE removes it). Not cleared by End day.
 *   "Dropped off" -> dropped; "Deliver to…" -> converted (the new in-hand job carries looseId and tracks the item from then on;
 *   if that job is deleted or dropped at End day the item is with the driver again).
 *
 * Also here: the "day is running" predicate (PLAN re-solves instead of planning afresh) and the closed-day Route card predicate.
 * Exports via module.exports (node) or window.OnBoard.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./clock.js'));
  else root.OnBoard = factory(root.Clock);
})(typeof self !== 'undefined' ? self : this, function (Clock) {
  'use strict';

  const STATUS = ['with-me', 'dropped', 'converted', 'handed'];
  const DROP_RADIUS_M = 150;
  const DROP_ACCURACY_M = 100; // a fix this good or better may name the place an item was dropped at
  const NO_PLACE = 'place not recorded'; // a drop-off whose place is not known: stored and shown as this, never as a blank
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const BACKFILL_FLAG = 'looseBackfill';
  const pad2 = (n) => (n < 10 ? '0' : '') + n;
  const toMs = (v) => (v == null ? null : typeof v === 'number' ? v : Date.parse(v));
  const isoOf = (ms) => new Date(ms).toISOString();
  const uniq = (a) => a.filter((x, i) => a.indexOf(x) === i);

  // ---------- job shapes ----------
  const isCollectOnly = (j) => !!j && !j.errandPlaceId && !j.deliveryPlaceId && (j.pickups || []).length > 0;
  const findJob = (jobs, id) => (id == null ? null : (jobs || []).find((j) => j.id === id) || null);

  // is the delivery of this collect -> deliver / in-hand job still to do at moment `at`?
  function deliveryOpenAt(j, at) {
    if (!j || j.errandPlaceId || !j.deliveryPlaceId) return false;
    if (j.status === 'done') { const d = toMs(j.doneAt); return d != null && d > at; }
    if (j.status === 'dropped' || j.status === 'cancelled') return false;
    return true;
  }

  // ---------- loose items ----------
  // the loose item a collect-only job leaves behind when it is DONE; ctx = {nameOf(placeId), at (ms)}
  function looseFromJob(job, ctx) {
    if (!isCollectOnly(job)) return null;
    const nameOf = (ctx && ctx.nameOf) || ((id) => id);
    const at = ctx && ctx.at != null ? ctx.at : Date.now();
    const pk = job.pickups || [];
    return {
      id: 'loose_' + job.id,
      item: uniq(pk.map((p) => (p.item || '').trim()).filter(Boolean)).join(', '),
      notes: job.notes || '',
      collectedFrom: uniq(pk.map((p) => nameOf(p.placeId))).join(' + '),
      collectedAt: isoOf(at), sourceJobId: job.id, status: 'with-me',
    };
  }
  const addForJob = (list, job, ctx) => {
    const it = looseFromJob(job, ctx);
    return !it || (list || []).some((x) => x.id === it.id) ? (list || []) : (list || []).concat([it]);
  };
  const removeForJob = (list, jobId) => (list || []).filter((x) => x.sourceJobId !== jobId);
  // A job CANCELLED mid-day whose item is already with the driver (a pickup collected; or an in-hand item not tracked by a loose item)
  // leaves that item in the loose store (same shape, id loose_<jobId>); Undo of the cancel removes it again (removeForJob).
  function looseForCancel(job, ctx) {
    if (!job || job.errandPlaceId) return null;
    const nameOf = (ctx && ctx.nameOf) || ((id) => id);
    const at = ctx && ctx.at != null ? ctx.at : Date.now();
    const got = (job.pickups || []).filter((p) => p.done);
    if (!got.length) {
      if ((job.pickups || []).length || job.looseId) return null; // nothing collected yet / the loose item tracks itself again
      return { id: 'loose_' + job.id, item: job.inHandItem || '', notes: job.notes || '', collectedFrom: '', collectedAt: isoOf(at), sourceJobId: job.id, status: 'with-me' };
    }
    const last = got.reduce((m, p) => Math.max(m, toMs(p.doneAt) || 0), 0);
    return {
      id: 'loose_' + job.id,
      item: uniq(got.map((p) => (p.item || '').trim()).filter(Boolean)).join(', '),
      notes: job.notes || '',
      collectedFrom: uniq(got.map((p) => nameOf(p.placeId))).join(' + '),
      collectedAt: isoOf(last || at), sourceJobId: job.id, status: 'with-me',
    };
  }
  const addForCancel = (list, job, ctx) => {
    const it = looseForCancel(job, ctx);
    return !it || (list || []).some((x) => x.id === it.id) ? (list || []) : (list || []).concat([it]);
  };
  // A proof saved at a delivery with at least one DO photo: the signed DO goes back with the driver. ONE loose entry per delivery
  // ("Signed DO - <customer>", id signeddo_<proofId>), however many DO photos; Dropped off like any item. It is not a job: job counts
  // never change. A second save of the same proof adds nothing. info: {proofId, customer, at (ms), place?}
  const signedDoId = (proofId) => 'signeddo_' + proofId;
  function addSignedDo(list, info) {
    if (!info || !info.proofId) return list || [];
    const id = signedDoId(info.proofId);
    if ((list || []).some((x) => x.id === id)) return list || [];
    return (list || []).concat([{ id, item: 'Signed DO - ' + String(info.customer || '').trim(), notes: '', collectedFrom: String(info.place || info.customer || '').trim(), collectedAt: isoOf(info.at != null ? info.at : Date.now()), signedDo: true, proofId: info.proofId, status: 'with-me' }]);
  }
  // the proof was voided (Undo of its DONE): its signed DO entry goes, unless he already handed it in (or dropped it off, older data)
  const removeSignedDo = (list, proofId) => (list || []).filter((x) => !(x.id === signedDoId(proofId) && x.status !== 'dropped' && x.status !== 'handed'));
  // A collection proof saved holding at least one invoice photo: ONE loose line for the supplier's invoice / DO (id invoice_<proofId>,
  // never added twice), built like a Signed DO line. Its only action is Handed in; End day, a PLAN or time never clear it.
  // info: {proofId, supplier, at (ms)}
  const invoiceId = (proofId) => 'invoice_' + proofId;
  function addInvoice(list, info) {
    if (!info || !info.proofId) return list || [];
    const id = invoiceId(info.proofId);
    if ((list || []).some((x) => x.id === id)) return list || [];
    const s = String(info.supplier || '').trim();
    return (list || []).concat([{ id, item: 'Invoice: ' + s, notes: '', collectedFrom: s, collectedAt: isoOf(info.at != null ? info.at : Date.now()), invoice: true, proofId: info.proofId, status: 'with-me' }]);
  }
  // the proof was deleted / its DONE undone: its invoice line goes, unless he already handed it in
  const removeInvoice = (list, proofId) => (list || []).filter((x) => !(x.id === invoiceId(proofId) && x.status !== 'handed'));
  // the With you text of an invoice line: "Invoice: <supplier> · <collected time>"
  const invoiceText = (x) => 'Invoice: ' + String((x && (x.collectedFrom || String(x.item || '').replace(/^Invoice:\s*/, ''))) || '').trim() + (x && x.collectedAt ? ' · ' + Clock.hm(toMs(x.collectedAt)) : '');
  // the With you text of a Signed DO line (item 52, built like invoiceText): "Signed DO: <customer> · <collected time>"; its only
  // action is Handed in, like an invoice line
  const signedDoText = (x) => 'Signed DO: ' + String((x && (String(x.item || '').replace(/^Signed DO\s*-\s*/, '').trim() || x.collectedFrom)) || '').trim() + (x && x.collectedAt ? ' · ' + Clock.hm(toMs(x.collectedAt)) : '');
  const mapItem = (list, id, fn) => (list || []).map((x) => (x.id === id ? fn(Object.assign({}, x)) : x));

  function dropOff(list, id, atMs, placeName) {
    return mapItem(list, id, (x) => {
      if (x.status === 'dropped') return x;
      x.status = 'dropped'; x.droppedAt = isoOf(atMs);
      x.droppedPlace = String(placeName || '').trim() || NO_PLACE; // a place found after the tap replaces it (setDropPlace)
      return x;
    });
  }
  function undoDrop(list, id) {
    return mapItem(list, id, (x) => { if (x.status === 'dropped') { x.status = 'with-me'; delete x.droppedAt; delete x.droppedPlace; } return x; });
  }
  // the place is found after the tap (a GPS fix takes a moment): only written while the item is still dropped at that same moment
  function setDropPlace(list, id, atMs, placeName) {
    return mapItem(list, id, (x) => { if (x.status === 'dropped' && toMs(x.droppedAt) === atMs && placeName) x.droppedPlace = placeName; return x; });
  }
  // Handed in (an invoice line): it leaves With you; Undo puts it back
  function handIn(list, id, atMs) {
    return mapItem(list, id, (x) => { if (x.status === 'with-me') { x.status = 'handed'; x.handedAt = isoOf(atMs); } return x; });
  }
  function undoHandIn(list, id) {
    return mapItem(list, id, (x) => { if (x.status === 'handed') { x.status = 'with-me'; delete x.handedAt; } return x; });
  }
  function convert(list, id, jobId, atMs) {
    return mapItem(list, id, (x) => { if (x.status !== 'dropped') { x.status = 'converted'; x.convertedJobId = jobId; x.convertedAt = isoOf(atMs); } return x; });
  }

  // is this loose item with the driver at `at`? (a converted one is tracked by its job unless that job is gone or was dropped)
  function looseHeldAt(it, jobs, at) {
    const c = toMs(it.collectedAt);
    if (c != null && c > at) return false;
    if (it.status === 'dropped') { const d = toMs(it.droppedAt); return d != null && d > at; }
    if (it.status === 'handed') { const d = toMs(it.handedAt); return d != null && d > at; }
    if (it.status === 'converted') {
      const cv = toMs(it.convertedAt);
      if (cv != null && cv > at) return true;
      const j = findJob(jobs, it.convertedJobId);
      return !j || j.status === 'dropped' || j.status === 'cancelled';
    }
    return true;
  }

  // ---------- on board ----------
  // -> [{key, kind: 'loose' | 'job' | 'inhand', item, notes, from, fromAt, to, jobId?, looseId?, urgent}], oldest collection first
  function onBoard(state, at) {
    const now = at != null ? at : Date.now();
    const jobs = (state && state.jobs) || [], loose = (state && state.loose) || [];
    const nameOf = (state && state.nameOf) || ((id) => id);
    const looseById = {};
    loose.forEach((x) => { looseById[x.id] = x; });
    const out = [];
    jobs.forEach((j) => {
      if (!j || j.errandPlaceId || !j.deliveryPlaceId || !deliveryOpenAt(j, now)) return;
      const to = nameOf(j.deliveryPlaceId), pk = j.pickups || [];
      if (!pk.length) { // in hand (an item converted from a loose one keeps where it was collected)
        const lo = j.looseId ? looseById[j.looseId] : null;
        if (lo && toMs(lo.convertedAt) > now) return; // at that moment the loose item still counted
        out.push({ key: 'job:' + j.id, kind: 'inhand', jobId: j.id, looseId: lo ? lo.id : null, item: j.inHandItem || '', notes: j.notes || '', from: lo ? lo.collectedFrom : '', fromAt: lo ? lo.collectedAt : null, to, urgent: !!j.urgent });
        return;
      }
      pk.forEach((p, i) => {
        if (!p.done || (p.doneAt != null && toMs(p.doneAt) > now)) return;
        out.push({ key: 'job:' + j.id + ':' + i, kind: 'job', jobId: j.id, looseId: null, item: p.item || '', notes: j.notes || '', from: nameOf(p.placeId), fromAt: p.doneAt || null, to, urgent: !!j.urgent });
      });
    });
    loose.forEach((x) => {
      if (!looseHeldAt(x, jobs, now)) return;
      const row = { key: 'loose:' + x.id, kind: 'loose', jobId: null, looseId: x.id, item: x.item || '', notes: x.notes || '', from: x.collectedFrom || '', fromAt: x.collectedAt || null, to: '', urgent: false };
      if (x.signedDo) row.signedDo = true;
      if (x.invoice) row.invoice = true;
      if (x.takenBack) row.takenBack = Object.assign({}, x.takenBack);
      out.push(row);
    });
    return out.map((r, i) => ({ r, i })).sort((a, b) => ((toMs(a.r.fromAt) == null ? Infinity : toMs(a.r.fromAt)) - (toMs(b.r.fromAt) == null ? Infinity : toMs(b.r.fromAt))) || a.i - b.i).map((x) => x.r);
  }

  // ---------- "With you" in groups ----------
  // groupBoard(onBoard items, ctx) -> [{title, items}] (non-empty groups only, in GROUPS order; inside a group the onBoard order).
  // ctx = {mode, plan, jobs}: mode 'closed' = today's day closed (End day, nothing planned since); 'plan' = today has a plan (the day
  // runs); 'none' = no plan yet today. A loose item: Supplier invoices (invoice), Signed DOs (signedDo) or Just with me. A job / in-hand item: closed -> For
  // tomorrow; plan -> Deliver today while its delivery stop is on the plan with no status, else (skipped, not on the plan) For
  // tomorrow; none -> Deliver today when its job is pending, For tomorrow when parked.
  const GROUPS = ['Deliver today', 'For tomorrow', 'Just with me', 'Signed DOs', 'Supplier invoices'];
  function groupOf(it, ctx) {
    if (it.kind === 'loose') return it.invoice ? GROUPS[4] : it.signedDo ? GROUPS[3] : GROUPS[2];
    const c = ctx || {};
    if (c.mode === 'closed') return GROUPS[1];
    if (c.mode === 'plan') {
      const stop = ((c.plan && c.plan.stops) || []).find((s) => s && !s.fuel && (s.actions || []).some((a) => a.jobId === it.jobId && a.kind === 'deliver'));
      return stop && !stop.status ? GROUPS[0] : GROUPS[1];
    }
    const j = findJob(c.jobs, it.jobId);
    return j && j.status === 'parked' ? GROUPS[1] : GROUPS[0];
  }
  function groupBoard(items, ctx) {
    const by = {};
    (items || []).forEach((it) => { const g = groupOf(it, ctx); (by[g] = by[g] || []).push(it); });
    return GROUPS.filter((g) => by[g]).map((g) => ({ title: g, items: by[g] }));
  }

  // ---------- "Took back an item" (the customer did not accept an item at a delivery marked DONE) ----------
  // Candidates: every item of a collect -> deliver job (one per pickup, idx = pickup index) or an in-hand job (idx 'inhand') whose
  // delivery was marked done on today's open day (ctx.day, not closed; ctx.dateKey(ms) = its local date) and not taken back yet.
  // Errands and collect-only jobs give none. Newest delivery first. -> [{id, jobId, idx, item, notes, from, place, placeId, at (ISO)}]
  const takeBackId = (jobId, idx) => 'takeback_' + jobId + '_' + idx;
  function takeBackCandidates(state, ctx) {
    const day = ctx && ctx.day;
    if (!day || day.closed) return [];
    const nameOf = (ctx && ctx.nameOf) || ((id) => id);
    const dk = (ctx && ctx.dateKey) || ((ms) => isoOf(ms).slice(0, 10));
    const taken = new Set(((state && state.loose) || []).filter((x) => x && x.takenBack).map((x) => x.id));
    const out = [];
    ((state && state.jobs) || []).forEach((j) => {
      if (!j || j.errandPlaceId || !j.deliveryPlaceId || j.status !== 'done' || !j.doneAt) return;
      const t = toMs(j.doneAt);
      if (t == null || isNaN(t) || dk(t) !== day.date) return;
      const base = { jobId: j.id, notes: j.notes || '', place: nameOf(j.deliveryPlaceId), placeId: j.deliveryPlaceId, at: isoOf(t) };
      const pk = j.pickups || [];
      const add = (idx, item, from, colAt) => { const id = takeBackId(j.id, idx); if (!taken.has(id)) out.push(Object.assign({ id, idx, item: item || '', from: from || '' }, base, { colMs: toMs(colAt) })); };
      if (!pk.length) add('inhand', j.inHandItem || '', '', null);
      else pk.forEach((p, i) => add(i, p.item || '', nameOf(p.placeId), p.doneAt));
    });
    // equal DONE times (one stop, several jobs): oldest collection first (as the With you list), then the jobs' order
    const col = (c) => (c.colMs == null || isNaN(c.colMs) ? Infinity : c.colMs);
    return out.map((c, i) => ({ c, i })).sort((a, b) => (toMs(b.c.at) - toMs(a.c.at)) || (col(a.c) === col(b.c) ? 0 : col(a.c) < col(b.c) ? -1 : 1) || a.i - b.i)
      .map((x) => { const c = Object.assign({}, x.c); delete c.colMs; return c; });
  }
  // Apply one: a loose item with the driver again (additive fields only: takenBack). The stop, the plan, the proof are not touched.
  function takeBack(list, cand, atMs) {
    if (!cand || (list || []).some((x) => x.id === cand.id)) return list || [];
    return (list || []).concat([{ id: cand.id, item: cand.item || '', notes: cand.notes || '', collectedFrom: cand.from || '', collectedAt: isoOf(atMs != null ? atMs : Date.now()),
      status: 'with-me', takenBack: { jobId: cand.jobId, place: cand.place, at: cand.at } }]);
  }
  const undoTakeBack = (list, id) => (list || []).filter((x) => !(x.id === id && x.takenBack));
  // Undo of a delivery's DONE: its take-back items go (the job tracks the item again)
  const removeTakeBacks = (list, jobIds) => { const ids = new Set(jobIds || []); return (list || []).filter((x) => !(x.takenBack && ids.has(x.takenBack.jobId))); };
  // the second line of a taken-back item in With you: "not accepted at Carrier International · today 16:43"
  const takenBackLine = (tb, nowMs) => 'not accepted at ' + (tb.place || '') + (tb.at ? ' · ' + whenLabel(tb.at, nowMs) : '');

  const barLabel = (n) => 'With you: ' + n + (n === 1 ? ' item' : ' items');
  function whenLabel(v, nowMs) { // "today 14:05" / "yesterday 14:05" / "22 Nov 14:05"
    const ms = toMs(v);
    if (ms == null || isNaN(ms)) return '';
    const d = new Date(ms), n = new Date(nowMs != null ? nowMs : Date.now());
    const day0 = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const hm = Clock.hm(ms);
    const diff = Math.round((day0(n) - day0(d)) / 86400000);
    return (diff === 0 ? 'today' : diff === 1 ? 'yesterday' : d.getDate() + ' ' + MON[d.getMonth()]) + ' ' + hm;
  }

  // ---------- where an item was dropped ----------
  function distanceM(a, b) {
    const r = Math.PI / 180, dl = (b.lat - a.lat) * r, dg = (b.lng - a.lng) * r;
    const x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dg / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.sqrt(x));
  }
  // the saved place within 150 m of a good, fresh fix (the closest one), else null. places = object or array of {name, lat, lng}
  function nearestPlace(fix, places, radiusM) {
    if (!fix || fix.ok === false || fix.lat == null || fix.lng == null) return null;
    if (fix.accuracy != null && fix.accuracy > DROP_ACCURACY_M) return null;
    let best = null, bd = Infinity;
    (Array.isArray(places) ? places : Object.values(places || {})).forEach((p) => {
      if (!p || p.lat == null || p.lng == null) return;
      const d = distanceM(fix, p);
      if (d <= (radiusM != null ? radiusM : DROP_RADIUS_M) && d < bd) { best = p; bd = d; }
    });
    return best;
  }

  // ---------- the day summary (STILL WITH YOU / Dropped off) ----------
  // Loose-origin entries for the summary of a day that closes (or closed) at closeMs, over the local day [fromMs, toMs).
  // withYou: loose items with the driver at that moment, plus converted ones whose in-hand job was still to deliver then
  //   (jobId lets daylog.summarise skip a job the day's own rows already list); dropped: items dropped off that day.
  function summaryExtra(state, closeMs, fromMs, toMsEnd) {
    const jobs = (state && state.jobs) || [], loose = (state && state.loose) || [];
    const nameOf = (state && state.nameOf) || ((id) => id);
    const withYou = [], dropped = [];
    loose.forEach((x) => {
      const c = toMs(x.collectedAt);
      if (c != null && c > closeMs) return;
      const base = { jobId: null, looseId: x.id, loose: true, item: x.item || '', from: x.collectedFrom || '', fromAt: c, to: '', urgent: false };
      if (looseHeldAt(x, jobs, closeMs)) withYou.push(base);
      else if (x.status === 'converted') { // handed to an in-hand job before the close: it is still with the driver if that job was open then
        const j = findJob(jobs, x.convertedJobId);
        if (j && deliveryOpenAt(j, closeMs)) withYou.push(Object.assign(base, { jobId: j.id, to: nameOf(j.deliveryPlaceId) }));
      }
      if (x.status === 'dropped') {
        const d = toMs(x.droppedAt);
        if (d != null && d >= fromMs && d < toMsEnd) dropped.push({ item: x.item || '', t: d, place: String(x.droppedPlace || '').trim() || NO_PLACE, looseId: x.id });
      }
    });
    dropped.sort((a, b) => a.t - b.t);
    return { withYou, dropped };
  }

  // ---------- one-time backfill ----------
  // The local dates to look at: today and the most recent CLOSED day (days = [{date, closed}]).
  function backfillKeys(todayKey, days) {
    const closed = (days || []).filter((d) => d && d.closed && d.date).map((d) => d.date).sort();
    return uniq([todayKey].concat(closed.length ? [closed[closed.length - 1]] : []));
  }
  // A loose item for every collect-only job done on one of `keys` that has none yet. opts: {keys, dateKey(ms), nameOf(placeId),
  // rows: [{jobId, item, from, doneMs, notes}] (the day logs' completed collect-only rows: cover jobs since cleared)}.
  // -> {added: [items], list: the new list}. Idempotent: ids are loose_<jobId>.
  function backfill(state, opts) {
    const jobs = (state && state.jobs) || [];
    const list = ((state && state.loose) || []).slice();
    const has = (jobId) => list.some((x) => x.id === 'loose_' + jobId || x.sourceJobId === jobId);
    const added = [];
    jobs.forEach((j) => {
      if (!isCollectOnly(j) || j.status !== 'done' || !j.doneAt || has(j.id)) return;
      const t = toMs(j.doneAt);
      if (t == null || isNaN(t) || opts.keys.indexOf(opts.dateKey(t)) < 0) return;
      const it = looseFromJob(j, { nameOf: opts.nameOf, at: t });
      list.push(it); added.push(it);
    });
    (opts.rows || []).forEach((r) => {
      if (!r || !r.jobId || r.doneMs == null || has(r.jobId)) return;
      const it = { id: 'loose_' + r.jobId, item: r.item || '', notes: r.notes || '', collectedFrom: r.from || '', collectedAt: isoOf(r.doneMs), sourceJobId: r.jobId, status: 'with-me' };
      list.push(it); added.push(it);
    });
    return { added, list };
  }
  // Runs the backfill once over a WPStore-like store ({get,set}); stores the new items in "loose" and a flag. -> items, or null if done before.
  async function runBackfillOnce(store, state, opts, nowIso) {
    const flag = await store.get('meta', BACKFILL_FLAG);
    if (flag && flag.done) return null;
    const res = backfill(state, opts);
    for (const it of res.added) await store.set('loose', it.id, it);
    await store.set('meta', BACKFILL_FLAG, { done: true, at: nowIso, added: res.added.map((x) => x.id) });
    return res.added;
  }

  // ---------- Export / Import ----------
  const validItem = (x) => !!x && typeof x.id === 'string' && x.id && typeof x.item === 'string' && STATUS.indexOf(x.status) >= 0;
  const exportLoose = (list) => ({ looseItems: JSON.parse(JSON.stringify(list || [])) });
  // -> {present:false} for an export made before this store existed (keep the current one), else {present:true, items:[valid items]}
  function importLoose(data) {
    if (!data || !Array.isArray(data.looseItems)) return { present: false, items: [] };
    const defaults = { notes: '', collectedFrom: '', collectedAt: null, sourceJobId: null };
    return { present: true, items: data.looseItems.filter(validItem).map((x) => { const o = Object.assign({}, x); Object.keys(defaults).forEach((k) => { if (o[k] === undefined) o[k] = defaults[k]; }); return o; }) };
  }

  // ---------- run state ----------
  // The day is RUNNING (PLAN re-solves what is left instead of planning afresh): a plan exists, its day is not closed, and a stop is
  // done, reached or skipped, or a navigation tap has been made (a stop's navStartedAt, the end point's, or a nav event in the day log).
  function isDayRunning(plan, day) {
    if (!plan || !Array.isArray(plan.stops)) return false;
    if (day && day.closed) return false;
    if (plan.stops.some((s) => s && (s.status === 'done' || s.status === 'skipped' || s.reachedAt != null || s.navStartedAt != null))) return true;
    if (plan.endNavStartedAt != null) return true;
    return !!(day && (day.events || []).some((e) => e && e.type === 'nav'));
  }
  // The jobs PLAN solves on a running day: whatever a SKIPPED stop holds (its pickups, delivery or errand, by job and place) is left
  // out, so PLAN never re-solves a skipped stop or adds its job again; only "Undo skip" brings it back. Returns copies; the stored
  // jobs are not touched. A job with nothing left to visit after that is dropped. No plan (or nothing skipped): the jobs as given.
  // Item 53: a job whose skipped pickups leave it with nothing collected and nothing else open today (skippedPk, no done pickup, no
  // openPk) is left out whole: its delivery leaves the solve too. Otherwise as before (the skipped pickups count as done in the copy,
  // the delivery stays: he may deliver what he has). A delivery line a skip took off a stop (that stop's skipHeld) is held too.
  function jobsForPlan(jobs, plan) {
    const stops = ((plan && plan.stops) || []).filter(Boolean);
    const skipped = stops.filter((s) => s.status === 'skipped' && !s.fuel);
    const skipHeld = [];
    stops.forEach((s) => (Array.isArray(s.skipHeld) ? s.skipHeld : []).forEach((x) => { if (x && x.action) skipHeld.push({ placeId: s.placeId, action: x.action }); }));
    if (!skipped.length && !skipHeld.length) return jobs;
    const base = (id) => (typeof id === 'string' && id.length > 2 && id.slice(-2) === '#2' ? id.slice(0, -2) : id); // a second visit '<place>#2' (solver.js)
    const held = (j, kind, pid) => skipped.some((s) => base(s.placeId) === pid && (s.actions || []).some((a) => a.jobId === j.id && a.kind === kind)) ||
      (kind === 'deliver' && skipHeld.some((x) => base(x.placeId) === pid && x.action.jobId === j.id && x.action.kind === 'deliver'));
    const out = [];
    (jobs || []).forEach((j) => {
      if (j.errandPlaceId) { if (!held(j, 'errand', j.errandPlaceId)) out.push(j); return; }
      const pk0 = j.pickups || [];
      const skippedPk = pk0.filter((p) => !p.done && held(j, 'pickup', p.placeId));
      const openPk = pk0.filter((p) => !p.done && !held(j, 'pickup', p.placeId));
      if (skippedPk.length && !pk0.some((p) => p.done) && !openPk.length) return; // item 53: nothing to deliver today
      const c = JSON.parse(JSON.stringify(j));
      c.pickups = (c.pickups || []).map((p) => (!p.done && held(j, 'pickup', p.placeId) ? Object.assign({}, p, { done: true }) : p));
      if (c.deliveryPlaceId && held(j, 'deliver', c.deliveryPlaceId)) c.deliveryPlaceId = null;
      if (c.pickups.some((p) => !p.done) || c.deliveryPlaceId) out.push(c);
    });
    return out;
  }
  // Item 53: "Skip for today" on a collection stop X (stops = today's plan stops, X already status 'skipped'; changed IN PLACE, on
  // the same tap). A job J with a pickup at X loses its delivery today ONLY when, after the skip, no pickup of J is collected and
  // no other pickup of J is still open (not done, not skipped) on the plan. Each pending stop C delivering such jobs: if every
  // action on C belongs to them, C is skipped too (skipBy = X's placeId); otherwise those delivery lines move to
  // C.skipHeld = [{action, by: X's placeId}]. -> [placeId of every stop changed]
  const baseKey = (id) => (typeof id === 'string' && id.length > 2 && id.slice(-2) === '#2' ? id.slice(0, -2) : id);
  function skipCascade(stops, placeId, jobs) {
    const all = (stops || []).filter(Boolean);
    const x = all.find((s) => s.placeId === placeId && s.status === 'skipped');
    if (!x || x.fuel) return [];
    const holds = (s, j, p) => !s.fuel && baseKey(s.placeId) === p.placeId && (s.actions || []).some((a) => a.jobId === j.id && a.kind === 'pickup');
    const gone = new Set();
    (x.actions || []).forEach((a) => {
      if (a.kind !== 'pickup' || gone.has(a.jobId)) return;
      const j = findJob(jobs, a.jobId);
      if (!j || j.errandPlaceId || !j.deliveryPlaceId || (j.status && j.status !== 'pending')) return;
      const pk = j.pickups || [];
      if (pk.some((p) => p.done)) return; // something collected: the delivery stays
      if (pk.some((p) => !p.done && all.some((s) => !s.status && holds(s, j, p)))) return; // another pickup still open today
      if (!pk.some((p) => !p.done && all.some((s) => s.status === 'skipped' && holds(s, j, p)))) return;
      gone.add(j.id);
    });
    const changed = [];
    if (!gone.size) return changed;
    all.forEach((s) => {
      if (s.status || s.fuel) return;
      const mine = (s.actions || []).filter((a) => a.kind === 'deliver' && gone.has(a.jobId));
      if (!mine.length) return;
      if ((s.actions || []).every((a) => gone.has(a.jobId))) { s.status = 'skipped'; s.skipBy = placeId; }
      else { s.actions = s.actions.filter((a) => mine.indexOf(a) < 0); s.skipHeld = (s.skipHeld || []).concat(mine.map((a) => ({ action: a, by: placeId }))); }
      changed.push(s.placeId);
    });
    return changed;
  }
  // Undo skip on X reverts exactly what its skip did (IN PLACE): stops skipped by it open again; delivery lines it held go back
  // on their (pending) stop. -> [placeId of every stop changed]
  function undoSkipCascade(stops, placeId) {
    const changed = [];
    (stops || []).forEach((s) => {
      if (!s) return;
      if (s.skipBy === placeId) { if (s.status === 'skipped') { delete s.status; changed.push(s.placeId); } delete s.skipBy; }
      if (!Array.isArray(s.skipHeld)) return;
      const back = s.skipHeld.filter((x) => x && x.by === placeId);
      if (!back.length) return;
      if (!s.status) { s.actions = (s.actions || []).concat(back.map((x) => x.action)); changed.push(s.placeId); }
      s.skipHeld = s.skipHeld.filter((x) => !(x && x.by === placeId));
      if (!s.skipHeld.length) delete s.skipHeld;
    });
    return changed;
  }
  // Item 53, DONE delivering what he has (doneSplit's partial): job J splits in two on that tap. J keeps the collected pickups (it
  // becomes done in the DONE); a new job (a copy of J: delivery place, urgent, rank, windows, notes, After, createdAt) holds ONLY
  // the pickups not collected, status 'pending', id J.id + '_rest' (+ a counter if taken), splitFrom J.id: it is what rolls to
  // tomorrow. idx = the indices of J's pickups that move. -> {jobs, job, rest, prev: J before the split} | null
  function splitRest(jobs, jobId, idx) {
    const list = jobs || [];
    const j = findJob(list, jobId);
    if (!j || !Array.isArray(idx) || !idx.length) return null;
    const ids = new Set(list.map((x) => x.id));
    let id = j.id + '_rest', n = 2;
    while (ids.has(id)) id = j.id + '_rest' + n++;
    const prev = JSON.parse(JSON.stringify(j));
    const rest = JSON.parse(JSON.stringify(j));
    rest.id = id;
    rest.pickups = rest.pickups.filter((p, k) => idx.indexOf(k) >= 0);
    rest.status = 'pending';
    rest.splitFrom = j.id;
    ['doneAt', 'proofId', 'firstStop', 'visit2'].forEach((k) => { delete rest[k]; });
    const job = Object.assign({}, j, { pickups: (j.pickups || []).filter((p, k) => idx.indexOf(k) < 0) });
    const out = [];
    list.forEach((x) => { if (x === j) out.push(job, rest); else out.push(x); });
    return { jobs: out, job, rest, prev };
  }
  // Undo of that DONE: the rest job goes, its pickups return to J (J's pickups as before the tap), J is pending again.
  // rec = {jobId, restId, pickups} -> jobs
  function mergeRest(jobs, rec) {
    if (!rec) return jobs || [];
    return (jobs || []).filter((x) => x.id !== rec.restId).map((x) => (x.id === rec.jobId
      ? Object.assign({}, x, { pickups: JSON.parse(JSON.stringify(rec.pickups || [])), status: 'pending', doneAt: null }) : x));
  }
  // The skip notice (Route #skipPrompt): OK acknowledges every stop skipped at that moment, by the stop's key (placeId: the identity
  // PLAN keeps a skipped stop by); the notice shows only while some skipped non-fuel stop is not acknowledged. Undo skip takes the
  // stop out of the set, so skipping it again shows the notice again. ack = [placeId] (kept on the plan, ctx.skipAck).
  const skippedIds = (plan) => ((plan && plan.stops) || []).filter((s) => s && s.status === 'skipped' && !s.fuel).map((s) => s.placeId);
  const skipNoticeDue = (plan, ack) => skippedIds(plan).some((id) => (ack || []).indexOf(id) < 0);
  const ackSkips = (plan, ack) => uniq((ack || []).concat(skippedIds(plan)));
  const unackSkip = (ack, placeId) => (ack || []).filter((id) => id !== placeId);

  // Cancel jobs on today's route: every pending stop loses those jobs' lines (pickups, delivery, errand); a pending stop left with
  // nothing is removed; done / skipped stops stay as they were. Returns a new plan (order follows the stops); the input is untouched.
  function cancelFromPlan(plan, jobIds) {
    const ids = new Set(jobIds || []);
    const stops = [];
    (plan.stops || []).forEach((s) => {
      if (s.status || s.fuel) { stops.push(s); return; }
      const acts = (s.actions || []).filter((a) => !ids.has(a.jobId));
      if (!acts.length && (s.actions || []).length) return;
      stops.push(acts.length === (s.actions || []).length ? s : Object.assign({}, s, { actions: acts }));
    });
    return Object.assign({}, plan, { stops, order: stops.map((s) => s.placeId) });
  }
  // What a cancelled job is called in the summary: its item and its place (the delivery, else the errand, else its last pickup).
  function cancelInfo(j, nameOf) {
    const nm = nameOf || ((id) => id);
    const pk = j.pickups || [];
    const item = j.errandPlaceId ? (j.notes || 'Errand') : (uniq(pk.map((p) => (p.item || '').trim()).filter(Boolean)).join(', ') || j.inHandItem || '');
    const pid = j.deliveryPlaceId || j.errandPlaceId || (pk.length ? pk[pk.length - 1].placeId : null);
    return { jobId: j.id, item, place: pid ? nm(pid) : '' };
  }
  // CANCEL jobs mid-day (Route card: SKIP -> Cancel job). state = {jobs, plan, loose}; ctx = {nameOf, at (ms)}.
  // Each job becomes status 'cancelled' (never pending again: PLAN never brings it back, End day never carries it); today's plan loses
  // its lines and any stop left empty (cancelFromPlan); an item already collected goes to the loose store (With you). Pure: returns
  // {jobs, plan, loose, cancelled:[{jobId, item, place}], prev} where prev is what undoCancel needs.
  function cancelJobs(state, ids, ctx) {
    const at = ctx && ctx.at != null ? ctx.at : Date.now();
    const want = new Set(ids || []);
    const prev = { jobs: {}, stops: state.plan ? JSON.parse(JSON.stringify(state.plan.stops || [])) : null, order: state.plan && state.plan.order ? state.plan.order.slice() : null, loose: (state.loose || []).slice() };
    let loose = (state.loose || []).slice();
    const cancelled = [];
    const jobs = (state.jobs || []).map((j) => {
      if (!want.has(j.id) || (j.status && j.status !== 'pending')) return j;
      prev.jobs[j.id] = JSON.parse(JSON.stringify(j));
      const c = Object.assign({}, j, { status: 'cancelled', cancelledAt: isoOf(at) });
      cancelled.push(cancelInfo(j, ctx && ctx.nameOf));
      loose = addForCancel(loose, j, { nameOf: ctx && ctx.nameOf, at });
      return c;
    });
    const done = cancelled.map((c) => c.jobId);
    const plan = state.plan ? cancelFromPlan(state.plan, done) : null;
    return { jobs, plan, loose, cancelled, prev };
  }
  // Undo of a cancel: the jobs, their stops and lines (the plan as it was) and the loose store come back. -> {jobs, plan, loose}
  function undoCancel(state, prev) {
    const jobs = (state.jobs || []).map((j) => (prev.jobs[j.id] ? JSON.parse(JSON.stringify(prev.jobs[j.id])) : j));
    const ids = new Set(Object.keys(prev.jobs));
    const had = new Set((prev.loose || []).map((x) => x.id));
    const loose = (state.loose || []).filter((x) => !(ids.has(x.sourceJobId) && !had.has(x.id)));
    const plan = state.plan && prev.stops ? Object.assign({}, state.plan, { stops: JSON.parse(JSON.stringify(prev.stops)), order: prev.order ? prev.order.slice() : prev.stops.map((s) => s.placeId) }) : state.plan;
    return { jobs, plan, loose };
  }
  // DONE on a card (the tap, or any other path that completes a stop): a delivery whose item is not collected yet is NOT done.
  // A deliver action is held when its job has a pickup that is not done and is not collected at this same stop by this DONE. Every
  // other action (pickups, errands, in-hand deliveries, deliveries already collected, just-collect jobs) completes as before.
  // stop = {placeId, actions}; jobs = [job]; nameOf(placeId) for the notice. -> {apply: [action], held: [action],
  // notice: '<item> (<pickup place>) — not collected yet, left open. Tap PLAN to schedule it.' | null}
  // Item 53 (skippedIds = the placeIds of the stops skipped on today's plan; optional): a delivery whose every not-collected pickup
  // is skipped today, with at least one pickup collected (or collected at this same stop), is delivered with what he has: it is
  // in apply as a copy naming only the collected items, and in partial = [{jobId, item0 (the line's own item), idx (J's pickups not
  // collected)}] (the DONE splits J: splitRest).
  function doneSplit(stop, jobs, nameOf, skippedIds) {
    const acts = (stop && stop.actions) || [];
    const base = (id) => (typeof id === 'string' && id.length > 2 && id.slice(-2) === '#2' ? id.slice(0, -2) : id);
    const here = base(stop && stop.placeId);
    const nm = nameOf || ((id) => id);
    const skippedSet = new Set((skippedIds || []).map(base));
    const apply = [], held = [], partial = [], lines = [];
    acts.forEach((a) => {
      const j = a.kind === 'deliver' ? findJob(jobs, a.jobId) : null;
      const collectsHere = (p) => p.placeId === here && acts.some((x) => x.kind === 'pickup' && x.jobId === a.jobId);
      const missing = j ? (j.pickups || []).filter((p) => !p.done && !collectsHere(p)) : [];
      if (!missing.length) { apply.push(a); return; }
      const got = (j.pickups || []).filter((p) => p.done || collectsHere(p));
      if (got.length && missing.every((p) => skippedSet.has(p.placeId))) { // item 53: deliver what he has
        const item = uniq(got.map((p) => (p.item || '').trim()).filter(Boolean)).join(', ');
        apply.push(Object.assign({}, a, { item: item || a.item }));
        partial.push({ jobId: a.jobId, item0: a.item, idx: (j.pickups || []).map((p, k) => (missing.indexOf(p) >= 0 ? k : -1)).filter((k) => k >= 0) });
        return;
      }
      held.push(a);
      const item = (a.item || '').trim() || uniq((j.pickups || []).map((p) => (p.item || '').trim()).filter(Boolean)).join(', ') || 'Item';
      lines.push(item + ' (' + uniq(missing.map((p) => nm(p.placeId))).join(' + ') + ') — not collected yet, left open.');
    });
    return { apply, held, partial, notice: lines.length ? lines.join(' ') + ' Tap PLAN to schedule it.' : null };
  }
  // A job deleted on the Plan tab: while the day is running and the job was in today's plan (a line on a stop of the current plan,
  // or in the day log's plan snapshot) and not finished, the day log records it exactly like Route -> Cancel job (a cancel event:
  // status "cancelled", no reason). Otherwise (no day running, not in today's plan, already done) nothing is logged: it is simply
  // deleted. o = {job, plan, day, running, nameOf} -> {jobId, item, place} | null
  function cancelOnDelete(o) {
    const j = o && o.job;
    if (!j || !o.running || !o.day || o.day.closed) return null;
    if (j.status && j.status !== 'pending' && j.status !== 'parked') return null;
    const onPlan = ((o.plan && o.plan.stops) || []).some((s) => (s.actions || []).some((a) => a.jobId === j.id));
    const inSnap = !!(o.day.jobsSnap && o.day.jobsSnap[j.id]);
    return onPlan || inSnap ? cancelInfo(j, o.nameOf) : null;
  }
  // The jobs a Route card holds (pending stop): one entry per job, in card order -> [{jobId, kinds:[...], item}]
  function jobsOnCard(stop) {
    const out = [];
    ((stop && stop.actions) || []).forEach((a) => {
      let r = out.find((x) => x.jobId === a.jobId);
      if (!r) { r = { jobId: a.jobId, kinds: [], item: '' }; out.push(r); }
      r.kinds.push(a.kind);
      if (!r.item && a.item) r.item = a.item;
    });
    return out;
  }
  // The Route tab of a closed day: today's record is closed and no PLAN / replan has been made since -> {closedAtMs}, else null.
  function closedRouteCard(day) {
    if (!day || !day.closed) return null;
    const evs = day.events || [];
    let lastEnd = -1;
    evs.forEach((e, i) => { if (e && e.type === 'endday') lastEnd = i; });
    const closedAt = toMs(day.closedAt != null ? day.closedAt : day.endedAt);
    const closedMs = closedAt != null && !isNaN(closedAt) ? closedAt : (lastEnd >= 0 ? toMs(evs[lastEnd].t) : null);
    if (closedMs == null) return null;
    const planned = evs.some((e, i) => e && (e.type === 'plan' || e.type === 'replan') && (lastEnd >= 0 ? i > lastEnd : toMs(e.t) > closedMs));
    return planned ? null : { closedAtMs: closedMs };
  }

  return {
    STATUS, DROP_RADIUS_M, NO_PLACE, isCollectOnly, looseFromJob, addForJob, removeForJob, looseForCancel, addForCancel, dropOff, undoDrop, setDropPlace, convert, looseHeldAt,
    signedDoId, addSignedDo, removeSignedDo, signedDoText, invoiceId, addInvoice, removeInvoice, invoiceText, handIn, undoHandIn,
    onBoard, barLabel, whenLabel, GROUPS, groupOf, groupBoard, takeBackId, takeBackCandidates, takeBack, undoTakeBack, removeTakeBacks, takenBackLine, distanceM, nearestPlace, summaryExtra, backfillKeys, backfill, runBackfillOnce, exportLoose, importLoose,
    skipNoticeDue, ackSkips, unackSkip,
    isDayRunning, jobsForPlan, skipCascade, undoSkipCascade, splitRest, mergeRest, closedRouteCard, cancelFromPlan, jobsOnCard, cancelInfo, cancelJobs, undoCancel, doneSplit, cancelOnDelete,
  };
});

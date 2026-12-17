/* Waypoint - editing a job (pure; node + browser, exports via module.exports or window.JobEdit).
 *
 * A job on the Plan tab can be changed in place: same id, same position in the list, same hold state, same carry-forward history,
 * same link to a loose "with you" item. The form of the Add job sheet is the one used (EDIT mode, pre-filled).
 *
 *   form = { mode: 'delivery' | 'errand',
 *            pickups: [{ref?, placeId, item}],   // ref = index of the pickup in the job it came from (none = a new pickup)
 *            deliveryPlaceId, inHandItem,
 *            errandPlaceId, dwellMin,            // '' = the place's own dwell (the caller passes placeDwell)
 *            notes, urgent, after, before }       // after / before = 'HH:MM' or ''
 *
 *   validate(form)                       -> error text or ''   (the one validation: Add job and Edit job)
 *   isEditable(job)                      -> false for a fully done job
 *   donePickups(job)                     -> the pickups already collected (read-only in the form)
 *   formOf(job)                          -> the form a job opens with
 *   updateJob(jobs, id, form, opts)      -> {ok:true, jobs (a new list, same order, same length), job, ignored:[...]} or {ok:false, error, jobs (unchanged)}
 *       opts.placeDwell(placeId) -> default dwell of an errand place
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.JobEdit = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const isDonePickup = (p) => !!(p && p.done);
  const isEditable = (j) => !!j && j.status !== 'done';
  const donePickups = (j) => (j.pickups || []).filter(isDonePickup);

  // The one validation of the job form (Add job and Edit job). Returns '' when the form is fine, else what is wrong.
  function validate(form, job) {
    if (form.mode === 'errand') return form.errandPlaceId ? '' : 'Pick the errand place';
    const done = job ? donePickups(job) : [];
    const entries = (form.pickups || []);
    if (entries.some((p) => !p.placeId && String(p.item || '').trim())) return 'A pickup has an item but no place';
    const places = entries.filter((p) => p.placeId).map((p) => p.placeId).concat(done.map((p) => p.placeId));
    if (!places.length && !form.deliveryPlaceId) return 'Add a pickup or a delivery place';
    if (form.deliveryPlaceId && places.includes(form.deliveryPlaceId)) return 'Pickup and delivery cannot be the same place';
    return '';
  }

  function formOf(job) {
    const errand = !!job.errandPlaceId;
    return {
      mode: errand ? 'errand' : 'delivery',
      pickups: (job.pickups || []).map((p, i) => ({ ref: i, placeId: p.placeId, item: p.item || '', done: !!p.done, doneAt: p.doneAt || null })),
      deliveryPlaceId: job.deliveryPlaceId || null, inHandItem: job.inHandItem || '',
      errandPlaceId: job.errandPlaceId || null, dwellMin: job.dwellMin != null ? String(job.dwellMin) : '',
      notes: job.notes || '', urgent: !!job.urgent, after: job.arriveAfter || '', before: job.arriveBefore || '',
      firstStop: !!job.firstStop,
      afterPlaces: afterOf(job),
      afterWhich: job.afterWhich === 'deliver' ? 'deliver' : 'collect',
      timeWhich: job.timeWhich === 'collect' ? 'collect' : 'deliver',
    };
  }

  // ---------- the time window's Collect | Deliver (road note 83): job.timeWhich ----------
  // Stored only as 'collect', and only on a job with a delivery place, a pickup place and a time (arriveAfter / arriveBefore); then
  // the window is kept at every pending pickup instead of at the delivery (solver.js), and the delivery has none (also once every
  // pickup is collected). Anything else = Deliver (no field), as before.
  // timeWhichFits(x): x is job-shaped ({deliveryPlaceId, pickups, arriveAfter, arriveBefore, errandPlaceId}).
  const timeWhichFits = (x) => !!(x && !x.errandPlaceId && x.deliveryPlaceId && (x.arriveAfter || x.arriveBefore)
    && (x.pickups || []).some((p) => p && p.placeId));
  // the new job or the edited job (already updated from the form) -> 'collect' | null
  const timeWhichToSave = (job, form) => (form && form.mode !== 'errand' && form.timeWhich === 'collect' && timeWhichFits(job) ? 'collect' : null);
  const timeCollects = (job) => job && job.timeWhich === 'collect' && timeWhichFits(job);
  // the Plan row's window text ('' = none): "after 2:00 pm · before 4:00 pm"; a Collect window starts "collect "
  const winLine = (job, hmText) => {
    const w = [job.arriveAfter && 'after ' + hmText(job.arriveAfter), job.arriveBefore && 'before ' + hmText(job.arriveBefore)].filter(Boolean).join(' · ');
    return w && timeCollects(job) ? 'collect ' + w : w;
  };

  // ---------- After (one day only): job.afterPlaces = [placeId] ----------
  // This entry's stop comes after the last visit today to each chosen place (solver.js afterRules). Stored only when not empty.
  const afterOf = (j) => (j && Array.isArray(j.afterPlaces) ? j.afterPlaces.filter((p, n, a) => typeof p === 'string' && p && a.indexOf(p) === n) : []);
  // every place of a job: its pickups (pending), delivery, errand
  const placesOfJob = (j) => (j.errandPlaceId ? [j.errandPlaceId]
    : (j.pickups || []).filter((p) => !p.done).map((p) => p.placeId).concat(j.deliveryPlaceId ? [j.deliveryPlaceId] : [])).filter(Boolean);
  // The choices of the After field: the places that have an open job or errand today (pending, not this entry), without this
  // entry's own places; a place already chosen stays listed so it can be cleared. -> [placeId] in first-seen order.
  function afterChoices(jobs, form, editId) {
    const own = new Set(form.mode === 'errand' ? [form.errandPlaceId]
      : (form.pickups || []).map((p) => p.placeId).concat([form.deliveryPlaceId]));
    const out = [];
    (jobs || []).forEach((j) => {
      if (j.id === editId || (j.status && j.status !== 'pending')) return;
      placesOfJob(j).forEach((p) => { if (!own.has(p) && out.indexOf(p) < 0) out.push(p); });
    });
    afterOf(form).forEach((p) => { if (!own.has(p) && out.indexOf(p) < 0) out.push(p); });
    return out;
  }
  // the form's chosen list, cleaned for saving (own places dropped)
  function afterToSave(form) {
    const own = new Set(form.mode === 'errand' ? [form.errandPlaceId] : (form.pickups || []).map((p) => p.placeId).concat([form.deliveryPlaceId]));
    return afterOf(form).filter((p) => !own.has(p));
  }
  // Collect or Deliver (job.afterWhich): stored only as 'deliver', and only when the form has a pickup place, a delivery place and
  // After places; anything else = Collect (no field). -> 'deliver' | null
  function afterWhichToSave(form) {
    if (form.mode === 'errand' || form.afterWhich !== 'deliver' || !form.deliveryPlaceId) return null;
    const hasPickup = (form.pickups || []).some((p) => p.placeId) || (form.donePickups || 0) > 0;
    return hasPickup && afterToSave(form).length ? 'deliver' : null;
  }
  // the Plan row's After text ('' = none): a job with pickups and a delivery -> "collect after X, Y" / "deliver after X, Y" (its
  // afterWhich); just collect -> "collect after ..."; in hand -> "deliver after ..."; an errand -> "after ..."
  const afterLine = (job, nameOf) => {
    const a = afterOf(job);
    if (!a.length) return '';
    const names = a.map(nameOf).join(', ');
    if (job.errandPlaceId) return 'after ' + names;
    const pk = (job.pickups || []).length > 0;
    if (!pk) return 'deliver after ' + names;
    if (!job.deliveryPlaceId) return 'collect after ' + names;
    return (job.afterWhich === 'deliver' ? 'deliver after ' : 'collect after ') + names;
  };

  // ---------- the Plan list, grouped by destination ----------
  // jobs = the pending jobs; stops = the last plan's stops [{placeId, actions: [{jobId, kind}], status?}] (or none).
  // A group = the delivery place; an errand = its errand place; no delivery and not an errand = the "Just collect" group (key null).
  // Groups in the order of the plan's first stop at their place; groups with no stop on the plan after, by their oldest job;
  // Just collect always last. Inside a group: the plan index of the job's first pending pickup stop, else its delivery (errand) stop;
  // jobs not on the plan last; ties and the rest by createdAt. -> [{place (placeId | null), jobs: [job]}]
  // Item 75 (block AC): a just-collect job whose pending pickup place is another job's group (a delivery or errand place) joins
  // that group, so everything done at one place sits under one header, as the Route tab merges it into one stop. With two such
  // pickups, the one whose place comes first on the plan wins (no plan: the first in the job's list). None: Just collect, as before.
  function planGroups(jobs, stops, opts) {
    const baseOf = (opts && opts.baseOf) || ((id) => String(id == null ? '' : id).split('#')[0]);
    const st = stops || [];
    const cAt = (opts && opts.atOf) || ((j) => String((j && j.createdAt) || '')); // Parked (road note 102): the park time
    const keyOf = (j) => (j.errandPlaceId ? j.errandPlaceId : j.deliveryPlaceId ? j.deliveryPlaceId : null);
    const firstAt = (place) => st.findIndex((s) => s && !s.fuel && baseOf(s.placeId) === place);
    const dests = new Set((jobs || []).map(keyOf).filter((k) => k != null));
    const joinKey = (j) => {
      const ps = (j.pickups || []).filter((p) => p && p.placeId && !p.done && dests.has(baseOf(p.placeId))).map((p) => baseOf(p.placeId));
      if (!ps.length) return null;
      const on = ps.map((p, i) => ({ p, i, at: firstAt(p) })).sort((x, y) => ((x.at < 0) - (y.at < 0)) || (x.at - y.at) || (x.i - y.i));
      return on[0].p;
    };
    const groups = new Map();
    (jobs || []).forEach((j) => { let k = keyOf(j); if (k == null) k = joinKey(j); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(j); });
    const has = (s, id, kinds) => (s.actions || []).some((a) => a.jobId === id && kinds.indexOf(a.kind) >= 0);
    const jobIdx = (j) => {
      const p = st.findIndex((s) => s && s.status !== 'done' && has(s, j.id, ['pickup']));
      if (p >= 0) return p;
      const d = st.findIndex((s) => s && has(s, j.id, ['deliver', 'errand']));
      return d >= 0 ? d : Infinity;
    };
    const byIdx = (a, b) => { const x = jobIdx(a), y = jobIdx(b); return (x === y ? 0 : x < y ? -1 : 1) || cAt(a).localeCompare(cAt(b)); };
    const out = [...groups.keys()].map((k) => {
      const list = groups.get(k).slice().sort(byIdx);
      const oldest = list.map(cAt).sort()[0] || '';
      return { place: k, jobs: list, at: k == null ? -1 : firstAt(k), oldest };
    });
    const rank = (g) => (g.place == null ? 2 : g.at >= 0 ? 0 : 1);
    out.sort((a, b) => (rank(a) - rank(b)) || (rank(a) === 0 ? a.at - b.at : a.oldest.localeCompare(b.oldest)));
    return out.map((g) => ({ place: g.place, jobs: g.jobs }));
  }

  // ---------- First stop (one entry at a time, for one day) ----------
  // The place a job's First stop pins: the errand place, its first pickup, or its delivery when it is deliver-only (solver.js
  // firstStopPlace is the planning rule; this one also names a stop already made, for the toast).
  function firstStopPlaceOf(j) {
    if (!j) return null;
    if (j.errandPlaceId) return j.errandPlaceId;
    const pk = j.pickups || [];
    return pk.length ? pk[0].placeId : (j.deliveryPlaceId || null);
  }
  // Turn First stop on (or off) for job `id`. On = every other job loses it. Returns {jobs (new list, same order), changedIds,
  // movedFrom (the job that had it, or null)}.
  function setFirstStop(jobs, id, on) {
    let movedFrom = null;
    const list = jobs.map((x) => {
      if (x.id === id) {
        if (!!x.firstStop === !!on) return x;
        const y = Object.assign({}, x);
        if (on) y.firstStop = true; else delete y.firstStop;
        return y;
      }
      if (on && x.firstStop) { if (x.status !== 'done') movedFrom = x; const y = Object.assign({}, x); delete y.firstStop; return y; }
      return x;
    });
    return { jobs: list, changedIds: list.filter((x, k) => x !== jobs[k]).map((x) => x.id), movedFrom };
  }
  // the toast when it moves: "First stop moved from Office to Carrier"
  const firstStopToast = (fromJob, toJob, nameOf) => 'First stop moved from ' + nameOf(firstStopPlaceOf(fromJob)) + ' to ' + nameOf(firstStopPlaceOf(toJob));

  // Edit job `id` of `jobs` from `form`. Nothing is changed unless it all validates.
  function updateJob(jobs, id, form, opts) {
    opts = opts || {};
    const i = jobs.findIndex((j) => j.id === id);
    if (i < 0) return { ok: false, error: 'Job not found', jobs };
    const old = jobs[i];
    if (!isEditable(old)) return { ok: false, error: 'A job that is done cannot be edited', jobs };
    const hasDone = donePickups(old).length > 0;
    if (hasDone && form.mode === 'errand') return { ok: false, error: 'A job with a part already done cannot become an errand', jobs };
    const err = validate(form, old);
    if (err) return { ok: false, error: err, jobs };

    const j = JSON.parse(JSON.stringify(old)); // keeps id, status (held stays held), createdAt, looseId, carriedFrom, carryReason, doneAt, ...
    const ignored = [];
    j.notes = String(form.notes || '').trim();
    j.arriveAfter = form.after || null;
    j.arriveBefore = form.before || null;

    if (form.mode === 'errand') {
      j.errandPlaceId = form.errandPlaceId;
      j.dwellMin = form.dwellMin === '' || form.dwellMin == null ? (opts.placeDwell ? opts.placeDwell(form.errandPlaceId) : 10) : Number(form.dwellMin);
      j.pickups = []; j.deliveryPlaceId = null; delete j.inHandItem;
      j.urgent = false; j.urgentRank = 0;
    } else {
      delete j.errandPlaceId; if (old.errandPlaceId) delete j.dwellMin;
      // the done pickups stay exactly as they were (a changed place / item for them is ignored); the pending ones follow the form
      const keep = donePickups(old);
      (form.pickups || []).forEach((p) => {
        const o = p.ref != null ? (old.pickups || [])[p.ref] : null;
        if (o && o.done && (p.placeId !== o.placeId || String(p.item || '').trim() !== String(o.item || '').trim())) ignored.push('pickup');
      });
      const fresh = (form.pickups || []).filter((p) => p.placeId && !((p.ref != null) && (old.pickups || [])[p.ref] && (old.pickups || [])[p.ref].done))
        .map((p) => ({ placeId: p.placeId, item: String(p.item || '').trim(), done: false }));
      j.pickups = keep.map((p) => Object.assign({}, p)).concat(fresh);
      j.deliveryPlaceId = form.deliveryPlaceId || null;
      if (!j.pickups.length) j.inHandItem = String(form.inHandItem || '').trim(); else delete j.inHandItem;
    }

    // urgent: switching it on = next rank; off = cleared and the rest renumbered 1..n (what the Urgent button does)
    let list = jobs.map((x, k) => (k === i ? j : x));
    const wantUrgent = form.mode !== 'errand' && !!form.urgent;
    if (wantUrgent && !old.urgent) {
      const max = Math.max(0, ...jobs.filter((x) => x.id !== id && x.urgent && x.status !== 'done').map((x) => x.urgentRank || 0));
      j.urgent = true; j.urgentRank = max + 1;
    } else if (!wantUrgent && old.urgent) {
      j.urgent = false; j.urgentRank = 0;
      const rest = list.filter((x) => x.urgent && x.status !== 'done').sort((a, b) => (a.urgentRank || 0) - (b.urgentRank || 0));
      const rank = new Map(rest.map((x, k) => [x.id, k + 1]));
      list = list.map((x) => (rank.has(x.id) && x.urgentRank !== rank.get(x.id) ? Object.assign({}, x, { urgentRank: rank.get(x.id) }) : x));
    } else if (wantUrgent) { j.urgent = true; j.urgentRank = old.urgentRank || 0; }
    else { j.urgent = false; j.urgentRank = 0; }
    list[i] = j;
    // First stop: as the form says (a form without the field keeps it); on = it leaves every other job
    // After: as the form says (a form without the field keeps it)
    if (form.afterPlaces != null) {
      const a = afterToSave(form);
      if (a.length) j.afterPlaces = a; else delete j.afterPlaces;
      // Collect / Deliver: as the form says (a form without the field keeps it); gone with the After places
      if (!a.length) delete j.afterWhich;
      else if (form.afterWhich != null) { if (afterWhichToSave(Object.assign({}, form, { donePickups: donePickups(old).length })) === 'deliver') j.afterWhich = 'deliver'; else delete j.afterWhich; }
    }
    // the time window's Collect | Deliver: as the form says (a form without the field keeps it); gone when it no longer fits
    if (form.timeWhich != null) { if (timeWhichToSave(j, form) === 'collect') j.timeWhich = 'collect'; else delete j.timeWhich; }
    else if (j.timeWhich && !timeWhichFits(j)) delete j.timeWhich;
    let movedFrom = null;
    if (form.firstStop != null) {
      if (form.firstStop) j.firstStop = true; else delete j.firstStop;
      if (form.firstStop) {
        const r = setFirstStop(list, id, true);
        movedFrom = r.movedFrom; list = r.jobs; list[i] = j;
      }
    }
    return { ok: true, jobs: list, job: j, ignored, movedFrom, changedIds: list.filter((x, k) => x !== jobs[k]).map((x) => x.id) };
  }

  return { validate, isEditable, donePickups, formOf, updateJob, firstStopPlaceOf, setFirstStop, firstStopToast, afterOf, afterChoices, afterToSave, afterWhichToSave, afterLine, planGroups, timeWhichFits, timeWhichToSave, timeCollects, winLine };
});

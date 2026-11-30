/* L-Tech Waypoint — summary.js
 * The day summary as ONE line per item (node + browser; pure: no DOM, no storage, no network). The End day summary and History ->
 * View summary show exactly this text, and SEND TO GROUP shares it (navigator.share({text})). Exports via module.exports (node) or
 * window.Summary. Depends on DayLog (day record) and OnBoard (what is with him at the day's end).
 *
 *   Day done 17:58 · 30 Nov
 *   6 stops · 149 km · 6 h 56 min out
 *
 *   Delivered            items delivered that day and not taken back: "• <item>: <from> → <to>" (from = the pickup place's name,
 *                        or "in hand"); by done time, then in-hand first, then older collection, then item name
 *   Collected only       collected that day and still with him at the end: "• <item>: <from> → with me", by collected time
 *   Still with me        the rest of With you at the end: "• <item> → <to> (tomorrow)", "• <item>", "• Signed DO: <customer>";
 *                        collected items oldest first, then in-hand items in the order added, then Signed DOs
 *   Not accepted         taken-back items: "• <item>: <from> → <place>" (the item is also under Still with me)
 *   Cancelled            jobs cancelled that day: "• <item>: <from> → <to>"
 * Empty groups are left out. Errands are not listed. A blank item reads "(item)".
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./daylog.js'), require('./onboard.js'));
  else root.Summary = factory(root.DayLog, root.OnBoard);
})(typeof self !== 'undefined' ? self : this, function (DayLog, OnBoard) {
  'use strict';

  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const GROUPS = ['Delivered', 'Collected only', 'Still with me', 'Not accepted', 'Cancelled'];
  const pad2 = (n) => (n < 10 ? '0' : '') + n;
  const ms = (v) => { if (v == null || v === '') return null; const t = typeof v === 'number' ? v : Date.parse(v); return isFinite(t) ? t : null; };
  const itemText = (x) => (String(x == null ? '' : x).trim() ? String(x).trim() : '(item)');
  const baseOf = (id) => String(id == null ? '' : id).split('#')[0];
  const SIGNED_PREFIX = /^Signed DO\s*-\s*/;

  // "Day done 17:58 · 30 Nov" (the record's end time, Malaysia / device-local time like every day key)
  function headLine(endMs) {
    if (endMs == null) return 'Day done';
    const d = new Date(endMs);
    return 'Day done ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ' · ' + d.getDate() + ' ' + MON[d.getMonth()];
  }
  // "6 stops · 149 km · 6 h 56 min out" (km whole; a blank km drops its segment, so does a blank time out)
  function totalsLine(stops, km, outMin) {
    const seg = [stops + (stops === 1 ? ' stop' : ' stops')];
    if (km != null && isFinite(km)) seg.push(Math.round(km) + ' km');
    if (outMin != null && isFinite(outMin)) { const m = Math.round(outMin); seg.push(Math.floor(m / 60) + ' h ' + pad2(m % 60) + ' min out'); }
    return seg.join(' · ');
  }

  // o = {jobs, places, loose, sum (DayLog.summarise of the day; computed when absent), nowMs (an open day's end: now)}
  // -> {endMs, stops, km, outMin, groups: {Delivered: [line], ...}}
  function build(day, o) {
    o = o || {};
    const jobs = o.jobs || [], places = o.places || {}, loose = o.loose || [];
    const sum = o.sum || DayLog.summarise(day, jobs, places);
    const jobMap = {}; jobs.forEach((j) => { if (j && j.id) jobMap[j.id] = j; });
    const placeOf = (id) => places[id] || (day.places || {})[id] || places[baseOf(id)] || (day.places || {})[baseOf(id)] || null;
    const nameOf = o.nameOf || ((id) => { const p = placeOf(id); return p ? String(p.name || '') : ''; });
    const snapOf = (id) => (day.jobsSnap || {})[id] || (jobMap[id] ? { id, pickups: (jobMap[id].pickups || []).map((p) => ({ placeId: p.placeId, item: p.item || '' })), deliveryPlaceId: jobMap[id].deliveryPlaceId || null, errandPlaceId: jobMap[id].errandPlaceId || null, inHandItem: jobMap[id].inHandItem || '' } : null);
    const groups = DayLog.doneGroups(day);
    const fuelKind = (e) => e.kind === 'fuel';
    const active = [].concat(...groups.map((g) => g.events)).filter((e) => !e.voided);
    const stops = groups.filter((g) => !g.events.some(fuelKind)).length;
    // the record's end time; an open day (the End day summary before Close day) ends now
    const endMs = ms(day.endedAt) != null ? ms(day.endedAt) : (o.nowMs != null ? o.nowMs : Date.now());
    const km = sum.km && sum.km.status === 'ok' ? sum.km.value : sum.km && sum.km.status === 'none' ? 0 : null;

    const cancelledIds = new Set((sum.cancelledRows || []).map((r) => r.jobId));
    const takeBacks = DayLog.takeBacksOf(day);
    const pickupEv = (jobId, item, placeId) => active.filter((e) => e.kind === 'pickup' && e.jobId === jobId && (item == null || (e.item || '') === (item || '')) && (placeId == null || baseOf(e.stopId) === baseOf(placeId))).pop() || null;
    const collectedMsOf = (jobId, p) => { const e = pickupEv(jobId, p.item, p.placeId); if (e) return ms(e.collectedAt || e.t); const lj = jobMap[jobId]; const lp = lj && (lj.pickups || []).find((q) => q.placeId === p.placeId && (q.item || '') === (p.item || '')); return lp ? ms(lp.doneAt) : null; };
    // the items of a job: one per pickup (from its place), or the in-hand item; idx = the take-back id's index
    const itemsOf = (jobId) => {
      const sn = snapOf(jobId);
      if (!sn) return [];
      if ((sn.pickups || []).length) return sn.pickups.map((p, i) => ({ jobId, idx: i, item: p.item, from: nameOf(p.placeId), inHand: false, collectedMs: collectedMsOf(jobId, p), to: sn.deliveryPlaceId ? nameOf(sn.deliveryPlaceId) : '' }));
      return [{ jobId, idx: 'inhand', item: sn.inHandItem, from: 'in hand', inHand: true, collectedMs: null, to: sn.deliveryPlaceId ? nameOf(sn.deliveryPlaceId) : '' }];
    };
    const takenBack = (it) => takeBacks.some((t) => t.jobId === it.jobId && (t.looseId ? t.looseId === OnBoard.takeBackId(it.jobId, it.idx) : (t.item || '') === (it.item || '')));

    // ---- Delivered ----
    const delivered = [];
    const dlEv = {};
    active.forEach((e) => { if (e.kind === 'deliver' && e.jobId) dlEv[e.jobId] = e; });
    Object.keys(dlEv).forEach((jobId) => {
      const e = dlEv[jobId], sn = snapOf(jobId);
      if (!sn || sn.errandPlaceId) return;
      const to = sn.deliveryPlaceId ? nameOf(sn.deliveryPlaceId) : nameOf(baseOf(e.stopId));
      itemsOf(jobId).forEach((it) => { if (!takenBack(it)) delivered.push(Object.assign({}, it, { to, doneMs: ms(e.t) })); });
    });
    delivered.sort((a, b) => (a.doneMs - b.doneMs) || ((b.inHand ? 1 : 0) - (a.inHand ? 1 : 0))
      || ((a.collectedMs == null ? Infinity : a.collectedMs) - (b.collectedMs == null ? Infinity : b.collectedMs)) || itemText(a.item).localeCompare(itemText(b.item)));

    // ---- Collected only: collected that day, not delivered that day, still with him at the end ----
    const looseOf = (jobId) => loose.find((x) => x && (x.sourceJobId === jobId || x.id === 'loose_' + jobId)) || null;
    const collectedOnly = [], coJobs = new Set();
    active.forEach((e) => {
      if (e.kind !== 'pickup' || !e.jobId || dlEv[e.jobId] || cancelledIds.has(e.jobId)) return;
      const sn = snapOf(e.jobId);
      if (sn && !sn.deliveryPlaceId) { const lo = looseOf(e.jobId); if (lo && !OnBoard.looseHeldAt(lo, jobs, endMs)) return; } // a just-collect item dropped off before the end
      if (collectedOnly.some((c) => c.jobId === e.jobId && (c.item || '') === (e.item || '') && c.stopId === baseOf(e.stopId))) return;
      collectedOnly.push({ jobId: e.jobId, item: e.item, from: nameOf(baseOf(e.stopId)), stopId: baseOf(e.stopId), t: ms(e.collectedAt || e.t) });
      coJobs.add(e.jobId);
    });
    collectedOnly.sort((a, b) => a.t - b.t);

    // ---- Still with me: the rest of With you at the end ----
    const board = OnBoard.onBoard({ jobs, loose, nameOf }, endMs);
    const looseById = {}; loose.forEach((x) => { if (x && x.id) looseById[x.id] = x; });
    const jobIndex = (id) => { const j = jobMap[id]; return j ? jobs.indexOf(j) : Infinity; };
    const createdOf = (id) => { const j = jobMap[id]; return j && j.createdAt ? String(j.createdAt) : ''; };
    const rest = board.filter((r) => {
      if (r.jobId && coJobs.has(r.jobId)) return false; // already under Collected only (a job's item, or a carried one)
      const lo = r.looseId ? looseById[r.looseId] : null;
      return !(r.kind === 'loose' && lo && lo.sourceJobId && coJobs.has(lo.sourceJobId) && !lo.takenBack);
    });
    const signed = rest.filter((r) => r.signedDo), inHand = rest.filter((r) => !r.signedDo && r.kind === 'inhand'), collected = rest.filter((r) => !r.signedDo && r.kind !== 'inhand');
    const byFrom = (a, b) => ((ms(a.fromAt) == null ? Infinity : ms(a.fromAt)) - (ms(b.fromAt) == null ? Infinity : ms(b.fromAt)));
    collected.sort(byFrom); signed.sort(byFrom);
    inHand.sort((a, b) => createdOf(a.jobId).localeCompare(createdOf(b.jobId)) || jobIndex(a.jobId) - jobIndex(b.jobId));
    const withLine = (r) => '• ' + itemText(r.item) + (r.to ? ' → ' + r.to + ' (tomorrow)' : '');
    const signedLine = (r) => { const lo = looseById[r.looseId] || {}; const c = String(r.item || '').replace(SIGNED_PREFIX, '').trim() || String(lo.collectedFrom || '').trim(); return '• Signed DO: ' + c; };

    // ---- Not accepted / Cancelled ----
    const notAccepted = takeBacks.map((t) => {
      const it = itemsOf(t.jobId).find((x) => (t.looseId ? OnBoard.takeBackId(t.jobId, x.idx) === t.looseId : (x.item || '') === (t.item || ''))) || { item: t.item, from: '' };
      const sn = snapOf(t.jobId);
      return '• ' + itemText(t.item || it.item) + ': ' + it.from + ' → ' + (sn && sn.deliveryPlaceId ? nameOf(sn.deliveryPlaceId) : t.place);
    });
    const cancelled = [];
    (sum.cancelledRows || []).forEach((r) => {
      if (r.type === 'errand') return;
      const its = itemsOf(r.jobId);
      if (!its.length) { cancelled.push('• ' + itemText(r.item) + ': ' + (r.from || '') + ' → ' + (r.to || '')); return; }
      its.forEach((it) => cancelled.push('• ' + itemText(it.item) + ': ' + it.from + ' → ' + it.to));
    });

    return {
      endMs, stops, km, outMin: sum.hoursOutMin,
      groups: {
        Delivered: delivered.map((d) => '• ' + itemText(d.item) + ': ' + d.from + ' → ' + d.to),
        'Collected only': collectedOnly.map((c) => '• ' + itemText(c.item) + ': ' + c.from + ' → with me'),
        'Still with me': collected.map(withLine).concat(inHand.map(withLine), signed.map(signedLine)),
        'Not accepted': notAccepted,
        Cancelled: cancelled,
      },
    };
  }
  // the whole text: the two head lines, a blank line, then each non-empty group (header + its lines), groups apart by a blank line
  function text(day, o) {
    const b = build(day, o);
    const blocks = GROUPS.filter((g) => b.groups[g].length).map((g) => [g].concat(b.groups[g]).join('\n'));
    return [headLine(b.endMs), totalsLine(b.stops, b.km, b.outMin)].join('\n') + (blocks.length ? '\n\n' + blocks.join('\n\n') : '');
  }

  return { GROUPS, headLine, totalsLine, build, text };
});

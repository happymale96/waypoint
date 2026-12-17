/* L-Tech Waypoint — summary.js
 * The day summary as ONE line per item (node + browser; pure: no DOM, no storage, no network). The End day summary and History ->
 * View summary show exactly this text, SEND TO GROUP shares it (navigator.share({text})) and Copy summary copies it. Exports via
 * module.exports (node) or window.Summary. Depends on DayLog (day record), OnBoard (what is with him at the day's end), Clock.
 *
 *   Day done 5:54 pm · 1 Dec
 *
 *   Delivered            items delivered that day and not taken back: "• <item> → <to>"; by done time, then in-hand first, then
 *                        older collection, then item name
 *   Collected only       a just-collect item (job with no delivery place) collected that day and still with him at the end:
 *                        "• <item> from <supplier>", by collected time
 *   Still with me        the rest of With you at the end: "• <item> → <to> (tomorrow)" (also an item collected that day for a delivery
 *                        not done that day), "• <item>", "• Signed DO: <customer>", "• Invoice: <supplier>"; collected items oldest
 *                        first, then in-hand items in the order added, then Signed DOs, then invoices oldest first
 *   Not accepted         taken-back items: "• <item> → <place>" (the item is also under Still with me)
 *   Cancelled            jobs cancelled that day: "• <item> → <to>"; a job with an active deliver event that day is never listed
 * Item 74 (block X): every line names a place by its SHORT name (the suffix dropped as before, then its first two words: "Halton
 * Group Asia Sdn Bhd & Halton Manufacturing" -> "Halton Group", "Tung Lim Press" -> "Tung Lim"); when two different places in the
 * same summary would share a short name, both keep their longer name. Items going to (or collected from) the same place share one
 * line, the place first, items joined by ", " in the order above: "• Halton Group: Fire extinguisher stand, Rubber wheel chock"
 * (Delivered), "• Eastern Press: Belt, Valve" (Collected only: collected there), "• CL Hardware (tomorrow): Ball, Seal" (Still with
 * me), "• Carrier International: Tape" (Not accepted, Cancelled); an item with no place stays "• <item>". On the screen (lines())
 * Still with me stays one line per item ("• CL Hardware (tomorrow): Ball"), so each can still be tapped; the group text (text())
 * joins those too. Signed DO / Invoice lines stay one per line. This replaces the per-item lines described above.
 * A line with no destination is just "• <item>". Empty groups are left out. Errands are not listed. A blank item reads "item from
 * <pickup place>" (a collected item), "item" (in hand; and on a Collected only line, which already says " from <place>").
 * lines() gives the screen text one line at a time (every group); a Still with me line carries ref {looseId | jobId} (the With you
 * row it came from). text() is what SEND TO GROUP shares and Copy summary copies: the same, without the Not accepted and Cancelled
 * groups and without the "• Invoice: ..." and "• Signed DO: ..." lines (item 64).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./daylog.js'), require('./onboard.js'), require('./clock.js'));
  else root.Summary = factory(root.DayLog, root.OnBoard, root.Clock);
})(typeof self !== 'undefined' ? self : this, function (DayLog, OnBoard, Clock) {
  'use strict';

  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const GROUPS = ['Delivered', 'Collected only', 'Still with me', 'Not accepted', 'Cancelled'];
  const pad2 = (n) => (n < 10 ? '0' : '') + n;
  const ms = (v) => { if (v == null || v === '') return null; const t = typeof v === 'number' ? v : Date.parse(v); return isFinite(t) ? t : null; };
  // road note 106 (18 Dec): items in the summary (screen and group text) are the short form; notion.js is read when it is called
  // (it loads after this file in the page; in node it is required). The CSV (daylog.js) keeps the stored text.
  const itemShort = (x) => { const N = typeof module === 'object' && module.exports ? require('./notion.js') : (typeof self !== 'undefined' ? self : this).Notion; return N && N.shortItem ? N.shortItem(x) : String(x).trim(); };
  const itemText = (x) => (String(x == null ? '' : x).trim() ? itemShort(x) : '(item)');
  const baseOf = (id) => String(id == null ? '' : id).split('#')[0];
  const SIGNED_PREFIX = /^Signed DO\s*-\s*/;
  const INVOICE_PREFIX = /^Invoice:\s*/;
  // DISPLAY-only (block H): a place name in a text line drops a trailing company suffix (Sdn Bhd / Sdn. Bhd. / S/B / Bhd), the same
  // rule as daylog.js clean() and the app's dName(); a name that is only the suffix ("Sdn Bhd", which the regex alone would cut to
  // "Sdn") stays as it is. Item names and stored names are untouched.
  const SUFFIX_RE = /[\s,]+(?:sdn\.?\s*bhd\.?|s\/b\.?|bhd\.?)\s*$/i;
  const ONLY_SUFFIX_RE = /^\s*(?:sdn\.?\s*bhd\.?|s\/b\.?|bhd\.?)\s*$/i;
  const pName = (n) => { const s = String(n == null ? '' : n); if (ONLY_SUFFIX_RE.test(s)) return s; const t = s.replace(SUFFIX_RE, '').trim(); return t || s; };
  // item 74: a place's short name = its first two words after the suffix is dropped ("Tung Lim Press" -> "Tung Lim"); one or two
  // words stay as they are. shortener(names) -> a function that gives each name its short form, except where two different names
  // in the list would share one: those keep pName.
  const short2 = (n) => { const p = pName(n); const w = p.split(/\s+/).filter(Boolean); return w.length > 2 ? w.slice(0, 2).join(' ') : p; };
  function shortener(names) {
    const by = {};
    names.filter(Boolean).forEach((n) => { const p = pName(n), k = short2(n).toLowerCase(); (by[k] = by[k] || new Set()).add(p); });
    return (n) => { if (!n) return ''; const k = short2(n).toLowerCase(); return by[k] && by[k].size > 1 ? pName(n) : short2(n); };
  }
  // joinBy(list, keyOf, itemOf) -> [{key, items}] in the order each key first appears; items in list order (item 74)
  function joinBy(list, keyOf, itemOf) {
    const out = [], at = {};
    list.forEach((x) => { const k = keyOf(x); if (!(k in at)) { at[k] = out.length; out.push({ key: k, items: [] }); } out[at[k]].items.push(itemOf(x)); });
    return out;
  }
  // an item's words: its name, else "item from <place>" (a collected item: from = its pickup place's name), else "item"
  const named = (item, from) => (String(item == null ? '' : item).trim() ? String(item).trim() : from ? 'item from ' + pName(from) : 'item');
  const toLine = (item, to, from) => '• ' + named(item, from) + (to ? ' → ' + pName(to) : '');

  // "Day done 5:54 pm · 1 Dec" (the record's end time, Malaysia / device-local time like every day key)
  function headLine(endMs) {
    if (endMs == null) return 'Day done';
    const d = new Date(endMs);
    return 'Day done ' + Clock.hm(endMs) + ' · ' + d.getDate() + ' ' + MON[d.getMonth()];
  }
  // "6 stops · 149 km · 6 h 56 min out" (km whole; a blank km drops its segment, so does a blank time out). No longer in the text.
  function totalsLine(stops, km, outMin) {
    const seg = [stops + (stops === 1 ? ' stop' : ' stops')];
    if (km != null && isFinite(km)) seg.push(Math.round(km) + ' km');
    if (outMin != null && isFinite(outMin)) { const m = Math.round(outMin); seg.push(Math.floor(m / 60) + ' h ' + pad2(m % 60) + ' min out'); }
    return seg.join(' · ');
  }

  // o = {jobs, places, loose, sum (DayLog.summarise of the day; computed when absent), nowMs (an open day's end: now)}
  // -> {endMs, stops, km, outMin, groups: {Delivered: [line], ...}, refs: {'Still with me': [{looseId?, jobId?} | null]}}
  function build(day, o) {
    o = o || {};
    const jobs = o.jobs || [], places = o.places || {}, loose = o.loose || [];
    const sum = o.sum || DayLog.summarise(day, jobs, places);
    const jobMap = {}; jobs.forEach((j) => { if (j && j.id) jobMap[j.id] = j; });
    const placeOf = (id) => places[id] || (day.places || {})[id] || places[baseOf(id)] || (day.places || {})[baseOf(id)] || null;
    const nameOf = o.nameOf || ((id) => { const p = placeOf(id); return p ? String(p.name || '') : ''; });
    // item 74: short place names; a clash is judged against every place he has (and the day's own list)
    const vals = (m) => Object.keys(m || {}).map((k) => m[k] && m[k].name);
    const shortOf = shortener(vals(places).concat(vals(day.places)));
    const nmd = (item, from) => (String(item == null ? '' : item).trim() ? itemShort(item) : from ? 'item from ' + shortOf(from) : 'item');
    // one line per place, the place first: "• <place>: a, b" (tail after the place, e.g. " (tomorrow)"); no place: "• a, b"
    const joinTo = (list, itemOf, toOf, tail) => joinBy(list, (x) => shortOf(toOf(x) || ''), itemOf).map((g) => '• ' + (g.key ? g.key + (tail || '') + ': ' : '') + g.items.join(', '));
    const snapOf = (id) => (day.jobsSnap || {})[id] || (jobMap[id] ? { id, pickups: (jobMap[id].pickups || []).map((p) => ({ placeId: p.placeId, item: p.item || '' })), deliveryPlaceId: jobMap[id].deliveryPlaceId || null, errandPlaceId: jobMap[id].errandPlaceId || null, inHandItem: jobMap[id].inHandItem || '' } : null);
    const groups = DayLog.doneGroups(day);
    const fuelKind = (e) => e.kind === 'fuel';
    const active = [].concat(...groups.map((g) => g.events)).filter((e) => !e.voided);
    const stops = groups.filter((g) => !g.events.some(fuelKind)).length;
    // the record's end time; an open day (the End day summary before Close day) ends now
    const endMs = ms(day.endedAt) != null ? ms(day.endedAt) : (o.nowMs != null ? o.nowMs : Date.now());
    const km = sum.km && sum.km.status === 'ok' ? sum.km.value : sum.km && sum.km.status === 'none' ? 0 : null;

    const takeBacks = DayLog.takeBacksOf(day);
    const pickupEv = (jobId, item, placeId) => active.filter((e) => e.kind === 'pickup' && e.jobId === jobId && (item == null || (e.item || '') === (item || '')) && (placeId == null || baseOf(e.stopId) === baseOf(placeId))).pop() || null;
    const collectedMsOf = (jobId, p) => { const e = pickupEv(jobId, p.item, p.placeId); if (e) return ms(e.collectedAt || e.t); const lj = jobMap[jobId]; const lp = lj && (lj.pickups || []).find((q) => q.placeId === p.placeId && (q.item || '') === (p.item || '')); return lp ? ms(lp.doneAt) : null; };
    // the items of a job: one per pickup, or the in-hand item; idx = the take-back id's index
    const itemsOf = (jobId) => {
      const sn = snapOf(jobId);
      if (!sn) return [];
      if ((sn.pickups || []).length) return sn.pickups.map((p, i) => ({ jobId, idx: i, item: p.item, inHand: false, collectedMs: collectedMsOf(jobId, p), to: sn.deliveryPlaceId ? nameOf(sn.deliveryPlaceId) : '', from: p.placeId ? nameOf(p.placeId) : '' }));
      return [{ jobId, idx: 'inhand', item: sn.inHandItem, inHand: true, collectedMs: null, to: sn.deliveryPlaceId ? nameOf(sn.deliveryPlaceId) : '' }];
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

    // ---- Collected only: a just-collect item collected that day, still with him at the end ----
    const cancelledIds = new Set((sum.cancelledRows || []).map((r) => r.jobId));
    const looseOf = (jobId) => loose.find((x) => x && (x.sourceJobId === jobId || x.id === 'loose_' + jobId)) || null;
    const collectedOnly = [], coJobs = new Set();
    active.forEach((e) => {
      if (e.kind !== 'pickup' || !e.jobId || dlEv[e.jobId] || cancelledIds.has(e.jobId)) return;
      const sn = snapOf(e.jobId);
      if (!sn || sn.deliveryPlaceId || sn.errandPlaceId) return; // collect -> deliver: under Still with me ("(tomorrow)")
      const lo = looseOf(e.jobId);
      if (lo && !OnBoard.looseHeldAt(lo, jobs, endMs)) return; // dropped off (or handed on) before the end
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
      if (r.jobId && coJobs.has(r.jobId)) return false; // already under Collected only
      const lo = r.looseId ? looseById[r.looseId] : null;
      return !(r.kind === 'loose' && lo && lo.sourceJobId && coJobs.has(lo.sourceJobId) && !lo.takenBack);
    });
    const signed = rest.filter((r) => r.signedDo), invoices = rest.filter((r) => r.invoice);
    const inHand = rest.filter((r) => !r.signedDo && !r.invoice && r.kind === 'inhand'), collected = rest.filter((r) => !r.signedDo && !r.invoice && r.kind !== 'inhand');
    const byFrom = (a, b) => ((ms(a.fromAt) == null ? Infinity : ms(a.fromAt)) - (ms(b.fromAt) == null ? Infinity : ms(b.fromAt)));
    collected.sort(byFrom); signed.sort(byFrom); invoices.sort(byFrom);
    inHand.sort((a, b) => createdOf(a.jobId).localeCompare(createdOf(b.jobId)) || jobIndex(a.jobId) - jobIndex(b.jobId));
    const withLine = (r) => '• ' + (r.to ? shortOf(r.to) + ' (tomorrow): ' : '') + nmd(r.item, r.kind === 'inhand' ? '' : r.from);
    const signedLine = (r) => { const lo = looseById[r.looseId] || {}; const c = String(r.item || '').replace(SIGNED_PREFIX, '').trim() || String(lo.collectedFrom || '').trim(); return '• Signed DO: ' + shortOf(c); };
    const invoiceLine = (r) => { const lo = looseById[r.looseId] || {}; const s = String(lo.collectedFrom || '').trim() || String(r.item || '').replace(INVOICE_PREFIX, '').trim(); return '• Invoice: ' + shortOf(s); };
    const stillRows = collected.concat(inHand, signed, invoices);
    const stillText = collected.map(withLine).concat(inHand.map(withLine), signed.map(signedLine), invoices.map(invoiceLine));

    // ---- Not accepted / Cancelled ----
    const notAccepted = takeBacks.map((t) => {
      const it = itemsOf(t.jobId).find((x) => (t.looseId ? OnBoard.takeBackId(t.jobId, x.idx) === t.looseId : (x.item || '') === (t.item || ''))) || { item: t.item };
      const sn = snapOf(t.jobId);
      return { item: nmd(t.item || it.item, it.from), to: sn && sn.deliveryPlaceId ? nameOf(sn.deliveryPlaceId) : t.place };
    });
    const cancelled = [];
    (sum.cancelledRows || []).forEach((r) => {
      if (r.type === 'errand' || dlEv[r.jobId]) return; // a job delivered that day is never cancelled
      const its = itemsOf(r.jobId);
      if (!its.length) { cancelled.push({ item: nmd(r.item, ''), to: r.to || '' }); return; }
      its.forEach((it) => cancelled.push({ item: nmd(it.item, it.from), to: it.to }));
    });

    return {
      endMs, stops, km, outMin: sum.hoursOutMin,
      groups: {
        Delivered: joinTo(delivered, (d) => nmd(d.item, d.from), (d) => d.to),
        'Collected only': joinTo(collectedOnly, (c) => nmd(c.item, ''), (c) => c.from),
        'Still with me': stillText,
        'Not accepted': joinTo(notAccepted, (x) => x.item, (x) => x.to),
        Cancelled: joinTo(cancelled, (x) => x.item, (x) => x.to),
      },
      // the group text's Still with me (item 74): collected and in-hand items joined per destination, then the paper lines
      stillJoined: joinTo(collected.concat(inHand), (r) => nmd(r.item, r.kind === 'inhand' ? '' : r.from), (r) => r.to, ' (tomorrow)').concat(signed.map(signedLine), invoices.map(invoiceLine)),
      refs: { 'Still with me': stillRows.map((r) => (r.looseId ? { looseId: r.looseId } : r.jobId ? { jobId: r.jobId } : null)) },
    };
  }
  // the whole text one line at a time: [{text, group?, ref?}] - the head line, a blank line, then each non-empty group (header + its
  // lines), groups apart by a blank line
  // forGroup (text()): the Not accepted and Cancelled groups, the "• Invoice: ..." lines and (item 64) the "• Signed DO: ..." lines are
  // left out; the screen keeps them all
  const TEXT_LEFT_OUT = ['Not accepted', 'Cancelled'];
  const isInvoiceLine = (t) => /^• (Invoice|Signed DO): /.test(t); // the paper lines the office does not need in the text (item 64)
  function linesOf(day, o, forGroup) {
    const b = build(day, o);
    const out = [{ text: headLine(b.endMs) }];
    GROUPS.filter((g) => !(forGroup && TEXT_LEFT_OUT.indexOf(g) >= 0)).forEach((g) => {
      const src = forGroup && g === 'Still with me' ? b.stillJoined : b.groups[g];
      const rows = src.map((t, i) => ({ text: t, group: g, ref: (!forGroup && b.refs[g] && b.refs[g][i]) || null })).filter((r) => !(forGroup && isInvoiceLine(r.text)));
      if (!rows.length) return;
      out.push({ text: '' }, { text: g, group: g });
      rows.forEach((r) => out.push(r));
    });
    return out;
  }
  const lines = (day, o) => linesOf(day, o, false);
  function text(day, o) { return linesOf(day, o, true).map((l) => l.text).join('\n'); }

  return { GROUPS, headLine, totalsLine, build, lines, text, shortener };
});

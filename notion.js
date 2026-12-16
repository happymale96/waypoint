/* L-Tech Waypoint — notion.js (relay slice 1, the phone's side: "From Notion").
 * The relay passes the office's Notion rows along as typed; everything that understands them lives here, on the phone:
 * which saved place a text means (place names + the words he picked before), what the item is, which card to show, and what a
 * tap on Accept does. Nothing here adds, changes or removes a job by itself: app.js applies an outcome on his tap only.
 * Pure (node + browser) except fetchChanges. No staff name, customer name or status name is written in this file: a row's status
 * is read by its plain words (collect / send / put office / tomorrow).
 *   emptyState() / normaliseState(s)          the stored shape (meta "notion")
 *   match(text, places, aliases)              -> {ids, key, rest, sure}  longest known name first; two places = both listed
 *   kindOf(status)                            -> {kind: collectSend|collect|toOffice|send|other, tomorrow}
 *   guessOf(row, ctx)                         -> the card's guess (from / to / item / what is to pick / a typed job it matches)
 *   changeOf(job, row, ctx, pick)             -> what a CHANGED card's Accept would make of his job (only what differs)
 *   outcome(card, ctx)                        -> {op, job, jobId, link, unlink, learn, asks, missing, ...}  what Accept does
 *   merge(state, answer, ctx)                 -> {state, added, jobPatches}  the relay's answer folded into the cards
 *   rebuildLinks(state, jobs)                 links from the jobs' own notionPageId (a live job wins)
 *   learn(aliases, list)                      the picked words remembered
 *   decline / undoDecline / settle / setPick / record / recordOf / lineOf / routeOfJob / cleanAddress / fetchChanges / statusLine
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Notion = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const RECORDS_MAX = 200, CARDS_MAX = 120, POLL_MS = 120000;
  const SUFFIX_RE = /\b(sdn\.?\s*bhd\.?|s\/b|bhd\.?|berhad|plt|enterprise|trading)\b/gi;
  const STOP = new Set(['the', 'and', 'kedai', 'syarikat', 'home', 'office', 'pt', 'co', 'in', 'to', 'for', 'new']);

  const emptyState = () => ({ v: 1, since: 0, synced: false, cards: [], links: {}, aliases: {}, records: [], lastOk: 0, lastErr: '' });
  const copyCard = (c) => Object.assign({}, c, { row: Object.assign({}, c.row), pick: Object.assign({}, c.pick) }, c.was ? { was: Object.assign({}, c.was) } : {});
  function normaliseState(s) {
    const e = emptyState();
    if (!s || typeof s !== 'object') return e;
    const al = {};
    if (s.aliases && typeof s.aliases === 'object') Object.keys(s.aliases).forEach((k) => { if (Array.isArray(s.aliases[k])) al[k] = s.aliases[k].slice(); });
    return { v: 1, since: Number(s.since) || 0, synced: !!s.synced,
      cards: Array.isArray(s.cards) ? s.cards.filter((c) => c && c.id && c.row).map(copyCard) : [],
      links: s.links && typeof s.links === 'object' ? Object.assign({}, s.links) : {}, aliases: al,
      records: Array.isArray(s.records) ? s.records.slice(-RECORDS_MAX) : [], lastOk: Number(s.lastOk) || 0, lastErr: s.lastErr || '' };
  }

  // ---------- text ----------
  const strip = (s) => String(s == null ? '' : s).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  const normWord = (w) => String(w).toLowerCase().replace(/[^a-z0-9À-￿]+/g, '');
  const wordsOf = (s) => strip(s).split(/[\s,;:()\[\]|]+|\s-\s|\s*→\s*/).filter(Boolean);
  const norm = (s) => wordsOf(s).map(normWord).filter(Boolean).join(' ');
  const PREFIX_RE = /^in\s+office\b[\s:,-]*/i;
  // the office's own red "IN OFFICE" at the start of the Supplier text
  const prefixOf = (sup) => { const t = strip(sup); return PREFIX_RE.test(t) ? { inOffice: true, text: t.replace(PREFIX_RE, '') } : { inOffice: false, text: t }; };

  // The keys a place answers to: its whole name, its name without the company suffix or a bracketed part, its first two words
  // (all three sure) and its first word, which is sure only when it is the whole name: a shared first word alone never makes a place sure.
  function keysOfPlace(p) {
    const out = new Map();
    const add = (k, sure) => { if (k) out.set(k, out.get(k) || sure); };
    const full = norm(p.name);
    add(full, true);
    const bare = norm(String(p.name).replace(/\([^)]*\)/g, ' ').replace(SUFFIX_RE, ' '));
    add(bare, true);
    const w = bare.split(' ').filter(Boolean);
    if (w.length >= 2) add(w.slice(0, 2).join(' '), true);
    if (w.length && w[0].length >= 2 && !STOP.has(w[0])) add(w[0], w.length === 1);
    return [...out].map(([key, sure]) => ({ key, sure }));
  }
  function tableOf(places, aliases) {
    const t = new Map();
    const add = (k, id, sure) => { if (!k) return; if (!t.has(k)) t.set(k, new Map()); const m = t.get(k); m.set(id, !!(m.get(id) || sure)); };
    Object.values(places || {}).forEach((p) => { if (p && p.id && p.name) keysOfPlace(p).forEach((x) => add(x.key, p.id, x.sure)); });
    // a word he picked is never sure by itself: the place is filled in and its pick row stays, preselected (decision 2)
    Object.entries(aliases || {}).forEach(([k, ids]) => (ids || []).forEach((id) => { if (places && places[id]) add(k, id, false); }));
    return t;
  }
  // The longest key found in the text as whole words wins (more words first, then more letters, then the earlier one).
  function match(text, places, aliases) {
    const raw = wordsOf(text), nw = raw.map(normWord);
    const t = tableOf(places, aliases);
    let best = null;
    t.forEach((ids, key) => {
      const kw = key.split(' ');
      for (let i = 0; i + kw.length <= nw.length; i++) {
        let ok = true;
        for (let j = 0; j < kw.length; j++) if (nw[i + j] !== kw[j]) { ok = false; break; }
        if (!ok) continue;
        const cand = { key, ids: [...ids.keys()].sort(), at: i, n: kw.length, len: key.length, m: ids };
        if (!best || cand.n > best.n || (cand.n === best.n && (cand.len > best.len || (cand.len === best.len && cand.at < best.at)))) best = cand;
        break;
      }
    });
    if (!best) return { ids: [], key: '', rest: raw.join(' '), sure: false };
    return { ids: best.ids, key: best.key, rest: raw.filter((_, i) => i < best.at || i >= best.at + best.n).join(' '), sure: best.ids.length === 1 && best.m.get(best.ids[0]) === true };
  }

  // ---------- reading a row ----------
  function kindOf(status) {
    const s = norm(status);
    const tomorrow = /\b(tomorrow|tmrw|tmr)\b/.test(s);
    let kind = 'other';
    if (/\bput (in |to )?office\b/.test(s)) kind = 'toOffice';
    else if (/\bcollect\b/.test(s) && /\bsend\b/.test(s)) kind = 'collectSend';
    else if (/\bcollect\b/.test(s)) kind = 'collect';
    else if (/\bsend\b/.test(s)) kind = 'send';
    return { kind, tomorrow };
  }
  const officeOf = (places) => { const l = Object.values(places || {}).filter((p) => p && p.type === 'office'); l.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || String(a.name).localeCompare(String(b.name))); return l.length ? l[0].id : null; };
  const liveJob = (j) => !!j && (!j.status || j.status === 'pending' || j.status === 'parked');
  const finished = (j) => !!j && (j.status === 'done' || j.status === 'cancelled');
  const isCollectOnly = (j) => !!j && !j.errandPlaceId && !j.deliveryPlaceId && (j.pickups || []).length > 0;
  // a job whose item ended at the office: collected and delivered to the office (a put-office job)
  const isToOffice = (j, office) => !!j && !!office && !j.errandPlaceId && j.deliveryPlaceId === office && (j.pickups || []).length > 0 && j.pickups.every((p) => p.placeId !== office);
  const part = (m) => (m.ids.length === 1 ? { v: m.ids[0], ids: m.ids, soft: !m.sure } : { v: null, ids: m.ids, soft: false });
  const itemWords = (s) => new Set(norm(s).split(' ').filter((w) => w.length >= 3));
  const jobItemText = (j) => ((j.pickups || []).length ? j.pickups.map((p) => p.item || '').join(' ') : j.inHandItem || '');
  const itemsShare = (j, item) => { const t = norm(jobItemText(j)); if (!t) return false; const iw = itemWords(item); return t.split(' ').some((w) => iw.has(w)); };

  // ctx = {places, aliases, jobs, links}. The guess, before his picks:
  //   from / to: {v, ids, soft}  v = the place (null = to pick); soft = filled from a learned word or a first word: its row shows, preselected
  //   kind, tomorrow, inOffice, item, notes (a collect-only row: the Customer text), atPre ('office' when the office typed IN OFFICE),
  //   collectOnly, sf (the pickup came from the tracking number), fromBy ('supplier' | 'customer' | 'office' | 'sf'), sameJobId
  function guessOf(row, ctx) {
    ctx = ctx || {};
    const places = ctx.places || {}, aliases = ctx.aliases || {};
    const k = kindOf(row.status), office = officeOf(places);
    const px = prefixOf(row.supplier), sup = px.text;
    const g = { kind: k.kind, tomorrow: k.tomorrow, inOffice: px.inOffice, officeId: office, supText: sup, toText: strip(row.customer),
      from: { v: null, ids: [], soft: false }, to: { v: null, ids: [], soft: false }, item: sup, notes: '', atPre: null,
      collectOnly: k.kind === 'collect', sf: false, fromBy: null, sameJobId: null };
    const sure = (id) => ({ v: id, ids: [id], soft: false });
    const fromSupplier = () => {
      if (/^sf/i.test(strip(row.tracking))) { const m = match('sf', places, aliases); if (m.ids.length) { g.sf = true; g.fromBy = 'sf'; g.item = sup; const p = part(m); p.soft = false; return p; } }
      const m = match(sup, places, aliases);
      if (m.ids.length) { g.item = m.rest; g.fromBy = 'supplier'; }
      return part(m);
    };
    if (k.kind === 'send') { // in L-Tech's hands: at the office or with him; asked, preselected Office only when the office typed IN OFFICE
      g.atPre = px.inOffice && office ? 'office' : null;
      const m = match(sup, places, aliases); if (m.ids.length) g.item = m.rest; // the supplier's name is not part of the item
      g.to = part(match(row.customer, places, aliases));
    } else if (k.kind === 'toOffice') { // a put-office row: the IN OFFICE prefix is ignored for the guess (13:04: a typo or a late status)
      g.from = fromSupplier();
      if (office) g.to = sure(office);
    } else {
      if (px.inOffice && office) { g.from = sure(office); g.fromBy = 'office'; const m = match(sup, places, aliases); if (m.ids.length) g.item = m.rest; }
      else g.from = fromSupplier();
      if (k.kind === 'collect') { // collect only, delivered another day: no delivery place, the Customer text goes into the job's notes
        g.notes = g.toText;
        // the Customer text may name the place he collects from: offered as a choice in the pick row, never preselected
        if (!g.from.ids.length) { const m = match(row.customer, places, aliases); if (m.ids.length) { g.from = { v: null, ids: m.ids, soft: false }; g.fromBy = 'customer'; } }
      } else {
        g.to = part(match(row.customer, places, aliases));
        if (g.from.v && g.from.v === g.to.v) { g.from = { v: null, ids: [], soft: false }; g.fromBy = null; } // one place both sides: keep the customer, ask the pickup
      }
    }
    // a job he typed himself for the same work: offered, never assumed (a wrong match would swallow a delivery, a missed one only shows twice)
    const linked = new Set(Object.values(ctx.links || {}));
    const free = (j) => liveJob(j) && !j.notionPageId && !linked.has(j.id) && !j.errandPlaceId && itemsShare(j, g.item);
    const jobs = ctx.jobs || [];
    let same = null;
    if (k.kind === 'collect') {
      if (g.from.v) {
        const cand = jobs.filter((j) => free(j) && (j.pickups || []).some((p) => !p.done && p.placeId === g.from.v));
        const cust = part(match(row.customer, places, aliases)).v;
        same = cand.find((j) => !j.deliveryPlaceId) || cand.find((j) => cust && j.deliveryPlaceId === cust) || null;
      }
    } else if (k.kind === 'send') {
      if (g.to.v) same = jobs.find((j) => free(j) && j.deliveryPlaceId === g.to.v && (!(j.pickups || []).length || j.pickups.every((p) => p.placeId === office))) || null;
    } else if (g.to.v && g.from.v) {
      same = jobs.find((j) => free(j) && j.deliveryPlaceId === g.to.v && (j.pickups || []).some((p) => p.placeId === g.from.v)) || null;
    }
    if (same) g.sameJobId = same.id;
    return g;
  }
  // the CHANGED / REMOVED comparisons read a row without its IN OFFICE prefix only where the guess ignores it (a put-office row)
  const rowKey = (r) => { const k = kindOf(r.status).kind, px = prefixOf(r.supplier); return [norm(r.customer), norm(k === 'toOffice' ? px.text : r.supplier), norm(r.status)].join('|'); };
  const sameRow = (a, b) => !!a && !!b && rowKey(a) === rowKey(b);

  // ---------- a job as words ----------
  // "<pickup> → <delivery>" / "With you → <delivery>" / "<pickup> → With you" (collect only); a place still to pick reads "?"
  function routeOfJob(j, nameOf) {
    const n = (id) => (id ? nameOf(id) : '?');
    const pk = j.pickups || [];
    const from = pk.length ? pk.map((p) => n(p.placeId)).filter((x, i, a) => a.indexOf(x) === i).join(' + ') : 'With you';
    return from + ' → ' + (j.deliveryPlaceId ? n(j.deliveryPlaceId) : j.notionTo === null ? '?' : 'With you');
  }
  const itemOfJob = (j) => ((j.pickups || []).length ? j.pickups.map((p) => String(p.item || '').trim()).filter(Boolean).join(', ') : String(j.inHandItem || '').trim());
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const val = (pick, which, pre) => (pick && pick[which] !== undefined && pick[which] !== null ? pick[which] : pre);

  // ---------- a CHANGED card: only what differs between the row his job came from (job.notionRow) and the new row (decision 7) ----------
  // -> {job (as it would be after Accept), asks: {from?, to?, at?} (each {ids, pre}), missing: [part], noEffect}
  function changeOf(job, row, ctx, pick) {
    pick = pick || {};
    const c2 = { places: ctx.places, aliases: ctx.aliases };
    const gN = guessOf(row, c2), gO = job.notionRow ? guessOf(job.notionRow, c2) : null;
    const office = gN.officeId, p = clone(job), asks = {}, missing = [];
    const pk = p.pickups || [];
    const anyDone = pk.some((x) => x.done);
    const undone = pk.filter((x) => !x.done);
    // where it goes
    const toMoved = gO && (gO.to.v && gN.to.v ? gO.to.v !== gN.to.v : norm(gO.toText) !== norm(gN.toText));
    const deliveryChanged = !gN.collectOnly && (!gO ? gN.to.v !== job.deliveryPlaceId
      : gO.collectOnly || (gO.kind === 'toOffice') !== (gN.kind === 'toOffice') || toMoved);
    // 13:04: moved into collect only = delivered another day: the delivery comes off (the Customer text kept in the notes)
    if (gO && !gO.collectOnly && gN.collectOnly && p.deliveryPlaceId) { p.deliveryPlaceId = null; if (!String(p.notes || '').trim()) p.notes = gN.toText; }
    if (deliveryChanged) {
      const to = val(pick, 'to', gN.to.v);
      if (!gN.to.v || gN.to.soft) asks.to = { ids: gN.to.ids, pre: gN.to.soft ? gN.to.v : null };
      if (!to) missing.push('to');
      p.deliveryPlaceId = to || null;
      if (!to) p.notionTo = null; // draws "?" in the route line
    }
    // where it is collected: never touched once something was collected (decision 7)
    let target = null;
    if (!anyDone) {
      if (gN.kind === 'send' && (!gO || gO.kind !== 'send')) { // the item is now in L-Tech's hands
        asks.at = { pre: gN.atPre };
        const at = val(pick, 'at', gN.atPre);
        if (!at) missing.push('at');
        else if (at === 'office' && office) {
          if (undone.length) undone.forEach((x) => { x.placeId = office; });
          else { p.pickups = [{ placeId: office, item: p.inHandItem || '', done: false }]; delete p.inHandItem; }
        } else if (at === 'with') {
          if (pk.length) { p.inHandItem = itemOfJob(job); p.pickups = []; }
        }
      } else if (gN.kind !== 'send') {
        const two = (t) => norm(t).split(' ').slice(0, 2).join(' ');
        const fromChanged = !gO || gO.kind === 'send' || gO.from.v !== gN.from.v || (!gN.from.v && (gO.from.ids.join() !== gN.from.ids.join() || (!gN.from.ids.length && two(gO.supText) !== two(gN.supText))));
        if (fromChanged) {
          target = (gO && gO.from.v && undone.find((x) => x.placeId === gO.from.v)) || (undone.length === 1 ? undone[0] : null);
          if (target || !pk.length) {
            const from = val(pick, 'from', gN.from.v);
            if (!gN.from.v || gN.from.soft) asks.from = { ids: gN.from.ids, pre: gN.from.soft ? gN.from.v : null };
            if (!from) missing.push('from');
            if (target) target.placeId = from || null;
            else { p.pickups = [{ placeId: from || null, item: gN.item, done: false }]; delete p.inHandItem; }
          }
        }
      }
      // the item: replaced only where his job still holds the office's old words (his own words are kept)
      if (gO && norm(gO.item) !== norm(gN.item)) {
        const it = target || (gO.from.v && undone.find((x) => x.placeId === gO.from.v)) || (undone.length === 1 ? undone[0] : null);
        if (it && norm(it.item) === norm(gO.item)) it.item = gN.item;
        if (!(p.pickups || []).length && norm(p.inHandItem) === norm(gO.item)) p.inHandItem = gN.item;
      }
    }
    if (gN.tomorrow && !(gO && gO.tomorrow) && p.status === 'pending') p.status = 'parked';
    // 16 Dec 14:34: the office moved a tomorrow row to a today status: Accept brings his parked job into today (Decline keeps it parked)
    if (gO && gO.tomorrow && !gN.tomorrow && p.status === 'parked') p.status = 'pending';
    const strip2 = (j) => JSON.stringify(Object.assign({}, j, { notionRow: null, notionTo: undefined }));
    const noEffect = !Object.keys(asks).length && strip2(p) === strip2(job);
    return { job: p, asks, missing, noEffect, guess: gN };
  }

  // ---------- what Accept does (and what the card shows before it) ----------
  // ctx = {places, aliases, jobs, links, now, uid, itemAt(job) -> 'office'|'with'|null, looseOf(job) -> loose id still with him | null}
  function outcome(card, ctx) {
    const pick = card.pick || {}, places = ctx.places || {};
    const jobs = ctx.jobs || [];
    const job = card.jobId ? jobs.find((j) => j.id === card.jobId) || null : null;
    const nowIso = new Date(ctx.now || Date.now()).toISOString();
    if (card.kind === 'removed') {
      // decision 1: a finished job and its day record are never touched; the link leaves only if it still points at that job
      if (!job || !liveJob(job)) return { op: 'none', jobId: job ? job.id : null, job, asks: {}, missing: [], unlinkIf: card.jobId };
      return { op: 'remove', jobId: job.id, job, asks: {}, missing: [], unlinkIf: card.jobId };
    }
    if (card.kind === 'changed') {
      if (!job) return { op: 'none', asks: {}, missing: [] }; // he deleted the job: Accept only clears (12C)
      if (card.fromDone) { // a collection already done, and the office now says send it: deliver from where the item is (13:04, 14:55)
        if (job.status !== 'done') return { op: 'none', jobId: job.id, job, asks: {}, missing: [] }; // he un-did it: Accept only clears
        const g = guessOf(card.row, ctx);
        const sameJob = g.sameJobId && pick.same !== false ? jobs.find((x) => x.id === g.sameJobId) : null; // a delivery he typed already
        if (sameJob) return { op: 'link', jobId: sameJob.id, job: sameJob, link: { pageId: card.pageId, jobId: sameJob.id }, asks: {}, missing: [], learn: [], same: true, item: itemOfJob(job) };
        const pre = (ctx.itemAt ? ctx.itemAt(job) : null) || g.atPre, asks = { at: { pre } }, missing = [];
        const at = val(pick, 'at', pre), office = g.officeId;
        const to = val(pick, 'to', g.to.v);
        if (!g.to.v || g.to.soft) asks.to = { ids: g.to.ids, pre: g.to.soft ? g.to.v : null };
        if (!at || (at === 'office' && !office)) missing.push('at');
        if (!to) missing.push('to');
        const item = itemOfJob(job);
        const j = { id: ctx.uid('j'), pickups: [], deliveryPlaceId: to || null, notes: job.notes || '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null,
          status: g.tomorrow ? 'parked' : 'pending', doneAt: null, createdAt: nowIso, notionPageId: card.pageId, notionRow: Object.assign({}, card.row) };
        if (!to) j.notionTo = null;
        if (at === 'office' && office) j.pickups = [{ placeId: office, item, done: false }];
        else if (at === 'with') j.inHandItem = item;
        else j.pickups = [{ placeId: null, item, done: false }];
        const lo = ctx.looseOf ? ctx.looseOf(job) : null; if (lo) j.looseId = lo; // the item in the With you bar rides on this job either way
        return { op: 'add', jobId: j.id, job: j, link: { pageId: card.pageId, jobId: j.id }, asks, missing, learn: learnOf(g, pick, j, asks), was: job };
      }
      if (!liveJob(job)) return { op: 'none', jobId: job.id, job, asks: {}, missing: [] }; // decision 1: a done job only clears the card
      const ch = changeOf(job, card.row, ctx, pick);
      ch.job.notionRow = Object.assign({}, card.row);
      if (!ch.missing.length) delete ch.job.notionTo;
      return { op: 'update', jobId: job.id, job: ch.job, asks: ch.asks, missing: ch.missing, learn: learnOf(ch.guess, pick, ch.job, ch.asks), was: job };
    }
    // NEW
    const g = guessOf(card.row, ctx);
    const sameJob = g.sameJobId && pick.same !== false ? jobs.find((j) => j.id === g.sameJobId) : null;
    if (sameJob) return { op: 'link', jobId: sameJob.id, job: sameJob, link: { pageId: card.pageId, jobId: sameJob.id }, asks: {}, missing: [], learn: [], same: true, item: String(g.item || '').trim() };
    const asks = {}, missing = [], office = g.officeId;
    const from = val(pick, 'from', g.from.v), to = g.collectOnly ? null : val(pick, 'to', g.to.v);
    const j = { id: ctx.uid('j'), pickups: [], deliveryPlaceId: to || null, notes: g.notes || '', urgent: false, urgentRank: 0, arriveBefore: null, arriveAfter: null,
      status: g.tomorrow ? 'parked' : 'pending', doneAt: null, createdAt: nowIso, notionPageId: card.pageId, notionRow: Object.assign({}, card.row) };
    const item = String(g.item || '').trim();
    if (g.kind === 'send') {
      asks.at = { pre: g.atPre };
      const at = val(pick, 'at', g.atPre);
      if (at === 'office' && office) j.pickups = [{ placeId: office, item, done: false }];
      else if (at === 'with') j.inHandItem = item;
      else { missing.push('at'); j.pickups = [{ placeId: null, item, done: false }]; }
    } else {
      if (!g.from.v || g.from.soft) asks.from = { ids: g.from.ids, pre: g.from.soft ? g.from.v : null };
      if (!from) missing.push('from');
      j.pickups = [{ placeId: from || null, item, done: false }];
    }
    if (!g.collectOnly) {
      if (!g.to.v || g.to.soft) asks.to = { ids: g.to.ids, pre: g.to.soft ? g.to.v : null };
      if (!to) { missing.push('to'); j.notionTo = null; }
    }
    if (from && to && from === to && !missing.length) missing.push('same');
    const out = { op: 'add', jobId: j.id, job: j, link: { pageId: card.pageId, jobId: j.id }, asks, missing, learn: learnOf(g, pick, j, asks) };
    if (!missing.length) delete j.notionTo;
    return out;
  }
  // The words to remember after Accept (decision 2): the whole Customer text, or the Supplier text's first two words, for a place he
  // picked or a preselected place he kept (only a part the card asked about) — never a single word, never from a tracking number.
  function learnOf(g, pick, j, asks) {
    const out = [];
    const fromId = (j.pickups || []).length === 1 ? j.pickups[0].placeId : null;
    const fromText = g.fromBy === 'supplier' || g.fromBy === null || (g.fromBy === 'customer' && g.from.ids.indexOf(fromId) < 0); // the Supplier text named it
    if (fromId && asks.from && (pick.from !== undefined || g.from.soft) && fromText) {
      const w = norm(g.supText).split(' ').filter(Boolean);
      if (w.length >= 2) out.push({ key: w.slice(0, 2).join(' '), id: fromId });
    }
    if (j.deliveryPlaceId && asks.to && (pick.to !== undefined || g.to.soft)) {
      const w = norm(g.toText).split(' ').filter(Boolean);
      if (w.length >= 2) out.push({ key: w.join(' '), id: j.deliveryPlaceId });
    }
    return out;
  }
  // A word picked for two places keeps both and is never a filled-in guess again.
  function learn(aliases, list) {
    const out = {};
    Object.keys(aliases || {}).forEach((k) => { out[k] = aliases[k].slice(); });
    (list || []).forEach((l) => {
      if (!l || !l.key || !l.id || l.key.split(' ').length < 2 || l.key.length < 4) return;
      const cur = out[l.key] || [];
      if (cur.indexOf(l.id) < 0) out[l.key] = cur.concat([l.id]);
    });
    return out;
  }

  // ---------- links: from the jobs themselves (decision 3) ----------
  function rebuildLinks(state, jobs) {
    const removedFor = new Set(state.cards.filter((c) => c.kind === 'removed' && c.jobId).map((c) => c.jobId));
    const links = {};
    (jobs || []).forEach((j) => {
      if (!j || !j.notionPageId || removedFor.has(j.id)) return;
      const cur = links[j.notionPageId] && (jobs || []).find((x) => x.id === links[j.notionPageId]);
      const newer = (a, b) => String(a.createdAt || '') > String(b.createdAt || '');
      if (!cur || (!liveJob(cur) && liveJob(j)) || (!liveJob(cur) && !liveJob(j) && newer(j, cur))) links[j.notionPageId] = j.id; // a live job wins; among finished ones the newest
    });
    state.links = links;
    return state;
  }

  // ---------- the relay's answer -> cards ----------
  const cardId = (pageId, seq, kind) => 'n_' + String(pageId).replace(/[^a-z0-9]/gi, '').slice(-12) + '_' + seq + '_' + kind[0];
  const rowOf = (x) => ({ customer: x.customer || '', supplier: x.supplier || '', status: x.status || '', tracking: x.tracking || '' });
  // answer = {seq, first, ready, rows, tracking?} | {seq, first: false, ready, changes, tracking?}; ctx = {now, jobs, places, aliases}
  function merge(state, answer, ctx) {
    ctx = ctx || {};
    const st = normaliseState(state), now = ctx.now || Date.now(), jobs = ctx.jobs || [];
    if (!answer || answer.ready === false) return { state: st, added: 0, jobPatches: [] };
    rebuildLinks(st, jobs);
    const office = officeOf(ctx.places);
    let added = 0;
    const patches = [];
    const patch = (jobId, set) => { const p = patches.find((x) => x.jobId === jobId); if (p) Object.assign(p.set, set); else patches.push({ jobId, set }); };
    const jobOf = (id) => (id ? jobs.find((j) => j.id === id) || null : null);
    const cardsFor = (pageId) => st.cards.filter((c) => c.pageId === pageId);
    const drop = (pageId, keep) => { st.cards = st.cards.filter((c) => c.pageId !== pageId || (keep && keep(c))); };
    const push = (kind, pageId, x, extra) => { st.cards.push(Object.assign({ id: cardId(pageId, x.seq || 0, kind), pageId, kind, row: rowOf(x), at: x.at || now, state: 'open', pick: {} }, extra)); added++; };
    const c2 = { places: ctx.places, aliases: ctx.aliases };
    // a NEW card for a row no job carries: refreshed in place while open (picks cleared); a declined one comes back as NEW
    const newCard = (pageId, x) => {
      const open = cardsFor(pageId).find((c) => c.kind === 'new');
      const row = rowOf(x);
      if (open && sameRow(open.row, row)) { open.row = Object.assign({}, open.row, { supplier: row.supplier, customer: row.customer, tracking: row.tracking }); return; }
      if (open && open.state === 'open') { open.row = row; open.at = x.at || now; open.pick = {}; return; }
      drop(pageId, (c) => c.kind === 'removed');
      push('new', pageId, x);
    };
    // a change on a row his live job came from: a CHANGED card only when Accept would change the job (decisions 7, 8)
    const onLive = (job, x) => {
      const row = rowOf(x);
      const kept = cardsFor(job.notionPageId).find((c) => c.kind === 'changed' && sameRow(c.row, row)) || null;
      drop(job.notionPageId, (c) => c.kind === 'removed');
      if (job.notionRow && sameRow(job.notionRow, row)) { if (job.notionRow.tracking !== row.tracking) patch(job.id, { notionRow: row }); return; }
      const ch = changeOf(job, row, c2, {});
      if (ch.noEffect) { patch(job.id, { notionRow: row }); return; }
      if (kept) { st.cards.push(kept); return; }
      push('changed', job.notionPageId, x, { jobId: job.id });
    };
    // a change on a row whose job is finished: quiet (12B), except a done collection (just-collect, or put-office) the office now says
    // to send (13:04; 16 Dec 14:55): a send card, once per row, never when another job already carries the row
    const onDone = (job, x) => {
      const k = kindOf(x.status).kind;
      const others = jobs.some((o) => o.id !== job.id && o.notionPageId === job.notionPageId);
      if (k !== 'send' && k !== 'collectSend') { drop(job.notionPageId, (c) => !(c.fromDone && c.state === 'open')); return; } // the office took it back
      if (job.status === 'done' && (isCollectOnly(job) || isToOffice(job, office)) && !others) {
        if (cardsFor(job.notionPageId).some((c) => c.fromDone && sameRow(c.row, rowOf(x)))) return; // open or declined: never a second card
        drop(job.notionPageId);
        push('changed', job.notionPageId, x, { jobId: job.id, fromDone: true });
      }
    };
    // a row that left his statuses while his job was still open has a REMOVED card holding that job; once he has finished it,
    // the row coming back as send is the same case as a finished collection (14:55 rule)
    const doneHolder = (pageId) => { const rc = cardsFor(pageId).find((c) => c.kind === 'removed' && c.jobId); const j = rc ? jobOf(rc.jobId) : null; return j && j.status === 'done' ? j : null; };
    const onDoneVia = (job, x) => {
      const pageId = x.pageId, k = kindOf(x.status).kind;
      if ((isCollectOnly(job) || isToOffice(job, office)) && (k === 'send' || k === 'collectSend') && !jobs.some((o) => o.id !== job.id && o.notionPageId === pageId)) {
        if (cardsFor(pageId).some((c) => c.fromDone && sameRow(c.row, rowOf(x)))) return;
        drop(pageId);
        push('changed', pageId, x, { jobId: job.id, fromDone: true });
        st.links[pageId] = job.id;
        if (job.notionPageId !== pageId) patch(job.id, { notionPageId: pageId });
      } else newCard(pageId, x);
    };
    if (answer.first) {
      const rows = answer.rows || [], ids = new Set(rows.map((r) => r.pageId));
      const again = !!st.synced; // the very first list only adds cards; a later one also catches what the log no longer holds (decision 10)
      rows.forEach((r) => {
        const job = jobOf(st.links[r.pageId]);
        if (job) { // a row a job carries: quiet, done and cancelled too (decision 3)
          if (!job.notionRow) { patch(job.id, { notionRow: rowOf(r) }); return; }
          if (again && liveJob(job)) onLive(job, r);
          else if (again) onDone(job, r); // a send change the log no longer holds (decision 10)
          return;
        }
        const held = doneHolder(r.pageId);
        if (again && held) { onDoneVia(held, r); return; }
        if (cardsFor(r.pageId).some((c) => c.kind === 'removed')) return;
        newCard(r.pageId, r);
      });
      if (again) {
        st.cards = st.cards.filter((c) => !(c.kind === 'new' && !ids.has(c.pageId)));
        Object.keys(st.links).forEach((pageId) => {
          if (ids.has(pageId)) return;
          const job = jobOf(st.links[pageId]);
          if (!liveJob(job) || cardsFor(pageId).some((c) => c.kind === 'removed')) return;
          drop(pageId);
          push('removed', pageId, Object.assign({ seq: answer.seq }, job.notionRow || {}), { jobId: job.id });
          delete st.links[pageId];
        });
      }
      st.synced = true;
    } else {
      (answer.changes || []).slice().sort((a, b) => a.seq - b.seq).forEach((c) => {
        if (!(c.seq > st.since)) return;
        const job = jobOf(st.links[c.pageId]);
        if (c.kind === 'removed') {
          if (liveJob(job)) { drop(c.pageId); push('removed', c.pageId, c, { jobId: job.id, now: c.now || '' }); delete st.links[c.pageId]; } // decision 11: the link leaves at once
          else if (job) { drop(c.pageId); if (c.now === 'reused') { delete st.links[c.pageId]; patch(job.id, { notionPageId: null }); } } // 12B
          else { drop(c.pageId, (x) => x.kind === 'removed'); delete st.links[c.pageId]; }
        } else if (liveJob(job)) onLive(job, c);
        else if (job) onDone(job, c);
        else if (doneHolder(c.pageId)) onDoneVia(doneHolder(c.pageId), c);
        else newCard(c.pageId, c); // also a declined card: it comes back when the row's status, Customer or Supplier changes (15 Dec 17:47)
      });
    }
    // tracking numbers typed after a card exists reach that card (never a card by themselves)
    if (answer.tracking && typeof answer.tracking === 'object') st.cards.forEach((c) => { if (answer.tracking[c.pageId] != null) c.row.tracking = String(answer.tracking[c.pageId]); });
    st.since = Number(answer.seq) || 0;
    // the list keeps its last CARDS_MAX: declined cards go first, an open card never (12D)
    while (st.cards.length > CARDS_MAX) { const i = st.cards.findIndex((c) => c.state !== 'open'); if (i < 0) break; st.cards.splice(i, 1); }
    return { state: st, added, jobPatches: patches };
  }

  // ---------- his taps ----------
  const setCard = (state, id, f) => Object.assign({}, state, { cards: state.cards.map((c) => (c.id === id ? f(copyCard(c)) : c)) });
  const decline = (state, id, now) => setCard(state, id, (c) => { c.state = 'declined'; c.declinedAt = now; return c; });
  const undoDecline = (state, id) => setCard(state, id, (c) => { c.state = 'open'; delete c.declinedAt; return c; });
  const settle = (state, id) => Object.assign({}, state, { cards: state.cards.filter((c) => c.id !== id) });
  const setPick = (state, id, which, value) => setCard(state, id, (c) => { c.pick = Object.assign({}, c.pick, { [which]: value }); return c; });
  const openCount = (state) => (state && state.cards || []).filter((c) => c.state === 'open').length;
  function record(state, r) { return Object.assign({}, state, { records: (state.records || []).concat([r]).slice(-RECORDS_MAX) }); }
  const recordOf = (card, out, action, now, extra) => Object.assign({ at: new Date(now).toISOString(), action, kind: card.kind, pageId: card.pageId, row: card.row,
    guess: out ? { op: out.op, asks: out.asks, missing: out.missing, same: !!out.same } : null, pick: card.pick || {} }, extra);

  // ---------- the card's words ----------
  // NEW / CHANGED: the route and item as the job would be after Accept; CHANGED adds "was: <his job now>" when the route moves, and
  // " · now: <status>" after the route when only the status moved (14:34); REMOVED: his job as it is. A send card for a finished
  // collection reads NEW (TOMORROW), nothing in his plan moves (14:55).
  function lineOf(card, out, nameOf) {
    const tom = kindOf(card.row.status).tomorrow;
    const tag = card.state === 'declined' ? 'DECLINED' : card.kind === 'removed' ? 'REMOVED' : card.kind === 'changed' && !card.fromDone ? 'CHANGED' : tom ? 'TOMORROW' : 'NEW';
    const raw = 'Notion: ' + (strip(card.row.customer) || '—') + ' · ' + (strip(card.row.supplier) || '—');
    if (card.kind === 'removed') {
      const j = out && out.job;
      return { tag, route: j ? routeOfJob(j, nameOf) : strip(card.row.supplier) + ' → ' + strip(card.row.customer), line2: j ? itemOfJob(j) : '', was: '', raw };
    }
    const j = out.job;
    if (!j) return { tag, route: strip(card.row.supplier) + ' → ' + strip(card.row.customer), line2: '', was: '', raw };
    let route = routeOfJob(j, nameOf);
    if ((out.missing || []).indexOf('at') >= 0) route = '? → ' + route.split(' → ')[1];
    const line2 = out.same ? out.item : itemOfJob(j);
    let was = '';
    if (card.kind === 'changed' && !card.fromDone && out.was) {
      const before = routeOfJob(out.was, nameOf);
      if (before !== route) was = 'was: ' + before;
      const moved = !out.was.notionRow || norm(out.was.notionRow.status) !== norm(card.row.status);
      if (moved && (before === route || (out.was.status === 'parked' && j.status === 'pending'))) route += ' · now: ' + strip(card.row.status); // an unpark is always said
    }
    return { tag, route, line2, was, raw };
  }

  // ---------- the relay ----------
  // what he typed in Settings: https added when there is no scheme, http made https, anything after the host cut; '' when it is not an address
  function cleanAddress(s) {
    let t = String(s || '').trim();
    if (!t) return '';
    if (/^http:\/\//i.test(t)) t = 'https://' + t.slice(7);
    else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) t = 'https://' + t.replace(/^\/+/, '');
    const m = /^https:\/\/([^\s/?#@]+)/i.exec(t);
    if (!m || !/^[a-z0-9.-]+(:\d+)?$/i.test(m[1]) || !/\./.test(m[1])) return '';
    return 'https://' + m[1].toLowerCase();
  }
  async function fetchChanges(address, key, since) {
    const base = String(address || '').trim().replace(/\/+$/, '');
    if (!/^https:\/\/[^\s/]+$/i.test(base) || !key) return { ok: false, why: 'setup' };
    let res;
    try { res = await fetch(base + '/phone/changes?since=' + encodeURIComponent(Number(since) || 0), { headers: { authorization: 'Bearer ' + key }, cache: 'no-store' }); }
    catch (e) { return { ok: false, why: 'net' }; }
    if (res.status === 401 || res.status === 503) return { ok: false, why: 'key', status: res.status };
    if (!res.ok) return { ok: false, why: 'http', status: res.status };
    try { return { ok: true, answer: await res.json() }; } catch (e) { return { ok: false, why: 'http', status: res.status }; }
  }
  // relay 1B-2: tell the relay where to push. Sent again when the token or the relay address changes, or once a day.
  const TOKEN_EVERY_MS = 86400e3;
  const tokenDue = (sent, token, address, now) => !!token && (!sent || sent.token !== token || sent.address !== address || !(now - sent.at < TOKEN_EVERY_MS));
  async function sendToken(address, key, token) {
    const base = String(address || '').trim().replace(/\/+$/, '');
    if (!/^https:\/\/[^\s/]+$/i.test(base) || !key || !token) return { ok: false, why: 'setup' };
    let res;
    try { res = await fetch(base + '/phone/token', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify({ token: String(token) }), cache: 'no-store' }); }
    catch (e) { return { ok: false, why: 'net' }; }
    if (!res.ok) return { ok: false, why: res.status === 401 || res.status === 503 ? 'key' : 'http', status: res.status };
    try { const j = await res.json(); return j && j.ok ? { ok: true } : { ok: false, why: 'refused' }; } catch (e) { return { ok: false, why: 'http' }; }
  }
  const statusLine = (settings, state) => (!settings || !settings.relayAddress || !settings.relayKey || (state && state.lastErr === 'setup') ? 'Notion: not set up'
    : state && state.lastErr ? "Notion: can't reach the relay" : state && state.lastOk ? 'Notion: connected' : 'Notion: not set up');

  return { RECORDS_MAX, CARDS_MAX, POLL_MS, emptyState, normaliseState, strip, norm, prefixOf, keysOfPlace, match, kindOf, officeOf, guessOf, sameRow,
    changeOf, outcome, learn, rebuildLinks, merge, decline, undoDecline, settle, setPick, openCount, record, recordOf, lineOf, routeOfJob, itemOfJob,
    cleanAddress, fetchChanges, statusLine, TOKEN_EVERY_MS, tokenDue, sendToken };
});

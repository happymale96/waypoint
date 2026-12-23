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
 *   slice 2: desiredOf / plan / applyWrite / writeNote / endDayNotes / writeRow / ownRow   DONE writes the row status back (relay /phone/write)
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
  const withHim = (j) => !!j && !!j.deliveryPlaceId && (j.pickups || []).every((p) => p && p.done); // everything for this delivery is in his hands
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
    // road note 100 (17 Dec): the item only. rawItem = the text as earlier builds made it (jobs accepted before keep it; changeOf
    // compares with both). A quantity in the office's own text is cut from that text, so its commas and brackets stay.
    g.rawItem = g.item;
    g.item = qtyCut(sup) || itemOnly(g.item, g.to.v && places[g.to.v] ? places[g.to.v].name : '');
    return g;
  }
  // Road note 100 (17 Dec, his yes): the item text is the item only. qtyCut: from the first quantity ("1 pc", "6 pcs", "1 unit" …)
  // on, keeping a leading "URGENT" / "AFTER 8AM" / "BEFORE 10am"; null (no cut) when there is no quantity, when there are two or more
  // (a list of items), when nothing but an invoice number or a bracket follows it, or when the words before it do not look like a
  // company or a contact (cold reviews 17 Dec: "Festo Cylinder 1 pc Inv…", "Motor 1 unit urgent" must keep their item) - only a
  // company word (Sdn Bhd, Hardware, Electrical, Trading, Malaysia …) or a contact title (Ms, Mr, Encik …) before it allows the cut.
  // itemOnly: qtyCut, else a leading run of two or more words of the delivery place's name dropped; else the text as it was.
  const QTY_RE = /(^|\s)(\d+(?:\.\d+)?\s?(?:pcs?|units?|sets?|nos?|rolls?|box(?:es)?|pairs?|lots?|ea|ctns?|packs?|bags?|bottles?|btls?|tubes?|reels?)\.?)(?=[\s,;)]|$)/gi;
  const NAME_RE = /(^|[^a-z])(sdn|bhd|s\/b|enterprises?|trading|hardware|electrical|electric|engineering|malaysia|industr(?:y|ies|ial)|suppl(?:y|ies)|services|corp(?:oration)?|technolog(?:y|ies)|automation|machinery|resources|ms|mr|mrs|encik|puan|cik)([^a-z]|$)/i;
  const LEAD_RE = /^(?:(?:urgent|asap)\s+|(?:after|before)\s+\S+\s+)+/i;
  function qtyCut(text) {
    const t = String(text || '').trim();
    const all = [...t.matchAll(QTY_RE)];
    if (all.length !== 1) return null;
    const m = all[0], from = m.index + m[1].length;
    if (from === 0) return null; // nothing before the quantity: nothing to cut
    const after = t.slice(from + m[2].length);
    if (!after.split(/[\s,;()]+/).some((w) => /[a-z]{3,}/i.test(w) && !/^inv\d/i.test(w))) return null;
    const lead = (t.match(LEAD_RE) || [''])[0];
    // the company word or contact must sit right before the quantity (cold review 17 Dec: "Omron Malaysia relay 1 pc",
    // "Mitsubishi Electric servo motor 1 unit" keep their item): the last word is a company word, or the two last words are
    // a contact title and a name ("Ms Ann")
    const before = t.slice(lead.length, from).trim().split(/\s+/).filter(Boolean);
    const last = before[before.length - 1] || '', prev = before[before.length - 2] || '';
    if (!NAME_RE.test(last) && !/^(ms|mr|mrs|encik|puan|cik)\.?$/i.test(prev)) return null;
    return (lead + t.slice(from)).trim();
  }
  function itemOnly(text, destName) {
    const t = String(text || '').trim();
    const q = qtyCut(t);
    if (q) return q;
    const w = t.split(/\s+/), nw = w.map((x) => wordsOf(x).map(normWord).join(' ')), dn = wordsOf(destName).map(normWord);
    let k = 0;
    while (k < nw.length && k < dn.length && nw[k] === dn[k]) k++;
    if (k >= 2 && k < w.length) return w.slice(k).join(' ');
    return t;
  }
  // Road note 106 (18 Dec, his yes): the item as short as possible wherever he sees it or it is sent from the phone (Plan rows,
  // Route cards, With you, the proof sheet, the photo stamp, captions, the customer message, arrival notifications, toasts, the
  // day summary). The stored text, Notion, the edit sheet, the From Notion cards (they show what Accept stores) and the CSV keep it
  // whole; the relay's push shows the office's own text. Steps: an "Inv" number goes ("Inv 12345", "(INV-12345)"); a company or
  // contact before the one quantity goes (qtyCut, note 100); a part code (4+ characters mixing letters and digits, "X123ABC",
  // "ABC-50-40-Z") and a bracketed order number of 4+ digits go - only when two or more plain words stay, so "Brand Q123XYZ" keeps
  // its code (counted after the one quantity when there is one). Sizes, units, ranges, materials and standards stay ("5M", "ID63mm", "26”", "24VDC", "0-10bar", "2.5mm2", "SS304",
  // "RS232", "PT100", "CAT6", "PT1/4", "8AM"). A word before the quantity is never cut by this rule (cold review 18 Dec: it can be
  // a brand or the item). Blank in, blank out; a cut that leaves no plain word gives the text back. shortItems(list): the same per
  // item, but two items that would read the same while they differ keep their full text (cold review 18 Dec: bearings by size).
  const SI_INV = /(^|[\s,;])\(?inv\.?(?:\s*no\.?)?[\s.#:-]*\d{4,6}(?:[-/][0-9a-z]{1,3})?(?:\s*[,&/]\s*\d{4,6})*\)?(?=[\s,;.]|$)/gi;
  const SI_NUM = '\\d+(?:[.,/]\\d+)?';
  const SI_U = '(?:mm2|mm\\u00b2|mm|sqmm|cm|m|km|kg|g|mg|v|vdc|vac|mv|a|ka|ma|w|kw|kva|va|hp|hz|khz|rpm|bar|mbar|psi|kpa|mpa|l|ml|lpm|micron|um|c|f|ft|in|inch|"|\\u201d|\'|-?wire|p|core)';
  const SI_UNIT = new RegExp('^(?:id|od|dn|pn|m|g|r|rc|pt|npt|bsp|bspt|dc|ac)?' + SI_NUM + SI_U + '?(?:(?:-|~|x|\\u00d7)' + SI_NUM + SI_U + '?)*(?:pcs?|units?)?$', 'i');
  const SI_SPEC = /^(?:ss|sus)\d{3}l?$|^cat\d[a-z]?$|^rs\d{3}$|^pt\d{2,4}$|^wd-?40$|^m\d{1,2}(?:x[\d.]+)?$|^ip\d{2}k?$|^vg\d{2,3}$|^rg\d{1,3}$|^\d{1,2}w-?\d{2}$|^\d(?:no|nc)\d?(?:no|nc)?$|^\d+a\d+v(?:ac|dc)?$|^\d+(?:-\d+)?(?:zz|rs|2rs|ddu|llu|nr)$/i;
  const SI_TIME = /^\d{1,2}(?::\d{2})?(?:am|pm)$/i;
  const SI_SKIP = /^(?:after|before|urgent|asap|pcs?|units?|sets?|box(?:es)?|nos?|x|to|and|or|for|with|of|from|c\/w|w\/)$/i;
  const SI_JOIN = /^(?:for|to|with|c\/w|w\/|of|and|or)$/i;
  const siBare = (t) => t.replace(/^[(\[]+|[)\],.;:]+$/g, '');
  function siCode(t) {
    if (/^\(\d{4,}\)[,.;]?$/.test(t)) return true;
    const w = siBare(t);
    if (/^\d{5,}[a-z]{0,2}$/i.test(w)) return true; // "12345A", "72510": too long for a size, a part number (block 5)
    if (!w || SI_UNIT.test(w) || SI_SPEC.test(w) || SI_TIME.test(w)) return false;
    return /[a-z]/i.test(w) && /\d/.test(w) && w.replace(/[^a-z0-9]/gi, '').length >= 4;
  }
  const siPlain = (toks) => toks.filter((t) => { const w = siBare(t); return w.length >= 2 && /^[a-z][a-z&'\u2019-]*$/i.test(w) && !SI_SKIP.test(w); }).length;
  // Signed DO and invoice lines carry a company name, never an item: left as they are
  const siLine = (t) => /^(?:signed do\s*-|invoice:)/i.test(t);
  // block 5: everything before the one quantity goes when an item word follows it - a handler, supplier or brand typed in front
  // is not the item ("Haixi 1 pc Festo Cylinder" -> "1 pc Festo Cylinder"); URGENT / AFTER x / BEFORE x at the start stay;
  // a quantity at the end ("Cylinder Seal Kit 1 pc") cuts nothing
  const ITEM_WORD = /^(?:motors?|drives?|amplifiers?|screws?|bolts?|nuts?|washers?|supply|supplies|screens?|boards?|panels?|curtains?|displays?|cards?|tapes?|cheques?|documents?|grease|oil|glands?|drills?|hmi|servos?|proximity|plates?|covers?|hoses?|cords?|cylinders?|valves?|bearings?|sensors?|relays?|switch(?:es)?|pumps?|fans?|filters?|cables?|belts?|hoses?|fittings?|regulators?|gearbox(?:es)?|inverters?|plcs?|modules?|controllers?|encoders?|couplings?|seals?|kits?|gauges?|nozzles?|springs?|chains?|sprockets?|solenoids?|contactors?|breakers?|transformers?|lamps?|timers?|counters?|meters?|thermocouples?|heaters?|brushes|blades?|rollers?|wheels?|shafts?|gears?|o-rings?|rings?|tubes?|pipes?|connectors?|terminals?|fuses?|batter(?:y|ies)|adapters?|brackets?|samples?)$/i;
  function leadCut(text) {
    const t = String(text || '').trim();
    const all = [...t.matchAll(QTY_RE)];
    if (all.length !== 1) return null;
    const m = all[0], from = m.index + m[1].length;
    const lead = (t.match(LEAD_RE) || [''])[0];
    if (from <= lead.length) return null;
    // an item word before the quantity is the item itself, not a name: nothing is cut ("Motor 2 unit 3HP TECO")
    if (t.slice(lead.length, from).split(/[\s,;()\/]+/).some((w) => ITEM_WORD.test(w))) return null;
    const after = t.slice(from + m[2].length);
    // two plain words must follow the quantity (a brand and an item: "1 pc Festo Cylinder"); "1 unit Yaskawa" alone could be
    // the brand of an item named before the quantity, so nothing is cut (cold reviews 18 Dec)
    if (siPlain(after.split(/[\s,;()]+/).filter((w) => w && !siCode(w))) < 2) return null;
    return (lead + t.slice(from)).trim();
  }
  function shortItem(text) {
    const orig = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    if (!orig || siLine(orig)) return orig;
    let t = orig.replace(SI_INV, '$1').replace(/\s+/g, ' ').trim();
    if (siPlain(t.split(' ')) === 0) t = orig;
    t = qtyCut(t) || t;
    t = leadCut(t) || t;
    const toks = t.split(' ');
    // block 5: a code after "for" / "with" / "to" goes too, with that word ("Seal kit for X123ABC" -> "Seal kit")
    const cut = toks.map((x) => siCode(x));
    const kept = [];
    toks.forEach((x, i) => {
      if (!cut[i]) { kept.push(x); return; }
      if (i === toks.length - 1 && kept.length && SI_JOIN.test(siBare(kept[kept.length - 1])) && siPlain(kept.slice(0, -1)) >= 1) kept.pop(); // only a code that ends the text
      const mark = /[,;]$/.test(x) ? x.slice(-1) : ''; // a cut code's comma stays with the word before it
      if (mark && kept.length && !/[,;]$/.test(kept[kept.length - 1])) kept[kept.length - 1] += mark;
    });
    // block 5 (his words 18 Dec 02:34, "most general terms"): a part code always goes while one plain word stays
    // ("Mitsubishi Q26UDEHCPU" -> "Mitsubishi"); a text that is only codes is left as it is
    if (cut.some(Boolean) && siPlain(kept) >= 1) t = kept.join(' ');
    t = sizeCut(t);
    t = t.replace(/\s+([,;])/g, '$1').replace(/\s+(?:p\/n|part no\.?)[,;]?$/i, '').replace(/[\s,;&\-\u2013]+$/, '').replace(/^[\s,;&\-\u2013]+/, '').trim();
    return t || orig;
  }
  // Road note 118 (21 Dec, his design): what anyone but him reads, and his delivery lines, is quantity + brand + item - sizes,
  // units, ranges and standards go too ("2 pcs Gas Spring 350N 400mm" -> "2 pcs Gas Spring", "Stand Fan 26\u201d" -> "Stand Fan",
  // "SS304 Hose 1/2\"" -> "Hose"). The quantity ("2 pcs", "10pcs") and a leading AFTER 8AM / BEFORE 10am stay. Only while one
  // plain word stays; a lone "x" between two cut sizes goes with them. His collection lines show the full text (fullItem).
  const SI_X = /^(?:x|\u00d7|-|~|to)$/i;
  // a size has a unit or a mark ("400mm", "26\u201d", "1/2\"", "5.5kW", "7Ah", "M12", "6204ZZ"); a bare number ("3", "1000") may be a
  // count and stays; standards and names stay ("RS232", "CAT6", "PT100", "SS304", "WD-40", "IP65", "VG68", "10W40", "1NO1NC")
  // an amount the customer gets stays ("5kg", "20L", "100m", "5M" of hose), as does the brand 3M; a dimension or a rating goes
  const SZ_AMOUNT = /^(?:\d+(?:[.,]\d+)?(?:kg|g|l|ml|ltr|m|mtr|km)|3m)$/i;
  const SZ_KEEP = /^(?:ss|sus)\d{3}l?$|^cat\d[a-z]?$|^rs\d{3}$|^pt\d{2,4}$|^wd-?40$|^ip\d{2}k?$|^vg\d{2,3}$|^rg\d{1,3}$|^\d{1,2}w-?\d{2}$|^\d(?:no|nc)\d?(?:no|nc)?$/i;
  const SZ_EXTRA = /^m\d{1,2}(?:x[\d.]+)?$|^\d+(?:-\d+)?(?:zz|rs|2rs|ddu|llu|nr)$|^\d+(?:\.\d+)?(?:ah|mah|wh|kwh|nm|n|kn|t|tons?|cfm|m3\/?h)$/i;
  const isSize = (x) => { const w = siBare(x); return /\d/.test(w) && /[^\d.,\/]/.test(w) && !SI_TIME.test(w) && !SZ_KEEP.test(w) && !SZ_AMOUNT.test(w) && (SI_UNIT.test(w) || SZ_EXTRA.test(w)); };
  // which words of t are sizes to cut: never a word of a leading AFTER x / URGENT, never a quantity (every one: "10pcs ... & 100pcs")
  function sizeMarks(t) {
    const toks = t.split(' ').filter(Boolean);
    const keep = new Set();
    let pos = 0;
    const spans = toks.map((x) => { const i = t.indexOf(x, pos); pos = i + x.length; return [i, pos]; });
    const lead = (t.match(LEAD_RE) || [''])[0];
    spans.forEach(([a], i) => { if (a < lead.length) keep.add(i); });
    [...t.matchAll(QTY_RE)].forEach((qm) => { const qa = qm.index + qm[1].length, qb = qa + qm[2].length; spans.forEach(([a, b], i) => { if (a < qb && b > qa) keep.add(i); }); });
    const cut = toks.map((x, i) => !keep.has(i) && isSize(x));
    toks.forEach((x, i) => { if (!cut[i] && !keep.has(i) && SI_X.test(siBare(x)) && i > 0 && i < toks.length - 1 && cut[i - 1] && cut[i + 1]) cut[i] = true; }); // "10 x 20mm"
    return { toks, cut };
  }
  // Road note 118 (21 Dec, his design): what anyone but him reads, and his delivery lines, is quantity + brand + item - sizes,
  // units, ranges go too ("2 pcs Gas Spring 350N 400mm" -> "2 pcs Gas Spring", "Stand Fan 26\u201d" -> "Stand Fan"). The quantities
  // and a leading AFTER 8AM / BEFORE 10am stay. Only while one plain word stays. His collection lines show the full item (itemMarks).
  function sizeCut(text) {
    const t = String(text || '');
    const { toks, cut } = sizeMarks(t);
    if (!cut.some(Boolean)) return t;
    const kept = [];
    toks.forEach((x, i) => {
      if (!cut[i]) { kept.push(x); return; }
      const mark = /[,;]$/.test(x) ? x.slice(-1) : '';
      if (mark && kept.length && !/[,;]$/.test(kept[kept.length - 1])) kept[kept.length - 1] += mark;
    });
    return siPlain(kept) >= 1 ? kept.join(' ') : t;
  }
  // Road note 118, style C (his pick 21 Dec): his own collection lines show the item as typed (an invoice number, and a company or
  // handler before the quantity, still go - they are not what he asks for at the counter), with the part numbers and sizes that
  // the short form leaves out marked cut: [{w, cut}] in order, so each code stays beside its item ("Regulator AB20-02BG-A, Filter
  // AF20-02-A"). Nothing is marked when the short form keeps every word.
  function itemMarks(text) {
    const orig = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    if (!orig) return [];
    if (siLine(orig)) return [{ w: orig, cut: false }];
    let t = orig.replace(SI_INV, '$1').replace(/\s+/g, ' ').trim();
    if (siPlain(t.split(' ')) === 0) t = orig;
    t = qtyCut(t) || t;
    t = leadCut(t) || t;
    const toks = t.split(' ');
    let cut = toks.map((x) => siCode(x));
    const n = toks.length;
    if (cut[n - 1] && n > 1 && !cut[n - 2] && SI_JOIN.test(siBare(toks[n - 2])) && siPlain(toks.slice(0, n - 2).filter((x, i) => !cut[i])) >= 1) cut[n - 2] = true; // "Seal kit for X123ABC"
    if (!(cut.some(Boolean) && siPlain(toks.filter((x, i) => !cut[i])) >= 1)) cut = toks.map(() => false);
    const sm = sizeMarks(t);
    const both = cut.map((c, i) => c || !!sm.cut[i]);
    if (siPlain(toks.filter((x, i) => !both[i])) >= 1) cut = both;
    return toks.map((w, i) => ({ w, cut: cut[i] }));
  }
  // Road note 118: his own collection lines (Plan, Route, With you) show the full item - part numbers and sizes - so he knows
  // what to ask for at the counter; only spaces are tidied. The short form (shortItem) is everything else.
  function fullItem(text) { return String(text == null ? '' : text).replace(/\s+/g, ' ').trim(); }
  function shortItems(list) {
    const full = (list || []).map((x) => String(x == null ? '' : x).replace(/\s+/g, ' ').trim());
    // block 5 (18 Dec): look-alike items read the same ("bearings"); the full text stays in the edit sheet, Notion and the CSV
    return full.map(shortItem);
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
        const office = (x) => norm(x) === norm(gO.item) || (gO.rawItem != null && norm(x) === norm(gO.rawItem)); // road note 100: before or after the item-only rule
        if (it && office(it.item)) it.item = gN.item;
        if (!(p.pickups || []).length && office(p.inHandItem)) p.inHandItem = gN.item;
      }
    }
    if (gN.tomorrow && !(gO && gO.tomorrow) && p.status === 'pending') { p.status = 'parked'; p.parkedAt = new Date(ctx.now || Date.now()).toISOString(); } // road note 102: park time
    // 16 Dec 14:34: the office moved a tomorrow row to a today status: Accept brings his parked job into today (Decline keeps it parked)
    if (gO && gO.tomorrow && !gN.tomorrow && p.status === 'parked') { p.status = 'pending'; delete p.parkedAt; }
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
          status: g.tomorrow ? 'parked' : 'pending', doneAt: null, createdAt: nowIso, ...(g.tomorrow ? { parkedAt: nowIso } : {}), notionPageId: card.pageId, notionRow: Object.assign({}, card.row) };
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
      status: g.tomorrow ? 'parked' : 'pending', doneAt: null, createdAt: nowIso, ...(g.tomorrow ? { parkedAt: nowIso } : {}), notionPageId: card.pageId, notionRow: Object.assign({}, card.row) };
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
      if (job.notionRow && sameRow(job.notionRow, row)) { if (job.notionRow.tracking !== row.tracking || job.notionRow.gone) patch(job.id, { notionRow: row }); return; }
      const ch = changeOf(job, row, c2, {});
      if (ch.noEffect) { patch(job.id, { notionRow: row }); return; }
      if (kept) { st.cards.push(kept); return; }
      push('changed', job.notionPageId, x, { jobId: job.id });
    };
    // a change on a row whose job is finished: quiet (12B), except a done collection (just-collect, or put-office) the office now says
    // to send (13:04; 16 Dec 14:55): a send card, once per row, never when another job already carries the row
    const onDone = (job, x) => {
      const k = kindOf(x.status).kind;
      if (job.notionRow && !sameRow(job.notionRow, rowOf(x))) patch(job.id, { notionRow: rowOf(x) }); // slice 2: kept current (his option A)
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
          if (withHim(job) && job.notionRow && job.notionRow.gone === 'collected') return; // road note 122
          if (ctx.ownRow && ctx.ownRow(pageId)) return; // slice 2: Waypoint moved this row out of his statuses itself: not a removal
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
          // road note 122 (23 Dec): the item is already with him and the office set "collected": the job is still his to deliver, so
          // no REMOVED card and the row stays linked (DONE writes "sent"). An item not collected yet keeps its card.
          // (.gone: a later full list, which misses the row too, stays quiet as well)
          if (liveJob(job) && isCollected(c.now) && withHim(job)) { drop(c.pageId); patch(job.id, { notionRow: Object.assign({}, job.notionRow, { gone: 'collected' }) }); }
          else if (liveJob(job)) { drop(c.pageId); push('removed', c.pageId, c, { jobId: job.id, now: c.now || '' }); delete st.links[c.pageId]; } // decision 11: the link leaves at once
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
  // ---------- Slice 2: DONE writes the row's status back (decided 17 Dec 02:17–02:41; fixes 17 Dec morning) ----------
  // The office's row (one per job, or one for several of his jobs) gets the "collected" status at the first collection, the
  // "office" status when every job on it ended at the office, the "sent" status when every job on it was delivered. Written ~10 s
  // after the change (a quick Undo never reaches Notion), only while the row still shows what Waypoint last knew (the status at
  // Accept, or Waypoint's own write); a later undo puts the row back only if it still shows Waypoint's write. A row the office
  // changed, deleted or already set is left as it is: the End day screen and the CSV say so. A cancelled job writes nothing.
  // The relay maps each kind to the office's status name; no status name is written here.
  // Cycles: every Accept on a row (a new job, a CHANGED card, Same as your job, a finished collection now to send) stamps the
  // job with notionCycle; only the jobs of the row's newest cycle count, and a new cycle starts the row's record afresh.
  const WRITE_HOLD_MS = 10000, WRITE_LOG_MAX = 200, WRITE_KEEP_DAYS = 21;
  // road note 107 (18 Dec): on a collect-and-send row the collection writes the "to send" status, not "collected" (the item is now
  // in L-Tech's hands, waiting to go out); its rank sits between the two, so a row Waypoint already set to "collected" moves on
  const WRITE_RANK = { collected: 1, tosend: 1.5, office: 2, sent: 2 };
  const RETRY_MS = [30000, 60000, 120000, 300000, 600000];
  const emptyWrites = () => ({ v: 1, pages: {}, log: [] });
  const newPage = (now, cycle) => ({ stack: [], want: null, stopped: null, tries: 0, retryAt: 0, jobIds: [], at: now, lastErr: '', cycle: cycle || 0, base: null, jobBase: null, mem: {}, doubt: null, floor: null });
  function normaliseWrites(s) {
    const e = emptyWrites();
    if (!s || typeof s !== 'object') return e;
    const pages = {};
    if (s.pages && typeof s.pages === 'object') Object.keys(s.pages).forEach((k) => {
      const p = s.pages[k];
      if (!p || typeof p !== 'object') return;
      pages[k] = { stack: Array.isArray(p.stack) ? p.stack.filter((x) => x && WRITE_RANK[x.kind]).map((x) => Object.assign({}, x)) : [],
        want: p.want && (p.want.kind === null || WRITE_RANK[p.want.kind]) ? Object.assign({}, p.want) : null,
        stopped: p.stopped ? Object.assign({}, p.stopped) : null, tries: Number(p.tries) || 0, retryAt: Number(p.retryAt) || 0,
        jobIds: Array.isArray(p.jobIds) ? p.jobIds.slice() : [], at: Number(p.at) || 0, lastErr: p.lastErr || '',
        cycle: Number(p.cycle) || 0, base: typeof p.base === 'string' ? p.base : null,
        mem: p.mem && typeof p.mem === 'object' ? JSON.parse(JSON.stringify(p.mem)) : {}, follows: Number(p.follows) || 0, jobBase: typeof p.jobBase === 'string' ? p.jobBase : null, doubt: p.doubt && typeof p.doubt === 'object' ? Object.assign({}, p.doubt) : null, floor: WRITE_RANK[p.floor] ? p.floor : null };
    });
    return { v: 1, pages, log: Array.isArray(s.log) ? s.log.slice(-WRITE_LOG_MAX) : [], noToSendUntil: Number(s.noToSendUntil) || 0 };
  }
  const cycleOf = (j) => Number(j && j.notionCycle) || 0;
  const baseOf = (j) => (j.notionBase != null ? j.notionBase : j.notionRow && j.notionRow.status);
  const msOf = (v) => { const t = typeof v === 'number' ? v : Date.parse(v); return isNaN(t) ? null : t; };
  // where one job's item ended: 'customer' | 'office' | null (not delivered, taken back, cancelled, an errand)
  function endOf(j, ctx) {
    if (!j || j.status !== 'done' || j.errandPlaceId) return null;
    const loose = ctx.loose || [], jobs = ctx.jobs || [], office = ctx.office;
    const placeEnd = (x) => (office && x.deliveryPlaceId === office ? 'office' : 'customer');
    if (j.deliveryPlaceId) {
      const end = placeEnd(j);
      // "Took back an item": not delivered, unless that item went out again by "Deliver to…" and was delivered to the same kind of place
      for (const x of loose) {
        if (!x || !x.takenBack || x.takenBack.jobId !== j.id) continue;
        const cj = x.status === 'converted' ? jobs.find((o) => o && o.id === x.convertedJobId) : null;
        if (!cj || cj.status !== 'done' || !cj.deliveryPlaceId || placeEnd(cj) !== end) return null;
      }
      return end;
    }
    const lo = loose.find((x) => x && x.id === 'loose_' + j.id); // a collect-only job: its item dropped off at the office
    return lo && lo.status === 'dropped' && ctx.officeName && lo.droppedPlace === ctx.officeName ? 'office' : null;
  }
  // one job as the write rules see it. got = collected in this cycle: a pickup done somewhere other than the office (an item fetched
  // from the office was already in L-Tech's hands) after the cycle began (a pickup done before a re-Accept is the office's to state),
  // or — once End day carried it as an in-hand job — what it was before (prev, the remembered entry)
  function entryOf(j, ctx, cycle, prev) {
    const pk = j.pickups || [];
    // road note 114 (21 Dec): on a collect-and-send row (its status at Accept), fetching the item from the office IS the collection
    // the row waits for (an IN OFFICE row): it writes the "to send" status as a supplier pickup does; other rows as before
    const officeCounts = kindOf(baseOf(j)).kind === 'collectSend';
    let got = j.status !== 'cancelled' && pk.some((p) => p && p.done && (officeCounts || p.placeId !== ctx.office) && (!cycle || msOf(p.doneAt) == null || msOf(p.doneAt) >= cycle));
    if (!got && !pk.length && j.inHandItem && j.carriedFrom && prev && prev.got) got = true;
    return { status: j.status || 'pending', errand: !!j.errandPlaceId, end: endOf(j, ctx), got };
  }
  function desiredOfEntries(list) {
    if (!list.length || list.every((e) => e.status === 'cancelled')) return { freeze: true };
    const work = list.filter((e) => !e.errand);
    if (!work.length) return { kind: null };
    if (work.every((e) => e.end === 'customer')) return { kind: 'sent' };
    if (work.every((e) => e.end === 'office')) return { kind: 'office' };
    return { kind: work.some((e) => e.got) ? 'collected' : null };
  }
  // the status kind Waypoint wants on one row now, from every job of the row's cycle; freeze: change nothing (all cancelled / none)
  const desiredOf = (jobs, ctx) => desiredOfEntries((jobs || []).filter(Boolean).map((j) => entryOf(j, ctx, 0, null)));
  const topOf = (p) => (p.stack.length ? p.stack[p.stack.length - 1] : null);
  const isCollected = (s) => norm(s) === 'collected'; // the office's own word for it, nothing longer
  const filled = (s) => typeof s === 'string' && s.trim() !== '';
  // plan(writes, jobs, ctx, now) -> {writes, due, next}: each linked row's wanted kind is noted (with the time it was first
  // wanted); a row whose want has held for WRITE_HOLD_MS gets one action: {op: 'write', pageId, kind, expect, cycle} or {op:
  // 'revert', pageId, expect, back, kind, cycle}. next = the earliest time another action falls due (null: nothing waits). A want no
  // call can satisfy (no expected status known, or the office's own final status already there) is dropped, never retried.
  // The row's cycle never goes back: a job of an older cycle (one he binned the newest job of, an old import) no longer counts.
  // A finished job of the cycle that left the list (Clear done) still counts as it last was (mem). A write whose answer never
  // came (doubt) is sent again before anything else, so an undo never meets a write it does not know about.
  function plan(writes, jobs, ctx, now) {
    const w = normaliseWrites(writes);
    const by = {};
    (jobs || []).forEach((j) => { if (j && j.notionPageId) (by[j.notionPageId] = by[j.notionPageId] || []).push(j); });
    const due = [], next = [];
    const ids = new Set(Object.keys(by).concat(Object.keys(w.pages)));
    ids.forEach((pageId) => {
      const all = by[pageId] || [];
      let p = w.pages[pageId];
      const top0 = all.length ? Math.max.apply(null, all.map(cycleOf)) : 0;
      if (!p) { if (!all.length) return; p = w.pages[pageId] = newPage(now, top0); }
      if (top0 > p.cycle) Object.assign(p, newPage(now, top0)); // a new Accept on the row: a fresh start (fixes 1-3)
      const list = all.filter((j) => cycleOf(j) === p.cycle);
      if (list.length) {
        p.jobIds = Array.from(new Set(p.jobIds.concat(list.map((j) => j.id))));
        const b = list.map(baseOf).find(filled);
        if (b !== undefined && !p.stack.length && b !== p.jobBase) { p.base = b; p.jobBase = b; } // a newer base from the jobs (Accept, option A); one the relay showed stays until then
      }
      const entries = list.map((j) => { const e = entryOf(j, ctx, p.cycle, p.mem[j.id]); p.mem[j.id] = e; return e; });
      const here = new Set(list.map((j) => j.id));
      p.jobIds.forEach((id) => { if (!here.has(id) && p.mem[id] && p.mem[id].status === 'done') entries.push(p.mem[id]); }); // Clear done
      if (p.stopped) { p.want = null; return; }
      if (p.doubt && p.doubt.cycle === p.cycle) { // the earlier call's answer was lost: settle it first
        if (now < (p.retryAt || 0)) { next.push(p.retryAt); return; }
        const t0 = topOf(p), d0 = entries.length ? desiredOfEntries(entries) : { freeze: true };
        // an undo whose answer was lost, and the DONE tapped again since: ask for Waypoint's write back (whichever way the undo went)
        if (p.doubt.op === 'revert' && t0 && t0.own && !d0.freeze && d0.kind === t0.kind && filled(t0.prev)) due.push({ op: 'write', pageId, kind: t0.kind, expect: t0.prev, cycle: p.cycle, redo: true });
        else due.push(Object.assign({}, p.doubt));
        return;
      }
      // its jobs left the list (Clear done, bin) while a write waited: that write still goes (fix 6)
      const d0 = entries.length ? desiredOfEntries(entries) : p.want ? { kind: p.want.kind } : { freeze: true };
      if (d0.freeze) { p.want = null; return; }
      // a relay that refused "tosend" (an older Worker, or no CONFIG name for it): "collected" as before, for a day
      const d = d0.kind === 'collected' && filled(p.base) && kindOf(p.base).kind === 'collectSend' && !(w.noToSendUntil > now) ? { kind: 'tosend' } : d0;
      const fk = d.kind === 'tosend' ? 'collected' : d.kind; // the floor (work done before slice 2) knows only the three first kinds
      let top = topOf(p);
      while (top && !top.own && (d.kind === null || WRITE_RANK[d.kind] < WRITE_RANK[top.kind])) { p.stack.pop(); top = topOf(p); }
      const have = top ? top.kind : null;
      // road note 122 covers the "sent" status only: an item that ends at the office leaves the office's own "collected" as it is
      if (top && top.office && d.kind === 'office') { p.stopped = { why: 'changed', now: top.status, at: now }; p.want = null; return; }
      // his answer 17 Dec 14:21: what was already done when this build first ran (floor, from baseline) is never written; only a
      // DONE after the update moves the row (a later, higher status: written as usual, from the status he accepted)
      // an undo after the update takes the floor down with it, so the DONE tapped again writes (cold checks 17 Dec ~14:50)
      if (!top && p.floor && (fk === null || WRITE_RANK[fk] < WRITE_RANK[p.floor])) p.floor = fk;
      if (!top && p.floor && fk === p.floor) { p.want = null; return; }
      if (d.kind === have) { p.want = null; p.tries = 0; p.retryAt = 0; p.lastErr = ''; return; }
      let act = null;
      if (d.kind === null || (top && WRITE_RANK[d.kind] <= WRITE_RANK[top.kind])) {
        // back below Waypoint's own write (an undo): put the row back to what it was before that write
        if (top && top.own) act = filled(top.prev) ? { op: 'revert', pageId, expect: top.status, back: top.prev, kind: top.kind, cycle: p.cycle } : { op: 'noUndo', pageId, kind: top.kind };
      } else {
        const expect = top ? top.status : p.base;
        if (filled(expect)) act = { op: 'write', pageId, kind: d.kind, expect, cycle: p.cycle };
      }
      if (!act) { p.want = null; return; }
      if (!p.want || p.want.kind !== d.kind) { p.want = { kind: d.kind, since: now }; p.tries = 0; p.retryAt = 0; }
      const ready = Math.max(p.want.since + WRITE_HOLD_MS, p.retryAt || 0);
      if (now < ready) { next.push(ready); return; }
      if (act.op === 'noUndo') { // nothing to put back (the row's earlier status is not known): left as it is, said so (fix 12)
        p.stopped = { why: 'undo', now: top.status, at: now }; p.want = null;
        w.log = w.log.concat([{ at: new Date(now).toISOString(), pageId, op: 'revert', kind: top.kind, expect: top.status, jobIds: p.jobIds.slice(), result: 'stopped', why: 'undo', now: top.status }]).slice(-WRITE_LOG_MAX);
        return;
      }
      due.push(act);
    });
    // forget rows untouched for three weeks whose jobs are gone
    Object.keys(w.pages).forEach((k) => { const p = w.pages[k]; if (!by[k] && !p.want && !p.doubt && now - (p.at || 0) > WRITE_KEEP_DAYS * 86400e3) delete w.pages[k]; });
    return { writes: w, due, next: next.length ? Math.min.apply(null, next) : null };
  }
  // baseline(writes, jobs, ctx, now): run once, the first time this build opens with no write record (his answer 17 Dec 14:21:
  // "only after the update"). Every row a job is linked to gets its record now, with floor = the status kind its jobs already
  // reached (collected / office / sent), so plan() writes nothing for work done before the update.
  function baseline(writes, jobs, ctx, now) {
    const w = normaliseWrites(writes);
    const by = {};
    (jobs || []).forEach((j) => { if (j && j.notionPageId) (by[j.notionPageId] = by[j.notionPageId] || []).push(j); });
    Object.keys(by).forEach((pageId) => {
      if (w.pages[pageId]) return;
      const all = by[pageId], top0 = Math.max.apply(null, all.map(cycleOf));
      const p = w.pages[pageId] = newPage(now, top0);
      const list = all.filter((j) => cycleOf(j) === top0);
      p.jobIds = list.map((j) => j.id);
      const b = list.map(baseOf).find(filled);
      if (b !== undefined) { p.base = b; p.jobBase = b; }
      const entries = list.map((j) => { const e = entryOf(j, ctx, p.cycle, null); p.mem[j.id] = e; return e; });
      const d = desiredOfEntries(entries);
      p.floor = !d.freeze && d.kind ? d.kind : null;
    });
    return w;
  }
  // the relay's answer folded in; res = {ok, result, now, prev} or {ok: false, why}
  function applyWrite(writes, act, res, now) {
    const w = normaliseWrites(writes);
    const p = w.pages[act.pageId];
    if (!p) return w;
    const entry = { at: new Date(now).toISOString(), pageId: act.pageId, op: act.op, kind: act.kind, expect: act.expect == null ? null : act.expect, jobIds: p.jobIds.slice() };
    if (act.cycle != null && act.cycle !== p.cycle) { // an answer for a cycle a new Accept has replaced: recorded, not applied
      w.log = w.log.concat([Object.assign(entry, { result: 'stale', now: (res && res.now) || '' })]).slice(-WRITE_LOG_MAX);
      return w;
    }
    if (!res || !res.ok) {
      if (act.op === 'write' && act.kind === 'tosend' && res && res.why === 'refused') { // block 5: fall back to "collected" at once
        w.noToSendUntil = now + 86400e3; p.retryAt = 0; p.want = null; p.doubt = null;
        w.log = w.log.concat([Object.assign(entry, { result: 'error', why: 'refused', n: 1 })]).slice(-WRITE_LOG_MAX);
        return w;
      }
      p.tries = (p.tries || 0) + 1;
      p.lastErr = (res && res.why) || 'net';
      // refused (the relay or Notion turned the call down): looked at again hourly; otherwise 30 s, 1, 2, 5, 10 min
      p.retryAt = now + (p.lastErr === 'refused' ? 3600e3 : RETRY_MS[Math.min(p.tries - 1, RETRY_MS.length - 1)]);
      if (p.lastErr !== 'setup' && p.lastErr !== 'key') p.doubt = { op: act.op, pageId: act.pageId, kind: act.kind, expect: act.expect, back: act.back, cycle: p.cycle };
      // the same failure again replaces its own record (a long outage never pushes the day's results out of the last 200)
      const last = w.log[w.log.length - 1];
      const e2 = Object.assign(entry, { result: 'error', why: p.lastErr, n: 1 });
      if (last && last.result === 'error' && last.pageId === e2.pageId && last.op === e2.op && last.kind === e2.kind && last.why === e2.why) { e2.n = (last.n || 1) + 1; w.log = w.log.slice(0, -1).concat([e2]); }
      else w.log = w.log.concat([e2]).slice(-WRITE_LOG_MAX);
      return w;
    }
    p.tries = 0; p.retryAt = 0; p.lastErr = ''; p.at = now; p.doubt = null;
    const r = res.result;
    if (act.redo) { // the lost undo settled: either it had gone through (written again now) or it never had (already there)
      if (r === 'written') { const t = topOf(p); if (t) Object.assign(t, { status: res.now, prev: res.prev == null ? t.prev : res.prev, at: now }); }
      else if (r === 'changed' || r === 'deleted') p.stopped = { why: r === 'deleted' ? 'deleted' : 'changed', now: res.now || '', at: now };
      p.want = null;
      w.log = w.log.concat([Object.assign(entry, { result: r, now: res.now || '', prev: res.prev == null ? null : res.prev })]).slice(-WRITE_LOG_MAX);
      return w;
    }
    if (r === 'written' && act.op === 'write') p.stack.push({ kind: act.kind, status: res.now, prev: res.prev == null ? null : res.prev, own: true, at: now });
    else if (r === 'written' || (r === 'already' && act.op === 'revert')) p.stack.pop();
    else if (r === 'already') p.stack.push({ kind: act.kind, status: res.now, prev: null, own: false, at: now });
    else if (r === 'changed' && act.op === 'write' && !p.stack.some((x) => x.own) && kindOf(res.now || '').kind !== 'other' && (p.follows || 0) < 3) {
      // his option A: the office moved the row to another of HIS statuses before Waypoint wrote anything: follow it and write again
      p.stack = []; p.base = res.now; p.follows = (p.follows || 0) + 1; p.retryAt = 0;
      w.log = w.log.concat([Object.assign(entry, { result: 'followed', now: res.now })]).slice(-WRITE_LOG_MAX);
      return w;
    }
    else if (r === 'changed' && act.op === 'write' && (act.kind === 'sent' || act.kind === 'tosend') && isCollected(res.now) && !p.stack.some((x) => x.office)) {
      // road note 122 (his yes 23 Dec 00:21): the office set the row to "collected" itself. Its value is noted (own: false, ranked as
      // "tosend", so a collection writes nothing over it) and DONE still writes the "sent" status, now expecting that value; an undo
      // of DONE puts it back. Any other office value still stays.
      p.stack.push({ kind: 'tosend', status: res.now, prev: null, own: false, office: true, at: now });
      w.log = w.log.concat([Object.assign(entry, { result: 'followed', now: res.now })]).slice(-WRITE_LOG_MAX);
      return w;
    }
    else if (r === 'changed') p.stopped = { why: act.op === 'revert' ? 'undo' : 'changed', now: res.now || '', at: now };
    else if (r === 'deleted') p.stopped = { why: 'deleted', now: '', at: now };
    if (r === 'written' || r === 'already') p.want = null;
    w.log = w.log.concat([Object.assign(entry, { result: r, now: res.now || '', prev: res.prev == null ? null : res.prev })]).slice(-WRITE_LOG_MAX);
    return w;
  }
  // a row Waypoint itself moved (its newest record is Waypoint's own write): a full re-list that misses it is not a removal (fix 7)
  const ownRow = (writes, pageId) => { const p = writes && writes.pages && writes.pages[pageId]; const t = p && p.stack && p.stack.length ? p.stack[p.stack.length - 1] : null; return !!(t && t.own && !p.stopped); };
  // his option A (17 Dec 10:50): the office moves a row between two of his own statuses with no card (nothing changes for him):
  // Waypoint expects the new status from then on — unless Waypoint has already written to the row in this cycle (then any
  // office change still stops the write) or the row is already left as the office had it. -> the new base, or null (unchanged)
  function followBase(writes, job, status) {
    if (!job || !job.notionPageId || !filled(status) || job.notionBase == null || job.notionBase === status) return null;
    const p = writes && writes.pages && writes.pages[job.notionPageId];
    if (p && (Number(job.notionCycle) || 0) === (p.cycle || 0) && (p.stopped || p.stack.some((x) => x.own))) return null;
    return status;
  }
  const NONE = { cell: '', reason: '', waiting: false };
  const noteOfEntry = (e) => {
    if (e.result === 'written') return { cell: e.now || '', reason: '', waiting: false };
    if (e.result === 'already') return e.op === 'revert' ? { cell: e.now || '', reason: '', waiting: false } : { cell: 'already ' + e.now, reason: 'already ' + e.now, waiting: false };
    if (e.result === 'deleted') return { cell: 'row deleted', reason: 'row deleted', waiting: false };
    if (e.result === 'changed' || e.result === 'stopped') { const t = (e.op === 'revert' ? 'undo not applied, row now ' : 'row now ') + (e.now || ''); return { cell: t, reason: t, waiting: false }; }
    return NONE;
  };
  const stoppedNote = (st) => { const reason = st.why === 'deleted' ? 'row deleted' : st.why === 'undo' ? 'undo not applied, row now ' + st.now : 'row now ' + st.now; return { cell: reason, reason, waiting: false }; };
  // what the End day screen and the CSV say about one job's row: {cell, reason, waiting}. range = [from, to, now] ms of the day
  // shown: that day's last result for this job (a later day's result never reaches an earlier day's screen or CSV); a row left
  // as the office had it is said again on any day the job was finished; "waiting" only on the day that holds now.
  function writeNote(writes, job, range) {
    if (!job || !job.notionPageId || job.status === 'cancelled') return NONE;
    const p = writes && writes.pages && writes.pages[job.notionPageId];
    if (!p) return NONE;
    const inR = (t) => t != null && t >= range[0] && t < range[1];
    if (p.want && !p.stopped && (!range || inR(range[2]))) return { cell: 'not yet in Notion', reason: '', waiting: true };
    if (range) {
      const e = (writes.log || []).filter((x) => x && x.pageId === job.notionPageId && x.result !== 'error' && x.result !== 'stale' && x.result !== 'followed'
        && (!Array.isArray(x.jobIds) || x.jobIds.indexOf(job.id) >= 0) && inR(msOf(x.at))).pop();
      if (e) return noteOfEntry(e);
      if (p.stopped && p.jobIds.indexOf(job.id) >= 0 && inR(msOf(job.doneAt))) return stoppedNote(p.stopped);
      return NONE;
    }
    if (p.stopped) return stoppedNote(p.stopped);
    const top = topOf(p);
    if (!top) return NONE;
    if (!top.own) return { cell: 'already ' + top.status, reason: 'already ' + top.status, waiting: false };
    return { cell: top.status, reason: '', waiting: false };
  }
  // the End day card: rows still waiting (counted once per row) and one line per job whose row was not written that day
  function endDayNotes(writes, jobs, range) {
    const rows = new Set(), lines = [];
    (jobs || []).forEach((j) => {
      const n = writeNote(writes, j, range);
      if (n.waiting) rows.add(j.notionPageId);
      if (n.reason) lines.push({ jobId: j.id, reason: n.reason });
    });
    return { waiting: rows.size, lines };
  }
  async function writeRow(address, key, act) {
    const base = String(address || '').trim().replace(/\/+$/, '');
    if (!/^https:\/\/[^\s/]+$/i.test(base) || !key) return { ok: false, why: 'setup' };
    const body = act.op === 'revert' ? { op: 'revert', pageId: act.pageId, expect: act.expect, back: act.back } : { op: 'write', pageId: act.pageId, kind: act.kind, expect: act.expect };
    let res;
    try { res = await fetch(base + '/phone/write', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' }); }
    catch (e) { return { ok: false, why: 'net' }; }
    if (!res.ok) return { ok: false, why: res.status === 401 || res.status === 503 ? 'key' : res.status === 400 ? 'refused' : 'http', status: res.status };
    try { const j = await res.json(); return j && j.ok && ['written', 'already', 'changed', 'deleted'].includes(j.result) ? j : { ok: false, why: 'http' }; } catch (e) { return { ok: false, why: 'http' }; }
  }

  const statusLine = (settings, state) => (!settings || !settings.relayAddress || !settings.relayKey || (state && state.lastErr === 'setup') ? 'Notion: not set up'
    : state && state.lastErr ? "Notion: can't reach the relay" : state && state.lastOk ? 'Notion: connected' : 'Notion: not set up');

  return { RECORDS_MAX, CARDS_MAX, POLL_MS, emptyState, normaliseState, strip, norm, prefixOf, keysOfPlace, match, kindOf, officeOf, guessOf, sameRow,
    itemOnly, qtyCut, shortItem, shortItems, sizeCut, fullItem, itemMarks, changeOf, outcome, learn, rebuildLinks, merge, decline, undoDecline, settle, setPick, openCount, record, recordOf, lineOf, routeOfJob, itemOfJob,
    cleanAddress, fetchChanges, statusLine, TOKEN_EVERY_MS, tokenDue, sendToken,
    WRITE_HOLD_MS, WRITE_LOG_MAX, emptyWrites, normaliseWrites, endOf, desiredOf, baseline, plan, applyWrite, ownRow, followBase, writeNote, endDayNotes, writeRow };
});

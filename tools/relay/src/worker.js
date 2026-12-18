// Waypoint relay, slices 1 and 2 (Notion -> phone; DONE on the phone -> the row's status). Standard web code; the Cloudflare-only
// parts are the Durable Object class, its alarm and the scheduled handler.
// No secret, place name or Notion text lives in this file.
import { DurableObject } from 'cloudflare:workers';

const BUILD = '2a-2';
// Pages allowed to call the keyed API from a browser: the app's web view and the app's site.
const ORIGINS = ['https://localhost', 'https://happymale96.github.io'];
const NOTION = 'https://api.notion.com/v1';
const NOTION_VERSION = '2025-09-03';
const LOG_MAX = 200;
const LOG_DAYS = 30;
const DUE_PER_ALARM = 15;
const GONE_PER_SWEEP = 10;
const MAX_TRIES = 5;
const DS_TTL = 24 * 3600e3;
// slice 2: a status the relay itself wrote is never a change for the phone (8 Dec: Waypoint's own writes never ping him back)
const OWN_MS = 6 * 3600e3;
const WRITE_KINDS = ['collected', 'sent', 'office', 'tosend']; // tosend: road note 107 (18 Dec), a collect-and-send row once collected

const enc = new TextEncoder();
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const text = (s, status = 200) => new Response(s, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const norm = (s) => String(s == null ? '' : s).trim().toLowerCase();
const clip = (s, n = 200) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const plain = (rt) => (Array.isArray(rt) ? rt.map((t) => (t && t.plain_text) || '').join('') : '');
const dashless = (id) => String(id || '').replace(/-/g, '').toLowerCase();

async function sameText(a, b) {
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(String(a))), crypto.subtle.digest('SHA-256', enc.encode(String(b)))]);
  return crypto.subtle.timingSafeEqual(x, y);
}
async function hmacHex(key, body) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(body)));
}
// 12-hour clock, Malaysia time (UTC+8, no daylight saving): "15 Dec 9:12 pm".
function when(ms) {
  if (!ms) return '';
  const d = new Date(ms + 8 * 3600e3);
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  const h = d.getUTCHours(), m = String(d.getUTCMinutes()).padStart(2, '0');
  return d.getUTCDate() + ' ' + mon + ' ' + (h % 12 || 12) + ':' + m + ' ' + (h < 12 ? 'am' : 'pm');
}
const dayOf = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);

function configOf(env) {
  try {
    const c = JSON.parse(env.CONFIG || '');
    const statuses = (c.statuses || []).map(norm).filter(Boolean);
    if (!statuses.length) return null;
    // write: the status names slice 2 writes ({collected, sent, office}); kept in CONFIG like the followed statuses, never in the repo
    const w = c.write && typeof c.write === 'object' ? c.write : {};
    const write = {};
    for (const k of WRITE_KINDS) if (typeof w[k] === 'string' && w[k].trim()) write[k] = w[k];
    return { statuses, supplier: c.supplier || 'Supplier', tracking: c.tracking || 'Tracking', write };
  } catch (e) { return null; }
}
const lineOf = (c) => ({ new: 'New', changed: 'Changed', removed: 'Removed' })[c.kind] + ': ' + (c.supplier || '(no supplier text)') + ' → ' + (c.customer || '(no customer)') + (c.statusOnly ? ' · now: ' + c.status : '');
// every push to the phone is DATA-ONLY (1a-6): the APK draws it itself (WaypointMessagingService) on its "From Notion" channel with
// category alarm, so it rings on vibrate; a push with a notification part would be drawn by Android without that category.
// HIGH priority wakes a sleeping phone; kept by Google for an hour if the phone is off (older news waits for the app's own check).
const ANDROID_PUSH = { priority: 'HIGH', ttl: '3600s' };
// FCM takes about 4 KB of data in all: the body is cut to 3000 UTF-8 bytes, at a whole character
function clipBody(t) {
  if (enc.encode(t).length <= 3000) return t;
  let out = '', n = 0;
  for (const ch of t) { const b = enc.encode(ch).length; if (n + b > 2997) break; out += ch; n += b; }
  return out + '…';
}
function pushText(lines) {
  const n = lines.length;
  const body = lines.slice(0, 5);
  if (n > 5) body.push('+' + (n - 5) + ' more');
  return { title: 'Notion: ' + n + ' change' + (n === 1 ? '' : 's'), body: body.join('\n') };
}

export class Relay extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.s = ctx.storage; }
  get holdMs() { const n = Number(this.env.HOLD_MS); return n > 0 ? n : 120000; }

  async stat(patch) {
    const st = (await this.s.get('stat')) || {};
    if (patch) { Object.assign(st, patch); await this.s.put('stat', st); }
    return st;
  }
  async fail(where, e) { await this.stat({ lastError: clip(where + ': ' + ((e && e.message) || e), 160), lastErrorAt: Date.now() }); }
  async hookId() {
    let h = await this.s.get('hook');
    if (!h) { h = hex(crypto.getRandomValues(new Uint8Array(20))); await this.s.put('hook', h); }
    return h;
  }

  // ---------- Notion webhook ----------
  async notion(hook, raw, sig) {
    if (!(await sameText(hook, await this.hookId()))) return { status: 404, body: 'not found' };
    let body;
    try { body = JSON.parse(raw); } catch (e) { return { status: 400, body: 'bad json' }; }
    let tokens = (await this.s.get('vt')) || [];
    if (body && typeof body.verification_token === 'string' && !body.type) {
      tokens = tokens.filter((t) => t.verified).concat([{ t: body.verification_token, at: Date.now(), verified: 0 }]).slice(-2);
      await this.s.put('vt', tokens);
      return { status: 200, body: 'ok' };
    }
    let good = null;
    for (const t of tokens) if (await sameText(sig, 'sha256=' + (await hmacHex(t.t, raw)))) good = t;
    if (!good) return { status: 401, body: 'bad signature' };
    if (!good.verified) { good.verified = Date.now(); await this.s.put('vt', [good]); }
    await this.stat({ lastEvent: Date.now() });
    const type = String((body && body.type) || '');
    const ent = (body && body.entity) || {};
    if (ent.type !== 'page' || !ent.id) return { status: 200, body: 'ok' };
    if (!['page.created', 'page.properties_updated', 'page.deleted', 'page.undeleted', 'page.moved'].includes(type)) return { status: 200, body: 'ok' };
    if (type === 'page.properties_updated') {
      const ids = body.data && body.data.updated_properties;
      const ds = await this.s.get('ds');
      if (Array.isArray(ids) && ids.length && ds && ds.watch) {
        const dec = (x) => { try { return decodeURIComponent(String(x)); } catch (e) { return String(x); } };
        const watch = new Set(ds.watch.map(dec));
        const hit = ids.some((id) => watch.has(dec(id)));
        if (!hit) { const st = await this.stat(); await this.stat({ dropped: (st.dropped || 0) + 1 }); return { status: 200, body: 'ok' }; }
      }
    }
    await this.hold(ent.id, Date.now() + this.holdMs);
    return { status: 200, body: 'ok' };
  }

  async hold(pageId, due) {
    const p = (await this.s.get('pending')) || {};
    p[pageId] = { due, tries: 0 };
    await this.s.put('pending', p);
    await this.arm(p);
  }
  async arm(p) {
    const dues = Object.values(p).map((x) => x.due);
    if (!dues.length) return;
    await this.s.setAlarm(Math.max(Date.now() + 50, Math.min(...dues)));
  }

  async alarm() {
    const now = Date.now();
    const p = (await this.s.get('pending')) || {};
    const due = Object.keys(p).filter((id) => p[id].due <= now).slice(0, DUE_PER_ALARM);
    const changes = [];
    for (const id of due) {
      try {
        await this.apply(id, await this.fetchRow(id), changes);
        delete p[id];
      } catch (e) {
        p[id].tries = (p[id].tries || 0) + 1;
        if (p[id].tries >= MAX_TRIES) delete p[id]; else p[id].due = now + 60000;
        await this.fail('Notion row', e);
      }
    }
    // An edit that arrived while this alarm was working must not be lost.
    const fresh = (await this.s.get('pending')) || {};
    for (const id of Object.keys(fresh)) if (!due.includes(id)) p[id] = fresh[id];
    for (const id of due) if (fresh[id] && fresh[id].due > now && !p[id]) p[id] = fresh[id];
    await this.s.put('pending', p);
    await this.record(changes);
    await this.arm(p);
  }

  // ---------- Notion reads ----------
  async napi(method, path, body) {
    if (!this.env.NOTION_TOKEN) throw new Error('Notion token missing');
    const r = await fetch(NOTION + path, {
      method,
      headers: { authorization: 'Bearer ' + this.env.NOTION_TOKEN, 'notion-version': NOTION_VERSION, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('Notion answered ' + r.status);
    return r.json();
  }
  async source(force) {
    let ds = await this.s.get('ds');
    if (ds && !force && Date.now() - ds.at < DS_TTL && ds.build === BUILD) return ds;
    const old = ds;
    try { return await this.readSource(); }
    catch (e) { if (old && !force && Date.now() - old.at < DS_TTL) return old; throw e; } // a new build whose re-read failed keeps working; it tries again next time
  }
  async readSource() {
    let ds;
    const cfg = configOf(this.env);
    if (!cfg) throw new Error('Statuses to follow are not set');
    const found = await this.napi('POST', '/search', { filter: { property: 'object', value: 'data_source' }, page_size: 10 });
    const list = ((found && found.results) || []).filter((x) => x.object === 'data_source');
    if (list.length !== 1) throw new Error('Expected 1 Notion database, found ' + list.length);
    const schema = await this.napi('GET', '/data_sources/' + list[0].id);
    if (!schema) throw new Error('Notion database not readable');
    const props = schema.properties || {};
    let title = null, status = null, supplier = null, tracking = null;
    for (const [name, p] of Object.entries(props)) {
      if (p.type === 'title') title = { name, id: p.id };
      if (p.type === 'status' && !status) status = { name, id: p.id, options: ((p.status && p.status.options) || []).map((o) => o.name) };
      if (p.type === 'rich_text' && norm(name) === norm(cfg.supplier)) supplier = { name, id: p.id };
      if (p.type === 'rich_text' && norm(name) === norm(cfg.tracking)) tracking = { name, id: p.id };
    }
    if (!title || !status || !supplier) throw new Error('Notion columns not found (title / status / supplier)');
    const follow = status.options.filter((o) => cfg.statuses.includes(norm(o)));
    ds = { at: Date.now(), build: BUILD, id: list[0].id, title, status: { name: status.name, id: status.id }, supplier, tracking, follow, wanted: cfg.statuses.length, watch: [title.id, 'title', status.id, supplier.id] };
    await this.s.put('ds', ds);
    return ds;
  }
  rowOf(page, ds) {
    if (!page || page.object !== 'page' || page.archived || page.in_trash) return null;
    const par = page.parent || {};
    const pid = par.data_source_id || par.database_id;
    if (par.data_source_id && dashless(pid) !== dashless(ds.id)) return null;
    const pr = page.properties || {};
    if (!pr[ds.status.name] || !pr[ds.title.name]) return null;
    const status = (pr[ds.status.name].status && pr[ds.status.name].status.name) || '';
    return {
      status,
      customer: clip(plain(pr[ds.title.name].title)),
      supplier: clip(plain(pr[ds.supplier.name] && pr[ds.supplier.name].rich_text)),
      // never watched and never a change by itself: the phone reads it to tell a courier parcel from a supplier pickup
      tracking: ds.tracking ? clip(plain(pr[ds.tracking.name] && pr[ds.tracking.name].rich_text), 60) : '',
      mine: ds.follow.map(norm).includes(norm(status)),
      edited: Date.parse(page.last_edited_time) || 0,
    };
  }
  async fetchRow(pageId) {
    const ds = await this.source();
    return this.rowOf(await this.napi('GET', '/pages/' + pageId), ds);
  }

  // ---------- Change rules (Q8, reused row, 15 Dec 17:47) ----------
  async apply(pageId, cur, changes) {
    const key = 'row:' + pageId;
    const old = await this.s.get(key);
    const own = await this.s.get('own:' + pageId);
    let base = old;
    if (own) {
      const ours = cur && norm(cur.status) === norm(own.status) && Date.now() - own.at < OWN_MS;
      // the relay's own write (same status, same Customer and Supplier, within OWN_MS): kept quietly, never a change
      if (ours && cur.customer === own.customer && cur.supplier === own.supplier) {
        if (cur.mine) await this.s.put(key, cur); else if (old) await this.s.delete(key);
        return;
      }
      if (ours) { // the status is still the relay's own; the office edited Customer / Supplier too
        await this.s.put('own:' + pageId, Object.assign({}, own, { customer: cur.customer, supplier: cur.supplier }));
        if (!cur.mine) { if (old) await this.s.delete(key); return; } // a row out of his statuses (moved there by Waypoint): not followed
        base = old ? Object.assign({}, old, { status: cur.status }) : null; // only the Customer / Supplier edit is a change
      } else await this.s.delete('own:' + pageId); // anything else: the office moved on; this and later changes count as usual
    }
    const old2 = base;
    const was = !!(old2 && old2.mine), is = !!(cur && cur.mine);
    const mk = (kind, r, extra) => changes.push(Object.assign({ kind, pageId, supplier: r.supplier, customer: r.customer, status: r.status, tracking: r.tracking || '', push: true }, extra));
    if (!was && is) mk('new', cur);
    else if (was && !is) mk('removed', old2, { now: cur ? cur.status : 'deleted' });
    else if (was && is) {
      const c = old2.customer !== cur.customer, s = old2.supplier !== cur.supplier, t = norm(old2.status) !== norm(cur.status);
      if (c && s) { mk('removed', old2, { now: 'reused' }); mk('new', cur); }
      else if (c || s) mk('changed', cur, { was: { supplier: old2.supplier, customer: old2.customer, status: old2.status } });
      else if (t) mk('changed', cur, { was: { supplier: old2.supplier, customer: old2.customer, status: old2.status }, statusOnly: true });
    }
    if (is) await this.s.put(key, cur); else if (old) await this.s.delete(key);
  }

  async record(changes) {
    if (!changes.length) return;
    const now = Date.now();
    let seq = (await this.s.get('seq')) || 0;
    let log = (await this.s.get('log')) || [];
    for (const c of changes) { c.seq = ++seq; c.at = now; log.push(c); }
    log = log.filter((c) => now - c.at < LOG_DAYS * 86400e3).slice(-LOG_MAX);
    await this.s.put('seq', seq);
    await this.s.put('log', log);
    const lines = changes.filter((c) => c.push && c.kind !== 'removed').map(lineOf); // a removal is shown as a card, never rung (1a-5)
    if (!lines.length) return;
    const phone = await this.s.get('phone');
    if (!phone) return;
    const out = ((await this.s.get('outbox')) || []).concat(lines).slice(-30);
    await this.s.put('outbox', out);
    await this.flush();
  }

  // ---------- Sweep (every 15 min, and "Check Notion now") ----------
  async sweep() {
    try {
      const ds = await this.source();
      const now = Date.now();
      const pending = (await this.s.get('pending')) || {};
      const st = await this.stat();
      const seen = new Set();
      const changes = [];
      let cursor, pages = 0, held = false;
      if (ds.follow.length) do {
        const q = { page_size: 100, filter: { or: ds.follow.map((name) => ({ property: ds.status.name, status: { equals: name } })) } };
        if (cursor) q.start_cursor = cursor;
        const res = await this.napi('POST', '/data_sources/' + ds.id + '/query', q);
        if (!res) throw new Error('Notion database not found');
        for (const page of res.results || []) {
          const cur = this.rowOf(page, ds);
          if (!cur || !cur.mine) continue;
          seen.add(page.id);
          if (pending[page.id]) continue;
          const old = await this.s.get('row:' + page.id);
          if (old && old.status === cur.status && old.customer === cur.customer && old.supplier === cur.supplier) { if ((old.tracking || '') !== cur.tracking) await this.s.put('row:' + page.id, cur); continue; }
          if (!st.baselined) { await this.s.put('row:' + page.id, cur); continue; }
          if (cur.edited + this.holdMs > now) { pending[page.id] = { due: cur.edited + this.holdMs, tries: 0 }; held = true; continue; }
          await this.apply(page.id, cur, changes);
        }
        cursor = res.has_more ? res.next_cursor : null;
      } while (cursor && ++pages < 5);
      const stored = await this.s.list({ prefix: 'row:' });
      let gone = 0;
      for (const k of stored.keys()) {
        const id = k.slice(4);
        if (seen.has(id) || pending[id] || gone >= GONE_PER_SWEEP) continue;
        gone++;
        await this.apply(id, await this.fetchRow(id), changes);
      }
      if (held) { const p2 = Object.assign((await this.s.get('pending')) || {}, pending); await this.s.put('pending', p2); await this.arm(p2); }
      await this.stat({ baselined: true, lastSweep: now, sweepRows: seen.size, lastError: '', lastErrorAt: 0 });
      if (!((await this.s.get('seq')) > 0)) await this.s.put('seq', 1);
      await this.record(changes);
      if (!changes.length) await this.flush();
      return { ok: true, rows: seen.size, changes: changes.length };
    } catch (e) { await this.fail('Sweep', e); return { ok: false, error: String((e && e.message) || e) }; }
  }

  // ---------- Google push (FCM HTTP v1) ----------
  async googleToken() {
    const cached = await this.s.get('gtok');
    if (cached && cached.exp > Date.now() + 60000) return cached;
    let sa;
    try { sa = JSON.parse(this.env.FCM_KEY || ''); } catch (e) { throw new Error('Google push key missing'); }
    if (!sa.private_key || !sa.client_email || !sa.project_id) throw new Error('Google push key incomplete');
    const der = Uint8Array.from(atob(sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    const aud = sa.token_uri || 'https://oauth2.googleapis.com/token';
    const iat = Math.floor(Date.now() / 1000);
    const head = b64url(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
    const claim = b64url(enc.encode(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud, iat, exp: iat + 3600 })));
    const sig = b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(head + '.' + claim)));
    const r = await fetch(aud, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer') + '&assertion=' + head + '.' + claim + '.' + sig });
    if (!r.ok) throw new Error('Google refused the key (' + r.status + ')');
    const j = await r.json();
    const tok = { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000, project: sa.project_id };
    await this.s.put('gtok', tok);
    return tok;
  }
  async fcm(message, validateOnly) {
    const tok = await this.googleToken();
    const r = await fetch('https://fcm.googleapis.com/v1/projects/' + tok.project + '/messages:send', {
      method: 'POST', headers: { authorization: 'Bearer ' + tok.token, 'content-type': 'application/json' },
      body: JSON.stringify(validateOnly ? { validate_only: true, message } : { message }),
    });
    return r;
  }
  async flush() {
    const out = (await this.s.get('outbox')) || [];
    const phone = await this.s.get('phone');
    if (!out.length || !phone) return;
    try {
      const t = pushText(out);
      const r = await this.fcm({ token: phone.token, data: { kind: 'notion', seq: String((await this.s.get('seq')) || 0), title: t.title, body: clipBody(t.body) }, android: ANDROID_PUSH });
      if (r.status === 404 || r.status === 400) {
        const j = await r.json().catch(() => ({}));
        if (JSON.stringify(j).includes('UNREGISTERED') || r.status === 404) { await this.s.delete('phone'); await this.s.delete('outbox'); throw new Error('Phone no longer registered'); }
      }
      if (!r.ok) throw new Error('Google push answered ' + r.status);
      await this.s.delete('outbox');
      const st = await this.stat(), day = dayOf(Date.now());
      await this.stat({ sentDay: day, sentCount: (st.sentDay === day ? st.sentCount || 0 : 0) + 1 });
    } catch (e) { await this.fail('Push', e); }
  }
  // "Send test push" on the status page: the same Android settings as a real push, so it rings the same way (1a-5; data-only 1a-6)
  async testPush() {
    const phone = await this.s.get('phone');
    let t;
    if (!phone) t = { ok: false, at: Date.now(), msg: 'no phone registered' };
    else {
      try {
        // kind 'test': the APK draws it under its own tag, so it never replaces an unread real push
        const r = await this.fcm({ token: phone.token, data: { kind: 'test', title: 'Relay test', body: 'Test push from the relay' }, android: ANDROID_PUSH });
        const gone = r.status === 404 || (r.status === 400 && JSON.stringify(await r.clone().json().catch(() => ({}))).includes('UNREGISTERED'));
        if (gone) { await this.s.delete('phone'); await this.s.delete('outbox'); t = { ok: false, at: Date.now(), msg: 'no phone registered' }; }
        else t = r.ok ? { ok: true, at: Date.now() } : { ok: false, at: Date.now(), msg: 'Google answered ' + r.status };
      } catch (e) { t = { ok: false, at: Date.now(), msg: clip((e && e.message) || e, 120) }; }
    }
    await this.stat({ test: t });
    return t;
  }
  async checkGoogle() {
    let g;
    try {
      await this.s.delete('gtok');
      const r = await this.fcm({ topic: 'relaycheck', notification: { title: 'Relay check', body: 'Relay check' } }, true);
      g = r.ok ? { ok: true, at: Date.now() } : { ok: false, at: Date.now(), msg: 'Google answered ' + r.status };
    } catch (e) { g = { ok: false, at: Date.now(), msg: clip((e && e.message) || e, 120) }; }
    await this.stat({ google: g });
    return g;
  }

  // ---------- Phone (used by the app from relay block 1B) ----------
  async setPhone(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 4096) return { ok: false };
    await this.s.put('phone', { token, at: Date.now() });
    return { ok: true };
  }
  async changesSince(since) {
    const st = await this.stat();
    let seq = (await this.s.get('seq')) || 0;
    if (st.baselined && !(seq > 0)) { seq = 1; await this.s.put('seq', 1); }
    const log = (await this.s.get('log')) || [];
    const stored = await this.s.list({ prefix: 'row:' });
    const tracking = {};
    for (const [k, r] of stored) if (r.tracking) tracking[k.slice(4)] = r.tracking;
    const tooOld = since > 0 && since < seq && (log.length ? log[0].seq > since + 1 : true);
    if (!(since > 0) || since > seq || tooOld) {
      const rows = [];
      for (const [k, r] of stored) rows.push({ pageId: k.slice(4), supplier: r.supplier, customer: r.customer, status: r.status, tracking: r.tracking || '' });
      return { seq, first: true, ready: !!st.baselined, rows };
    }
    return { seq, first: false, ready: !!st.baselined, changes: log.filter((c) => c.seq > since), tracking };
  }

  // ---------- Slice 2: the phone's DONE -> the row's status ----------
  // b = {op: 'write', pageId, kind: collected|sent|office, expect} or {op: 'revert', pageId, expect, back}. The row is written only
  // when its status is still what the phone expects (the status at Accept, or the relay's own earlier write); otherwise the
  // office's value stays and the phone is told why. Answers {ok, result: written|already|changed|deleted, now, prev}.
  async write(b) {
    b = b || {};
    const pageId = String(b.pageId || '');
    if (!/^[A-Za-z0-9-]{1,64}$/.test(pageId)) return { status: 400, body: { error: 'Bad row' } };
    const cfg = configOf(this.env);
    if (!cfg) return { status: 503, body: { error: 'Statuses to follow are not set' } };
    const revert = b.op === 'revert';
    if (typeof b.expect !== 'string' || !b.expect.trim()) return { status: 400, body: { error: 'Expected status missing' } };
    const to = revert ? String(b.back || '') : (WRITE_KINDS.includes(b.kind) ? String(cfg.write[b.kind] || '') : '');
    if (!to.trim()) return { status: 400, body: { error: revert ? 'Bad status' : 'Write status not set' } };
    try {
      const ds = await this.source();
      const page = await this.napi('GET', '/pages/' + pageId);
      if (!page || page.object !== 'page' || page.archived || page.in_trash) return this.wrote(pageId, b, { ok: true, result: 'deleted' });
      const pr = page.properties || {};
      const cur = (pr[ds.status.name] && pr[ds.status.name].status && pr[ds.status.name].status.name) || '';
      // a retry of a write whose answer was lost: the row shows what this relay wrote, from what the phone expected -> written
      const own = await this.s.get('own:' + pageId);
      if (own && norm(own.status) === norm(to) && norm(cur) === norm(to) && norm(own.prev) === norm(b.expect)) return this.wrote(pageId, b, { ok: true, result: 'written', now: cur, prev: own.prev });
      if (norm(cur) === norm(to)) return this.wrote(pageId, b, { ok: true, result: 'already', now: cur });
      if (norm(cur) !== norm(b.expect)) return this.wrote(pageId, b, { ok: true, result: 'changed', now: cur });
      const row = this.rowOf(page, ds) || {};
      await this.s.put('own:' + pageId, { status: to, prev: cur, customer: row.customer || '', supplier: row.supplier || '', at: Date.now() });
      let done;
      try { done = await this.napi('PATCH', '/pages/' + pageId, { properties: { [ds.status.name]: { status: { name: to } } } }); }
      catch (e) { await this.s.delete('own:' + pageId); throw e; }
      if (!done) { await this.s.delete('own:' + pageId); return this.wrote(pageId, b, { ok: true, result: 'deleted' }); } // gone between the read and the write
      return this.wrote(pageId, b, { ok: true, result: 'written', now: to, prev: cur });
    } catch (e) { await this.fail('Notion write', e); return { status: 502, body: { error: clip((e && e.message) || e, 120) } }; }
  }
  async wrote(pageId, b, res) {
    await this.stat({ lastWrite: { at: Date.now(), result: res.result, now: res.now || '' } });
    return res;
  }

  // ---------- Status page data ----------
  async status(origin) {
    const st = await this.stat();
    const tokens = (await this.s.get('vt')) || [];
    const verified = tokens.find((t) => t.verified);
    const waiting = tokens.filter((t) => !t.verified).pop();
    const ds = await this.s.get('ds');
    const cfg = configOf(this.env);
    const pending = (await this.s.get('pending')) || {};
    const phone = await this.s.get('phone');
    const log = (await this.s.get('log')) || [];
    const day = dayOf(Date.now());
    return {
      build: BUILD,
      hookUrl: origin + '/notion/' + (await this.hookId()),
      notionToken: this.env.NOTION_TOKEN ? 'set' : 'missing',
      webhook: verified ? 'verified ' + when(verified.verified) : waiting ? 'waiting for Notion' : 'not set up',
      verificationToken: waiting ? waiting.t : '',
      statuses: !cfg ? 'not set' : ds ? ds.follow.length + ' of ' + ds.wanted + ' found' : cfg.statuses.length + ' set, not checked yet',
      lastEvent: when(st.lastEvent) || 'none yet',
      lastSweep: st.lastSweep ? when(st.lastSweep) + ' · rows in your statuses: ' + (st.sweepRows || 0) : 'none yet',
      google: !this.env.FCM_KEY ? 'missing' : !st.google ? 'set, not checked yet' : st.google.ok ? 'set, accepted by Google ' + when(st.google.at) : 'refused: ' + st.google.msg,
      phone: phone ? 'registered ' + when(phone.at) : 'not registered yet',
      test: !st.test ? '' : st.test.ok ? 'sent ' + when(st.test.at) : st.test.msg === 'no phone registered' ? 'no phone registered' : 'failed: ' + st.test.msg,
      waiting: Object.keys(pending).length,
      sentToday: st.sentDay === day ? st.sentCount || 0 : 0,
      lastWrite: st.lastWrite ? when(st.lastWrite.at) + ' · ' + ({ written: 'written', already: 'already set', changed: 'not written, row changed', deleted: 'not written, row deleted' })[st.lastWrite.result] + (st.lastWrite.now ? ' (' + st.lastWrite.now + ')' : '') : 'none yet',
      lastError: st.lastError ? st.lastError + ' (' + when(st.lastErrorAt) + ')' : 'none',
      changes: log.slice(-20).reverse().map((c) => ({ at: when(c.at), line: lineOf(c) })),
    };
  }
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Waypoint relay</title>
<style>body{font:15px/1.5 system-ui,sans-serif;margin:0;background:#00243C;color:#e8eef2}main{max-width:560px;margin:0 auto;padding:16px}h1{font-size:20px;margin:8px 0 14px}.card{background:#0c3552;border-radius:10px;padding:12px 14px;margin:0 0 12px}.row{display:flex;justify-content:space-between;gap:12px;padding:5px 0;border-bottom:1px solid #1d4663}.row:last-child{border:0}.k{color:#9fb6c6;flex:none}.v{text-align:right;overflow-wrap:anywhere}input{width:100%;box-sizing:border-box;padding:10px;border-radius:8px;border:1px solid #2c5a7a;background:#062b44;color:#fff;font-size:15px}button{margin:8px 8px 0 0;padding:9px 14px;border-radius:8px;border:0;background:#1d9e75;color:#fff;font-size:15px}button.q{background:#2c5a7a}.msg{color:#ffb4a8;min-height:1.4em}.chg{padding:5px 0;border-bottom:1px solid #1d4663;overflow-wrap:anywhere}.chg:last-child{border:0}.t{color:#9fb6c6;font-size:13px}h2{font-size:15px;margin:0 0 6px}</style></head><body><main>
<h1>Waypoint relay</h1>
<div class="card" id="keyCard"><label for="key" class="k">Relay key</label><input id="key" type="password" autocomplete="off"><button id="open">Open</button><div class="msg" id="msg"></div></div>
<div id="out" hidden><div class="card" id="rows"></div><div class="card"><button id="chkN">Check Notion now</button><button id="chkG">Check Google key</button><button id="chkT">Send test push</button><button id="again" class="q">Refresh</button><button id="forget" class="q">Forget key on this device</button></div><div class="card"><h2>Latest changes</h2><div id="chg"></div></div></div>
</main><script>
(function(){var $=function(i){return document.getElementById(i)};var key='';try{key=localStorage.getItem('relayKey')||''}catch(e){}
function el(t,c,x){var n=document.createElement(t);if(c)n.className=c;if(x!=null)n.textContent=x;return n}
function call(m,p){return fetch(p,{method:m,headers:{authorization:'Bearer '+key}}).then(function(r){return r.json().then(function(j){return{s:r.status,j:j}})})}
var LABELS=[['relay','Relay'],['hookUrl','Webhook address'],['notionToken','Notion token'],['webhook','Notion webhook'],['verificationToken','Notion verification token (paste into Notion)'],['statuses','Statuses followed'],['lastEvent','Last Notion event'],['lastSweep','Last sweep'],['google','Google push key'],['phone','Phone'],['test','Test push'],['send','Waiting to send'],['lastWrite','Last Notion write'],['lastError','Last error']];
function draw(d){d.relay='running \\u00b7 build '+d.build;d.send=d.waiting+' \\u00b7 Sent today: '+d.sentToday;var box=$('rows');box.textContent='';LABELS.forEach(function(l){if((l[0]==='verificationToken'||l[0]==='test')&&!d[l[0]])return;var r=el('div','row');r.appendChild(el('span','k',l[1]));r.appendChild(el('span','v',String(d[l[0]])));box.appendChild(r)});var c=$('chg');c.textContent='';if(!d.changes.length)c.appendChild(el('div','t','None yet'));d.changes.forEach(function(x){var r=el('div','chg');r.appendChild(el('div',null,x.line));r.appendChild(el('div','t',x.at));c.appendChild(r)})}
function load(){if(!key)return;$('msg').textContent='';call('GET','/status').then(function(a){if(a.s===200){try{localStorage.setItem('relayKey',key)}catch(e){}$('keyCard').hidden=true;$('out').hidden=false;draw(a.j)}else{$('out').hidden=true;$('keyCard').hidden=false;$('msg').textContent=a.j.error||'Could not open'}}).catch(function(){$('msg').textContent="Can't reach the relay"})}
$('open').onclick=function(){key=$('key').value.trim();if(!key){$('msg').textContent='Enter the relay key';return}load()};
function busy(b,p){var t=b.textContent;b.textContent='Checking…';b.disabled=true;var done=function(){b.textContent=t;b.disabled=false;load()};call('POST',p).then(done,done)}
$('again').onclick=load;$('chkN').onclick=function(){busy(this,'/check-notion')};$('chkG').onclick=function(){busy(this,'/check-google')};$('chkT').onclick=function(){busy(this,'/test-push')};
$('forget').onclick=function(){key='';try{localStorage.removeItem('relayKey')}catch(e){}$('out').hidden=true;$('keyCard').hidden=false;$('key').value=''};
load()})();
</script></body></html>`;

function corsOf(req) {
  const o = req.headers.get('origin') || '';
  if (!ORIGINS.includes(o)) return null;
  return { 'access-control-allow-origin': o, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'authorization, content-type', 'access-control-max-age': '86400', vary: 'Origin' };
}

export default {
  async fetch(req, env) {
    const cors = corsOf(req);
    const res = await this.route(req, env, cors);
    if (!cors) return res;
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  },
  async route(req, env, cors) {
    const url = new URL(req.url);
    const p = url.pathname, m = req.method;
    if (m === 'OPTIONS') return cors && (p === '/status' || p.startsWith('/phone/')) ? new Response(null, { status: 204 }) : text('not allowed', 403);
    if (m === 'GET' && p === '/health') return text('ok ' + BUILD);
    if (m === 'GET' && p === '/') return new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'" } });
    const relay = env.RELAY.get(env.RELAY.idFromName('relay'));
    if (m === 'POST' && p.startsWith('/notion/')) {
      const raw = await req.text();
      if (raw.length > 100000) return text('too large', 413);
      const r = await relay.notion(p.slice(8), raw, req.headers.get('x-notion-signature') || '');
      return text(r.body, r.status);
    }
    const key = env.RELAY_KEY || '';
    if (key.length < 16) return json({ error: 'Relay key: not set' }, 503);
    const got = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!got || !(await sameText(got, key))) return json({ error: 'Wrong key' }, 401);
    if (m === 'GET' && p === '/status') return json(await relay.status(url.origin));
    if (m === 'POST' && p === '/check-notion') return json(await relay.sweep());
    if (m === 'POST' && p === '/check-google') return json(await relay.checkGoogle());
    if (m === 'POST' && p === '/test-push') return json(await relay.testPush());
    if (m === 'POST' && p === '/phone/token') { let b = {}; try { b = await req.json(); } catch (e) {} return json(await relay.setPhone(b.token)); }
    if (m === 'POST' && p === '/phone/write') { let b = {}; try { b = await req.json(); } catch (e) {} const r = await relay.write(b); return r.status ? json(r.body, r.status) : json(r); }
    if (m === 'GET' && p === '/phone/changes') return json(await relay.changesSince(Number(url.searchParams.get('since')) || 0));
    return json({ error: 'Not found' }, 404);
  },
  async scheduled(ev, env, ctx) {
    ctx.waitUntil(env.RELAY.get(env.RELAY.idFromName('relay')).sweep());
  },
};

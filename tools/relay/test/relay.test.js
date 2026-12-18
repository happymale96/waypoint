// Runs the Worker on the real Workers runtime (workerd, through miniflare) with
// Notion and Google played by this script. Run: node test/relay.test.js
import { Miniflare } from 'miniflare';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const here = fileURLToPath(new URL('.', import.meta.url));
const src = fs.readFileSync(here + '../src/worker.js', 'utf8');
const HOLD = 700, KEY = 'test-relay-key-0123456789', DS = '04e2a519-0000-4000-8000-000000000001';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, ok, extra) => { if (ok) pass++; else { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); } };

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const SA = { project_id: 'proj-test', client_email: 'relay@proj-test.iam.gserviceaccount.com', token_uri: 'https://oauth2.googleapis.com/token', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
const STATUSES = ['Mine - Collect & Send', 'Mine To Collect', 'Mine To SEND', 'Not In This Database'];

const W = { pages: new Map(), req: [], tokenReqs: 0, jwtOk: null, sends: [], fcmStatus: 200, searchCount: 1, patches: [], patchStatus: 0 };
const page = (id, customer, status, supplier, editedAgoMs = 3600e3) => ({
  object: 'page', id, archived: false, in_trash: false, last_edited_time: new Date(Date.now() - editedAgoMs).toISOString(),
  parent: { type: 'data_source_id', data_source_id: DS },
  properties: {
    Customer: { id: 'title', type: 'title', title: [{ plain_text: customer }] },
    'Description ': { id: 'st%3A1', type: 'status', status: { name: status } },
    Supplier: { id: 'sup1', type: 'rich_text', rich_text: supplier ? [{ plain_text: supplier.slice(0, 3) }, { plain_text: supplier.slice(3) }] : [] },
    'Tracking ': { id: 'trk1', type: 'rich_text', rich_text: [] },
  },
});
const put = (id, c, s, sup, ago) => W.pages.set(id, page(id, c, s, sup, ago));
const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });

async function outside(request) {
  const u = new URL(request.url);
  const body = request.method === 'POST' || request.method === 'PATCH' ? await request.text() : '';
  if (u.host === 'api.notion.com') {
    W.req.push(request.method + ' ' + u.pathname);
    if (request.headers.get('authorization') !== 'Bearer ntn_test' || request.headers.get('notion-version') !== '2025-09-03') return J({}, 401);
    if (u.pathname === '/v1/search') return J({ results: Array.from({ length: W.searchCount }, () => ({ object: 'data_source', id: DS })) });
    if (u.pathname === '/v1/data_sources/' + DS) return J({ object: 'data_source', id: DS, properties: {
      Customer: { id: 'title', type: 'title' }, Supplier: { id: 'sup1', type: 'rich_text' }, 'Tracking ': { id: 'trk1', type: 'rich_text' },
      'Description ': { id: 'st%3A1', type: 'status', status: { options: ['Mine - Collect & Send', 'Mine To Collect', 'Mine To SEND', 'Ordered', 'Handed Over', 'Got It', 'At Base'].map((name) => ({ name })) } } } });
    if (u.pathname === '/v1/data_sources/' + DS + '/query') {
      const want = JSON.parse(body).filter.or.map((f) => f.status.equals);
      return J({ results: [...W.pages.values()].filter((p) => !p.in_trash && want.includes(p.properties['Description '].status.name)), has_more: false });
    }
    const m = u.pathname.match(/^\/v1\/pages\/(.+)$/);
    if (m && request.method === 'PATCH') { // slice 2: the relay writes the status (an unknown option is refused, as Notion does)
      const pg = W.pages.get(m[1]);
      if (!pg) return J({ object: 'error' }, 404);
      if (W.patchStatus) return J({ object: 'error' }, W.patchStatus);
      const want = JSON.parse(body).properties['Description '].status.name;
      if (!['Mine - Collect & Send', 'Mine To Collect', 'Mine To SEND', 'Ordered', 'Handed Over', 'Got It', 'At Base'].includes(want)) return J({ object: 'error' }, 400);
      pg.properties['Description '].status.name = want; pg.last_edited_time = new Date().toISOString();
      W.patches.push(m[1] + '=' + want);
      return J(pg);
    }
    if (m) return W.pages.has(m[1]) ? J(W.pages.get(m[1])) : J({ object: 'error' }, 404);
    return J({}, 400);
  }
  if (u.host === 'oauth2.googleapis.com') {
    W.tokenReqs++;
    const jwt = new URLSearchParams(body).get('assertion') || '';
    const [h, c, s] = jwt.split('.');
    const claim = JSON.parse(Buffer.from(c, 'base64url').toString());
    W.jwtOk = crypto.verify('RSA-SHA256', Buffer.from(h + '.' + c), publicKey, Buffer.from(s, 'base64url')) && claim.iss === SA.client_email && claim.scope === 'https://www.googleapis.com/auth/firebase.messaging' && claim.aud === SA.token_uri && claim.exp - claim.iat === 3600;
    return W.jwtOk ? J({ access_token: 'ya29.test', expires_in: 3600 }) : J({}, 400);
  }
  if (u.host === 'fcm.googleapis.com') {
    const b = JSON.parse(body);
    W.sends.push({ path: u.pathname, auth: request.headers.get('authorization'), b });
    if (W.fcmStatus !== 200) return J({ error: { details: [{ errorCode: 'UNREGISTERED' }] } }, W.fcmStatus);
    return J({ name: 'projects/proj-test/messages/1' });
  }
  return J({}, 599);
}

const make = (bindings, code, persist) => new Miniflare(Object.assign({
  modules: [{ type: 'ESModule', path: 'worker.js', contents: code || src }], compatibilityDate: '2026-07-01',
  durableObjects: { RELAY: { className: 'Relay', useSQLite: true } }, bindings, outboundService: outside,
}, persist ? { durableObjectsPersist: persist } : {}));
const FULL = { HOLD_MS: String(HOLD), RELAY_KEY: KEY, NOTION_TOKEN: 'ntn_test', FCM_KEY: JSON.stringify(SA), CONFIG: JSON.stringify({ statuses: STATUSES, supplier: 'supplier' }) };
let mf = make(FULL);
const B = 'https://relay.test';
const get = async (p, key = KEY) => { const r = await mf.dispatchFetch(B + p, { headers: key ? { authorization: 'Bearer ' + key } : {} }); return { s: r.status, t: await r.text() }; };
const getj = async (p, key) => { const r = await get(p, key); return { s: r.s, j: JSON.parse(r.t) }; };
const post = async (p, body, key = KEY) => { const r = await mf.dispatchFetch(B + p, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, key ? { authorization: 'Bearer ' + key } : {}), body: body ? JSON.stringify(body) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };
let HOOK = '', VT = 'secret_verify_abc';
const hook = async (obj, token = VT, path = HOOK) => {
  const raw = JSON.stringify(obj);
  const headers = { 'content-type': 'application/json' };
  if (token) headers['x-notion-signature'] = 'sha256=' + crypto.createHmac('sha256', token).update(raw).digest('hex');
  const r = await mf.dispatchFetch(B + path, { method: 'POST', headers, body: raw });
  return r.status;
};
const ev = (type, id, props) => ({ id: crypto.randomUUID(), type, entity: { id, type: 'page' }, data: Object.assign({ parent: { id: DS, type: 'data_source' } }, props ? { updated_properties: props } : {}) });
const log = async () => (await getj('/phone/changes?since=1')).j;
const kinds = (l, from) => l.changes.filter((c) => c.seq > from).map((c) => c.kind + (c.push ? '' : '-quiet'));

try {
  // 1. Doors
  let r = await get('/health', null); check('health is public', r.s === 200 && /^ok 2a-/.test(r.t), r);
  r = await get('/', null); check('page served, holds no data', r.s === 200 && r.t.includes('Waypoint relay') && !r.t.includes('ntn_') && !r.t.includes(KEY));
  check('status needs a key', (await get('/status', null)).s === 401);
  check('status refuses a wrong key', (await get('/status', 'wrong-key-wrong-key-wrong')).s === 401);
  check('phone API refuses a wrong key', (await get('/phone/changes?since=0', 'nope')).s === 401);
  let st = (await getj('/status')).j;
  HOOK = new URL(st.hookUrl).pathname;
  check('fresh status', st.webhook === 'not set up' && st.notionToken === 'set' && st.phone === 'not registered yet' && st.lastError === 'none' && /^\/notion\/[0-9a-f]{40}$/.test(HOOK), st);

  // 1b. Browser doors (CORS): the app's web view may call the keyed API, other pages may not
  const opt = (p, origin) => mf.dispatchFetch(B + p, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' } });
  let o = await opt('/phone/changes?since=0', 'https://localhost');
  check('preflight from the app is answered', o.status === 204 && o.headers.get('access-control-allow-origin') === 'https://localhost' && /authorization/.test(o.headers.get('access-control-allow-headers') || ''), o.status);
  o = await opt('/phone/changes?since=0', 'https://evil.example');
  check('preflight from another page is refused', o.status === 403 && !o.headers.get('access-control-allow-origin'), o.status);
  o = await opt('/notion/' + '0'.repeat(40), 'https://localhost');
  check('no preflight for the webhook door', o.status === 403, o.status);
  o = await mf.dispatchFetch(B + '/phone/changes?since=0', { headers: { origin: 'https://localhost', authorization: 'Bearer ' + KEY } });
  check('keyed answer carries the allow header', o.status === 200 && o.headers.get('access-control-allow-origin') === 'https://localhost'); await o.text();
  o = await mf.dispatchFetch(B + '/phone/changes?since=0', { headers: { origin: 'https://localhost' } });
  check('a refused call is still readable by the app (401 with the header)', o.status === 401 && o.headers.get('access-control-allow-origin') === 'https://localhost'); await o.text();
  o = await mf.dispatchFetch(B + '/phone/changes?since=0', { headers: { origin: 'https://evil.example', authorization: 'Bearer ' + KEY } });
  check('another page gets no allow header', !o.headers.get('access-control-allow-origin')); await o.text();

  // 2. Webhook handshake and signature
  check('wrong webhook address', (await hook({ verification_token: 'x' }, null, '/notion/' + '0'.repeat(40))) === 404);
  check('handshake accepted', (await hook({ verification_token: VT }, null)) === 200);
  st = (await getj('/status')).j;
  check('token shown while waiting', st.webhook === 'waiting for Notion' && st.verificationToken === VT);
  check('unsigned event refused', (await hook(ev('page.created', 'p-x'), null)) === 401);
  check('wrongly signed event refused', (await hook(ev('page.created', 'p-x'), 'secret_other')) === 401);

  // 3. Baseline sweep is silent; first sync gives the rows
  put('p1', 'Alpha Yusrie', 'Mine - Collect & Send', 'Bearing Co 6204 x2');
  put('p2', 'Beta Stan', 'Mine To SEND', 'IN OFFICE Relay 24V');
  put('p3', 'Gamma', 'Ordered', 'Valve Shop');
  r = await post('/check-notion'); check('baseline sweep ok', r.j.ok && r.j.rows === 2 && r.j.changes === 0, r.j);
  st = (await getj('/status')).j;
  check('statuses matched against the schema', st.statuses === '3 of 4 found' && /rows in your statuses: 2$/.test(st.lastSweep), st);
  let first = (await getj('/phone/changes?since=0')).j;
  check('first sync lists current rows; the counter starts at 1 after the baseline', first.first && first.ready && first.rows.length === 2 && first.seq === 1 && first.rows.every((x) => x.tracking === '') && first.rows.find((x) => x.pageId === 'p2').supplier === 'IN OFFICE Relay 24V', first);
  check('nothing logged at baseline', st.changes.length === 0);
  let x0 = (await getj('/phone/changes?since=1')).j;
  check('since 1 right after the baseline: no first sync, no changes', x0.first === false && x0.changes.length === 0 && x0.seq === 1, x0);
  x0 = (await getj('/phone/changes?since=0.5')).j;
  check('a since the log cannot answer is told to sync afresh', x0.first === true && x0.rows.length === 2, x0);

  // 4. Phone registers; a new row: two edits, one push, after the hold
  check('short phone token refused', (await post('/phone/token', { token: 'x' })).j.ok === false);
  check('phone token stored', (await post('/phone/token', { token: 'fcm-device-token-0123456789abcdef' })).j.ok === true);
  put('p4', 'Delta', 'Mine To Collect', 'Hose Maker hose 2m', 0);
  W.req.length = 0;
  const t0 = Date.now();
  check('signed event accepted', (await hook(ev('page.created', 'p4'))) === 200);
  st = (await getj('/status')).j;
  check('verified, token gone from the page', /^verified /.test(st.webhook) && st.verificationToken === '' && st.waiting === 1, st);
  await sleep(400);
  W.pages.get('p4').properties.Supplier.rich_text = [{ plain_text: 'Hose Maker hose 3m' }];
  await hook(ev('page.properties_updated', 'p4', ['sup1']));
  await sleep(HOLD - 250);
  check('still held after the second edit', W.sends.length === 0 && (await getj('/status')).j.waiting === 1);
  await sleep(700);
  check('one push, after the hold', W.sends.length === 1 && Date.now() - t0 >= 400 + HOLD, W.sends.length);
  const m = W.sends[0] && W.sends[0].b.message;
  check('push text', m && !m.notification && m.data.kind === 'notion' && m.data.title === 'Notion: 1 change' && m.data.body === 'New: Hose Maker hose 3m → Delta' && m.token === 'fcm-device-token-0123456789abcdef' && m.android.priority === 'HIGH' && m.android.ttl === '3600s' && !m.android.notification && Object.values(m.data).every((v) => typeof v === 'string'), m);
  check('push went to the right project with the token', W.sends[0].path === '/v1/projects/proj-test/messages:send' && W.sends[0].auth === 'Bearer ya29.test' && W.jwtOk === true && W.tokenReqs === 1);
  let l = await log(); check('logged as New', l.seq === 2 && l.changes[0].kind === 'new' && l.changes[0].pageId === 'p4', l);

  // 5. Tracking-only edit: dropped with no Notion request
  W.req.length = 0;
  await hook(ev('page.properties_updated', 'p4', ['trk1']));
  await sleep(HOLD + 400);
  check('tracking edit dropped without a fetch', W.req.length === 0 && W.sends.length === 1 && (await log()).seq === 2, W.req);
  await hook(ev('page.properties_updated', 'p4', ['st:1']));
  await sleep(HOLD + 400);
  check('status id matched after decoding, no change made', W.req.includes('GET /v1/pages/p4') && (await log()).seq === 2, W.req);

  // 6. The change rules
  let seq = 2;
  const edit = async (id, f, type = 'page.properties_updated') => { if (f) f(W.pages.get(id)); await hook(ev(type, id)); await sleep(HOLD + 500); const x = await log(); const k = kinds(x, seq); seq = x.seq; return { k, x }; };
  let e = await edit('p1', (p) => { p.properties.Customer.title = [{ plain_text: 'Alpha Niza' }]; });
  check('customer edit -> Changed', e.k.join() === 'changed' && e.x.changes.at(-1).was.customer === 'Alpha Yusrie', e.k);
  check('second push reused the Google token', W.sends.length === 2 && W.tokenReqs === 1 && W.sends[1].b.message.data.body === 'Changed: Bearing Co 6204 x2 → Alpha Niza');
  e = await edit('p1', (p) => { p.properties.Customer.title = [{ plain_text: 'Omega' }]; p.properties.Supplier.rich_text = [{ plain_text: 'Motor House 1HP' }]; });
  check('customer + supplier -> Removed + New', e.k.join() === 'removed,new', e.k);
  check('reused row: both logged, only the New line rings (1a-5)', W.sends.length === 3 && W.sends[2].b.message.data.title === 'Notion: 1 change' && W.sends[2].b.message.data.body === 'New: Motor House 1HP → Omega', W.sends[2] && W.sends[2].b.message.data);
  e = await edit('p1', (p) => { p.properties['Description '].status.name = 'Mine To SEND'; });
  check('status change inside his statuses -> Changed, pushed with the new status', e.k.join() === 'changed' && W.sends.length === 4 && W.sends[3].b.message.data.body === 'Changed: Motor House 1HP → Omega · now: Mine To SEND', W.sends[3] && W.sends[3].b.message.data);
  e = await edit('p1', (p) => { p.properties['Description '].status.name = 'Handed Over'; });
  check('status leaves -> Removed, logged, not rung (1a-5)', e.k.join() === 'removed' && e.x.changes.at(-1).now === 'Handed Over' && W.sends.length === 4, e.k);
  e = await edit('p3', (p) => { p.properties['Description '].status.name = 'mine to collect '; });
  check('status enters, case and spaces forgiven -> New', e.k.join() === 'new', e.k);
  e = await edit('p3', (p) => { p.properties['Description '].status.name = 'Mine To Collect'; });
  check('same status retyped -> nothing', e.k.join() === '', e.k);
  W.pages.delete('p3');
  e = await edit('p3', null, 'page.deleted');
  check('deleted row -> Removed', e.k.join() === 'removed' && e.x.changes.at(-1).now === 'deleted', e.k);
  W.pages.get('p2').in_trash = true;
  e = await edit('p2', null, 'page.deleted');
  check('trashed row -> Removed', e.k.join() === 'removed', e.k);
  e = await edit('p2', (p) => { p.in_trash = false; }, 'page.undeleted');
  check('restored row -> New', e.k.join() === 'new', e.k);
  e = await edit('p4', null, 'page.content_updated');
  check('content-only event ignored', e.k.join() === '');

  // 7. Sweep catches what the webhook missed; a fresh edit is still held
  const sends0 = W.sends.length;
  put('p5', 'Epsilon', 'Mine To Collect', 'Old edit', 3600e3);
  put('p6', 'Zeta', 'Mine To Collect', 'Fresh edit', 0);
  r = await post('/check-notion');
  let x = await log(); let k = kinds(x, seq); seq = x.seq;
  check('sweep applies the old edit at once', r.j.ok && k.join() === 'new' && x.changes.at(-1).pageId === 'p5', { k, r: r.j });
  check('sweep holds the fresh edit', (await getj('/status')).j.waiting === 1);
  await sleep(HOLD + 600);
  x = await log(); k = kinds(x, seq); seq = x.seq;
  check('held row sent after its hold', k.join() === 'new' && x.changes.at(-1).pageId === 'p6' && W.sends.length === sends0 + 2, k);
  W.pages.get('p5').properties['Description '].status.name = 'Handed Over';
  W.pages.get('p5').last_edited_time = new Date(Date.now() - 3600e3).toISOString();
  const w = await mf.getWorker(); await w.scheduled({ cron: '*/15 * * * *' }); await sleep(600);
  x = await log(); k = kinds(x, seq); seq = x.seq;
  check('scheduled sweep sees a row that left', k.join() === 'removed' && x.changes.at(-1).pageId === 'p5', k);
  r = await post('/check-notion'); x = await log();
  check('a second sweep changes nothing', r.j.changes === 0 && x.seq === seq);
  W.pages.get('p6').properties['Tracking '].rich_text = [{ plain_text: 'SF1234567890' }];
  r = await post('/check-notion'); x = await log();
  check('a tracking number alone is no change, but the phone can read it', r.j.changes === 0 && x.seq === seq && (await getj('/phone/changes?since=0')).j.rows.find((y) => y.pageId === 'p6').tracking === 'SF1234567890' && x.tracking.p6 === 'SF1234567890', x.tracking);
  check('later sync gets only later changes', (await getj('/phone/changes?since=' + (seq - 1))).j.changes.length === 1 && (await getj('/phone/changes?since=' + seq)).j.changes.length === 0);
  check('a since beyond the log falls back to first sync', (await getj('/phone/changes?since=99999')).j.first === true);

  // 8. Status page lines and Google check
  r = await post('/check-google');
  const v = W.sends.at(-1).b;
  check('Google check is a dry run to a topic', r.j.ok === true && v.validate_only === true && v.message.topic === 'relaycheck' && !v.message.token && W.tokenReqs === 2, v);
  st = (await getj('/status')).j;
  check('status after a working day', /^set, accepted by Google /.test(st.google) && /^registered /.test(st.phone) && st.lastError === 'none' && st.sentToday === W.sends.filter((s) => !s.b.validate_only).length && st.changes.length === seq - 1 && st.changes[0].line === 'Removed: Old edit → Epsilon' && /^\d{1,2} [A-Z][a-z]{2} \d{1,2}:\d\d (am|pm)$/.test(st.changes[0].at), st);
  check('no test push yet: the line is empty', st.test === '', st.test);
  r = await post('/test-push');
  const tp = W.sends.at(-1).b.message;
  check('test push goes to the phone with the same Android settings as a real push', r.j.ok === true && tp.token === 'fcm-device-token-0123456789abcdef' && !tp.notification && tp.data.title === 'Relay test' && tp.data.body === 'Test push from the relay' && tp.data.kind === 'test' && tp.android.priority === 'HIGH' && !tp.android.notification, tp);
  st = (await getj('/status')).j;
  check('status shows the test push as sent', /^sent \d{1,2} [A-Z][a-z]{2} \d{1,2}:\d\d (am|pm)$/.test(st.test), st.test);
  check('status move shows the new status', st.changes.some((c) => c.line === 'Changed: Motor House 1HP → Omega · now: Mine To SEND'), st.changes.map((c) => c.line));

  // 9. Failures
  W.fcmStatus = 404;
  e = await edit('p4', (p) => { p.properties.Customer.title = [{ plain_text: 'Delta 2' }]; });
  st = (await getj('/status')).j;
  check('unregistered phone is dropped, change still logged', e.k.join() === 'changed' && st.phone === 'not registered yet' && /^Push: Phone no longer registered/.test(st.lastError), st.lastError);
  W.fcmStatus = 200;
  const n = W.sends.length;
  e = await edit('p4', (p) => { p.properties.Customer.title = [{ plain_text: 'Delta 3' }]; });
  check('no phone, no push, change logged', e.k.join() === 'changed' && W.sends.length === n);
  r = await post('/test-push');
  st = (await getj('/status')).j;
  check('test push with no phone: said so, nothing sent', r.j.ok === false && st.test === 'no phone registered' && W.sends.length === n, st.test);
  const pg = await mf.dispatchFetch('http://relay.test/');
  const html = await pg.text();
  check('status page has the Send test push button', html.includes('<button id="chkT">Send test push</button>') && html.includes("['test','Test push']") && html.includes("'/test-push'"));
  W.searchCount = 2;
  await mf.dispose();
  W.searchCount = 1;
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-persist-'));
    let old = '';
    try { old = execFileSync('git', ['show', '4e55005:tools/relay/src/worker.js'], { cwd: here, encoding: 'utf8' }); } catch (e) { old = ''; }
    if (!old) check('build 1a-3 found in git for the upgrade test', false);
    else {
      put('p7', 'Theta', 'Mine To Collect', 'Parcel', 3600e3);
      W.pages.get('p7').properties['Tracking '].rich_text = [{ plain_text: 'SF999' }];
      mf = make(FULL, old, dir);
      await post('/check-notion');
      check('1a-3 knows no tracking', (await getj('/phone/changes?since=0')).j.rows.every((y) => y.tracking === undefined));
      await mf.dispose();
      mf = make(FULL, src, dir);
      const a = (await getj('/phone/changes?since=0')).j;
      check('1a-3 left the counter at 0: 1a-4 moves it to 1', a.seq === 1 && (await getj('/phone/changes?since=1')).j.first === false, a.seq);
      W.req.length = 0;
      await post('/check-notion');
      const b = (await getj('/phone/changes?since=0')).j;
      check('1a-4 reads the columns again at once: Tracking arrives', W.req.includes('POST /v1/search') && b.rows.find((y) => y.pageId === 'p7').tracking === 'SF999', { req: W.req, rows: b.rows });
      await mf.dispose();
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // 10. Slice 2: the phone's DONE writes the row's status (2a-1). Status names are invented, as everywhere in this file.
  {
    const GOT = 'Got It', OVER = 'Handed Over', BASE = 'At Base';
    const FULLW = Object.assign({}, FULL, { CONFIG: JSON.stringify({ statuses: STATUSES, supplier: 'supplier', write: { collected: GOT, sent: OVER, office: BASE, tosend: 'Mine To SEND' } }) });
    mf = make(FULL);
    let w = await post('/phone/write', { op: 'write', pageId: 'p6', kind: 'sent', expect: 'Mine To Collect' });
    check('write with no write statuses set: refused, nothing written', w.s === 400 && /Write status not set/.test(w.j.error) && !W.patches.length, w);
    await mf.dispose();
    mf = make(FULLW);
    check('write needs the key', (await post('/phone/write', { op: 'write', pageId: 'p6', kind: 'sent', expect: 'x' }, null)).s === 401);
    check('a bad row id is refused', (await post('/phone/write', { op: 'write', pageId: '../x', kind: 'sent', expect: 'x' })).s === 400);
    check('an unknown kind is refused', (await post('/phone/write', { op: 'write', pageId: 'p6', kind: 'done', expect: 'x' })).s === 400);
    w = await post('/phone/write', { op: 'write', pageId: 'p6', kind: 'sent' });
    check('no expected status: refused, nothing written (fix 12)', w.s === 400 && /Expected status missing/.test(w.j.error) && !W.patches.length, w);
    put('w1', 'Wcust', 'Mine - Collect & Send', 'Wsup bearing', 3600e3);
    put('w2', 'Wcust2', 'Mine To SEND', 'Wsup2 relay', 3600e3);
    put('w3', 'Wcust3', 'Mine To Collect', 'Wsup3 hose', 3600e3);
    put('w4', 'Wcust4', 'Mine To SEND', 'Wsup4 cable', 3600e3);
    await post('/check-notion'); // baseline
    await post('/check-notion');
    check('the rows are known to the relay first', (await getj('/phone/changes?since=0')).j.rows.some((y) => y.pageId === 'w1'));
    W.sends.length = 0;
    let s0 = (await log()).seq;
    w = await post('/phone/write', { op: 'write', pageId: 'w1', kind: 'collected', expect: 'Mine - Collect & Send' });
    check('unchanged row: written', w.s === 200 && w.j.result === 'written' && w.j.now === GOT && w.j.prev === 'Mine - Collect & Send' && W.patches.at(-1) === 'w1=' + GOT, w.j);
    w = await post('/phone/write', { op: 'write', pageId: 'w1', kind: 'collected', expect: 'Mine - Collect & Send' });
    check('the same write again (its answer was lost): "written", not "already" (fix 5)', w.j.result === 'written' && w.j.prev === 'Mine - Collect & Send' && W.patches.filter((p) => p.startsWith('w1=')).length === 1, w.j);
    await post('/check-notion'); await sleep(HOLD + 500); await post('/check-notion');
    await post('/check-notion');
    let x = await log();
    check('its own write is never a change for the phone (no card, no push)', W.req.filter((q) => q === 'GET /v1/pages/w1').length >= 2 && x.seq === s0 && !x.changes.some((c) => c.pageId === 'w1' && c.seq > s0) && W.sends.length === 0, x.changes.filter((c) => c.seq > s0));
    w = await post('/phone/write', { op: 'write', pageId: 'w1', kind: 'sent', expect: GOT });
    check('next write expects its own earlier write: written', w.j.result === 'written' && w.j.now === OVER && w.j.prev === GOT, w.j);
    w = await post('/phone/write', { op: 'revert', pageId: 'w1', expect: OVER, back: GOT });
    check('undo while the row still shows its write: put back', w.j.result === 'written' && w.j.now === GOT && W.patches.at(-1) === 'w1=' + GOT, w.j);
    w = await post('/phone/write', { op: 'revert', pageId: 'w1', expect: GOT, back: 'Mine - Collect & Send' });
    check('undo back into his statuses: written', w.j.result === 'written' && w.j.now === 'Mine - Collect & Send', w.j);
    await post('/check-notion'); await sleep(HOLD + 500); await post('/check-notion');
    await post('/check-notion');
    x = await log();
    check('the row back in his statuses by its own write: still no card', !x.changes.some((c) => c.pageId === 'w1' && c.seq > s0) && W.sends.length === 0, x.changes.filter((c) => c.seq > s0));
    // road note 107 (18 Dec): a collect-and-send row, once collected, gets the "to send" status - one of his own statuses
    w = await post('/phone/write', { op: 'write', pageId: 'w1', kind: 'tosend', expect: 'Mine - Collect & Send' });
    check('tosend: written with its CONFIG name', w.j.result === 'written' && w.j.now === 'Mine To SEND' && W.patches.at(-1) === 'w1=Mine To SEND', w.j);
    await post('/check-notion'); await sleep(HOLD + 500); await post('/check-notion');
    await post('/check-notion');
    x = await log();
    check('tosend: a move between his statuses by its own write rings nothing', !x.changes.some((c) => c.pageId === 'w1' && c.seq > s0) && W.sends.length === 0, x.changes.filter((c) => c.seq > s0));
    w = await post('/phone/write', { op: 'write', pageId: 'w1', kind: 'sent', expect: 'Mine To SEND' });
    check('then sent, from its own "to send"', w.j.result === 'written' && w.j.now === OVER, w.j);
    w = await post('/phone/write', { op: 'revert', pageId: 'w1', expect: OVER, back: 'Mine - Collect & Send' });
    check('(put back for the checks below)', w.j.result === 'written' && w.j.now === 'Mine - Collect & Send', w.j);
    await post('/check-notion'); await sleep(HOLD + 500); await post('/check-notion');
    W.pages.get('w2').properties['Description '].status.name = 'Mine To Collect';
    w = await post('/phone/write', { op: 'write', pageId: 'w2', kind: 'sent', expect: 'Mine To SEND' });
    check('office changed the row: not written, says what it is now', w.j.result === 'changed' && w.j.now === 'Mine To Collect' && !W.patches.some((p) => p.startsWith('w2=')), w.j);
    W.pages.get('w2').properties['Description '].status.name = OVER;
    w = await post('/phone/write', { op: 'write', pageId: 'w2', kind: 'sent', expect: 'Mine To SEND' });
    check('row already at the target: not written, says so', w.j.result === 'already' && w.j.now === OVER && !W.patches.some((p) => p.startsWith('w2=')), w.j);
    w = await post('/phone/write', { op: 'write', pageId: 'gone', kind: 'sent', expect: 'Mine To SEND' });
    check('deleted row: not written, says so', w.j.result === 'deleted', w.j);
    W.pages.get('w3').in_trash = true;
    w = await post('/phone/write', { op: 'write', pageId: 'w3', kind: 'collected', expect: 'Mine To Collect' });
    check('row in the trash counts as deleted', w.j.result === 'deleted', w.j);
    W.pages.get('w3').in_trash = false;
    W.patchStatus = 403;
    w = await post('/phone/write', { op: 'write', pageId: 'w3', kind: 'collected', expect: 'Mine To Collect' });
    let st2 = (await getj('/status')).j;
    check('Notion refuses (no Update content yet): error to the phone, nothing kept, on the status page', w.s === 502 && /403/.test(w.j.error) && /^Notion write: Notion answered 403/.test(st2.lastError), { w, e: st2.lastError });
    W.patchStatus = 0;
    w = await post('/phone/write', { op: 'write', pageId: 'w3', kind: 'collected', expect: 'Mine To Collect' });
    check('after a refusal the next try writes', w.j.result === 'written', w.j);
    await post('/check-notion'); await sleep(HOLD + 500); // the sweep sees that write
    st2 = (await getj('/status')).j;
    check('status page: Last Notion write', new RegExp('· written \\(' + GOT + '\\)$').test(st2.lastWrite), st2.lastWrite);
    s0 = (await log()).seq;
    W.pages.get('w3').properties['Description '].status.name = 'Mine To Collect'; // the office puts it back by hand
    await post('/check-notion'); await sleep(HOLD + 500);
    x = await log();
    check('the office changing it later is a change again (New card)', x.changes.some((c) => c.pageId === 'w3' && c.seq > s0 && c.kind === 'new'), x.changes.filter((c) => c.seq > s0));
    // fix 8: an office edit of Customer / Supplier right after the relay's own write is still a change
    w = await post('/phone/write', { op: 'revert', pageId: 'w4', expect: 'Mine To SEND', back: 'Mine To Collect' });
    check('a revert into another of his statuses: written', w.j.result === 'written', w.j);
    s0 = (await log()).seq;
    W.pages.get('w4').properties.Customer.title = [{ plain_text: 'Wcust4 New' }];
    await post('/check-notion'); await sleep(HOLD + 500); await post('/check-notion');
    x = await log();
    check('Customer edited after the relay\'s own write: a CHANGED card, not swallowed (fix 8)', x.changes.some((c) => c.pageId === 'w4' && c.seq > s0 && c.kind === 'changed'), x.changes.filter((c) => c.seq > s0));
    w = await post('/phone/write', { op: 'write', pageId: 'w3', kind: 'nonsense-revert', expect: 'x' });
    check('nonsense kind refused', w.s === 400);
    W.pages.get('w2').properties['Description '].status.name = 'Mine To SEND';
    w = await post('/phone/write', { op: 'revert', pageId: 'w2', expect: 'Mine To SEND', back: 'Not A Status' });
    check('undo to an unknown status: Notion refuses, phone told', w.s === 502, w);
    w = await post('/phone/write', { op: 'revert', pageId: 'w2', expect: 'Mine To SEND', back: '' });
    check('undo to an empty status: refused (fix 12)', w.s === 400, w);
    const pg2 = await (await mf.dispatchFetch('http://relay.test/')).text();
    check('status page lists Last Notion write', pg2.includes("['lastWrite','Last Notion write']"));
    await mf.dispose();
  }
  W.searchCount = 2;

  mf = make(FULL);
  r = await post('/check-notion');
  st = (await getj('/status')).j;
  check('two databases visible -> refuses, says so', r.j.ok === false && /^Sweep: Expected 1 Notion database, found 2/.test(st.lastError), st.lastError);
  await mf.dispose();
  mf = make({ HOLD_MS: String(HOLD), RELAY_KEY: KEY });
  st = (await getj('/status')).j;
  check('nothing set: page says so', st.notionToken === 'missing' && st.google === 'missing' && st.statuses === 'not set' && st.webhook === 'not set up');
  r = await post('/check-notion'); check('sweep without setup fails softly', r.j.ok === false);
  r = await post('/check-google'); check('Google check without a key fails softly', r.j.ok === false && /missing/.test(r.j.msg), r.j);
  await mf.dispose();
  mf = make({ HOLD_MS: String(HOLD), RELAY_KEY: 'short' });
  check('short relay key: locked', (await get('/status', 'short')).s === 503 && (await get('/health', null)).s === 200);
} catch (err) { fail++; console.log('CRASH', err && err.stack || err); }
await mf.dispose().catch(() => {});
console.log('relay.test: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

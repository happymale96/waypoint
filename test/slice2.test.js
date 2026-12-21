// Relay slice 2 (17 Dec): DONE writes the Notion row's status back. Pure rules in notion.js: desiredOf, plan, applyWrite,
// writeNote, endDayNotes, writeRow, ownRow. Every status name here is invented (the office's real names live only in the relay's
// CONFIG). Run: node test/slice2.test.js
const N = require('../notion.js');
let pass = 0, fail = 0;
const ok = (c, name, extra) => { if (c) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, { got: a, want: b });

const GOT = 'Got It', SENT = 'Handed Over', BASE_ST = 'At Base', LATER = 'Later Pickup', CLOSED = 'Closed Out'; // invented
const OFF = 'pOff', ctxOf = (loose, jobs) => ({ office: OFF, officeName: 'Office (Works)', loose: loose || [], jobs: jobs || [] });
const ctx = (loose) => ctxOf(loose);
const pk = (placeId, done) => ({ placeId, item: 'x', done: !!done });
const job = (id, o) => Object.assign({ id, status: 'pending', pickups: [], deliveryPlaceId: 'pCust', notionPageId: 'row1', notionBase: 'Base Status', notionRow: { status: 'Row Status' } }, o);
const T0 = 1e12, H = N.WRITE_HOLD_MS;
const nc = (a) => (a || []).map((x) => { const y = Object.assign({}, x); delete y.cycle; return y; }); // the cycle each action carries (checked in part 12)
const step = (W, jobs, c, t) => N.plan(N.plan(W, jobs, c, t).writes, jobs, c, t + H); // a want, then the same want 10 s later

console.log('1. What a row should say (desiredOf)');
eq(N.desiredOf([job('a', { pickups: [pk('pSup', false)] })], ctx()), { kind: null }, 'nothing collected yet: nothing');
eq(N.desiredOf([job('a', { pickups: [pk('pSup', true)] })], ctx()), { kind: 'collected' }, 'collected at the supplier: collected');
eq(N.desiredOf([job('a', { status: 'done', pickups: [pk('pSup', true)] })], ctx()), { kind: 'sent' }, 'delivered to the customer: sent');
eq(N.desiredOf([job('a', { status: 'done', pickups: [pk('pSup', true)], deliveryPlaceId: OFF })], ctx()), { kind: 'office' }, 'delivered to the office: office');
eq(N.desiredOf([job('a', { pickups: [pk(OFF, true)] })], ctx()), { kind: null }, 'picked up at the office (already in L-Tech hands): nothing');
eq(N.desiredOf([job('a', { status: 'done', pickups: [], inHandItem: 'fuse' })], ctx()), { kind: 'sent' }, 'in-hand item delivered: sent');
const co = job('c', { status: 'done', deliveryPlaceId: null, pickups: [pk('pSup', true)] });
eq(N.desiredOf([co], ctx()), { kind: 'collected' }, 'collect-only, item still with him: collected');
eq(N.desiredOf([co], ctx([{ id: 'loose_c', status: 'dropped', droppedPlace: 'Office (Works)' }])), { kind: 'office' }, 'collect-only dropped off at the office: office');
eq(N.desiredOf([co], ctx([{ id: 'loose_c', status: 'dropped', droppedPlace: 'Somewhere else' }])), { kind: 'collected' }, 'dropped off elsewhere: stays collected');
eq(N.desiredOf([job('a', { status: 'done', pickups: [pk('pSup', true)] })], ctx([{ id: 'tb1', takenBack: { jobId: 'a' }, status: 'with-me' }])), { kind: 'collected' }, 'Took back an item: no sent (back to collected)');
eq(N.desiredOf([job('a', { status: 'cancelled', pickups: [pk('pSup', true)] })], ctx()), { freeze: true }, 'a cancelled job writes nothing (someone else at L-Tech does it)');
eq(N.desiredOf([job('a', { status: 'done', pickups: [pk('pSup', true)] }), job('b', { status: 'cancelled' })], ctx()), { kind: 'collected' }, 'one of two cancelled: never sent');
eq(N.desiredOf([job('e', { errandPlaceId: 'pBank', deliveryPlaceId: null, status: 'done' })], ctx()), { kind: null }, 'an errand writes nothing');
eq(N.desiredOf([], ctx()), { freeze: true }, 'no job on the row: change nothing');

console.log('1b. A crossed-out item delivered later by "Deliver to…" (fix 4)');
{
  const a = job('a', { status: 'done', pickups: [pk('pSup', true)] });
  const tb = { id: 'takeback_a_0', takenBack: { jobId: 'a' }, status: 'converted', convertedJobId: 'n1' };
  const n1 = { id: 'n1', status: 'pending', inHandItem: 'x', deliveryPlaceId: 'pCust', pickups: [], looseId: 'takeback_a_0' };
  eq(N.desiredOf([a], ctxOf([tb], [a, n1])), { kind: 'collected' }, 'the item out again but not yet delivered: collected');
  n1.status = 'done';
  eq(N.desiredOf([a], ctxOf([tb], [a, n1])), { kind: 'sent' }, 'delivered to a customer later: sent');
  n1.deliveryPlaceId = OFF;
  eq(N.desiredOf([a], ctxOf([tb], [a, n1])), { kind: 'collected' }, 'taken to the office instead: no final status');
}

console.log('2. Several jobs on one row (16 Dec merged row)');
const two = [job('a', { pickups: [pk('pSup', true)], status: 'done' }), job('b', { pickups: [pk(OFF, false)] })];
eq(N.desiredOf(two, ctx()), { kind: 'collected' }, 'one delivered, the other not: collected, not sent');
two[1].status = 'done'; two[1].pickups[0].done = true;
eq(N.desiredOf(two, ctx()), { kind: 'sent' }, 'both delivered: sent');
eq(N.desiredOf([job('a', { status: 'done', pickups: [pk('pSup', true)] }), job('b', { status: 'done', pickups: [pk('pSup', true)], deliveryPlaceId: OFF })], ctx()), { kind: 'collected' }, 'one to a customer, one to the office: no final status, collected');
const rest = [job('a', { status: 'done', pickups: [pk('pSup', true)] }), job('a_rest', { pickups: [pk('pSup2', false)], splitFrom: 'a' })];
eq(N.desiredOf(rest, ctx()), { kind: 'collected' }, 'partial delivery: the carried rest keeps the link, no sent until it is delivered');

console.log('3. The 10 s hold and the write (plan)');
let jobs = [job('a', { pickups: [pk('pSup', true)] })];
let r = N.plan(N.emptyWrites(), jobs, ctx(), T0);
ok(r.due.length === 0 && r.writes.pages.row1.want.kind === 'collected' && r.writes.pages.row1.want.since === T0 && r.next === T0 + H, 'a new want is noted, nothing sent yet; next look at 10 s', r);
r = N.plan(r.writes, jobs, ctx(), T0 + H - 1);
ok(r.due.length === 0, 'still nothing at 9.999 s');
r = N.plan(r.writes, jobs, ctx(), T0 + H);
eq(nc(r.due), [{ op: 'write', pageId: 'row1', kind: 'collected', expect: 'Base Status' }], 'at 10 s: one write, expecting the status at Accept');
const noBase = [job('a', { pickups: [pk('pSup', true)], notionBase: undefined })];
eq(step(N.emptyWrites(), noBase, ctx(), T0).due[0].expect, 'Row Status', 'a job accepted before this build: expects the row it came from');
const noStatus = [job('a', { pickups: [pk('pSup', true)], notionBase: undefined, notionRow: {} })];
const ns = step(N.emptyWrites(), noStatus, ctx(), T0);
ok(!ns.due.length && !ns.writes.pages.row1.want && ns.next === null, 'no expected status known at all: never written, nothing waits (fix 12)', ns);
let w2 = N.plan(N.emptyWrites(), jobs, ctx(), T0).writes;
jobs[0].pickups[0].done = false; // Undo of the DONE within the 10 s
r = N.plan(w2, jobs, ctx(), T0 + 3000);
ok(!r.writes.pages.row1.want && !r.due.length && r.next === null, 'Undo inside the 10 s: the want goes, nothing ever reaches Notion', r.writes.pages.row1);
const plain = [Object.assign(job('z'), { notionPageId: undefined })];
eq(N.plan(N.emptyWrites(), plain, ctx(), T0).writes.pages, {}, 'a job he typed himself (no row): nothing');

console.log('4. Answers (applyWrite) and the next step');
jobs = [job('a', { pickups: [pk('pSup', true)] })];
let d = step(N.emptyWrites(), jobs, ctx(), T0);
let W = N.applyWrite(d.writes, d.due[0], { ok: true, result: 'written', now: GOT, prev: 'Base Status' }, T0 + H);
eq(W.pages.row1.stack.map((x) => [x.kind, x.status, x.prev, x.own]), [['collected', GOT, 'Base Status', true]], 'written: kept with what was there before');
eq(N.writeNote(W, jobs[0]), { cell: GOT, reason: '', waiting: false }, 'CSV cell: the status written');
ok(N.ownRow(W, 'row1') && !N.ownRow(W, 'other'), 'ownRow: Waypoint moved this row itself (a full re-list missing it is not a removal)');
jobs[0].status = 'done';
d = step(W, jobs, ctx(), T0 + 20000);
eq(nc(d.due), [{ op: 'write', pageId: 'row1', kind: 'sent', expect: GOT }], 'DONE at the customer: sent, expecting its own collected');
W = N.applyWrite(d.writes, d.due[0], { ok: true, result: 'written', now: SENT, prev: GOT }, T0 + 31000);
jobs[0].status = 'pending'; // Undo of the DONE much later
d = step(W, jobs, ctx(), T0 + 100000);
eq(nc(d.due), [{ op: 'revert', pageId: 'row1', expect: SENT, back: GOT, kind: 'sent' }], 'a later undo: put back, only if the row still shows sent');
W = N.applyWrite(d.writes, d.due[0], { ok: true, result: 'written', now: GOT, prev: SENT }, T0 + 111000);
eq(W.pages.row1.stack.map((x) => x.kind), ['collected'], 'after the undo: back to its collected');
ok(!N.plan(W, jobs, ctx(), T0 + 200000).due.length && !N.plan(W, jobs, ctx(), T0 + 200000).writes.pages.row1.want, 'and it rests there');
jobs[0].pickups[0].done = false; // the collection undone too
d = step(W, jobs, ctx(), T0 + 300000);
eq(nc(d.due), [{ op: 'revert', pageId: 'row1', expect: GOT, back: 'Base Status', kind: 'collected' }], 'undo of the collection: back to the status at Accept');
{ // an own write whose earlier status is unknown (empty): never reverted to empty; said so (fix 12)
  const jj = [job('a', { pickups: [pk('pSup', true)] })];
  let w = step(N.emptyWrites(), jj, ctx(), T0);
  w = N.applyWrite(w.writes, w.due[0], { ok: true, result: 'written', now: GOT, prev: '' }, T0 + H);
  jj[0].pickups[0].done = false;
  const u = step(w, jj, ctx(), T0 + 50000);
  ok(!u.due.length && u.writes.pages.row1.stopped && u.writes.pages.row1.stopped.why === 'undo', 'undo with nothing to put back: no call, stopped', u.writes.pages.row1);
  eq(N.writeNote(u.writes, jj[0]).reason, 'undo not applied, row now ' + GOT, 'and the End day line says so');
}

console.log('5. The office got there first, changed it, or deleted it');
jobs = [job('a', { pickups: [pk('pSup', true)] })];
d = step(N.emptyWrites(), jobs, ctx(), T0);
W = N.applyWrite(d.writes, d.due[0], { ok: true, result: 'already', now: GOT }, T0 + H);
eq(N.writeNote(W, jobs[0]), { cell: 'already ' + GOT, reason: 'already ' + GOT, waiting: false }, 'already at the target: not written, said so');
jobs[0].status = 'done';
d = step(W, jobs, ctx(), T0 + 20000);
eq(nc(d.due)[0], { op: 'write', pageId: 'row1', kind: 'sent', expect: GOT }, 'the next write expects the office\'s own collected');
jobs[0].status = 'pending'; jobs[0].pickups[0].done = false;
d = N.plan(W, jobs, ctx(), T0 + 50000);
ok(!d.writes.pages.row1.stack.length && !d.due.length && !d.writes.pages.row1.want, 'undo below the office\'s own status: dropped quietly, nothing put back', d.writes.pages.row1);
jobs = [job('a', { pickups: [pk('pSup', true)] })];
d = step(N.emptyWrites(), jobs, ctx(), T0);
W = N.applyWrite(d.writes, d.due[0], { ok: true, result: 'changed', now: LATER }, T0 + H);
eq(N.writeNote(W, jobs[0]), { cell: 'row now ' + LATER, reason: 'row now ' + LATER, waiting: false }, 'row changed by the office: not written, "row now <status>"');
jobs[0].status = 'done';
ok(!N.plan(W, jobs, ctx(), T0 + 99999).due.length && !step(W, jobs, ctx(), T0 + 50000).due.length, 'and Waypoint never writes that row again (in this cycle)');
d = step(N.emptyWrites(), jobs, ctx(), T0);
W = N.applyWrite(d.writes, d.due[0], { ok: true, result: 'deleted' }, T0 + H);
eq(N.writeNote(W, jobs[0]).reason, 'row deleted', 'row deleted: said so');
jobs = [job('a', { pickups: [pk('pSup', true)], status: 'done' })];
d = step(N.emptyWrites(), jobs, ctx(), T0);
W = N.applyWrite(d.writes, d.due[0], { ok: true, result: 'written', now: SENT, prev: 'Mine To SEND' }, T0 + H);
jobs[0].status = 'pending';
d = step(W, jobs, ctx(), T0 + 60000);
W = N.applyWrite(d.writes, d.due[0], { ok: true, result: 'changed', now: CLOSED }, T0 + 75000);
eq(N.writeNote(W, jobs[0]).reason, 'undo not applied, row now ' + CLOSED, 'an undo the row no longer allows: "undo not applied, row now <status>"');
{ // the office's final status already there, of the other kind (sent vs office): no call, no loop (fix 10)
  const jj = [job('a', { pickups: [pk('pSup', true)], status: 'done', deliveryPlaceId: OFF })];
  let w = N.emptyWrites(); w.pages.row1 = { stack: [{ kind: 'sent', status: SENT, prev: null, own: false, at: T0 }], want: null, stopped: null, tries: 0, retryAt: 0, jobIds: ['a'], at: T0, cycle: 0, base: 'Base Status' };
  const u = step(w, jj, ctx(), T0 + 1000);
  ok(!u.due.length && !u.writes.pages.row1.want && u.next === null, 'a want no call can satisfy: dropped, nothing waits', u);
}

console.log('6. A row that comes back after Waypoint wrote it: a new Accept starts a new cycle (fixes 1-3)');
{ // put-office then send: the office flips the row to send after his office drop; he Accepts the send card
  const c1 = job('c1', { deliveryPlaceId: OFF, pickups: [pk('pSup', true)], status: 'done', notionBase: 'Mine Put Office', notionCycle: 100 });
  let w = step(N.emptyWrites(), [c1], ctx(), T0);
  eq(nc(w.due)[0], { op: 'write', pageId: 'row1', kind: 'office', expect: 'Mine Put Office' }, 'cycle 1: delivered to the office -> office');
  w = N.applyWrite(w.writes, w.due[0], { ok: true, result: 'written', now: BASE_ST, prev: 'Mine Put Office' }, T0 + H);
  const s1 = job('s1', { inHandItem: '', pickups: [pk(OFF, false)], deliveryPlaceId: 'pCust', notionBase: 'Mine To SEND', notionCycle: 200 });
  let u = N.plan(w.writes, [c1, s1], ctx(), T0 + 60000);
  ok(!u.writes.pages.row1.stack.length && u.writes.pages.row1.cycle === 200 && u.writes.pages.row1.base === 'Mine To SEND' && !u.due.length && !u.writes.pages.row1.want, 'the new Accept: a fresh record, expects the status at the new Accept, no false undo', u.writes.pages.row1);
  eq(N.writeNote(u.writes, c1), { cell: '', reason: '', waiting: false }, 'no "undo not applied" line');
  s1.pickups[0].done = true; s1.status = 'done';
  u = step(u.writes, [c1, s1], ctx(), T0 + 70000);
  eq(nc(u.due), [{ op: 'write', pageId: 'row1', kind: 'sent', expect: 'Mine To SEND' }], 'delivered: sent, expecting the new status (the earlier office leg no longer counts)');
}
{ // collect-only then send: the loose item rides on the new job
  const c1 = job('c1', { deliveryPlaceId: null, pickups: [pk('pSup', true)], status: 'done', notionBase: 'Mine To Collect', notionCycle: 100 });
  let w = step(N.emptyWrites(), [c1], ctx(), T0);
  w = N.applyWrite(w.writes, w.due[0], { ok: true, result: 'written', now: GOT, prev: 'Mine To Collect' }, T0 + H);
  const s1 = job('s1', { inHandItem: 'x', pickups: [], deliveryPlaceId: 'pCust', notionBase: 'Mine To SEND', notionCycle: 300, status: 'done' });
  const u = step(w.writes, [c1, s1], ctx([{ id: 'loose_c1', status: 'converted', convertedJobId: 's1' }]), T0 + 90000);
  eq(nc(u.due), [{ op: 'write', pageId: 'row1', kind: 'sent', expect: 'Mine To SEND' }], 'collect-only then send: sent once delivered');
}
{ // a newer CHANGED Accept on the same live job: its base wins over the old record (fix 3)
  const a = job('a', { pickups: [pk('pSup', true)], notionBase: 'Mine Collect Send', notionCycle: 100 });
  let w = step(N.emptyWrites(), [a], ctx(), T0);
  w = N.applyWrite(w.writes, w.due[0], { ok: true, result: 'written', now: GOT, prev: 'Mine Collect Send' }, T0 + H);
  a.notionBase = 'Mine To SEND'; a.notionCycle = 400; a.status = 'done';
  const u = step(w.writes, [a], ctx(), T0 + 50000);
  eq(nc(u.due), [{ op: 'write', pageId: 'row1', kind: 'sent', expect: 'Mine To SEND' }], 'expects the status he accepted last, not the old stack');
}
{ // a stopped row is open again after a new Accept
  const a = job('a', { pickups: [pk('pSup', true)], notionCycle: 100 });
  let w = step(N.emptyWrites(), [a], ctx(), T0);
  w = N.applyWrite(w.writes, w.due[0], { ok: true, result: 'changed', now: LATER }, T0 + H);
  a.notionCycle = 500; a.notionBase = LATER;
  const u = step(w, [a], ctx(), T0 + 50000);
  eq(nc(u.due), [{ op: 'write', pageId: 'row1', kind: 'collected', expect: LATER }], 'stopped in cycle 1, written in cycle 2');
}

console.log('7. A waiting write whose jobs left the list (fix 6)');
{
  const a = job('a', { pickups: [pk('pSup', true)], status: 'done' });
  let w = N.plan(N.emptyWrites(), [a], ctx(), T0).writes; // wanted, not yet due
  const u = N.plan(w, [], ctx(), T0 + H);
  eq(nc(u.due), [{ op: 'write', pageId: 'row1', kind: 'sent', expect: 'Base Status' }], 'Clear done within the 10 s: the write still goes');
}

console.log('8. No connection: quiet retries, End day counts it');
jobs = [job('a', { pickups: [pk('pSup', true)] }), job('b', { notionPageId: 'row1', pickups: [pk('pSup', true)] })];
d = step(N.emptyWrites(), jobs, ctx(), T0);
W = N.applyWrite(d.writes, d.due[0], { ok: false, why: 'net' }, T0 + H);
ok(W.pages.row1.tries === 1 && W.pages.row1.retryAt === T0 + H + 30000, 'first retry after 30 s', W.pages.row1);
ok(!N.plan(W, jobs, ctx(), T0 + H + 29999).due.length && N.plan(W, jobs, ctx(), T0 + H + 29999).next === T0 + H + 30000 && N.plan(W, jobs, ctx(), T0 + H + 30000).due.length === 1, 'not before, then again; next look at the retry time');
W = N.applyWrite(W, d.due[0], { ok: false, why: 'http' }, T0 + H + 30000);
ok(W.pages.row1.retryAt === T0 + H + 30000 + 60000, 'then after 1 min');
eq(N.endDayNotes(W, jobs), { waiting: 1, lines: [] }, 'End day: "Not yet in Notion: 1" (one row, two jobs), no line');
eq(N.writeNote(W, jobs[0]).cell, 'not yet in Notion', 'CSV cell while waiting');
ok(W.log.length === 2 && W.log[1].result === 'error' && W.log[1].why === 'http', 'every try is recorded (export)');

console.log('9. End day lines: that day only, never for a cancelled job (fix 9)');
{
  const DAY = 86400e3, R1 = [T0 - 1000, T0 - 1000 + DAY], R2 = [R1[1], R1[1] + DAY];
  const a = job('a', { pickups: [pk('pSup', true)] });
  let w = step(N.emptyWrites(), [a], ctx(), T0);
  w = N.applyWrite(w.writes, w.due[0], { ok: true, result: 'changed', now: LATER }, T0 + H);
  eq(N.endDayNotes(w, [a], R1).lines, [{ jobId: 'a', reason: 'row now ' + LATER }], 'the day it happened: one line');
  eq(N.endDayNotes(w, [a], R2).lines, [], 'a later day: no line again');
  eq(N.writeNote(w, Object.assign({}, a, { status: 'cancelled' }), R1), { cell: '', reason: '', waiting: false }, 'a cancelled job: no line, no cell');
  const b = job('b', { notionPageId: 'row2', pickups: [pk('pSup', true)] });
  let x = step(N.emptyWrites(), [b], ctx(), T0);
  x = N.applyWrite(x.writes, x.due[0], { ok: true, result: 'written', now: GOT, prev: 'Base Status' }, T0 + H);
  b.status = 'done';
  x = step(x, [b], ctx(), T0 + DAY);
  x = N.applyWrite(x.writes, x.due[0], { ok: true, result: 'written', now: SENT, prev: GOT }, T0 + DAY + H);
  eq([N.writeNote(x, b, R1).cell, N.writeNote(x, b, R2).cell], [GOT, SENT], 'the CSV cell is that day\'s write');
}

console.log('10. The stored shape');
const jA = job('a', { notionPageId: 'r1' }), jB = job('b', { notionPageId: 'r2' }), jC = job('c', { notionPageId: 'r3' }), jD = job('d', { notionPageId: undefined });
const ST = { v: 1, log: [], pages: {
  r1: { stack: [], want: null, stopped: { why: 'deleted', now: '', at: T0 }, tries: 0, retryAt: 0, jobIds: ['a'], at: T0 },
  r2: { stack: [{ kind: 'sent', status: SENT, prev: 'X', own: true }], want: null, stopped: null, tries: 0, retryAt: 0, jobIds: ['b'], at: T0 },
  r3: { stack: [{ kind: 'collected', status: GOT, prev: null, own: false }], want: null, stopped: null, tries: 0, retryAt: 0, jobIds: ['c'], at: T0 } } };
eq(N.endDayNotes(ST, [jA, jB, jC, jD]), { waiting: 0, lines: [{ jobId: 'a', reason: 'row deleted' }, { jobId: 'c', reason: 'already ' + GOT }] }, 'lines only for rows not written; a written row and a typed job get none');
const rt = N.normaliseWrites(JSON.parse(JSON.stringify(ST)));
eq(rt, N.normaliseWrites(rt), 'normalise is stable');
ok(N.normaliseWrites(null).pages && N.normaliseWrites({ pages: { x: { stack: [{ kind: 'bogus' }] } } }).pages.x.stack.length === 0, 'junk is dropped');
let big = N.emptyWrites(); big.pages.row1 = { stack: [], want: { kind: 'collected', since: 0 }, stopped: null, tries: 0, retryAt: 0, jobIds: [], at: 0 };
for (let i = 0; i < 250; i++) big = N.applyWrite(big, { op: 'write', pageId: 'row1', kind: 'collected', expect: 'x' }, { ok: false, why: i % 2 ? 'net' : 'http' }, T0 + i);
ok(big.log.length === N.WRITE_LOG_MAX, 'the record keeps the last 200');
let same = N.emptyWrites(); same.pages.row1 = { stack: [], want: { kind: 'collected', since: 0 }, stopped: null, tries: 0, retryAt: 0, jobIds: [], at: 0 };
for (let i = 0; i < 50; i++) same = N.applyWrite(same, { op: 'write', pageId: 'row1', kind: 'collected', expect: 'x' }, { ok: false, why: 'net' }, T0 + i);
ok(same.log.length === 1 && same.log[0].n === 50, 'the same failure again replaces its own record (a long outage never pushes results out)', same.log);
const old = { v: 1, log: [], pages: { gone: { stack: [{ kind: 'sent', status: SENT, own: true }], want: null, stopped: null, jobIds: ['zz'], at: T0 } } };
ok(!N.plan(old, [], ctx(), T0 + 22 * 86400e3).writes.pages.gone && N.plan(old, [], ctx(), T0 + 20 * 86400e3).writes.pages.gone, 'a row whose jobs are gone is forgotten after three weeks');

console.log('12. Second review (17 Dec): carried items, Clear done, lost answers, late answers, re-Accept, later days');
{ // End day carries a collected job as an in-hand job: its own "collected" stays (both reviewers' H1)
  const a = job('a', { pickups: [pk('pSup', true)] });
  let w = step(N.emptyWrites(), [a], ctx(), T0);
  w = N.applyWrite(w.writes, w.due[0], { ok: true, result: 'written', now: GOT, prev: 'Base Status' }, T0 + H);
  Object.assign(a, { pickups: [], inHandItem: 'x', carriedFrom: '2026-12-17' });
  const u = step(w, [a], ctx(), T0 + 50000);
  ok(!u.due.length && !u.writes.pages.row1.want, 'carried to tomorrow: no revert', u);
  a.status = 'done';
  eq(nc(step(u.writes, [a], ctx(), T0 + 90000).due), [{ op: 'write', pageId: 'row1', kind: 'sent', expect: GOT }], 'delivered next day: sent');
}
{ // Clear done takes the delivered part away; the carried rest still waits: no revert (Opus H2)
  const a = job('a', { pickups: [pk('pSup', true)], status: 'done' }), rest = job('a_rest', { pickups: [pk('pSup2', false)], splitFrom: 'a' });
  let w = step(N.emptyWrites(), [a, rest], ctx(), T0);
  eq(nc(w.due), [{ op: 'write', pageId: 'row1', kind: 'collected', expect: 'Base Status' }], 'partial delivery: collected');
  w = N.applyWrite(w.writes, w.due[0], { ok: true, result: 'written', now: GOT, prev: 'Base Status' }, T0 + H);
  const u = step(w, [rest], ctx(), T0 + 50000);
  ok(!u.due.length && !u.writes.pages.row1.want, 'after Clear done: still collected, nothing reverted', u);
  rest.pickups[0].done = true; rest.status = 'done';
  eq(nc(step(u.writes, [rest], ctx(), T0 + 90000).due), [{ op: 'write', pageId: 'row1', kind: 'sent', expect: GOT }], 'the rest delivered: sent (the cleared part counted as delivered)');
  const gone = job('g', { notionPageId: 'row3', pickups: [pk('pSup', false)] });
  const v = N.plan(N.emptyWrites(), [gone], ctx(), T0);
  ok(N.plan(v.writes, [], ctx(), T0 + H).due.length === 0, 'a pending job binned: it no longer counts (nothing waits on it)');
}
{ // an answer that never came, then Undo: the same call again first, then the undo (Opus M1)
  const a = job('a', { pickups: [pk('pSup', true)], status: 'done' });
  let w = step(N.emptyWrites(), [a], ctx(), T0);
  const sentAct = w.due[0];
  w = N.applyWrite(w.writes, sentAct, { ok: false, why: 'net' }, T0 + H);
  ok(w.pages.row1.doubt && w.pages.row1.doubt.kind === 'sent', 'a lost answer is remembered as in doubt', w.pages.row1);
  a.status = 'pending'; // Undo of the DONE within the retry wait
  let u = N.plan(w, [a], ctx(), T0 + H + 30000);
  eq(nc(u.due), [{ op: 'write', pageId: 'row1', kind: 'sent', expect: 'Base Status' }], 'the doubtful write goes again first');
  let x = N.applyWrite(u.writes, u.due[0], { ok: true, result: 'written', now: SENT, prev: 'Base Status' }, T0 + H + 30000);
  ok(!x.pages.row1.doubt, 'settled');
  eq(nc(step(x, [a], ctx(), T0 + H + 31000).due), [{ op: 'revert', pageId: 'row1', expect: SENT, back: 'Base Status', kind: 'sent' }], 'then the undo: put back');
  const k = N.applyWrite(w, sentAct, { ok: false, why: 'key' }, T0 + H + 1);
  ok(k.pages.row1.doubt && k.pages.row1.doubt.kind === 'sent', 'a key refusal keeps the earlier doubt (no new one is made by it)');
}
{ // an answer that lands after a new Accept on the row: recorded, not applied (Opus M2)
  const a = job('a', { pickups: [pk('pSup', true)], status: 'done', notionCycle: 100 });
  const d = step(N.emptyWrites(), [a], ctx(), T0);
  a.notionCycle = 200; a.status = 'pending'; a.notionBase = 'Mine To SEND';
  const mid = N.plan(d.writes, [a], ctx(), T0 + H + 1).writes;
  const x = N.applyWrite(mid, d.due[0], { ok: true, result: 'written', now: SENT, prev: 'Base Status' }, T0 + H + 2);
  ok(!x.pages.row1.stack.length && x.log.at(-1).result === 'stale', 'the old cycle\'s answer does not enter the new record', x.pages.row1);
}
{ // a re-Accept on a job collected before it: the new status is the office's, no "collected" over it (Fable M2)
  const done = { placeId: 'pSup', item: 'x', done: true, doneAt: new Date(T0).toISOString() };
  const a = job('a', { pickups: [done], notionCycle: T0 + 5000, notionBase: 'Mine To SEND' });
  const u = step(N.emptyWrites(), [a], ctx(), T0 + 6000);
  ok(!u.due.length, 'collected before the Accept: nothing written', u);
  a.status = 'done';
  eq(nc(step(u.writes, [a], ctx(), T0 + 60000).due), [{ op: 'write', pageId: 'row1', kind: 'sent', expect: 'Mine To SEND' }], 'delivered: sent');
}
{ // the newest job of a row binned: the older cycle does not come back (Fable LOW)
  const c1 = job('c1', { status: 'done', deliveryPlaceId: OFF, pickups: [pk('pSup', true)], notionCycle: 100 }), s1 = job('s1', { notionCycle: 200, notionBase: 'Mine To SEND', pickups: [pk(OFF, false)] });
  const u = N.plan(N.emptyWrites(), [c1, s1], ctx(), T0);
  const v = step(u.writes, [c1], ctx(), T0 + 1000);
  ok(!v.due.length && v.writes.pages.row1.cycle === 200, 'no office write from the old leg', v.writes.pages.row1);
}
{ // later days: a stopped row is said again on the day the job is finished; "waiting" only on today (Fable M1, LOW; Opus L3)
  const DAY = 86400e3, R1 = [T0 - 1000, T0 - 1000 + DAY, T0 + 2000], R2 = [R1[1], R1[1] + DAY, R1[1] + 5000];
  const a = job('a', { pickups: [pk('pSup', true)] });
  let w = step(N.emptyWrites(), [a], ctx(), T0);
  w = N.applyWrite(w.writes, w.due[0], { ok: true, result: 'changed', now: LATER }, T0 + H);
  Object.assign(a, { status: 'done', doneAt: new Date(R2[0] + 3600e3).toISOString() });
  eq(N.writeNote(w, a, R2).reason, 'row now ' + LATER, 'finished the next day: the line is there that day too');
  const b = job('b', { notionPageId: 'row2', pickups: [pk('pSup', true)] });
  const x = N.plan(N.emptyWrites(), [b], ctx(), R2[2]).writes; // waiting now (day 2)
  ok(N.writeNote(x, b, R2).waiting && !N.writeNote(x, b, [R1[0], R1[1], R2[2]]).waiting, 'waiting shows on today only');
}
{ // a collect-only job and the send job after it: each line is its own (Opus L4)
  const DAY = 86400e3, R = [T0 - 1000, T0 - 1000 + DAY, T0 + 1000];
  const c1 = job('c1', { deliveryPlaceId: null, pickups: [pk('pSup', true)], notionCycle: 100 });
  let w = step(N.emptyWrites(), [c1], ctx(), T0);
  w = N.applyWrite(w.writes, w.due[0], { ok: true, result: 'written', now: GOT, prev: 'Mine To Collect' }, T0 + H);
  const s1 = job('s1', { inHandItem: 'x', notionCycle: 200, notionBase: 'Mine To SEND', status: 'done' });
  let u = step(w, [c1, s1], ctx(), T0 + 50000);
  u = N.applyWrite(u.writes, u.due[0], { ok: true, result: 'changed', now: LATER }, T0 + 61000);
  eq([N.writeNote(u, c1, R).cell, N.writeNote(u, s1, R).cell], [GOT, 'row now ' + LATER], 'the collect-only job keeps its own result');
}
{ // a call the relay refuses (400): looked at again hourly
  const a = job('a', { pickups: [pk('pSup', true)] });
  const d = step(N.emptyWrites(), [a], ctx(), T0);
  const x = N.applyWrite(d.writes, d.due[0], { ok: false, why: 'refused' }, T0 + H);
  ok(x.pages.row1.retryAt === T0 + H + 3600e3, 'refused: next try in an hour', x.pages.row1);
}

{ // an undo whose answer was lost, then DONE again: one write puts Waypoint's status back, whichever way the undo went
  const a = job('a', { pickups: [pk('pSup', true)], status: 'done' });
  let w = step(N.emptyWrites(), [a], ctx(), T0);
  w = N.applyWrite(w.writes, w.due[0], { ok: true, result: 'written', now: SENT, prev: 'Base Status' }, T0 + H);
  a.status = 'pending';
  let u = step(w, [a], ctx(), T0 + 20000);
  w = N.applyWrite(u.writes, u.due[0], { ok: false, why: 'net' }, T0 + 31000);
  a.status = 'done';
  u = N.plan(w, [a], ctx(), T0 + 62000);
  eq(nc(u.due).map((x) => { delete x.redo; return x; }), [{ op: 'write', pageId: 'row1', kind: 'sent', expect: 'Base Status' }], 'redo: write sent expecting the status before it');
  const x1 = N.applyWrite(u.writes, u.due[0], { ok: true, result: 'written', now: SENT, prev: 'Base Status' }, T0 + 62000);
  const x2 = N.applyWrite(u.writes, u.due[0], { ok: true, result: 'already', now: SENT }, T0 + 62000);
  ok([x1, x2].every((x) => x.pages.row1.stack.length === 1 && x.pages.row1.stack[0].own && x.pages.row1.stack[0].status === SENT && !x.pages.row1.doubt && !N.plan(x, [a], ctx(), T0 + 99000).due.length), 'either answer: back to Waypoint\'s own sent, nothing more to do', [x1.pages.row1, x2.pages.row1]);
}
console.log('13. His option A (17 Dec 10:50): a quiet move between his own statuses is followed');
{
  const a = job('a', { notionBase: 'Mine Send Tmrw', notionCycle: 100, pickups: [pk(OFF, false)] });
  eq(N.followBase(N.emptyWrites(), a, 'Mine To SEND'), 'Mine To SEND', 'nothing written yet: the new status is expected from now');
  a.notionBase = 'Mine To SEND'; a.pickups[0].done = true; a.status = 'done';
  eq(nc(step(N.emptyWrites(), [a], ctx(), T0).due), [{ op: 'write', pageId: 'row1', kind: 'sent', expect: 'Mine To SEND' }], 'DONE: sent, expecting the status the office moved it to');
  const b = job('b', { notionBase: 'Mine Collect Send', notionCycle: 100, pickups: [pk('pSup', true)] });
  let w = step(N.emptyWrites(), [b], ctx(), T0);
  w = N.applyWrite(w.writes, w.due[0], { ok: true, result: 'written', now: GOT, prev: 'Mine Collect Send' }, T0 + H);
  eq(N.followBase(w, b, 'Mine To SEND'), null, 'Waypoint already wrote to the row: not followed (any office change still stops the write)');
  eq(N.followBase(N.emptyWrites(), b, 'Mine Collect Send'), null, 'same status: nothing to follow');
}

{ // DONE tapped before Waypoint saw the office's move: the relay's "changed" to one of his statuses is followed (checks, 10:55)
  const a = job('a', { notionBase: 'Mine - Collect & Send', notionCycle: 100, pickups: [pk(OFF, true)], status: 'done' });
  let w = step(N.emptyWrites(), [a], ctx(), T0);
  w = N.applyWrite(w.writes, w.due[0], { ok: true, result: 'changed', now: 'Mine To SEND' }, T0 + H);
  ok(!w.pages.row1.stopped && w.pages.row1.base === 'Mine To SEND', 'moved to another of his statuses: followed, not stopped', w.pages.row1);
  const u = N.plan(w, [a], ctx(), T0 + H + 1);
  eq(nc(u.due), [{ op: 'write', pageId: 'row1', kind: 'sent', expect: 'Mine To SEND' }], 'and written again at once, expecting it');
  const x = N.applyWrite(N.plan(N.emptyWrites(), [a], ctx(), T0).writes, { op: 'write', pageId: 'row1', kind: 'sent', expect: 'Mine Collect Send', cycle: 100 }, { ok: true, result: 'changed', now: 'Ordered' }, T0 + H);
  ok(x.pages.row1.stopped && x.pages.row1.stopped.now === 'Ordered', 'moved to a status that is not his: stopped, as before');
}

console.log('14. His answer (17 Dec 14:21): only a DONE after the update writes (baseline at the first open)');
{
  const done0 = job('a', { status: 'done', pickups: [pk('pSup', true)] }); // delivered before the update
  const coll0 = job('b', { pickups: [pk('pSup', true)], notionPageId: 'row2' }); // collected before the update, not yet delivered
  const open0 = job('c', { pickups: [pk('pSup', false)], notionPageId: 'row3' }); // nothing done yet
  const mine = Object.assign(job('m'), { notionPageId: undefined }); // typed by him: no row
  const all = [done0, coll0, open0, mine];
  const B = N.baseline(N.emptyWrites(), all, ctx(), T0);
  eq([B.pages.row1.floor, B.pages.row2.floor, B.pages.row3.floor, Object.keys(B.pages).length], ['sent', 'collected', null, 3], 'baseline: what each row already reached; a job of his own gets nothing');
  const B2 = N.normaliseWrites(JSON.parse(JSON.stringify(B)));
  eq([B2.pages.row1.floor, B2.pages.row2.floor, B2.pages.row3.floor], ['sent', 'collected', null], 'the floor survives saving and Export / Import');
  let r = step(B2, all, ctx(), T0 + 1000);
  ok(!r.due.length && r.next === null && !r.writes.pages.row1.want && !r.writes.pages.row2.want, 'first open after the update: nothing written for work done before it', r.due);
  coll0.status = 'done'; // delivered AFTER the update
  r = step(r.writes, all, ctx(), T0 + 60000);
  eq(nc(r.due), [{ op: 'write', pageId: 'row2', kind: 'sent', expect: 'Base Status' }], 'collected before, delivered after: Sent is written, expecting the status he accepted');
  open0.pickups[0].done = true; // collected after the update
  r = step(r.writes, all, ctx(), T0 + 120000);
  ok(r.due.some((x) => x.pageId === 'row3' && x.kind === 'collected'), 'nothing done before, collected after: Collected is written', r.due);
  coll0.status = 'pending'; // an undo, before anything was written for row2
  r = step(r.writes, all, ctx(), T0 + 180000);
  ok(!r.due.some((x) => x.pageId === 'row2'), 'back to what it was at the update: nothing to write or undo for that row', r.due);
  done0.status = 'pending'; done0.pickups[0].done = false; // a pre-update DONE undone after the update
  r = step(r.writes, all, ctx(), T0 + 240000);
  ok(!r.due.some((x) => x.pageId === 'row1') && !r.writes.pages.row1.want, 'a DONE from before the update undone after it: nothing written (Waypoint never wrote that row)', r.due);
  done0.status = 'done'; done0.pickups[0].done = true; // ... and DONE tapped again after the update (cold checks 17 Dec ~14:50)
  r = step(r.writes, all, ctx(), T0 + 270000);
  ok(r.due.some((x) => x.pageId === 'row1' && x.kind === 'sent' && x.expect === 'Base Status'), 'undone after the update, then DONE again: that DONE writes Sent', r.due);
  const re = Object.assign({}, done0, { notionCycle: T0 + 300000, status: 'done', pickups: [pk('pSup', true)] }); // a new Accept on row1
  r = step(r.writes, [re, coll0, open0], ctx(), T0 + 300000);
  ok(r.due.some((x) => x.pageId === 'row1' && x.kind === 'sent') && r.writes.pages.row1.floor === null, 'a new Accept on the row starts afresh: its DONE writes', r.due);
  eq(N.baseline(B2, all, ctx(), T0).pages.row1.floor, 'sent', 'baseline never touches a row that already has a record');
}

console.log('11. The call to the relay (writeRow)');
(async () => {
  const calls = [];
  global.fetch = async (url, o) => { calls.push({ url, o }); return { ok: true, status: 200, json: async () => ({ ok: true, result: 'written', now: SENT, prev: 'P' }) }; };
  const a = await N.writeRow('https://relay.example/', 'k1', { op: 'write', pageId: 'row1', kind: 'sent', expect: 'P' });
  ok(a.result === 'written' && calls[0].url === 'https://relay.example/phone/write' && calls[0].o.method === 'POST' && calls[0].o.headers.authorization === 'Bearer k1', 'POST /phone/write with the key');
  eq(JSON.parse(calls[0].o.body), { op: 'write', pageId: 'row1', kind: 'sent', expect: 'P' }, 'write body');
  await N.writeRow('https://relay.example', 'k1', { op: 'revert', pageId: 'row1', kind: 'sent', expect: SENT, back: 'P' });
  eq(JSON.parse(calls[1].o.body), { op: 'revert', pageId: 'row1', expect: SENT, back: 'P' }, 'revert body (no kind sent)');
  global.fetch = async () => ({ ok: false, status: 502, json: async () => ({ error: 'x' }) });
  eq(await N.writeRow('https://relay.example', 'k1', { op: 'write', pageId: 'r', kind: 'sent' }), { ok: false, why: 'http', status: 502 }, 'relay error: not ok (retried)');
  global.fetch = async () => ({ ok: false, status: 400, json: async () => ({}) });
  ok((await N.writeRow('https://relay.example', 'k1', { op: 'write', pageId: 'r', kind: 'sent' })).why === 'refused', 'relay refuses (400): refused');
  global.fetch = async () => ({ ok: false, status: 401, json: async () => ({}) });
  ok((await N.writeRow('https://relay.example', 'k1', { op: 'write', pageId: 'r', kind: 'sent' })).why === 'key', 'wrong key: not ok');
  global.fetch = async () => { throw new Error('offline'); };
  ok((await N.writeRow('https://relay.example', 'k1', { op: 'write', pageId: 'r', kind: 'sent' })).why === 'net', 'offline: not ok');
  global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, result: 'weird' }) });
  ok((await N.writeRow('https://relay.example', 'k1', { op: 'write', pageId: 'r', kind: 'sent' })).ok === false, 'an answer it does not know: not ok');
  ok((await N.writeRow('', 'k1', { op: 'write' })).why === 'setup', 'no relay set: setup');

  console.log('14. Road note 107: a collect-and-send row, once collected, gets the "to send" status');
  {
    const CS = 'Mine - Collect & Send', TS = 'Mine To Send'; // invented
    const j = (o) => job('a', Object.assign({ notionBase: CS }, o));
    let jobs13 = [j({ pickups: [pk('pSup', true)] })];
    let d13 = step(N.emptyWrites(), jobs13, ctx(), T0);
    eq(nc(d13.due), [{ op: 'write', pageId: 'row1', kind: 'tosend', expect: CS }], 'collected on a collect-and-send row: tosend, from the status at Accept');
    let W13 = N.applyWrite(d13.writes, d13.due[0], { ok: true, result: 'written', now: TS, prev: CS }, T0 + H);
    jobs13 = [j({ status: 'done', pickups: [pk('pSup', true)] })];
    d13 = step(W13, jobs13, ctx(), T0 + 60000);
    eq(nc(d13.due), [{ op: 'write', pageId: 'row1', kind: 'sent', expect: TS }], 'then delivered: sent, from Waypoint\'s own "to send"');
    jobs13 = [j({ pickups: [pk('pSup', false)] })];
    d13 = step(W13, jobs13, ctx(), T0 + 60000);
    eq(nc(d13.due), [{ op: 'revert', pageId: 'row1', expect: TS, back: CS, kind: 'tosend' }], 'collection undone: back to the status at Accept');
    const jc = job('a', { notionBase: 'Mine To Collect', pickups: [pk('pSup', true)] });
    eq(nc(step(N.emptyWrites(), [jc], ctx(), T0).due), [{ op: 'write', pageId: 'row1', kind: 'collected', expect: 'Mine To Collect' }], 'a collect-only row: collected as before');
    const jo = job('a', { notionBase: 'Mine Collect Put Office', pickups: [pk('pSup', true)] });
    eq(nc(step(N.emptyWrites(), [jo], ctx(), T0).due)[0].kind, 'collected', 'a put-office row: collected as before');
    // a row Waypoint set to "collected" before this build (today's GN row): moves on to "to send" from its own write
    let W2 = N.applyWrite(step(N.emptyWrites(), [j({ pickups: [pk('pSup', true)] })], ctx(), T0).writes,
      { op: 'write', pageId: 'row1', kind: 'collected', expect: CS, cycle: 0 }, { ok: true, result: 'written', now: GOT, prev: CS }, T0 + H);
    eq(nc(step(W2, [j({ pickups: [pk('pSup', true)] })], ctx(), T0 + 60000).due), [{ op: 'write', pageId: 'row1', kind: 'tosend', expect: GOT }], 'an earlier own "collected": moved on to tosend');
    // work collected before slice 2 (the floor) is never written, also now that it would be "to send"
    const Wf = N.baseline(N.emptyWrites(), [j({ pickups: [pk('pSup', true)] })], ctx(), T0);
    eq(step(Wf, [j({ pickups: [pk('pSup', true)] })], ctx(), T0 + 1000).due, [], 'collected before the update (floor): nothing written');
    eq(nc(step(Wf, [j({ status: 'done', pickups: [pk('pSup', true)] })], ctx(), T0 + 1000).due), [{ op: 'write', pageId: 'row1', kind: 'sent', expect: CS }], 'then delivered after the update: sent');
    // road note 114 (21 Dec): an IN OFFICE collect-and-send row - fetching the item from the office is the collection: "to send"
    eq(nc(step(N.emptyWrites(), [j({ pickups: [pk(OFF, true)] })], ctx(), T0).due), [{ op: 'write', pageId: 'row1', kind: 'tosend', expect: CS }], '114: office pickup on a collect-and-send row: tosend');
    eq(nc(step(N.emptyWrites(), [j({ status: 'done', pickups: [pk(OFF, true)] })], ctx(), T0).due), [{ op: 'write', pageId: 'row1', kind: 'sent', expect: CS }], '114: then delivered: sent');
    eq(step(N.emptyWrites(), [j({ pickups: [pk(OFF, false)] })], ctx(), T0).due, [], '114: office pickup not yet done: nothing');
    eq(step(N.emptyWrites(), [job('a', { notionBase: TS, pickups: [pk(OFF, true)] })], ctx(), T0).due, [], '114: a to-send row fetched from the office: nothing (as before)');
    eq(step(N.emptyWrites(), [job('a', { notionBase: 'Mine To Collect', pickups: [pk(OFF, true)] })], ctx(), T0).due, [], '114: a collect-only row fetched from the office: nothing (as before)');
    // an older Worker (or no CONFIG name) refuses "tosend": "collected" at once, for a day; no doubt kept (cold reviews 18 Dec)
    let Wr = step(N.emptyWrites(), [j({ pickups: [pk('pSup', true)] })], ctx(), T0);
    Wr = N.applyWrite(Wr.writes, Wr.due[0], { ok: false, why: 'refused', status: 400 }, T0 + H);
    ok(!Wr.pages.row1.doubt && Wr.noToSendUntil === T0 + H + 86400e3, 'tosend refused: no doubt, fallback noted for a day', Wr.pages.row1);
    eq(nc(step(Wr, [j({ pickups: [pk('pSup', true)] })], ctx(), T0 + 20000).due), [{ op: 'write', pageId: 'row1', kind: 'collected', expect: CS }], 'then "collected" as before');
    eq(N.normaliseWrites(JSON.parse(JSON.stringify(Wr))).noToSendUntil, T0 + H + 86400e3, 'the fallback survives the export / import tidy');
    const nw = N.normaliseWrites(JSON.parse(JSON.stringify(W13)));
    eq(nw.pages.row1.stack.map((x) => x.kind), ['tosend'], 'a stored "tosend" survives the export / import tidy');
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();

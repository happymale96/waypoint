/* notion.js: reading a Notion row on the phone (relay slice 1). Run: node test/notion.test.js
 * Every place, person and status below is invented; the status words carry only what notion.js reads (collect / send / put office / tomorrow). */
const N = require('../notion.js');
let pass = 0, fail = 0;
const ok = (c, name, extra) => { if (c) pass++; else { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); } };
const P = {};
[['office', 'Office (Works)', 'office', true], ['home', 'Home', 'home'], ['bi', 'Borealis International Sdn Bhd', 'factory'], ['bh', 'Borealis HQ', 'factory'],
 ['kp', 'Kestrel Press Sdn. Bhd.', 'supplier'], ['ms', 'Marlin Supplies', 'supplier'], ['as', 'Asterion Steel Sdn Bhd', 'factory'], ['sf', 'SF Depot Hub', 'other'],
 ['gs', 'Gale Spring Works', 'supplier'], ['sh', 'Sinora Hardware', 'supplier'], ['pu', 'Pelican UV', 'supplier'], ['ko', 'Kobalt', 'supplier']]
  .forEach(([id, name, type, pinned]) => { P[id] = { id, name, type, pinned: !!pinned }; });
const CS = 'Me: collect then send', COL = 'Me: collect only', PUT = 'Me: collect, put in office', SEND = 'Me: to send', SENDT = 'Send tmr', COLT = 'Collect tomorrow';
const ctx = (o) => Object.assign({ places: P, aliases: {}, jobs: [], links: {}, now: Date.UTC(2026, 11, 16), uid: (p) => p + '_new' }, o);
const row = (customer, supplier, status, tracking) => ({ customer, supplier, status: status || CS, tracking: tracking || '' });
const name = (id) => P[id].name;
const card = (kind, r, o) => Object.assign({ id: 'c_' + kind, pageId: 'pg', kind, row: r, pick: {}, state: 'open' }, o);
const job = (id, o) => Object.assign({ id, status: 'pending', pickups: [], deliveryPlaceId: null, notes: '' }, o);

// ---------- text ----------
ok(N.norm('  Kestrel-Press,  Sdn. Bhd. ') === 'kestrelpress sdn bhd', 'norm');
ok(N.strip('<b><span color="red">IN OFFICE </span></b>Relay 24V') === 'IN OFFICE Relay 24V', 'strip tags');
ok(JSON.stringify(N.keysOfPlace(P.bi)) === JSON.stringify([{ key: 'borealis international sdn bhd', sure: true }, { key: 'borealis international', sure: true }, { key: 'borealis', sure: false }]), 'keys: the first word alone is not sure', N.keysOfPlace(P.bi));
ok(JSON.stringify(N.keysOfPlace(P.ko)) === JSON.stringify([{ key: 'kobalt', sure: true }]), 'keys: a one-word name is sure');
ok(N.keysOfPlace(P.office).map((k) => k.key).join('|') === 'office works|office', 'office: no bare first word', N.keysOfPlace(P.office));

// ---------- match ----------
let m = N.match('Kestrel Press belt 2m x3', P, {});
ok(m.ids.join() === 'kp' && m.rest === 'belt 2m x3' && m.sure, 'supplier + item, sure', m);
m = N.match('Borealis Yusuf', P, {});
ok(m.ids.join() === 'bh,bi' && m.rest === 'Yusuf' && !m.sure, 'a first word shared by two places lists both', m);
m = N.match('Borealis HQ Nadia', P, {});
ok(m.ids.join() === 'bh' && m.sure, 'the longer name wins, sure', m);
m = N.match('Sinora Lighting cable', P, {});
ok(m.ids.join() === 'sh' && !m.sure && m.rest === 'Lighting cable', '12E: a first word alone fills the place but is not sure', m);
m = N.match('cable for borealis unit', P, {});
ok(m.ids.join() === 'bh,bi', 'a first word anywhere: both listed', m);
m = N.match('Unknown Shop valve', P, {});
ok(m.ids.length === 0 && m.rest === 'Unknown Shop valve', 'no match', m);
m = N.match('AA Hanif', P, { 'aa hanif': ['as'] });
ok(m.ids.join() === 'as' && m.rest === '' && !m.sure, 'a learned word fills the place, never sure (decision 2)', m);
m = N.match('AA Hanif', P, { 'aa hanif': ['gone'] });
ok(m.ids.length === 0, 'a learned word for a deleted place is ignored');
ok(N.match('valve 5/2 Kestrel Press', P, {}).rest === 'valve 5/2', 'a slash inside the item is kept');

// ---------- status words ----------
const K = (s) => { const k = N.kindOf(s); return k.kind + (k.tomorrow ? '+t' : ''); };
ok(K(CS) === 'collectSend' && K(COL) === 'collect' && K(PUT) === 'toOffice' && K(SEND) === 'send' && K(SENDT) === 'send+t' && K(COLT) === 'collect+t' && K('Waiting') === 'other', 'kinds');

// ---------- guesses ----------
let g = N.guessOf(row('Asterion Steel', 'Kestrel Press belt 2m'), ctx());
ok(g.from.v === 'kp' && !g.from.soft && g.to.v === 'as' && !g.to.soft && g.item === 'belt 2m', 'plain collect & send', g);
g = N.guessOf(row('Borealis Yusuf', 'IN OFFICE Relay 24V'), ctx());
ok(g.from.v === 'office' && g.item === 'Relay 24V' && g.to.v === null && g.to.ids.join() === 'bh,bi', 'IN OFFICE on collect & send: from the office; two places to pick from', g);
g = N.guessOf(row('Asterion Steel', 'Ribbon 110mm', SEND), ctx());
ok(g.kind === 'send' && g.atPre === null && g.item === 'Ribbon 110mm' && g.to.v === 'as', 'send row: where the item is is asked', g);
g = N.guessOf(row('Asterion Steel', 'IN OFFICE Marlin Supplies motor 1HP', SEND), ctx());
ok(g.atPre === 'office' && g.item === 'motor 1HP', '12F: IN OFFICE on a send row preselects Office; the supplier name leaves the item', g);
g = N.guessOf(row('Keep stock', 'Gale Spring Works spring 200N', PUT), ctx());
ok(g.from.v === 'gs' && g.to.v === 'office' && g.item === 'spring 200N', 'put office: delivered to the office', g);
g = N.guessOf(row('Keep stock', 'IN OFFICE Gale Spring Works spring 200N', PUT), ctx());
ok(g.from.v === 'gs' && g.to.v === 'office' && g.item === 'spring 200N', '13:04: IN OFFICE on a put-office row is ignored for the guess', g);
g = N.guessOf(row('Asterion Steel', 'Haixu sensor', CS, 'SF123456'), ctx());
ok(g.from.v === 'sf' && g.sf && g.item === 'Haixu sensor', 'an SF tracking number: collect at the depot', g);
g = N.guessOf(row('Asterion Steel Rahim', 'Kestrel Press belt', COL), ctx());
ok(g.collectOnly && g.from.v === 'kp' && g.to.v === null && g.notes === 'Asterion Steel Rahim' && g.item === 'belt', '13:04: collect-only = collect only, the Customer text into the notes', g);
g = N.guessOf(row('Asterion Steel', 'IN OFFICE belt', COL), ctx());
ok(g.collectOnly && g.from.v === 'office' && g.item === 'belt', 'IN OFFICE + collect-only: just-collect at the office', g);
g = N.guessOf(row('Pelican UV', 'lamp 254nm', COL), ctx());
ok(g.collectOnly && g.from.v === null && g.from.ids.join() === 'pu' && g.fromBy === 'customer', 'a collect row naming the pickup in Customer: offered in the pick row, not preselected', g);
g = N.guessOf(row('Pelican UV', 'Pelican UV lamp', CS), ctx());
ok(g.from.v === null && g.from.ids.length === 0 && g.to.v === 'pu', 'one place on both sides: the customer kept, the pickup asked', g);
g = N.guessOf(row('Asterion Steel', 'Sinora Lighting cable'), ctx());
ok(g.from.v === 'sh' && g.from.soft && g.item === 'Lighting cable', '12E on a guess', g);
g = N.guessOf(row('Asterion Steel', 'Mystery Co pump', COLT), ctx());
ok(g.tomorrow && g.collectOnly && g.from.v === null && g.from.ids.join() === 'as' && g.supText === 'Mystery Co pump', 'unknown supplier: to pick (the customer offered, not preselected); tomorrow', g);

// ---------- "Same as your job" ----------
const typed = job('j1', { pickups: [{ placeId: 'kp', item: 'belt' }], deliveryPlaceId: 'as' });
ok(N.guessOf(row('Asterion Steel', 'Kestrel Press belt 2m'), ctx({ jobs: [typed] })).sameJobId === 'j1', 'a typed job with the same route and item is offered');
ok(N.guessOf(row('Asterion Steel', 'Kestrel Press belt 2m'), ctx({ jobs: [Object.assign({}, typed, { notionPageId: 'p9' })] })).sameJobId === null, 'a job that already has a row is not offered');
ok(N.guessOf(row('Asterion Steel', 'Marlin Supplies salt'), ctx({ jobs: [typed] })).sameJobId === null, 'a different pickup is not the same job');
ok(N.guessOf(row('Asterion Steel', 'Kestrel Press nozzle'), ctx({ jobs: [typed] })).sameJobId === null, 'a different item is not the same job');
ok(N.guessOf(row('Asterion Steel', 'Ribbon', SEND), ctx({ jobs: [typed] })).sameJobId === null, 'an item in hand does not match a job with a supplier pickup');
ok(N.guessOf(row('Asterion Steel', 'Ribbon', SEND), ctx({ jobs: [job('j2', { inHandItem: 'Ribbon', deliveryPlaceId: 'as' })] })).sameJobId === 'j2', 'it does match an in-hand job');
ok(N.guessOf(row('Asterion Steel', 'Ribbon', SEND), ctx({ jobs: [job('j2b', { pickups: [{ placeId: 'office', item: 'Ribbon' }], deliveryPlaceId: 'as' })] })).sameJobId === 'j2b', '... and a job collected at the office');
ok(N.guessOf(row('Asterion Steel', 'Mystery pump'), ctx({ jobs: [typed] })).sameJobId === null, 'a pickup still to be picked offers no job');
const jc1 = job('jc1', { pickups: [{ placeId: 'kp', item: 'belt' }], deliveryPlaceId: 'as' }), jc2 = job('jc2', { pickups: [{ placeId: 'kp', item: 'belt' }] });
ok(N.guessOf(row('Asterion Steel', 'Kestrel Press belt', COL), ctx({ jobs: [jc1, jc2] })).sameJobId === 'jc2', 'collect only: a typed just-collect job is preferred');
ok(N.guessOf(row('Asterion Steel', 'Kestrel Press belt', COL), ctx({ jobs: [jc1] })).sameJobId === 'jc1', '... one delivering to the row\'s customer also fits');
ok(N.guessOf(row('Borealis HQ', 'Kestrel Press belt', COL), ctx({ jobs: [jc1] })).sameJobId === null, '... one delivering elsewhere does not');

// ---------- outcome: NEW ----------
const O = (c, o) => N.outcome(c, ctx(o));
let c = card('new', row('Asterion Steel', 'Kestrel Press belt 2m'));
let a = O(c);
ok(a.op === 'add' && !a.missing.length && a.job.pickups[0].placeId === 'kp' && a.job.pickups[0].item === 'belt 2m' && a.job.deliveryPlaceId === 'as' && a.job.status === 'pending' && a.job.notionPageId === 'pg' && a.job.notionRow.customer === 'Asterion Steel' && a.link.jobId === 'j_new' && !a.learn.length && !Object.keys(a.asks).length, 'Accept: a job as if typed, carrying its row', a);
c = card('new', row('Asterion Steel', 'Ribbon', SEND));
a = O(c); ok(a.missing.join() === 'at' && a.asks.at && a.asks.at.pre === null, 'send row: Accept waits for "Item is at"');
c.pick = { at: 'with' }; a = O(c);
ok(!a.missing.length && a.job.pickups.length === 0 && a.job.inHandItem === 'Ribbon', 'With you: an in-hand job', a);
c.pick = { at: 'office' }; a = O(c);
ok(a.job.pickups[0].placeId === 'office' && a.job.pickups[0].item === 'Ribbon', 'Office: collected at the office');
c = card('new', row('Asterion Steel', 'IN OFFICE Marlin Supplies motor', SEND));
a = O(c); ok(!a.missing.length && a.job.pickups[0].placeId === 'office' && a.asks.at.pre === 'office' && a.job.pickups[0].item === 'motor', '12F: Office preselected, Accept ready, still asked', a);
c.pick = { at: 'with' }; a = O(c); ok(a.job.inHandItem === 'motor', '... one tap changes it');
c = card('new', row('Borealis Yusuf', 'Mystery Co pump', CS));
a = O(c); ok(a.missing.join() === 'from,to' && a.asks.from && a.asks.to.ids.join() === 'bh,bi' && a.asks.to.pre === null, 'two places to pick: Accept greyed');
c.pick = { from: 'gs', to: 'bi' }; a = O(c);
ok(a.op === 'add' && !a.missing.length && a.learn.map((l) => l.key + '>' + l.id).join() === 'mystery co>gs,borealis yusuf>bi', 'both picked: the two words to learn (first two words of the pickup text, the whole customer text)', a.learn);
c = card('new', row('Asterion Steel', 'Mystery pump', COLT)); c.pick = { from: 'gs' }; a = O(c);
ok(a.op === 'add' && a.job.status === 'parked' && a.job.parkedAt === a.job.createdAt && a.job.deliveryPlaceId === null && a.job.notes === 'Asterion Steel' && a.job.pickups[0].placeId === 'gs' && a.job.pickups[0].item === 'Mystery pump' && !a.asks.to, 'collect tomorrow: a parked just-collect job, the customer in its notes, no "Deliver to"', a);
c = card('new', row('Kobalt', 'gasket', CS)); c.pick = { from: 'ko' }; a = O(c);
ok(a.missing.join() === 'same', 'the same place both sides: Accept greyed');
c = card('new', row('Asterion Steel', 'Sinora Lighting cable'));
a = O(c); ok(!a.missing.length && a.job.pickups[0].placeId === 'sh' && a.asks.from && a.asks.from.pre === 'sh' && a.asks.from.ids.join() === 'sh', '12E: a first-word place is filled in, its row shown preselected', a);
ok(a.learn.map((l) => l.key).join() === 'sinora lighting', '... keeping it teaches the two words');
c.pick = { from: 'ko' }; a = O(c); ok(a.job.pickups[0].placeId === 'ko' && a.learn[0].id === 'ko', '... another place is one tap');
c = card('new', row('Asterion Steel', 'Kestrel Press belt 2m'));
a = O(c, { jobs: [typed] }); ok(a.op === 'link' && a.jobId === 'j1' && a.same && a.item === 'belt 2m' && !Object.keys(a.asks).length, 'Same as your job: links, no second job');
c.pick = { same: false }; a = O(c, { jobs: [typed] }); ok(a.op === 'add', 'the Same line struck out: Accept makes a new job');
c = card('new', row('Asterion Steel', 'Ribbon', SEND)); a = O(c, { jobs: [job('j2', { inHandItem: 'Ribbon', deliveryPlaceId: 'as' })] });
ok(a.op === 'link' && !a.missing.length && !a.asks.at, 'decision 6: send row + Same: Accept links at once, no "Item is at"', a);
c.pick = { same: false }; a = O(c, { jobs: [job('j2', { inHandItem: 'Ribbon', deliveryPlaceId: 'as' })] });
ok(a.op === 'add' && a.missing.join() === 'at', '... struck out: "Item is at" again');

c = card('new', row('Pelican UV', 'lamp 254nm', COL)); c.pick = { from: 'pu' }; a = O(c);
ok(a.op === 'add' && !a.missing.length && a.job.pickups[0].placeId === 'pu' && !a.learn.length, 'the customer offered as the pickup and taken: nothing learned from the item text', a.learn);
c.pick = { from: 'ko' }; a = O(c); ok(a.learn.map((l) => l.key + '>' + l.id).join() === 'lamp 254nm>ko', '... another place picked for the Supplier text: its first two words learned', a.learn);

// ---------- learn ----------
let al = N.learn({}, [{ key: 'mystery co', id: 'gs' }, { key: 'borealis yusuf', id: 'bi' }, { key: 'borealis', id: 'bi' }, { key: 'ab', id: 'gs' }]);
ok(JSON.stringify(al) === JSON.stringify({ 'mystery co': ['gs'], 'borealis yusuf': ['bi'] }), 'decision 2: never a single word', al);
g = N.guessOf(row('Borealis Yusuf', 'Mystery Co gasket'), ctx({ aliases: al }));
ok(g.from.v === 'gs' && g.from.soft && g.item === 'gasket' && g.to.v === 'bi' && g.to.soft, 'next time both are filled in, each row preselected', g);
ok(N.guessOf(row('Borealis HQ', 'Mystery Co gasket'), ctx({ aliases: al })).to.v === 'bh', 'a learned customer text never captures another customer');
al = N.learn(al, [{ key: 'borealis yusuf', id: 'bh' }]);
g = N.guessOf(row('Borealis Yusuf', 'Mystery Co gasket'), ctx({ aliases: al }));
ok(g.to.v === null && g.to.ids.join() === 'bh,bi', 'a text picked for two places lists both, none preselected', g);

// ---------- outcome: REMOVED / CHANGED, finished and deleted jobs (decisions 1, 12C) ----------
const live = job('j5', { pickups: [{ placeId: 'kp', item: 'x', done: false }], deliveryPlaceId: 'as', notionPageId: 'pg', notionRow: row('Asterion Steel', 'Kestrel Press x') });
c = card('removed', row('Asterion Steel', 'Kestrel Press x'), { jobId: 'j5' });
a = O(c, { jobs: [live] }); ok(a.op === 'remove' && a.jobId === 'j5' && a.unlinkIf === 'j5', 'REMOVED: Accept takes the job off');
a = O(c, { jobs: [Object.assign({}, live, { status: 'done' })] }); ok(a.op === 'none', 'decision 1: REMOVED on a done job only clears the card');
c = card('changed', row('Borealis HQ', 'Kestrel Press x'), { jobId: 'j5' });
a = O(c, { jobs: [Object.assign({}, live, { status: 'done' })] }); ok(a.op === 'none', 'decision 1: CHANGED on a done job only clears the card');
a = O(c, { jobs: [] }); ok(a.op === 'none', '12C: CHANGED on a job he deleted only clears the card');

// ---------- changeOf (decision 7) ----------
const C2 = { places: P, aliases: {} };
const two = job('j7', { pickups: [{ placeId: 'kp', item: 'belt', done: false }, { placeId: 'ms', item: 'my own words', done: false }], deliveryPlaceId: 'as', notionPageId: 'pg', notionRow: row('Asterion Steel', 'Kestrel Press belt') });
let ch = N.changeOf(two, row('Borealis HQ', 'Kestrel Press belt'), C2, {});
ok(ch.job.deliveryPlaceId === 'bh' && ch.job.pickups.length === 2 && ch.job.pickups[1].item === 'my own words' && !ch.asks.from && !ch.noEffect, 'only the Customer changed: the delivery moves, both pickups and his words kept', ch.job);
ch = N.changeOf(two, row('Asterion Steel', 'Gale Spring Works belt'), C2, {});
ok(ch.job.pickups[0].placeId === 'gs' && ch.job.pickups[1].placeId === 'ms' && ch.job.deliveryPlaceId === 'as', 'the supplier changed: the pickup at the old place swaps', ch.job.pickups);
ch = N.changeOf(two, row('Asterion Steel', 'Kestrel Press belt 3m'), C2, {});
ok(ch.job.pickups[0].item === 'belt 3m' && ch.job.pickups[1].item === 'my own words', 'the office\'s item text follows where his job still holds the old words', ch.job.pickups);
const mine = Object.assign({}, two, { pickups: [{ placeId: 'kp', item: 'belt (blue one)', done: false }] });
ch = N.changeOf(mine, row('Asterion Steel', 'Kestrel Press belt 3m'), C2, {});
ok(ch.job.pickups[0].item === 'belt (blue one)', '... his own words are kept');
const got = Object.assign({}, two, { pickups: [{ placeId: 'kp', item: 'belt', done: true }] });
ch = N.changeOf(got, row('Asterion Steel', 'Gale Spring Works belt'), C2, {});
ok(ch.job.pickups[0].placeId === 'kp' && ch.noEffect, 'a pickup already collected is never rewritten', ch);
ch = N.changeOf(got, row('Asterion Steel', 'Kestrel Press belt', SEND), C2, {});
ok(!ch.asks.at && ch.noEffect, 'send row after he collected it: nothing to ask, nothing to change');
const one = job('j8', { pickups: [{ placeId: 'kp', item: 'belt', done: false }], deliveryPlaceId: 'as', notionPageId: 'pg', notionRow: row('Asterion Steel', 'Kestrel Press belt') });
ch = N.changeOf(one, row('Asterion Steel', 'Kestrel Press belt', SEND), C2, {});
ok(ch.asks.at && ch.missing.join() === 'at', 'moved into send row before he collected: "Item is at"', ch);
ch = N.changeOf(one, row('Asterion Steel', 'Kestrel Press belt', SEND), C2, { at: 'office' });
ok(ch.job.pickups[0].placeId === 'office' && ch.job.pickups[0].item === 'belt', '... Office: the pickup moves to the office, item kept');
ch = N.changeOf(one, row('Asterion Steel', 'Kestrel Press belt', SEND), C2, { at: 'with' });
ok(ch.job.pickups.length === 0 && ch.job.inHandItem === 'belt', '... With you: in hand');
ch = N.changeOf(one, row('Asterion Steel', 'Kestrel Press belt', SENDT), C2, { at: 'with' });
ok(ch.job.status === 'parked' && typeof ch.job.parkedAt === 'string', 'moved into a tomorrow status: parked, with its park time (road note 102)');
// 16 Dec 14:34: tomorrow -> today on a parked job is a card, and Accept unparks it
const parkedC = Object.assign({}, one, { status: 'parked', notionRow: row('Asterion Steel', 'Kestrel Press belt', COLT) });
ch = N.changeOf(parkedC, row('Asterion Steel', 'Kestrel Press belt', CS), C2, {});
ok(ch.job.status === 'pending' && !ch.noEffect && !('parkedAt' in ch.job), '14:34: out of tomorrow: Accept brings the parked job into today (park time dropped)', ch.job);
const parkedS = job('jS', { inHandItem: 'motor', deliveryPlaceId: 'as', status: 'parked', notionPageId: 'pg', notionRow: row('Asterion Steel', 'motor', SENDT) });
ch = N.changeOf(parkedS, row('Asterion Steel', 'motor', SEND), C2, {});
ok(ch.job.status === 'pending' && !ch.noEffect && !ch.asks.at && ch.job.inHandItem === 'motor', '14:34: send tomorrow -> send today: unparked, nothing else asked or moved', ch);
ch = N.changeOf(Object.assign({}, parkedS, { status: 'pending' }), row('Asterion Steel', 'motor', SEND), C2, {});
ok(ch.noEffect, '... already unparked by hand: no card');
const put1 = job('j9', { pickups: [{ placeId: 'gs', item: 'spring', done: false }], deliveryPlaceId: 'office', notionPageId: 'pg', notionRow: row('Keep stock', 'Gale Spring Works spring', PUT) });
ch = N.changeOf(put1, row('Keep stock', 'IN OFFICE Gale Spring Works spring', PUT), C2, {});
ok(ch.noEffect, '13:04: IN OFFICE added to a put-office row changes nothing', ch);
const jc = job('j10', { pickups: [{ placeId: 'kp', item: 'belt', done: false }], notes: 'Asterion Steel', notionPageId: 'pg', notionRow: row('Asterion Steel', 'Kestrel Press belt', COL) });
ch = N.changeOf(jc, row('Asterion Steel', 'Kestrel Press belt', CS), C2, {});
ok(ch.job.deliveryPlaceId === 'as' && ch.job.pickups[0].placeId === 'kp' && !ch.asks.at, 'collect-only -> collect-and-send: the customer becomes the delivery, the pickup kept', ch.job);
ch = N.changeOf(jc, row('Asterion Steel', 'Kestrel Press belt', SEND), C2, {});
ok(ch.asks.at && ch.job.deliveryPlaceId === 'as', 'collect-only -> send row, not collected yet: "Item is at" and the delivery', ch);
ch = N.changeOf(one, row('Borealis Yusuf', 'Kestrel Press belt'), C2, {});
ok(ch.asks.to && ch.asks.to.ids.join() === 'bh,bi' && ch.missing.join() === 'to' && !ch.asks.from, 'a pick row only for the part that changes', ch.asks);

// ---------- a done collection, the office now says send it (13:04; 14:55) ----------
const djc = job('j11', { status: 'done', pickups: [{ placeId: 'kp', item: 'belt', done: true }], notionPageId: 'pg', notionRow: row('Asterion Steel', 'Kestrel Press belt', COL) });
c = card('changed', row('Asterion Steel', 'Kestrel Press belt', SEND), { jobId: 'j11', fromDone: true });
a = O(c, { jobs: [djc], itemAt: () => 'with', looseOf: () => 'loose_j11' });
ok(a.op === 'add' && !a.missing.length && a.asks.at.pre === 'with' && a.job.inHandItem === 'belt' && a.job.looseId === 'loose_j11' && a.job.deliveryPlaceId === 'as' && a.link.jobId === 'j_new', 'a done just-collect job + send: a delivery from where the item is, never "collect from the supplier" again', a);
a = O(c, { jobs: [djc], itemAt: () => 'office' });
ok(a.job.pickups[0].placeId === 'office' && a.job.pickups[0].item === 'belt', '... left at the office: collected at the office');
a = O(c, { jobs: [djc], itemAt: () => null });
ok(a.missing.join() === 'at' && a.asks.at.pre === null && a.job.pickups[0].placeId === null, '14:55: dropped somewhere else or no place saved: neither picked, Accept greyed', a);
c.pick = { at: 'office' }; a = O(c, { jobs: [djc], itemAt: () => null });
ok(!a.missing.length && a.job.pickups[0].placeId === 'office', '... one tap picks it');
const dpo = job('j12', { status: 'done', pickups: [{ placeId: 'gs', item: 'spring', done: true }], deliveryPlaceId: 'office', notionPageId: 'pg', notionRow: row('Asterion Steel', 'Gale Spring Works spring', PUT) });
c = card('changed', row('Asterion Steel', 'Gale Spring Works spring', SEND), { jobId: 'j12', fromDone: true });
a = O(c, { jobs: [dpo], itemAt: () => 'office' });
ok(a.op === 'add' && !a.missing.length && a.asks.at.pre === 'office' && a.job.pickups[0].placeId === 'office' && a.job.pickups[0].item === 'spring' && a.job.deliveryPlaceId === 'as' && a.job.status === 'pending', '14:55: a done put-office job + send: Office -> customer, Office preselected', a);
c = card('changed', row('Asterion Steel', 'Gale Spring Works spring', SENDT), { jobId: 'j12', fromDone: true });
a = O(c, { jobs: [dpo], itemAt: () => 'office' }); ok(a.job.status === 'parked', '... send tomorrow: parked');

// ---------- links ----------
let st = N.emptyState();
N.rebuildLinks(st, [job('a', { status: 'done', notionPageId: 'p1' }), job('b', { notionPageId: 'p1' }), job('c', { notionPageId: 'p2' }), job('d', { status: 'cancelled', notionPageId: 'p3' })]);
ok(JSON.stringify(st.links) === JSON.stringify({ p1: 'b', p2: 'c', p3: 'd' }), 'decision 3: links rebuilt from the jobs, a live job wins', st.links);
st = Object.assign(N.emptyState(), { cards: [{ id: 'r', pageId: 'p2', kind: 'removed', jobId: 'c', row: row('A', 'B'), state: 'declined', pick: {} }] });
N.rebuildLinks(st, [job('c', { notionPageId: 'p2' })]);
ok(!st.links.p2, 'decision 11: a job with a REMOVED card is not linked again');
const s0 = N.emptyState(); s0.links.x = 'y'; const s1 = N.normaliseState(s0); delete s1.links.x;
ok(s0.links.x === 'y', 'normaliseState copies the links (a merge never reaches the stored object)');

// ---------- merge ----------
const MC = (o) => Object.assign({ now: 1000, jobs: [], places: P, aliases: {} }, o);
const rowsA = [{ pageId: 'p1', customer: 'Asterion Steel', supplier: 'Kestrel Press belt', status: CS }, { pageId: 'p2', customer: 'Borealis HQ', supplier: 'Marlin Supplies salt', status: CS }];
let r = N.merge(N.emptyState(), { seq: 4, first: true, ready: true, rows: rowsA }, MC());
ok(r.added === 2 && r.state.since === 4 && r.state.synced && r.state.cards.every((x) => x.kind === 'new' && x.state === 'open'), 'first sync: every row a card', r);
ok(N.merge(N.emptyState(), { seq: 4, first: true, ready: false, rows: [] }, MC()).state.since === 0, 'a relay that is not ready changes nothing');
st = r.state;
r = N.merge(st, { seq: 4, first: true, ready: true, rows: rowsA }, MC());
ok(r.added === 0 && r.state.cards.length === 2, 'the same list again adds no double');
const carried = [job('jd', { status: 'done', notionPageId: 'p1' }), job('jx', { status: 'cancelled', notionPageId: 'p2', notionRow: row('Borealis HQ', 'Marlin Supplies salt') })];
r = N.merge(N.emptyState(), { seq: 4, first: true, ready: true, rows: rowsA }, MC({ jobs: carried }));
ok(r.added === 0 && r.jobPatches.length === 1 && r.jobPatches[0].jobId === 'jd' && r.jobPatches[0].set.notionRow.customer === 'Asterion Steel', 'decision 3: after a reinstall a row any job carries stays quiet; the job learns its row', r);
const ch2 = (seq, kind, pageId, x) => Object.assign({ seq, kind, pageId, customer: 'Asterion Steel', supplier: 'Kestrel Press belt', status: CS, at: seq * 10 }, x);
const p1Pick = N.setPick(st, st.cards.find((x) => x.pageId === 'p1').id, 'from', 'gs');
r = N.merge(p1Pick, { seq: 5, first: false, ready: true, changes: [ch2(5, 'changed', 'p1', { supplier: 'Kestrel Press belt 3m' })] }, MC());
let cp1 = r.state.cards.find((x) => x.pageId === 'p1');
ok(r.added === 0 && cp1.kind === 'new' && cp1.row.supplier === 'Kestrel Press belt 3m' && !cp1.pick.from, 'an edit of a waiting card refreshes it, picks cleared');
st = N.decline(r.state, r.state.cards.find((x) => x.pageId === 'p2').id, 77);
ok(N.openCount(st) === 1 && st.cards.find((x) => x.pageId === 'p2').state === 'declined', 'declined: greyed, not counted');
ok(N.openCount(N.undoDecline(st, st.cards.find((x) => x.pageId === 'p2').id)) === 2, 'undo of a decline');
r = N.merge(st, { seq: 6, first: false, ready: true, changes: [ch2(6, 'changed', 'p2', { customer: 'Borealis HQ', supplier: 'Marlin Supplies salt', status: SEND, statusOnly: true })] }, MC());
ok(r.added === 1 && r.state.cards.filter((x) => x.pageId === 'p2').length === 1 && r.state.cards.find((x) => x.pageId === 'p2').state === 'open', 'a declined row comes back on a status change (15 Dec 17:47)');
r = N.merge(r.state, { seq: 7, first: false, ready: true, changes: [ch2(7, 'removed', 'p1')] }, MC());
ok(!r.state.cards.some((x) => x.pageId === 'p1') && r.added === 0, 'a row removed before he accepted it just goes');
// a linked live job
const J5 = job('j5', { pickups: [{ placeId: 'kp', item: 'belt', done: false }], deliveryPlaceId: 'as', notionPageId: 'p5', notionRow: row('Asterion Steel', 'Kestrel Press belt') });
st = Object.assign(N.emptyState(), { since: 7, synced: true });
r = N.merge(st, { seq: 9, first: false, ready: true, changes: [ch2(8, 'removed', 'p5', { now: 'reused' }), ch2(9, 'new', 'p5', { customer: 'Omega Works', supplier: 'Motor House 1HP' })] }, MC({ jobs: [J5] }));
ok(r.state.cards.map((x) => x.kind).join() === 'removed,new' && r.state.cards[0].jobId === 'j5' && !r.state.cards[1].jobId && !r.state.links.p5, 'decision 11: a reused row on his job: REMOVED + NEW, the link gone', r.state.cards);
r = N.merge(st, { seq: 8, first: false, ready: true, changes: [ch2(8, 'changed', 'p5', { customer: 'Borealis HQ' })] }, MC({ jobs: [J5] }));
ok(r.state.cards.length === 1 && r.state.cards[0].kind === 'changed' && r.state.cards[0].jobId === 'j5', 'a changed row with a job: a CHANGED card');
const back = N.merge(r.state, { seq: 9, first: false, ready: true, changes: [ch2(9, 'changed', 'p5', { customer: 'Asterion Steel' })] }, MC({ jobs: [J5] }));
ok(back.state.cards.length === 0, 'decision 8: changed back to the row his job came from: the card goes');
r = N.merge(st, { seq: 8, first: false, ready: true, changes: [ch2(8, 'changed', 'p5', { status: 'Me: collect then send (urgent)' })] }, MC({ jobs: [J5] }));
ok(r.state.cards.length === 0 && r.jobPatches.length === 1 && r.jobPatches[0].set.notionRow.status === 'Me: collect then send (urgent)', 'a change Accept would not act on: no card, the job keeps the new row quietly', r);
const PK5 = Object.assign({}, J5, { status: 'parked', notionRow: row('Asterion Steel', 'Kestrel Press belt', 'Me: collect then send tmrw') });
r = N.merge(st, { seq: 8, first: false, ready: true, changes: [ch2(8, 'changed', 'p5', { statusOnly: true })] }, MC({ jobs: [PK5] }));
ok(r.state.cards.length === 1 && r.state.cards[0].kind === 'changed' && r.state.cards[0].jobId === 'j5', '14:34: a parked job whose row moves to today: a CHANGED card', r.state.cards);
const D5 = Object.assign({}, J5, { status: 'done' });
r = N.merge(st, { seq: 8, first: false, ready: true, changes: [ch2(8, 'changed', 'p5', { customer: 'Borealis HQ' })] }, MC({ jobs: [D5] }));
ok(r.state.cards.length === 0 && r.state.links.p5 === 'j5', '12B: a change on a done job is quiet, the link kept');
r = N.merge(st, { seq: 8, first: false, ready: true, changes: [ch2(8, 'removed', 'p5', { now: 'reused' })] }, MC({ jobs: [D5] }));
ok(!r.state.links.p5 && r.jobPatches[0].set.notionPageId === null, '12B: a reused row lets go of a done job');
r = N.merge(st, { seq: 8, first: false, ready: true, changes: [ch2(8, 'changed', 'p5', { status: SEND })] }, MC({ jobs: [D5] }));
ok(r.state.cards.length === 0, 'a done collect-and-send job (delivered) whose row turns to send: quiet');
const DJC = job('j11', { status: 'done', pickups: [{ placeId: 'kp', item: 'belt', done: true }], notionPageId: 'p5', notionRow: row('Asterion Steel', 'Kestrel Press belt', COL) });
r = N.merge(st, { seq: 8, first: false, ready: true, changes: [ch2(8, 'changed', 'p5', { status: SEND, statusOnly: true })] }, MC({ jobs: [DJC] }));
ok(r.state.cards.length === 1 && r.state.cards[0].fromDone && r.state.cards[0].jobId === 'j11', '13:04: a done just-collect job + a send status: a card', r.state.cards);
// 14:55: the row leaves his statuses (Collected / In Office) and comes back as send: quiet, then one card, never a second
const DPO = job('j12', { status: 'done', pickups: [{ placeId: 'gs', item: 'spring', done: true }], deliveryPlaceId: 'office', notionPageId: 'p5', notionRow: row('Asterion Steel', 'Gale Spring Works spring', PUT) });
r = N.merge(st, { seq: 9, first: false, ready: true, changes: [ch2(8, 'removed', 'p5', { supplier: 'Gale Spring Works spring', status: PUT, now: 'In office' }), ch2(9, 'new', 'p5', { supplier: 'Gale Spring Works spring', status: SEND })] }, MC({ jobs: [DPO] }));
ok(r.state.cards.length === 1 && r.state.cards[0].fromDone && r.state.cards[0].jobId === 'j12' && r.state.links.p5 === 'j12', '14:55: a done put-office job: leaving his statuses is quiet, back as send makes one card', r.state.cards);
const r2 = N.merge(r.state, { seq: 10, first: false, ready: true, changes: [ch2(10, 'changed', 'p5', { supplier: 'Gale Spring Works spring', status: SEND, customer: 'Asterion Steel' })] }, MC({ jobs: [DPO] }));
ok(r2.state.cards.length === 1, '... the same row again: no second card');
r = N.merge(st, { seq: 9, first: false, ready: true, changes: [ch2(8, 'removed', 'p5', { now: 'Collected' }), ch2(9, 'new', 'p5', { status: SEND })] }, MC({ jobs: [DJC] }));
ok(r.state.cards.length === 1 && r.state.cards[0].fromDone, '14:55: a done just-collect job: Collected is quiet, back as send makes one card', r.state.cards);
const sent = job('j13', { status: 'done', inHandItem: 'spring', deliveryPlaceId: 'as', notionPageId: 'p5', createdAt: '2026-12-17T00:00:00Z' });
r = N.merge(st, { seq: 8, first: false, ready: true, changes: [ch2(8, 'changed', 'p5', { status: SEND })] }, MC({ jobs: [Object.assign({}, DPO, { createdAt: '2026-12-16T00:00:00Z' }), sent] }));
ok(r.state.cards.length === 0, '... a delivery job already carries the row: no card');
r = N.merge(st, { seq: 9, first: false, ready: true, changes: [ch2(7, 'new', 'old'), ch2(9, 'new', 'p6')] }, MC());
ok(r.added === 1 && r.state.cards[0].pageId === 'p6' && r.state.since === 9, 'changes at or before the last seen number are skipped');
r = N.merge(r.state, { seq: 9, first: false, ready: true, changes: [], tracking: { p6: 'SF777' } }, MC());
ok(r.state.cards[0].row.tracking === 'SF777' && r.added === 0, 'a tracking number typed later reaches the card');
// decision 10: a later first sync
const J6 = job('j6', { pickups: [{ placeId: 'kp', item: 'belt', done: false }], deliveryPlaceId: 'as', notionPageId: 'p6', notionRow: row('Asterion Steel', 'Kestrel Press belt') });
const J7 = job('j7', { pickups: [{ placeId: 'kp', item: 'belt', done: false }], deliveryPlaceId: 'as', notionPageId: 'p7', notionRow: row('Asterion Steel', 'Kestrel Press belt') });
st = Object.assign(N.emptyState(), { since: 20, synced: true, cards: [{ id: 'k1', pageId: 'gone', kind: 'new', row: row('A', 'B'), state: 'declined', pick: {} }, { id: 'k2', pageId: 'stays', kind: 'new', row: row('Asterion Steel', 'Kestrel Press belt'), state: 'open', pick: { from: 'gs' } }] });
r = N.merge(st, { seq: 30, first: true, ready: true, rows: [{ pageId: 'stays', customer: 'Asterion Steel', supplier: 'Kestrel Press belt 2m', status: CS }, { pageId: 'p7', customer: 'Borealis HQ', supplier: 'Kestrel Press belt', status: CS }] }, MC({ jobs: [J6, J7] }));
const kinds = r.state.cards.map((x) => x.pageId + ':' + x.kind).sort().join();
ok(kinds === 'p6:removed,p7:changed,stays:new' && r.state.cards.find((x) => x.pageId === 'stays').row.supplier === 'Kestrel Press belt 2m' && !r.state.cards.find((x) => x.pageId === 'stays').pick.from, 'decision 10: a later full list drops gone cards, refreshes, and catches a removed and a changed row', kinds);
// the cap
st = N.emptyState();
for (let i = 0; i < 130; i++) st.cards.push({ id: 'z' + i, pageId: 'q' + i, kind: 'new', row: row('A', 'B'), state: i < 20 ? 'declined' : 'open', pick: {} });
r = N.merge(st, { seq: 1, first: false, ready: true, changes: [] }, MC());
ok(r.state.cards.length === 120 && r.state.cards.every((x) => x.state === 'open' || Number(x.id.slice(1)) >= 10), '12D: the list is trimmed from the declined cards, never an open one');
st.cards.forEach((x) => { x.state = 'open'; });
ok(N.merge(st, { seq: 1, first: false, ready: true, changes: [] }, MC()).state.cards.length === 130, '... with only open cards nothing goes');

// ---------- words ----------
const nm = (id) => P[id].name;
c = card('new', row('Asterion Steel', 'Kestrel Press belt 2m'));
let l = N.lineOf(c, O(c), nm);
ok(l.tag === 'NEW' && l.route === 'Kestrel Press Sdn. Bhd. → Asterion Steel Sdn Bhd' && l.line2 === 'belt 2m' && l.raw === 'Notion: Asterion Steel · Kestrel Press belt 2m' && !l.was, 'card lines', l);
c = card('new', row('Asterion Steel', 'Ribbon', SENDT), { pick: { at: 'with' } });
l = N.lineOf(c, O(c), nm); ok(l.tag === 'TOMORROW' && l.route === 'With you → Asterion Steel Sdn Bhd', 'tomorrow, with you', l);
c = card('new', row('Asterion Steel', 'Ribbon', SEND)); l = N.lineOf(c, O(c), nm); ok(l.route === '? → Asterion Steel Sdn Bhd', 'where the item is not picked yet: "?"', l);
c = card('new', row('Borealis Yusuf', 'Kestrel Press belt')); l = N.lineOf(c, O(c), nm); ok(l.route === 'Kestrel Press Sdn. Bhd. → ?', 'a delivery to pick: "?"', l);
c = card('new', row('Asterion Steel', 'Kestrel Press belt', COL)); l = N.lineOf(c, O(c), nm); ok(l.route === 'Kestrel Press Sdn. Bhd. → With you' && l.line2 === 'belt', 'collect only: the pickup, then "With you"', l);
ok(N.lineOf(Object.assign({}, c, { state: 'declined' }), O(c), nm).tag === 'DECLINED', 'declined tag');
c = card('changed', row('Borealis HQ', 'Kestrel Press belt 3m'), { jobId: 'j8' });
l = N.lineOf(c, O(c, { jobs: [one] }), nm);
ok(l.tag === 'CHANGED' && l.route === 'Kestrel Press Sdn. Bhd. → Borealis HQ' && l.line2 === 'belt 3m' && l.was === 'was: Kestrel Press Sdn. Bhd. → Asterion Steel Sdn Bhd', 'decision 8: CHANGED shows his job after Accept, and "was:" his job now', l);
c = card('changed', row('Asterion Steel', 'motor', SEND), { jobId: 'jS' });
l = N.lineOf(c, O(c, { jobs: [parkedS] }), nm);
ok(l.tag === 'CHANGED' && l.route === 'With you → Asterion Steel Sdn Bhd · now: Me: to send' && l.line2 === 'motor' && l.was === '', '14:34: only the status moved: no "was:", the route ends " · now: <status>"', l);
c = card('changed', row('Asterion Steel', 'Gale Spring Works spring', SEND), { jobId: 'j12', fromDone: true });
l = N.lineOf(c, O(c, { jobs: [dpo], itemAt: () => 'office' }), nm);
ok(l.tag === 'NEW' && l.route === 'Office (Works) → Asterion Steel Sdn Bhd' && l.line2 === 'spring' && l.was === '', '14:55: a send card for a finished collection reads NEW, no "was:"', l);
c = card('changed', row('Asterion Steel', 'Gale Spring Works spring', SENDT), { jobId: 'j12', fromDone: true });
ok(N.lineOf(c, O(c, { jobs: [dpo], itemAt: () => 'office' }), nm).tag === 'TOMORROW', '... TOMORROW for a send-tomorrow row');
c = card('removed', row('Asterion Steel', 'Kestrel Press x'), { jobId: 'j5' });
l = N.lineOf(c, O(c, { jobs: [live] }), nm); ok(l.tag === 'REMOVED' && l.route === 'Kestrel Press Sdn. Bhd. → Asterion Steel Sdn Bhd' && l.line2 === 'x', 'REMOVED: his job as it is', l);


// ---------- the cold check's findings (16 Dec ~14:00) ----------
c = card('changed', row('Borealis HQ', 'Kestrel Press x'), { jobId: 'gone' });
l = N.lineOf(c, O(c, { jobs: [] }), nm); ok(l.tag === 'CHANGED' && l.route === 'Kestrel Press x → Borealis HQ', 'a CHANGED card whose job he deleted draws from the row, never throws', l);
c = card('changed', row('Asterion Steel', 'Kestrel Press belt', SEND), { jobId: 'gone', fromDone: true });
ok(N.lineOf(c, O(c, { jobs: [] }), nm).route === 'Kestrel Press belt → Asterion Steel', '... a send card for a done job that is gone too');
ok(N.guessOf(row('Asterion Steel', 'Kestrel Press gearbox'), ctx({ jobs: [job('jb', { pickups: [{ placeId: 'kp', item: '' }], deliveryPlaceId: 'as' })] })).sameJobId === null, 'a typed job with no item shares no word: not offered');
const J1 = job('jA', { status: 'done', createdAt: '2026-12-15T01:00:00Z', pickups: [{ placeId: 'kp', item: 'belt', done: true }], notionPageId: 'pz', notionRow: row('Asterion Steel', 'Kestrel Press belt', COL) });
const J2 = job('jB', { status: 'done', createdAt: '2026-12-16T01:00:00Z', inHandItem: 'belt', deliveryPlaceId: 'as', notionPageId: 'pz', notionRow: row('Asterion Steel', 'Kestrel Press belt', SEND) });
st = N.rebuildLinks(N.emptyState(), [J1, J2]); ok(st.links.pz === 'jB', 'among finished jobs the newest carries the row');
r = N.merge(Object.assign(N.emptyState(), { since: 1, synced: true }), { seq: 2, first: false, ready: true, changes: [ch2(2, 'changed', 'pz', { customer: 'Asterion Steel Rahim', status: SEND })] }, MC({ jobs: [J1, J2] }));
ok(r.state.cards.length === 0, 'a delivered just-collect item is never offered again');
const JL = job('jL', { pickups: [{ placeId: 'kp', item: 'belt', done: false }], deliveryPlaceId: 'as', notionPageId: 'pl', notionRow: row('Asterion Steel', 'Kestrel Press belt') });
st = Object.assign(N.emptyState(), { since: 1, synced: true });
r = N.merge(st, { seq: 2, first: false, ready: true, changes: [ch2(2, 'changed', 'pl', { customer: 'Borealis HQ' })] }, MC({ jobs: [JL] }));
st = N.decline(r.state, r.state.cards[0].id, 5);
r = N.merge(st, { seq: 3, first: true, ready: true, rows: [{ pageId: 'pl', customer: 'Borealis HQ', supplier: 'Kestrel Press belt', status: CS }] }, MC({ jobs: [JL] }));
ok(r.state.cards.length === 1 && r.state.cards[0].state === 'declined', 'a declined CHANGED card stays declined when the same row comes again');
ch = N.changeOf(JL, row('Asterion Steel', 'Kestrel Press belt', COL), C2, {});
ok(!ch.noEffect && ch.job.deliveryPlaceId === null && ch.job.notes === 'Asterion Steel' && ch.job.pickups[0].placeId === 'kp', 'collect-and-send -> collect only: the delivery comes off (another day), the customer kept in the notes', ch.job);
const JE = Object.assign({}, JL, { deliveryPlaceId: null });
ch = N.changeOf(JE, row('Asterion Steel', 'Kestrel Press belt', 'Me: collect then send tmrw'), C2, {});
ok(ch.job.deliveryPlaceId === null && ch.job.status === 'parked', 'his own edit (no delivery) is not undone by a status-only change', ch.job);
const JG = Object.assign({}, JL, { deliveryPlaceId: 'bh' });
ch = N.changeOf(JG, row('Asterion Steel (Ms K)', 'Kestrel Press belt'), C2, {});
ok(ch.noEffect, 'a contact-only Customer edit naming the same place leaves his re-pointed delivery alone', ch.job);
const JK = job('jK', { pickups: [{ placeId: 'ko', item: 'Foo', done: false }], deliveryPlaceId: 'as', notionPageId: 'pk', notionRow: row('Asterion Steel', 'Foo') });
ch = N.changeOf(JK, row('Asterion Steel', 'Bar'), C2, {});
ok(ch.asks.from && ch.missing.join() === 'from', 'an unknown supplier replaced by another unknown one: "Collect from:" is asked', ch);
g = N.guessOf(row('Asterion Steel', 'IN OFFICE Marlin Supplies valve'), ctx());
ok(g.from.v === 'office' && g.item === 'valve', 'IN OFFICE on a collect-and-send row: the supplier name leaves the item');
ok(!N.guessOf(row('Asterion Steel', 'sensor', CS, 'SF1'), ctx()).from.soft, 'the SF depot is a sure place');

// ---------- the 15:45 cold check (Opus + Fable helpers) ----------
{
  const S0 = Object.assign(N.emptyState(), { since: 7, synced: true });
  const LJC = job('jL2', { pickups: [{ placeId: 'kp', item: 'belt', done: false }], notionPageId: 'pq', notionRow: row('Asterion Steel', 'Kestrel Press belt', COL) });
  let q = N.merge(S0, { seq: 8, first: false, ready: true, changes: [ch2(8, 'removed', 'pq', { status: COL, now: 'Collected' })] }, MC({ jobs: [LJC] }));
  ok(q.state.cards.map((x) => x.kind).join() === 'removed', 'Collected typed while his job is open: a REMOVED card (as before)');
  const LJCd = Object.assign({}, LJC, { status: 'done', notionPageId: undefined, pickups: [{ placeId: 'kp', item: 'belt', done: true }] });
  q = N.merge(q.state, { seq: 9, first: false, ready: true, changes: [ch2(9, 'new', 'pq', { status: SEND })] }, MC({ jobs: [LJCd] }));
  ok(q.state.cards.length === 1 && q.state.cards[0].fromDone && q.state.cards[0].jobId === 'jL2' && q.state.links.pq === 'jL2' && q.jobPatches[0].set.notionPageId === 'pq', 'he finished it, then the row comes back as send: the send card, not a plain NEW (and no REMOVED left)', q);
  const fd = q.state.cards[0];
  let q2 = N.merge(N.decline(q.state, fd.id, 5), { seq: 10, first: false, ready: true, changes: [ch2(10, 'changed', 'pq', { status: SEND, tracking: 'x' })] }, MC({ jobs: [Object.assign({}, LJCd, { notionPageId: 'pq' })] }));
  ok(q2.state.cards.length === 1 && q2.state.cards[0].state === 'declined', 'a declined send card stays declined: never a second card');
  q2 = N.merge(q.state, { seq: 10, first: false, ready: true, changes: [ch2(10, 'changed', 'pq', { status: COL })] }, MC({ jobs: [Object.assign({}, LJCd, { notionPageId: 'pq' })] }));
  ok(q2.state.cards.length === 0, 'the office takes the send back (another status): the open send card goes');
  const DJ = job('jD', { status: 'done', pickups: [{ placeId: 'kp', item: 'belt', done: true }], notionPageId: 'pr', notionRow: row('Asterion Steel', 'Kestrel Press belt', COL) });
  q = N.merge(S0, { seq: 30, first: true, ready: true, rows: [{ pageId: 'pr', customer: 'Asterion Steel', supplier: 'Kestrel Press belt', status: SEND }] }, MC({ jobs: [DJ] }));
  ok(q.state.cards.length === 1 && q.state.cards[0].fromDone, 'decision 10: a later full list reaches a finished collection too');
  q = N.merge(N.emptyState(), { seq: 30, first: true, ready: true, rows: [{ pageId: 'pr', customer: 'Asterion Steel', supplier: 'Kestrel Press belt', status: SEND }] }, MC({ jobs: [DJ] }));
  ok(q.state.cards.length === 0, '... the very first list stays quiet (decision 3)');
  const fc = card('changed', row('Asterion Steel', 'Kestrel Press belt', SEND), { jobId: 'jD', fromDone: true });
  const typedS = job('jTy', { pickups: [{ placeId: 'office', item: 'belt' }], deliveryPlaceId: 'as' });
  a = O(fc, { jobs: [DJ, typedS], itemAt: () => 'office' });
  ok(a.op === 'link' && a.jobId === 'jTy' && a.same, 'a delivery he typed already is offered as "Same as your job"');
  a = O(Object.assign({}, fc, { pick: { same: false } }), { jobs: [DJ, typedS], itemAt: () => 'office' }); ok(a.op === 'add', '... struck out: a new job');
  a = O(fc, { jobs: [DJ], itemAt: () => 'office', looseOf: () => 'loose_jD' });
  ok(a.job.pickups[0].placeId === 'office' && a.job.looseId === 'loose_jD', 'Office picked while the item is still in the With you bar: the item rides on the new job');
  a = O(card('changed', row('Asterion Steel', 'IN OFFICE belt', SEND), { jobId: 'jD', fromDone: true }), { jobs: [DJ], itemAt: () => null });
  ok(a.asks.at.pre === 'office' && !a.missing.length, 'nothing known, but the office typed IN OFFICE: Office preselected');
  a = O(fc, { jobs: [Object.assign({}, DJ, { status: 'pending' })], itemAt: () => 'office' }); ok(a.op === 'none', 'the job was un-done before Accept: Accept only clears');
  const noOffice = Object.assign({}, P); delete noOffice.office;
  a = N.outcome(Object.assign({}, fc, { pick: { at: 'office' } }), ctx({ places: noOffice, jobs: [DJ], itemAt: () => null })); ok(a.missing.indexOf('at') >= 0, 'Office picked with no office place saved: Accept stays greyed');
  // lineOf (a): an unpark is always said; an item-only edit says nothing about status
  const pkd = job('jP2', { pickups: [{ placeId: 'kp', item: 'belt', done: false }], deliveryPlaceId: 'as', status: 'parked', notionPageId: 'pg', notionRow: row('Asterion Steel', 'Kestrel Press belt', COLT) });
  c = card('changed', row('Asterion Steel', 'Gale Spring Works belt', CS), { jobId: 'jP2' });
  l = N.lineOf(c, O(c, { jobs: [pkd] }), nm);
  ok(/· now: Me: collect then send$/.test(l.route) && /^was: /.test(l.was), 'route moves AND unparks: "was:" and " · now:" both shown', l);
  const itm = job('jI', { pickups: [{ placeId: 'kp', item: 'belt', done: false }], deliveryPlaceId: 'as', notionPageId: 'pg', notionRow: row('Asterion Steel', 'Kestrel Press belt') });
  c = card('changed', row('Asterion Steel', 'Kestrel Press belt 3m'), { jobId: 'jI' });
  l = N.lineOf(c, O(c, { jobs: [itm] }), nm); ok(!/now:/.test(l.route) && !l.was && l.line2 === 'belt 3m', 'an item-only edit: no " · now:"', l);
}

// ---------- records, address, status line ----------
c = card('new', row('Asterion Steel', 'Ribbon', SEND), { pick: { at: 'with' } });
let rec = N.record(N.emptyState(), N.recordOf(c, O(c), 'accept', 0, { jobId: 'j' }));
ok(rec.records.length === 1 && rec.records[0].action === 'accept' && rec.records[0].guess.op === 'add' && rec.records[0].pick.at === 'with', 'a record of the guess and the pick');
ok(N.cleanAddress('relay.example.workers.dev') === 'https://relay.example.workers.dev' && N.cleanAddress('http://Relay.Example.dev/status?x=1') === 'https://relay.example.dev'
  && N.cleanAddress('https://relay.example.dev/') === 'https://relay.example.dev' && N.cleanAddress('not an address') === '' && N.cleanAddress('') === '', 'minor (b): the address is cleaned');
ok(N.statusLine({}, null) === 'Notion: not set up' && N.statusLine({ relayAddress: 'a', relayKey: 'b' }, { lastOk: 1 }) === 'Notion: connected' && N.statusLine({ relayAddress: 'a', relayKey: 'b' }, { lastOk: 1, lastErr: 'net' }) === "Notion: can't reach the relay"
  && N.statusLine({ relayAddress: 'a', relayKey: 'b' }, { lastOk: 1, lastErr: 'setup' }) === 'Notion: not set up', 'status line');

(async () => {
  ok((await N.fetchChanges('', 'k', 0)).why === 'setup' && (await N.fetchChanges('http://x.test', 'k', 0)).why === 'setup', 'no address or no https: not asked');
  const saved = global.fetch; let seen = null;
  global.fetch = async (u, o) => { seen = { u, o }; return { status: 200, ok: true, json: async () => ({ seq: 3 }) }; };
  const f = await N.fetchChanges('https://relay.test/', 'key-1', 2);
  ok(f.ok && f.answer.seq === 3 && seen.u === 'https://relay.test/phone/changes?since=2' && seen.o.headers.authorization === 'Bearer key-1', 'asks the relay with the key', seen);
  global.fetch = async () => ({ status: 401, ok: false }); ok((await N.fetchChanges('https://relay.test', 'k', 0)).why === 'key', 'wrong key');
  global.fetch = async () => { throw new TypeError('x'); }; ok((await N.fetchChanges('https://relay.test', 'k', 0)).why === 'net', 'offline');
  // road note 100 (17 Dec): the item only (names here are made up)
  const IO = N.itemOnly;
  ok(IO('Kappa Gears Malaysia 1 unit Motor', '') === '1 unit Motor', 'item only: from the quantity (unit)');
  ok(IO('Delta Hardware Ms Ann 1 pc Stand Fan 26\u201d', '') === '1 pc Stand Fan 26\u201d', 'item only: supplier and contact dropped');
  ok(IO('Omega Electrical & Hardware 6 pcs Fan', '') === '6 pcs Fan', 'item only: pcs');
  ok(IO('Number 7 Rubber suctions, sheet blade', 'Number 7 Works') === 'Rubber suctions, sheet blade', 'item only: the delivery name at the start (two words)');
  ok(IO('Zeta compressor', 'Zeta Industries') === 'Zeta compressor', 'item only: one word of the delivery name stays');
  ok(IO('PVC Hose Grey 5M ID63mm', '') === 'PVC Hose Grey 5M ID63mm', 'item only: a length is not a quantity');
  ok(IO('Valve Body 2 pcs', '') === 'Valve Body 2 pcs', 'item only: a quantity with nothing after it keeps the text');
  ok(IO('AFTER 8AM Filter Inv100', '') === 'AFTER 8AM Filter Inv100', 'item only: no quantity, no delivery name: as it was');
  ok(N.guessOf(row('Some Customer', 'Unknown Trading 2 sets Bearing'), ctx()).item === '2 sets Bearing', 'item only: guessOf uses it');
  // cold reviews 17 Dec: the item before the quantity is kept; timing words kept; an older job still takes the office's edit
  ok(IO('Valve Body DNC-50 1 pc Inv100', '') === 'Valve Body DNC-50 1 pc Inv100', 'item only: item then quantity then invoice: kept');
  ok(IO('Motor 1 unit urgent', '') === 'Motor 1 unit urgent', 'item only: no company word before the quantity: kept');
  ok(IO('Gasket 2pcs + Seal 1pc', '') === 'Gasket 2pcs + Seal 1pc', 'item only: two quantities (a list): kept');
  ok(IO('AFTER 8AM Sigma Filtration Sdn Bhd 2 pcs Filter', '') === 'AFTER 8AM 2 pcs Filter', 'item only: the timing words stay');
  ok(IO('URGENT Delta Trading 1 pc Relay', '') === 'URGENT 1 pc Relay', 'item only: URGENT stays');
  ok(IO('Delta Hardware 1 pc, Stand Fan', '') === '1 pc, Stand Fan', 'item only: a comma after the unit');
  // cold review 17 Dec: a brand with a company word, then the item, then the quantity: kept
  ok(IO('Kappa Electric servo motor 1 unit urgent', '') === 'Kappa Electric servo motor 1 unit urgent', 'item only: brand + item before the quantity: kept');
  ok(IO('Zeta Malaysia relay 1 pc spare', '') === 'Zeta Malaysia relay 1 pc spare', 'item only: "Malaysia" not right before the quantity: kept');
  ok(IO('Delta Hardware Sdn Bhd 1 pc Stand Fan', '') === '1 pc Stand Fan', 'item only: company words right before the quantity: cut');
  {
    const r0 = row('Some Customer', 'Delta Hardware Sdn Bhd 1 pc Stan Fan 26', CS), r1 = row('Some Customer', 'Delta Hardware Sdn Bhd 1 pc Stand Fan 26', CS);
    const old = job('jOld', { pickups: [{ placeId: null, item: 'Delta Hardware Sdn Bhd 1 pc Stan Fan 26', done: false }], notionPageId: 'pg', notionRow: r0 });
    const ch = N.changeOf(old, r1, ctx(), {});
    ok(!ch.noEffect && ch.job.pickups[0].item === '1 pc Stand Fan 26', 'changeOf: a job accepted before the rule still takes the office\'s item edit', ch.job.pickups[0]);
  }
  global.fetch = saved;
  console.log('notion.test: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();

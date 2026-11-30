'use strict';
// Block F Part 2: one learned sample per pair + bucket per departure DATE (traveltimes.js addSample / remember).
// The worked case: pair X-Y bucket 09:00, stored [a..e] from 24-28 Nov; PLAN 30 Nov; PLAN again 30 Nov (replaced); a preview made
// 30 Nov 22:40 for 1 Dec 09:00 (date 1 Dec, appended); the morning PLAN 1 Dec 09:05 (same bucket, replaces the preview's sample).
// Older samples without a date are kept and pushed out oldest-first. Run: node test/learnedday.test.js
const TT = require('../traveltimes.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const MYT = (mo, d, h, m) => Date.UTC(2026, mo - 1, d, h - 8, m || 0);
const X = { key: 'X', pid: 'X' }, Y = { key: 'Y', pid: 'Y' };
const ans = (s) => ({ seconds: s + 60, metres: 10000, typicalSeconds: s });
const key = TT.memKey('X', 'Y', 'am');
const list = (mem) => (mem.pairs[key] || []).map((x) => x.s);
const dates = (mem) => (mem.pairs[key] || []).map((x) => x.d || null);

// stored a..e (24..28 Nov, 09:00) through the same path the app uses
const mem = TT.emptyMemory();
[[24, 101], [25, 102], [26, 103], [27, 104], [28, 105]].forEach(([d, s]) => TT.remember(mem, X, Y, MYT(11, d, 9, 0), ans(s), MYT(11, d, 8, 50)));
ok(JSON.stringify(list(mem)) === '[101,102,103,104,105]', 'stored [a, b, c, d, e]', list(mem));
ok(JSON.stringify(dates(mem)) === JSON.stringify(['2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28']), 'each sample carries its departure date (Malaysia)', dates(mem));
ok(TT.bucketOf(MYT(11, 30, 9, 0)) === 'am' && TT.bucketOf(MYT(12, 1, 9, 5)) === 'am', 'the 09:00 and 09:05 departures are the same bucket');

// step 1: PLAN on 30 Nov -> [b, c, d, e, s30]
TT.remember(mem, X, Y, MYT(11, 30, 9, 0), ans(130), MYT(11, 30, 8, 55));
ok(JSON.stringify(list(mem)) === '[102,103,104,105,130]', 'step 1: PLAN 30 Nov -> [b, c, d, e, s30]', list(mem));

// step 2: a second PLAN on 30 Nov -> [b, c, d, e, s30'] (replaced, not appended)
TT.remember(mem, X, Y, MYT(11, 30, 9, 20), ans(131), MYT(11, 30, 9, 15));
ok(JSON.stringify(list(mem)) === '[102,103,104,105,131]', "step 2: PLAN again 30 Nov -> [b, c, d, e, s30'] (replaced)", list(mem));
ok(dates(mem).filter((d) => d === '2026-11-30').length === 1, 'step 2: one sample for 30 Nov');

// step 3: the preview made 30 Nov 22:40 for 1 Dec 09:00 -> its date is 1 Dec -> [c, d, e, s30', p1]
TT.remember(mem, X, Y, MYT(12, 1, 9, 0), ans(140), MYT(11, 30, 22, 40));
ok(JSON.stringify(list(mem)) === '[103,104,105,131,140]', "step 3: preview for 1 Dec 09:00 -> [c, d, e, s30', p1]", list(mem));
ok(dates(mem)[4] === '2026-12-01', 'step 3: the preview sample is dated 1 Dec (its departure), not 30 Nov (when it was made)', dates(mem));

// step 4: the morning PLAN on 1 Dec at 09:05 -> [c, d, e, s30', m1] (p1 replaced)
TT.remember(mem, X, Y, MYT(12, 1, 9, 5), ans(142), MYT(12, 1, 9, 5));
ok(JSON.stringify(list(mem)) === '[103,104,105,131,142]', "step 4: morning PLAN 1 Dec 09:05 -> [c, d, e, s30', m1] (p1 replaced)", list(mem));
ok(TT.learned(mem, 'X', 'Y', 'am').s === 105, 'the median rule is unchanged (median of the five)', TT.learned(mem, 'X', 'Y', 'am'));

// older samples without a date: kept, pushed out oldest-first, never matched as "the same date"
const old = TT.normaliseMemory({ pairs: { [key]: [{ s: 1, m: 1, at: 1 }, { s: 2, m: 2, at: 2 }, { s: 3, m: 3, at: 3 }, { s: 4, m: 4, at: 4 }, { s: 5, m: 5, at: 5 }] } });
ok(dates(old).every((d) => d === null), 'stored samples from before this build have no date (no migration)');
TT.remember(old, X, Y, MYT(11, 30, 9, 0), ans(130), MYT(11, 30, 9, 0));
TT.remember(old, X, Y, MYT(11, 30, 9, 20), ans(133), MYT(11, 30, 9, 20));
ok(JSON.stringify(list(old)) === '[2,3,4,5,133]', 'an undated sample is pushed out oldest-first; the same date still replaces', list(old));
const round = TT.normaliseMemory(JSON.parse(JSON.stringify(mem)));
ok(JSON.stringify(dates(round)) === JSON.stringify(dates(mem)), 'Export / Import keeps the dates', dates(round));
// another date in the same pair appends as before
TT.remember(mem, X, Y, MYT(12, 2, 9, 0), ans(150), MYT(12, 2, 9, 0));
ok(JSON.stringify(list(mem)) === '[104,105,131,142,150]', 'a different date appends (last 5 kept)', list(mem));

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

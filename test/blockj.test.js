'use strict';
// Block J (scan.js, pure part): expandQuad - the page finder's corners pushed outward by a share of the page's mean width, clamped
// to the image (the frame may show a sliver of background, never cuts print).
// Run: node test/blockj.test.js
const Scan = require('../scan.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const P = (x, y) => ({ x, y });
const r3 = (v) => Math.round(v * 1000) / 1000;
const same = (got, want) => got.length === want.length && got.every((p, i) => r3(p.x) === want[i][0] && r3(p.y) === want[i][1]);
const show = (q) => q.map((p) => [r3(p.x), r3(p.y)]);

console.log('expandQuad');
ok(typeof Scan.expandQuad === 'function', 'expandQuad is exported');
const a = Scan.expandQuad([P(100, 100), P(500, 100), P(500, 700), P(100, 700)], 0.01, 640, 800);
ok(same(a, [[97.781, 96.672], [502.219, 96.672], [502.219, 703.328], [97.781, 703.328]]),
  'example 1 (640 x 800): centre (300, 400), mean width 400, push 4 -> (97.781, 96.672) (502.219, 96.672) (502.219, 703.328) (97.781, 703.328)', show(a));
const b = Scan.expandQuad([P(1, 2), P(401, 2), P(401, 602), P(1, 602)], 0.01, 480, 640);
ok(same(b, [[0, 0], [403.219, 0], [403.219, 605.328], [0, 605.328]]), 'example 2 (480 x 640): push 4, clamped -> (0, 0) (403.219, 0) (403.219, 605.328) (0, 605.328)', show(b));
const inQ = [P(10, 20), P(10, 20), P(10, 20), P(10, 20)];
const c = Scan.expandQuad(inQ, 0.01, 640, 480);
ok(same(c, [[10, 20], [10, 20], [10, 20], [10, 20]]) && c !== inQ && c.every((p, i) => p !== inQ[i]), 'a degenerate quad (all four corners equal) comes back unchanged, as new points', show(c));
ok(same(Scan.expandQuad([P(0, 0), P(639, 0), P(639, 479), P(0, 479)], 0.01, 640, 480), [[0, 0], [639, 0], [639, 479], [0, 479]]), 'a full-frame quad stays inside [0, w - 1] x [0, h - 1]');
let threw = false, d = null;
try { d = Scan.expandQuad(null, 0.01, 640, 480); Scan.expandQuad([P(1, 1)], 0.01, 640, 480); Scan.expandQuad([P(NaN, 1), P(2, 2), P(3, 3), P(4, 4)], 0.01, 640, 480); } catch (e) { threw = true; }
ok(!threw && d === null, 'never throws (null / short / NaN input)');
const inp = [P(100, 100), P(500, 100), P(500, 700), P(100, 700)];
Scan.expandQuad(inp, 0.01, 640, 800);
ok(inp[0].x === 100 && inp[0].y === 100, 'the input quad is not changed');

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

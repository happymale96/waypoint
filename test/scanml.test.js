'use strict';
// Block B (scan.js, pure parts): refineQuad (the page finder's corners moved onto the real edges) and pickCorners (model, classical
// or inset). Synthetic 640 x 480 images: table 40, page 225 (anti-aliased, 4 x 4 samples per pixel).
// Run: node test/scanml.test.js
const Scan = require('../scan.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const W = 640, H = 480;
const P = (x, y) => ({ x, y });
const QUAD = [P(120, 60), P(520, 80), P(540, 420), P(100, 400)];
const ROUGH = [P(127, 54), P(514, 87), P(547, 426), P(93, 394)]; // QUAD moved by (+7,-6) (-6,+7) (+7,+6) (-7,-6)
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const r2 = (v) => Math.round(v * 100) / 100;

function inside(q, x, y) { // convex, clockwise on screen
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4];
    if ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) < 0) return false;
  }
  return true;
}
// background `bg` everywhere, then an optional rectangle `strip` {x0, y0, x1, y1, v}, then the page (value `page`, coverage-weighted)
function synth(page, bg, strip) {
  const g = new Uint8ClampedArray(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let back = bg;
      if (strip && x >= strip.x0 && x < strip.x1 && y >= strip.y0 && y < strip.y1) back = strip.v;
      let n = 0;
      for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) if (inside(QUAD, x + (sx + 0.5) / 4, y + (sy + 0.5) / 4)) n++;
      g[y * W + x] = Math.round(back + (page - back) * n / 16);
    }
  }
  return g;
}

console.log('T1 a rough quad (about 9 px off at each corner) is moved onto the edges');
{
  const img = synth(225, 40);
  const r = Scan.refineQuad(img, W, H, ROUGH);
  const e = r.map((p, i) => dist(p, QUAD[i]));
  ok(e.every((x) => x <= 1.5), 'every corner within 1.5 px of the drawn page (tl, tr, br, bl: ' + e.map(r2).join(', ') + ')', r);
}

console.log('T2 the BAOHONG case: a bright floor strip (215) under the bottom-right corner');
{
  const img = synth(225, 40, { x0: 500, y0: 380, x1: 640, y1: 480, v: 215 });
  const old = Scan.detectPage(img, W, H);
  const dOld = old ? dist(old[2], QUAD[2]) : Infinity;
  ok(dOld >= 25, 'today\'s detectPage puts the bottom-right corner 25 px or more from (540, 420) (the fault: ' + (old ? r2(dOld) + ' px, at ' + r2(old[2].x) + ', ' + r2(old[2].y) : 'none found') + ')', old);
  const r = Scan.refineQuad(img, W, H, ROUGH);
  const e = r.map((p, i) => dist(p, QUAD[i]));
  ok(e[2] <= 3, 'refineQuad: bottom-right within 3 px of (540, 420) (' + r2(e[2]) + ' px)', r);
  ok(e[0] <= 1.5 && e[1] <= 1.5 && e[3] <= 1.5, 'refineQuad: the other three within 1.5 px (' + [e[0], e[1], e[3]].map(r2).join(', ') + ')', r);
}

console.log('T3 no usable edge: a page 225 on a table 218');
{
  const img = synth(225, 218);
  const r = Scan.refineQuad(img, W, H, ROUGH);
  ok(r.length === 4 && r.every((p, i) => p.x === ROUGH[i].x && p.y === ROUGH[i].y), 'refineQuad returns the input quad', r);
}

console.log('T4 pickCorners (frame 4000 x 3000, area 12,000,000)');
{
  const FW = 4000, FH = 3000;
  const rect = (x0, y0, x1, y1) => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
  const area55 = rect(500, 400, 3500, 2600); // 3000 x 2200 = 6,600,000 = 55%
  const area9 = rect(1400, 1100, 2600, 2000); // 1200 x 900 = 1,080,000 = 9%
  const bowtie = [P(500, 400), P(3500, 2600), P(3500, 400), P(500, 2600)]; // crossed: not convex
  const classical = [P(600, 450), P(3400, 500), P(3450, 2550), P(550, 2500)];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const inset = Scan.insetCorners(FW, FH);
  let r = Scan.pickCorners({ corners: area55, score: 0.91 }, classical, FW, FH);
  ok(r.source === 'ml' && same(r.corners, area55), '1. ml score 0.91, convex, area 55% -> ml corners, source "ml"', r);
  r = Scan.pickCorners({ corners: area55, score: 0.42 }, classical, FW, FH);
  ok(r.source === 'classical' && same(r.corners, classical), '2. ml score 0.42, classical found -> classical, source "classical"', r);
  r = Scan.pickCorners({ corners: area9, score: 0.80 }, classical, FW, FH);
  const r3b = Scan.pickCorners({ corners: area9, score: 0.80 }, null, FW, FH);
  ok(r.source === 'classical' && same(r.corners, classical) && r3b.source === 'inset' && same(r3b.corners, inset), '3. ml score 0.80, area 9% (under 15%) -> classical if found, else inset', [r, r3b]);
  r = Scan.pickCorners({ corners: bowtie, score: 0.80 }, classical, FW, FH);
  const r4b = Scan.pickCorners({ corners: bowtie, score: 0.80 }, null, FW, FH);
  ok(r.source === 'classical' && same(r.corners, classical) && r4b.source === 'inset' && same(r4b.corners, inset), '4. ml score 0.80, not convex -> classical if found, else inset', [r, r4b]);
  r = Scan.pickCorners(null, null, FW, FH);
  ok(r.source === 'inset' && same(r.corners, inset) && same(inset[0], P(320, 240)), '5. ml null, classical null -> insetCorners (8%), source "inset"', r);
  // the edges of the rule: score exactly 0.5 and area exactly 15% are accepted
  const area15 = rect(0, 0, 2000, 900); // 1,800,000 = 15%
  ok(Scan.pickCorners({ corners: area15, score: 0.5 }, classical, FW, FH).source === 'ml', 'threshold: score >= 0.5 and area >= 15% (both exactly at the limit -> ml)');
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

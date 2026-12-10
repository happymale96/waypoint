#!/usr/bin/env node
// Block Z (item 77, 10 Dec 2026): the in-app camera asks takePhoto() for the camera's own largest size, no cap per kind.
// Why: Chrome on Android (VideoCaptureCamera2.findClosestSizeInArray) takes the listed JPEG size with the smallest
// |width - asked width| + |height - asked height|, and getPhotoCapabilities() reports the largest width and the largest height
// found over that list. Block V's 3000 px cap asked 3000 x 2250, which landed on a square 2992 x 2992 on his S23 Ultra's main lens.
// chromeClosest below copies Chrome's rule, so these checks show which size the phone would really take.
'use strict';
const Camera = require('../camera.js');

let passes = 0, failures = 0;
function ok(cond, msg, extra) {
  if (cond) { passes++; console.log('  ok   ' + msg); }
  else { failures++; console.log('  FAIL ' + msg + (extra !== undefined ? ' ' + JSON.stringify(extra) : '')); }
}
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), msg, { got: a, want: b });

// Chrome's rule: the first listed size with the smallest |w - width| + |h - height| (a dimension asked as 0 or less is ignored)
function chromeClosest(list, width, height) {
  let best = null, min = Infinity;
  list.forEach(([w, h]) => {
    const d = (width > 0 ? Math.abs(w - width) : 0) + (height > 0 ? Math.abs(h - height) : 0);
    if (d < min) { min = d; best = [w, h]; }
  });
  return best;
}
// what getPhotoCapabilities() reports for a size list: min / max over all widths and over all heights, step 1
function capsOf(list) {
  const ws = list.map((s) => s[0]), hs = list.map((s) => s[1]);
  return { imageWidth: { min: Math.min(...ws), max: Math.max(...ws), step: 1 }, imageHeight: { min: Math.min(...hs), max: Math.max(...hs), step: 1 } };
}
const take = (list, kind) => { const s = Camera.photoSize(capsOf(list), Camera.stillMaxFor(kind)); return chromeClosest(list, s.imageWidth, s.imageHeight); };

// a list like his main lens: 4:3 full size, a square size near 3000, 16:9 and smaller sizes
const MAIN = [[4000, 3000], [4000, 2252], [2992, 2992], [3840, 2160], [2400, 1080], [1920, 1440], [1920, 1080], [1440, 1080], [1280, 960], [640, 480]];

console.log('Z1 the fault as it was (block V: DO asked 3000 x 2250, item 2000 x 1500)');
eq(chromeClosest(MAIN, 3000, 2250), [2992, 2992], 'DO at 3000 x 2250 lands on the square 2992 x 2992 (750 away; 4000 x 3000 is 1,750 away)');
eq(chromeClosest(MAIN, 2000, 1500), [1920, 1440], 'item at 2000 x 1500 lands on 1920 x 1440 on this list (4:3, by luck of the list)');

console.log('Z2 block Z: both kinds ask the largest size');
eq(Camera.photoSize(capsOf(MAIN), Camera.stillMaxFor('do')), { imageWidth: 4000, imageHeight: 3000 }, 'DO asks 4000 x 3000');
eq(Camera.photoSize(capsOf(MAIN), Camera.stillMaxFor('item')), { imageWidth: 4000, imageHeight: 3000 }, 'item asks 4000 x 3000');
eq(take(MAIN, 'do'), [4000, 3000], 'DO: Chrome takes 4000 x 3000 (an exact match)');
eq(take(MAIN, 'item'), [4000, 3000], 'item: Chrome takes 4000 x 3000');

console.log('Z3 lists where the largest width and the largest height come from different sizes');
const SQ = [[4000, 3000], [3472, 3472], [1920, 1080]];
eq(take(SQ, 'do'), [4000, 3000], 'a 3472 x 3472 square beside 4000 x 3000: asked 4000 x 3472, Chrome takes 4000 x 3000 (472 away vs 528)');
const WIDE = [[4080, 3060], [4080, 2296], [3060, 3060], [2040, 1530]];
eq(take(WIDE, 'item'), [4080, 3060], 'a 4080 x 3060 lens with a 3060 square: the full 4:3 size');

console.log('Z4 unchanged around it');
ok(Camera.photoSize({}) === null, 'no size in the capabilities: null (takePhoto() asked with no size)');
ok(Camera.useFrame({ w: 4000, h: 3000 }, { w: 1920, h: 1440 }) === false, 'a 4000 x 3000 still beats a 1920 x 1440 frame');

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

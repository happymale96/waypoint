'use strict';
// Block Y (10 Dec 2026): item 70 again. His S23 Ultra (Chrome and the app's web view) names its cameras "camera <id>, facing back",
// not "camera2 <id>", so block X's "camera2 0" match never fired and the order rule put DO on the wide lens. isMainLabel now takes
// "camera 0" and "camera2 0". The device list below is the one his phone showed on 10 Dec 01:45, in its order.
// Run: TZ=Asia/Kuala_Lumpur node test/blocky.test.js
const Camera = require('../camera.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, { got: a, want: b });
const id = (d) => (d ? d.deviceId : null);
const cam = (deviceId, label) => ({ kind: 'videoinput', deviceId, label, groupId: '' });

console.log('Part A: his S23 Ultra list (10 Dec 01:45)');
const S23 = [cam('f1', 'camera 1, facing front'), cam('f3', 'camera 3, facing front'), cam('b2', 'camera 2, facing back'), cam('b0', 'camera 0, facing back')];
eq(id(Camera.lensFor(S23, 'do')), 'b0', 'A1 DO / invoice opens on "camera 0" (1x), though it is listed last');
eq(id(Camera.lensFor(S23, 'item')), 'b2', 'A2 item opens on "camera 2" (0.6x wide)');
eq(Camera.backDevices(S23).map(id), ['b2', 'b0'], 'A3 two back lenses: Switch lens toggles between them');
eq(id(Camera.nextBackDevice(S23, 'b0')), 'b2', 'A4 Switch lens from 1x goes to wide');
eq(id(Camera.nextBackDevice(S23, 'b2')), 'b0', 'A5 Switch lens from wide goes back to 1x');

console.log('Part B: the label match');
eq(['camera 0, facing back', 'camera2 0, facing back', 'Camera 0, Facing Back'].map(Camera.isMainLabel), [true, true, true], 'B1 "camera 0" and "camera2 0" match, any case');
eq(['camera 10, facing back', 'camera 02, facing back', 'camera2 10, facing back', 'camera 1, facing front', 'camera 2, facing back', '', null].map(Camera.isMainLabel), [false, false, false, false, false, false, false], 'B2 other ids and empty labels never match');
const front0 = [cam('f0', 'camera 0, facing front'), cam('b1', 'camera 1, facing back'), cam('b2', 'camera 2, facing back')];
eq([id(Camera.lensFor(front0, 'do')), id(Camera.lensFor(front0, 'item'))], ['b1', 'b2'], 'B3 "camera 0" facing FRONT is never used; the order rule decides');
const old = [cam('w', 'camera2 2, facing back'), cam('m', 'camera2 0, facing back')];
eq([id(Camera.lensFor(old, 'do')), id(Camera.lensFor(old, 'item'))], ['m', 'w'], 'B4 "camera2" labels still work as in block X');
const blank = [cam('a', ''), cam('b', '')];
eq(Camera.lensFor(blank, 'do'), null, 'B5 labels not known yet: no lens picked (the facing-mode chain decides)');

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

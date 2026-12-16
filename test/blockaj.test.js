'use strict';
// Block AJ (road note 92): on the first camera open after the app starts the camera list has no labels, so no lens was picked and the
// phone's default back camera (the 0.6x wide lens) opened for a DO photo. Camera.lensFix decides the one move once labels are known;
// camera.js open() makes it before the preview shows. Pure checks + source checks (the flow itself: tools/smoke-blockaj.js).
// Run: node test/blockaj.test.js
const fs = require('fs');
const path = require('path');
const Camera = require('../camera.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const id = (d) => (d ? d.deviceId : null);
// his phone's list as recorded on 16 Dec (block AH's lens record), with made-up ids
const LIST = [
  { kind: 'videoinput', deviceId: 'f1', label: 'camera 1, facing front' },
  { kind: 'videoinput', deviceId: 'f3', label: 'camera 3, facing front' },
  { kind: 'videoinput', deviceId: 'w2', label: 'camera 2, facing back' },
  { kind: 'videoinput', deviceId: 'm0', label: 'camera 0, facing back' },
];
const BLANK = [{ kind: 'videoinput', deviceId: '', label: '' }]; // what devs0 held at 9:57 on 16 Dec

console.log('lensFix');
ok(id(Camera.lensFix(LIST, 'do', 'w2', 'camera 2, facing back')) === 'm0', 'DO opened on the wide lens (16 Dec 9:57): move to camera 0');
ok(id(Camera.lensFix(LIST, 'do', null, 'camera 2, facing back')) === 'm0', 'no device id from the track: the label decides');
ok(id(Camera.lensFix(LIST, 'do', 'w2', null)) === 'm0', 'no label from the track: the id decides');
ok(Camera.lensFix(LIST, 'do', 'm0', 'camera 0, facing back') === null, 'DO already on camera 0: no move');
ok(Camera.lensFix(LIST, 'do', 'other-id', 'camera 0, facing back') === null, 'ids differ but the label is camera 0: no move');
ok(Camera.lensFix(LIST, 'item', 'w2', 'camera 2, facing back') === null, 'item on the wide lens: already its lens, no move');
ok(id(Camera.lensFix(LIST, 'item', 'm0', 'camera 0, facing back')) === 'w2', 'item opened on camera 0: move to the wide lens');
ok(Camera.lensFix(BLANK, 'do', 'w2', 'camera 2, facing back') === null, 'labels still empty after the stream: no move (nothing known)');
ok(Camera.lensFix([], 'do', 'w2', 'x') === null, 'empty list: no move');
ok(Camera.lensFix(LIST, 'do', null, null) === null, 'nothing known about the running camera: no move');
{
  const one = [LIST[0], LIST[3]];
  ok(Camera.lensFix(one, 'do', 'm0', 'camera 0, facing back') === null && Camera.lensFix(one, 'item', 'm0', 'camera 0, facing back') === null, 'one back camera: never a move');
  const other = [{ kind: 'videoinput', deviceId: 'a', label: 'Back Camera' }, { kind: 'videoinput', deviceId: 'b', label: 'Back Ultra Wide Camera' }];
  ok(id(Camera.lensFix(other, 'do', 'b', 'Back Ultra Wide Camera')) === 'a', 'another phone (no "camera 0" label): the order rule decides, as lensFor');
}

console.log('camera.js open(): the move');
{
  const cam = fs.readFileSync(path.join(__dirname, '..', 'camera.js'), 'utf8');
  ok(/if \(!preferId && !want && !st\.opened && !st\.swap\)/.test(cam), 'only when no lens was picked, not for Switch lens or a return to the app, once per view');
  ok(cam.indexOf('const fix = lensFix(') > 0 && cam.indexOf('const fix = lensFix(') < cam.indexOf('video.srcObject = r.stream'), 'decided before the preview is shown');
  ok(/stopStream\(r\.stream\);\s*\n\s*r = await acquire\(md, fix\.deviceId\);/.test(cam), 'the first stream stops before the kind\'s lens is asked for (Samsung allows one stream)');
  ok(/dA = md\.enumerateDevices[^\n]*\n\s*if \(st\.closed \|\| cur !== st\) \{ stopStream\(r\.stream\); return; \}/.test(cam), 'closed while the list is read: the first stream is stopped, nothing attached');
  ok(/swap: st\.swap \|\| null/.test(cam) && /st\.swap\.step = r\.step; st\.swap\.ms =/.test(cam), 'the move is noted in the lens record (from, to, step, ms)');
  ok(/shutter = el\('button', \{[^}]*disabled: true \}\)/.test(cam), 'the shutter starts disabled and is first enabled by paint() after the move');
}
console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

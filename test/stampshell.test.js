'use strict';
// The build stamp covers exactly what the worker precaches: tools/stamp-sw.js reads sw.js's SHELL array (plus sw.js itself).
// Run: node test/stampshell.test.js
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { SHELL: STAMPED } = require('../tools/stamp-sw.js');

let failures = 0, passes = 0;
function ok(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}

const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const m = sw.match(/const SHELL = \[([^\]]*)\]/);
ok(!!m, 'sw.js has a SHELL array');
const shell = m ? m[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean) : [];
const files = shell.map((f) => (f === './' ? 'index.html' : f));
const missing = files.filter((f) => !fs.existsSync(path.join(ROOT, f)));
ok(shell.length > 10 && missing.length === 0, 'every file in sw.js\'s SHELL exists (' + shell.length + ' entries)', missing);
const notStamped = files.filter((f) => STAMPED.indexOf(f) < 0);
ok(notStamped.length === 0, 'every file in sw.js\'s SHELL is in the stamp\'s set', notStamped);
ok(STAMPED.indexOf('sw.js') >= 0, 'sw.js itself is in the stamp\'s set');
ok(['jobedit.js', 'wakelock.js', 'proof.js', 'camera.js', 'scan.js'].every((f) => STAMPED.indexOf(f) >= 0), 'jobedit.js, wakelock.js, proof.js, camera.js, scan.js are stamped');
ok(STAMPED.every((f) => f === 'sw.js' || files.indexOf(f) >= 0), 'the stamp hashes nothing the worker does not precache (besides sw.js)', STAMPED.filter((f) => f !== 'sw.js' && files.indexOf(f) < 0));
ok(!STAMPED.some((f) => /vendor\//.test(f)), 'the page finder (vendor/scan) is not in the stamp (its own cache, not the shell)');

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);

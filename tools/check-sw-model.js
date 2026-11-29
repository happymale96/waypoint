#!/usr/bin/env node
/* Static check of sw.js for the scanner's page finder (the smokes delete navigator.serviceWorker, so the worker is checked here):
 *   - MODEL_CACHE exists ('waypoint-scanmodel-1');
 *   - activate keeps it (its delete filter excludes MODEL_CACHE);
 *   - the /vendor/scan/ rule (cache-first from MODEL_CACHE) comes before the CODE rule in the fetch handler;
 *   - none of the five vendor/scan files is in SHELL (they are not re-downloaded with every release).
 *   node tools/check-sw-model.js     exit 1 on failure
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const FIVE = ['scanic-mlDetector.js', 'scanic-ort.wasm.min.js', 'doccornernet_lean.ort', 'ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs'];

let fails = 0, passes = 0;
function check(cond, name, extra) {
  if (cond) { passes++; console.log('  ok   ' + name); } else { fails++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}

const mc = sw.match(/const MODEL_CACHE = '([^']+)';/);
check(!!mc && mc[1] === 'waypoint-scanmodel-1', 'MODEL_CACHE exists (waypoint-scanmodel-1)', mc && mc[1]);

const act = sw.slice(sw.indexOf("addEventListener('activate'"), sw.indexOf('});', sw.indexOf("addEventListener('activate'")));
check(/caches\.delete/.test(act) && /k !== MODEL_CACHE/.test(act), 'activate keeps MODEL_CACHE (the delete filter excludes it)', act.trim());

const fe = sw.slice(sw.indexOf("addEventListener('fetch'"));
const iModel = fe.search(/MODEL_PATH|\/vendor\/scan\//), iCode = fe.indexOf('CODE.test');
check(iModel >= 0 && iCode >= 0 && iModel < iCode, 'the /vendor/scan/ rule comes before the CODE rule in the fetch handler', { iModel, iCode });
const mp = sw.match(/const MODEL_PATH = '([^']+)';/);
check(!!mp && mp[1] === '/vendor/scan/' && /cacheFirst\(e, MODEL_CACHE\)/.test(fe), 'the rule is any path containing /vendor/scan/, cache-first from MODEL_CACHE', mp && mp[1]);

const shell = sw.match(/const SHELL = \[([^\]]*)\]/);
const list = shell ? shell[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean) : [];
check(list.length > 10 && !list.some((f) => FIVE.some((v) => f.indexOf(v) >= 0) || /vendor\//.test(f)), 'none of the five page finder files is in SHELL (' + list.length + ' shell entries)', list.filter((f) => /vendor|scanic|ort/.test(f)));
check(FIVE.every((f) => fs.existsSync(path.join(ROOT, 'vendor', 'scan', f))), 'the five files are in vendor/scan/');

console.log('\n' + passes + ' passed, ' + fails + ' failed');
process.exit(fails ? 1 : 0);

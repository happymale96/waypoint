#!/usr/bin/env node
/* The update list for the native app: update.json at the repo root, served by GitHub Pages next to the app's files.
 * The native app (native.js) reads it at every open and hands its `files` to the updater plugin as a per-file manifest, so only the
 * files whose sha256 it does not already hold are fetched.
 *
 *   node tools/make-update.js              write update.json from the git INDEX (run after `git add -A`, then `git add update.json`)
 *   node tools/make-update.js --check      exit 1 unless update.json matches the index (version and every file)
 *   node tools/make-update.js --www <dir>  copy the same files, byte for byte from the index, into <dir> (emptied first):
 *                                          the bundle packed inside the APK, identical to what Pages serves
 *
 * The app's files = `git ls-files` minus test/, tools/, native/, README.md, .gitignore and update.json itself.
 * Every byte is read from the index (`git show :<file>`), never from the working tree: the hash is of what Pages will serve, whatever
 * line endings the working tree has. version = the build stamp in sw.js (const BUILD = '<stamp>').
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SITE = 'https://happymale96.github.io/waypoint/';
const OUT = path.join(ROOT, 'update.json');
const SKIP = (f) => /^(test|tools|native)\//.test(f) || f === 'README.md' || f === '.gitignore' || f === 'update.json';
const git = (args) => execFileSync('git', args, { cwd: ROOT, maxBuffer: 256 * 1024 * 1024 });
const blob = (f) => git(['show', ':' + f]);

function build() {
  const files = git(['ls-files']).toString('utf8').split('\n').map((s) => s.trim()).filter((f) => f && !SKIP(f)).sort();
  if (files.indexOf('index.html') < 0 || files.indexOf('native.js') < 0) throw new Error('index.html / native.js not in the index');
  const m = blob('sw.js').toString('utf8').match(/const BUILD = '([0-9a-f]{8})';/);
  if (!m) throw new Error('no build stamp in sw.js');
  return { version: m[1], files: files.map((f) => ({ file_name: f, file_hash: crypto.createHash('sha256').update(blob(f)).digest('hex'), download_url: SITE + f.split('/').map(encodeURIComponent).join('/') })) };
}

const args = process.argv.slice(2);
const now = build();
if (args[0] === '--check') {
  let have = null;
  try { have = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch (e) { have = null; }
  const same = !!have && have.version === now.version && JSON.stringify(have.files) === JSON.stringify(now.files);
  console.log(same ? 'update.json ok: build ' + now.version + ', ' + now.files.length + ' files' : 'update.json STALE or missing - run: node tools/make-update.js');
  process.exit(same ? 0 : 1);
}
if (args[0] === '--www') {
  const dir = path.resolve(args[1] || '');
  if (!args[1] || dir === ROOT || !/[\\/]www$/.test(dir)) { console.error('--www needs a folder named www'); process.exit(2); }
  fs.rmSync(dir, { recursive: true, force: true });
  now.files.forEach((f) => { const p = path.join(dir, f.file_name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, blob(f.file_name)); });
  console.log('www: ' + now.files.length + ' files, build ' + now.version + ' -> ' + dir);
  process.exit(0);
}
fs.writeFileSync(OUT, JSON.stringify({ version: now.version, at: new Date().toISOString(), files: now.files }, null, 1) + '\n');
console.log('update.json: build ' + now.version + ', ' + now.files.length + ' files');

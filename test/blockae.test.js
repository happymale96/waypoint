// Block AE: road note 82 (fuel address cleaner), the short URGENT badge and the hidden reason chips. Pure checks.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Fuel = require('../fuel.js');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const C = (a, name, brand) => Fuel.cleanAddress(a, name, brand === undefined ? 'Caltex' : brand);

// --- cleanAddress ---
ok(C('Caltex Taman Segar, Lot 2779, Jalan Cheras, Taman Segar, 56100 Kuala Lumpur, Wilayah Persekutuan Kuala Lumpur, Malaysia', 'Caltex Taman Segar')
  === 'Lot 2779, Jalan Cheras, Taman Segar, 56100 Kuala Lumpur', 'name part, state and Malaysia dropped; Lot kept');
ok(C('2, Jalan Puchong, Taman Desa, 58100 Kuala Lumpur, Federal Territory of Kuala Lumpur, Malaysia', 'Caltex Jalan Puchong')
  === 'Jalan Puchong, Taman Desa, 58100 Kuala Lumpur', 'a bare leading number dropped; English FT name dropped');
ok(C('Caltex, Jalan SS 14/1, Ss 14, 47500 Subang Jaya, Selangor, Malaysia', 'Caltex SS14')
  === 'Jalan SS 14/1, Ss 14, 47500 Subang Jaya', 'a leading part holding the brand dropped; Selangor dropped');
ok(C('Stesen Minyak Caltex Old Klang Road, 12A, Batu 4, Jalan Klang Lama, 58100 Kuala Lumpur, Malaysia', 'Caltex Old Klang Road')
  === 'Batu 4, Jalan Klang Lama, 58100 Kuala Lumpur', 'brand-bearing name part and "12A" dropped');
ok(C('Jalan Cheras, Selangor, Malaysia', 'X') === 'Jalan Cheras, Selangor', 'no postcode part: the state stays (no city named)');
ok(C('Lebuhraya Utara-Selatan, R&R Seremban, 70450 Seremban, Negeri Sembilan, Malaysia', 'Caltex R&R Seremban')
  === 'Lebuhraya Utara-Selatan, R&R Seremban, 70450 Seremban', 'Negeri Sembilan dropped after the city');
ok(C('Caltex Taman Segar', 'Caltex Taman Segar') === 'Caltex Taman Segar', 'a one-part address stays as it is');
ok(C('Malaysia', 'X') === 'Malaysia', 'never empty');
ok(C('', 'X') === '' && C(null, 'X') === '' && C(undefined) === '', 'no address: empty');
ok(C('Jalan A, 43000 Kajang, Selangor Darul Ehsan, Malaysia', 'X') === 'Jalan A, 43000 Kajang', 'long state name dropped');
ok(C('Jalan B, 43000 Kajang, Kampung Sungai Tangkas, Malaysia', 'X') === 'Jalan B, 43000 Kajang, Kampung Sungai Tangkas', 'a non-state part after the city stays');
ok(C('caltex, Jalan C, 50000 Kuala Lumpur', 'Shell', '') === 'caltex, Jalan C, 50000 Kuala Lumpur', 'no brand given: only the name drops');
ok(C('12, 34, Jalan D', 'X') === 'Jalan D', 'two bare numbers in front both dropped');
ok(C('Jalan E 2, 12, 56100 Kuala Lumpur', 'X') === 'Jalan E 2, 12, 56100 Kuala Lumpur', 'a number after the first real part stays');

// --- the badge and the reason chips (source checks; the smokes drive them) ---
const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
ok(/class: 'urgent-label' \+ \(parked \? '' : ' urgent-n'\)/.test(app), 'unparked label carries urgent-n');
ok(app.includes("(parked ? 'URGENT ' : '') + (idx >= 0 ? idx + 1 : '–')"), 'parked keeps "URGENT N", unparked shows only N');
ok(app.includes("'aria-label': 'Urgent ' + (idx >= 0 ? idx + 1 : '') + ', tap to clear'"), 'the aria-label is kept');
ok(/\.urgent-badge button \{ width: 30px; min-height: 36px; height: 36px;/.test(css), 'arrows 30 px wide, 36 tall');
ok(/\.urgent-badge \.urgent-label\.urgent-n \{ padding: 0 2px; \}/.test(css), 'short label padding 0 2px');
ok(/\.proof-reasons\[hidden\] \{ display: none; \}/.test(css), 'the reason chips obey hidden');
ok(app.includes("id: 'fuelAddr' }, ad)") && !app.includes("sel.station.address ? h('div'"), 'fuel address only under the picked row');
console.log('blockae.test.js: ' + n + ' checks passed');

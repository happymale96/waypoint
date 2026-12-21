// Block 7: road notes 110 (fuel address cleaner) and 111 (offices and workshops are not stations) + Caltex's own station list
// and its one-time clean.
// Pure checks. Station names and addresses here are invented, shaped like the real ones.
const assert = require('assert');
const Fuel = require('../fuel.js');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const C = (a, name) => Fuel.cleanAddress(a, name, 'Caltex');

// --- 110: the address cleaner ---
ok(C('Caltex, 1234, Batu 7 1/2, Caltex, 1234, Jalan Contoh, Taman Satu, 58200 Kuala Lumpur, Federal Territory of Kuala Lumpur', 'Caltex Jalan Contoh')
  === 'Batu 7 1/2, Jalan Contoh, Taman Satu, 58200 Kuala Lumpur', 'a repeated "brand, number" pair goes, wherever it sits');
ok(C('K7, 3,5 Mile, Jln Contoh, Taman Dua, 51200 Kuala Lumpur, Wilayah Persekutuan Kuala Lumpur', 'X')
  === 'K7, 3,5 Mile, Jln Contoh, Taman Dua, 51200 Kuala Lumpur', 'a comma between two digits does not split ("3,5 Mile")');
ok(C('Jalan Contoh Utama, Daerah. 47000 Selangor Darul Ehsan, 47000 Bandar Tiga, Selangor', 'X')
  === 'Jalan Contoh Utama, 47000 Bandar Tiga', 'a stray "<place>. NNNNN <state>" part goes');
ok(C('H3HF+8C, Kampung Empat, 45400 Pekan Lima, Selangor', 'X') === 'Kampung Empat, 45400 Pekan Lima', 'a plus code goes');
ok(C('XG2X+C5, Bandar Enam, Shah Alam, Selangor', 'X') === 'Bandar Enam, Shah Alam, Selangor', 'a plus code goes; no postcode, so the state stays');
ok(C('5GR5+G8, 40160 Shah Alam, Selangor', 'X') === '40160 Shah Alam', 'plus code and state go; the city stays');
ok(C('Caltex Presint 9 LOT 444, Jalan, Presint 9, 62000 Putrajaya, Wilayah Persekutuan Putrajaya', 'Caltex Presint 9')
  === 'Presint 9, 62000 Putrajaya', 'a part that is only a road word goes ("Jalan" left bare)');
ok(C('2, Persiaran, Lembah Tujuh, 63000 Cyberjaya, Selangor', 'X') === 'Lembah Tujuh, 63000 Cyberjaya', 'a bare "Persiaran" goes too');
ok(C('SM Caltex, No.2, Jalan Lapan, 43900 Sepang, Selangor', 'X') === 'No.2, Jalan Lapan, 43900 Sepang', 'a part holding the brand goes');
ok(C('Jalan Sembilan, Jalan Sembilan, 43000 Kajang', 'X') === 'Jalan Sembilan, 43000 Kajang', 'a part that repeats an earlier one goes');
ok(C('Caltex, Caltex', 'X') === 'Caltex' && C('H3HF+8C', 'X') === 'H3HF+8C' && C('Jalan', 'X') === 'Jalan', 'never empty: when every part would go, the old rules run (one part stays)');
ok(C('Lot 12, Jalan Sepuluh, 42000 Klang, Selangor, Malaysia', 'X') === 'Lot 12, Jalan Sepuluh, 42000 Klang', 'a plain address as before');
ok(C('Jalan Sebelas 4, 12, 56100 Kuala Lumpur', 'X') === 'Jalan Sebelas 4, 12, 56100 Kuala Lumpur', 'a number after the first real part stays');
ok(C('Lot 48000 (PT 500 USJ 1, Jalan Dua Belas, 47630 Subang Jaya', 'X') === 'Lot 48000 (PT 500 USJ 1, Jalan Dua Belas, 47630 Subang Jaya', 'an odd bracket is left as it is');
ok(C('Lot 5, Jalan Caltex, 71000 Port Contoh, Negeri Sembilan', 'X') === 'Lot 5, Jalan Caltex, 71000 Port Contoh', 'a later part only holding the brand inside stays ("Jalan Caltex")');
ok(Fuel.cleanAddress('Lot 2, Jalan Seashell, 42000 Klang', 'X', 'Shell') === 'Lot 2, Jalan Seashell, 42000 Klang', 'the brand inside a word never drops a later part');
ok(C('Lot 5, Jalan Ipoh 51200 Kuala Lumpur', 'X') === 'Lot 5, Jalan Ipoh 51200 Kuala Lumpur' && C('No 3, Presint 8 62000 Putrajaya', 'X') === 'No 3, Presint 8 62000 Putrajaya', 'a postcode + city inside a part stays (no full stop)');
ok(C('Lot 5, Jalan Besar, Kampung Baru 45000 Selangor', 'X') === 'Lot 5, Jalan Besar, Kampung Baru 45000 Selangor', 'no full stop: a "place NNNNN state" part stays');
ok(C('Caltex Rawang, H3HF+8C', 'X') === 'H3HF+8C', 'when every part would go, the old rules run (as before block 6)');
ok(C('H3HF+8C Pekan Lima, Selangor', 'X') === 'Pekan Lima, Selangor', 'a plus code in front of a place: the place stays');
ok(C('No.12,47000 Bandar Tiga, Selangor', 'X') === 'No.12, 47000 Bandar Tiga', 'a comma before a postcode still splits');

// --- 111: offices and workshops are not stations ---
['Caltex Oil Malaysia Ltd', 'Caltex Havoline Bike Pro - Contoh Motor Trading', 'Caltex Lubricants Centre', 'Caltex Limited', 'Caltex Lubricant Shop']
  .forEach((x) => ok(!Fuel.isStationName(x, 'Caltex'), 'dropped: "' + x + '"'));
['Caltex Jalan Post Office', 'Caltex HQ Road', 'Caltex Contoh - Contoh Terkini Sdn Bhd', 'Caltex Contoh (Contoh Filling Station Sdn Bhd)', 'Caltex Contoh Main(Contoh Maju Trading)', 'Caltex Contoh Berhad', 'CALTEX Contoh', 'Caltex Contoh Sdn. Bhd.']
  .forEach((x) => ok(Fuel.isStationName(x, 'Caltex'), 'kept: "' + x + '"'));
ok(Fuel.isStationName('Caltex Holtex', 'Caltex') && Fuel.isStationName('Caltex Limitedia', 'Caltex'), 'only whole words count');

// --- on-screen station name: the dealer company goes ---
[['Caltex Contoh Jaya - Contoh Terkini Sdn Bhd', 'Caltex Contoh Jaya'], ['Caltex Contoh (Contoh Filling Station Sdn Bhd)', 'Caltex Contoh'], ['Caltex Contoh Main(Contoh Maju Trading)', 'Caltex Contoh Main'],
 ['Caltex Contoh - Seksyen 4', 'Caltex Contoh - Seksyen 4'], ['Caltex Jalan Contoh', 'Caltex Jalan Contoh'], ['Caltex Satu Sdn Bhd', 'Caltex Satu Sdn Bhd'], ['', ''], ['Ca - Contoh Sdn Bhd', 'Ca - Contoh Sdn Bhd']]
  .forEach(([x, y]) => ok(Fuel.shortStationName(x) === y, 'station name: "' + x + '" -> "' + y + '"'));

// --- road note 118: the marks on his collection lines ---
const N = require('../notion.js');
const show = (t) => N.itemMarks(t).map((m) => (m.cut ? '[' + m.w + ']' : m.w)).join(' ');
[['2 pcs Gas Spring 350N 400mm GS-19-400-350N', '2 pcs Gas Spring [350N] [400mm] [GS-19-400-350N]'], ['Regulator AB20-02BG-A, Filter AF20-02-A', 'Regulator [AB20-02BG-A,] Filter [AF20-02-A]'],
 ['Acme Hardware Ms Ann 1 pc Stand Fan 26\u201d', '1 pc Stand Fan [26\u201d]'], ['Zenko 1 pc Festo Cylinder ABC-50-40-PPV-A (123456) Inv12002', '1 pc Festo Cylinder [ABC-50-40-PPV-A] [(123456)]'],
 ['10pcs Switch & 100pcs Nozzle', '10pcs Switch & 100pcs Nozzle'], ['Battery 12V 7Ah', 'Battery [12V] [7Ah]'], ['Seal kit for X123ABC', 'Seal kit [for] [X123ABC]'], ['Mitsubishi Q26UDEHCPU', 'Mitsubishi [Q26UDEHCPU]'],
 ['Q99XYZCPU', 'Q99XYZCPU'], ['', ''], ['Signed DO - Contoh Works', 'Signed DO - Contoh Works']]
  .forEach(([x, y]) => ok(show(x) === y, 'marks: "' + x + '" -> "' + y + '" (got "' + show(x) + '")'));
['2 pcs Gas Spring 350N 400mm GS-19-400-350N', 'Regulator AB20-02BG-A, Filter AF20-02-A', 'Battery 12V 7Ah', '10pcs Switch & 100pcs Nozzle']
  .forEach((x) => ok(N.itemMarks(x).filter((m) => !m.cut).map((m) => m.w.replace(/[,;]$/, '')).join(' ') === N.shortItem(x).replace(/,/g, ''), 'the unmarked words are the short form: "' + x + '"'));

// --- Caltex's own station list ---
(async () => {
  const L = Fuel.officialList('Caltex');
  ok(L.length === 499 && Fuel.LIST_KM === 0.15 && Fuel.LIST_AT === '2026-12-21', '499 listed stations, 150 m, read 21 Dec');
  ok(new Set(L.map((p) => p.id)).size === 499 && L.every((p) => p.lat > 1 && p.lat < 7 && p.lng > 99 && p.lng < 105), 'ids unique, every pin on the peninsula');
  ok(Fuel.officialList('Shell') === null && Fuel.officialList('') === null && Fuel.officialList(' caltex ') === L, 'only the Caltex brand has a list');
  const ids = Object.keys(Fuel.LIST_BY_PLACE);
  ok(ids.length === 3, 'three place ids matched by id (pins 250-850 m off)');
  // pins of listed stations (Caltex's list): 4078 at 3.07281, 101.58717; 4016 at 3.01761, 101.77705; 9772 at 3.15945, 101.51326; 4305 at 2.86880, 101.50453
  const m1 = Fuel.listMatch({ lat: 3.0727114, lng: 101.5871171 }, 'Caltex');
  ok(m1 && m1.id === 4078 && m1.lat === 3.07281 && m1.lng === 101.58717, 'a Google pin 12 m from a listed station is that station');
  ok(Fuel.listMatch({ lat: 3.07281 + 0.0013, lng: 101.58717 }, 'Caltex') !== null && Fuel.listMatch({ lat: 3.07281 + 0.0014, lng: 101.58717 }, 'Caltex') === null, '144 m: on it; 156 m: not');
  ok(Fuel.listMatch({ lat: 3.07281, lng: 101.58717 }, 'Shell') === null && Fuel.listMatch(null, 'Caltex') === null && Fuel.listMatch({ name: 'x' }, 'Caltex') === null, 'no list, no entry, no pin: no match');
  ok(Fuel.listMatch({ placeId: ids[1], lat: 3.16018, lng: 101.50551 }, 'Caltex').id === 9772, 'a known far pin is matched by its place id');
  const list = [
    { placeId: ids[0], name: 'Caltex Taman Satu', brand: 'Caltex', lat: 3.0185, lng: 101.77478, savedAt: '2026-11-26T03:00:00.000Z' },
    { placeId: 'twin', name: 'Caltex Satu Sdn. Bhd.', brand: 'Caltex', lat: 3.017571, lng: 101.776695, savedAt: '2026-11-26T03:00:00.000Z' },
    { placeId: ids[1], name: 'Caltex Dua', brand: 'Caltex', lat: 3.16018, lng: 101.50551 },
    { placeId: ids[2], name: 'Caltex Tiga', brand: 'Caltex', lat: 2.86591, lng: 101.50699 },
    { placeId: 'nolist', name: 'Caltex Empat', brand: 'Caltex', lat: 3.82358, lng: 101.41092 },
    { placeId: 'office', name: 'Caltex Oil Malaysia Ltd', brand: 'Caltex', lat: 3.14692, lng: 101.66241 },
    { placeId: 'bike', name: 'Caltex Havoline Bike Pro - Contoh', brand: 'Caltex', lat: 3.04172, lng: 101.7717 },
    { placeId: 'plain', name: 'Caltex Lima', brand: 'Caltex', lat: 3.0727114, lng: 101.5871171 },
  ];
  const store = new Map();
  const db = { get: async (c, id) => (store.has(c + ':' + id) ? JSON.parse(store.get(c + ':' + id)) : null), set: async (c, id, v) => { store.set(c + ':' + id, JSON.stringify(v)); } };
  await db.set('meta', 'fuelStations', { list });
  await db.set('meta', 'migrations', { done: [], [Fuel.CLEAN_FLAG]: true });
  await db.set('plan', 'current', { x: 1 });
  const planBefore = store.get('plan:current');
  const r = await Fuel.cleanStationsOnceList(db, 'Caltex');
  const after = (await db.get('meta', 'fuelStations')).list;
  ok(r && r.before === 8 && r.after === 5 && after.length === 5, '8 -> 5 (twin folded, office and workshop gone)');
  ok(after.map((s) => s.placeId).join() === [ids[0], ids[1], ids[2], 'nolist', 'plain'].join(), 'the first of the twins stays; order kept');
  ok(after[0].listId === 4016 && after[0].lat === 3.01761 && after[1].listId === 9772 && after[1].lng === 101.51326 && after[2].listId === 4305 && after[2].lat === 2.8688, 'listed entries take the list pin and id');
  ok(after[3].listId === null && after[3].lat === 3.82358, 'an entry on no list stays where Google put it, listId null (recorded for the next list refresh)');
  ok(after[4].listId === 4078 && after[4].lat === 3.07281 && after[0].name === 'Caltex Taman Satu', "Google's name stays; the list's pin wins");
  ok(store.get('plan:current') === planBefore, 'nothing else in the store is written');
  const mig = await db.get('meta', 'migrations');
  ok(mig[Fuel.CLEAN_FLAG_LIST] === true && mig[Fuel.CLEAN_FLAG] === true, 'its own flag is set; the first flag kept');
  await db.set('meta', 'fuelStations', { list });
  ok((await Fuel.cleanStationsOnceList(db, 'Caltex')) === null && (await db.get('meta', 'fuelStations')).list.length === 8, 'it runs once');
  const merged = Fuel.cleanStations(Fuel.mergeStations(after, [
    { placeId: 'twin', name: 'Caltex Satu Sdn. Bhd.', brand: 'Caltex', lat: 3.017571, lng: 101.776695 },
    { placeId: ids[1], name: 'Caltex Dua', brand: 'Caltex', lat: 3.16018, lng: 101.50551 },
  ]), 'Caltex');
  ok(merged.length === 5 && merged.find((s) => s.placeId === ids[1]).lat === 3.15945 && !merged.some((s) => s.placeId === 'twin'), 'a later search keeps the list pin and the twin stays folded');
  const offered = Fuel.stationsOfBrand(list, 'Caltex');
  ok(!offered.some((s) => s.placeId === 'office' || s.placeId === 'bike') && offered.find((s) => s.placeId === ids[2]).lng === 101.50453 && offered.find((s) => s.placeId === 'plain').listId === 4078, 'an imported old list: offices never offered, pins from the list');
  ok(list[2].lat === 3.16018 && list[7].listId === undefined, 'the input list is never changed');
  // a listed station passes whatever its Google name; two different listed stations are never folded
  const dealer = Fuel.cleanStations([{ placeId: 'd', name: 'Contoh Terkini Sdn Bhd', brand: 'Caltex', lat: 3.0727114, lng: 101.5871171 }, { placeId: 'u', name: 'Contoh Terkini Sdn Bhd', brand: 'Caltex', lat: 3.3, lng: 101.3 }], 'Caltex');
  ok(dealer.length === 1 && dealer[0].placeId === 'd' && dealer[0].listId === 4078, 'listed: kept under a dealer name; unlisted with that name: dropped');
  ok(Fuel.stationsOfBrand([{ placeId: 'd', name: 'Contoh Ltd', lat: 3.0727114, lng: 101.5871171 }], 'Caltex').length === 1, 'a listed station is offered whatever its name');
  // 4014 and 70953 are 1 m apart on the list (a station listed twice by Caltex): each keeps its own entry
  const twoListed = Fuel.cleanStations([{ placeId: 'p1', name: 'Caltex Satu', brand: 'Caltex', lat: 2.08929, lng: 103.94347 }, { placeId: 'p2', name: 'Caltex Dua', brand: 'Caltex', lat: 3.0727114, lng: 101.5871171 }, { placeId: 'p3', name: 'ZUS Coffee - Caltex Contoh', brand: 'Caltex', lat: 3.07285, lng: 101.5872 }], 'Caltex');
  ok(twoListed.length === 2 && twoListed[1].placeId === 'p2', 'two entries of one listed station fold, the one whose name passes stays');
  const other = Fuel.cleanStations([{ placeId: 'sh', name: 'Shell Contoh', brand: 'Shell', lat: 3.0727114, lng: 101.5871171 }, { placeId: 'cx', name: 'Caltex Contoh', brand: 'Caltex', lat: 3.07282, lng: 101.58716 }], 'Caltex');
  ok(other.length === 2 && other[0].listId === undefined && other[1].listId === 4078, "another brand's entry is never matched to Caltex's list (no pin, no fold)");
  const shell = Fuel.cleanStations([{ placeId: 's', name: 'Shell Contoh', brand: 'Shell', lat: 3.0727114, lng: 101.5871171 }], 'Shell');
  ok(shell.length === 1 && shell[0].lat === 3.0727114 && shell[0].listId === undefined, 'another brand: no list, nothing marked');
  ok((await Fuel.cleanStationsOnceList({ get: async () => null, set: async () => {} }, 'Caltex')).after === 0, 'an empty store: nothing to clean, no throw');
  console.log('block7.test.js: ' + n + ' checks passed');
})().catch((e) => { console.error(e); process.exit(1); });

#!/usr/bin/env node
/* Block 4, road note 106 (18 Dec): every item he sees or sends is the short form - no invoice / DO / PO number, no company, contact
 * or handler word before the one quantity, no part code while two plain words stay. The stored text, Notion and the CSV keep it whole.
 *   node test/block4.test.js
 */
'use strict';
const Notion = require('../notion.js');
const Summary = require('../summary.js');

let passed = 0, failed = 0;
const eq = (a, b, what) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (ok) passed++; else failed++;
  console.log((ok ? '  ok   ' : '  FAIL ') + what + (ok ? '' : ' -> got ' + JSON.stringify(a) + ', want ' + JSON.stringify(b)));
};
const S = Notion.shortItem;

console.log('Part 1. His two examples (numbers invented)');
eq(S('1 pc Acmeflow Regulator X174BRP'), '1 pc Acmeflow Regulator', 'part code dropped, quantity kept');
eq(S('AFTER 8AM GN Filter Inv12001'), 'AFTER 8AM GN Filter', 'invoice number dropped, AFTER 8AM kept');

console.log('Part 2. Invoice numbers');
eq(S('Ball valve INV 12001'), 'Ball valve', '"INV 12001" with a space');
eq(S('Ball valve inv#12001'), 'Ball valve', 'lower case with #');
eq(S('Pump (Inv12001)'), 'Pump', 'in brackets: both brackets go');
eq(S('1 pc Pump (Inv12001) urgent'), '1 pc Pump urgent', 'in brackets mid-text');
eq(S('Ball valve INV-12001-A'), 'Ball valve', 'with a suffix');
eq(S('3 invoice do, to sign only'), '3 invoice do, to sign only', '"invoice do" with no number stays');
eq(S('Invoice 12001 & cheque'), 'Invoice & cheque', 'the word Invoice is not cut; block 5: a 5-digit number goes');
eq(S('Invoice: Inv12001'), 'Invoice: Inv12001', 'nothing but a label would stay: text kept');
eq(S('Please do 1000 labels'), 'Please do 1000 labels', 'DO / PO are not cut');
eq(S('Invoice: Acme Trading'), 'Invoice: Acme Trading', 'an invoice line with no number stays');

console.log('Part 3. Words before the quantity');
eq(S('Acme Hardware Ms Ann 1 pc Stand Fan 26”'), '1 pc Stand Fan', 'company + contact (note 100 rule); the size goes (road note 118)');
eq(S('Acme Electrical & Hardware 6 pcs Fan'), '6 pcs Fan', 'company word before the quantity');
eq(S('Festo 1 pc Cylinder Seal Kit'), '1 pc Cylinder Seal Kit', 'block 5: a brand before the quantity goes when an item word follows');
eq(S('Motor 2 unit 3HP TECO AEEF'), 'Motor 2 unit TECO AEEF', 'the item before the quantity stays; 3HP goes (road note 118)');
eq(S('Zenko 1 pc Festo Cylinder ABC-50-40-PPV-A (123456) Inv12002'), '1 pc Festo Cylinder', 'block 5: a handler word before the quantity goes; code, order number and invoice go');
eq(S('Zenko 1 pc Festo ABC-50-40-PPV-A'), 'Zenko 1 pc Festo', 'block 5: one plain word after the quantity: nothing before it is cut (it may be the item); the code goes');
eq(S('Servo drive 1 unit Acme'), 'Servo drive 1 unit Acme', 'block 5: the item before the quantity stays (cold reviews 18 Dec)');
eq(S('Light curtain 1 set Acme'), 'Light curtain 1 set Acme', 'block 5: an item word not on the list stays when one word follows');
eq(S('Collect cheque 1 pc from Ali'), 'Collect cheque 1 pc from Ali', 'block 5: "from" is not an item word');
eq(S('Banana 72510'), 'Banana', 'block 5: his example - a 5-digit code goes');
eq(S('Air Filter Element 2 pcs P/N 1621737800'), 'Air Filter Element 2 pcs', 'block 5: P/N and an all-digit part number go');
eq(S('Cable for X99XYZ123 servo motor'), 'Cable for servo motor', 'block 5: "for" goes only with a code that ends the text');
eq(S('Omron Malaysia relay 1 pc'), 'Omron Malaysia relay 1 pc', 'item before the quantity, nothing after: kept');

console.log('Part 4. Part codes');
eq(S('SEW AC Motor DRX132L4FG'), 'SEW AC Motor', 'code at the end');
eq(S('Joystick Controller H30XYZ-ZU-3SR3'), 'Joystick Controller', 'code with dashes');
eq(S('10 pcs CKD Switch SW-X0H & 100 pcs Nozzle Inv12003'), '10 pcs CKD Switch & 100 pcs Nozzle', 'code and invoice in a two-item text');
eq(S('SMC 2 pcs air cylinder CDX2B32-20DZ'), '2 pcs air cylinder', 'block 5: brand before the quantity and code after the item go');
eq(S('Mitsubishi Q99XYZCPU'), 'Mitsubishi', 'block 5: one plain word stays: the code goes');
eq(S('Q99XYZCPU'), 'Q99XYZCPU', 'block 5: a text that is only a code is left as it is');
eq(S('AFTER 8AM Zenko 2 pcs SMC Valve SY5120'), 'AFTER 8AM 2 pcs SMC Valve', 'block 5: AFTER x stays at the front, the handler before the quantity goes');
eq(S('Acme Hardware Sdn Bhd 1 pc Stand Fan 26in'), '1 pc Stand Fan', 'road note 118: sizes go (block 5 kept them)');
eq(S('Cylinder Seal Kit 1 pc'), 'Cylinder Seal Kit 1 pc', 'block 5: a quantity at the end cuts nothing');
eq(Notion.shortItems(['1 pc Bearing NSK7205', '1 pc Bearing NSK7206']), ['1 pc Bearing', '1 pc Bearing'], 'block 5: look-alike items read the same');
eq(S('Q99XYZCPU'), 'Q99XYZCPU', 'code only: kept');
eq(S('Fotek'), 'Fotek', 'one word: as it is');
eq(Notion.shortItems(['SKF Bearing 6204-2RS', 'SKF Bearing 6205-2RS', '1 pc Acmeflow Regulator X174BRP']), ['SKF Bearing', 'SKF Bearing', '1 pc Acmeflow Regulator'], 'road note 118: look-alikes read the same (bearing codes go); the full text is on his collection lines');

console.log('Part 5. Road note 118: sizes, units and ranges go; standards, materials, names and times stay');
eq(S('PVC Rigid Hose Grey 5M ID63mm'), 'PVC Rigid Hose Grey 5M', 'ID63mm goes, the 5M length stays');
eq(S('1 pc Stand Fan 26”'), '1 pc Stand Fan', '26 inch goes');
eq(S('24VDC relay M8'), 'relay', '24VDC, M8 go');
eq(S('Fuse 6.3x32mm 4A'), 'Fuse', 'fuse size and rating go');
eq(S('Cable 4C x 2.5mm2 100m'), 'Cable 100m', 'cable size goes, with its x; the 100m length stays');
eq(S('Pressure gauge 0-10bar 63mm'), 'Pressure gauge', 'a range goes');
eq(S('Sensor PNP 3-wire 10-30VDC'), 'Sensor PNP', '3-wire, a voltage range go');
eq(S('Ball valve 1/2" SS304'), 'Ball valve SS304', 'the size goes, the material stays');
eq(S('USB to RS232 cable'), 'USB to RS232 cable', 'RS232');
eq(S('CAT6 UTP cable'), 'CAT6 UTP cable', 'CAT6');
eq(S('PT100 sensor probe'), 'PT100 sensor probe', 'PT100');
eq(S('Fitting PT1/4 x 8mm'), 'Fitting', 'thread size goes');
eq(S('WD-40 spray can 2 cans'), 'WD-40 spray can 2 cans', 'WD-40');
eq(S('Filter element 10micron'), 'Filter element', 'micron goes');
eq(S('BEFORE 10am Gas spring'), 'BEFORE 10am Gas spring', 'a time');

console.log('Part 6. Blank and plain');
eq(S(''), '', 'blank');
eq(S(null), '', 'null');
eq(S('  Ball   valve '), 'Ball valve', 'spaces tidied');
eq(S('Chain over isolator'), 'Chain over isolator', 'plain text unchanged');

console.log('Part 7. The day summary uses the short form; the CSV keeps the stored text');
const DL = require('../daylog.js');
const places = { C1: { id: 'C1', name: 'Acme Fixtures', lat: 3.1, lng: 101.6, type: 'factory', dwellMin: 15 }, H: { id: 'H', name: 'Home', lat: 3.2, lng: 101.7, type: 'home', dwellMin: 0 } };
const at = (h, m) => new Date(2026, 11, 18, h, m, 0).toISOString();
const J1 = { id: 'J1', pickups: [], inHandItem: '1 pc Acmeflow Regulator X174BRP', deliveryPlaceId: 'C1', errandPlaceId: null, notes: '', urgent: false, status: 'pending', doneAt: null, createdAt: at(7, 0) };
const day = DL.newDay({ date: '2026-12-18', driverId: 'D' });
DL.recordPlan(day, { nowIso: at(9, 0), start: places.H, departAtIso: at(9, 30), jobs: [J1], places, stopOrder: ['C1'] });
DL.recordDone(day, { nowIso: at(11, 0), stopId: 'C1', actions: [{ jobId: 'J1', kind: 'deliver', item: '' }], places });
J1.status = 'done'; J1.doneAt = at(11, 0);
day.closed = true; day.endedAt = at(17, 0); day.closedAt = day.endedAt;
const sum = DL.summarise(day, [J1], places); sum.km = { status: 'unavailable', value: null }; sum.hoursOutMin = 400;
const txt = Summary.lines(day, { jobs: [J1], places, loose: [], sum }).map((l) => l.text).join('\n');
eq(/Acme Fixtures: 1 pc Acmeflow Regulator$/m.test(txt), true, 'Delivered line reads the short item');
eq(/X174BRP/.test(txt), false, 'no part code on the summary');
let csv = '';
csv = JSON.stringify(DL.csvRows(sum));
eq(/X174BRP/.test(csv), true, 'the CSV rows keep the stored text');

console.log('Part 8. Second review cases');
eq(S('Regulator AB20-02BG-A, Filter AF20-02-A'), 'Regulator, Filter', 'a cut code keeps its comma');
eq(S('SMC cylinder CDX2B32-20D 2 pcs'), 'SMC cylinder 2 pcs', 'quantity at the end: words before it counted');
eq(S('Omron relay MX2N 24VDC 2 pcs'), 'Omron relay 2 pcs', 'quantity at the end stays, the voltage goes');
eq(S('1 pc Acmeflow regulator 17104A'), '1 pc Acmeflow regulator', 'five digits + a letter is a part number');
eq(S('Filter element 10um P/N 937399Q'), 'Filter element', 'a "P/N" label goes with its number; 10um goes');
eq(S('Cylinder seal kit for CDX2B32-20D'), 'Cylinder seal kit', 'block 5: a code after "for" goes with the word');
eq(S('Acme regulator (Inv 12001, 12002)'), 'Acme regulator', 'a list of invoice numbers in brackets');
eq(S('Inv. No. 12001 Pump seal'), 'Pump seal', '"Inv. No."');
eq(S('Signed DO - Tech2000 Engineering Works'), 'Signed DO - Tech2000 Engineering Works', 'a Signed DO line is left alone');
eq(S('Invoice: Tech2000 Trading'), 'Invoice: Tech2000 Trading', 'an invoice line is left alone');
['Fuse 10A250VAC', 'Aux contact 1NO1NC', 'Oil 10W40', 'Oil VG68', 'Box IP65']
  .forEach((x) => eq(S(x), x, 'kept: ' + x));
[['DC24V relay coil', 'relay coil'], ['AC220V contactor', 'contactor'], ['Hose 1/4"x10m', 'Hose'], ['Pipe 110mmx300m', 'Pipe'], ['Cable 1.5mm² 100m', 'Cable 100m'], ['Grease 5kg', 'Grease 5kg'], ['20L Hydraulic Oil VG68', '20L Hydraulic Oil VG68'], ['3M Tape', '3M Tape'], ['Battery 12V 7Ah', 'Battery'], ['Bearing 6204ZZ', 'Bearing'], ['Bearing 6204-2RS', 'Bearing'], ['Contactor 32A', 'Contactor'], ['3 invoice do', '3 invoice do'], ['Please do 1000 labels', 'Please do 1000 labels'], ['10 pcs Switch & 100 pcs Nozzle', '10 pcs Switch & 100 pcs Nozzle']]
  .forEach(([x, y]) => eq(S(x), y, 'road note 118: ' + x + ' -> ' + y));

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);

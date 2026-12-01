/* L-Tech Waypoint — clock.js
 * The ONE display form of a clock time on screen: "h:mm am|pm" (lower case, one space, no leading zero on the hour):
 *   00:05 -> "12:05 am", 09:00 -> "9:00 am", 12:00 -> "12:00 pm", 13:00 -> "1:00 pm", 23:59 -> "11:59 pm".
 * Pure (node + browser): exports via module.exports (node) or window.Clock. Display only: the CSV, Export JSON, file names,
 * <input type="time"> values, stored data and TomTom departAt keep their 24-hour "HH:MM" (DL.fmtTime, Solver.formatETA).
 *   hm(ms)            epoch ms -> text, device-local time (the phone runs in Malaysia time, like every day key)
 *   hmText('HH:MM')   a stored 24-hour string -> text ('' stays ''; anything unreadable is returned as it is)
 *   parts(h, mi)      hours 0-23 + minutes -> text (proof.js feeds it the Malaysia wall clock)
 *   range(a, b)       two 'HH:MM' strings -> "12:00 pm–1:00 pm" (the suffix on both ends)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Clock = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const pad2 = (n) => (n < 10 ? '0' : '') + n;
  function parts(h, mi) {
    const H = ((Number(h) % 24) + 24) % 24;
    return (H % 12 || 12) + ':' + pad2(Number(mi)) + ' ' + (H < 12 ? 'am' : 'pm');
  }
  function hm(ms) {
    if (ms == null || ms === '') return '';
    const t = typeof ms === 'number' ? ms : Date.parse(ms);
    if (!isFinite(t)) return '';
    const d = new Date(t);
    return parts(d.getHours(), d.getMinutes());
  }
  function hmText(s) {
    const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(String(s == null ? '' : s));
    if (!m) return s == null ? '' : String(s);
    return parts(+m[1], +m[2]);
  }
  const range = (a, b) => hmText(a) + '–' + hmText(b);
  return { parts, hm, hmText, range };
});

/* L-Tech Waypoint — notify.js
 * The "Send the rest" notification of a two-step send (node + browser; no DOM, no storage, no network). Everything it touches is
 * passed in or read from the page's globals at call time, so the tests run it on mocks. Exports via module.exports (node) or
 * window.Notify.
 *
 *  - state(env) -> 'granted' | 'denied' | 'default' | 'unsupported' (no Notification API, or no service worker registration).
 *  - On a two-step send (SEND TO GROUP on a proof with item AND DO photos, the 2-step setting on, step 1 due): 'default' -> the
 *    app's own line LINE with the existing OK button (OK asks the phone, then the share goes on whatever the answer); 'granted' ->
 *    post(reg, ...) just before step 1's share; 'denied' / 'unsupported' -> nothing (as before).
 *  - post: registration.showNotification("Send the rest", {body: <customer place name>, tag: "step2-<stopId>", data: {stopId}, icon}).
 *  - A tap on it (sw.js notificationclick) focuses the app and posts {type: 'open-step2', stopId}, or opens <scope>#step2=<stopId>.
 *  - clearStep2(reg, stopId) closes that tag only; clearSent(reg, isSent) closes every step2-* whose rest is already sent.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Notify = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TITLE = 'Send the rest';
  const LINE = 'Allow notifications so you can tap back here to send the rest.';
  const TAG_PREFIX = 'step2-';
  const MSG_TYPE = 'open-step2';
  const ICON = 'icon-v2-192.png'; // an existing pack icon from the manifest
  let reg0 = null; // the service worker registration the app found (setRegistration)

  const setRegistration = (r) => { reg0 = r || null; };
  const registration = () => reg0;
  const g = () => (typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : {});
  // env = {Notification, registration} (defaults: the page's own)
  function state(env) {
    const e = env || {};
    const N = 'Notification' in e ? e.Notification : g().Notification;
    const reg = 'registration' in e ? e.registration : reg0;
    if (!N || !reg || typeof reg.showNotification !== 'function') return 'unsupported';
    const p = N.permission;
    return p === 'granted' || p === 'denied' ? p : 'default';
  }
  // what a two-step send does first: 'line' (ask with the app's own line) | 'post' | 'none'
  const flow = (st) => (st === 'default' ? 'line' : st === 'granted' ? 'post' : 'none');
  // the two-step send this is about: 2 steps on, step 1 due, and the proof holds both kinds of photo
  function isTwoStep(proof, twoStep) {
    const c0 = (proof && proof.counts) || {};
    const cc = (proof && proof.collect && proof.collect.counts) || {}; // item 78: a combined proof counts both sections
    const c = { item: (c0.item || 0) + (cc.item || 0), do: (c0.do || 0) + (cc.do || 0) };
    return !!twoStep && !(proof && proof.sendStep === 1) && !(proof && proof.sentAt) && (c.item || 0) > 0 && (c.do || 0) > 0;
  }
  const tagOf = (stopId) => TAG_PREFIX + stopId;
  function post(reg, o) {
    if (!reg || typeof reg.showNotification !== 'function') return Promise.resolve(false);
    try {
      return Promise.resolve(reg.showNotification(TITLE, { body: String(o.body || ''), tag: tagOf(o.stopId), data: { stopId: o.stopId }, icon: o.icon || ICON }))
        .then(() => true, () => false);
    } catch (e) { return Promise.resolve(false); }
  }
  // Settings -> Proof of delivery: "Notifications: allowed" (a diagnostic line) and its Test button
  const TEST_TITLE = 'Test notification';
  const TEST_TAG = 'waypoint-test';
  const STATE_TEXT = { granted: 'Notifications: allowed', denied: 'Notifications: blocked', default: 'Notifications: not asked yet', unsupported: 'Notifications: not available here' };
  const stateText = (st) => STATE_TEXT[st] || STATE_TEXT.unsupported;
  // post the test notification -> true / false
  function postTest(reg) {
    if (!reg || typeof reg.showNotification !== 'function') return Promise.resolve(false);
    try { return Promise.resolve(reg.showNotification(TEST_TITLE, { tag: TEST_TAG, icon: ICON })).then(() => true, () => false); } catch (e) { return Promise.resolve(false); }
  }
  const listOf = (reg, opts) => {
    if (!reg || typeof reg.getNotifications !== 'function') return Promise.resolve([]);
    try { return Promise.resolve(reg.getNotifications(opts)).catch(() => []); } catch (e) { return Promise.resolve([]); }
  };
  // close the notification of that stop only (its tag); -> how many were closed
  function clearStep2(reg, stopId) {
    const tag = tagOf(stopId);
    return listOf(reg, { tag }).then((list) => {
      let n = 0;
      (list || []).forEach((x) => { if (x && x.tag === tag) { try { x.close(); n++; } catch (e) { /* ignore */ } } });
      return n;
    });
  }
  // on load: every step2-* notification whose rest is already sent (isSent(stopId) true) is closed
  function clearSent(reg, isSent) {
    return listOf(reg, {}).then((list) => {
      let n = 0;
      (list || []).forEach((x) => {
        const t = String((x && x.tag) || '');
        if (t.indexOf(TAG_PREFIX) !== 0) return;
        if (isSent(t.slice(TAG_PREFIX.length))) { try { x.close(); n++; } catch (e) { /* ignore */ } }
      });
      return n;
    });
  }
  // "#step2=<id>" -> id (decoded), else null
  function fromHash(hash) {
    const m = /(?:^|[#&])step2=([^&]+)/.exec(String(hash || ''));
    if (!m) return null;
    try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
  }
  // (a tap on the notification: sw.js's notificationclick)

  return { TITLE, LINE, TAG_PREFIX, MSG_TYPE, ICON, TEST_TITLE, TEST_TAG, stateText, postTest, setRegistration, registration, state, flow, isTwoStep, tagOf, post, clearStep2, clearSent, fromHash };
});

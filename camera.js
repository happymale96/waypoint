/* L-Tech Waypoint — camera.js: the in-app camera of the proof sheet (back lens, full-size stills). No library, no network.
 * Pure (node + browser): isBackLabel, isFrontLabel, backDevices, pickBackDevice, nextBackDevice, acquire (the stream chain, given a
 * mediaDevices object), photoSize (the takePhoto() size from getPhotoCapabilities(): the largest, long side capped at maxLong),
 * stillMaxFor (the cap per kind: since block Z, item 77, no cap - both kinds ask the camera's own largest size), lensFor (the lens a kind opens on, item 68),
 * useFrame (the video frame wins when takePhoto() failed or gave a long side under 1600 px while the frame is larger).
 * Every still says its own pixel size to onShot ({srcW, srcH}).
 * Browser only: open(kind, hooks) shows a full-screen camera view (live preview, shutter, "2 of 12", Done, Switch lens when there is
 * more than one back camera); close() stops every track. No lens is remembered (item 68): every open starts on its kind's lens
 * (DO / invoice: "camera2 0", the main 1x lens; item: the first other back camera, the wide lens on a Samsung; item 70);
 * Switch lens lasts until the camera view closes.
 * Block AJ (road note 92): when no lens could be picked (no labels before the first stream), the lens is checked once the stream runs and,
 * if it is not the kind's, moved to before the preview shows (lensFix); the move goes into the lens record (swap).
 * The stream chain, first that works: the kind's lens; facingMode {exact: "environment"}; {ideal: "environment"}; a videoinput
 * labelled back / rear / environment by deviceId; any video device. The front camera is never asked for.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.Camera = factory(root);
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';
  const LENS_KEY = 'waypoint:meta:cameraLens';
  const SIZE = { width: { ideal: 4000 }, height: { ideal: 3000 } };
  const TAKE_PHOTO_MS = 8000, CAPS_MS = 3000;
  const STILL_MAX = 4096; // the long side asked of takePhoto(), at most (photoSize's default)
  // Item 77 (block Z, 10 Dec 2026): both kinds ask the camera's own largest size, no cap. Chrome on Android takes the listed JPEG
  // size closest to the one asked, by |width difference| + |height difference| (VideoCaptureCamera2 findClosestSizeInArray), so a
  // scaled-down ask (3000 x 2250 under block V's 3000 px cap) could land on a square size (2992 x 2992 on his S23 Ultra's main
  // lens) and cut the page's top and bottom. The largest width and height are an exact listed size, so it is always the one taken.
  // The app shrinks every photo itself afterwards (DO 2000 px, item 1600 px), so what is kept is unchanged.
  const STILL_DO = Infinity, STILL_ITEM = Infinity; // block V's 3000 / 2000 px caps are gone (item 77)
  const stillMaxFor = (kind) => (kind === 'do' ? STILL_DO : STILL_ITEM);
  const tnow = () => (root.performance && root.performance.now ? root.performance.now() : Date.now()); // block AG: elapsed ms
  const STILL_MIN = 1600; // a still with a shorter long side loses to a larger video frame

  // photoSize(caps, maxLong) -> {imageWidth, imageHeight} for takePhoto(): the largest size getPhotoCapabilities() offers, scaled
  // down (aspect kept, on its step) to a long side of at most maxLong (4096); null when the capabilities give no size.
  function photoSize(caps, maxLong) {
    const rw = caps && caps.imageWidth, rh = caps && caps.imageHeight;
    const W = rw && Number(rw.max), H = rh && Number(rh.max);
    if (!(W > 0) || !(H > 0)) return null;
    const k = Math.min(1, (maxLong || STILL_MAX) / Math.max(W, H));
    const fit = (v, r) => {
      const mn = Number(r.min) > 0 ? Number(r.min) : 1, st = Number(r.step) > 0 ? Number(r.step) : 1;
      const x = Math.floor(v * k + 1e-9);
      return Math.max(mn, mn + Math.floor((x - mn) / st + 1e-9) * st);
    };
    return { imageWidth: fit(W, rw), imageHeight: fit(H, rh) };
  }
  // useFrame(still {w, h} | null, frame {w, h}) -> true when the video frame is the better source: takePhoto() gave nothing, or a
  // still whose long side is under 1600 px while the video frame is larger
  function useFrame(still, frame) {
    const fl = frame ? Math.max(frame.w || 0, frame.h || 0) : 0;
    if (!still || !(still.w > 0) || !(still.h > 0)) return fl > 0;
    const sl = Math.max(still.w, still.h);
    return sl < STILL_MIN && fl > sl;
  }

  const isBackLabel = (label) => /back|rear|environment/i.test(String(label || ''));
  const isFrontLabel = (label) => /front|user|selfie|facetime/i.test(String(label || ''));
  const videoInputs = (devices) => (devices || []).filter((d) => d && d.kind === 'videoinput');
  // the back-facing video inputs, in the browser's order (by label: empty labels, before permission, are not known to be back)
  const backDevices = (devices) => videoInputs(devices).filter((d) => isBackLabel(d.label) && !/front/i.test(d.label));

  // pickBackDevice(devices, rememberedId) -> the device to ask for first, or null: the remembered lens while it is still in the
  // list (and not labelled front), else the first back-labelled one.
  function pickBackDevice(devices, rememberedId) {
    const vids = videoInputs(devices);
    if (rememberedId) {
      const r = vids.find((d) => d.deviceId === rememberedId);
      if (r && !isFrontLabel(r.label)) return r;
    }
    return backDevices(devices)[0] || null;
  }
  // Android names its cameras "camera <id>, facing back" (Chrome / the WebView on his S23 Ultra, seen 10 Dec) or, in older
  // builds, "camera2 <id>, facing back"; id 0 is the phone's main (1x) camera (item 70; block Y). "camera 10" / "camera 02" never match.
  const isMainLabel = (label) => /\bcamera2? 0\b/i.test(String(label || ''));
  // lensFor(devices, kind) -> the device a kind opens on, or null (labels not known yet: the facing-mode chain decides).
  // Item 70: when a back camera is labelled "camera 0" / "camera2 0", DO / invoice = that camera (main 1x) and item = the first OTHER
  // back camera in the list (the wide lens on a Samsung), else camera 0 too. No such label (another browser): item 68's order rule -
  // DO / invoice = the first back camera, item = the second, else the first.
  function lensFor(devices, kind) {
    const back = backDevices(devices);
    if (!back.length) return null;
    const main = back.find((d) => isMainLabel(d.label));
    if (main) return kind === 'do' ? main : back.find((d) => d !== main) || main;
    return kind === 'do' ? back[0] : back[1] || back[0];
  }
  // lensFix(devices, kind, curId, curLabel) -> the device to move to once the stream is running, or null (block AJ, road note 92).
  // On the first camera open after the app starts the list has no labels until a stream has run, so lensFor found nothing and the
  // facing-mode chain opened the phone's default back camera (the 0.6x wide lens on his S23 Ultra). Once the labels are known: the
  // kind's lens when the running camera is not it (matched by id, else by label); null when it already is, or nothing is known.
  function lensFix(devices, kind, curId, curLabel) {
    const l = lensFor(devices, kind);
    if (!l || !l.deviceId || !l.label) return null;
    if (curId && l.deviceId === curId) return null;
    if (curLabel && String(curLabel) === String(l.label)) return null;
    if (!curId && !curLabel) return null;
    return l;
  }
  // nextBackDevice(devices, currentId) -> the next back lens after currentId (cycling; the first when currentId is not a back lens),
  // null when no back lens is known
  function nextBackDevice(devices, currentId) {
    const back = backDevices(devices);
    if (!back.length) return null;
    const i = back.findIndex((d) => d.deviceId === currentId);
    return back[(i + 1) % back.length];
  }

  const isDenied = (e) => !!e && (e.name === 'NotAllowedError' || e.name === 'SecurityError' || e.name === 'PermissionDeniedError');
  // acquire(md, rememberedId) -> {stream, step, error}: step 0 the lens asked for (the kind's lens, or Switch lens's), 1 exact environment, 2 ideal environment,
  // 3 a back-labelled device by deviceId, 4 any video device. A permission refusal stops the chain (error 'denied');
  // nothing working -> error 'nocamera'.
  async function acquire(md, rememberedId) {
    if (!md || typeof md.getUserMedia !== 'function') return { stream: null, step: -1, error: 'nocamera' };
    let denied = null;
    const ask = async (video) => {
      try { return await md.getUserMedia({ video, audio: false }); } catch (e) { if (isDenied(e)) denied = e; return null; }
    };
    let s = null;
    if (rememberedId) { s = await ask(Object.assign({ deviceId: { exact: rememberedId } }, SIZE)); if (s) return { stream: s, step: 0, error: null }; if (denied) return { stream: null, step: 0, error: 'denied' }; }
    s = await ask(Object.assign({ facingMode: { exact: 'environment' } }, SIZE));
    if (s) return { stream: s, step: 1, error: null };
    if (denied) return { stream: null, step: 1, error: 'denied' };
    s = await ask(Object.assign({ facingMode: { ideal: 'environment' } }, SIZE));
    if (s) return { stream: s, step: 2, error: null };
    if (denied) return { stream: null, step: 2, error: 'denied' };
    let devices = [];
    try { devices = (md.enumerateDevices ? await md.enumerateDevices() : []) || []; } catch (e) { devices = []; }
    const back = pickBackDevice(devices, null);
    if (back && back.deviceId) {
      s = await ask(Object.assign({ deviceId: { exact: back.deviceId } }, SIZE));
      if (s) return { stream: s, step: 3, error: null };
      if (denied) return { stream: null, step: 3, error: 'denied' };
    }
    s = await ask(Object.assign({}, SIZE));
    if (s) return { stream: s, step: 4, error: null };
    return { stream: null, step: 4, error: denied ? 'denied' : 'nocamera' };
  }

  // ---------- browser ----------
  function el(tag, props, ...kids) {
    const e = root.document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (v == null || v === false) return;
      if (k === 'class') e.className = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    });
    kids.flat().forEach((c) => { if (c != null) e.append(c.nodeType ? c : root.document.createTextNode(String(c))); });
    return e;
  }
  // block AH (road note 92, diagnostic only): the camera list as this open saw it - before the stream (devs0: what the lens choice
  // used) and after it (devs1) - each {i (index among video inputs), label}; the lens asked for (want, its label; null = none picked:
  // the facing-mode chain) and the lens that opened (got, the track's label). Into proofTimes (Export JSON); nothing on screen.
  const devList = (devices) => videoInputs(devices).map((d, i) => ({ i, label: String(d.label || '') }));
  const lensInfo = (st) => ({ devs0: st.devs0 || [], devs1: st.devs1 || [], want: st.wantLabel != null ? st.wantLabel : null,
    got: st.track && st.track.label != null ? String(st.track.label) : null, swap: st.swap || null }); // block AJ: swap {from, to, step, ms} or null
  function forgetLens() { try { root.localStorage.removeItem(LENS_KEY); } catch (e) { /* ignore */ } } // item 68: the old remembered lens goes
  const stopStream = (s) => { if (s) s.getTracks().forEach((t) => { try { t.stop(); } catch (e) { /* ignore */ } }); };
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
  function frameBlob(video) {
    const w = video.videoWidth, h = video.videoHeight;
    if (!w || !h) return Promise.resolve(null);
    const c = root.document.createElement('canvas'); c.width = w; c.height = h;
    c.getContext('2d').drawImage(video, 0, 0, w, h);
    return new Promise((r) => c.toBlob((b) => r(b), 'image/jpeg', 0.92));
  }
  async function blobSize(blob) {
    try {
      let b;
      try { b = await root.createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch (e) { b = await root.createImageBitmap(blob); }
      const r = { w: b.width, h: b.height };
      try { b.close && b.close(); } catch (e) { /* ignore */ }
      return r;
    } catch (e) { return null; }
  }
  // still(st, video) -> {blob, w, h} | null: ImageCapture.takePhoto() at the largest size getPhotoCapabilities() offers (no cap
  // since block Z, item 77; asked once per track), takePhoto() with no size when that fails, then the video frame when it is the
  // larger source (useFrame)
  async function still(st, video) {
    let blob = null, dims = null;
    if (typeof root.ImageCapture === 'function' && st.track && st.track.readyState === 'live') {
      try {
        if (!st.ic || st.icTrack !== st.track) { st.ic = new root.ImageCapture(st.track); st.icTrack = st.track; st.photoSettings = undefined; }
        if (st.photoSettings === undefined) {
          try { st.photoSettings = photoSize(await withTimeout(st.ic.getPhotoCapabilities(), CAPS_MS), st.maxLong || STILL_MAX); } catch (e) { st.photoSettings = null; }
        }
        try { blob = await withTimeout(st.photoSettings ? st.ic.takePhoto(st.photoSettings) : st.ic.takePhoto(), TAKE_PHOTO_MS); }
        catch (e) {
          blob = null;
          if (st.photoSettings) { st.photoSettings = null; try { blob = await withTimeout(st.ic.takePhoto(), TAKE_PHOTO_MS); } catch (e2) { blob = null; } }
        }
      } catch (e) { blob = null; }
    }
    if (blob && blob.size) dims = await blobSize(blob);
    if (!dims) blob = null;
    const frame = { w: video.videoWidth || 0, h: video.videoHeight || 0 };
    if (useFrame(dims, frame)) {
      const fb = await frameBlob(video).catch(() => null);
      if (fb) return { blob: fb, w: frame.w, h: frame.h, from: 'frame' };
    }
    return blob ? { blob, w: dims.w, h: dims.h, from: 'photo' } : null;
  }

  let cur = null; // the open view
  // open(kind, hooks): hooks = {count(kind) -> n, max, label, onShot(blob, kind, {srcW, srcH}) -> Promise, onFallback(kind),
  // onGallery(kind) (a "From gallery" text button in the top bar; called inside the tap), onClose()}
  function open(kind, hooks) {
    if (cur) close();
    const H = hooks || {};
    const t0 = tnow(); // block AG: from the tap to the live preview (hooks.onOpened, once per view)
    const max = H.max || 6;
    const md = root.navigator && root.navigator.mediaDevices;
    const video = el('video', { class: 'cam-video', id: 'camVideo', autoplay: true, playsinline: true, muted: true });
    video.muted = true;
    const flash = el('div', { class: 'cam-flash', id: 'camFlash' });
    const count = el('span', { class: 'cam-count', id: 'camCount' });
    const msg = el('div', { class: 'cam-msg', id: 'camMsg', hidden: true });
    const shutter = el('button', { class: 'cam-shutter', id: 'camShutter', type: 'button', 'aria-label': 'Take photo', disabled: true });
    const sw = el('button', { class: 'cam-side', id: 'camSwitch', type: 'button', hidden: true }, 'Switch lens');
    const done = el('button', { class: 'cam-side cam-done', id: 'camDone', type: 'button' }, 'Done');
    const gallery = H.onGallery ? el('button', { class: 'cam-link', id: 'camGallery', type: 'button' }, 'From gallery') : null;
    const view = el('div', { class: 'cam-view', id: 'camView', role: 'dialog', 'aria-label': (H.label || 'Camera'), 'data-kind': kind },
      video, flash,
      el('div', { class: 'cam-top' }, el('span', { class: 'cam-kind' }, H.label || 'Camera'), gallery, count),
      msg,
      el('div', { class: 'cam-bar' }, el('div', { class: 'cam-slot' }, sw), shutter, el('div', { class: 'cam-slot' }, done)));
    root.document.body.append(view);
    const st = { kind, view, stream: null, track: null, deviceId: null, busy: false, closed: false, starting: null, hooks: H, popped: false, maxLong: stillMaxFor(kind) };
    forgetLens();
    cur = st;
    const n = () => (H.count ? H.count(kind) : 0);
    const paint = () => {
      count.textContent = n() + ' of ' + max;
      shutter.disabled = st.busy || !st.track || n() >= max;
      if (gallery) gallery.disabled = st.busy || n() >= max;
    };
    st.paint = paint;
    if (gallery) gallery.addEventListener('click', () => { if (!st.busy && n() < max) H.onGallery(kind); });
    function fail(kindOfErr) {
      msg.replaceChildren(
        el('p', null, kindOfErr === 'denied' ? 'Camera permission is off for this app, so the camera cannot open here.' : 'No camera was found on this phone.'),
        el('button', { class: 'primary', id: 'camFallback', type: 'button', onclick: () => { const fb = H.onFallback; close(); if (fb) fb(kind); } }, 'Use phone camera'));
      msg.hidden = false;
      paint();
    }
    async function start(preferId) {
      if (st.closed) return;
      const p = (async () => {
        let want = preferId || null;
        if (!want) { try { const d0 = md && md.enumerateDevices ? await md.enumerateDevices() : []; if (!st.opened) st.devs0 = devList(d0); const l = lensFor(d0, kind); want = l ? l.deviceId : null; st.wantLabel = l ? String(l.label || '') : null; } catch (e) { want = null; } }
        if (st.closed || cur !== st) return;
        let r = await acquire(md, want);
        if (st.closed || cur !== st) { stopStream(r.stream); return; }
        if (!r.stream) { fail(r.error); return; }
        // block AJ (road note 92): no lens was picked because the list had no labels yet - read it again now the stream runs and,
        // when the camera that opened is not this kind's lens, move to it once, before the preview shows and before the shutter is
        // live. If the move fails the chain opens whatever back camera it can (as before); the move is noted in the lens record.
        if (!preferId && !want && !st.opened && !st.swap) {
          let dA = [];
          try { dA = md.enumerateDevices ? await md.enumerateDevices() : []; } catch (e) { dA = []; }
          if (st.closed || cur !== st) { stopStream(r.stream); return; } // closed while the list was read: no stream left running
          const t1 = r.stream.getVideoTracks()[0] || null;
          const s1 = t1 && t1.getSettings ? t1.getSettings() : {};
          const fix = lensFix(dA, kind, s1.deviceId || null, t1 ? t1.label : null);
          if (fix && !st.closed && cur === st) {
            const ta = tnow();
            st.swap = { from: t1 ? String(t1.label || '') : null, to: String(fix.label || '') };
            stopStream(r.stream);
            r = await acquire(md, fix.deviceId);
            if (st.closed || cur !== st) { stopStream(r.stream); return; }
            st.swap.step = r.step; st.swap.ms = Math.round(tnow() - ta);
            if (!r.stream) { fail(r.error); return; }
          }
        }
        st.stream = r.stream; st.step = r.step;
        st.track = r.stream.getVideoTracks()[0] || null;
        const set = st.track && st.track.getSettings ? st.track.getSettings() : {};
        st.deviceId = set.deviceId || null;
        video.srcObject = r.stream;
        try { await video.play(); } catch (e) { /* autoplay muted: fine */ }
        msg.hidden = true;
        try {
          const devs = md.enumerateDevices ? await md.enumerateDevices() : [];
          if (!st.opened) st.devs1 = devList(devs);
          sw.hidden = backDevices(devs).length < 2;
        } catch (e) { sw.hidden = true; }
        paint();
        if (!st.opened) { st.opened = true; try { if (H.onOpened) H.onOpened(tnow() - t0, { step: st.step, lens: lensInfo(st) }); } catch (e) { /* never block the camera */ } }
      })();
      st.starting = p;
      await p;
      st.starting = null;
    }
    function stopTracks() { stopStream(st.stream); st.stream = null; st.track = null; video.srcObject = null; paint(); }
    async function shoot() {
      if (st.busy || !st.track || n() >= max) return;
      st.busy = true; paint();
      let s = null;
      const ts = tnow();
      try { s = await still(st, video); } catch (e) { s = null; }
      const shotMs = tnow() - ts; // block AG: how long the still took
      if (!s || st.closed) { st.busy = false; if (!st.closed) paint(); return; }
      st.last = { w: s.w, h: s.h, from: s.from };
      flash.classList.remove('on'); void flash.offsetWidth; flash.classList.add('on');
      try { if (H.onShot) await H.onShot(s.blob, kind, { srcW: s.w, srcH: s.h, shotMs, from: s.from }); } catch (e) { /* the sheet shows its own error */ }
      st.busy = false;
      if (!st.closed) paint();
    }
    shutter.addEventListener('click', shoot);
    done.addEventListener('click', () => close());
    sw.addEventListener('click', async () => {
      if (!md || st.busy) return;
      let devs = [];
      try { devs = await md.enumerateDevices(); } catch (e) { return; }
      const next = nextBackDevice(devs, st.deviceId);
      if (!next || next.deviceId === st.deviceId) return;
      stopTracks();
      await start(next.deviceId); // this camera view only (item 68)
    });
    st.onVis = () => {
      if (st.closed) return;
      if (root.document.visibilityState === 'hidden') stopTracks();
      else if (!st.stream && !st.starting && msg.hidden) start(st.deviceId);
    };
    root.document.addEventListener('visibilitychange', st.onVis);
    // the back gesture closes the camera view (not the sheet)
    st.onPop = () => { if (cur === st) { st.popped = true; close(); } };
    try { root.history.pushState({ wpCamera: 1 }, ''); root.addEventListener('popstate', st.onPop); } catch (e) { /* ignore */ }
    paint();
    start();
    return st;
  }
  // close(): every track stopped, the view gone, an open corner screen resolved as Retake
  function close() {
    const st = cur;
    if (!st) return;
    cur = null;
    st.closed = true;
    stopStream(st.stream); st.stream = null; st.track = null;
    try { const v = st.view.querySelector('video'); if (v) v.srcObject = null; } catch (e) { /* ignore */ }
    try { if (root.Scan && root.Scan.closeCornerScreen) root.Scan.closeCornerScreen(); } catch (e) { /* ignore */ }
    root.document.removeEventListener('visibilitychange', st.onVis);
    try { root.removeEventListener('popstate', st.onPop); } catch (e) { /* ignore */ }
    if (!st.popped) { try { if (root.history.state && root.history.state.wpCamera) root.history.back(); } catch (e) { /* ignore */ } }
    st.view.remove();
    if (st.hooks.onClose) st.hooks.onClose();
  }
  const isOpen = () => !!cur;
  const view = () => (cur ? cur.view : null);
  const refresh = () => { if (cur && cur.paint) cur.paint(); }; // the counter again (photos added from the gallery)
  const lastStill = () => (cur && cur.last ? Object.assign({}, cur.last) : null);

  return { devList, LENS_KEY, STILL_MAX, STILL_MIN, STILL_DO, STILL_ITEM, stillMaxFor, lensFor, lensFix, isMainLabel, isBackLabel, isFrontLabel, backDevices, pickBackDevice, nextBackDevice, acquire, photoSize, useFrame, open, close, isOpen, view, refresh, lastStill };
});

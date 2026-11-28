/* 8-bit sound for the Mini App (WebAudio, no files). Low volume. Starts only after a user gesture.
   Unlock: AudioContext is created/resumed inside the very first pointerdown/touchstart (capture) together with a silent buffer.
   Clicks play on pointerdown (not click), and every sound re-checks ctx.state and resumes first. */
(function (root) {
  function createSound(env) {
    var AC = env.AudioContext, store = env.storage, cloud = env.cloud;
    var MAX_VOL = 0.06;            // master gain cap (very quiet)
    var STEP = 4;                  // one blip per 4% of loading
    var LEAD = 0.005;              // schedule slightly ahead of ctx.currentTime
    var ctx = null, master = null, muted = false, gestured = false, active = true, lastStep = -1, listeners = [];

    function notify() { listeners.forEach(function (f) { try { f(muted); } catch (e) {} }); }
    function persist() {
      try { store && store.setItem('quantyMuted', muted ? '1' : '0'); } catch (e) {}
      try { cloud && cloud.setItem('muted', muted ? '1' : '0', function () {}); } catch (e) {}
    }
    try { muted = !!store && store.getItem('quantyMuted') === '1'; } catch (e) {}
    try { cloud && cloud.getItem('muted', function (err, v) { if (!err && (v === '1' || v === '0') && (v === '1') !== muted) { muted = v === '1'; apply(); notify(); try { store && store.setItem('quantyMuted', v); } catch (e) {} } }); } catch (e) {}

    function ensure() {
      if (ctx || !AC) return !!ctx;
      try { ctx = new AC(); master = ctx.createGain(); master.gain.value = muted ? 0 : MAX_VOL; master.connect(ctx.destination); } catch (e) { ctx = null; }
      return !!ctx;
    }
    function apply() { if (master) { try { master.gain.value = muted ? 0 : MAX_VOL; } catch (e) {} } }
    /** iOS / Android WebView unlock: a one-sample silent buffer started inside the gesture. */
    function silent() {
      try { var b = ctx.createBuffer(1, 1, 22050), s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.start(0); } catch (e) {}
    }
    function resume() {
      if (!ctx || ctx.state === 'running' || ctx.state === 'closed') return;
      try { var p = ctx.resume(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
    }

    /** Short square-wave blip. Resumes a suspended/interrupted context first and schedules a few ms ahead. */
    function blip(freq, dur, vol) {
      if (!ctx || muted || ctx.state === 'closed') return;
      if (ctx.state !== 'running') resume();
      var t = ctx.currentTime + LEAD, o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'square'; o.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(vol, t + 0.004);
      g.gain.linearRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.02);
    }

    var api = {
      /** Call inside a user gesture (pointerdown/touchstart/touchend/click/keydown). Idempotent; retries the unlock until the context runs. */
      gesture: function () {
        var first = !gestured; gestured = true;
        if (!ensure()) return;
        if (ctx.state !== 'running') { resume(); silent(); }
        else if (first) silent();
        if (first) notify();
      },
      resume: resume,
      /** Loading progress 0..100: a blip every STEP %, pitch rises from A3 to A5 towards 100%. */
      progress: function (pct) {
        if (!active || !gestured || muted || !ctx) return;
        var step = Math.floor(Math.min(100, Math.max(0, pct)) / STEP);
        if (step <= lastStep) return;
        lastStep = step;
        blip(220 * Math.pow(2, Math.min(100, pct) / 100 * 2), 0.05, 0.9);
      },
      /** Short 8-bit blip for a button press (also used for voting). */
      click: function () { if (!gestured || !ctx) return; blip(1046, 0.035, 0.8); },
      end: function () { active = false; },
      isMuted: function () { return muted; },
      isUnlocked: function () { return gestured; },
      setMuted: function (m) { muted = !!m; apply(); persist(); notify(); },
      toggle: function () { api.gesture(); api.setMuted(!muted); if (!muted) api.click(); return muted; },
      onChange: function (f) { listeners.push(f); },
      _state: function () { return { ctx: ctx, master: master }; }
    };
    return api;
  }

  var CLICKABLE = 'button, [role=switch], [role=button], .opt, a[href], select, label.switch';

  /** Delegated listeners on `doc` (capture): unlock + click blip on pointerdown, resume when the app comes back. */
  function bindSoundUI(S, doc, win) {
    var last = -1e9;
    var nowMs = function () { return win.performance && win.performance.now ? win.performance.now() : Date.now(); };
    function pressed(target) {
      var t = target && target.closest ? target.closest(CLICKABLE) : null;
      if (!t || t.disabled || (t.getAttribute && t.getAttribute('aria-disabled') === 'true')) return false;
      return true;
    }
    function onDown(e) {
      S.gesture();                                   // create/resume before anything else, still inside the gesture
      if (!pressed(e.target)) return;
      var n = nowMs(); if (n - last < 80) return;    // pointerdown + touchstart + mousedown fire for one tap: play once
      last = n; S.click();
    }
    var opts = { capture: true, passive: true };
    ['pointerdown', 'touchstart', 'mousedown'].forEach(function (ev) { doc.addEventListener(ev, onDown, opts); });
    // iOS only treats touchend/click as activation: keep retrying the unlock there until the context is running
    ['touchend', 'click'].forEach(function (ev) { doc.addEventListener(ev, function () { S.gesture(); }, opts); });
    doc.addEventListener('keydown', function (e) {
      S.gesture();
      if ((e.key === 'Enter' || e.key === ' ') && pressed(e.target)) { var n = nowMs(); if (n - last >= 80) { last = n; S.click(); } }
    }, opts);
    doc.addEventListener('visibilitychange', function () { if (!doc.hidden) S.resume(); });
    if (win.addEventListener) { win.addEventListener('pageshow', function () { S.resume(); }); win.addEventListener('focus', function () { S.resume(); }); }
  }

  root.createSound = createSound;
  root.bindSoundUI = bindSoundUI;
  if (typeof module !== 'undefined' && module.exports) module.exports = { createSound: createSound, bindSoundUI: bindSoundUI };

  var doc = root.document;
  if (doc && typeof root.addEventListener === 'function') {
    var tw = root.Telegram && root.Telegram.WebApp, cloud = null;
    try { if (tw && tw.CloudStorage && tw.isVersionAtLeast && tw.isVersionAtLeast('6.9')) cloud = tw.CloudStorage; } catch (e) {}
    var store = null; try { store = root.localStorage; } catch (e) {}
    var S = root.QSound = createSound({ AudioContext: root.AudioContext || root.webkitAudioContext, storage: store, cloud: cloud });
    bindSoundUI(S, doc, root);
    try { tw && tw.onEvent && tw.onEvent('activated', function () { S.resume(); }); } catch (e) {}
  }
})(typeof window !== 'undefined' ? window : globalThis);

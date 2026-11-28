/* Mini App sound. 8-bit WebAudio blips (clicks, splash loading) plus short file clips (like, level_up).
   Low volume. Starts only after a user gesture: AudioContext is created/resumed on the first pointerdown/touchstart
   (capture) together with a silent buffer; file clips are preloaded and primed in that same gesture.
   Clicks play on pointerdown (not click). File clips are ogg with an mp3 fallback, volume ~0.4.
   Mute is remembered in localStorage (and Telegram CloudStorage when available). Playback errors are swallowed. */
(function (root) {
  function createSound(env) {
    var AC = env.AudioContext, store = env.storage, cloud = env.cloud;
    var MAX_VOL = 0.06;            // master gain cap for synthesized blips (very quiet)
    var FILE_VOL = 0.4;            // HTMLAudio volume for like / level_up
    var STEP = 4;                  // one blip per 4% of loading
    var LEAD = 0.005;              // schedule slightly ahead of ctx.currentTime
    var CLIP_NAMES = ['like', 'level_up'];
    var ctx = null, master = null, muted = false, gestured = false, active = true, lastStep = -1, listeners = [];
    var clips = {}, pending = [];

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
    function apply() {
      if (master) { try { master.gain.value = muted ? 0 : MAX_VOL; } catch (e) {} }
      CLIP_NAMES.forEach(function (n) {
        var el = clips[n];
        if (!el) return;
        try { el.muted = muted; el.volume = FILE_VOL; if (muted && el.pause) el.pause(); } catch (e) {}
      });
    }
    function clipUrl(name, ext) { return (env.base || '/static/') + name + '.' + ext; }
    function canOgg(el) {
      try {
        var t = el.canPlayType && (el.canPlayType('audio/ogg; codecs="vorbis"') || el.canPlayType('audio/ogg'));
        return !!(t && t !== 'no');
      } catch (e) { return false; }
    }
    function makeClip(name) {
      if (!env.Audio) return null;
      try {
        var el, doc = env.document;
        if (doc && doc.createElement) {
          el = doc.createElement('audio');
          var s1 = doc.createElement('source'); s1.src = clipUrl(name, 'ogg'); s1.type = 'audio/ogg';
          var s2 = doc.createElement('source'); s2.src = clipUrl(name, 'mp3'); s2.type = 'audio/mpeg';
          if (el.appendChild) { el.appendChild(s1); el.appendChild(s2); }
        } else {
          el = new env.Audio();
          el.src = canOgg(el) ? clipUrl(name, 'ogg') : clipUrl(name, 'mp3');
        }
        el.preload = 'auto';
        el.volume = FILE_VOL;
        try { el.load(); } catch (e) {}
        return el;
      } catch (e) { return null; }
    }
    CLIP_NAMES.forEach(function (n) { clips[n] = makeClip(n); });
    function playClip(name) {
      if (muted || !gestured) return;
      var el = clips[name];
      if (!el) return;
      try {
        el.muted = false;
        el.volume = FILE_VOL;
        if (typeof el.currentTime === 'number') el.currentTime = 0;
        var p = el.play && el.play();
        if (p && p.catch) p.catch(function () {});
      } catch (e) {}
    }
    function primeClips() {
      CLIP_NAMES.forEach(function (n) {
        var el = clips[n];
        if (!el || !el.play) return;
        try {
          el.muted = true;
          var p = el.play();
          var reset = function () { try { el.pause(); if (typeof el.currentTime === 'number') el.currentTime = 0; el.muted = muted; } catch (e) {} };
          if (p && p.then) p.then(reset, function () { reset(); });
          else reset();
        } catch (e) {}
      });
    }
    function flushPending() {
      var q = pending; pending = [];
      q.forEach(function (n) { playClip(n); });
    }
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
        if (ensure()) {
          if (ctx.state !== 'running') { resume(); silent(); }
          else if (first) silent();
        }
        if (first) { primeClips(); flushPending(); notify(); }
        return;
      },
      /** Play a preloaded file clip (`like`, `level_up`). No-op before a gesture, when muted, or if the file fails. */
      play: function (name) {
        if (muted) return;
        if (CLIP_NAMES.indexOf(name) < 0) return;
        if (!gestured) { pending.push(name); return; }
        playClip(name);
      },
      /**
       * Remember the user's level. Plays `level_up` when it rises after a previously stored value.
       * The first reading is only saved. Returns true when a level-up sound was requested.
       */
      noteLevel: function (n) {
        n = Number(n);
        if (!isFinite(n) || n < 1) return false;
        var prev = null;
        try {
          var raw = store && store.getItem('quantyLevel');
          if (raw != null && raw !== '') {
            var p = Number(raw);
            if (isFinite(p)) prev = p;
          }
        } catch (e) {}
        try { store && store.setItem('quantyLevel', String(n)); } catch (e) {}
        if (prev != null && n > prev) { api.play('level_up'); return true; }
        return false;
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
      _state: function () { return { ctx: ctx, master: master, clips: clips, pending: pending, fileVol: FILE_VOL }; }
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
    var S = root.QSound = createSound({ AudioContext: root.AudioContext || root.webkitAudioContext, Audio: root.Audio, document: doc, storage: store, cloud: cloud });
    bindSoundUI(S, doc, root);
    try { tw && tw.onEvent && tw.onEvent('activated', function () { S.resume(); }); } catch (e) {}
  }
})(typeof window !== 'undefined' ? window : globalThis);

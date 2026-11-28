/* 8-bit loading sound for the Mini App splash (WebAudio, no files). Low volume, starts only after the first user gesture. */
(function (root) {
  function createSound(env) {
    var AC = env.AudioContext, store = env.storage, cloud = env.cloud, setT = env.setTimeout || setTimeout;
    var MAX_VOL = 0.06;            // master gain cap (very quiet)
    var STEP = 4;                  // one blip per 4% of loading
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
    function running() { return !!ctx && !muted && ctx.state !== 'closed'; }

    /** Short square-wave blip. */
    function blip(freq, dur, vol) {
      if (!running()) return;
      var t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'square'; o.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(vol, t + 0.004);
      g.gain.linearRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.02);
    }

    var api = {
      /** First user gesture: allows audio. */
      gesture: function () {
        if (gestured) { if (ctx && ctx.state === 'suspended') try { ctx.resume(); } catch (e) {} return; }
        gestured = true;
        if (ensure() && ctx.state === 'suspended') try { ctx.resume(); } catch (e) {}
        notify();
      },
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
      toggle: function () { api.gesture(); api.setMuted(!muted); return muted; },
      onChange: function (f) { listeners.push(f); },
      _state: function () { return { ctx: ctx, master: master }; },
    };
    return api;
  }

  root.createSound = createSound;
  if (typeof module !== 'undefined' && module.exports) module.exports = { createSound: createSound };

  var doc = root.document;
  if (doc && typeof root.addEventListener === 'function') {
    var tw = root.Telegram && root.Telegram.WebApp, cloud = null;
    try { if (tw && tw.CloudStorage && tw.isVersionAtLeast && tw.isVersionAtLeast('6.9')) cloud = tw.CloudStorage; } catch (e) {}
    var store = null; try { store = root.localStorage; } catch (e) {}
    var S = root.QSound = createSound({ AudioContext: root.AudioContext || root.webkitAudioContext, storage: store, cloud: cloud });
    var unlock = function () { S.gesture(); ['pointerdown', 'touchstart', 'keydown', 'click'].forEach(function (e) { doc.removeEventListener(e, unlock, true); }); };
    ['pointerdown', 'touchstart', 'keydown', 'click'].forEach(function (e) { doc.addEventListener(e, unlock, true); });
    doc.addEventListener('click', function (e) {
      var t = e.target && e.target.closest ? e.target.closest('button, [role=switch], .opt, a[href], select') : null;
      if (t && !t.disabled) S.click();
    });
    doc.addEventListener('visibilitychange', function () { var c = S._state().ctx; if (!c) return; try { doc.hidden ? c.suspend() : c.resume(); } catch (e) {} });
  }
})(typeof window !== 'undefined' ? window : globalThis);

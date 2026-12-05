/* Chibi Quanty mascot. Shared by the website and the Mini App: sprites are /static/chibi-<pose>.webp.
   QChibi.mount(opts) builds a small fixed mascot: waves hello, perks up on hover, reacts to taps and to
   QChibi.react(kind) (theme change, achievement…), falls asleep when idle. prefers-reduced-motion: poses still change, nothing moves. */
(function (root) {
  var NAMES = ['wave', 'happy', 'cheer', 'heart', 'thumbs', 'wow', 'sleepy', 'think'];
  var SAY = {
    greet:  { ru: ['Привет! Я Кванти 🦊', 'Заходи, смотри арты!', 'О, ты пришёл!'], en: ["Hi! I'm Quanty 🦊", 'Come in, check the art!', 'Oh, you came!'] },
    hover:  { ru: ['Хм?', 'Привет-привет'], en: ['Hm?', 'Hi hi'] },
    tap:    { ru: ['Хвост не трогать!', 'Я тут!', 'Ещё арт? Листай галерею', 'Ого, ты нажал!', 'Лови сердечко'], en: ["Don't touch the tail!", "I'm here!", 'More art? Open the gallery', 'Whoa, you tapped me!', 'Catch a heart'] },
    theme:  { ru: ['Сменил тему? Красиво!', 'Ого, другой свет'], en: ['New theme? Nice!', 'Whoa, different light'] },
    decor:  { ru: ['Снежок! ❄️', 'Праздничное настроение'], en: ['Snow! ❄️', 'Festive mood'] },
    achievement: { ru: ['Новое достижение! 🎉', 'Ура, ты молодец!', 'Так держать!'], en: ['New achievement! 🎉', 'Hooray, well done!', 'Keep it up!'] },
    level:  { ru: ['Новый уровень! ⭐', 'Ты растёшь!'], en: ['Level up! ⭐', "You're growing!"] },
    sleepy: { ru: ['Зз… я чуть-чуть посплю'], en: ['Zz… just a little nap'] },
    wake:   { ru: ['А? Я не сплю!'], en: ["Huh? I'm awake!"] }
  };
  // reaction -> pose(s)
  var POSE = { greet: ['wave'], hover: ['happy'], tap: ['heart', 'thumbs', 'wow', 'cheer', 'think'], theme: ['wow', 'thumbs'], decor: ['cheer', 'happy'], achievement: ['cheer'], level: ['cheer', 'happy'], sleepy: ['sleepy'], wake: ['wow'] };
  var reduced = !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
  function src(n) { return '/static/chibi-' + n + '.webp'; }
  function lang() { return root.QI && root.QI.lang === 'en' ? 'en' : (root.document && root.document.documentElement.lang === 'en' ? 'en' : 'ru'); }
  function pick(a) { return a[Math.floor(Math.random() * a.length)]; }
  function phrase(kind, l) { var s = SAY[kind]; return s ? pick(s[l || lang()] || s.ru) : ''; }
  var loaded = {};
  function preload(list) { (list || NAMES).forEach(function (n) { if (!loaded[n]) { var i = new Image(); i.decoding = 'async'; i.src = src(n); loaded[n] = i; } }); }
  function store(op, k, v) { try { return op === 'get' ? root.localStorage.getItem(k) : root.localStorage.setItem(k, v); } catch (e) { return null; } }

  var inst = null;
  function mount(opts) {
    opts = opts || {};
    var d = root.document; if (!d || inst) return inst;
    var KEY = opts.key || 'quanty-mascot';
    var el = d.createElement('div'); el.className = 'qc-mascot qc-off' + (opts.className ? ' ' + opts.className : ''); el.id = 'qcMascot';
    el.innerHTML = '<div class="qc-bubble" role="status" aria-live="polite" hidden></div>' +
      '<button type="button" class="qc-btn" aria-label="Quanty"><img class="qc-img" src="' + src('wave') + '" width="150" height="200" alt="" decoding="async"></button>' +
      '<button type="button" class="qc-x" aria-label="×" title="×">×</button>';
    d.body.appendChild(el);
    var btn = el.querySelector('.qc-btn'), img = el.querySelector('.qc-img'), bub = el.querySelector('.qc-bubble'), x = el.querySelector('.qc-x');
    var pose = 'wave', tPose = 0, tBub = 0, tSleep = 0, asleep = false, wantVisible = !opts.startHidden, greeted = false, hovering = false;
    function setPose(n, ms) {
      clearTimeout(tPose);
      if (n !== pose) { pose = n; img.src = src(n); }
      el.setAttribute('data-pose', n);
      el.classList.remove('qc-pop'); void el.offsetWidth; if (!reduced && n !== 'wave') el.classList.add('qc-pop');
      if (ms) tPose = setTimeout(function () { setPose(hovering ? 'happy' : 'wave'); }, ms);
    }
    function say(text, ms) {
      if (!text) return; clearTimeout(tBub);
      bub.textContent = text; bub.hidden = false; void bub.offsetWidth; bub.classList.add('on');
      tBub = setTimeout(function () { bub.classList.remove('on'); setTimeout(function () { bub.hidden = true; }, 220); }, ms || 3200);
    }
    function labels() { var l = lang(); btn.setAttribute('aria-label', opts.label ? opts.label[l] : (l === 'en' ? 'Quanty, the chibi mascot' : 'Кванти, чиби-талисман')); x.setAttribute('aria-label', l === 'en' ? 'Hide the mascot' : 'Скрыть талисмана'); x.title = x.getAttribute('aria-label'); }
    labels();
    function wake(silent) { if (!asleep) return; asleep = false; el.classList.remove('qc-sleep'); setPose('wave'); if (!silent) say(phrase('wake'), 1800); }
    function rest() { clearTimeout(tSleep); tSleep = setTimeout(function () { if (!wantVisible || el.classList.contains('qc-off')) return rest(); asleep = true; el.classList.add('qc-sleep'); setPose('sleepy'); say(phrase('sleepy'), 2600); }, opts.sleepMs || 60000); }
    function react(kind, o) {
      o = o || {}; if (!SAY[kind] || el.classList.contains('qc-off') && !o.force) return;
      wake(true); rest();
      var p = POSE[kind] || ['happy']; setPose(pick(p), o.ms || 2200); say(o.text || phrase(kind), o.ms ? o.ms + 800 : 3200);
    }
    btn.addEventListener('click', function () { if (asleep) { wake(); rest(); return; } react('tap'); });
    if (root.matchMedia && root.matchMedia('(hover: hover)').matches) {
      btn.addEventListener('pointerenter', function () { hovering = true; preload(); if (!asleep) { setPose('happy'); } else wake(); rest(); });
      btn.addEventListener('pointerleave', function () { hovering = false; if (!asleep) tPose = setTimeout(function () { setPose('wave'); }, 400); });
    }
    x.addEventListener('click', function () { store('set', KEY, 'off'); api.setVisible(false); if (opts.onHide) opts.onHide(); });
    function show() {
      var off = store('get', KEY) === 'off';
      var on = wantVisible && !off;
      el.classList.toggle('qc-off', !on);
      if (on) {
        rest();
        if (!greeted && opts.greet !== false && !(root.sessionStorage && root.sessionStorage.getItem('qc-greeted'))) {
          setTimeout(function () {
            if (greeted || el.classList.contains('qc-off')) return;
            greeted = true; try { root.sessionStorage.setItem('qc-greeted', '1'); } catch (e) {}
            setPose('wave', 2600); el.classList.add('qc-hello'); say(phrase('greet'), 3400); setTimeout(function () { el.classList.remove('qc-hello'); }, 2800);
          }, 700);
        }
      }
    }
    var api = {
      el: el, react: react, say: function (t, ms) { say(t, ms); }, pose: function (n, ms) { if (NAMES.indexOf(n) >= 0) setPose(n, ms); },
      relabel: labels,
      /** Site/app tells whether the mascot may be on screen right now (e.g. hidden over the home hero). The visitor's own "hide" always wins. */
      setVisible: function (v) { wantVisible = !!v; show(); },
      /** Brings it back after the visitor hid it. */
      hide: function () { store('set', KEY, 'off'); api.setVisible(false); },
      restore: function () { store('set', KEY, 'on'); api.setVisible(true); },
      dismissed: function () { return store('get', KEY) === 'off'; }
    };
    inst = api;
    setTimeout(preload, 2500);
    if (root.QI && root.QI.onChange) root.QI.onChange(labels);
    show();
    return api;
  }
  root.QChibi = { NAMES: NAMES, src: src, say: SAY, phrase: phrase, preload: preload, mount: mount, react: function (k, o) { if (inst) inst.react(k, o); }, instance: function () { return inst; } };
})(typeof window !== 'undefined' ? window : globalThis);

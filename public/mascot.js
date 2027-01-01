/* Animated chibi Кванти mascot for the Mini App and the website (Ludo.ai sprites, see scripts/mascot-atlas).
   Placed in normal flow (Mini App: right side of the header title row; website: footer, above the social links), never over content. idle with random blinks, happy bounce on the first open and on tap,
   falls asleep after 60 s without interaction and wakes on any interaction. Hidden with the small × (localStorage
   quanty-mascot = off; can be turned back on in Профиль / the site header). prefers-reduced-motion: one static frame.
   Pauses in a hidden tab. No sounds, no bubbles. Any failure just leaves the page without the mascot. */
(function () {
  'use strict';
  var KEY = 'quanty-mascot';
  var ATLAS = '/static/mascot-atlas.webp?v=1';
  var STILL = '/static/mascot-still.webp?v=1';
  var META = {"cell":[163,260],"cols":10,"clips":{"idle":{"start":0,"len":18,"dur":118},"blink":{"start":18,"len":6,"dur":59},"happy":{"start":24,"len":18,"dur":142},"sleep":{"start":42,"len":15,"dur":152}}};
  var SLEEP_AFTER = 60000;
  var d = document, root = d.documentElement;
  var site = !!d.querySelector('.pf-top');

  function store(op, v) { try { if (op === 'get') return localStorage.getItem(KEY); localStorage.setItem(KEY, v); } catch (e) {} return null; }
  function lang() { return root.lang === 'en' || (window.QI && QI.lang === 'en') ? 'en' : 'ru'; }
  var T = {
    ru: { pet: 'Кванти — нажми, чтобы порадовать', hide: 'Скрыть маскота', show: 'Показать маскота Кванти', label: 'Маскот Кванти', lead: 'Анимированный чиби в шапке Mini App' },
    en: { pet: 'Kvanti — tap to make him happy', hide: 'Hide the mascot', show: 'Show the Kvanti mascot', label: 'Kvanti mascot', lead: 'Animated chibi in the Mini App header' }
  };
  function t(k) { return T[lang()][k]; }
  function reduced() { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } }
  function off() { return store('get') === 'off'; }

  var box, cv, ctx, img = null, ready = false, failed = false;
  var clip = 'idle', frame = 0, acc = 0, last = 0, raf = 0, queue = [];
  var asleep = false, lastActive = Date.now(), greeted = false, visible = true;

  function css() {
    if (d.getElementById('qmStyle')) return;
    var s = d.createElement('style'); s.id = 'qmStyle';
    s.textContent =
      // In normal page flow, never floating over content: Mini App header (right side of the title row),
      // website footer (its own spot above the social links).
      '.qm{position:relative;flex:none;align-self:center;width:var(--qm-w,46px);height:var(--qm-h,74px);margin:0 2px 0 6px;' +
      'pointer-events:none;opacity:0;transform:translateY(6px) scale(.96);transition:opacity .35s ease,transform .35s cubic-bezier(.2,.8,.2,1)}' +
      '.qm.qm-site{--qm-w:70px;--qm-h:112px;margin:4px auto 0}' +
      '.qm.in{opacity:1;transform:none}' +
      '.qm canvas{position:absolute;inset:0;width:100%;height:100%;pointer-events:auto;cursor:pointer;touch-action:manipulation;filter:drop-shadow(0 6px 10px rgba(8,3,20,.45))}' +
      ':root[data-scheme="light"] .qm canvas{filter:drop-shadow(0 5px 8px rgba(80,40,140,.28))}' +
      '.qm canvas:focus-visible{outline:2px solid var(--accent,#a855f7);outline-offset:2px;border-radius:14px}' +
      '.qm-x{position:absolute;top:-4px;right:-12px;width:20px;height:20px;padding:0;border-radius:50%;display:grid;place-items:center;font-size:14px;line-height:1;' +
      'color:var(--muted,#a99bd0);background:var(--card,rgba(28,17,46,.72));border:1px solid var(--line2,rgba(168,85,247,.42));box-shadow:none;pointer-events:auto;opacity:0;transition:opacity .2s}' +
      '.qm:hover .qm-x,.qm:focus-within .qm-x,.qm.touch .qm-x{opacity:.85}' +
      '@media (hover:none){.qm .qm-x{opacity:.7}}' +
      '.qm-x:hover{color:var(--text,#f1ebff);filter:none}' +
      '.qm-hide{display:none!important}' +
      'body:has(.gview:not([hidden])) .qm,body:has(.pf-view:not([hidden])) .qm,body:has(#splash) .qm,body:has(.qls) .qm{opacity:0;pointer-events:none}' +
      'body:has(.gview:not([hidden])) .qm canvas,body:has(.pf-view:not([hidden])) .qm canvas{pointer-events:none}' +
      '.qm-toggle{flex:none;width:38px;height:38px;padding:3px;border-radius:12px;background:var(--card,rgba(28,17,46,.72));border:1px solid var(--line2,rgba(168,85,247,.42));box-shadow:none;display:grid;place-items:center;overflow:hidden}' +
      '.qm-toggle img{width:100%;height:100%;object-fit:contain;object-position:center top;transition:opacity .2s,filter .2s}' +
      '.qm-toggle[aria-pressed="false"] img{opacity:.4;filter:grayscale(1)}' +
      '@media (max-width:380px){.qm{--qm-w:42px;--qm-h:67px}.qm.qm-site{--qm-w:62px;--qm-h:99px}}' +
      '@media (max-height:480px){.qm:not(.qm-site){--qm-w:38px;--qm-h:60px}}' +
      '@media (prefers-reduced-motion:reduce){.qm{transition:none}}';
    d.head.appendChild(s);
  }

  function tgSafe() {
    try {
      var tw = window.Telegram && Telegram.WebApp; if (!tw) return;
      var a = tw.safeAreaInset || {}, c = tw.contentSafeAreaInset || {};
      root.style.setProperty('--tg-safe-bottom', ((a.bottom || 0) + (c.bottom || 0)) + 'px');
      root.style.setProperty('--tg-safe-right', ((a.right || 0) + (c.right || 0)) + 'px');
    } catch (e) {}
  }

  function build() {
    box = d.createElement('div'); box.className = 'qm' + (site ? ' qm-site' : ''); box.id = 'qMascot';
    cv = d.createElement('canvas'); cv.setAttribute('role', 'button'); cv.tabIndex = 0; cv.setAttribute('aria-label', t('pet'));
    var x = d.createElement('button'); x.type = 'button'; x.className = 'qm-x'; x.setAttribute('aria-label', t('hide')); x.title = t('hide'); x.textContent = '\u00d7';
    box.appendChild(cv); box.appendChild(x);
    var host = site ? d.querySelector('.pf-foot') : d.querySelector('#app > header.top .top-row');
    if (site && host) host.insertBefore(box, host.firstChild); else if (host) host.appendChild(box); else d.body.appendChild(box);
    ctx = cv.getContext('2d');
    cv.addEventListener('click', function () { pet(); });
    cv.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pet(); } });
    x.addEventListener('click', function (e) { e.stopPropagation(); setOff(true); });
    if (matchMedia('(hover:none)').matches) box.classList.add('touch');
  }

  function sizeCanvas() {
    var r = cv.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 3);
    var w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  }

  function draw() {
    if (!ctx || !box) return;
    sizeCanvas();
    ctx.clearRect(0, 0, cv.width, cv.height);
    var cw = META.cell[0], ch = META.cell[1];
    if (reduced() || !ready) {
      if (stillImg && stillImg.complete && stillImg.naturalWidth) {
        var sw = stillImg.naturalWidth, sh = stillImg.naturalHeight, k = Math.min(cv.width / cw, cv.height / ch);
        ctx.drawImage(stillImg, (cv.width - sw * k * (cw / sw)) / 2 + 0, cv.height - sh * k, sw * k, sh * k);
      } else if (ready) drawCell(0);
      return;
    }
    var c = META.clips[clip];
    drawCell(c.start + Math.min(frame, c.len - 1));
  }
  function drawCell(i) {
    var cw = META.cell[0], ch = META.cell[1], cols = META.cols;
    var k = Math.min(cv.width / cw, cv.height / ch), dw = cw * k, dh = ch * k;
    ctx.drawImage(img, (i % cols) * cw, Math.floor(i / cols) * ch, cw, ch, (cv.width - dw) / 2, cv.height - dh, dw, dh);
  }
  var stillImg = null;

  function setClip(name, then) { clip = name; frame = 0; acc = 0; queue = then ? [then] : []; }
  function advance() {
    var c = META.clips[clip];
    frame++;
    if (frame >= c.len) {
      if (clip === 'idle' || clip === 'sleep') frame = 0;
      else { var next = queue.shift() || (asleep ? 'sleep' : 'idle'); clip = next; frame = 0; }
    }
  }
  function loop(ts) {
    raf = 0;
    if (!visible || !box || box.classList.contains('qm-hide')) return;
    if (!last) last = ts;
    var dt = Math.min(250, ts - last); last = ts;
    if (!asleep && Date.now() - lastActive > SLEEP_AFTER) goSleep();
    if (ready) {
      acc += dt;
      var dur = META.clips[clip].dur;
      var guard = 0;
      while (acc >= dur && guard++ < 10) { acc -= dur; advance(); }
      // random blink during idle
      if (clip === 'idle' && frame === 0 && Math.random() < dt / 3800) setClip('blink');
    }
    draw();
    raf = requestAnimationFrame(loop);
  }
  function start() {
    if (raf || reduced() || !visible) { if (reduced()) draw(); return; }
    last = 0; raf = requestAnimationFrame(loop);
  }
  function stop() { if (raf) cancelAnimationFrame(raf); raf = 0; }

  function goSleep() { if (asleep) return; asleep = true; if (ready) setClip('sleep'); }
  function wake() {
    lastActive = Date.now();
    if (asleep) { asleep = false; if (ready && !reduced()) setClip('happy'); }
  }
  function pet() {
    lastActive = Date.now();
    if (asleep) { asleep = false; }
    if (ready && !reduced()) setClip('happy');
    try { var tw = window.Telegram && Telegram.WebApp; if (tw && tw.HapticFeedback) tw.HapticFeedback.impactOccurred('light'); } catch (e) {}
  }

  function loadAssets() {
    if (img || failed) return;
    stillImg = new Image(); stillImg.decoding = 'async';
    stillImg.onload = function () { draw(); };
    stillImg.onerror = function () {};
    stillImg.src = STILL;
    if (reduced()) { show(); return; }
    img = new Image(); img.decoding = 'async';
    img.onload = function () {
      ready = true; show();
      if (!greeted) { greeted = true; setTimeout(function () { if (!asleep && clip === 'idle') setClip('happy'); }, 700); }
      start();
    };
    img.onerror = function () { failed = true; ready = false; if (stillImg && stillImg.complete && stillImg.naturalWidth) show(); else remove(); };
    img.src = ATLAS;
  }
  function show() { if (!box) return; requestAnimationFrame(function () { draw(); box.classList.add('in'); }); }
  function remove() { stop(); if (box && box.parentNode) box.parentNode.removeChild(box); box = null; }

  function mount() {
    if (box || off()) return;
    css(); tgSafe(); build();
    draw();
    loadAssets();
    if (reduced()) show();
  }

  function setOff(v) {
    store('set', v ? 'off' : 'on');
    if (v) remove(); else mount();
    paintToggles();
  }

  // toggles: site header button, Mini App profile switch (created here so the pages only load this script)
  var toggles = [];
  function paintToggles() {
    toggles.forEach(function (b) {
      var on = !off();
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.setAttribute('aria-label', on ? t('hide') : t('show')); b.title = on ? t('hide') : t('show');
      var sw = b.querySelector('.tg'); if (sw) sw.classList.toggle('on', on);
    });
  }
  function addToggles() {
    var hdr = d.querySelector('.pf-top .pf-tools');
    if (site && hdr) {
      var b = d.createElement('button'); b.type = 'button'; b.className = 'qm-toggle';
      b.innerHTML = '<img src="' + STILL + '" alt="" decoding="async" loading="lazy">';
      b.addEventListener('click', function () { setOff(!off()); });
      var decor = d.getElementById('decorBtn');
      if (decor && decor.parentNode === hdr) hdr.insertBefore(b, decor); else hdr.appendChild(b);
      toggles.push(b);
    }
    var themeCard = d.getElementById('themeCard');
    if (!site && themeCard) {
      var row = d.createElement('div'); row.className = 'switch qm-switch'; row.style.marginTop = '12px';
      row.innerHTML = '<div><b></b><p class="lead" style="margin:2px 0 0"></p></div><div class="tg" aria-hidden="true"></div>';
      var btn = d.createElement('button'); btn.type = 'button'; btn.className = 'qm-rowbtn';
      while (row.firstChild) btn.appendChild(row.firstChild);
      var wrap = d.createElement('div'); wrap.className = 'switch'; wrap.style.marginTop = '12px';
      btn.style.cssText = 'all:unset;display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;cursor:pointer;box-sizing:border-box';
      wrap.appendChild(btn); themeCard.appendChild(wrap);
      btn.addEventListener('click', function () { setOff(!off()); });
      btn.setAttribute('role', 'switch');
      toggles.push(btn);
      var paintText = function () { btn.querySelector('b').textContent = t('label'); btn.querySelector('p').textContent = t('lead'); btn.setAttribute('aria-checked', off() ? 'false' : 'true'); };
      paintText();
      btn.addEventListener('click', function () { setTimeout(paintText, 0); });
      if (window.QI && QI.onChange) QI.onChange(paintText);
    }
    paintToggles();
  }

  function activity() { wake(); }
  function init() {
    try {
      css();
      addToggles();
      ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'].forEach(function (ev) { window.addEventListener(ev, activity, { passive: true, capture: true }); });
      d.addEventListener('visibilitychange', function () { visible = !d.hidden; if (visible) { lastActive = Date.now(); start(); } else stop(); });
      window.addEventListener('resize', function () { if (box) draw(); }, { passive: true });
      try { var tw = window.Telegram && Telegram.WebApp; if (tw && tw.onEvent) { tw.onEvent('safeAreaChanged', tgSafe); tw.onEvent('contentSafeAreaChanged', tgSafe); } } catch (e) {}
      try { matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', function () { stop(); start(); draw(); }); } catch (e) {}
      if (window.MutationObserver) new MutationObserver(function () { tgSafe(); }).observe(root, { attributes: true, attributeFilter: ['data-scheme'] });
      // lazy: after load + idle
      var go = function () { if ('requestIdleCallback' in window) requestIdleCallback(mount, { timeout: 2500 }); else setTimeout(mount, 600); };
      if (d.readyState === 'complete') go(); else window.addEventListener('load', go);
    } catch (e) { /* never break the page */ }
  }
  if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', init); else init();
  window.QMascot = { setOff: setOff, isOff: off };
})();

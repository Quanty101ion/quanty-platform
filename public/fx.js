/* Animated UI layer shared by the Mini App and the website (no sounds, no libraries).
   1) live background: subtle drifting purple particles on a canvas behind the content (low CPU: ~30 fps, DPR<=1.5,
      paused in a hidden tab, one static frame with prefers-reduced-motion, colours follow light/dark);
   2) ripple on buttons and press feedback;
   3) short launch splash with the chibi Kvanti + "Quanty": once per session, <=1.5 s, tap to skip, never blocks loading;
   4) New Year decor toggle in the Mini App profile (localStorage quanty-decor, shared with the website button). */
(function () {
  'use strict';
  var d = document, root = d.documentElement;
  var site = !!d.querySelector('.pf-top');
  function reduced() { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } }
  function lang() { return root.lang === 'en' || (window.QI && QI.lang === 'en') ? 'en' : 'ru'; }
  function light() { return root.dataset.scheme === 'light'; }

  function css() {
    if (d.getElementById('qfxStyle')) return;
    var s = d.createElement('style'); s.id = 'qfxStyle';
    s.textContent =
      '.qfx-bg{position:fixed;inset:0;z-index:-1;pointer-events:none;width:100%;height:100%}' +
      /* ripple */
      '.qfx-rip{position:absolute;border-radius:50%;pointer-events:none;transform:scale(0);opacity:.55;background:radial-gradient(circle,rgba(255,255,255,.55),rgba(216,180,254,.35) 60%,transparent 72%);animation:qfxRip .55s ease-out forwards}' +
      ':root[data-scheme="light"] .qfx-rip{background:radial-gradient(circle,rgba(124,58,237,.35),rgba(168,85,247,.22) 60%,transparent 72%)}' +
      '@keyframes qfxRip{to{transform:scale(2.6);opacity:0}}' +
      '.qfx-host{position:relative;overflow:hidden}' +
      /* hover glow on desktop */
      '@media (hover:hover){button:hover,.btn:hover,.pf-item:hover,.card.hoverable:hover{box-shadow:0 8px 24px rgba(124,58,237,.38),0 0 0 1px rgba(192,132,252,.35)}' +
      '.nav button:hover,.themes button:hover{box-shadow:0 0 14px rgba(168,85,247,.35)}}' +
      '.pf-item,.card{transition:transform .18s ease,box-shadow .22s ease,border-color .2s}' +
      '@media (hover:hover){.card:hover{border-color:var(--line2)}}' +
      /* transitions 200-300 ms */
      '.tab.active{animation:qfxTab .26s cubic-bezier(.2,.7,.2,1) both}' +
      '@keyframes qfxTab{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}' +
      '.pf-view-sec{animation:qfxView .26s cubic-bezier(.2,.7,.2,1) both}' +
      '@keyframes qfxView{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}' +
      /* launch splash */
      '.qls{position:fixed;inset:0;z-index:120;display:grid;place-items:center;background:radial-gradient(120% 80% at 50% 35%,#241047 0%,#0b0716 72%);cursor:pointer;animation:qlsIn .18s ease both;transition:opacity .28s ease,visibility .28s}' +
      ':root[data-scheme="light"] .qls{background:radial-gradient(120% 80% at 50% 35%,#efe4ff 0%,#f5efff 72%)}' +
      '.qls.out{opacity:0;visibility:hidden}' +
      '.qls .in{display:flex;flex-direction:column;align-items:center;gap:10px;animation:qlsPop .5s cubic-bezier(.2,.8,.2,1) both}' +
      '.qls img{height:min(34vh,190px);width:auto;filter:drop-shadow(0 0 26px rgba(168,85,247,.55));animation:qlsBob 1.2s ease-in-out infinite}' +
      '.qls b{font-size:30px;letter-spacing:.5px;background:linear-gradient(90deg,#c084fc,#f472b6);-webkit-background-clip:text;background-clip:text;color:transparent}' +
      '.qls small{color:var(--muted,#a99bd0);font-size:12px;letter-spacing:2px;text-transform:uppercase}' +
      '@keyframes qlsIn{from{opacity:0}to{opacity:1}}@keyframes qlsPop{from{opacity:0;transform:scale(.86) translateY(10px)}to{opacity:1;transform:none}}' +
      '@keyframes qlsBob{50%{transform:translateY(-6px)}}' +
      '@media (prefers-reduced-motion:reduce){.qfx-rip,.qls,.qls .in,.qls img,.tab.active,.pf-view-sec{animation:none!important}.qls{transition:none}}';
    d.head.appendChild(s);
  }

  // ---------- 1) live background ----------
  function background() {
    var c = d.createElement('canvas'); c.className = 'qfx-bg'; c.setAttribute('aria-hidden', 'true');
    var host = d.querySelector('.bg');
    if (host) host.appendChild(c); else d.body.insertBefore(c, d.body.firstChild);
    var ctx = c.getContext && c.getContext('2d'); if (!ctx) return;
    var W = 0, H = 0, ps = [], raf = 0, lastT = 0, DPR = 1;
    function resize() {
      DPR = Math.min(window.devicePixelRatio || 1, 1.5);
      W = window.innerWidth; H = window.innerHeight;
      c.width = Math.round(W * DPR); c.height = Math.round(H * DPR);
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      var n = Math.round(Math.min(70, Math.max(22, W * H / 26000)));
      while (ps.length < n) ps.push(mk(true));
      ps.length = n;
      paint(0);
    }
    function mk(any) {
      var depth = Math.random();
      return { x: Math.random() * W, y: any ? Math.random() * H : H + 6, r: 0.7 + depth * 1.9, vy: 4 + depth * 12, ph: Math.random() * 6.28, sw: 4 + depth * 10, a: 0.25 + depth * 0.55, hue: Math.random() < 0.18 ? 'pink' : 'purple' };
    }
    function paint(dt) {
      ctx.clearRect(0, 0, W, H);
      var lt = light();
      for (var i = 0; i < ps.length; i++) {
        var p = ps[i];
        if (dt) {
          p.y -= p.vy * dt; p.ph += dt * 0.8;
          if (p.y < -8) { ps[i] = p = mk(false); }
        }
        var x = p.x + Math.sin(p.ph) * p.sw;
        var tw = 0.7 + 0.3 * Math.sin(p.ph * 1.7);
        var a = p.a * tw * (lt ? 0.55 : 1);
        ctx.beginPath();
        ctx.fillStyle = p.hue === 'pink' ? 'rgba(' + (lt ? '190,60,140,' : '244,114,182,') + a.toFixed(3) + ')' : 'rgba(' + (lt ? '109,40,217,' : '192,132,252,') + a.toFixed(3) + ')';
        ctx.arc(x, p.y, p.r, 0, 6.2832);
        ctx.fill();
        if (p.r > 1.8 && !lt) { ctx.beginPath(); ctx.fillStyle = 'rgba(168,85,247,' + (a * 0.18).toFixed(3) + ')'; ctx.arc(x, p.y, p.r * 3, 0, 6.2832); ctx.fill(); }
      }
    }
    function tick(ts) {
      raf = 0;
      if (d.hidden) return;
      if (ts - lastT >= 32) { var dt = lastT ? Math.min(0.1, (ts - lastT) / 1000) : 0.033; lastT = ts; paint(dt); }
      raf = requestAnimationFrame(tick);
    }
    function run() {
      if (raf) cancelAnimationFrame(raf); raf = 0;
      if (reduced()) { paint(0); return; }
      if (!d.hidden) { lastT = 0; raf = requestAnimationFrame(tick); }
    }
    var rt = 0;
    window.addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(resize, 150); }, { passive: true });
    d.addEventListener('visibilitychange', run);
    try { matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', run); } catch (e) {}
    if (window.MutationObserver) new MutationObserver(function () { if (reduced() || d.hidden) paint(0); }).observe(root, { attributes: true, attributeFilter: ['data-scheme'] });
    resize(); run();
  }

  // ---------- 2) ripple ----------
  function ripple() {
    d.addEventListener('pointerdown', function (e) {
      try {
        if (reduced() || e.button) return;
        var b = e.target.closest && e.target.closest('button,.btn');
        if (!b || b.disabled || b.classList.contains('opt') || b.classList.contains('qm-x')) return;
        var r = b.getBoundingClientRect(); if (!r.width) return;
        var cs = getComputedStyle(b);
        if (cs.position === 'static') b.classList.add('qfx-host');
        else if (cs.overflow === 'visible') b.classList.add('qfx-host');
        var size = Math.max(r.width, r.height);
        var s = d.createElement('span'); s.className = 'qfx-rip';
        s.style.cssText = 'width:' + size + 'px;height:' + size + 'px;left:' + (e.clientX - r.left - size / 2) + 'px;top:' + (e.clientY - r.top - size / 2) + 'px';
        b.appendChild(s); setTimeout(function () { s.remove(); }, 600);
      } catch (x) {}
    }, { passive: true });
  }

  // ---------- 3) launch splash ----------
  function splash() {
    try {
      if (/[?&]nosplash/.test(location.search)) return;
      if (!site) return; // the Mini App keeps its own boot splash (app.html), made once per session and skippable there
      var seen = false;
      try { seen = sessionStorage.getItem('quanty-launch') === '1'; sessionStorage.setItem('quanty-launch', '1'); } catch (e) {}
      if (seen) return;
      var el = d.createElement('div'); el.className = 'qls'; el.setAttribute('aria-hidden', 'true');
      el.innerHTML = '<div class="in"><img src="/static/mascot-still.webp?v=1" alt="" decoding="async"><b>Quanty</b><small>family</small></div>';
      d.body.appendChild(el);
      var gone = false;
      var hide = function () { if (gone) return; gone = true; el.classList.add('out'); setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 300); };
      el.addEventListener('pointerdown', hide);
      el.addEventListener('click', hide);
      setTimeout(hide, reduced() ? 700 : 1150);
      setTimeout(hide, 1500);
      var im = el.querySelector('img'); im.onerror = function () { im.style.display = 'none'; };
    } catch (e) {}
  }

  // ---------- 4) New Year decor toggle in the Mini App ----------
  function decorToggle() {
    var themeCard = d.getElementById('themeCard');
    if (site || !themeCard) return;
    var btn = d.createElement('button'); btn.type = 'button'; btn.id = 'decorTg'; btn.setAttribute('role', 'switch');
    btn.className = 'switch'; btn.style.cssText = 'display:flex;width:100%;margin-top:12px;padding:0;border:0;background:transparent;color:inherit;text-align:left;box-shadow:none;font:inherit;filter:none';
    btn.innerHTML = '<div><b></b><p class="lead" style="margin:2px 0 0"></p></div><div class="tg" aria-hidden="true"></div>';
    themeCard.appendChild(btn);
    function on() { return !!d.getElementById('seasonFx') || !!d.getElementById('seasonGarland') || !!root.getAttribute('data-season'); }
    function paint() {
      var v = on(), en = lang() === 'en';
      btn.querySelector('b').textContent = en ? 'New Year decor' : 'Новогодний декор';
      btn.querySelector('p').textContent = en ? 'Snow and garland, on by itself Dec 15 - Jan 15' : 'Снег и гирлянда, сам включается 15 дек - 15 янв';
      btn.querySelector('.tg').classList.toggle('on', v);
      btn.setAttribute('aria-checked', v ? 'true' : 'false');
    }
    btn.addEventListener('click', function () {
      try { localStorage.setItem('quanty-decor', on() ? 'off' : 'on'); } catch (e) {}
      if (window.QSeason) QSeason.refresh();
      setTimeout(paint, 0);
    });
    if (window.QSeason && QSeason.reload) { /* season loads async */ }
    setTimeout(paint, 800); setTimeout(paint, 2500);
    if (window.QI && QI.onChange) QI.onChange(paint);
    window.QDecorPaint = paint;
  }

  function init() {
    try { css(); splash(); background(); ripple(); decorToggle(); } catch (e) {}
  }
  if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', init); else init();
})();

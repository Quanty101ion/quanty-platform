/* Owner card: crops 4:5 (1080×1350) and 1:1 for VK / Instagram. Pick an art, mark head and tail (tap = point, drag = box),
   download or send to the bot. No auto-posting anywhere. */
(function () {
  var L = {
    ru: { pick: 'Выбери арт', hint: 'Коснись картинки, чтобы отметить точку, или проведи рамку вокруг головы и хвоста. Рамки показывают кадр 4:5 и 1:1.', send: 'Прислать в бот', sendFit: 'Прислать целиком (fit)', dl45: 'Скачать 4:5', dl11: 'Скачать 1:1', reset: 'Сбросить фокус',
      focus: 'Фокус задан', auto: 'Авто-кадр (может не поймать хвост — задай рамку или бери fit)', sent: 'Отправлено в бот', err: 'Ошибка', none: 'Пока нет опубликованных артов.', load: 'Не удалось загрузить', note: 'Источник — копия арта в Telegram (до 1280 px по длинной стороне), меньше 1080 px растягивается.' },
    en: { pick: 'Pick an art', hint: 'Tap the image to mark a point, or drag a box around head and tail. The frames show the 4:5 and 1:1 crops.', send: 'Send to bot', sendFit: 'Send whole art (fit)', dl45: 'Download 4:5', dl11: 'Download 1:1', reset: 'Reset focus',
      focus: 'Focus set', auto: 'Auto crop (may miss the tail: set a box or use fit)', sent: 'Sent to the bot', err: 'Error', none: 'No published arts yet.', load: 'Could not load', note: 'Source is the Telegram copy of the art (up to 1280 px on the long side); anything under 1080 px is upscaled.' }
  };
  function D() { return L[(window.QI && QI.lang === 'en') ? 'en' : 'ru']; }
  function tr(k) { return D()[k] || k; }
  function headers(json) {
    var h = json ? { 'content-type': 'application/json' } : {};
    var init = window.Telegram && Telegram.WebApp && Telegram.WebApp.initData;
    if (init) h['x-telegram-init-data'] = init;
    var tok = localStorage.getItem('quantyAdmin');
    if (tok) h.authorization = 'Bearer ' + tok;
    return h;
  }
  function el(tag, attrs, html) { var n = document.createElement(tag); for (var k in (attrs || {})) n.setAttribute(k, attrs[k]); if (html != null) n.innerHTML = html; return n; }
  function e(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function mount(root) {
    var cur = null, plan = null, drag = null;
    root.innerHTML = '<p class="muted"><small>' + e(tr('hint')) + '</small></p><div data-r="grid" style="display:flex;gap:6px;overflow-x:auto;padding:4px 0"></div><div data-r="stage"></div><p class="muted"><small>' + e(tr('note')) + '</small></p>';
    var grid = root.querySelector('[data-r=grid]'), stage = root.querySelector('[data-r=stage]');
    function toast(t) { try { if (window.toast) return window.toast(t); } catch (x) {} alert(t); }
    function loadList() {
      fetch('/api/gallery?page=1', { headers: headers() }).then(function (r) { return r.json(); }).then(function (d) {
        var arts = (d.arts || []).filter(function (a) { return a.hasImage; });
        grid.innerHTML = arts.length ? '' : '<span class="muted">' + e(tr('none')) + '</span>';
        arts.forEach(function (a) {
          var b = el('button', { type: 'button', class: 'ghost small', 'data-art': a.id, style: 'padding:0;border:2px solid transparent;flex:0 0 auto' }, '<img src="' + e(a.thumb) + '" alt="#' + a.id + '" style="height:72px;display:block;border-radius:8px" loading="lazy">');
          grid.appendChild(b);
        });
      }).catch(function () { grid.innerHTML = '<span class="muted">' + e(tr('load')) + '</span>'; });
    }
    function winBox(w, name, color) {
      var s = plan.width;
      return '<div style="position:absolute;box-sizing:border-box;border:2px solid ' + color + ';left:' + (w.left / s * 100) + '%;top:' + (w.top / plan.height * 100) + '%;width:' + (w.width / s * 100) + '%;height:' + (w.height / plan.height * 100) + '%;pointer-events:none"><b style="position:absolute;left:2px;top:0;font-size:11px;color:' + color + ';text-shadow:0 0 3px #000">' + name + '</b></div>';
    }
    function paint() {
      if (!cur || !plan) { stage.innerHTML = ''; return; }
      var f = plan.focus, w = plan.windows;
      var focusHtml = f ? '<div style="position:absolute;box-sizing:border-box;border:2px dashed #fff;left:' + (f.x0 * 100) + '%;top:' + (f.y0 * 100) + '%;width:' + Math.max((f.x1 - f.x0) * 100, 1.2) + '%;height:' + Math.max((f.y1 - f.y0) * 100, 1.2) + '%;pointer-events:none"></div>' : '';
      stage.innerHTML = '<div data-r="img" style="position:relative;max-width:360px;margin:8px auto;touch-action:none;user-select:none"><img src="/api/gallery/' + cur + '/image" alt="" style="width:100%;display:block;border-radius:10px">' + winBox(w['4x5'], '4:5', '#ffd23f') + winBox(w['1x1'], '1:1', '#3fe0ff') + focusHtml + '</div>' +
        '<p class="muted"><small>' + e(f ? tr('focus') : tr('auto')) + '</small></p>' +
        '<div class="form" style="flex-wrap:wrap"><button class="small" data-c="send">' + e(tr('send')) + '</button><button class="ghost small" data-c="sendfit">' + e(tr('sendFit')) + '</button><button class="ghost small" data-c="dl45">' + e(tr('dl45')) + '</button><button class="ghost small" data-c="dl11">' + e(tr('dl11')) + '</button><button class="ghost small" data-c="reset">' + e(tr('reset')) + '</button></div>';
    }
    function loadPlan() { return fetch('/api/admin/arts/' + cur + '/crops', { headers: headers() }).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.status); return j; }); }).then(function (j) { plan = j.plan; paint(); }).catch(function (x) { stage.innerHTML = '<p class="muted">' + e(tr('err') + ': ' + x.message) + '</p>'; }); }
    function post(path, body) { return fetch('/api/admin/arts/' + cur + path, { method: 'POST', headers: headers(true), body: JSON.stringify(body || {}) }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); }); }
    function download(ratio) {
      fetch('/api/admin/arts/' + cur + '/crop?ratio=' + ratio, { headers: headers() }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.blob(); }).then(function (b) {
        var a = el('a', { href: URL.createObjectURL(b), download: 'quanty-art-' + cur + '-' + ratio + '.jpg' }); document.body.appendChild(a); a.click(); a.remove();
      }).catch(function (x) { toast(tr('err') + ': ' + x.message); });
    }
    grid.addEventListener('click', function (ev) { var b = ev.target.closest('[data-art]'); if (!b) return; cur = Number(b.dataset.art); plan = null; grid.querySelectorAll('[data-art]').forEach(function (n) { n.style.borderColor = n === b ? '#ffd23f' : 'transparent'; }); loadPlan(); });
    stage.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-c]'); if (!b) return; var c = b.dataset.c;
      if (c === 'dl45') return download('4x5'); if (c === 'dl11') return download('1x1');
      if (c === 'reset') return fetch('/api/admin/arts/' + cur + '/focus', { method: 'DELETE', headers: headers() }).then(loadPlan);
      post('/crops/send', { mode: c === 'sendfit' ? 'fit' : 'smart' }).then(function (x) { toast(x.ok ? tr('sent') + ' ✅' : tr('err') + ': ' + (x.j.error || '')); });
    });
    function pos(ev, box) { var r = box.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)) }; }
    stage.addEventListener('pointerdown', function (ev) { var box = ev.target.closest('[data-r=img]'); if (!box) return; drag = { box: box, a: pos(ev, box) }; box.setPointerCapture && box.setPointerCapture(ev.pointerId); });
    stage.addEventListener('pointerup', function (ev) {
      if (!drag) return; var d = drag; drag = null; var b = pos(ev, d.box), a = d.a;
      var body = Math.abs(b.x - a.x) < 0.03 && Math.abs(b.y - a.y) < 0.03 ? { x: a.x, y: a.y } : { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
      post('/focus', body).then(function (x) { if (!x.ok) toast(tr('err') + ': ' + (x.j.error || '')); loadPlan(); });
    });
    var seen = false;
    setInterval(function () { var vis = root.offsetParent !== null; if (vis && !seen) loadList(); seen = vis; }, 1500);
  }
  function start() { var r = document.getElementById('ownerCrops'); if (r) mount(r); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

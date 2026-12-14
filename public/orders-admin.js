/* Owner card: art-order intake switch (open / closed). GET and POST /api/admin/orders/intake.
   Used by the Mini App admin tab (public/app.html) and the dashboard admin (public/index.html). */
(function () {
  var L = {
    ru: { title: 'Приём заказов', open: 'открыт', closed: 'закрыт', toOpen: 'Открыть приём заказов', toClose: 'Закрыть приём заказов',
      leadOpen: 'Заказчики могут отправлять новые заказы через Mini App.', leadClosed: 'Новые заказы не принимаются: заказчики видят «⛔ Заказы временно не принимаются», сервер отклоняет новые заказы.',
      saved: 'Сохранено', err: 'Ошибка', load: 'Не удалось загрузить' },
    en: { title: 'Order intake', open: 'open', closed: 'closed', toOpen: 'Open order intake', toClose: 'Close order intake',
      leadOpen: 'Customers can send new orders through the Mini App.', leadClosed: 'New orders are not accepted: customers see “Orders are temporarily closed”, and the server refuses new orders.',
      saved: 'Saved', err: 'Error', load: 'Could not load' }
  };
  function lg() { return (window.QI && QI.lang === 'en') ? 'en' : 'ru'; }
  function D() { return L[lg()]; }
  function e(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function headers() {
    var h = { 'content-type': 'application/json' };
    var init = window.Telegram && Telegram.WebApp && Telegram.WebApp.initData;
    if (init) h['x-telegram-init-data'] = init;
    var tok = localStorage.getItem('quantyAdmin'); if (tok) h.authorization = 'Bearer ' + tok;
    return h;
  }
  function mount(el) {
    var data = null, busy = false;
    function paint() {
      var d = D(), open = !!(data && data.accepting);
      el.innerHTML = '<div class="switch"><div><b id="intakeState">' + e(d.title) + ': <span class="pill intake-pill ' + (open ? 'open' : 'closed') + '">' + (open ? '✅ ' : '⛔ ') + e(open ? d.open : d.closed) + '</span></b>' +
        '<p class="lead" style="margin:4px 0 0">' + e(open ? d.leadOpen : d.leadClosed) + '</p></div>' +
        '<div class="tg' + (open ? ' on' : '') + '" id="intakeTg" role="switch" aria-checked="' + open + '" aria-label="' + e(d.title) + '" tabindex="0"></div></div>' +
        '<div class="form" style="margin-top:10px"><button class="' + (open ? 'danger ' : '') + 'small" type="button" data-intake="toggle"' + (busy ? ' disabled' : '') + '>' + e(open ? d.toClose : d.toOpen) + '</button></div>';
    }
    function load() { return fetch('/api/admin/orders/intake', { headers: headers(), cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : Promise.reject(); }).then(function (j) { data = j; paint(); }).catch(function () { if (!data) el.innerHTML = '<p class="muted">' + e(D().load) + '</p>'; }); }
    function toggle() {
      if (busy || !data) return;
      busy = true; paint();
      fetch('/api/admin/orders/intake', { method: 'POST', headers: headers(), body: JSON.stringify({ accepting: !data.accepting }) })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (x) { busy = false; if (x.ok) { data = x.j; paint(); try { window.dispatchEvent(new CustomEvent('quanty-intake', { detail: data })); } catch (e2) {} } else { paint(); alert(D().err + ': ' + (x.j.error || '')); } })
        .catch(function () { busy = false; paint(); alert(D().err); });
    }
    el.addEventListener('click', function (ev) { if (ev.target.closest('[data-intake=toggle]') || ev.target.closest('#intakeTg')) toggle(); });
    el.addEventListener('keydown', function (ev) { if ((ev.key === ' ' || ev.key === 'Enter') && ev.target.closest('#intakeTg')) { ev.preventDefault(); toggle(); } });
    if (window.QI && QI.onChange) QI.onChange(function () { if (data) paint(); });
    var seen = false; setInterval(function () { var vis = el.offsetParent !== null; if (vis && !seen) load(); seen = vis; }, 1500);
    load();
    window.__ordersIntakeReload = load;
  }
  function start() { var el = document.getElementById('ordersIntake'); if (el) mount(el); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

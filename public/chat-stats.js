/* Owner card: general chat stats (read-only, GET /api/admin/chatstats). Owner-only: sends Telegram initData. */
(function () {
  var L = {
    ru: { title: 'Статистика общего чата', msgs: 'сообщений', active: 'активных', joins: 'новых', pass: 'капча пройдена', fail: 'капча не пройдена', top: 'Топ недели', topAll: 'Топ за всё время', total: 'За 14 дней', day: 'День', off: 'Сбор выключен (флаги CHAT_STATS, CHAT_ACTIVITY)', none: 'Пока нет данных', load: 'Не удалось загрузить', refresh: 'Обновить' },
    en: { title: 'General chat stats', msgs: 'messages', active: 'active', joins: 'new', pass: 'captcha passed', fail: 'captcha failed', top: 'Top this week', topAll: 'Top all time', total: 'Last 14 days', day: 'Day', off: 'Collection is off (flags CHAT_STATS, CHAT_ACTIVITY)', none: 'No data yet', load: 'Could not load', refresh: 'Refresh' }
  };
  function D() { return L[(window.QI && QI.lang === 'en') ? 'en' : 'ru']; }
  function e(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function headers() { var h = {}; var i = window.Telegram && Telegram.WebApp && Telegram.WebApp.initData; if (i) h['x-telegram-init-data'] = i; return h; }
  function top(list) { return list.length ? list.map(function (r, i) { return '<div class="admin-row"><span>' + (i + 1) + '. ' + e(r.name || '—') + '</span><b>' + e(r.n) + '</b></div>'; }).join('') : '<p class="muted">' + e(D().none) + '</p>'; }
  function paint(el, d) {
    var t = D(), max = 1;
    d.days.forEach(function (r) { if (r.messages > max) max = r.messages; });
    var rows = d.days.slice().reverse().map(function (r) {
      return '<div class="admin-row"><span>' + e(r.day.slice(5)) + '</span><span style="flex:1;margin:0 8px"><span style="display:block;height:8px;border-radius:4px;background:var(--accent,#9b6bff);width:' + Math.round(r.messages / max * 100) + '%"></span></span>' +
        '<small class="muted">' + r.messages + ' ' + e(t.msgs) + ' · ' + r.active + ' ' + e(t.active) + ' · +' + r.joins + ' ' + e(t.joins) + ' · ✅' + r.captchaPass + ' ❌' + r.captchaFail + '</small></div>';
    }).join('');
    var off = (!d.enabled.stats || !d.enabled.activity) ? '<p class="muted"><small>' + e(t.off) + '</small></p>' : '';
    el.innerHTML = off + '<div class="admin-row"><span>' + e(t.total) + '</span><span><b>' + d.totals.messages + '</b> ' + e(t.msgs) + ' · <b>' + d.totals.joins + '</b> ' + e(t.joins) + ' · ✅ <b>' + d.totals.captchaPass + '</b> · ❌ <b>' + d.totals.captchaFail + '</b></span></div>' + rows +
      '<h3 style="margin-top:14px">' + e(t.top) + '</h3>' + top(d.topWeek) + '<h3 style="margin-top:14px">' + e(t.topAll) + '</h3>' + top(d.topAll) +
      '<div style="margin-top:10px"><button class="ghost small" data-cs="refresh">' + e(t.refresh) + '</button></div>';
  }
  function mount(el) {
    var last = null;
    function load() {
      return fetch('/api/admin/chatstats', { headers: headers() }).then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) { if (d) { last = d; paint(el, d); } else if (!last) el.innerHTML = '<p class="muted">' + e(D().load) + '</p>'; })
        .catch(function () { if (!last) el.innerHTML = '<p class="muted">' + e(D().load) + '</p>'; });
    }
    el.addEventListener('click', function (ev) { if (ev.target.closest('[data-cs=refresh]')) load(); });
    if (window.QI && QI.onChange) QI.onChange(function () { if (last) paint(el, last); });
    var seen = false;
    setInterval(function () { var vis = el.offsetParent !== null; if (vis && !seen) load(); seen = vis; }, 1500);
    load();
  }
  function start() { var el = document.getElementById('ownerChatStats'); if (el) mount(el); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

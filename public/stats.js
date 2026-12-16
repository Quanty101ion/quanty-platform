/* Owner card: subscribers, reach and reactions (GET /api/admin/stats-overview). Only real numbers; null = "нет данных". */
(function () {
  var L = {
    ru: { lead: 'Только реальные данные из API и базы Hub. «нет данных» — источник не подключён или API это не отдаёт.', refresh: 'Обновить',
      nodata: 'нет данных', period: 'Посты и реакции за {d} дн.', updated: 'Обновлено', d7: 'за 7 дн.', d30: 'за 30 дн.', err: 'Не удалось загрузить статистику',
      m: { subscribers: 'подписчики', posts: 'посты', views: 'просмотры', reactions: 'реакции', notifySubscribers: 'подписаны на уведомления', miniAppProfiles: 'профили Mini App',
        likes: 'лайки в галерее', comments: 'комментарии', members: 'участники', followers: 'читатели', likesGiven: 'лайков поставлено', value: 'значение', messages: 'сообщения', active: 'активные участники' } },
    en: { lead: 'Real numbers only, from APIs and the Hub database. "no data" means the source is not connected or the API does not provide it.', refresh: 'Refresh',
      nodata: 'no data', period: 'Posts and reactions, last {d} days', updated: 'Updated', d7: '7 days', d30: '30 days', err: 'Could not load stats',
      m: { subscribers: 'subscribers', posts: 'posts', views: 'views', reactions: 'reactions', notifySubscribers: 'notification subscribers', miniAppProfiles: 'Mini App profiles',
        likes: 'gallery likes', comments: 'comments', members: 'members', followers: 'followers', likesGiven: 'likes given', value: 'value', messages: 'messages', active: 'active people' } }
  };
  function D() { return L[(window.QI && QI.lang === 'en') ? 'en' : 'ru']; }
  function tr(k, v) { var s = D()[k] || k; if (v) for (var n in v) s = s.replace('{' + n + '}', v[n]); return s; }
  function e(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function num(n) { return Number(n).toLocaleString(window.QI && QI.lang === 'en' ? 'en-GB' : 'ru-RU'); }
  function delta(n) { if (n == null) return ''; return (n > 0 ? '+' : '') + num(n); }
  function headers() {
    var h = {};
    var init = window.Telegram && Telegram.WebApp && Telegram.WebApp.initData;
    if (init) h['x-telegram-init-data'] = init;
    var tok = localStorage.getItem('quantyAdmin');
    if (tok) h.authorization = 'Bearer ' + tok;
    return h;
  }
  function paint(el, d) {
    var names = D().m;
    var cards = d.channels.map(function (c) {
      var rows = Object.keys(c.metrics).map(function (k) {
        var m = c.metrics[k];
        var g = d.growth[c.key + '.' + k];
        var gl = g ? ' <small class="muted">' + [g.d7 != null ? delta(g.d7) + ' ' + tr('d7') : '', g.d30 != null ? delta(g.d30) + ' ' + tr('d30') : ''].filter(Boolean).join(' · ') + '</small>' : '';
        var v = m.value == null ? '<span class="muted">' + e(tr('nodata')) + '</span>' : '<b>' + num(m.value) + '</b>';
        return '<div class="admin-row" style="align-items:flex-start"><span>' + e(names[k] || k) + (m.note ? '<br><small class="muted">' + e(m.note) + '</small>' : '') + '</span><span style="text-align:right">' + v + gl + '</span></div>';
      }).join('');
      return '<div style="border:1px solid var(--line);border-radius:14px;padding:10px 12px;background:var(--card2)"><b>' + e(c.title) + '</b> <span class="pill ' + (c.connected ? 'on' : 'off') + '" style="margin-left:4px">' + (c.connected ? '●' : '○') + '</span>' + rows + '</div>';
    }).join('');
    el.innerHTML = '<p class="lead">' + e(tr('lead')) + '</p>' +
      '<div style="display:grid;gap:10px;grid-template-columns:repeat(auto-fill,minmax(250px,1fr))">' + cards + '</div>' +
      '<p class="muted">' + e(tr('period', { d: d.periodDays })) + ' · ' + e(tr('updated')) + ': ' + e(new Date(d.generatedAt).toLocaleString(window.QI && QI.lang === 'en' ? 'en-GB' : 'ru-RU', { timeZone: 'Asia/Yekaterinburg' })) + ' (UTC+5)</p>' +
      '<div class="form"><button class="ghost small" data-stats="refresh">' + e(tr('refresh')) + '</button></div>';
  }
  function mount(el) {
    var last = null;
    function load(refresh) {
      return fetch('/api/admin/stats-overview' + (refresh ? '?refresh=1' : ''), { headers: headers() })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) { if (d) { last = d; paint(el, d); } })
        .catch(function () { if (!last) el.innerHTML = '<p class="muted">' + e(tr('err')) + '</p>'; });
    }
    el.addEventListener('click', function (ev) { var b = ev.target.closest('[data-stats=refresh]'); if (b) { b.disabled = true; load(true); } });
    if (window.QI && QI.onChange) QI.onChange(function () { if (last) paint(el, last); });
    var seen = false;
    setInterval(function () { var vis = el.offsetParent !== null; if (vis && !seen) load(false); seen = vis; }, 1500);
    load(false);
  }
  function start() { var el = document.getElementById('ownerStats'); if (el) mount(el); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

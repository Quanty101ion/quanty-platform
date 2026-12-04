/* Owner card: uptime, memory, DB size, response times per route, backups (S3, restore drill). Owner-only (initData). */
(function () {
  var L = {
    ru: { up: 'Аптайм', mem: 'Память', db: 'База', req: 'Запросов', win: 'мин', slow: 'медленных', route: 'Маршрут', bk: 'Бэкапы', last: 'Последний снимок', s3: 'S3', s3ok: 'настроен', s3no: 'не настроен — нужны', s3last: 'последняя выгрузка', drill: 'Проверка восстановления', ok: 'ок', fail: 'ошибка', never: 'ещё не было', dc: 'Discord', tg: 'Telegram', load: 'Не удалось загрузить' },
    en: { up: 'Uptime', mem: 'Memory', db: 'Database', req: 'Requests', win: 'min', slow: 'slow', route: 'Route', bk: 'Backups', last: 'Last snapshot', s3: 'S3', s3ok: 'configured', s3no: 'not configured — set', s3last: 'last upload', drill: 'Restore drill', ok: 'ok', fail: 'failed', never: 'not yet', dc: 'Discord', tg: 'Telegram', load: 'Could not load' }
  };
  function en() { return window.QI && QI.lang === 'en'; }
  function D() { return L[en() ? 'en' : 'ru']; }
  function e(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function headers() { var h = {}; var i = window.Telegram && Telegram.WebApp && Telegram.WebApp.initData; if (i) h['x-telegram-init-data'] = i; return h; }
  function when(iso) { if (!iso) return D().never; return new Date(iso).toLocaleString(en() ? 'en-GB' : 'ru-RU', { timeZone: 'Asia/Yekaterinburg', dateStyle: 'short', timeStyle: 'short' }); }
  function dur(s) { var d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return (d ? d + 'd ' : '') + h + 'h ' + m + 'm'; }
  function mb(b) { return (b / 1048576).toFixed(1) + ' MB'; }
  function row(a, b) { return '<div class="admin-row"><span>' + a + '</span><span>' + b + '</span></div>'; }
  function paint(el, m) {
    var d = D(), p = m.perf || { routes: [] }, b = m.backup || {};
    var routes = (p.routes || []).slice(0, 8).map(function (r) { return row('<code>' + e(r.route) + '</code>', r.count + ' · p50 ' + r.p50 + ' · p95 <b>' + r.p95 + '</b> ms' + (r.slow ? ' · ' + r.slow + ' ' + e(d.slow) : '')); }).join('');
    var dr = b.restoreDrill;
    el.innerHTML =
      row(e(d.up), e(dur(m.uptimeSec || 0))) + row(e(d.mem), (m.memory ? m.memory.rssMb + ' / ' + m.memory.limitMb + ' MB' : '—')) + row(e(d.db), e(mb((m.db && m.db.bytes) || 0))) +
      row(e(d.tg), e(m.telegram ? m.telegram.mode : '—')) + row(e(d.dc), e(m.discord ? m.discord.state : '—')) +
      '<h3 style="margin-top:14px">' + e(d.req) + ' (' + (p.windowMin || 15) + ' ' + e(d.win) + '): ' + (p.total || 0) + ' · p95 <b>' + (p.p95 || 0) + '</b> ms</h3>' + routes +
      '<h3 style="margin-top:14px">' + e(d.bk) + '</h3>' +
      row(e(d.last), b.last ? e(b.last.name) + ' · ' + e(mb(b.last.bytes)) : e(d.never)) +
      row(e(d.s3), b.offboxConfigured ? '✅ ' + e(d.s3ok) + ' · ' + e(d.s3last) + ': ' + e(when(b.offboxLastOkAt)) : '⚠️ ' + e(d.s3no) + ' ' + e((b.offboxMissing || []).join(', '))) +
      row(e(d.drill), dr ? (dr.ok ? '✅ ' + e(d.ok) : '❌ ' + e(d.fail) + ': ' + e(dr.error)) + ' · ' + e(when(new Date(dr.at).toISOString())) : e(d.never));
  }
  function mount(el) {
    var last = null;
    function load() {
      return fetch('/api/admin/metrics', { headers: headers() }).then(function (r) { return r.ok ? r.json() : null; })
        .then(function (m) { if (m) { last = m; paint(el, m); } else if (!last) el.innerHTML = '<p class="muted">' + e(D().load) + '</p>'; })
        .catch(function () { if (!last) el.innerHTML = '<p class="muted">' + e(D().load) + '</p>'; });
    }
    if (window.QI && QI.onChange) QI.onChange(function () { if (last) paint(el, last); });
    var seen = false;
    setInterval(function () { var vis = el.offsetParent !== null; if (vis && !seen) load(); seen = vis; }, 1500);
    load();
  }
  function start() { var el = document.getElementById('ownerMetrics'); if (el) mount(el); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

/* Owner card: art backup to the S3 bucket (GET/POST /api/admin/art-backup). Mini App (initData) and dashboard (ADMIN_TOKEN). */
(function () {
  var L = {
    ru: { lead: 'Все арты Hub в бакете. Каждый файл после загрузки читается обратно и сверяется по sha256.', off: 'Внешнее хранилище не настроено (BACKUP_S3_*).',
      total: 'Артов', ok: 'в бакете', pending: 'ждут', failing: 'с ошибкой', last: 'Последний запуск', never: 'ещё не запускался', run: 'Сохранить и проверить',
      auto: 'Авто: после ежедневного бэкапа в 04:00', autoOff: 'Авто выключено (ART_BACKUP=0)', running: 'Идёт…', done: 'Готово: загружено {u}, ошибок {f}', err: 'Ошибка' },
    en: { lead: 'Every Hub art in the bucket. Each file is read back after upload and checked by sha256.', off: 'External storage is not configured (BACKUP_S3_*).',
      total: 'Arts', ok: 'in bucket', pending: 'waiting', failing: 'failed', last: 'Last run', never: 'never ran', run: 'Back up and verify',
      auto: 'Auto: after the daily 04:00 backup', autoOff: 'Auto is off (ART_BACKUP=0)', running: 'Running…', done: 'Done: uploaded {u}, errors {f}', err: 'Error' }
  };
  function tr(k, v) { var d = L[(window.QI && QI.lang === 'en') ? 'en' : 'ru']; var s = d[k] || k; if (v) for (var n in v) s = s.replace('{' + n + '}', v[n]); return s; }
  function e(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function headers() {
    var h = {};
    var init = window.Telegram && Telegram.WebApp && Telegram.WebApp.initData;
    if (init) h['x-telegram-init-data'] = init;
    var tok = localStorage.getItem('quantyAdmin');
    if (tok) h.authorization = 'Bearer ' + tok;
    return h;
  }
  function when(iso) { if (!iso) return tr('never'); return new Date(iso).toLocaleString(window.QI && QI.lang === 'en' ? 'en-GB' : 'ru-RU', { timeZone: 'Asia/Yekaterinburg' }) + ' (UTC+5)'; }
  function paint(el, s) {
    if (!s.configured) { el.innerHTML = '<p class="lead">' + e(tr('off')) + '</p>'; return; }
    var last = s.last && s.last.at ? when(new Date(s.last.at).toISOString()) + (s.last.ok ? '' : ' · ' + e(s.last.error)) : tr('never');
    el.innerHTML = '<p class="lead">' + e(tr('lead')) + '</p>' +
      '<div class="row"><span class="pill">' + e(tr('total')) + ': ' + s.total + '</span> <span class="pill">' + e(tr('ok')) + ': ' + s.verified + '</span> ' +
      '<span class="pill">' + e(tr('pending')) + ': ' + s.pending + '</span> <span class="pill">' + e(tr('failing')) + ': ' + s.failing + '</span></div>' +
      '<p class="muted">' + e(tr('last')) + ': ' + e(last) + '<br>' + e(s.auto ? tr('auto') : tr('autoOff')) + '</p>' +
      (s.problems && s.problems.length ? '<ul class="muted">' + s.problems.map(function (p) { return '<li>' + e(p.kind + ' #' + p.id + ': ' + p.error) + '</li>'; }).join('') + '</ul>' : '') +
      '<div class="form"><button class="small" data-artbackup="run"' + (s.running ? ' disabled' : '') + '>' + e(s.running ? tr('running') : tr('run')) + '</button></div>';
  }
  function mount(el) {
    var busy = false;
    function load() {
      return fetch('/api/admin/art-backup', { headers: headers() }).then(function (r) { return r.ok ? r.json() : null; })
        .then(function (s) { if (s) paint(el, s); }).catch(function () {});
    }
    el.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-artbackup=run]');
      if (!b || busy) return;
      busy = true; b.disabled = true; b.textContent = tr('running');
      fetch('/api/admin/art-backup', { method: 'POST', headers: headers() }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (x) { if (typeof toast === 'function') toast(x.ok ? tr('done', { u: x.j.uploaded, f: x.j.failed }) : '⚠️ ' + (x.j.error || tr('err'))); })
        .catch(function () { if (typeof toast === 'function') toast('⚠️ ' + tr('err')); })
        .then(function () { busy = false; return load(); });
    });
    if (window.QI && QI.onChange) QI.onChange(load);
    var seen = false;
    setInterval(function () { var vis = el.offsetParent !== null; if (vis && !seen) load(); seen = vis; }, 1500);
    load();
  }
  function start() { var el = document.getElementById('artBackup'); if (el) mount(el); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

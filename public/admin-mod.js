/* Owner card: summary + moderation (ban / unban by Telegram ID). Owner-only: sends Telegram initData, never ADMIN_TOKEN. */
(function () {
  var L = {
    ru: { sum: 'Сводка', queue: 'Очередь', inbox: 'на одобрении', sched: 'по календарю', failed: 'с ошибкой', cal: 'отложенных постов', arts: 'арты', arts7: 'за 7 дней', errs: 'ошибок публикации за сутки', subs: 'подписчики бота', bans: 'в бане',
      mod: 'Модерация', idPh: 'Telegram ID (число)', reasonPh: 'Причина (необязательно)', hoursPh: 'Часов (пусто — навсегда)', ban: 'Забанить', unban: 'Разбанить', none: 'Банов нет.', forever: 'навсегда', until: 'до', hint: 'Только по числовому ID. Владельца и ботов банить нельзя.',
      confirmBan: 'Забанить пользователя {id}?', ok: 'Готово', err: 'Ошибка', audit: 'Последние действия', load: 'Не удалось загрузить' },
    en: { sum: 'Summary', queue: 'Queue', inbox: 'awaiting approval', sched: 'on the calendar', failed: 'failed', cal: 'scheduled posts', arts: 'arts', arts7: 'last 7 days', errs: 'publish errors in 24 h', subs: 'bot subscribers', bans: 'banned',
      mod: 'Moderation', idPh: 'Telegram ID (number)', reasonPh: 'Reason (optional)', hoursPh: 'Hours (empty = forever)', ban: 'Ban', unban: 'Unban', none: 'No bans.', forever: 'forever', until: 'until', hint: 'Numeric ID only. The owner and bots cannot be banned.',
      confirmBan: 'Ban user {id}?', ok: 'Done', err: 'Error', audit: 'Recent actions', load: 'Could not load' }
  };
  function D() { return L[(window.QI && QI.lang === 'en') ? 'en' : 'ru']; }
  function tr(k, v) { var s = D()[k] || k; if (v) for (var n in v) s = s.replace('{' + n + '}', v[n]); return s; }
  function e(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function headers() {
    var h = { 'content-type': 'application/json' };
    var init = window.Telegram && Telegram.WebApp && Telegram.WebApp.initData;
    if (init) h['x-telegram-init-data'] = init;
    return h;
  }
  function when(ms) { return new Date(ms).toLocaleString((window.QI && QI.lang === 'en') ? 'en-GB' : 'ru-RU', { timeZone: 'Asia/Yekaterinburg', dateStyle: 'short', timeStyle: 'short' }); }
  function paint(el, mod, sum) {
    var s = sum || { queue: {}, stats: {} };
    var rows = (mod.sanctions || []).filter(function (x) { return x.kind === 'ban'; }).map(function (x) {
      return '<div class="admin-row"><span><b>' + e(x.userId) + '</b> ' + e(x.name || (x.username ? '@' + x.username : '')) + '<br><small class="muted">' + e(x.reason || '') + ' · ' + (x.until ? e(tr('until')) + ' ' + e(when(x.until)) : e(tr('forever'))) + '</small></span>' +
        '<button class="ghost small" data-mod="unban" data-id="' + e(x.userId) + '">' + e(tr('unban')) + '</button></div>';
    }).join('') || '<p class="muted">' + e(tr('none')) + '</p>';
    var aud = (mod.audit || []).map(function (a) { return '<div class="muted"><small>' + e(when(a.ts)) + ' · ' + e(a.action) + ' ' + e(a.target) + (a.detail ? ' · ' + e(a.detail) : '') + '</small></div>'; }).join('');
    el.innerHTML = '<h3>' + e(tr('sum')) + '</h3>' +
      '<div class="admin-row"><span>' + e(tr('queue')) + '</span><span><b>' + (s.queue.inboxPending || 0) + '</b> ' + e(tr('inbox')) + ' · <b>' + (s.queue.inboxScheduled || 0) + '</b> ' + e(tr('sched')) + ' · <b>' + (s.queue.calendarPending || 0) + '</b> ' + e(tr('cal')) + ' · <b>' + (s.queue.inboxFailed || 0) + '</b> ' + e(tr('failed')) + '</span></div>' +
      '<div class="admin-row"><span>' + e(tr('arts')) + '</span><span><b>' + (s.stats.arts || 0) + '</b> (+' + (s.stats.arts7d || 0) + ' ' + e(tr('arts7')) + ')</span></div>' +
      '<div class="admin-row"><span>' + e(tr('subs')) + '</span><b>' + (s.stats.subscribers || 0) + '</b></div>' +
      '<div class="admin-row"><span>' + e(tr('errs')) + '</span><b>' + (s.stats.publishErrors24h || 0) + '</b></div>' +
      '<h3 style="margin-top:14px">' + e(tr('mod')) + ' <span class="pill">' + (s.stats.banned || 0) + ' ' + e(tr('bans')) + '</span></h3>' +
      '<p class="muted"><small>' + e(tr('hint')) + '</small></p>' +
      '<div class="form"><input data-f="id" inputmode="numeric" maxlength="15" placeholder="' + e(tr('idPh')) + '"><input data-f="reason" maxlength="200" placeholder="' + e(tr('reasonPh')) + '"><input data-f="hours" inputmode="numeric" maxlength="5" placeholder="' + e(tr('hoursPh')) + '">' +
      '<button class="danger small" data-mod="ban">' + e(tr('ban')) + '</button><button class="ghost small" data-mod="unban">' + e(tr('unban')) + '</button></div>' +
      rows + (aud ? '<h3 style="margin-top:14px">' + e(tr('audit')) + '</h3>' + aud : '');
  }
  function mount(el) {
    var last = null;
    function load() {
      return Promise.all([
        fetch('/api/admin/mod', { headers: headers() }).then(function (r) { return r.ok ? r.json() : null; }),
        fetch('/api/admin/summary', { headers: headers() }).then(function (r) { return r.ok ? r.json() : null; })
      ]).then(function (a) { if (a[0]) { last = a; paint(el, a[0], a[1]); } else if (!last) el.innerHTML = '<p class="muted">' + e(tr('load')) + '</p>'; })
        .catch(function () { if (!last) el.innerHTML = '<p class="muted">' + e(tr('load')) + '</p>'; });
    }
    function act(kind, userId, extra) {
      var body = Object.assign({ userId: userId }, extra || {});
      return fetch('/api/admin/mod/' + kind, { method: 'POST', headers: headers(), body: JSON.stringify(body) })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (x) { alert((x.ok ? tr('ok') : tr('err') + ': ' + (x.j.error || ''))); return load(); });
    }
    el.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-mod]'); if (!b) return;
      var f = function (n) { var i = el.querySelector('[data-f=' + n + ']'); return i ? i.value.trim() : ''; };
      var id = b.dataset.id || f('id');
      if (b.dataset.mod === 'ban') { if (!confirm(tr('confirmBan', { id: id }))) return; act('ban', id, { reason: f('reason'), hours: f('hours') }); }
      else act('unban', id);
    });
    if (window.QI && QI.onChange) QI.onChange(function () { if (last) paint(el, last[0], last[1]); });
    var seen = false;
    setInterval(function () { var vis = el.offsetParent !== null; if (vis && !seen) load(); seen = vis; }, 1500);
    load();
  }
  function start() { var el = document.getElementById('ownerMod'); if (el) mount(el); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

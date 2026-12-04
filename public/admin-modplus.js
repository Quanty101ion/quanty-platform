/* Owner card: word lists editor, moderation settings, moderation log. Owner-only: sends Telegram initData. */
(function () {
  var L = {
    ru: { words: 'Слова-фильтры', stop: 'Стоп-слова (предупреждение → мут)', bad: 'Строгий список (мат/18+ → бан)', builtIn: 'встроенных корней', add: 'Добавить', del: 'Убрать', ph: 'слово или фраза', empty: 'пусто',
      set: 'Настройки', save: 'Сохранить', reset: 'по умолч.', log: 'Журнал модерации', week: 'За 7 дней', noLog: 'Нарушений пока нет.', reason: 'Причина', word: 'Слово', load: 'Не удалось загрузить', ok: 'Готово', err: 'Ошибка',
      a: { ban: 'бан', mute: 'мут', warn: 'предупреждение', unban: 'разбан', unmute: 'мут снят', kick: 'кик', 'delete': 'удалено' } },
    en: { words: 'Word filters', stop: 'Stop words (warning → mute)', bad: 'Strict list (profanity/18+ → ban)', builtIn: 'built-in roots', add: 'Add', del: 'Remove', ph: 'word or phrase', empty: 'empty',
      set: 'Settings', save: 'Save', reset: 'default', log: 'Moderation log', week: 'Last 7 days', noLog: 'No violations yet.', reason: 'Reason', word: 'Word', load: 'Could not load', ok: 'Done', err: 'Error',
      a: { ban: 'ban', mute: 'mute', warn: 'warning', unban: 'unban', unmute: 'unmute', kick: 'kick', 'delete': 'deleted' } }
  };
  function en() { return window.QI && QI.lang === 'en'; }
  function D() { return L[en() ? 'en' : 'ru']; }
  function e(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function headers() { var h = { 'content-type': 'application/json' }; var i = window.Telegram && Telegram.WebApp && Telegram.WebApp.initData; if (i) h['x-telegram-init-data'] = i; return h; }
  function get(u) { return fetch(u, { headers: headers() }).then(function (r) { return r.ok ? r.json() : null; }); }
  function post(u, b) { return fetch(u, { method: 'POST', headers: headers(), body: JSON.stringify(b) }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); }); }
  function when(ms) { return new Date(ms).toLocaleString(en() ? 'en-GB' : 'ru-RU', { timeZone: 'Asia/Yekaterinburg', dateStyle: 'short', timeStyle: 'short' }); }
  function list(kind, rows) {
    return '<p><b>' + e(D()[kind]) + '</b></p>' + (rows.length ? rows.map(function (r) {
      return '<div class="admin-row"><code>' + e(r.word) + '</code><button class="ghost small" data-w="remove" data-l="' + kind + '" data-v="' + e(r.word) + '">' + e(D().del) + '</button></div>';
    }).join('') : '<p class="muted"><small>' + e(D().empty) + '</small></p>') +
      '<div class="form"><input data-in="' + kind + '" maxlength="60" placeholder="' + e(D().ph) + '"><button class="small" data-w="add" data-l="' + kind + '">' + e(D().add) + '</button></div>';
  }
  function paint(el, s) {
    var d = D();
    var w = s.words || { stop: [], bad: [], builtIn: 0 };
    var set = (s.settings || []).map(function (x) {
      return '<div class="admin-row"><span>' + e(en() ? x.en : x.ru) + ' <small class="muted">(' + x.min + '–' + x.max + ')</small></span><span><input data-k="' + e(x.key) + '" inputmode="numeric" style="width:80px" value="' + e(x.value) + '"> <button class="ghost small" data-k-save="' + e(x.key) + '">' + e(d.save) + '</button> <button class="ghost small" data-k-reset="' + e(x.key) + '">' + e(d.reset) + '</button></span></div>';
    }).join('');
    var wk = s.log && s.log.week ? s.log.week : { total: 0, byAction: {}, topWords: [] };
    var wkLine = Object.keys(wk.byAction).map(function (k) { return e(d.a[k] || k) + ': <b>' + wk.byAction[k] + '</b>'; }).join(' · ') +
      (wk.topWords.length ? '<br><small>' + wk.topWords.map(function (t) { return '«' + e(t.word) + '» ×' + t.n; }).join(', ') + '</small>' : '');
    var rows = (s.log && s.log.log || []).slice(0, 40).map(function (r) {
      return '<div class="muted"><small>' + e(when(r.ts)) + ' · ' + e(r.platform.toUpperCase()) + ' · <b>' + e(d.a[r.action] || r.action) + '</b> · ' + e(r.name || r.userId) +
        (r.reason ? ' · ' + e(d.reason) + ': ' + e(r.reason) : '') + (r.word ? ' · ' + e(d.word) + ': «' + e(r.word) + '»' : '') + (r.actor && r.actor !== 'auto' ? ' · ' + e(r.actor) : '') + '</small></div>';
    }).join('') || '<p class="muted">' + e(d.noLog) + '</p>';
    el.innerHTML = '<h3>' + e(d.words) + '</h3>' + list('stop', w.stop) + list('bad', w.bad) + '<p class="muted"><small>+ ' + w.builtIn + ' ' + e(d.builtIn) + '</small></p>' +
      '<h3 style="margin-top:14px">' + e(d.set) + '</h3>' + set +
      '<h3 style="margin-top:14px">' + e(d.log) + '</h3><p>' + e(d.week) + ': <b>' + wk.total + '</b>' + (wkLine ? '<br>' + wkLine : '') + '</p>' + rows;
  }
  function mount(el) {
    var last = null;
    function load() {
      return Promise.all([get('/api/admin/words'), get('/api/admin/modsettings'), get('/api/admin/modlog')]).then(function (a) {
        if (!a[0]) { if (!last) el.innerHTML = '<p class="muted">' + e(D().load) + '</p>'; return; }
        last = { words: a[0], settings: a[1] && a[1].settings, log: a[2] }; paint(el, last);
      }).catch(function () { if (!last) el.innerHTML = '<p class="muted">' + e(D().load) + '</p>'; });
    }
    function done(x) { if (!x.ok) alert(D().err + ': ' + (x.j.error || '')); return load(); }
    el.addEventListener('click', function (ev) {
      var b = ev.target.closest('button'); if (!b) return;
      if (b.dataset.w) {
        var word = b.dataset.v || (el.querySelector('[data-in=' + b.dataset.l + ']') || {}).value || '';
        if (!word.trim()) return;
        post('/api/admin/words', { list: b.dataset.l, op: b.dataset.w, word: word.trim() }).then(done);
      } else if (b.dataset.kSave) {
        var i = el.querySelector('[data-k="' + b.dataset.kSave + '"]');
        post('/api/admin/modsettings', { key: b.dataset.kSave, value: i ? i.value.trim() : '' }).then(done);
      } else if (b.dataset.kReset) post('/api/admin/modsettings', { key: b.dataset.kReset, value: 'default' }).then(done);
    });
    if (window.QI && QI.onChange) QI.onChange(function () { if (last) paint(el, last); });
    var seen = false;
    setInterval(function () { var vis = el.offsetParent !== null; if (vis && !seen) load(); seen = vis; }, 1500);
    load();
  }
  function start() { var el = document.getElementById('ownerModPlus'); if (el) mount(el); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

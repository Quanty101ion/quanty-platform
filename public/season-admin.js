/* Owner card: seasonal look mode (off / auto by calendar / manual theme). GET and POST /api/admin/season. */
(function () {
  var L = {
    ru: { lead: 'Снег, гирлянды и другие украшения Mini App и сезонные строки бота. По умолчанию выключено.', mode: 'Режим', off: 'Выключено', auto: 'Авто (по календарю, Екб)', save: 'Сохранить', saved: 'Сохранено', err: 'Ошибка',
      cal: 'По календарю сейчас', eff: 'Сейчас показано', none: 'ничего', next: 'Следующая смена', load: 'Не удалось загрузить' },
    en: { lead: 'Snow, garlands and other Mini App decorations plus the bot\'s seasonal lines. Off by default.', mode: 'Mode', off: 'Off', auto: 'Auto (calendar, Yekaterinburg)', save: 'Save', saved: 'Saved', err: 'Error',
      cal: 'Calendar says', eff: 'Showing now', none: 'nothing', next: 'Next change', load: 'Could not load' }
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
    var data = null;
    function paint() {
      var d = D(), s = data;
      var opts = ['off', 'auto'].map(function (k) { return [k, d[k]]; }).concat(s.themes.map(function (t) { return [t.key, t.name[lg()]]; }));
      var eff = s.effective ? s.themes.filter(function (t) { return t.key === s.effective; })[0].name[lg()] : d.none;
      el.innerHTML = '<p class="lead">' + e(d.lead) + '</p>' +
        '<div class="form"><label>' + e(d.mode) + ' <select data-s="mode">' + opts.map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === s.mode ? ' selected' : '') + '>' + e(o[1]) + '</option>'; }).join('') + '</select></label><button class="small" data-s="save">' + e(d.save) + '</button></div>' +
        '<div class="admin-row"><span>' + e(d.cal) + '</span><b>' + e(s.calendarName[lg()]) + '</b></div>' +
        '<div class="admin-row"><span>' + e(d.eff) + '</span><b>' + e(eff) + '</b></div>' +
        (s.next ? '<div class="admin-row"><span>' + e(d.next) + '</span><span>' + e(s.next.name[lg()]) + ' · ' + e(new Date(s.next.at).toLocaleDateString(lg() === 'en' ? 'en-GB' : 'ru-RU', { timeZone: 'Asia/Yekaterinburg' })) + '</span></div>' : '');
    }
    function load() { return fetch('/api/admin/season', { headers: headers() }).then(function (r) { return r.ok ? r.json() : Promise.reject(); }).then(function (j) { data = j; paint(); }).catch(function () { if (!data) el.innerHTML = '<p class="muted">' + e(D().load) + '</p>'; }); }
    el.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-s=save]'); if (!b) return;
      var mode = el.querySelector('[data-s=mode]').value;
      fetch('/api/admin/season', { method: 'POST', headers: headers(), body: JSON.stringify({ mode: mode }) }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); }).then(function (x) {
        if (x.ok) { data = x.j; paint(); try { sessionStorage.removeItem('quanty-season'); if (window.QSeason) QSeason.reload(); } catch (e2) {} alert(D().saved); } else alert(D().err + ': ' + (x.j.error || ''));
      });
    });
    if (window.QI && QI.onChange) QI.onChange(function () { if (data) paint(); });
    var seen = false; setInterval(function () { var vis = el.offsetParent !== null; if (vis && !seen) load(); seen = vis; }, 1500);
    load();
  }
  function start() { var el = document.getElementById('ownerSeason'); if (el) mount(el); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

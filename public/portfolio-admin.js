/* Owner card: which gallery arts are on the public /portfolio page (GET/POST /api/admin/portfolio). */
(function () {
  var L = {
    ru: { lead: 'Отметь арты для публичного сайта. Скрытые и с тегами 18+ (nsfw, spicy, 18plus…) туда не попадут никогда.', open: 'Открыть сайт',
      on: 'на сайте', off: 'не на сайте', adult: '18+ — нельзя', hidden: 'скрыт', add: 'Добавить', remove: 'Убрать', empty: 'В галерее пока нет артов.',
      modeAll: 'Режим: все видимые арты без 18+ (PORTFOLIO_MODE=all)', modeCur: 'Режим: только отмеченные', count: 'На сайте: {n}', err: 'Ошибка' },
    en: { lead: 'Pick arts for the public site. Hidden and 18+-tagged arts (nsfw, spicy, 18plus…) never go there.', open: 'Open site',
      on: 'on site', off: 'not on site', adult: '18+ — blocked', hidden: 'hidden', add: 'Add', remove: 'Remove', empty: 'No arts in the gallery yet.',
      modeAll: 'Mode: every visible non-18+ art (PORTFOLIO_MODE=all)', modeCur: 'Mode: picked arts only', count: 'On site: {n}', err: 'Error' }
  };
  function tr(k, v) { var d = L[(window.QI && QI.lang === 'en') ? 'en' : 'ru']; var s = d[k] || k; if (v) for (var n in v) s = s.replace('{' + n + '}', v[n]); return s; }
  function e(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function headers(json) {
    var h = json ? { 'content-type': 'application/json' } : {};
    var init = window.Telegram && Telegram.WebApp && Telegram.WebApp.initData;
    if (init) h['x-telegram-init-data'] = init;
    var tok = localStorage.getItem('quantyAdmin');
    if (tok) h.authorization = 'Bearer ' + tok;
    return h;
  }
  function paint(el, d) {
    var pub = d.arts.filter(function (a) { return a.public; }).length;
    el.innerHTML = '<p class="lead">' + e(tr('lead')) + '</p>' +
      '<div class="row"><span class="pill">' + e(tr('count', { n: pub })) + '</span> <a class="pill" href="/portfolio" target="_blank" rel="noopener">' + e(tr('open')) + ' ↗</a></div>' +
      '<p class="muted">' + e(d.mode === 'all' ? tr('modeAll') : tr('modeCur')) + '</p>' +
      (d.arts.length ? '<div class="pf-admin" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:10px">' + d.arts.map(function (a) {
        var state = a.adult ? tr('adult') : a.hidden ? tr('hidden') : a.public ? tr('on') : tr('off');
        var btn = a.adult || a.hidden || d.mode === 'all' ? '' : '<button class="small' + (a.inPortfolio ? ' ghost' : '') + '" data-pf="' + a.id + '" data-on="' + (a.inPortfolio ? '0' : '1') + '">' + e(a.inPortfolio ? tr('remove') : tr('add')) + '</button>';
        return '<div style="display:grid;gap:6px;opacity:' + (a.public ? '1' : '.6') + '"><img src="' + e(a.thumb) + '" alt="" loading="lazy" style="width:100%;aspect-ratio:4/5;object-fit:cover;border-radius:12px;border:1px solid var(--line)" data-thumb="' + a.id + '">' +
          '<small class="muted">#' + a.id + ' · ' + e(state) + '</small>' + btn + '</div>';
      }).join('') + '</div>' : '<p class="muted">' + e(tr('empty')) + '</p>');
    // thumbnails of arts are public gallery images; owner headers are not needed
  }
  function mount(el) {
    var last = null;
    function load() {
      return fetch('/api/admin/portfolio', { headers: headers() }).then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) { if (d) { last = d; paint(el, d); } }).catch(function () {});
    }
    el.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-pf]');
      if (!b) return;
      b.disabled = true;
      fetch('/api/admin/portfolio', { method: 'POST', headers: headers(true), body: JSON.stringify({ ids: [Number(b.dataset.pf)], on: b.dataset.on === '1' }) })
        .then(function (r) { if (!r.ok) return r.json().then(function (j) { throw new Error(j.error || tr('err')); }); })
        .catch(function (er) { if (typeof toast === 'function') toast('⚠️ ' + er.message); })
        .then(load);
    });
    if (window.QI && QI.onChange) QI.onChange(function () { if (last) paint(el, last); });
    var seen = false;
    setInterval(function () { var vis = el.offsetParent !== null; if (vis && !seen) load(); seen = vis; }, 1500);
    load();
  }
  function start() { var el = document.getElementById('portfolioAdmin'); if (el) mount(el); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

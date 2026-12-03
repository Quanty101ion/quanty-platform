/* Gallery filters: search, group (species / season / theme) and favorites. Exposes QGalleryFilter for public/gallery.js,
   which adds q / group / fav to GET /api/gallery and re-reads the list through attach(reload). */
(function (root) {
  var L = {
    ru: { search: 'Поиск: лиса, зима, #тег…', all: 'Все', species: 'Вид', season: 'Сезон', theme: 'Тема', fav: 'Избранное', clear: 'Сбросить', guest: 'Избранное доступно из бота @Quanty101bot' },
    en: { search: 'Search: fox, winter, #tag…', all: 'All', species: 'Species', season: 'Season', theme: 'Theme', fav: 'Favorites', clear: 'Clear', guest: 'Favorites need the Telegram Mini App' }
  };
  function D() { return L[(root.QI && root.QI.lang === 'en') ? 'en' : 'ru']; }
  var state = { q: '', group: '', fav: false };
  var reloadFn = null, timer = null, host = null;
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function changed() { if (reloadFn) reloadFn(); }
  function paint(keepFocus) {
    if (!host) return;
    var d = D();
    var groups = [['', d.all], ['species', d.species], ['season', d.season], ['theme', d.theme]];
    host.innerHTML = '<input type="search" id="gSearch" maxlength="40" autocomplete="off" enterkeyhint="search" placeholder="' + esc(d.search) + '" aria-label="' + esc(d.search) + '" value="' + esc(state.q) + '">' +
      '<div class="gtags" role="tablist">' + groups.map(function (g) {
        return '<button type="button" class="gtag' + (state.group === g[0] ? ' on' : '') + '" data-group="' + g[0] + '" role="tab" aria-selected="' + (state.group === g[0]) + '">' + esc(g[1]) + '</button>';
      }).join('') + '<button type="button" class="gtag' + (state.fav ? ' on' : '') + '" data-fav="1" aria-pressed="' + state.fav + '">' + (root.px ? root.px('spark') : '') + ' ' + esc(d.fav) + '</button></div>';
    if (keepFocus) { var i = host.querySelector('#gSearch'); if (i) { i.focus(); try { i.setSelectionRange(i.value.length, i.value.length); } catch (e) {} } }
  }
  function mount() {
    host = root.document && root.document.getElementById('gFilters');
    if (!host) return;
    paint(false);
    host.addEventListener('input', function (e) {
      if (!e.target || e.target.id !== 'gSearch') return;
      state.q = e.target.value.trim().slice(0, 40);
      clearTimeout(timer);
      timer = setTimeout(changed, 300);
    });
    host.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target && e.target.id === 'gSearch') { e.preventDefault(); clearTimeout(timer); changed(); e.target.blur(); } });
    host.addEventListener('click', function (e) {
      var g = e.target.closest && e.target.closest('[data-group]');
      if (g) { state.group = g.getAttribute('data-group') || ''; paint(false); changed(); return; }
      var f = e.target.closest && e.target.closest('[data-fav]');
      if (f) {
        if (!(root.Telegram && root.Telegram.WebApp && root.Telegram.WebApp.initData)) { if (root.toast) root.toast(D().guest); return; }
        state.fav = !state.fav; paint(false); changed();
      }
    });
    if (root.QI && root.QI.onChange) root.QI.onChange(function () { paint(!!(root.document.activeElement && root.document.activeElement.id === 'gSearch')); });
  }
  root.QGalleryFilter = {
    query: function () { return { q: state.q, group: state.group, fav: state.fav }; },
    attach: function (fn) { reloadFn = fn; },
    _state: state
  };
  if (root.document) { if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', mount); else mount(); }
})(typeof window !== 'undefined' ? window : globalThis);

/* Seasonal look of the Mini App (8-bit Hub style kept): falling pixels, New Year garland, a small pill with the name.
   Source: GET /api/season ({ theme: null } = off). prefers-reduced-motion gets static decoration only. RU / EN names. */
(function (root) {
  var THEMES = {
    winter:    { fx: 'snow',   icon: 'snow',   glow: '#7dd3fc' },
    newyear:   { fx: 'snow',   icon: 'snow',   glow: '#fda4af', garland: true },
    spring:    { fx: 'petal',  icon: 'flower', glow: '#f9a8d4' },
    summer:    { fx: 'spark',  icon: 'fire',   glow: '#fcd34d' },
    autumn:    { fx: 'leaf',   icon: 'fire',   glow: '#fb923c' },
    halloween: { fx: 'ember',  icon: 'moon',   glow: '#f97316' },
    valentine: { fx: 'heart',  icon: 'heart',  glow: '#f472b6' }
  };
  var CACHE = 'quanty-season';
  function doc() { return root.document; }
  function lang() { return (root.QI && root.QI.lang === 'en') ? 'en' : 'ru'; }
  function reduced() { return !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches); }
  function clear() {
    var d = doc(); if (!d) return;
    d.documentElement.removeAttribute('data-season');
    ['seasonFx', 'seasonGarland', 'seasonTag'].forEach(function (id) { var n = d.getElementById(id); if (n && n.parentNode) n.parentNode.removeChild(n); });
  }
  function bulbs() { var out = ''; for (var i = 0; i < 40; i++) out += '<i style="--c:' + (i % 4) + ';--d:' + ((i * 37) % 100) / 100 + 's"></i>'; return out; }
  function particles(kind) {
    var n = reduced() ? 0 : (root.innerWidth < 500 ? 16 : 28), out = '';
    for (var i = 0; i < n; i++) {
      var left = Math.round((i * 97) % 100), size = 4 + (i % 4) * 2, dur = 9 + (i * 7) % 9, delay = -((i * 13) % 14);
      out += '<i class="sf-' + kind + '" style="left:' + left + '%;width:' + size + 'px;height:' + size + 'px;animation-duration:' + dur + 's;animation-delay:' + delay + 's;opacity:' + (0.35 + (i % 5) / 10) + '"></i>';
    }
    return out;
  }
  // Optional hook (the website sets it): may replace or drop the server's season, e.g. a visitor's on/off choice.
  var NAMES = {
    winter: { ru: 'Зима', en: 'Winter' }, newyear: { ru: 'Новый год', en: 'New Year' }, spring: { ru: 'Весна', en: 'Spring' },
    summer: { ru: 'Лето', en: 'Summer' }, autumn: { ru: 'Осень', en: 'Autumn' }, halloween: { ru: 'Хэллоуин', en: 'Halloween' },
    valentine: { ru: 'День святого Валентина', en: "Valentine's Day" }
  };
  // New Year countdown by the Yekaterinburg calendar (UTC+5): Dec 1 - Dec 31 counts down, Jan 1 - 15 celebrates.
  // Mirrors src/newyear.ts so the Mini App and the bot say the same number.
  function newYearLeft(now) {
    now = now == null ? Date.now() : now;
    var e = new Date(now + 5 * 3600000), m = e.getUTCMonth() + 1, d = e.getUTCDate();
    if (m === 12) {
      var ms = Date.UTC(e.getUTCFullYear() + 1, 0, 1) - 5 * 3600000 - now;
      return { phase: 'countdown', days: Math.floor(ms / 86400000), hours: Math.floor(ms % 86400000 / 3600000) };
    }
    if (m === 1 && d <= 15) return { phase: 'celebration' };
    return null;
  }
  function newYearShort(now, lng) {
    var n = newYearLeft(now); if (!n) return '';
    if (n.phase === 'celebration') return '\uD83C\uDF89';
    if (n.days > 0) return lng === 'en' ? n.days + ' d' : n.days + ' дн.';
    return lng === 'en' ? n.hours + ' h' : n.hours + ' ч';
  }
  function newYearDecorPeriod(now) {
    var e = new Date((now == null ? Date.now() : now) + 5 * 3600000), m = e.getUTCMonth() + 1, dd = e.getUTCDate();
    return (m === 12 && dd >= 15) || (m === 1 && dd <= 15);
  }
  function apply(season) {
    var d = doc(); if (!d || !d.body) return;
    if (root.QSeasonOverride) { try { season = root.QSeasonOverride(season); } catch (e) {} }
    // The visitor's own "decor off" (website toggle, localStorage quanty-decor) also applies in the Mini App.
    try { if (root.localStorage && root.localStorage.getItem('quanty-decor') === 'off') season = null; } catch (e) {}
    // New Year decor by the calendar when nothing else set a season: Dec 15 - Jan 15 (Yekaterinburg),
    // unless the visitor switched the decor off. A visitor's "on" shows the New Year decor on any date.
    try {
      var pref = null; try { pref = root.localStorage && root.localStorage.getItem('quanty-decor'); } catch (e) {}
      if (pref !== 'off' && !(season && season.theme) && (pref === 'on' ? true : newYearDecorPeriod())) {
        var nn = NAMES.newyear; season = { theme: 'newyear', name: nn };
      }
    } catch (e) {}
    clear();
    if (!season || !season.theme || !THEMES[season.theme]) return;
    var t = THEMES[season.theme];
    d.documentElement.setAttribute('data-season', season.theme);
    d.documentElement.style.setProperty('--season-glow', t.glow);
    var fx = d.createElement('div'); fx.id = 'seasonFx'; fx.className = 'season-fx'; fx.setAttribute('aria-hidden', 'true'); fx.innerHTML = particles(t.fx);
    d.body.appendChild(fx);
    if (t.garland) { var g = d.createElement('div'); g.id = 'seasonGarland'; g.className = 'season-garland'; g.setAttribute('aria-hidden', 'true'); g.innerHTML = bulbs(); d.body.appendChild(g); }
    var host = d.getElementById('hello');
    if (host && host.parentNode) {
      var tag = d.createElement('span'); tag.id = 'seasonTag'; tag.className = 'pill season-tag';
      var left = season.theme === 'newyear' ? newYearShort(null, lang()) : '';
      tag.innerHTML = (root.px ? root.px(t.icon) : '') + ' ' + (season.name ? season.name[lang()] : season.theme) + (left ? ' · ' + left : '');
      if (left) tag.title = lang() === 'en' ? 'Until New Year, Yekaterinburg time' : 'До Нового года по времени Екатеринбурга';
      host.parentNode.appendChild(tag);
    }
  }
  var last = null;
  function load() {
    try { var c = root.sessionStorage && root.sessionStorage.getItem(CACHE); if (c) { last = JSON.parse(c); apply(last); } } catch (e) {}
    if (!root.fetch) return;
    root.fetch('/api/season', { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (s) {
      if (!s) return;
      last = s;
      try { root.sessionStorage.setItem(CACHE, JSON.stringify(s)); } catch (e) {}
      apply(s);
    }).catch(function () {});
  }
  root.QSeason = { newYearLeft: newYearLeft, newYearShort: newYearShort, THEMES: THEMES, NAMES: NAMES, apply: apply, reload: load, refresh: function () { apply(last); }, newYearDecorPeriod: newYearDecorPeriod };
  if (doc()) {
    var go = function () { load(); if (root.QI && root.QI.onChange) root.QI.onChange(function () { if (last) apply(last); }); };
    if (doc().readyState === 'loading') doc().addEventListener('DOMContentLoaded', go); else go();
  }
})(typeof window !== 'undefined' ? window : globalThis);

/* Public website (/portfolio, or "/" on SITE_URL's own domain). Data: GET /api/site, GET /api/portfolio?tag=&season=.
   Views: home (hero art, latest arts), gallery (season/theme filters, lazy loading, fullscreen lightbox), about, admin.
   RU/EN, Mini App themes (auto/dark/light + seasonal decor), Telegram Login (admin = owner id, checked on the server). */
(function () {
  var T = {
    ru: { title: 'Кванти', subtitle: 'портфолио артов', lead: 'Арты Кванти. Новые работы выходят в Telegram-канале, Discord и X.', hello: 'Привет! Это Кванти',
      homeTab: 'Главная', gallery: 'Галерея', aboutTab: 'Обо мне', adminTab: 'Админка', empty: 'Скоро здесь появятся арты.', noMatch: 'По этому фильтру артов нет.', more: 'Показать ещё', post: 'Пост в Telegram', close: 'Закрыть', links: 'Соцсети',
      all: 'Все', themes: 'Тема', season: 'Сезон', bot: 'Открыть бота', miniApp: 'Mini App', discord: 'Discord', tg: 'Telegram-канал', arts: 'артов', artsStat: 'артов в галерее', themesStat: 'тем',
      latest: 'Новые арты', news: 'Новости канала', newsMore: 'Все посты в Telegram', newsOpen: 'Открыть пост', newsMedia: 'с медиа', newsEdit: 'Новости на сайте', newsLead: 'Последние посты канала. Скрытые не показываются на главной.', hide: 'скрыть', show: 'показать', share: 'Поделиться', copied: 'Ссылка скопирована ✅', cabTab: 'Кабинет', cabLead: 'Войди через Telegram, чтобы видеть свой уровень и XP из бота и собирать избранные арты. Избранное общее с Mini App.', cabNoLogin: 'Вход сейчас недоступен. Уровень и избранное есть в Mini App.', favs: 'Избранные арты', favEmpty: 'Пока пусто. Нажми ♡ на арте в галерее.', achs: 'Достижения', cabMore: 'Больше в Mini App', favAdd: 'В избранное', favOn: 'В избранном', level: 'Уровень', xpLeft: 'XP до уровня', weekXp: 'XP за неделю', streak: 'дней подряд', favStat: 'в избранном', dcLinked: 'Discord привязан', optedOut: 'XP выключен в боте', dossier: 'Досье', dossierLead: 'Канон внешности: так Кванти выглядит на каждом арте.', findMe: 'Где меня найти', tgSub: 'новые арты первыми', dcSub: 'сервер Quanty family', boostySub: 'поддержать', allArts: 'Вся галерея', skip: 'К содержимому', fullscreen: 'На весь экран', prev: 'Назад', next: 'Вперёд', of: 'из', art: 'Арт',
      themeAuto: 'Авто', themeDark: 'Тёмная', themeLight: 'Светлая', themeAria: 'Тема оформления', sections: 'Разделы',
      error: 'Не удалось загрузить. Обнови страницу.', docTitle: 'Кванти — портфолио артов', login: 'Войти через Telegram:', hi: 'Ты вошёл как', logout: 'Выйти', admin: 'админ',
      adminLead: 'Видно только тебе (вход через Telegram, ID владельца).', aboutEdit: 'Текст «Обо мне»', save: 'Сохранить', saved: 'Сохранено ✅', artsEdit: 'Арты на сайте',
      artsLead: 'Нажми, чтобы добавить или убрать. Скрытые и 18+ на сайт не попадут.', on: 'на сайте', off: 'добавить', blocked: '18+/скрыт', fail: 'Ошибка', theme: 'Тема' },
    en: { title: 'Quanty', subtitle: 'art portfolio', lead: 'Quanty’s art. New pieces drop on the Telegram channel, Discord and X.', hello: 'Hi! I’m Quanty',
      homeTab: 'Home', gallery: 'Gallery', aboutTab: 'About', adminTab: 'Admin', empty: 'Art is coming soon.', noMatch: 'No arts match this filter.', more: 'Show more', post: 'Telegram post', close: 'Close', links: 'Socials',
      all: 'All', themes: 'Theme', season: 'Season', bot: 'Open the bot', miniApp: 'Mini App', discord: 'Discord', tg: 'Telegram channel', arts: 'arts', artsStat: 'arts in the gallery', themesStat: 'themes',
      latest: 'New arts', news: 'Channel news', newsMore: 'All posts on Telegram', newsOpen: 'Open the post', newsMedia: 'with media', newsEdit: 'News on the site', newsLead: 'Latest channel posts. Hidden ones are not shown on the home page.', hide: 'hide', show: 'show', share: 'Share', copied: 'Link copied ✅', cabTab: 'Cabinet', cabLead: 'Log in with Telegram to see your level and XP from the bot and collect favorite arts. Favorites are shared with the Mini App.', cabNoLogin: 'Login is not available right now. Your level and favorites are in the Mini App.', favs: 'Favorite arts', favEmpty: 'Nothing here yet. Tap ♡ on an art in the gallery.', achs: 'Achievements', cabMore: 'More in the Mini App', favAdd: 'Add to favorites', favOn: 'In favorites', level: 'Level', xpLeft: 'XP to level', weekXp: 'XP this week', streak: 'days in a row', favStat: 'favorites', dcLinked: 'Discord linked', optedOut: 'XP is off in the bot', dossier: 'Dossier', dossierLead: 'Canon look: this is how Quanty appears in every art.', findMe: 'Find me', tgSub: 'new arts first', dcSub: 'Quanty family server', boostySub: 'support me', allArts: 'Full gallery', skip: 'Skip to content', fullscreen: 'Fullscreen', prev: 'Previous', next: 'Next', of: 'of', art: 'Art',
      themeAuto: 'Auto', themeDark: 'Dark', themeLight: 'Light', themeAria: 'Colour theme', sections: 'Sections',
      error: 'Could not load. Refresh the page.', docTitle: 'Quanty — art portfolio', login: 'Log in with Telegram:', hi: 'Logged in as', logout: 'Log out', admin: 'admin',
      adminLead: 'Only you see this (Telegram login, owner id).', aboutEdit: '“About” text', save: 'Save', saved: 'Saved ✅', artsEdit: 'Arts on the site',
      artsLead: 'Tap to add or remove. Hidden and 18+ arts never go public.', on: 'on site', off: 'add', blocked: '18+/hidden', fail: 'Error', theme: 'Theme' }
  };
  var KEY = 'quanty-lang';
  var q = new URLSearchParams(location.search);
  var lang = q.get('lang') === 'en' || q.get('lang') === 'ru' ? q.get('lang') : (store('get', KEY) || ((navigator.language || 'ru').toLowerCase().indexOf('ru') === 0 ? 'ru' : 'en'));
  if (lang !== 'ru' && lang !== 'en') lang = 'ru';
  function store(op, k, v) { try { return op === 'get' ? localStorage.getItem(k) : localStorage.setItem(k, v); } catch (e) { return null; } }
  function t(k) { return (T[lang] && T[lang][k]) || T.ru[k] || k; }
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function safe(u) { try { var x = new URL(u, location.href); return x.protocol === 'https:' || x.origin === location.origin ? x.href : ''; } catch (e) { return ''; } }
  function label(l, tag) { return (l && l[lang]) || tag; }
  var px = function (n) { return window.px ? window.px(n) : ''; };
  var reduced = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  var IG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="5"/><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"/><path d="M17.5 6.5h.01"/></svg>';
  var bust = 0, arts = [], page = 0, hasMore = true, total = 0, cur = -1, loading = false, tag = '', season = '', filters = { season: [], theme: [] }, allTotal = 0;
  var site = { links: null, about: { ru: '', en: '' }, dossier: [], me: null, bot: 'Quanty101bot', login: false };
  // Season decor (season.js) reads the language from window.QI.
  var langHooks = [];
  window.QI = { get lang() { return lang; }, onChange: function (f) { langHooks.push(f); } };
  function post(url, body) {
    return fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-site-csrf': '1' }, body: JSON.stringify(body || {}) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); });
  }

  // ---------- paths: "/" on the site's own domain, "/portfolio" on the Hub host ----------
  var BASE = /^\/portfolio(\/|$)/.test(location.pathname) ? '/portfolio' : '';
  var PATHS = { home: '/', gallery: '/gallery', about: '/about', cabinet: '/cabinet' };
  function hrefOf(r) { return PATHS[r] ? (BASE + PATHS[r]).replace(/^\/portfolio\/$/, '/portfolio') + (q.get('lang') ? '?lang=' + lang : '') : '#' + r; }
  function routeFromUrl() {
    var h = (location.hash || '').replace('#', '');
    if (h === 'gallery' || h === 'about' || h === 'admin' || h === 'home' || h === 'cabinet') return h;
    var p = location.pathname.replace(/^\/portfolio/, '').replace(/\/+$/, '') || '/';
    for (var k in PATHS) if (PATHS[k] === p) return k;
    return 'home';
  }

  // ---------- theme (same choices and storage as the Mini App) ----------
  function themeNow() { try { return QTheme.read(); } catch (e) { return 'auto'; } }
  function sysScheme() { return window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'; }
  function applyTheme(c) { try { QTheme.apply(document, c, { colorScheme: sysScheme(), forced: q.get('scheme') }); } catch (e) {} }
  function paintTheme() {
    var c = themeNow();
    document.querySelectorAll('#themeSeg [data-theme]').forEach(function (b) { var on = b.dataset.theme === c; b.classList.toggle('on', on); b.setAttribute('aria-checked', on ? 'true' : 'false'); b.title = t('theme') + ': ' + b.textContent; });
    $('themeSeg').setAttribute('aria-label', t('themeAria'));
  }
  $('themeSeg').addEventListener('click', function (e) {
    var b = e.target.closest('[data-theme]'); if (!b) return;
    var next = QTheme.normalize(b.dataset.theme); if (!next) return;
    QTheme.write(next); applyTheme(next); paintTheme();
  });
  if (window.matchMedia) { var mq = matchMedia('(prefers-color-scheme: light)'); var onSys = function () { if (themeNow() === 'auto') applyTheme('auto'); }; mq.addEventListener ? mq.addEventListener('change', onSys) : mq.addListener && mq.addListener(onSys); }

  // ---------- static texts, links ----------
  function paintStatic() {
    document.documentElement.lang = lang;
    document.title = t('docTitle');
    document.querySelectorAll('[data-t]').forEach(function (el) { el.textContent = t(el.getAttribute('data-t')); });
    var b = $('langBtn').children; b[0].className = lang === 'ru' ? 'on' : ''; b[1].className = lang === 'en' ? 'on' : '';
    $('links').setAttribute('aria-label', t('links')); $('footLinks').setAttribute('aria-label', t('links')); $('socialsAbout').setAttribute('aria-label', t('links')); $('nav').setAttribute('aria-label', t('sections'));
    $('viewClose').setAttribute('aria-label', t('close')); $('viewFs').setAttribute('aria-label', t('fullscreen'));
    $('prev').setAttribute('aria-label', t('prev')); $('next').setAttribute('aria-label', t('next'));
    $('count').textContent = total ? total + ' ' + t('arts') : '';
    $('aboutText').textContent = (site.about && site.about[lang]) || '';
    document.querySelectorAll('[data-route]').forEach(function (a) { if (a.tagName === 'A') a.setAttribute('href', hrefOf(a.dataset.route)); });
    paintLinks(); paintDossier(); paintChips(); paintStats(); paintLogin(); paintTheme(); if (cab) paintCabinet(); if (news.length) paintNews();
    langHooks.forEach(function (f) { try { f(lang); } catch (e) {} });
  }
  function linkHtml(i) { return '<a class="pf-link ' + (i[3] || '') + '" href="' + esc(safe(i[0])) + '" target="_blank" rel="noopener">' + i[1] + '<span>' + esc(i[2]) + '</span></a>'; }
  // Brand icons that are not in icons.js (VK and Boosty are letter marks, no external assets).
  var VK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12.8 17.6C6.6 17.6 3.1 13.4 3 6.4h3.1c.1 5.1 2.4 7.3 4.1 7.7V6.4h2.9v4.4c1.8-.2 3.6-2.2 4.2-4.4h2.9c-.5 2.7-2.5 4.7-3.9 5.5 1.4.7 3.7 2.4 4.6 5.7h-3.2c-.7-2.2-2.4-3.9-4.6-4.1v4.1h-.3z"/></svg>';
  var BOOSTY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7.5 3h3.3l-1.2 4.2c.6-.2 1.2-.3 1.9-.3 3.2 0 5.3 2.2 4.6 5.6-.8 4-4.3 6.5-8.2 6.5-3.5 0-5.4-2.2-4.6-5.9zm1.7 7.3-.9 3.2c-.3 1.4.4 2.3 1.7 2.3 1.5 0 2.8-1 3.1-2.5.3-1.4-.4-2.3-1.7-2.3-.8 0-1.5.4-2.2-.7z"/></svg>';
  /** Social profiles from /api/site links (configured on the server; nothing is hard-coded here). */
  function socials() {
    var links = site.links || {};
    return [
      ['tg', links.telegram, px('telegram'), t('tg'), t('tgSub')],
      ['dc', links.discord, px('discord'), 'Discord', t('dcSub')],
      ['vk', links.vk, VK, links.vkName || 'Quanty family', 'VK'],
      ['ig', links.instagram, IG, 'Instagram', '@quanty_101_ion'],
      ['x', links.x, px('x'), 'X', '@Quanty_101_ion'],
      ['boosty', links.boosty, BOOSTY, 'Boosty', t('boostySub')]
    ].filter(function (i) { return safe(i[1]); });
  }
  function socialHtml(i) {
    return '<a class="pf-soc ' + i[0] + '" href="' + esc(safe(i[1])) + '" target="_blank" rel="noopener me"><span class="ic">' + i[2] + '</span><span><b>' + esc(i[3]) + '</b><small>' + esc(i[4]) + '</small></span></a>';
  }
  function paintLinks() {
    var links = site.links; if (!links) return;
    var cta = [[links.bot, px('telegram'), t('bot'), 'main'], [links.miniApp, '🚀', t('miniApp'), ''], [links.discord, px('discord'), t('discord'), '']];
    $('cta').innerHTML = cta.filter(function (i) { return safe(i[0]); }).map(linkHtml).join('');
    var html = socials().map(socialHtml).join('');
    $('links').innerHTML = html; $('footLinks').innerHTML = html; $('socialsAbout').innerHTML = html;
  }
  function paintDossier() {
    var rows = site.dossier || [];
    $('facts').innerHTML = rows.map(function (r, i) {
      return '<div class="pf-fact" style="animation-delay:' + (reduced ? 0 : i * 40) + 'ms"><dt>' + esc(lang === 'en' ? r.en : r.ru) + '</dt><dd>' +
        (r.swatch && /^#[0-9a-f]{6}$/i.test(r.swatch) ? '<i class="pf-sw" style="background:' + r.swatch + '"></i>' : '') + esc(lang === 'en' ? r.valueEn : r.valueRu) + '</dd></div>';
    }).join('');
  }
  function paintStats() {
    var n = allTotal || 0, th = (filters.theme || []).length + (filters.season || []).length;
    $('stats').innerHTML = n ? '<span class="pf-stat"><b>' + n + '</b>' + esc(t('artsStat')) + '</span>' + (th ? '<span class="pf-stat"><b>' + th + '</b>' + esc(t('themesStat')) + '</span>' : '') : '';
  }
  function chipsHtml(list, curTag, kind) {
    return '<button type="button" class="pf-chip' + (curTag ? '' : ' on') + '" data-kind="' + kind + '" data-tag="">' + esc(t('all')) + '</button>' +
      list.map(function (x) { return '<button type="button" class="pf-chip' + (curTag === x.tag ? ' on' : '') + '" data-kind="' + kind + '" data-tag="' + esc(x.tag) + '" aria-pressed="' + (curTag === x.tag) + '">' + esc(label(x.label, x.tag)) + '<small>' + x.count + '</small></button>'; }).join('');
  }
  function paintChips() {
    var s = filters.season || [], th = filters.theme || [];
    $('rowSeason').hidden = !s.length; $('rowTheme').hidden = !th.length;
    $('chipsSeason').innerHTML = s.length ? chipsHtml(s, season, 'season') : '';
    $('chipsTheme').innerHTML = th.length ? chipsHtml(th, tag, 'tag') : '';
  }

  // ---------- login (Telegram Login Widget; the hash is checked on the server) ----------
  window.QSiteAuth = function (user) {
    post('/api/site/login', user).then(function (x) { if (x.ok) { site.me = x.j.me; paintLogin(); loadMe(); route(); } else alert(t('fail') + ': ' + (x.j.error || '')); });
  };
  function addWidget(box) {
    if (box.querySelector('script,iframe')) { box.firstChild && (box.firstChild.textContent = t('login')); return; }
    box.innerHTML = '<span>' + esc(t('login')) + '</span>';
    var s = document.createElement('script');
    s.async = true; s.src = 'https://telegram.org/js/telegram-widget.js?22';
    s.setAttribute('data-telegram-login', site.bot); s.setAttribute('data-size', 'medium'); s.setAttribute('data-radius', '12');
    s.setAttribute('data-onauth', 'QSiteAuth(user)'); s.setAttribute('data-request-access', 'write');
    box.appendChild(s);
  }
  function paintLogin() {
    var box = $('login');
    $('adminTab').hidden = !(site.me && site.me.admin);
    if (site.me) {
      box.innerHTML = esc(t('hi')) + ' <b>' + esc(site.me.name) + '</b>' + (site.me.admin ? ' <span class="pf-badge">' + esc(t('admin')) + '</span>' : '') + ' <button type="button" class="ghost small" id="logout">' + esc(t('logout')) + '</button>';
      $('logout').onclick = logout;
      $('cabLogin').innerHTML = '';
      return;
    }
    if (!site.login) { box.innerHTML = ''; return; }
    addWidget(box);
    if (routeFromUrl() === 'cabinet') addWidget($('cabLogin'));
  }
  function logout() { post('/api/site/logout').then(function () { site.me = null; cab = null; favSet = {}; paintLogin(); paintHearts(); var r = routeFromUrl(); if (r === 'admin') go('home'); else route(); }); }

  // ---------- cabinet: level/XP from the bot, favorites (shared with the Mini App) ----------
  var cab = null, favSet = {}, favList = [];
  function loadMe() {
    if (!site.me) return;
    fetch('/api/site/me', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      if (!j) return;
      cab = j; favSet = {}; (j.favoriteIds || []).forEach(function (id) { favSet[id] = 1; });
      favList = j.favorites || [];
      paintHearts(); paintCabinet();
    }).catch(function () {});
  }
  function paintCabinet() {
    var inn = !!(site.me && cab);
    $('cabOut').hidden = inn; $('cabIn').hidden = !inn;
    $('cabNoLogin').hidden = !!site.login || !!site.me;
    if (!inn) { if (!site.me && site.login && routeFromUrl() === 'cabinet') addWidget($('cabLogin')); return; }
    var p = cab.profile || {};
    var name = p.name || site.me.name || '';
    $('cabAva').textContent = (name.trim().charAt(0) || '?').toUpperCase();
    $('cabName').textContent = name;
    $('cabLevel').textContent = t('level') + ' ' + (p.level || 1);
    $('cabXp').textContent = (p.xp || 0) + ' XP';
    var pct = Math.max(0, Math.min(100, Number(p.pct) || 0));
    $('cabBarFill').style.width = pct + '%'; $('cabBar').setAttribute('aria-valuenow', String(pct));
    $('cabNext').textContent = Math.max(0, (p.levelTo || 0) - (p.xp || 0)) + ' ' + t('xpLeft') + ' ' + ((p.level || 1) + 1) + (p.optedOut ? ' · ' + t('optedOut') : '') + (p.linkedDiscord ? ' · ' + t('dcLinked') : '');
    var streak = p.streak && (p.streak.current != null ? p.streak.current : p.streak.days);
    $('cabStats').innerHTML = '<span class="pf-stat"><b>' + (p.weekXp || 0) + '</b>' + esc(t('weekXp')) + '</span>' +
      (streak ? '<span class="pf-stat"><b>' + Number(streak) + '</b>' + esc(t('streak')) + '</span>' : '') +
      '<span class="pf-stat"><b>' + (cab.favoriteCount || 0) + '</b>' + esc(t('favStat')) + '</span>';
    $('favCount').textContent = cab.favoriteCount ? String(cab.favoriteCount) : '';
    $('favGrid').innerHTML = favList.map(function (a, i) { return tileHtml(a, i, reduced ? 0 : Math.min(i, 12) * 40); }).join('');
    $('favEmpty').hidden = favList.length > 0;
    var achs = p.achievements || [], got = achs.filter(function (a) { return a.unlocked; }).length;
    $('achCount').textContent = got + ' / ' + achs.length;
    $('achs').innerHTML = achs.slice().sort(function (a, b) { return (b.unlocked ? 1 : 0) - (a.unlocked ? 1 : 0); }).map(function (a) {
      var l = a[lang] || a.ru || {};
      return '<div class="pf-ach' + (a.unlocked ? '' : ' off') + '"><span class="i">' + esc(a.icon) + '</span><span><b>' + esc(l.title) + '</b><small>' + esc(l.desc) + '</small></span></div>';
    }).join('');
    var mini = site.links && safe(site.links.miniApp); var cm = $('cabMini'); cm.hidden = !mini; if (mini) cm.href = mini;
  }
  function heartHtml(a) {
    if (!site.me) return '';
    var on = !!favSet[a.id];
    return '<button type="button" class="pf-fav' + (on ? ' on' : '') + '" data-fav="' + a.id + '" aria-pressed="' + on + '" aria-label="' + esc(on ? t('favOn') : t('favAdd')) + '" title="' + esc(on ? t('favOn') : t('favAdd')) + '">' + px(on ? 'heart_on' : 'heart') + '</button>';
  }
  function paintHearts() {
    document.querySelectorAll('.pf-cell').forEach(function (c) {
      var id = Number(c.dataset.id), old = c.querySelector('.pf-fav');
      if (old) old.remove();
      if (site.me) c.insertAdjacentHTML('beforeend', heartHtml({ id: id }));
    });
    paintViewFav();
  }
  function paintViewFav() {
    var b = $('viewFav'), a = list && list[cur];
    b.hidden = !site.me || !a;
    if (b.hidden) return;
    var on = !!favSet[a.id];
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
    b.innerHTML = px(on ? 'heart_on' : 'heart') + '<span>' + esc(on ? t('favOn') : t('favAdd')) + '</span>';
  }
  function toggleFav(id, btn) {
    if (!site.me) return;
    var on = !favSet[id];
    post('/api/site/favorite', { id: id, on: on }).then(function (x) {
      if (!x.ok) { alert(t('fail') + ': ' + (x.j.error || '')); return; }
      if (x.j.favorite) favSet[id] = 1; else delete favSet[id];
      if (cab) cab.favoriteCount = x.j.count;
      paintHearts();
      if (btn && !reduced) { var nb = document.querySelector('.pf-cell[data-id="' + id + '"] .pf-fav'); if (nb) nb.classList.add('pop'); }
      loadMe();
    });
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('.pf-fav[data-fav]');
    if (!b) return;
    e.preventDefault(); e.stopPropagation(); toggleFav(Number(b.dataset.fav), b);
  }, true);
  $('viewFav').addEventListener('click', function () { var a = list[cur]; if (a) toggleFav(a.id); });

  // ---------- routes ----------
  var VIEWS = ['home', 'gallery', 'about', 'cabinet', 'admin'];
  function route() {
    var r = routeFromUrl();
    if (r === 'admin' && !(site.me && site.me.admin)) r = 'home';
    VIEWS.forEach(function (k) { var el = $('view-' + k); if (el) el.hidden = k !== r; });
    document.querySelectorAll('.pf-tab').forEach(function (a) { var on = a.dataset.route === r; a.classList.toggle('on', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    if (r === 'admin') loadAdmin();
    if (r === 'cabinet') paintCabinet();
    if (r === 'gallery') observe();
  }
  function go(r) {
    var href = hrefOf(r);
    if (href.charAt(0) === '#') location.hash = href; else { history.pushState(null, '', href); route(); }
    window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
  }
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[data-route]');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
    e.preventDefault(); go(a.dataset.route);
  });
  window.addEventListener('hashchange', route);
  window.addEventListener('popstate', route);

  // ---------- channel news (GET /api/site/news) ----------
  var news = [];
  function fmtDate(iso) {
    try { return new Date(iso).toLocaleDateString(lang === 'en' ? 'en-GB' : 'ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Yekaterinburg' }); } catch (e) { return String(iso).slice(0, 10); }
  }
  function paintNews() {
    $('newsCard').hidden = !news.length;
    $('news').innerHTML = news.map(function (n, i) {
      var u = safe(n.url);
      return '<a class="pf-post" href="' + esc(u || '#') + '" target="_blank" rel="noopener" style="animation-delay:' + (reduced ? 0 : i * 50) + 'ms"><time datetime="' + esc(n.date) + '">' + esc(fmtDate(n.date)) + (n.media ? ' · 📷 ' + esc(t('newsMedia')) : '') + '</time><p>' + esc(n.text) + '</p><small>' + esc(t('newsOpen')) + ' →</small></a>';
    }).join('');
    var ch = site.links && safe(site.links.telegram); var nm = $('newsMore'); nm.hidden = !ch; if (ch) nm.href = ch;
  }
  function loadNews() {
    fetch('/api/site/news').then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { news = (j && j.items) || []; paintNews(); }).catch(function () {});
  }

  // ---------- gallery ----------
  function tileHtml(a, i, delay) {
    return '<div class="pf-cell" data-id="' + a.id + '" style="animation-delay:' + delay + 'ms"><button type="button" class="pf-item" data-i="' + i + '" aria-label="' + esc(a.title || t('art') + ' #' + a.id) + '">' +
      '<img src="' + esc(a.thumb) + '" alt="' + esc(a.title || '') + '" loading="lazy" decoding="async" width="400" height="500" onload="this.classList.add(\'ld\')" onerror="this.classList.add(\'ld\')"></button>' + heartHtml(a) + '</div>';
  }
  function skeletons(n) { var h = ''; for (var i = 0; i < n; i++) h += '<span class="pf-item pf-skel" aria-hidden="true"></span>'; return h; }
  function paintGrid(from) {
    var g = $('grid'); g.querySelectorAll('.pf-skel').forEach(function (s) { s.remove(); });
    var html = '';
    for (var i = from; i < arts.length; i++) html += tileHtml(arts[i], i, reduced ? 0 : Math.min(i - from, 12) * 40);
    g.insertAdjacentHTML('beforeend', html);
    $('empty').hidden = arts.length > 0;
    $('empty').textContent = tag || season ? t('noMatch') : t('empty');
    $('more').hidden = !hasMore || !!io;
  }
  function paintLatest(list) {
    var l = (list || []).slice(0, 8);
    $('latest').innerHTML = l.map(function (a, i) { return tileHtml(a, i, reduced ? 0 : i * 50); }).join('');
    $('latestEmpty').hidden = l.length > 0;
  }
  var latest = [], sharedDone = false;
  function resetGallery() { arts = []; page = 0; hasMore = true; $('grid').innerHTML = ''; }
  function load() {
    if (loading || !hasMore) return;
    loading = true;
    if (!arts.length) $('grid').innerHTML = skeletons(8);
    var url = '/api/portfolio?page=' + (page + 1) + (tag ? '&tag=' + encodeURIComponent(tag) : '') + (season ? '&season=' + encodeURIComponent(season) : '') + (bust ? '&v=' + bust : '');
    fetch(url).then(function (r) { if (!r.ok) throw new Error('http'); return r.json(); }).then(function (j) {
      page = j.page; hasMore = !!j.hasMore; total = j.total; filters = j.filters || filters;
      if (!tag && !season) allTotal = j.total;
      if (!site.links) site.links = j.links;
      if (j.page === 1 && !tag && !season) { latest = j.arts || []; paintLatest(latest); }
      var from = arts.length; arts = arts.concat(j.arts || []);
      paintStatic(); paintGrid(from);
      if (j.page === 1 && !sharedDone) { sharedDone = true; openShared(); }
    }).catch(function () { $('grid').querySelectorAll('.pf-skel').forEach(function (s) { s.remove(); }); $('empty').hidden = false; $('empty').textContent = t('error'); }).then(function () {
      loading = false;
      // Fill a tall screen: the sentinel may still be visible after one page.
      if (io && hasMore && sentinelVisible()) load();
    });
  }
  // Lazy loading: the next page loads when the sentinel under the grid comes near the viewport.
  var io = 'IntersectionObserver' in window ? new IntersectionObserver(function (es) { if (es.some(function (x) { return x.isIntersecting; }) && !$('view-gallery').hidden) load(); }, { rootMargin: '600px 0px' }) : null;
  function sentinelVisible() { var r = $('sentinel').getBoundingClientRect(); return !$('view-gallery').hidden && r.top < innerHeight + 600; }
  var observing = false;
  function observe() { if (io && !observing) { io.observe($('sentinel')); observing = true; } }
  $('filters').addEventListener('click', function (e) {
    var b = e.target.closest('.pf-chip'); if (!b) return;
    if (b.dataset.kind === 'season') season = b.dataset.tag || ''; else tag = b.dataset.tag || '';
    resetGallery(); paintChips(); load();
  });

  // ---------- lightbox ----------
  var list = arts; // the list the viewer walks: gallery arts or the home strip
  function listFor(el) { return el.closest('#latest') ? latest : el.closest('#favGrid') ? favList : arts; }
  function preload(i) { var a = list[i]; if (a) { var im = new Image(); im.decoding = 'async'; im.src = a.image; } }
  function open(i) {
    if (i < 0 || i >= list.length) return;
    cur = i; var a = list[i];
    var img = $('viewImg'), th = $('viewThumb');
    th.src = a.thumb; th.hidden = false; img.style.opacity = '0'; $('viewSpin').hidden = false;
    img.onload = function () { img.style.opacity = '1'; th.hidden = true; $('viewSpin').hidden = true; };
    img.onerror = function () { $('viewSpin').hidden = true; };
    img.src = a.image; img.alt = a.title || '';
    $('viewTitle').textContent = a.title || (t('art') + ' #' + a.id);
    $('viewCount').textContent = (i + 1) + ' ' + t('of') + ' ' + (list === arts ? total || list.length : list.length);
    $('viewTags').innerHTML = (a.labels || []).map(function (l, k) { return '<span class="tag">#' + esc(label(l, a.tags[k])) + '</span>'; }).join('');
    var p = safe(a.postUrl); var vp = $('viewPost'); vp.hidden = !p; if (p) vp.href = p;
    $('prev').disabled = i <= 0; $('next').disabled = i >= list.length - 1 && !(list === arts && hasMore);
    if ($('view').hidden) { $('view').hidden = false; document.body.style.overflow = 'hidden'; $('viewClose').focus(); }
    paintViewFav();
    preload(i + 1); preload(i - 1);
    if (list === arts && i >= arts.length - 3 && hasMore) load();
  }
  function close() {
    if (q.has('art')) { q.delete('art'); var u = new URL(location.href); u.searchParams.delete('art'); history.replaceState(null, '', u.pathname + u.search + u.hash); }
    if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(function () {});
    $('view').hidden = true; document.body.style.overflow = ''; $('viewImg').removeAttribute('src'); $('viewThumb').removeAttribute('src');
    var scope = list === latest ? '#latest' : list === favList ? '#favGrid' : '#grid';
    var b = document.querySelector(scope + ' .pf-item[data-i="' + cur + '"]'); if (b) b.focus();
  }
  function step(d) { var n = cur + d; if (n >= list.length && list === arts && hasMore) { load(); return; } open(n); }
  function onTile(e) { var b = e.target.closest('.pf-item:not(.pf-skel)'); if (!b) return; list = listFor(b); open(Number(b.dataset.i)); }
  $('grid').addEventListener('click', onTile); $('latest').addEventListener('click', onTile); $('favGrid').addEventListener('click', onTile);
  $('more').addEventListener('click', load);
  $('viewClose').addEventListener('click', close);
  $('prev').addEventListener('click', function () { step(-1); });
  $('next').addEventListener('click', function () { step(1); });
  function artLink(a) { var u = new URL(hrefOf('gallery'), location.href); u.search = ''; u.searchParams.set('art', String(a.id)); if (lang === 'en') u.searchParams.set('lang', 'en'); return u.href; }
  $('viewShare').addEventListener('click', function () {
    var a = list[cur]; if (!a) return;
    var link = artLink(a), title = a.title || (t('art') + ' #' + a.id);
    if (navigator.share) { navigator.share({ title: title, url: link }).catch(function () {}); return; }
    var done = function () { var sp = $('viewShare').querySelector('span'); var old = sp.textContent; sp.textContent = t('copied'); setTimeout(function () { sp.textContent = old; }, 1800); };
    if (navigator.clipboard) navigator.clipboard.writeText(link).then(done, function () { prompt('', link); }); else prompt('', link);
  });
  // A shared link (/gallery?art=<id>) opens that art; the server already rendered its preview tags.
  function openShared() {
    var id = Number(q.get('art')); if (!id || routeFromUrl() !== 'gallery') return;
    var found = -1; arts.forEach(function (a, i) { if (a.id === id) found = i; });
    if (found >= 0) { list = arts; open(found); return; }
    list = [{ id: id, title: '', tags: [], labels: [], thumb: '/api/portfolio/' + id + '/thumb', image: '/api/portfolio/' + id + '/image', postUrl: '' }];
    open(0);
  }
  $('viewFs').addEventListener('click', function () {
    var v = $('view');
    if (document.fullscreenElement) document.exitFullscreen && document.exitFullscreen().catch(function () {});
    else if (v.requestFullscreen) v.requestFullscreen().catch(function () {});
  });
  if (!document.fullscreenEnabled) $('viewFs').hidden = true;
  $('view').addEventListener('click', function (e) { if (e.target === $('view') || e.target === $('stage')) close(); });
  document.addEventListener('keydown', function (e) {
    if ($('view').hidden) return;
    if (e.key === 'Escape' && !document.fullscreenElement) close();
    else if (e.key === 'ArrowLeft') step(-1); else if (e.key === 'ArrowRight') step(1);
    else if (e.key === 'f' || e.key === 'F') $('viewFs').click();
    else if (e.key === 'Tab') { // keep focus inside the dialog
      var f = [].slice.call($('view').querySelectorAll('button:not([hidden]):not(:disabled),a:not([hidden])')); if (!f.length) return;
      var i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
    }
  });
  // Swipe: left/right = next/previous, down = close.
  var sx = 0, sy = 0, swiping = false;
  $('stage').addEventListener('touchstart', function (e) { if (e.touches.length !== 1) return; sx = e.touches[0].clientX; sy = e.touches[0].clientY; swiping = true; $('viewImg').classList.add('swipe'); }, { passive: true });
  $('stage').addEventListener('touchmove', function (e) { if (!swiping) return; var dx = e.touches[0].clientX - sx, dy = e.touches[0].clientY - sy; $('viewImg').style.transform = Math.abs(dx) > Math.abs(dy) ? 'translateX(' + dx + 'px)' : (dy > 0 ? 'translateY(' + dy + 'px)' : ''); }, { passive: true });
  $('stage').addEventListener('touchend', function (e) {
    if (!swiping) return; swiping = false;
    var img = $('viewImg'); img.classList.remove('swipe'); img.style.transform = '';
    var c = e.changedTouches[0], dx = c.clientX - sx, dy = c.clientY - sy;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) step(dx < 0 ? 1 : -1); else if (dy > 90 && Math.abs(dy) > Math.abs(dx)) close();
  });

  // ---------- admin (owner only; the server checks the session again) ----------
  function loadAdmin() {
    loadAdminNews();
    $('aboutRu').value = site.about.ru || ''; $('aboutEn').value = site.about.en || '';
    fetch('/api/site/admin/arts', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      if (!j) return;
      $('adminArts').innerHTML = (j.arts || []).map(function (a) {
        var blocked = a.adult || a.hidden;
        return '<div class="pf-admin-item' + (a.inPortfolio ? ' on' : '') + '"><img src="' + esc(a.thumb) + '" alt="" loading="lazy"><div><small>#' + a.id + '</small>' +
          (blocked ? '<small class="muted">' + esc(t('blocked')) + '</small>' : '<button type="button" class="ghost small" data-pf="' + a.id + '" data-on="' + (a.inPortfolio ? '0' : '1') + '">' + esc(a.inPortfolio ? t('on') + ' ✓' : t('off')) + '</button>') + '</div></div>';
      }).join('');
    });
  }
  function loadAdminNews() {
    fetch('/api/site/admin/news', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      if (!j) return;
      $('adminNews').innerHTML = (j.items || []).map(function (n) {
        return '<div class="' + (n.hidden ? 'off' : '') + '"><span><small class="muted">' + esc(fmtDate(n.date)) + '</small> ' + esc(n.text || '📷') + '</span><button type="button" class="ghost small" data-news="' + esc(n.id) + '" data-hidden="' + (n.hidden ? '0' : '1') + '">' + esc(n.hidden ? t('show') : t('hide')) + '</button></div>';
      }).join('') || '<small class="muted">—</small>';
    });
  }
  $('adminNews').addEventListener('click', function (e) {
    var b = e.target.closest('[data-news]'); if (!b) return;
    post('/api/site/admin/news', { id: b.dataset.news, hidden: b.dataset.hidden === '1' }).then(function (x) { if (!x.ok) alert(t('fail') + ': ' + (x.j.error || '')); loadAdminNews(); loadNews(); });
  });
  $('adminArts').addEventListener('click', function (e) {
    var b = e.target.closest('[data-pf]'); if (!b) return;
    post('/api/site/admin/portfolio', { id: Number(b.dataset.pf), on: b.dataset.on === '1' }).then(function (x) { if (!x.ok) alert(t('fail') + ': ' + (x.j.error || '')); bust = Date.now(); loadAdmin(); resetGallery(); load(); });
  });
  $('aboutSave').addEventListener('click', function () {
    post('/api/site/admin/about', { ru: $('aboutRu').value, en: $('aboutEn').value }).then(function (x) {
      if (x.ok) { site.about = x.j.about; $('aboutMsg').textContent = t('saved'); paintStatic(); } else $('aboutMsg').textContent = t('fail') + ': ' + (x.j.error || '');
    });
  });

  $('langBtn').addEventListener('click', function () { lang = lang === 'ru' ? 'en' : 'ru'; store('set', KEY, lang); paintStatic(); if (!$('view').hidden && cur >= 0) open(cur); });
  $('foot').textContent = '© ' + new Date().getFullYear() + ' Quanty';
  try { if (window.PX) PX.hydrate(); } catch (e) {}
  fetch('/api/site', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
    if (j) { site = { links: j.links, about: j.about || site.about, dossier: j.dossier || [], me: j.me, bot: j.bot || site.bot, login: !!j.login }; }
    paintStatic(); route(); loadMe();
  }).catch(function () { paintStatic(); route(); });
  paintStatic(); route();
  load(); loadNews();
})();

/* Public website (/portfolio, or "/" on SITE_URL's own domain). Data: GET /api/site, GET /api/portfolio?tag=.
   RU/EN, dark/light/auto theme, gallery by theme, About, Telegram Login (admin = owner id, checked on the server). */
(function () {
  var T = {
    ru: { title: 'Кванти', subtitle: 'портфолио артов', lead: 'Арты Кванти. Новые работы выходят в Telegram-канале, Discord и X.',
      gallery: 'Галерея', aboutTab: 'Обо мне', adminTab: 'Админка', empty: 'Скоро здесь появятся арты.', more: 'Показать ещё', post: 'Пост в Telegram', close: 'Закрыть', links: 'Соцсети',
      all: 'Все', themes: 'Темы', bot: 'Открыть бота', miniApp: 'Mini App', discord: 'Discord', tg: 'Telegram-канал', arts: 'артов',
      error: 'Не удалось загрузить. Обнови страницу.', docTitle: 'Кванти — портфолио артов', login: 'Войти через Telegram:', hi: 'Ты вошёл как', logout: 'Выйти', admin: 'админ',
      adminLead: 'Видно только тебе (вход через Telegram, ID владельца).', aboutEdit: 'Текст «Обо мне»', save: 'Сохранить', saved: 'Сохранено ✅', artsEdit: 'Арты на сайте',
      artsLead: 'Нажми, чтобы добавить или убрать. Скрытые и 18+ на сайт не попадут.', on: 'на сайте', off: 'добавить', blocked: '18+/скрыт', fail: 'Ошибка', theme: 'Тема' },
    en: { title: 'Quanty', subtitle: 'art portfolio', lead: 'Quanty’s art. New pieces drop on the Telegram channel, Discord and X.',
      gallery: 'Gallery', aboutTab: 'About', adminTab: 'Admin', empty: 'Art is coming soon.', more: 'Show more', post: 'Telegram post', close: 'Close', links: 'Socials',
      all: 'All', themes: 'Themes', bot: 'Open the bot', miniApp: 'Mini App', discord: 'Discord', tg: 'Telegram channel', arts: 'arts',
      error: 'Could not load. Refresh the page.', docTitle: 'Quanty — art portfolio', login: 'Log in with Telegram:', hi: 'Logged in as', logout: 'Log out', admin: 'admin',
      adminLead: 'Only you see this (Telegram login, owner id).', aboutEdit: '“About” text', save: 'Save', saved: 'Saved ✅', artsEdit: 'Arts on the site',
      artsLead: 'Tap to add or remove. Hidden and 18+ arts never go public.', on: 'on site', off: 'add', blocked: '18+/hidden', fail: 'Error', theme: 'Theme' }
  };
  var KEY = 'quanty-lang';
  var q = new URLSearchParams(location.search);
  var lang = q.get('lang') === 'en' || q.get('lang') === 'ru' ? q.get('lang') : (localStorage.getItem(KEY) || ((navigator.language || 'ru').toLowerCase().indexOf('ru') === 0 ? 'ru' : 'en'));
  if (lang !== 'ru' && lang !== 'en') lang = 'ru';
  function t(k) { return (T[lang] && T[lang][k]) || T.ru[k] || k; }
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function safe(u) { try { var x = new URL(u, location.href); return x.protocol === 'https:' || x.origin === location.origin ? x.href : ''; } catch (e) { return ''; } }
  var IG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="5"/><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"/><path d="M17.5 6.5h.01"/></svg>';
  var bust = 0, arts = [], page = 0, hasMore = true, total = 0, cur = -1, loading = false, tag = '', themes = [];
  var site = { links: null, about: { ru: '', en: '' }, me: null, bot: 'Quanty101bot', login: false };
  function post(url, body) {
    return fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-site-csrf': '1' }, body: JSON.stringify(body || {}) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); });
  }

  // ---------- theme ----------
  var THEME_ORDER = ['auto', 'dark', 'light'];
  function themeNow() { try { return QTheme.read(); } catch (e) { return 'auto'; } }
  function paintTheme() { var c = themeNow(); $('themeBtn').textContent = c === 'dark' ? '🌙' : c === 'light' ? '☀️' : '◐'; $('themeBtn').title = t('theme') + ': ' + c; }
  $('themeBtn').addEventListener('click', function () {
    var c = themeNow(); var next = THEME_ORDER[(THEME_ORDER.indexOf(c) + 1) % THEME_ORDER.length];
    try { QTheme.write(next); QTheme.apply(document, next, { colorScheme: matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark' }); } catch (e) {}
    paintTheme();
  });

  // ---------- static texts, links ----------
  function paintStatic() {
    document.documentElement.lang = lang;
    document.title = t('docTitle');
    document.querySelectorAll('[data-t]').forEach(function (el) { el.textContent = t(el.getAttribute('data-t')); });
    var b = $('langBtn').children; b[0].className = lang === 'ru' ? 'on' : ''; b[1].className = lang === 'en' ? 'on' : '';
    $('links').setAttribute('aria-label', t('links'));
    $('viewClose').setAttribute('aria-label', t('close'));
    $('count').textContent = total ? total + ' ' + t('arts') : '';
    $('aboutText').textContent = (site.about && site.about[lang]) || '';
    paintLinks(); paintChips(); paintLogin(); paintTheme();
  }
  function paintLinks() {
    var links = site.links; if (!links) return;
    var px = window.px || function () { return ''; };
    var cta = [[links.bot, px('telegram'), t('bot'), 'main'], [links.miniApp, '🚀', t('miniApp'), ''], [links.discord, px('discord'), t('discord'), '']];
    $('cta').innerHTML = cta.filter(function (i) { return safe(i[0]); }).map(function (i) {
      return '<a class="pf-link ' + i[3] + '" href="' + esc(safe(i[0])) + '" target="_blank" rel="noopener">' + i[1] + '<span>' + esc(i[2]) + '</span></a>';
    }).join('');
    var items = [
      [links.telegram, px('telegram'), t('tg')],
      [links.x, px('x'), '@Quanty_101_ion'],
      [links.instagram, IG, '@quanty_101_ion'],
      [links.vk, '<span class="vk">VK</span>', links.vkName || 'Quanty family']
    ];
    $('links').innerHTML = items.filter(function (i) { return safe(i[0]); }).map(function (i) {
      return '<a class="pf-link" href="' + esc(safe(i[0])) + '" target="_blank" rel="noopener">' + i[1] + '<span>' + esc(i[2]) + '</span></a>';
    }).join('');
  }
  function paintChips() {
    if (!themes.length) { $('chips').innerHTML = ''; return; }
    $('chips').innerHTML = '<button type="button" class="pf-chip' + (tag ? '' : ' on') + '" data-tag="">' + esc(t('all')) + '</button>' +
      themes.map(function (x) { return '<button type="button" class="pf-chip' + (tag === x.tag ? ' on' : '') + '" data-tag="' + esc(x.tag) + '">#' + esc(x.tag) + '<small>' + x.count + '</small></button>'; }).join('');
  }

  // ---------- login ----------
  window.QSiteAuth = function (user) {
    post('/api/site/login', user).then(function (x) { if (x.ok) { site.me = x.j.me; paintLogin(); route(); } else alert(t('fail') + ': ' + (x.j.error || '')); });
  };
  var widgetAdded = false;
  function paintLogin() {
    var box = $('login');
    $('adminTab').hidden = !(site.me && site.me.admin);
    if (site.me) {
      widgetAdded = false;
      box.innerHTML = esc(t('hi')) + ' <b>' + esc(site.me.name) + '</b>' + (site.me.admin ? ' <span class="pf-badge">' + esc(t('admin')) + '</span>' : '') + ' <button type="button" class="ghost small" id="logout">' + esc(t('logout')) + '</button>';
      $('logout').onclick = function () { post('/api/site/logout').then(function () { site.me = null; paintLogin(); if (location.hash === '#admin') location.hash = '#gallery'; }); };
      return;
    }
    if (!site.login) { box.innerHTML = ''; return; }
    if (widgetAdded) { box.firstChild && (box.firstChild.textContent = t('login')); return; }
    widgetAdded = true;
    box.innerHTML = '<span>' + esc(t('login')) + '</span>';
    var s = document.createElement('script');
    s.async = true; s.src = 'https://telegram.org/js/telegram-widget.js?22';
    s.setAttribute('data-telegram-login', site.bot); s.setAttribute('data-size', 'medium'); s.setAttribute('data-radius', '12');
    s.setAttribute('data-onauth', 'QSiteAuth(user)'); s.setAttribute('data-request-access', 'write');
    box.appendChild(s);
  }

  // ---------- routes ----------
  function route() {
    var r = (location.hash || '').replace('#', '') || (/\/about$/.test(location.pathname) ? 'about' : 'gallery');
    if (r === 'admin' && !(site.me && site.me.admin)) r = 'gallery';
    ['gallery', 'about', 'admin'].forEach(function (k) { $('view-' + k).hidden = k !== r; });
    document.querySelectorAll('.pf-tab').forEach(function (a) { a.classList.toggle('on', a.dataset.route === r); });
    if (r === 'admin') loadAdmin();
  }
  window.addEventListener('hashchange', route);

  // ---------- gallery ----------
  function paintGrid(from) {
    var g = $('grid'); var html = '';
    for (var i = from; i < arts.length; i++) {
      var a = arts[i];
      html += '<button type="button" class="pf-item" data-i="' + i + '" aria-label="' + esc(a.title || t('title') + ' #' + a.id) + '" style="animation-delay:' + Math.min(i - from, 12) * 40 + 'ms">' +
        '<img src="' + esc(a.thumb) + '" alt="' + esc(a.title || '') + '" loading="lazy" decoding="async"></button>';
    }
    g.insertAdjacentHTML('beforeend', html);
    $('empty').hidden = arts.length > 0;
    $('more').hidden = !hasMore;
  }
  function resetGallery() { arts = []; page = 0; hasMore = true; $('grid').innerHTML = ''; }
  function load() {
    if (loading || !hasMore) return;
    loading = true;
    fetch('/api/portfolio?page=' + (page + 1) + (tag ? '&tag=' + encodeURIComponent(tag) : '') + (bust ? '&v=' + bust : '')).then(function (r) { if (!r.ok) throw new Error('http'); return r.json(); }).then(function (j) {
      page = j.page; hasMore = !!j.hasMore; total = j.total; themes = j.themes || themes;
      if (!site.links) site.links = j.links;
      var from = arts.length; arts = arts.concat(j.arts || []);
      paintStatic(); paintGrid(from);
    }).catch(function () { $('empty').hidden = false; $('empty').textContent = t('error'); }).then(function () { loading = false; });
  }
  $('chips').addEventListener('click', function (e) { var b = e.target.closest('.pf-chip'); if (!b) return; tag = b.dataset.tag || ''; resetGallery(); load(); });
  function open(i) {
    if (i < 0 || i >= arts.length) return;
    cur = i; var a = arts[i];
    $('viewImg').src = a.image; $('viewImg').alt = a.title || '';
    var p = safe(a.postUrl); var vp = $('viewPost'); vp.hidden = !p; if (p) vp.href = p;
    $('view').hidden = false; document.body.style.overflow = 'hidden'; $('viewClose').focus();
  }
  function close() { $('view').hidden = true; document.body.style.overflow = ''; $('viewImg').removeAttribute('src'); var b = document.querySelector('.pf-item[data-i="' + cur + '"]'); if (b) b.focus(); }
  $('grid').addEventListener('click', function (e) { var b = e.target.closest('.pf-item'); if (b) open(Number(b.dataset.i)); });
  $('more').addEventListener('click', load);
  $('viewClose').addEventListener('click', close);
  $('prev').addEventListener('click', function () { open(cur - 1); });
  $('next').addEventListener('click', function () { if (cur + 1 >= arts.length && hasMore) load(); else open(cur + 1); });
  $('view').addEventListener('click', function (e) { if (e.target === $('view')) close(); });
  document.addEventListener('keydown', function (e) {
    if ($('view').hidden) return;
    if (e.key === 'Escape') close(); else if (e.key === 'ArrowLeft') open(cur - 1); else if (e.key === 'ArrowRight') open(cur + 1);
  });

  // ---------- admin (owner only; the server checks the session again) ----------
  function loadAdmin() {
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
  $('adminArts').addEventListener('click', function (e) {
    var b = e.target.closest('[data-pf]'); if (!b) return;
    post('/api/site/admin/portfolio', { id: Number(b.dataset.pf), on: b.dataset.on === '1' }).then(function (x) { if (!x.ok) alert(t('fail') + ': ' + (x.j.error || '')); bust = Date.now(); loadAdmin(); resetGallery(); load(); });
  });
  $('aboutSave').addEventListener('click', function () {
    post('/api/site/admin/about', { ru: $('aboutRu').value, en: $('aboutEn').value }).then(function (x) {
      if (x.ok) { site.about = x.j.about; $('aboutMsg').textContent = t('saved'); paintStatic(); } else $('aboutMsg').textContent = t('fail') + ': ' + (x.j.error || '');
    });
  });

  $('langBtn').addEventListener('click', function () { lang = lang === 'ru' ? 'en' : 'ru'; try { localStorage.setItem(KEY, lang); } catch (e) {} paintStatic(); });
  $('foot').textContent = '© ' + new Date().getFullYear() + ' Quanty';
  fetch('/api/site', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
    if (j) { site = { links: j.links, about: j.about || site.about, me: j.me, bot: j.bot || site.bot, login: !!j.login }; }
    paintStatic(); route();
  }).catch(function () { paintStatic(); route(); });
  paintStatic();
  load();
})();

/* Public portfolio page (/portfolio). Data: GET /api/portfolio. RU/EN, no Telegram needed. */
(function () {
  var T = {
    ru: { title: 'Кванти', subtitle: 'портфолио артов', about: 'Арты Кванти. Новые работы выходят в Telegram-канале, Discord и X.',
      gallery: 'Галерея', empty: 'Скоро здесь появятся арты.', more: 'Показать ещё', post: 'Пост в Telegram', close: 'Закрыть', links: 'Соцсети',
      tg: 'Telegram', dc: 'Discord', x: 'X', ig: 'Instagram', vk: 'VK', bot: 'Mini App', arts: 'артов', error: 'Не удалось загрузить. Обнови страницу.', docTitle: 'Кванти — портфолио артов' },
    en: { title: 'Quanty', subtitle: 'art portfolio', about: 'Quanty’s art. New pieces drop on the Telegram channel, Discord and X.',
      gallery: 'Gallery', empty: 'Art is coming soon.', more: 'Show more', post: 'Telegram post', close: 'Close', links: 'Socials',
      tg: 'Telegram', dc: 'Discord', x: 'X', ig: 'Instagram', vk: 'VK', bot: 'Mini App', arts: 'arts', error: 'Could not load. Refresh the page.', docTitle: 'Quanty — art portfolio' }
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
  var arts = []; var page = 0; var hasMore = true; var links = null; var total = 0; var cur = -1; var loading = false;

  function paintStatic() {
    document.documentElement.lang = lang;
    document.title = t('docTitle');
    document.querySelectorAll('[data-t]').forEach(function (el) { el.textContent = t(el.getAttribute('data-t')); });
    var b = $('langBtn').children; b[0].className = lang === 'ru' ? 'on' : ''; b[1].className = lang === 'en' ? 'on' : '';
    $('links').setAttribute('aria-label', t('links'));
    $('viewClose').setAttribute('aria-label', t('close'));
    $('count').textContent = total ? total + ' ' + t('arts') : '';
    paintLinks();
  }
  function paintLinks() {
    if (!links) return;
    var px = window.px || function () { return ''; };
    var items = [
      [links.telegram, px('telegram'), t('tg')],
      [links.discord, px('discord'), t('dc')],
      [links.x, px('x'), '@Quanty_101_ion'],
      [links.instagram, IG, '@quanty_101_ion'],
      [links.vk, '<span class="vk">VK</span>', links.vkName || 'Quanty family']
    ];
    $('links').innerHTML = items.filter(function (i) { return safe(i[0]); }).map(function (i) {
      return '<a class="pf-link" href="' + esc(safe(i[0])) + '" target="_blank" rel="noopener">' + i[1] + '<span>' + esc(i[2]) + '</span></a>';
    }).join('');
  }
  function paintGrid(from) {
    var g = $('grid');
    var html = '';
    for (var i = from; i < arts.length; i++) {
      var a = arts[i];
      html += '<button type="button" class="pf-item" data-i="' + i + '" aria-label="' + esc(a.title || t('title') + ' #' + a.id) + '" style="animation-delay:' + Math.min(i - from, 12) * 40 + 'ms">' +
        '<img src="' + esc(a.thumb) + '" alt="' + esc(a.title || '') + '" loading="lazy" decoding="async"></button>';
    }
    g.insertAdjacentHTML('beforeend', html);
    $('empty').hidden = arts.length > 0;
    $('more').hidden = !hasMore;
  }
  function load() {
    if (loading || !hasMore) return;
    loading = true;
    fetch('/api/portfolio?page=' + (page + 1)).then(function (r) { if (!r.ok) throw new Error('http'); return r.json(); }).then(function (j) {
      page = j.page; hasMore = !!j.hasMore; total = j.total; links = j.links;
      var from = arts.length; arts = arts.concat(j.arts || []);
      paintStatic(); paintGrid(from);
    }).catch(function () { $('empty').hidden = false; $('empty').textContent = t('error'); }).then(function () { loading = false; });
  }
  function open(i) {
    if (i < 0 || i >= arts.length) return;
    cur = i; var a = arts[i];
    $('viewImg').src = a.image; $('viewImg').alt = a.title || '';
    var post = safe(a.postUrl); var vp = $('viewPost');
    vp.hidden = !post; if (post) vp.href = post;
    $('view').hidden = false; document.body.style.overflow = 'hidden';
    $('viewClose').focus();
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
  $('langBtn').addEventListener('click', function () { lang = lang === 'ru' ? 'en' : 'ru'; try { localStorage.setItem(KEY, lang); } catch (e) {} paintStatic(); });
  $('foot').textContent = '© ' + new Date().getFullYear() + ' Quanty';
  paintStatic();
  load();
})();

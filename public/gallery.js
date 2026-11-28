/* Gallery tab for the Quanty Mini App.
   Contract (backend branch feat/gallery). Header on every call: X-Telegram-Init-Data.
   GET  /api/gallery?page=&sort=new|top&tag=   -> { page, hasMore, items: Art[] }
   GET  /api/gallery/tags                       -> { tags: [{ name, count }] }
   GET  /api/gallery/art-of-day                 -> { date, art: Art | null }
   GET  /api/gallery/:id                        -> Art
   POST /api/gallery/:id/like                   -> { liked: true, likes }
   DELETE /api/gallery/:id/like                 -> { liked: false, likes }
   POST /api/gallery/:id/share                  -> { preparedMessageId }
   Art: { id, title, image, thumb?, author?, caption?, createdAt, likes, liked, tags[] }
   Page numbers are 1-based. sort is "new" or "top". Omit tag for the full grid.
   Share: WebApp.shareMessage(preparedMessageId), else switchInlineQuery, else a t.me link.
   installMock() is only for local checks (?mock=1). It is not the production data source. */
(function (root) {
  'use strict';
  var PAGE_SIZE = 9;
  var BOT = 'Quanty101bot';
  var HEADER = 'X-Telegram-Init-Data';

  function listPath(page, sort, tag) {
    var q = new URLSearchParams();
    q.set('page', String(Math.max(1, Number(page) || 1)));
    q.set('sort', sort === 'top' ? 'top' : 'new');
    if (tag) q.set('tag', String(tag));
    return '/api/gallery?' + q.toString();
  }
  function artPath(id, suffix) {
    return '/api/gallery/' + encodeURIComponent(String(id)) + (suffix || '');
  }
  function clampZoom(s) {
    var n = Number(s);
    if (!isFinite(n)) n = 1;
    return Math.min(4, Math.max(1, n));
  }
  /** Horizontal swipe while not zoomed. 'next' is a finger moving left. */
  function swipeDirection(dx, dy, scale) {
    if (clampZoom(scale) > 1.02) return null;
    if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.2) return null;
    return dx < 0 ? 'next' : 'prev';
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function icon(name) { return typeof root.px === 'function' ? root.px(name) : ''; }
  function say(msg) { if (typeof root.toast === 'function') root.toast(msg); }

  function normalizeArt(raw) {
    if (!raw || raw.id == null || raw.id === '') return null;
    var tags = Array.isArray(raw.tags) ? raw.tags.map(function (t) { return String(t); }).filter(Boolean) : [];
    var image = String(raw.image || '');
    return {
      id: String(raw.id),
      title: String(raw.title || 'Без названия'),
      image: image,
      thumb: String(raw.thumb || image),
      author: String(raw.author || ''),
      caption: String(raw.caption || ''),
      createdAt: String(raw.createdAt || ''),
      likes: Math.max(0, Number(raw.likes) || 0),
      liked: !!raw.liked,
      tags: tags
    };
  }
  function normalizePage(body) {
    body = body || {};
    var items = (Array.isArray(body.items) ? body.items : []).map(normalizeArt).filter(Boolean);
    var hasMore = false;
    if (typeof body.hasMore === 'boolean') hasMore = body.hasMore;
    else if (typeof body.has_more === 'boolean') hasMore = body.has_more;
    if (!items.length) hasMore = false;
    return { page: Number(body.page) || 1, hasMore: hasMore, items: items };
  }
  function normalizeTags(body) {
    var list = Array.isArray(body) ? body : ((body && body.tags) || []);
    return list.map(function (t) {
      if (typeof t === 'string') return { name: t, count: 0 };
      return { name: String((t && (t.name || t.tag)) || ''), count: Math.max(0, Number(t && t.count) || 0) };
    }).filter(function (t) { return t.name; });
  }
  function normalizeArtOfDay(body) {
    if (!body) return { art: null, date: '' };
    var src = body.art || body.item || (body.id != null ? body : null);
    return { art: normalizeArt(src), date: String(body.date || '') };
  }
  function normalizeLike(body) {
    return { liked: !!(body && body.liked), likes: Math.max(0, Number(body && body.likes) || 0) };
  }
  function planShare(o) {
    o = o || {};
    var id = String(o.id == null ? '' : o.id);
    var bot = o.bot || BOT;
    var title = o.title || 'Арт Кванти';
    var start = 'https://t.me/' + bot + '?startapp=art_' + encodeURIComponent(id);
    var text = title + ' — арт Кванти';
    var href = 'https://t.me/share/url?url=' + encodeURIComponent(start) + '&text=' + encodeURIComponent(text);
    var prepared = String(o.preparedMessageId || '');
    var type = 'link';
    if (prepared && o.canShareMessage) type = 'shareMessage';
    else if (o.canSwitchInline) type = 'inline';
    return {
      type: type,
      preparedMessageId: prepared,
      query: 'art_' + id,
      href: href,
      start: start,
      text: text,
      chats: ['users', 'groups', 'channels']
    };
  }

  function headerValue(headers) {
    if (!headers) return '';
    if (typeof headers.get === 'function') {
      var v = headers.get(HEADER) || headers.get(HEADER.toLowerCase());
      return v ? String(v) : '';
    }
    var keys = Object.keys(headers);
    for (var i = 0; i < keys.length; i++) {
      if (String(keys[i]).toLowerCase() === 'x-telegram-init-data') return String(headers[keys[i]] || '');
    }
    return '';
  }

  function createClient(opts) {
    opts = opts || {};
    var fetchImpl = opts.fetch;
    var initData = opts.initData || function () { return ''; };
    function request(method, path) {
      var headers = {};
      headers[HEADER] = String(initData() || '');
      if (method !== 'GET') headers['content-type'] = 'application/json';
      return Promise.resolve().then(function () { return fetchImpl(path, { method: method, headers: headers }); }).then(function (res) {
        return Promise.resolve().then(function () { return res.json(); }).catch(function () { return {}; }).then(function (body) {
          return { ok: !!res.ok, status: res.status, body: body || {} };
        });
      }).catch(function () { return { ok: false, status: 0, body: { error: 'network' } }; });
    }
    return {
      list: function (page, sort, tag) { return request('GET', listPath(page, sort, tag)); },
      tags: function () { return request('GET', '/api/gallery/tags'); },
      artOfDay: function () { return request('GET', '/api/gallery/art-of-day'); },
      one: function (id) { return request('GET', artPath(id)); },
      like: function (id, on) { return request(on ? 'POST' : 'DELETE', artPath(id, '/like')); },
      share: function (id) { return request('POST', artPath(id, '/share')); }
    };
  }

  /* ---------- local mock (same contract, in memory) ---------- */
  var PALETTES = [
    ['#1b1033', '#3b0764', '#f0abfc', '#7c3aed', '#f472b6'],
    ['#0f172a', '#1e1b4b', '#67e8f9', '#818cf8', '#e0e7ff'],
    ['#14532d', '#052e16', '#86efac', '#22c55e', '#fef08a'],
    ['#3b0764', '#4c0519', '#fb7185', '#f472b6', '#fde68a'],
    ['#082f49', '#0c4a6e', '#7dd3fc', '#38bdf8', '#e0f2fe'],
    ['#3f1d0b', '#7c2d12', '#fdba74', '#fb923c', '#fef3c7']
  ];
  function pixelArt(i) {
    var p = PALETTES[i % PALETTES.length];
    var rects = '';
    var sx = 2 + (i % 5);
    var sy = 2 + (i % 3);
    for (var y = 0; y < 16; y++) {
      for (var x = 0; x < 16; x++) {
        var sky = y < 9;
        var c = sky ? p[0] : p[1];
        var dx = x - (9 + (i % 4));
        var dy = y - (3 + (i % 2));
        if (dx * dx + dy * dy < 6) c = p[2];
        if (!sky && ((x * 3 + y * 5 + i * 7) % 11 === 0)) c = p[3];
        if (x >= sx && x < sx + 4 && y >= 8 && y <= 13) c = p[4];
        if (x === sx + 1 && y === 10) c = p[0];
        rects += '<rect x="' + x + '" y="' + y + '" width="1" height="1" fill="' + c + '"/>';
      }
    }
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 16 16" shape-rendering="crispEdges">' + rects + '</svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }
  function seedArts(now) {
    var rows = [
      ['Чёрная дыра', ['космос', 'неон'], 'Кванти', 42, 0],
      ['Неоновый лес', ['неон', 'природа'], 'Кванти', 88, 1],
      ['Портрет Кванти', ['портрет'], 'Кванти', 130, 2],
      ['Лунный прилив', ['космос'], 'Кванти', 17, 3],
      ['Город огней', ['неон'], 'Кванти', 76, 4],
      ['Кристалл', ['абстракция'], 'Кванти', 54, 5],
      ['Орбита', ['космос', 'абстракция'], 'Кванти', 201, 12],
      ['Тихий океан', ['природа'], 'Кванти', 33, 6],
      ['Сигнал', ['неон', 'космос'], 'Кванти', 64, 7],
      ['Сад', ['природа'], 'Кванти', 21, 8],
      ['Маска', ['портрет'], 'Кванти', 97, 9],
      ['Комета', ['космос'], 'Кванти', 150, 15],
      ['Туманность', ['космос', 'абстракция'], 'Кванти', 44, 10],
      ['Окно', ['портрет', 'неон'], 'Кванти', 28, 11],
      ['Северное сияние', ['природа', 'космос'], 'Кванти', 112, 14],
      ['Пиксельный кот', ['портрет'], 'Кванти', 73, 13],
      ['Река', ['природа'], 'Кванти', 19, 16],
      ['Затмение', ['космос', 'неон'], 'Кванти', 58, 18]
    ];
    return rows.map(function (r, i) {
      var img = pixelArt(i);
      return {
        id: String(i + 1),
        title: r[0],
        tags: r[1].slice(),
        author: r[2],
        likes: r[3],
        caption: r[0],
        createdAt: new Date(now - (r[4] * 86400000 + i * 60000)).toISOString(),
        image: img,
        thumb: img
      };
    });
  }
  function createGalleryApi(opts) {
    opts = opts || {};
    var now = opts.now || Date.now();
    var arts = (opts.arts || seedArts(now)).map(function (a) { return Object.assign({}, a, { tags: a.tags.slice() }); });
    var fans = new Set();
    function authed(init) { return !!headerValue(init && init.headers); }
    function present(a, auth) {
      var liked = !!(auth && fans.has(a.id));
      return {
        id: a.id, title: a.title, image: a.image, thumb: a.thumb || a.image,
        author: a.author || '', caption: a.caption || '', createdAt: a.createdAt,
        likes: a.likes + (liked ? 1 : 0), liked: liked, tags: a.tags.slice()
      };
    }
    function find(id) {
      id = decodeURIComponent(String(id));
      for (var i = 0; i < arts.length; i++) if (arts[i].id === id) return arts[i];
      return null;
    }
    function handle(method, url, init) {
      method = String(method || 'GET').toUpperCase();
      var u = new URL(String(url), 'http://gallery.local');
      var path = u.pathname;
      var auth = authed(init);
      if (method === 'GET' && path === '/api/gallery/tags') {
        var map = new Map();
        arts.forEach(function (a) { a.tags.forEach(function (t) { map.set(t, (map.get(t) || 0) + 1); }); });
        var tags = Array.from(map.entries()).sort(function (a, b) { return b[1] - a[1] || a[0].localeCompare(b[0], 'ru'); })
          .map(function (e) { return { name: e[0], count: e[1] }; });
        return { status: 200, body: { tags: tags } };
      }
      if (method === 'GET' && path === '/api/gallery/art-of-day') {
        var date = new Date(now).toISOString().slice(0, 10);
        var h = 0;
        for (var i = 0; i < date.length; i++) h = (h * 33 + date.charCodeAt(i)) >>> 0;
        var pick = arts.length ? present(arts[h % arts.length], auth) : null;
        return { status: 200, body: { date: date, art: pick } };
      }
      if (method === 'GET' && path === '/api/gallery') {
        var sort = u.searchParams.get('sort') === 'top' ? 'top' : 'new';
        var tag = u.searchParams.get('tag') || '';
        var page = Math.max(1, Number(u.searchParams.get('page')) || 1);
        var list = arts.filter(function (a) { return !tag || a.tags.indexOf(tag) >= 0; }).map(function (a) { return present(a, auth); });
        list.sort(function (a, b) {
          if (sort === 'top' && b.likes !== a.likes) return b.likes - a.likes;
          return String(b.createdAt).localeCompare(String(a.createdAt));
        });
        var start = (page - 1) * PAGE_SIZE;
        var items = list.slice(start, start + PAGE_SIZE);
        return { status: 200, body: { page: page, pageSize: PAGE_SIZE, sort: sort, tag: tag, hasMore: start + items.length < list.length, items: items } };
      }
      var m = /^\/api\/gallery\/([^/]+)(?:\/(like|share))?$/.exec(path);
      if (!m) return { status: 404, body: { error: 'not found' } };
      var art = find(m[1]);
      if (!art) return { status: 404, body: { error: 'Арт не найден' } };
      if (!m[2] && method === 'GET') return { status: 200, body: present(art, auth) };
      if (m[2] === 'like' && (method === 'POST' || method === 'DELETE')) {
        if (!auth) return { status: 401, body: { error: 'Только из Telegram Mini App' } };
        if (method === 'POST') fans.add(art.id); else fans.delete(art.id);
        var view = present(art, true);
        return { status: 200, body: { liked: view.liked, likes: view.likes } };
      }
      if (m[2] === 'share' && method === 'POST') {
        if (!auth) return { status: 401, body: { error: 'Только из Telegram Mini App' } };
        return { status: 200, body: { preparedMessageId: 'prep_' + art.id } };
      }
      return { status: 404, body: { error: 'not found' } };
    }
    function asResponse(out) {
      if (typeof Response === 'function') {
        return new Response(JSON.stringify(out.body), { status: out.status, headers: { 'content-type': 'application/json; charset=utf-8' } });
      }
      return { ok: out.status >= 200 && out.status < 300, status: out.status, json: function () { return Promise.resolve(out.body); } };
    }
    return {
      handle: handle,
      fetch: function (url, init) { return Promise.resolve(asResponse(handle((init && init.method) || 'GET', url, init))); }
    };
  }
  function installMock(win, opts) {
    var api = createGalleryApi(opts);
    var orig = win.fetch ? win.fetch.bind(win) : null;
    win.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var path = '';
      try { path = new URL(url, win.location ? win.location.origin : 'http://local').pathname; } catch (e) { path = String(url); }
      if (path === '/api/gallery' || path.indexOf('/api/gallery/') === 0) return api.fetch(url, init || {});
      if (orig) return orig(input, init);
      return Promise.reject(new Error('no fetch'));
    };
    return api;
  }

  /* ---------- DOM ---------- */
  function mount(deps) {
    deps = deps || {};
    var doc = root.document;
    if (!doc) return { isOpen: function () { return false; }, close: function () {}, show: function () {}, open: function () {} };
    var tab = doc.getElementById('tab-gallery');
    var view = doc.getElementById('gView');
    if (!tab || !view) return { isOpen: function () { return false; }, close: function () {}, show: function () {}, open: function () {} };

    var client = createClient({
      fetch: function (url, init) { return root.fetch(url, init); },
      initData: deps.initData || function () { return ''; }
    });
    var tg = function () { return deps.tg ? deps.tg() : (root.Telegram && root.Telegram.WebApp); };
    var ver = deps.versionAtLeast || function (v) { try { return !!(tg() && tg().isVersionAtLeast && tg().isVersionAtLeast(v)); } catch (e) { return false; } };

    var sort = 'new';
    var tag = '';
    var tags = [];
    var items = [];
    var aotd = null;
    var page = 1;
    var hasMore = true;
    var gen = 0;
    var inflight = null;
    var paging = false;
    var open = false;
    var index = 0;
    var likeLock = false;

    var stage = doc.getElementById('gStage');
    var img = doc.getElementById('gImg');
    var titleEl = doc.getElementById('gTitle');
    var subEl = doc.getElementById('gSub');
    var posEl = doc.getElementById('gPos');
    var likeBtn = doc.getElementById('gLike');
    var heartEl = doc.getElementById('gHeart');
    var countEl = doc.getElementById('gCount');
    var shareBtn = doc.getElementById('gShare');
    var closeBtn = doc.getElementById('gClose');
    var grid = doc.getElementById('gGrid');
    var more = doc.getElementById('gMore');
    var errEl = doc.getElementById('gErr');

    var scale = 1, tx = 0, ty = 0;
    var pointers = new Map();
    var gesture = null;

    function $(id) { return doc.getElementById(id); }
    function pix(a) { return !!(a && String(a.image).indexOf('data:image/svg') === 0); }
    function hapticSel() { try { var h = tg() && tg().HapticFeedback; if (h) h.selectionChanged(); } catch (e) {} }
    function hapticLike(on) {
      try {
        var h = tg() && tg().HapticFeedback;
        if (!h || !h.impactOccurred) return;
        h.impactOccurred(on ? 'medium' : 'light');
      } catch (e) {}
    }
    function hapticError() { try { var h = tg() && tg().HapticFeedback; if (h && h.notificationOccurred) h.notificationOccurred('error'); } catch (e) {} }
    function applyTransform(animate) {
      if (!img) return;
      img.classList.toggle('anim', !!animate);
      img.style.transform = 'translate3d(' + tx.toFixed(2) + 'px,' + ty.toFixed(2) + 'px,0) scale(' + scale + ')';
    }
    function resetZoom(animate) { scale = 1; tx = 0; ty = 0; applyTransform(animate); }
    function chrome() { if (typeof deps.onChrome === 'function') deps.onChrome(); }
    function setOpen(v) {
      open = !!v;
      view.hidden = !open;
      view.setAttribute('aria-hidden', open ? 'false' : 'true');
      doc.body.classList.toggle('glock', open);
      chrome();
      if (open && closeBtn) { try { closeBtn.focus(); } catch (e) {} }
    }
    function tabVisible() { return tab.classList.contains('active'); }

    var imgIo = null;
    if (typeof root.IntersectionObserver === 'function') {
      imgIo = new root.IntersectionObserver(function (entries) {
        entries.forEach(function (e) {
          if (!e.isIntersecting) return;
          var node = e.target;
          if (node.dataset && node.dataset.src && node.getAttribute('src') !== node.dataset.src) node.src = node.dataset.src;
          imgIo.unobserve(node);
        });
      }, { rootMargin: '480px' });
    }
    function watchImg(node) {
      if (!node) return;
      if (imgIo) imgIo.observe(node);
      else if (node.dataset && node.dataset.src) node.src = node.dataset.src;
    }

    function paintLike(a, bump) {
      if (!a || !likeBtn) return;
      likeBtn.classList.toggle('on', !!a.liked);
      likeBtn.setAttribute('aria-pressed', a.liked ? 'true' : 'false');
      likeBtn.setAttribute('aria-label', (a.liked ? 'Убрать лайк' : 'Нравится') + ', ' + a.likes);
      if (heartEl) heartEl.innerHTML = icon(a.liked ? 'heart_on' : 'heart');
      if (countEl) countEl.textContent = String(a.likes);
      if (bump) {
        likeBtn.classList.remove('pop');
        if (a.liked) { void likeBtn.offsetWidth; likeBtn.classList.add('pop'); }
      }
    }
    function patchCell(a) {
      if (!a) return;
      tab.querySelectorAll('.gcell[data-id="' + (root.CSS && CSS.escape ? CSS.escape(a.id) : a.id) + '"]').forEach(function (el) {
        el.classList.toggle('liked', !!a.liked);
        var em = el.querySelector('em');
        if (em) em.innerHTML = icon(a.liked ? 'heart_on' : 'heart') + ' ' + a.likes;
      });
    }
    function paintAotd() {
      var host = $('gAotd');
      if (!host) return;
      if (!aotd) { host.innerHTML = ''; return; }
      host.innerHTML = '<button type="button" class="card aotd" data-id="' + esc(aotd.id) + '">' +
        '<img src="' + esc(aotd.image) + '" alt="' + esc(aotd.title) + '"' + (pix(aotd) ? ' class="pix"' : '') + ' decoding="async">' +
        '<span class="aotd-meta"><span class="pill">' + icon('spark') + ' Арт дня</span>' +
        '<b>' + esc(aotd.title) + '</b>' +
        '<small>' + esc(aotd.author || '') + ' ' + icon(aotd.liked ? 'heart_on' : 'heart') + ' ' + aotd.likes + '</small></span></button>';
    }
    function paintTags() {
      var host = $('gTags');
      if (!host) return;
      var all = [{ name: '', label: 'Все' }].concat(tags.map(function (t) { return { name: t.name, label: t.name, count: t.count }; }));
      host.innerHTML = all.map(function (t) {
        var on = t.name === tag;
        return '<button type="button" class="gtag' + (on ? ' on' : '') + '" data-tag="' + esc(t.name) + '" role="tab" aria-selected="' + (on ? 'true' : 'false') + '">' +
          esc(t.label) + (t.name && t.count ? '<small>' + t.count + '</small>' : '') + '</button>';
      }).join('');
    }
    function cell(a) {
      var b = doc.createElement('button');
      b.type = 'button';
      b.className = 'gcell' + (a.liked ? ' liked' : '');
      b.dataset.id = a.id;
      b.innerHTML = '<img alt="' + esc(a.title) + '" data-src="' + esc(a.thumb || a.image) + '"' + (pix(a) ? ' class="pix"' : '') + ' decoding="async" loading="lazy">' +
        '<span class="gcap"><b>' + esc(a.title) + '</b><em>' + icon(a.liked ? 'heart_on' : 'heart') + ' ' + a.likes + '</em></span>';
      watchImg(b.querySelector('img'));
      return b;
    }
    function skeletons() {
      var html = '';
      for (var i = 0; i < 6; i++) html += '<div class="gcell skel"></div>';
      return html;
    }
    function renderGrid(mode) {
      if (!grid) return;
      if (mode !== 'append') grid.innerHTML = '';
      if (!items.length) {
        grid.innerHTML = '<div class="empty"><span class="em">' + icon('gallery') + '</span>' +
          (tag ? 'В этом теге пока пусто.' : 'В галерее пока нет артов.') + '</div>';
        grid.setAttribute('aria-busy', 'false');
        return;
      }
      var from = mode === 'append' ? grid.querySelectorAll('.gcell').length : 0;
      for (var i = from; i < items.length; i++) grid.appendChild(cell(items[i]));
      grid.setAttribute('aria-busy', 'false');
    }
    function fail(msg) {
      if (!errEl) return;
      errEl.innerHTML = esc(msg) + ' <button type="button" id="gRetry">Повторить</button>';
    }
    function syncSame(id, liked, likes, bump) {
      items.forEach(function (it) { if (it.id === id) { it.liked = liked; it.likes = likes; } });
      if (aotd && aotd.id === id) { aotd.liked = liked; aotd.likes = likes; paintAotd(); }
      var cur = items.filter(function (it) { return it.id === id; })[0];
      if (cur) patchCell(cur);
      if (open && items[index] && items[index].id === id) paintLike(items[index], !!bump);
    }
    function reveal() {
      var a = items[index];
      if (!a) return;
      resetZoom(false);
      if (img) {
        img.classList.toggle('pix', pix(a));
        img.alt = a.title;
        img.src = a.image || a.thumb || '';
      }
      if (titleEl) titleEl.textContent = a.title;
      if (subEl) subEl.textContent = [a.author, (a.tags || []).slice(0, 3).join(' · ')].filter(Boolean).join(' · ');
      if (posEl) posEl.textContent = (index + 1) + ' / ' + (hasMore ? String(items.length) + '+' : String(items.length));
      paintLike(a, false);
      [index - 1, index + 1].forEach(function (i) {
        var n = items[i];
        if (n && n.image) { var pre = new root.Image(); pre.src = n.image; }
      });
    }
    function openAt(i) {
      if (i < 0 || i >= items.length) return;
      index = i;
      setOpen(true);
      reveal();
    }
    function close() {
      if (!open) return;
      setOpen(false);
      resetZoom(false);
    }
    function maybeFill() {
      if (!tabVisible() || !hasMore || paging || !more) return;
      var r = more.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return;
      if (r.top < (root.innerHeight || 800) + 480) loadMore();
    }
    function doRefresh(token) {
      paging = false;
      hasMore = true;
      page = 1;
      if (errEl) errEl.textContent = '';
      if (grid) { grid.innerHTML = skeletons(); grid.setAttribute('aria-busy', 'true'); }
      return Promise.all([client.artOfDay(), client.tags(), client.list(1, sort, tag)]).then(function (all) {
        if (token !== gen) return;
        var day = all[0], tagRes = all[1], listRes = all[2];
        if (!listRes.ok) {
          items = [];
          hasMore = false;
          if (grid) grid.innerHTML = '';
          fail(listRes.status === 0 ? 'Нет связи с галереей.' : 'Галерея не ответила.');
          return;
        }
        aotd = day.ok ? normalizeArtOfDay(day.body).art : null;
        tags = tagRes.ok ? normalizeTags(tagRes.body) : [];
        var data = normalizePage(listRes.body);
        items = data.items;
        hasMore = data.hasMore;
        page = 1;
        paintAotd();
        paintTags();
        renderGrid('replace');
        if (open) {
          var id = items[index] && items[index].id;
          var ni = id ? items.findIndex(function (a) { return a.id === id; }) : 0;
          if (ni < 0) { close(); } else { index = ni; reveal(); }
        }
        maybeFill();
      });
    }
    function reload() {
      var token = ++gen;
      var job = doRefresh(token).finally(function () { if (inflight === job) inflight = null; });
      inflight = job;
      return job;
    }
    function loadMore() {
      if (paging || !hasMore || !items.length) return Promise.resolve();
      if (!tabVisible() && !open) return Promise.resolve();
      paging = true;
      var token = gen;
      var want = page + 1;
      if (more) more.textContent = 'Загрузка…';
      return client.list(want, sort, tag).then(function (res) {
        if (token !== gen) return;
        if (!res.ok) { hasMore = false; fail('Не удалось загрузить ещё.'); return; }
        var data = normalizePage(res.body);
        if (!data.items.length) { hasMore = false; return; }
        page = want;
        hasMore = data.hasMore;
        var seen = {};
        items.forEach(function (a) { seen[a.id] = 1; });
        data.items.forEach(function (a) { if (!seen[a.id]) items.push(a); });
        renderGrid('append');
      }).finally(function () {
        paging = false;
        if (more && token === gen) more.textContent = '';
        if (token === gen) maybeFill();
      });
    }
    function show() {
      if (!items.length && !inflight) reload();
      else maybeFill();
    }
    function openById(id) {
      id = String(id);
      var ready = inflight ? inflight : (!items.length ? reload() : Promise.resolve());
      return ready.then(function () {
        var i = items.findIndex(function (a) { return a.id === id; });
        if (i >= 0) { openAt(i); return; }
        return client.one(id).then(function (res) {
          var art = res.ok ? normalizeArt(res.body) : null;
          if (!art) { say('Арт не найден'); return; }
          var j = items.findIndex(function (a) { return a.id === art.id; });
          if (j < 0) { items.unshift(art); j = 0; renderGrid('replace'); }
          openAt(j);
        });
      });
    }
    function setSort(next) {
      next = next === 'top' ? 'top' : 'new';
      if (next === sort) return;
      sort = next;
      tab.querySelectorAll('#gSeg button').forEach(function (b) {
        var on = b.dataset.sort === sort;
        b.classList.toggle('on', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      hapticSel();
      reload();
    }
    function setTag(next) {
      next = String(next || '');
      if (next === tag) return;
      tag = next;
      hapticSel();
      reload();
    }
    function toggleLike() {
      var a = items[index];
      if (!a || likeLock) return;
      if (!(deps.initData && deps.initData())) { say('Открой Mini App из бота, чтобы поставить лайк'); return; }
      var want = !a.liked;
      var prevLiked = a.liked, prevLikes = a.likes;
      likeLock = true;
      syncSame(a.id, want, Math.max(0, a.likes + (want ? 1 : -1)), want);
      hapticLike(want);
      client.like(a.id, want).then(function (res) {
        if (!res.ok) {
          syncSame(a.id, prevLiked, prevLikes, false);
          say(res.status === 401 ? 'Открой Mini App из бота, чтобы поставить лайк' : 'Лайк не сохранился');
          hapticError();
          return;
        }
        var body = normalizeLike(res.body);
        syncSame(a.id, body.liked, body.likes, false);
      }).finally(function () { likeLock = false; });
    }
    function openLink(plan) {
      var app = tg();
      if (app && app.openTelegramLink) { app.openTelegramLink(plan.href); return; }
      var w = null;
      try { w = root.open(plan.href, '_blank', 'noopener'); } catch (e) {}
      if (w) return;
      var clip = root.navigator && root.navigator.clipboard;
      if (clip && clip.writeText) {
        clip.writeText(plan.start).then(function () { say('Ссылка скопирована'); }).catch(function () { say(plan.start); });
      } else say(plan.start);
    }
    function doShare(a) {
      if (!a) return;
      hapticSel();
      var run = function (prepared) {
        var app = tg();
        var plan = planShare({
          preparedMessageId: prepared,
          canShareMessage: !!(app && ver('8.0') && typeof app.shareMessage === 'function'),
          canSwitchInline: !!(app && typeof app.switchInlineQuery === 'function'),
          id: a.id,
          title: a.title,
          bot: BOT
        });
        if (plan.type === 'shareMessage') {
          try {
            app.shareMessage(plan.preparedMessageId, function (ok) { say(ok ? 'Отправлено ✅' : 'Не отправлено'); });
            return;
          } catch (e) {}
          if (app && typeof app.switchInlineQuery === 'function') {
            try { app.switchInlineQuery(plan.query, plan.chats); return; } catch (e2) {}
          }
        } else if (plan.type === 'inline') {
          try { app.switchInlineQuery(plan.query, plan.chats); return; } catch (e3) {}
        }
        openLink(plan);
      };
      client.share(a.id).then(function (res) {
        run(res.ok ? String((res.body && res.body.preparedMessageId) || '') : '');
      }).catch(function () { run(''); });
    }
    function go(dir) {
      var step = function () {
        var n = index + dir;
        if (n < 0 || n >= items.length) { tx = 0; ty = 0; scale = 1; applyTransform(true); return; }
        index = n;
        reveal();
      };
      if (dir > 0 && index >= items.length - 1 && hasMore) return loadMore().then(step);
      step();
      return Promise.resolve();
    }

    function bindGestures() {
      if (!stage) return;
      var lastTap = 0, lastX = 0, lastY = 0;
      stage.addEventListener('pointerdown', function (e) {
        if (e.button != null && e.button !== 0) return;
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        try { stage.setPointerCapture(e.pointerId); } catch (err) {}
        if (pointers.size >= 2) {
          var pts = Array.from(pointers.values());
          gesture = { pinched: true, dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1, scale: scale, x: e.clientX, y: e.clientY, tx: tx, ty: ty };
        } else {
          gesture = { pinched: false, scale: scale, x: e.clientX, y: e.clientY, tx: tx, ty: ty };
        }
        if (img) img.classList.remove('anim');
      });
      stage.addEventListener('pointermove', function (e) {
        if (!pointers.has(e.pointerId) || !gesture) return;
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pointers.size >= 2) {
          var pts = Array.from(pointers.values());
          var d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
          gesture.pinched = true;
          scale = clampZoom(gesture.scale * (d / (gesture.dist || 1)));
          if (scale <= 1) { scale = 1; tx = 0; ty = 0; }
          applyTransform(false);
          return;
        }
        var dx = e.clientX - gesture.x, dy = e.clientY - gesture.y;
        if (scale > 1) { tx = gesture.tx + dx; ty = gesture.ty + dy; }
        else { tx = dx; ty = dy * 0.15; }
        applyTransform(false);
      });
      function end(e) {
        if (!pointers.has(e.pointerId)) return;
        pointers.delete(e.pointerId);
        if (pointers.size > 0) {
          if (pointers.size < 2 && gesture) gesture.pinched = true;
          return;
        }
        if (!gesture) return;
        var dx = e.clientX - gesture.x, dy = e.clientY - gesture.y;
        var pinched = gesture.pinched;
        gesture = null;
        if (!pinched && scale <= 1.02) {
          var dir = swipeDirection(dx, dy, 1);
          if (dir) { tx = 0; ty = 0; scale = 1; go(dir === 'next' ? 1 : -1); return; }
          var now = Date.now();
          if (Math.abs(dx) < 8 && Math.abs(dy) < 8 && now - lastTap < 280 && Math.abs(e.clientX - lastX) < 36) {
            if (scale > 1) resetZoom(true); else { scale = 2; applyTransform(true); }
            lastTap = 0;
            return;
          }
          lastTap = now; lastX = e.clientX; lastY = e.clientY;
        }
        if (scale <= 1.02) { scale = 1; tx = 0; ty = 0; }
        applyTransform(true);
      }
      stage.addEventListener('pointerup', end);
      stage.addEventListener('pointercancel', end);
      stage.addEventListener('touchmove', function (e) { if (open) e.preventDefault(); }, { passive: false });
      stage.addEventListener('wheel', function (e) {
        if (!open) return;
        e.preventDefault();
        scale = clampZoom(scale * (e.deltaY < 0 ? 1.08 : 0.92));
        if (scale === 1) { tx = 0; ty = 0; }
        applyTransform(true);
      }, { passive: false });
    }

    tab.addEventListener('click', function (e) {
      var retry = e.target.closest && e.target.closest('#gRetry');
      if (retry) { reload(); return; }
      var sortBtn = e.target.closest && e.target.closest('#gSeg [data-sort]');
      if (sortBtn) { setSort(sortBtn.dataset.sort); return; }
      var tagBtn = e.target.closest && e.target.closest('#gTags [data-tag]');
      if (tagBtn) { setTag(tagBtn.dataset.tag || ''); return; }
      var hit = e.target.closest && e.target.closest('.gcell, .aotd');
      if (hit && hit.dataset.id) {
        var at = items.findIndex(function (a) { return a.id === hit.dataset.id; });
        if (at < 0 && aotd && aotd.id === hit.dataset.id) {
          items.unshift(aotd);
          renderGrid('replace');
          at = 0;
        }
        openAt(at);
      }
    });
    if (closeBtn) closeBtn.addEventListener('click', close);
    if (likeBtn) likeBtn.addEventListener('click', toggleLike);
    if (shareBtn) shareBtn.addEventListener('click', function () { doShare(items[index]); });
    doc.addEventListener('keydown', function (e) {
      if (!open) return;
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
    });
    if (typeof root.IntersectionObserver === 'function' && more) {
      var pageIo = new root.IntersectionObserver(function (entries) {
        if (entries.some(function (e) { return e.isIntersecting; })) loadMore();
      }, { rootMargin: '480px' });
      pageIo.observe(more);
    }
    bindGestures();
    if (heartEl && !heartEl.innerHTML) heartEl.innerHTML = icon('heart');

    function artFromStart(sp) {
      var m = /^art_([A-Za-z0-9_-]+)$/.exec(String(sp || ''));
      return m ? m[1] : '';
    }
    var startId = artFromStart(typeof deps.startParam === 'function' ? deps.startParam() : '');
    if (startId) {
      Promise.resolve().then(function () {
        if (typeof deps.showTab === 'function') deps.showTab('gallery');
        openById(startId);
      });
    }

    return {
      isOpen: function () { return open; },
      close: close,
      show: show,
      open: openById
    };
  }

  var api = {
    PAGE_SIZE: PAGE_SIZE,
    BOT: BOT,
    HEADER: HEADER,
    listPath: listPath,
    clampZoom: clampZoom,
    swipeDirection: swipeDirection,
    normalizeArt: normalizeArt,
    normalizePage: normalizePage,
    normalizeTags: normalizeTags,
    normalizeArtOfDay: normalizeArtOfDay,
    normalizeLike: normalizeLike,
    planShare: planShare,
    createClient: createClient,
    createGalleryApi: createGalleryApi,
    seedArts: seedArts,
    installMock: installMock,
    mount: mount
  };
  root.Gallery = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);

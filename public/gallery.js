/* Gallery tab for the Quanty Mini App.
   Contract aligned with the gallery API. Header: X-Telegram-Init-Data.
   GET  /api/gallery?page=&sort=new|top&tag=  -> { arts, page, pageSize, pages, total, hasMore }
   GET  /api/gallery/tags                      -> { tags: [{ tag, count }] }
   GET  /api/gallery/art-of-day                -> { date, tz, art }
   GET  /api/gallery/week-top                 -> { week, from, to, tz, posted, arts }
   GET  /api/gallery/:id                       -> Art
   POST /api/gallery/:id/like                  -> { liked: true, likes }
   DELETE /api/gallery/:id/like                -> { liked: false, likes }
   POST /api/gallery/:id/share                 -> { preparedMessageId }
   GET  /api/gallery/:id/reactions             -> { reactions: [{ emoji, count, mine }] }
   POST /api/gallery/:id/reactions { emoji }   -> same, toggles that emoji for the user
   GET  /api/gallery/:id/comments?page=        -> { comments, page, pageSize, pages, total, hasMore }
   POST /api/gallery/:id/comments { text }     -> { comment, total }
   DELETE /api/gallery/:id/comments/:commentId -> { ok, total }
   Art: { id, title|null, caption|null, author:{name}, tags, likes, liked, commentCount,
          reactions, createdAt, postUrl, xUrl, hasImage,
          image:"/api/gallery/:id/image", thumb:"/api/gallery/:id/thumb" }
   pageSize is 20. hasMore is also true when page < pages.
   Arts with hasImage:false are not shown. title null is hidden, never replaced with a placeholder.
   image/thumb: only https: or a same-origin relative path.
   Share: WebApp.shareMessage(preparedMessageId), otherwise the post link (postUrl). No inline query.
   ?mock=1 replaces /api/gallery only on localhost. */
(function (root) {
  'use strict';
  var PAGE_SIZE = 20;
  var COMMENT_PAGE = 20;
  var BOT = 'Quanty101bot';
  var HEADER = 'X-Telegram-Init-Data';
  var REACTIONS = ['🔥', '😍', '🤩', '👏', '✨'];

  function listPath(page, sort, tag) {
    var q = new URLSearchParams();
    q.set('page', String(Math.max(1, Number(page) || 1)));
    q.set('sort', sort === 'top' ? 'top' : 'new');
    if (tag) q.set('tag', String(tag));
    var f = root.QGalleryFilter && root.QGalleryFilter.query && root.QGalleryFilter.query();
    if (f) {
      if (f.q) q.set('q', String(f.q));
      if (f.group) q.set('group', String(f.group));
      if (f.fav) q.set('fav', '1');
    }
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
  /** UI strings live in public/i18n.js (gallery.* keys); without it the key itself is shown. */
  function T(key, vars) { return root.QI && typeof root.QI.t === 'function' ? root.QI.t(key, vars) : key; }
  function isLocalHost(host) {
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  }
  /** https URL, or a single-slash relative path. Rejects http, data, javascript and protocol-relative URLs. */
  function safeHttps(u) {
    if (u == null || u === '') return '';
    try {
      var url = new URL(String(u));
      if (url.protocol === 'https:') return url.toString();
    } catch (e) {}
    return '';
  }
  function safeMediaUrl(u) {
    if (u == null) return '';
    var s = String(u).trim();
    if (!s || /[\s\\]/.test(s)) return '';
    if (s.charAt(0) === '/' && s.charAt(1) !== '/') return s;
    return safeHttps(s);
  }

  function normalizeArt(raw) {
    if (!raw || raw.id == null || raw.id === '') return null;
    if (raw.hasImage === false) return null;
    var image = safeMediaUrl(raw.image);
    var thumb = safeMediaUrl(raw.thumb);
    if (!image && !thumb) return null;
    if (!image) image = thumb;
    if (!thumb) thumb = image;
    var title = raw.title == null ? null : String(raw.title).trim();
    if (!title) title = null;
    var authorName = '';
    if (raw.author && typeof raw.author === 'object') authorName = String(raw.author.name || '').trim();
    var tags = Array.isArray(raw.tags) ? raw.tags.map(function (t) { return String(t); }).filter(Boolean) : [];
    return {
      id: String(raw.id),
      title: title,
      caption: raw.caption == null ? null : String(raw.caption),
      author: authorName,
      image: image,
      thumb: thumb,
      postUrl: safeHttps(raw.postUrl),
      xUrl: raw.xUrl == null || raw.xUrl === '' ? null : (safeHttps(raw.xUrl) || null),
      hasImage: true,
      createdAt: String(raw.createdAt || ''),
      likes: Math.max(0, Number(raw.likes) || 0),
      liked: !!raw.liked,
      favorite: !!raw.favorite,
      commentCount: Math.max(0, Number(raw.commentCount) || 0),
      reactions: normalizeReactions(raw.reactions),
      tags: tags
    };
  }
  function normalizeReactions(list) {
    var by = {};
    var rows = Array.isArray(list) ? list : [];
    rows.forEach(function (r) {
      if (!r || REACTIONS.indexOf(r.emoji) < 0) return;
      by[r.emoji] = { emoji: r.emoji, count: Math.max(0, Number(r.count) || 0), mine: !!r.mine };
    });
    return REACTIONS.map(function (e) {
      return by[e] || { emoji: e, count: 0, mine: false };
    });
  }
  function normalizeComment(raw) {
    if (!raw || raw.id == null || raw.id === '') return null;
    var name = '';
    if (raw.author && typeof raw.author === 'object') name = String(raw.author.name || '');
    else if (typeof raw.author === 'string') name = raw.author;
    name = name.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 80);
    var text = String(raw.text == null ? (raw.body == null ? '' : raw.body) : raw.text);
    text = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
    var chars = Array.from(text);
    if (chars.length > 500) text = chars.slice(0, 500).join('');
    return {
      id: String(raw.id),
      author: name,
      text: text,
      createdAt: String(raw.createdAt || ''),
      mine: !!raw.mine,
      canDelete: !!(raw.canDelete || raw.mine)
    };
  }
  function normalizeComments(body) {
    body = body || {};
    var list = Array.isArray(body.comments) ? body.comments.map(normalizeComment).filter(Boolean) : [];
    var page = Number(body.page);
    if (!isFinite(page) || page < 1) page = 1;
    var pages = Number(body.pages);
    var hasMore = typeof body.hasMore === 'boolean' ? body.hasMore : false;
    if (isFinite(pages) && page < pages) hasMore = true;
    return {
      comments: list,
      page: page,
      pageSize: Number(body.pageSize) || COMMENT_PAGE,
      pages: isFinite(pages) ? pages : 0,
      total: Math.max(0, Number(body.total) || 0),
      hasMore: hasMore
    };
  }
  function normalizePage(body) {
    body = body || {};
    var list = Array.isArray(body.arts) ? body.arts : [];
    var items = list.map(normalizeArt).filter(Boolean);
    var page = Number(body.page);
    if (!isFinite(page) || page < 1) page = 1;
    var pages = Number(body.pages);
    var hasMore = typeof body.hasMore === 'boolean' ? body.hasMore : false;
    if (isFinite(pages) && page < pages) hasMore = true;
    if (!items.length && !(isFinite(pages) && page < pages)) hasMore = false;
    return {
      page: page,
      pageSize: Number(body.pageSize) || PAGE_SIZE,
      pages: isFinite(pages) ? pages : 0,
      total: Math.max(0, Number(body.total) || 0),
      hasMore: hasMore,
      items: items
    };
  }
  function normalizeTags(body) {
    var list = Array.isArray(body) ? body : ((body && body.tags) || []);
    return list.map(function (t) {
      if (typeof t === 'string') return { name: t, count: 0, group: '', label: null };
      var lb = t && t.label && typeof t.label === 'object' ? { ru: String(t.label.ru || ''), en: String(t.label.en || '') } : null;
      return { name: String((t && (t.name || t.tag)) || ''), count: Math.max(0, Number(t && t.count) || 0), group: String((t && t.group) || ''), label: lb };
    }).filter(function (t) { return t.name; });
  }
  function normalizeArtOfDay(body) {
    if (!body) return { art: null, date: '', tz: '' };
    return { art: normalizeArt(body.art), date: String(body.date || ''), tz: String(body.tz || '') };
  }
  function normalizeWeekTop(body) {
    body = body || {};
    var list = Array.isArray(body.arts) ? body.arts : [];
    var arts = list.map(function (raw, i) {
      var a = normalizeArt(raw);
      if (!a) return null;
      a.place = Math.max(1, Number(raw.place) || (i + 1));
      a.weekLikes = Math.max(0, Number(raw.weekLikes) || 0);
      return a;
    }).filter(Boolean);
    return {
      week: String(body.week || ''),
      from: String(body.from || ''),
      to: String(body.to || ''),
      tz: String(body.tz || ''),
      posted: !!body.posted,
      arts: arts
    };
  }
  function normalizeLike(body) {
    return { liked: !!(body && body.liked), likes: Math.max(0, Number(body && body.likes) || 0) };
  }
  function planShare(o) {
    o = o || {};
    var prepared = String(o.preparedMessageId || '');
    var href = safeHttps(o.postUrl);
    return {
      type: prepared && o.canShareMessage ? 'shareMessage' : 'link',
      preparedMessageId: prepared,
      href: href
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
    function request(method, path, body) {
      var headers = {};
      headers[HEADER] = String(initData() || '');
      var init = { method: method, headers: headers };
      if (method !== 'GET') headers['content-type'] = 'application/json';
      if (body !== undefined) init.body = JSON.stringify(body);
      return Promise.resolve().then(function () { return fetchImpl(path, init); }).then(function (res) {
        return Promise.resolve().then(function () { return res.json(); }).catch(function () { return {}; }).then(function (body) {
          return { ok: !!res.ok, status: res.status, body: body || {} };
        });
      }).catch(function () { return { ok: false, status: 0, body: { error: 'network' } }; });
    }
    return {
      list: function (page, sort, tag) { return request('GET', listPath(page, sort, tag)); },
      tags: function () { return request('GET', '/api/gallery/tags'); },
      artOfDay: function () { return request('GET', '/api/gallery/art-of-day'); },
      weekTop: function () { return request('GET', '/api/gallery/week-top'); },
      one: function (id) { return request('GET', artPath(id)); },
      favorite: function (id, on) { return request(on ? 'POST' : 'DELETE', artPath(id, '/favorite')); },
      setTags: function (id, tags) { return request('PUT', artPath(id, '/tags'), { tags: tags }); },
      like: function (id, on) { return request(on ? 'POST' : 'DELETE', artPath(id, '/like')); },
      share: function (id) { return request('POST', artPath(id, '/share')); },
      reactions: function (id) { return request('GET', artPath(id, '/reactions')); },
      react: function (id, emoji) { return request('POST', artPath(id, '/reactions'), { emoji: emoji }); },
      comments: function (id, page) { return request('GET', artPath(id, '/comments') + '?page=' + encodeURIComponent(String(page || 1))); },
      addComment: function (id, text) { return request('POST', artPath(id, '/comments'), { text: text }); },
      deleteComment: function (id, commentId) { return request('DELETE', artPath(id, '/comments/' + encodeURIComponent(String(commentId)))); }
    };
  }

  /* ---------- local mock (same contract, in memory). Pictures are static files: the dev server has no /image route until the gallery API is mounted. ---------- */
  function seedArts(now) {
    var rows = [
      ['Чёрная дыра', ['космос', 'неон'], 42, 0, true],
      ['Неоновый лес', ['неон', 'природа'], 88, 1, true],
      ['Портрет Кванти', ['портрет'], 130, 2, true],
      [null, ['космос'], 17, 3, true],
      ['Город огней', ['неон'], 76, 4, true],
      ['Кристалл', ['абстракция'], 54, 5, true],
      ['Орбита', ['космос', 'абстракция'], 201, 12, true],
      ['Тихий океан', ['природа'], 33, 6, true],
      ['Сигнал', ['неон', 'космос'], 64, 7, true],
      ['Сад', ['природа'], 21, 8, true],
      ['Маска', ['портрет'], 97, 9, true],
      ['Комета', ['космос'], 150, 15, true],
      ['Туманность', ['космос', 'абстракция'], 44, 10, true],
      ['Окно', ['портрет', 'неон'], 28, 11, true],
      ['Северное сияние', ['природа', 'космос'], 112, 14, true],
      ['Пиксельный кот', ['портрет'], 73, 13, true],
      ['Река', ['природа'], 19, 16, true],
      ['Затмение', ['космос', 'неон'], 58, 18, true],
      ['Маяк', ['природа'], 40, 19, true],
      ['Пульс', ['неон'], 36, 20, true],
      ['Кольцо', ['космос'], 25, 21, true],
      ['Тишина', ['абстракция'], 11, 22, true],
      ['Без кадра', ['портрет'], 8, 30, false],
      ['Черновик', ['абстракция'], 4, 31, false]
    ];
    return rows.map(function (r, i) {
      var id = String(i + 1);
      return {
        id: id,
        title: r[0],
        tags: r[1].slice(),
        authorName: 'Кванти',
        likes: r[2],
        caption: r[0],
        hasImage: r[4] !== false,
        createdAt: new Date(now - (r[3] * 86400000 + i * 60000)).toISOString(),
        postUrl: 'https://t.me/Quanty101bot/' + id,
        xUrl: i % 5 === 0 ? 'https://x.com/quanty/status/' + id : null
      };
    });
  }
  function createGalleryApi(opts) {
    opts = opts || {};
    var now = opts.now || Date.now();
    var arts = (opts.arts || seedArts(now)).map(function (a) { return Object.assign({}, a, { tags: a.tags.slice() }); });
    var fans = new Set();
    var commentSeq = 1;
    function authed(init) { return !!headerValue(init && init.headers); }
    function actorOf(init) { return headerValue(init && init.headers); }
    function readJson(init) {
      if (!init || init.body == null || init.body === '') return {};
      try { return JSON.parse(String(init.body)); } catch (e) { return null; }
    }
    function reactList(a, actor) {
      var box = a._react || {};
      return REACTIONS.map(function (e) {
        var slot = box[e] || { count: 0, who: {} };
        return { emoji: e, count: slot.count, mine: !!(actor && slot.who && slot.who[actor]) };
      });
    }
    function present(a, auth, actor) {
      var liked = !!(auth && fans.has(a.id));
      return {
        id: Number(a.id),
        title: a.title == null ? null : a.title,
        caption: a.caption == null ? null : a.caption,
        author: { name: a.authorName || '' },
        tags: a.tags.slice(),
        likes: a.likes + (liked ? 1 : 0),
        liked: !!liked,
        commentCount: (a._comments || []).length,
        reactions: reactList(a, actor || ''),
        createdAt: a.createdAt,
        postUrl: a.postUrl,
        xUrl: a.xUrl,
        hasImage: a.hasImage !== false,
        image: a.hasImage === false ? '' : '/static/quanty-px.png',
        thumb: a.hasImage === false ? '' : '/static/quanty-px-sm.png'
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
      var actor = actorOf(init);
      if (method === 'GET' && path === '/api/gallery/tags') {
        var map = new Map();
        arts.forEach(function (a) { a.tags.forEach(function (t) { map.set(t, (map.get(t) || 0) + 1); }); });
        var tags = Array.from(map.entries()).sort(function (a, b) { return b[1] - a[1] || a[0].localeCompare(b[0], 'ru'); })
          .map(function (e) { return { tag: e[0], count: e[1] }; });
        return { status: 200, body: { tags: tags } };
      }
      if (method === 'GET' && path === '/api/gallery/art-of-day') {
        var pool = arts.filter(function (a) { return a.hasImage !== false; });
        if (!pool.length) return { status: 404, body: { error: 'В галерее пока нет артов' } };
        var date = new Date(now).toISOString().slice(0, 10);
        var h = 0;
        for (var i = 0; i < date.length; i++) h = (h * 33 + date.charCodeAt(i)) >>> 0;
        return { status: 200, body: { date: date, tz: 'Asia/Yekaterinburg', art: present(pool[h % pool.length], auth, actor) } };
      }
      if (method === 'GET' && path === '/api/gallery/week-top') {
        var top = arts.filter(function (a) { return a.hasImage !== false; }).slice().sort(function (a, b) { return b.likes - a.likes; }).slice(0, 5);
        return {
          status: 200,
          body: {
            week: '2026-11-29',
            from: new Date(now - 7 * 86400000).toISOString(),
            to: new Date(now).toISOString(),
            tz: 'Asia/Yekaterinburg',
            posted: false,
            arts: top.map(function (a, i) {
              var card = present(a, auth);
              card.place = i + 1;
              card.weekLikes = a.likes;
              return card;
            })
          }
        };
      }
      if (method === 'GET' && path === '/api/gallery') {
        var sort = u.searchParams.get('sort') === 'top' ? 'top' : 'new';
        var tag = u.searchParams.get('tag') || '';
        var page = Math.max(1, Number(u.searchParams.get('page')) || 1);
        var list = arts.filter(function (a) { return !tag || a.tags.indexOf(tag) >= 0; }).map(function (a) { return present(a, auth, actor); });
        list.sort(function (a, b) {
          if (sort === 'top' && b.likes !== a.likes) return b.likes - a.likes;
          return String(b.createdAt).localeCompare(String(a.createdAt));
        });
        var total = list.length;
        var pages = total ? Math.ceil(total / PAGE_SIZE) : 0;
        var start = (page - 1) * PAGE_SIZE;
        var slice = list.slice(start, start + PAGE_SIZE);
        return { status: 200, body: { arts: slice, page: page, pageSize: PAGE_SIZE, pages: pages, total: total, sort: sort, tag: tag || null, hasMore: page < pages } };
      }
      var social = /^\/api\/gallery\/([^/]+)\/(reactions|comments)(?:\/([^/]+))?$/.exec(path);
      if (social) {
        var sart = find(social[1]);
        if (!sart) return { status: 404, body: { error: 'Арт не найден' } };
        if (social[2] === 'reactions') {
          if (social[3]) return { status: 404, body: { error: 'not found' } };
          if (method === 'GET') return { status: 200, body: { reactions: reactList(sart, actor) } };
          if (method !== 'POST') return { status: 405, body: { error: 'method not allowed' } };
          if (!auth) return { status: 401, body: { error: 'Только из Telegram Mini App' } };
          var payload = readJson(init);
          if (!payload) return { status: 400, body: { error: 'Некорректный JSON' } };
          var emoji = payload.emoji;
          if (REACTIONS.indexOf(emoji) < 0) return { status: 400, body: { error: 'Неизвестная реакция', code: 'bad_emoji' } };
          sart._react = sart._react || {};
          var slot = sart._react[emoji] || { count: 0, who: {} };
          if (slot.who[actor]) { delete slot.who[actor]; slot.count = Math.max(0, slot.count - 1); }
          else { slot.who[actor] = 1; slot.count += 1; }
          sart._react[emoji] = slot;
          return { status: 200, body: { reactions: reactList(sart, actor) } };
        }
        sart._comments = sart._comments || [];
        if (method === 'GET' && !social[3]) {
          var page = Math.max(1, Number(u.searchParams.get('page')) || 1);
          var ordered = sart._comments.slice().sort(function (a, b) { return b.id - a.id; });
          var ctotal = ordered.length;
          var cpages = ctotal ? Math.ceil(ctotal / COMMENT_PAGE) : 0;
          var sliceC = ordered.slice((page - 1) * COMMENT_PAGE, page * COMMENT_PAGE).map(function (c) {
            var mine = c.actor === actor;
            return { id: c.id, author: { name: c.author }, text: c.text, createdAt: c.createdAt, mine: mine, canDelete: mine || actor === 'owner' };
          });
          return { status: 200, body: { comments: sliceC, page: page, pageSize: COMMENT_PAGE, pages: cpages, total: ctotal, hasMore: page < cpages } };
        }
        if (method === 'POST' && !social[3]) {
          if (!auth) return { status: 401, body: { error: 'Только из Telegram Mini App' } };
          var body = readJson(init);
          if (!body) return { status: 400, body: { error: 'Некорректный JSON' } };
          var text = String(body.text == null ? '' : body.text).trim();
          if (!text) return { status: 400, body: { error: 'Напиши комментарий', code: 'empty' } };
          if (Array.from(text).length > 500) return { status: 400, body: { error: 'Не длиннее 500 символов', code: 'too_long' } };
          var cid = commentSeq++;
          var row = { id: cid, actor: actor, author: 'Кванти', text: text, createdAt: new Date(now).toISOString() };
          sart._comments.push(row);
          return { status: 200, body: { comment: { id: cid, author: { name: row.author }, text: text, createdAt: row.createdAt, mine: true, canDelete: true }, total: sart._comments.length } };
        }
        if (method === 'DELETE' && social[3]) {
          if (!auth) return { status: 401, body: { error: 'Только из Telegram Mini App' } };
          var idx = -1;
          for (var ci = 0; ci < sart._comments.length; ci++) if (String(sart._comments[ci].id) === String(social[3])) idx = ci;
          if (idx < 0) return { status: 404, body: { error: 'Комментарий не найден' } };
          if (sart._comments[idx].actor !== actor && actor !== 'owner') return { status: 403, body: { error: 'forbidden' } };
          sart._comments.splice(idx, 1);
          return { status: 200, body: { ok: true, total: sart._comments.length } };
        }
        return { status: 405, body: { error: 'method not allowed' } };
      }
      var m = /^\/api\/gallery\/([^/]+)(?:\/(like|share))?$/.exec(path);
      if (!m) return { status: 404, body: { error: 'not found' } };
      var art = find(m[1]);
      if (!art) return { status: 404, body: { error: 'Арт не найден' } };
      if (!m[2] && method === 'GET') return { status: 200, body: present(art, auth, actor) };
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
    opts = opts || {};
    var host = '';
    try { host = (win.location && win.location.hostname) || ''; } catch (e) {}
    if (!opts.force && !isLocalHost(host)) return null;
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
    if (!tab || !view) return { isOpen: function () { return false; }, close: function () {}, show: function () {}, open: function () {}, relabel: function () {} };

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
    var weekArts = [];
    var page = 1;
    var hasMore = true;
    var gen = 0;
    var inflight = null;
    var paging = false;
    var open = false;
    var index = 0;
    var likeLock = false;
    var reactLock = false;
    var commentLock = false;
    var commentsOpen = false;
    var commentItems = [];
    var commentPage = 1;
    var commentHasMore = false;
    var commentFor = '';
    var commentGen = 0;

    var stage = doc.getElementById('gStage');
    var img = doc.getElementById('gImg');
    var titleEl = doc.getElementById('gTitle');
    var subEl = doc.getElementById('gSub');
    var posEl = doc.getElementById('gPos');
    var likeBtn = doc.getElementById('gLike');
    var heartEl = doc.getElementById('gHeart');
    var countEl = doc.getElementById('gCount');
    var favBtn = doc.getElementById('gFav');
    var tagEditBtn = doc.getElementById('gTagEdit');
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

    function paintFav(a) {
      if (!a || !favBtn) return;
      favBtn.classList.toggle('on', !!a.favorite);
      favBtn.setAttribute('aria-pressed', a.favorite ? 'true' : 'false');
      favBtn.setAttribute('aria-label', T(a.favorite ? 'gallery.unfav' : 'gallery.fav'));
      favBtn.innerHTML = icon('spark');
      if (tagEditBtn) tagEditBtn.hidden = !root.__qOwner;
    }
    function paintLike(a, bump) {
      paintFav(a);
      if (!a || !likeBtn) return;
      likeBtn.classList.toggle('on', !!a.liked);
      likeBtn.setAttribute('aria-pressed', a.liked ? 'true' : 'false');
      likeBtn.setAttribute('aria-label', T(a.liked ? 'gallery.unlike' : 'gallery.like') + ', ' + a.likes);
      if (heartEl) heartEl.innerHTML = icon(a.liked ? 'heart_on' : 'heart');
      if (countEl) countEl.textContent = String(a.likes);
      if (bump) {
        likeBtn.classList.remove('pop');
        if (a.liked) { void likeBtn.offsetWidth; likeBtn.classList.add('pop'); }
      }
    }
    function chipHtml(a) {
      var rows = (a.reactions || []).filter(function (r) { return r.count > 0; }).slice(0, 3);
      if (!rows.length) return '';
      return '<span class="grchips">' + rows.map(function (r) {
        return '<span>' + esc(r.emoji) + ' ' + r.count + '</span>';
      }).join('') + '</span>';
    }
    function patchCell(a, bump) {
      if (!a) return;
      tab.querySelectorAll('.gcell[data-id="' + (root.CSS && CSS.escape ? CSS.escape(a.id) : a.id) + '"]').forEach(function (el) {
        el.classList.toggle('liked', !!a.liked);
        var em = el.querySelector('em');
        if (em) em.innerHTML = icon(a.liked ? 'heart_on' : 'heart') + ' ' + a.likes;
        if (bump && a.liked) {
          el.classList.remove('react');
          void el.offsetWidth;
          el.classList.add('react');
        }
        var chips = el.querySelector('.grchips');
        var html = chipHtml(a);
        if (chips && html) chips.outerHTML = html;
        else if (chips && !html) chips.remove();
        else if (!chips && html) {
          var meta = el.querySelector('.gmeta');
          if (meta) meta.insertAdjacentHTML('afterbegin', html);
        }
      });
    }
    function paintAotd() {
      var host = $('gAotd');
      if (!host) return;
      if (!aotd) { host.innerHTML = ''; return; }
      host.innerHTML = '<button type="button" class="card aotd" data-id="' + esc(aotd.id) + '">' +
        '<img src="' + esc(aotd.image) + '" alt="' + esc(aotd.title || T('gallery.art')) + '"' + (pix(aotd) ? ' class="pix"' : '') + ' decoding="async">' +
        '<span class="aotd-meta"><span class="pill">' + icon('spark') + ' ' + esc(T('gallery.aotd')) + '</span>' +
        (aotd.title ? '<b>' + esc(aotd.title) + '</b>' : '') +
        '<small>' + (aotd.author ? esc(aotd.author) + ' ' : '') + icon(aotd.liked ? 'heart_on' : 'heart') + ' ' + aotd.likes +
        (chipHtml(aotd) ? ' ' + chipHtml(aotd) : '') + '</small></span></button>';
    }
    function paintWeek() {
      var host = $('gWeek');
      if (!host) return;
      if (!weekArts || !weekArts.length) { host.innerHTML = ''; return; }
      host.innerHTML = '<div class="card gweek"><h3>' + icon('spark') + ' ' + esc(T('gallery.weekTop')) + '</h3>' +
        weekArts.map(function (a) {
          return '<button type="button" class="gweek-item" data-id="' + esc(a.id) + '">' +
            '<b class="gplace">' + a.place + '</b>' +
            '<img src="' + esc(a.thumb || a.image) + '" alt="" decoding="async">' +
            '<span><b>' + esc(a.title || T('gallery.art')) + '</b><small>' +
            icon(a.liked ? 'heart_on' : 'heart') + ' ' + esc(T('gallery.weekLikes', { n: a.weekLikes })) +
            '</small></span></button>';
        }).join('') + '</div>';
    }
    function paintTags() {
      var host = $('gTags');
      if (!host) return;
      var gf = root.QGalleryFilter && root.QGalleryFilter.query ? root.QGalleryFilter.query() : null;
      var lang = (root.QI && root.QI.lang === 'en') ? 'en' : 'ru';
      var shown = tags.filter(function (t) { return !gf || !gf.group || t.group === gf.group; });
      var all = [{ name: '', label: T('gallery.all') }].concat(shown.map(function (t) { return { name: t.name, label: (t.label && t.label[lang]) || t.name, count: t.count }; }));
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
      b.innerHTML = '<img alt="' + esc(a.title || T('gallery.art')) + '" data-src="' + esc(a.thumb || a.image) + '"' + (pix(a) ? ' class="pix"' : '') + ' decoding="async" loading="lazy">' +
        '<span class="gcap">' + (a.title ? '<b>' + esc(a.title) + '</b>' : '') +
        '<span class="gmeta">' + chipHtml(a) + '<em>' + icon(a.liked ? 'heart_on' : 'heart') + ' ' + a.likes + '</em></span></span>';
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
          esc(T(tag ? 'gallery.emptyTag' : 'gallery.empty')) + '</div>';
        grid.setAttribute('aria-busy', 'false');
        return;
      }
      var from = mode === 'append' ? grid.querySelectorAll('.gcell').length : 0;
      for (var i = from; i < items.length; i++) grid.appendChild(cell(items[i]));
      grid.setAttribute('aria-busy', 'false');
    }
    var failKey = '';
    function fail(key) {
      failKey = key;
      if (!errEl) return;
      errEl.innerHTML = esc(T(key)) + ' <button type="button" id="gRetry">' + esc(T('gallery.retry')) + '</button>';
    }
    function clearFail() { failKey = ''; if (errEl) errEl.textContent = ''; }
    function syncSame(id, liked, likes, bump) {
      items.forEach(function (it) { if (it.id === id) { it.liked = liked; it.likes = likes; } });
      if (aotd && aotd.id === id) { aotd.liked = liked; aotd.likes = likes; paintAotd(); }
      var weekHit = false;
      (weekArts || []).forEach(function (it) { if (it.id === id) { it.liked = liked; it.likes = likes; weekHit = true; } });
      if (weekHit) paintWeek();
      var cur = items.filter(function (it) { return it.id === id; })[0];
      if (cur) patchCell(cur, !!bump);
      if (open && items[index] && items[index].id === id) paintLike(items[index], !!bump);
    }
    function reveal() {
      var a = items[index];
      if (!a) return;
      resetZoom(false);
      if (img) {
        img.classList.toggle('pix', pix(a));
        img.alt = a.title || T('gallery.art');
        img.src = a.image || a.thumb || '';
      }
      if (titleEl) { titleEl.hidden = !a.title; titleEl.textContent = a.title || ''; }
      if (subEl) subEl.textContent = [a.author, (a.tags || []).slice(0, 3).join(' · ')].filter(Boolean).join(' · ');
      if (posEl) posEl.textContent = (index + 1) + ' / ' + (hasMore ? String(items.length) + '+' : String(items.length));
      paintLike(a, false);
      paintReactions(a);
      paintCommentCount(a);
      if (commentsOpen) {
        if (commentFor !== a.id) loadComments(1, false);
        else paintCommentList();
      }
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
      if (commentsOpen) setCommentsOpen(false);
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
      clearFail();
      if (grid) { grid.innerHTML = skeletons(); grid.setAttribute('aria-busy', 'true'); }
      return Promise.all([client.artOfDay(), client.tags(), client.list(1, sort, tag), client.weekTop()]).then(function (all) {
        if (token !== gen) return;
        var day = all[0], tagRes = all[1], listRes = all[2], weekRes = all[3];
        if (!listRes.ok) {
          items = [];
          weekArts = [];
          hasMore = false;
          if (grid) grid.innerHTML = '';
          paintWeek();
          fail(listRes.status === 0 ? 'gallery.offline' : 'gallery.noReply');
          return;
        }
        aotd = day.ok ? normalizeArtOfDay(day.body).art : null;
        weekArts = weekRes && weekRes.ok ? normalizeWeekTop(weekRes.body).arts : [];
        tags = tagRes.ok ? normalizeTags(tagRes.body) : [];
        var data = normalizePage(listRes.body);
        items = data.items;
        hasMore = data.hasMore;
        page = 1;
        paintAotd();
        paintWeek();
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
      if (paging || !hasMore) return Promise.resolve();
      if (!tabVisible() && !open) return Promise.resolve();
      paging = true;
      var token = gen;
      var want = page + 1;
      if (more) more.textContent = T('gallery.loading');
      return client.list(want, sort, tag).then(function (res) {
        if (token !== gen) return;
        if (!res.ok) { hasMore = false; fail('gallery.moreFail'); return; }
        var data = normalizePage(res.body);
        page = want;
        hasMore = data.hasMore;
        if (!data.items.length) return;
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
          if (!art) { say(T('gallery.notFound')); return; }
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
    function paintReactions(a, bumpEmoji) {
      var host = doc.getElementById('gReacts');
      if (!host) return;
      host.textContent = '';
      (a && a.reactions || []).forEach(function (r) {
        var b = doc.createElement('button');
        b.type = 'button';
        b.className = 'greact' + (r.mine ? ' on' : '') + (bumpEmoji && r.emoji === bumpEmoji && r.mine ? ' pop' : '');
        b.dataset.emoji = r.emoji;
        b.setAttribute('aria-pressed', r.mine ? 'true' : 'false');
        b.setAttribute('aria-label', r.emoji + ' ' + r.count);
        var emo = doc.createElement('span');
        emo.className = 'emo';
        emo.textContent = r.emoji;
        var n = doc.createElement('span');
        n.className = 'n';
        n.textContent = String(r.count);
        b.appendChild(emo);
        b.appendChild(n);
        host.appendChild(b);
      });
    }
    function paintCommentCount(a) {
      var el = doc.getElementById('gCommentCount');
      if (!el) return;
      el.textContent = a && a.commentCount ? String(a.commentCount) : '';
    }
    function setCommentsOpen(on) {
      commentsOpen = !!on;
      var panel = doc.getElementById('gComments');
      var btn = doc.getElementById('gCommentsBtn');
      if (panel) panel.hidden = !commentsOpen;
      if (btn) btn.setAttribute('aria-expanded', commentsOpen ? 'true' : 'false');
      view.classList.toggle('talk', commentsOpen);
      if (commentsOpen) loadComments(1, false);
    }
    function paintCommentList() {
      var host = doc.getElementById('gCommentList');
      if (!host) return;
      host.textContent = '';
      if (!commentItems.length) {
        var empty = doc.createElement('p');
        empty.className = 'muted';
        empty.textContent = T('gallery.commentsEmpty');
        host.appendChild(empty);
        return;
      }
      commentItems.forEach(function (c) {
        var art = doc.createElement('article');
        art.className = 'gcmt';
        art.dataset.id = c.id;
        var name = doc.createElement('b');
        name.textContent = c.author || T('gallery.someone');
        var p = doc.createElement('p');
        p.textContent = c.text;
        art.appendChild(name);
        art.appendChild(p);
        if (c.canDelete) {
          var del = doc.createElement('button');
          del.type = 'button';
          del.className = 'small danger';
          del.dataset.del = c.id;
          del.textContent = T('gallery.delete');
          art.appendChild(del);
        }
        host.appendChild(art);
      });
      var moreBtn = doc.getElementById('gCommentsMore');
      if (moreBtn) moreBtn.hidden = !commentHasMore;
    }
    function loadComments(page, append) {
      var a = items[index];
      if (!a) return Promise.resolve();
      var token = ++commentGen;
      var id = a.id;
      return client.comments(id, page).then(function (res) {
        if (token !== commentGen) return;
        if (!items[index] || items[index].id !== id) return;
        if (!res.ok) { say(T('gallery.commentFail')); return; }
        var data = normalizeComments(res.body);
        commentFor = id;
        commentPage = data.page;
        commentHasMore = data.hasMore;
        commentItems = append ? commentItems.concat(data.comments) : data.comments;
        if (items[index] && items[index].id === id) {
          items[index].commentCount = data.total;
          paintCommentCount(items[index]);
        }
        paintCommentList();
      });
    }
    function syncReactions(id, reactions, bumpEmoji) {
      items.forEach(function (it) { if (it.id === id) it.reactions = reactions; });
      if (aotd && aotd.id === id) { aotd.reactions = reactions; paintAotd(); }
      var cur = items.filter(function (it) { return it.id === id; })[0];
      if (cur) patchCell(cur);
      if (open && items[index] && items[index].id === id) paintReactions(items[index], bumpEmoji);
    }
    function toggleReaction(emoji) {
      var a = items[index];
      if (!a || reactLock) return;
      if (!(deps.initData && deps.initData())) { say(T('gallery.reactGuest')); return; }
      if (REACTIONS.indexOf(emoji) < 0) return;
      reactLock = true;
      hapticSel();
      client.react(a.id, emoji).then(function (res) {
        if (!res.ok) {
          say(T(res.status === 401 ? 'gallery.reactGuest' : res.status === 429 ? 'gallery.reactFast' : 'gallery.reactFail'));
          if (res.status !== 401) hapticError();
          return;
        }
        syncReactions(a.id, normalizeReactions(res.body && res.body.reactions), emoji);
      }).finally(function () { reactLock = false; });
    }
    function commentError(res) {
      var code = res.body && res.body.code;
      if (res.status === 401) return 'gallery.commentGuest';
      if (code === 'duplicate') return 'gallery.commentDup';
      if (code === 'too_long') return 'gallery.commentLong';
      if (code === 'empty') return 'gallery.commentEmpty';
      if (code === 'links') return 'gallery.commentLinks';
      if (res.status === 429) return 'gallery.commentFast';
      return 'gallery.commentFail';
    }
    function sendComment() {
      var a = items[index];
      var field = doc.getElementById('gCommentText');
      if (!a || !field || commentLock) return;
      if (!(deps.initData && deps.initData())) { say(T('gallery.commentGuest')); return; }
      var text = String(field.value || '').trim();
      if (!text) { say(T('gallery.commentEmpty')); return; }
      if (Array.from(text).length > 500) { say(T('gallery.commentLong')); return; }
      commentLock = true;
      client.addComment(a.id, text).then(function (res) {
        if (!res.ok) { say(T(commentError(res))); hapticError(); return; }
        field.value = '';
        var created = normalizeComment(res.body && res.body.comment);
        if (created) {
          commentItems = [created].concat(commentItems.filter(function (c) { return c.id !== created.id; }));
          commentFor = a.id;
          paintCommentList();
        }
        var total = Number(res.body && res.body.total);
        if (isFinite(total)) { a.commentCount = total; paintCommentCount(a); }
        hapticSel();
      }).finally(function () { commentLock = false; });
    }
    function removeComment(commentId) {
      var a = items[index];
      if (!a || commentLock) return;
      if (!(deps.initData && deps.initData())) { say(T('gallery.commentGuest')); return; }
      commentLock = true;
      client.deleteComment(a.id, commentId).then(function (res) {
        if (!res.ok) { say(T(res.status === 401 ? 'gallery.commentGuest' : 'gallery.deleteFail')); hapticError(); return; }
        commentItems = commentItems.filter(function (c) { return c.id !== String(commentId); });
        var total = Number(res.body && res.body.total);
        if (isFinite(total)) a.commentCount = total;
        else a.commentCount = Math.max(0, (a.commentCount || 0) - 1);
        paintCommentCount(a);
        paintCommentList();
      }).finally(function () { commentLock = false; });
    }
    function toggleLike() {
      var a = items[index];
      if (!a || likeLock) return;
      if (!(deps.initData && deps.initData())) { say(T('gallery.likeGuest')); return; }
      var want = !a.liked;
      var prevLiked = a.liked, prevLikes = a.likes;
      likeLock = true;
      syncSame(a.id, want, Math.max(0, a.likes + (want ? 1 : -1)), want);
      hapticLike(want);
      client.like(a.id, want).then(function (res) {
        if (!res.ok) {
          syncSame(a.id, prevLiked, prevLikes, false);
          say(T(res.status === 401 ? 'gallery.likeGuest' : 'gallery.likeFail'));
          hapticError();
          return;
        }
        var body = normalizeLike(res.body);
        syncSame(a.id, body.liked, body.likes, false);
        if (want && body.liked) {
          try {
            var snd = (deps.sound && deps.sound.play) ? deps.sound : root.QSound;
            if (snd && snd.play) snd.play('like');
          } catch (e) {}
        }
      }).finally(function () { likeLock = false; });
    }
    var favLock = false;
    function toggleFav() {
      var a = items[index];
      if (!a || favLock) return;
      if (!(deps.initData && deps.initData())) { say(T('gallery.likeGuest')); return; }
      var want = !a.favorite;
      favLock = true;
      items.forEach(function (x) { if (x.id === a.id) x.favorite = want; });
      paintFav(a);
      client.favorite(a.id, want).then(function (res) {
        if (!res.ok) {
          items.forEach(function (x) { if (x.id === a.id) x.favorite = !want; });
          paintFav(a);
          say(T('gallery.favFail'));
          hapticError();
          return;
        }
        hapticSel();
        if (!want && root.QGalleryFilter && root.QGalleryFilter.query && root.QGalleryFilter.query().fav) reload();
      }).finally(function () { favLock = false; });
    }
    function editTags() {
      var a = items[index];
      if (!a || !root.__qOwner || typeof root.prompt !== 'function') return;
      var next = root.prompt(T('gallery.tagsPrompt'), (a.tags || []).join(' '));
      if (next == null) return;
      client.setTags(a.id, next.split(/[\s,#]+/).filter(Boolean)).then(function (res) {
        if (!res.ok) { say((res.body && res.body.error) || T('gallery.favFail')); return; }
        a.tags = normalizeArt(res.body) ? normalizeArt(res.body).tags : a.tags;
        reload();
      });
    }
    function openLink(href) {
      var app = tg();
      if (app && app.openTelegramLink) { app.openTelegramLink(href); return; }
      var w = null;
      try { w = root.open(href, '_blank', 'noopener'); } catch (e) {}
      if (w) return;
      var clip = root.navigator && root.navigator.clipboard;
      if (clip && clip.writeText) {
        clip.writeText(href).then(function () { say(T('gallery.linkCopied')); }).catch(function () { say(href); });
      } else say(href);
    }
    function doShare(a) {
      if (!a) return;
      hapticSel();
      var run = function (prepared) {
        var app = tg();
        var plan = planShare({
          preparedMessageId: prepared,
          canShareMessage: !!(app && ver('8.0') && typeof app.shareMessage === 'function'),
          postUrl: a.postUrl
        });
        if (plan.type === 'shareMessage') {
          try {
            app.shareMessage(plan.preparedMessageId, function (ok) { say(ok ? T('share.ok') + ' ✅' : T('share.fail')); });
            return;
          } catch (e) {}
        }
        if (plan.href) openLink(plan.href);
        else say(T('gallery.noLink'));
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
      var hit = e.target.closest && e.target.closest('.gcell, .aotd, .gweek-item');
      if (hit && hit.dataset.id) {
        var at = items.findIndex(function (a) { return a.id === hit.dataset.id; });
        if (at < 0) {
          var extra = (aotd && aotd.id === hit.dataset.id) ? aotd : (weekArts || []).filter(function (w) { return w.id === hit.dataset.id; })[0];
          if (extra) {
            items.unshift(extra);
            renderGrid('replace');
            at = 0;
          }
        }
        if (at >= 0) openAt(at);
      }
    });
    if (closeBtn) closeBtn.addEventListener('click', close);
    if (likeBtn) likeBtn.addEventListener('click', toggleLike);
    if (favBtn) favBtn.addEventListener('click', toggleFav);
    if (tagEditBtn) tagEditBtn.addEventListener('click', editTags);
    if (root.QGalleryFilter && root.QGalleryFilter.attach) root.QGalleryFilter.attach(function () { return reload(); });
    if (shareBtn) shareBtn.addEventListener('click', function () { doShare(items[index]); });
    var commentsBtn = doc.getElementById('gCommentsBtn');
    var commentsClose = doc.getElementById('gCommentsClose');
    var commentForm = doc.getElementById('gCommentForm');
    if (commentsBtn) commentsBtn.addEventListener('click', function () { setCommentsOpen(!commentsOpen); });
    if (commentsClose) commentsClose.addEventListener('click', function () { setCommentsOpen(false); });
    if (commentForm) commentForm.addEventListener('submit', function (e) { e.preventDefault(); sendComment(); });
    view.addEventListener('click', function (e) {
      var react = e.target.closest && e.target.closest('.greact');
      if (react && react.dataset.emoji) { toggleReaction(react.dataset.emoji); return; }
      var del = e.target.closest && e.target.closest('[data-del]');
      if (del && del.dataset.del) { removeComment(del.dataset.del); return; }
      var moreBtn = e.target.closest && e.target.closest('#gCommentsMore');
      if (moreBtn) loadComments(commentPage + 1, true);
    });
    doc.addEventListener('keydown', function (e) {
      if (!open) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (commentsOpen) { setCommentsOpen(false); return; }
        close();
      }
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

    /** Language switch: repaint what JS rendered (static labels are data-i18n in app.html). */
    function relabel() {
      paintAotd();
      paintWeek();
      paintTags();
      if (items.length || (!inflight && !failKey)) renderGrid('replace');
      if (failKey) fail(failKey);
      if (open) reveal();
    }

    return {
      isOpen: function () { return open; },
      close: close,
      show: show,
      reload: reload,
      open: openById,
      relabel: relabel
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
    normalizeWeekTop: normalizeWeekTop,
    normalizeLike: normalizeLike,
    normalizeReactions: normalizeReactions,
    normalizeComment: normalizeComment,
    normalizeComments: normalizeComments,
    escapeHtml: esc,
    REACTIONS: REACTIONS,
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

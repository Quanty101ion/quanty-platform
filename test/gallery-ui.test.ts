import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const code = readFileSync(new URL('../public/gallery.js', import.meta.url), 'utf8');
const sandbox: any = {};
new Function('module', 'g', code.replace(/\}\)\(typeof window.*$/s, '})(g);'))({ exports: {} }, sandbox);
const G = sandbox.Gallery;
const read = (f: string) => readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
const FIXED = Date.parse('2026-11-28T12:00:00Z');

/** List/art shape the Mini App locks. Same fields as the gallery API contract (docs/gallery-api.md). */
const LIST_FIXTURE = {
  arts: [
    {
      id: 12,
      title: 'Зима',
      caption: null,
      author: { name: 'Кванти' },
      tags: ['winter', 'night'],
      likes: 3,
      liked: true,
      createdAt: '2026-11-28T15:04:00.000Z',
      postUrl: 'https://t.me/c/4428564359/120',
      xUrl: null,
      hasImage: true,
      image: '/api/gallery/12/image',
      thumb: '/api/gallery/12/thumb',
    },
    {
      id: 13,
      title: null,
      caption: 'без заголовка',
      author: { name: 'Кванти' },
      tags: [],
      likes: 0,
      liked: false,
      createdAt: '2026-11-28T15:00:00.000Z',
      postUrl: 'https://t.me/c/4428564359/119',
      xUrl: 'https://x.com/quanty/status/1',
      hasImage: true,
      image: '/api/gallery/13/image',
      thumb: '/api/gallery/13/thumb',
    },
    {
      id: 14,
      title: 'Без картинки',
      caption: null,
      author: { name: 'Кванти' },
      tags: ['winter'],
      likes: 1,
      liked: false,
      createdAt: '2026-11-28T14:00:00.000Z',
      postUrl: 'https://t.me/c/4428564359/118',
      xUrl: null,
      hasImage: false,
      image: '/api/gallery/14/image',
      thumb: '/api/gallery/14/thumb',
    },
    {
      id: 15,
      title: 'Чужой хост',
      caption: null,
      author: { name: 'Кванти' },
      tags: [],
      likes: 1,
      liked: false,
      createdAt: '2026-11-28T13:00:00.000Z',
      postUrl: 'http://insecure.example/post',
      xUrl: 'javascript:alert(1)',
      hasImage: true,
      image: 'http://insecure.example/a.png',
      thumb: 'data:image/svg+xml,xxx',
    },
  ],
  page: 1,
  pageSize: 20,
  pages: 2,
  total: 21,
  hasMore: false,
  sort: 'new',
  tag: null,
};

function allPages(api: any, sort: string, tag = '', headers?: Record<string, string>) {
  const q = (page: number) => '/api/gallery?page=' + page + '&sort=' + sort + (tag ? '&tag=' + encodeURIComponent(tag) : '');
  const out: any[] = [];
  const walk = async (page: number): Promise<any[]> => {
    const res = api.handle('GET', q(page), headers ? { headers } : undefined);
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.arts));
    out.push(...res.body.arts);
    if (!res.body.hasMore) return out;
    assert.ok(page < 8, 'pagination did not end');
    return walk(page + 1);
  };
  return walk(1);
}

test('list URL: 1-based page, sort new|top, tag omitted unless set', () => {
  assert.equal(G.PAGE_SIZE, 20);
  assert.equal(G.listPath(2, 'top', 'неон'), '/api/gallery?page=2&sort=top&tag=' + encodeURIComponent('неон'));
  assert.equal(G.listPath(0, 'nope', ''), '/api/gallery?page=1&sort=new');
  assert.equal(G.HEADER, 'X-Telegram-Init-Data');
});

test('contract fixture: list and art shape, hidden pictures, null title, safe urls, page < pages', () => {
  const page = G.normalizePage(LIST_FIXTURE);
  assert.equal(page.page, 1);
  assert.equal(page.pageSize, 20);
  assert.equal(page.pages, 2);
  assert.equal(page.total, 21);
  assert.equal(page.hasMore, true, 'page < pages keeps loading even when hasMore is false');
  assert.deepEqual(page.items.map((a: any) => a.id), ['12', '13']);
  const winter = page.items[0];
  assert.equal(winter.title, 'Зима');
  assert.equal(winter.caption, null);
  assert.equal(winter.author, 'Кванти');
  assert.deepEqual(winter.tags, ['winter', 'night']);
  assert.equal(winter.likes, 3);
  assert.equal(winter.liked, true);
  assert.equal(winter.createdAt, '2026-11-28T15:04:00.000Z');
  assert.equal(winter.postUrl, 'https://t.me/c/4428564359/120');
  assert.equal(winter.xUrl, null);
  assert.equal(winter.image, '/api/gallery/12/image');
  assert.equal(winter.thumb, '/api/gallery/12/thumb');
  const untitled = page.items[1];
  assert.equal(untitled.title, null);
  assert.equal(untitled.xUrl, 'https://x.com/quanty/status/1');
  assert.equal(G.normalizeArt({ id: 9, title: null, hasImage: true, image: 'https://cdn.example/a.png', thumb: '/api/gallery/9/thumb', author: { name: 'Кванти' }, postUrl: 'https://t.me/c/1/9' })!.title, null);
  assert.equal(G.normalizeArt({ id: 8, title: 'x', hasImage: true, image: '//evil.example/a.png', thumb: 'javascript:alert(1)' }), null);
  assert.equal(G.normalizePage({ arts: [], hasMore: true, page: 1, pages: 0 }).hasMore, false);
});

test('mock gallery speaks the list contract: pages of 20, new vs top, tag, art of the day, like and share', async () => {
  const api = G.createGalleryApi({ now: FIXED });
  const tags = api.handle('GET', '/api/gallery/tags').body.tags;
  assert.ok(tags.length >= 4);
  assert.ok(tags.every((t: any) => t.tag && t.count > 0 && t.name == null));

  const newest = await allPages(api, 'new');
  const top = await allPages(api, 'top');
  assert.equal(newest.length, 24);
  assert.equal(top.length, 24);
  assert.notDeepEqual(newest.map((a: any) => a.id), top.map((a: any) => a.id));
  const dates = newest.map((a: any) => a.createdAt);
  assert.deepEqual(dates, dates.slice().sort((a: string, b: string) => b.localeCompare(a)));
  const likes = top.map((a: any) => a.likes);
  assert.deepEqual(likes, likes.slice().sort((a: number, b: number) => b - a));

  const first = api.handle('GET', '/api/gallery?page=1&sort=new');
  assert.equal(first.body.pageSize, 20);
  assert.equal(first.body.arts.length, 20);
  assert.equal(first.body.total, 24);
  assert.equal(first.body.pages, 2);
  assert.equal(first.body.hasMore, true);
  assert.equal(first.body.tag, null);
  const shown = G.normalizePage(first.body);
  assert.ok(shown.items.every((a: any) => a.image.startsWith('/') || a.image.startsWith('https:')));
  assert.equal(shown.items.find((a: any) => a.id === '4').title, null);
  const second = api.handle('GET', '/api/gallery?page=2&sort=new');
  assert.equal(second.body.hasMore, false);
  assert.equal(second.body.page, 2);
  assert.ok(second.body.arts.some((a: any) => a.hasImage === false));
  const visible = G.normalizePage(second.body);
  assert.ok(visible.items.length < second.body.arts.length);
  assert.ok(visible.items.every((a: any) => a.hasImage !== false));
  const ids = new Set(first.body.arts.map((a: any) => a.id));
  assert.ok(second.body.arts.every((a: any) => !ids.has(a.id)));

  for (const t of tags) {
    const got = await allPages(api, 'new', t.tag);
    assert.equal(got.length, t.count, t.tag);
    assert.ok(got.every((a: any) => a.tags.includes(t.tag)));
  }

  const day = api.handle('GET', '/api/gallery/art-of-day');
  assert.equal(day.body.date, '2026-11-28');
  assert.equal(day.body.tz, 'Asia/Yekaterinburg');
  assert.equal(day.body.art.hasImage, true);
  assert.equal(day.body.art.author.name, 'Кванти');
  assert.ok(newest.some((a: any) => a.id === day.body.art.id));

  const one = api.handle('GET', '/api/gallery/7');
  assert.equal(one.status, 200);
  assert.equal(one.body.id, 7);
  assert.ok(one.body.postUrl.startsWith('https://'));
  assert.equal(api.handle('GET', '/api/gallery/missing').status, 404);

  const base = one.body.likes;
  assert.equal(api.handle('POST', '/api/gallery/7/like', { headers: {} }).status, 401);
  const liked = api.handle('POST', '/api/gallery/7/like', { headers: { 'X-Telegram-Init-Data': 't' } });
  assert.deepEqual({ liked: liked.body.liked, likes: liked.body.likes }, { liked: true, likes: base + 1 });
  const again = api.handle('POST', '/api/gallery/7/like', { headers: { 'X-Telegram-Init-Data': 't' } });
  assert.equal(again.body.likes, base + 1);
  const listed = api.handle('GET', '/api/gallery?page=1&sort=top', { headers: { 'X-Telegram-Init-Data': 't' } });
  const row = listed.body.arts.find((a: any) => a.id === 7) || api.handle('GET', '/api/gallery/7', { headers: { 'X-Telegram-Init-Data': 't' } }).body;
  assert.equal(row.liked, true);
  const off = api.handle('DELETE', '/api/gallery/7/like', { headers: { 'X-Telegram-Init-Data': 't' } });
  assert.deepEqual({ liked: off.body.liked, likes: off.body.likes }, { liked: false, likes: base });
  assert.equal(api.handle('POST', '/api/gallery/7/share').status, 401);
  const share = api.handle('POST', '/api/gallery/7/share', { headers: { 'X-Telegram-Init-Data': 't' } });
  assert.equal(share.body.preparedMessageId, 'prep_7');
});

test('client sends X-Telegram-Init-Data and POST/DELETE like against the mock', async () => {
  const api = G.createGalleryApi({ now: FIXED });
  const seen: any[] = [];
  const client = G.createClient({
    fetch: (url: string, init: any) => { seen.push({ url, method: init.method, header: init.headers['X-Telegram-Init-Data'] }); return api.fetch(url, init); },
    initData: () => 'user-1',
  });
  const page = await client.list(1, 'top', 'космос');
  assert.equal(page.ok, true);
  assert.ok(page.body.arts.every((a: any) => a.tags.includes('космос')));
  assert.equal(page.body.pageSize, 20);
  assert.equal(seen[0].method, 'GET');
  assert.equal(seen[0].header, 'user-1');
  assert.match(seen[0].url, /^\/api\/gallery\?page=1&sort=top&tag=/);
  const id = page.body.arts[0].id;
  const before = page.body.arts[0].likes;
  const on = await client.like(id, true);
  assert.equal(seen.at(-1).method, 'POST');
  assert.match(seen.at(-1).url, new RegExp('/api/gallery/' + id + '/like$'));
  assert.equal(on.body.liked, true);
  assert.equal(on.body.likes, before + 1);
  const off = await client.like(id, false);
  assert.equal(seen.at(-1).method, 'DELETE');
  assert.equal(off.body.liked, false);
  assert.equal(off.body.likes, before);
  const share = await client.share(id);
  assert.equal(share.body.preparedMessageId, 'prep_' + id);
  const anon = G.createClient({ fetch: (url: string, init: any) => api.fetch(url, init), initData: () => '' });
  assert.equal((await anon.like(id, true)).status, 401);
  assert.equal((await anon.share(id)).status, 401);
});

test('share plan is shareMessage, otherwise the post link — no inline query', () => {
  const post = 'https://t.me/c/4428564359/120';
  const msg = G.planShare({ preparedMessageId: 'abc', canShareMessage: true, postUrl: post });
  assert.equal(msg.type, 'shareMessage');
  assert.equal(msg.preparedMessageId, 'abc');
  const link = G.planShare({ preparedMessageId: '', canShareMessage: true, postUrl: post });
  assert.equal(link.type, 'link');
  assert.equal(link.href, post);
  const noApi = G.planShare({ preparedMessageId: 'abc', canShareMessage: false, postUrl: post });
  assert.equal(noApi.type, 'link');
  assert.equal(noApi.href, post);
  assert.equal(G.planShare({ preparedMessageId: '', canShareMessage: false, postUrl: 'http://t.me/c/1/1' }).href, '');
  assert.equal(G.planShare({ preparedMessageId: '', canShareMessage: false, postUrl: '' }).href, '');
  assert.doesNotMatch(code, /switchInlineQuery/);
});

test('mock install is refused off localhost', async () => {
  const remote: any = { location: { hostname: 'quanty.example', origin: 'https://quanty.example' }, fetch() { throw new Error('patched'); } };
  assert.equal(G.installMock(remote), null);
  const local: any = { location: { hostname: '127.0.0.1', origin: 'http://127.0.0.1:8099' }, fetch() { throw new Error('real fetch'); } };
  assert.ok(G.installMock(local, { now: FIXED }));
  const res = await local.fetch('/api/gallery?page=1&sort=new');
  const body = await res.json();
  assert.equal(body.pageSize, 20);
  assert.ok(Array.isArray(body.arts));
});

test('swipe only when zoomed out; pinch scale stays in range', () => {
  assert.equal(G.swipeDirection(-80, 10, 1), 'next');
  assert.equal(G.swipeDirection(80, 6, 1), 'prev');
  assert.equal(G.swipeDirection(-80, 10, 2), null);
  assert.equal(G.swipeDirection(-30, 0, 1), null);
  assert.equal(G.swipeDirection(-60, 90, 1), null);
  assert.equal(G.clampZoom(9), 4);
  assert.equal(G.clampZoom(0.2), 1);
  assert.equal(G.clampZoom(2.25), 2.25);
});

test('Mini App wires the gallery tab without hiding it from non-owners, and keeps the other tabs', () => {
  const html = read('app.html');
  assert.ok(html.includes('/static/gallery.js'));
  assert.ok(html.includes('id="tab-gallery"'));
  assert.ok(html.includes('id="tab-vote"'));
  assert.ok(html.includes('id="gView"'));
  const nav = html.slice(html.indexOf('<nav'), html.indexOf('</nav>'));
  for (const tab of ['vote', 'gallery', 'status', 'tasks', 'admin']) assert.ok(nav.includes('data-tab="' + tab + '"'), tab);
  const galleryBtn = nav.match(/<button data-tab="gallery"[^>]*>/)![0];
  assert.ok(!galleryBtn.includes('owner'));
  assert.match(nav, /data-tab="status"[^>]*owner/);
  assert.match(html, /installMock/);
  assert.match(html, /hostname === 'localhost'/);
  assert.match(html, /impactOccurred|onChrome/);
  const css = read('style.css');
  assert.match(css, /\.gview/);
  assert.match(css, /safe-area-inset-top/);
  assert.match(css, /safe-area-inset-bottom/);
  assert.match(css, /touch-action:\s*none/);
  assert.match(css, /button\.glike\.pop/);
  assert.match(code, /shareMessage/);
  assert.match(code, /preparedMessageId/);
  assert.match(code, /impactOccurred/);
  assert.match(code, /IntersectionObserver/);
  assert.match(code, /loading="lazy"/);
  assert.match(code, /hasImage === false/);
  assert.doesNotMatch(code, /Без названия/);
  assert.doesNotMatch(code, /switchInlineQuery/);
  assert.match(code, /on \? 'POST' : 'DELETE'/);
  const sound = read('sound.js');
  assert.match(sound, /button, \[role=switch\]/);
  assert.match(code, /play\('like'\)/);
  assert.match(html, /QSound\.noteLevel\(p\.level\)/);
});

test('gallery strings come from i18n.js: every key used exists in RU and EN, no hardcoded RU in the UI code', async () => {
  const qs: any = {};
  new Function('module', 'g', read('i18n.js').replace(/\}\)\(typeof window.*$/s, '})(g);'))({ exports: {} }, qs);
  const dict = qs.QI.dict;
  const used = new Set<string>();
  for (const m of code.matchAll(/T\('([\w.]+)'/g)) used.add(m[1]);
  for (const m of code.matchAll(/T\(\w+ \? '([\w.]+)' : '([\w.]+)'\)/g)) { used.add(m[1]); used.add(m[2]); }
  for (const m of code.matchAll(/fail\('([\w.]+)'\)/g)) used.add(m[1]);
  for (const m of code.matchAll(/'(gallery\.\w+)'/g)) used.add(m[1]);
  const html = read('app.html');
  const galleryHtml = html.slice(html.indexOf('id="tab-gallery"'), html.indexOf('</section>', html.indexOf('id="tab-gallery"')))
    + html.slice(html.indexOf('id="gView"'), html.indexOf('<!-- nav -->'));
  for (const m of galleryHtml.matchAll(/data-i18n(?:-aria)?="([\w.]+)"/g)) used.add(m[1]);
  used.add('nav.gallery');
  assert.ok(used.size >= 20, 'found ' + used.size);
  for (const k of used) {
    assert.ok(dict.ru[k], 'ru ' + k);
    assert.ok(dict.en[k], 'en ' + k);
  }
  // UI part of gallery.js (after the localhost mock) has no Cyrillic literals left.
  const ui = code.slice(code.indexOf('function mount('));
  assert.doesNotMatch(ui, /[А-Яа-яЁё]/);
  assert.match(html, /data-tab="gallery"><i data-px="gallery"><\/i><span data-i18n="nav.gallery">/);
});

test('comments and reactions stay text: escape, allow-list, mock toggle and delete', () => {
  const nasty = '<img src=x onerror=alert(1)>';
  assert.equal(G.escapeHtml(nasty), '&lt;img src=x onerror=alert(1)&gt;');
  const comment = G.normalizeComment({ id: 3, author: { name: '<b>x</b>' }, text: nasty + '\u0001', mine: false, canDelete: false });
  assert.equal(comment.text, nasty);
  assert.equal(comment.author, '<b>x</b>');
  assert.equal(comment.canDelete, false);
  const reactions = G.normalizeReactions([{ emoji: nasty, count: 4, mine: true }, { emoji: '🔥', count: 2, mine: true }]);
  assert.deepEqual(reactions.map((r: any) => r.emoji), G.REACTIONS);
  assert.equal(reactions.find((r: any) => r.emoji === '🔥').count, 2);
  assert.equal(reactions.find((r: any) => r.emoji === '🔥').mine, true);
  assert.equal(reactions.filter((r: any) => r.emoji === nasty).length, 0);

  const api = G.createGalleryApi({ now: FIXED });
  const headers = { 'X-Telegram-Init-Data': 'fan' };
  assert.equal(api.handle('POST', '/api/gallery/1/reactions', { headers: {} }).status, 401);
  const on = api.handle('POST', '/api/gallery/1/reactions', { headers, body: JSON.stringify({ emoji: '🔥' }) });
  assert.equal(on.body.reactions.find((r: any) => r.emoji === '🔥').count, 1);
  assert.equal(on.body.reactions.find((r: any) => r.emoji === '🔥').mine, true);
  const off = api.handle('POST', '/api/gallery/1/reactions', { headers, body: JSON.stringify({ emoji: '🔥' }) });
  assert.equal(off.body.reactions.find((r: any) => r.emoji === '🔥').count, 0);
  const posted = api.handle('POST', '/api/gallery/1/comments', { headers, body: JSON.stringify({ text: nasty }) });
  assert.equal(posted.body.comment.text, nasty);
  const listed = api.handle('GET', '/api/gallery/1/comments?page=1', { headers });
  assert.equal(listed.body.comments[0].text, nasty);
  assert.equal(listed.body.comments[0].canDelete, true);
  assert.equal(api.handle('DELETE', '/api/gallery/1/comments/' + posted.body.comment.id, { headers: { 'X-Telegram-Init-Data': 'other' } }).status, 403);
  assert.equal(api.handle('DELETE', '/api/gallery/1/comments/' + posted.body.comment.id, { headers }).status, 200);
  const html = read('app.html');
  assert.match(html, /id="gReacts"/);
  assert.match(html, /id="gCommentText"/);
  assert.match(read('style.css'), /safe-area-inset-bottom/);
  assert.match(read('style.css'), /@media \(max-width:420px\)/);
});

test('week top: mock ranking, weekLikes, imageless cards dropped, RU and EN labels', () => {
  const api = G.createGalleryApi({ now: FIXED });
  const res = api.handle('GET', '/api/gallery/week-top');
  assert.equal(res.status, 200);
  assert.equal(res.body.tz, 'Asia/Yekaterinburg');
  assert.equal(res.body.posted, false);
  assert.ok(res.body.arts.length >= 1 && res.body.arts.length <= 5);
  assert.equal(res.body.arts[0].place, 1);
  assert.ok(res.body.arts.every((a: any) => a.hasImage !== false && a.weekLikes >= 0));
  const likes = res.body.arts.map((a: any) => a.weekLikes);
  assert.deepEqual(likes, likes.slice().sort((a: number, b: number) => b - a));
  const view = G.normalizeWeekTop(res.body);
  assert.equal(view.week, res.body.week);
  assert.equal(view.arts[0].weekLikes, res.body.arts[0].weekLikes);
  assert.equal(view.arts[0].place, 1);
  assert.equal(G.normalizeWeekTop({ arts: [{ id: 1, title: 'x', hasImage: false, image: '/a', thumb: '/b', weekLikes: 4, place: 1 }] }).arts.length, 0);
  const i18n = read('i18n.js');
  assert.match(i18n, /'gallery.weekTop': 'Топ недели'/);
  assert.match(i18n, /'gallery.weekTop': 'Top of the week'/);
  assert.match(i18n, /'gallery.weekLikes': '\{n\} за неделю'/);
  assert.match(i18n, /'gallery.weekLikes': '\{n\} this week'/);
  assert.match(read('app.html'), /id="gWeek"/);
});

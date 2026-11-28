import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const code = readFileSync(new URL('../public/gallery.js', import.meta.url), 'utf8');
const sandbox: any = {};
new Function('module', 'g', code.replace(/\}\)\(typeof window.*$/s, '})(g);'))({ exports: {} }, sandbox);
const G = sandbox.Gallery;
const read = (f: string) => readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
const FIXED = Date.parse('2026-11-28T12:00:00Z');

function allPages(api: any, sort: string, tag = '', headers?: Record<string, string>) {
  const q = (page: number) => '/api/gallery?page=' + page + '&sort=' + sort + (tag ? '&tag=' + encodeURIComponent(tag) : '');
  const out: any[] = [];
  const walk = async (page: number): Promise<any[]> => {
    const res = api.handle('GET', q(page), headers ? { headers } : undefined);
    assert.equal(res.status, 200);
    out.push(...res.body.items);
    if (!res.body.hasMore) return out;
    assert.ok(page < 8, 'pagination did not end');
    return walk(page + 1);
  };
  return walk(1);
}

test('list URL: 1-based page, sort new|top, tag omitted unless set', () => {
  assert.equal(G.listPath(2, 'top', 'неон'), '/api/gallery?page=2&sort=top&tag=' + encodeURIComponent('неон'));
  assert.equal(G.listPath(0, 'nope', ''), '/api/gallery?page=1&sort=new');
  assert.equal(G.HEADER, 'X-Telegram-Init-Data');
});

test('mock gallery: pages, new vs top, tag filter, art of the day, like and share', async () => {
  const api = G.createGalleryApi({ now: FIXED });
  const tags = api.handle('GET', '/api/gallery/tags').body.tags;
  assert.ok(tags.length >= 4);
  assert.ok(tags.every((t: any) => t.name && t.count > 0));

  const newest = await allPages(api, 'new');
  const top = await allPages(api, 'top');
  assert.equal(newest.length, 18);
  assert.equal(top.length, 18);
  assert.notDeepEqual(newest.map((a: any) => a.id), top.map((a: any) => a.id));
  const dates = newest.map((a: any) => a.createdAt);
  assert.deepEqual(dates, dates.slice().sort((a: string, b: string) => b.localeCompare(a)));
  const likes = top.map((a: any) => a.likes);
  assert.deepEqual(likes, likes.slice().sort((a: number, b: number) => b - a));

  const first = api.handle('GET', '/api/gallery?page=1&sort=new');
  assert.equal(first.body.items.length, G.PAGE_SIZE);
  assert.equal(first.body.hasMore, true);
  const second = api.handle('GET', '/api/gallery?page=2&sort=new');
  assert.equal(second.body.hasMore, false);
  const ids = new Set(first.body.items.map((a: any) => a.id));
  assert.ok(second.body.items.every((a: any) => !ids.has(a.id)));

  for (const t of tags) {
    const got = await allPages(api, 'new', t.name);
    assert.equal(got.length, t.count, t.name);
    assert.ok(got.every((a: any) => a.tags.includes(t.name)));
  }

  const day = api.handle('GET', '/api/gallery/art-of-day');
  assert.equal(day.body.date, '2026-11-28');
  assert.ok(newest.some((a: any) => a.id === day.body.art.id));
  assert.deepEqual(api.handle('GET', '/api/gallery/art-of-day').body.art.id, day.body.art.id);

  const one = api.handle('GET', '/api/gallery/7');
  assert.equal(one.status, 200);
  assert.equal(one.body.id, '7');
  assert.equal(api.handle('GET', '/api/gallery/missing').status, 404);
  assert.equal(api.handle('GET', '/api/gallery/art-of-day').status, 200);
  assert.equal(api.handle('GET', '/api/gallery/tags').status, 200);

  const base = one.body.likes;
  const noAuth = api.handle('POST', '/api/gallery/7/like', { headers: {} });
  assert.equal(noAuth.status, 401);
  const liked = api.handle('POST', '/api/gallery/7/like', { headers: { 'X-Telegram-Init-Data': 't' } });
  assert.deepEqual({ liked: liked.body.liked, likes: liked.body.likes }, { liked: true, likes: base + 1 });
  const again = api.handle('POST', '/api/gallery/7/like', { headers: { 'X-Telegram-Init-Data': 't' } });
  assert.equal(again.body.likes, base + 1);
  const listed = api.handle('GET', '/api/gallery?page=1&sort=top', { headers: { 'X-Telegram-Init-Data': 't' } });
  const row = listed.body.items.find((a: any) => a.id === '7') || api.handle('GET', '/api/gallery/7', { headers: { 'X-Telegram-Init-Data': 't' } }).body;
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
  assert.ok(page.body.items.every((a: any) => a.tags.includes('космос')));
  assert.equal(seen[0].method, 'GET');
  assert.equal(seen[0].header, 'user-1');
  assert.match(seen[0].url, /^\/api\/gallery\?page=1&sort=top&tag=/);
  const id = page.body.items[0].id;
  const before = page.body.items[0].likes;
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

test('share plan: prepared message, then inline query, then a link', () => {
  const base = { id: '4', title: 'Орбита', bot: 'Quanty101bot' };
  const msg = G.planShare({ ...base, preparedMessageId: 'abc', canShareMessage: true, canSwitchInline: true });
  assert.equal(msg.type, 'shareMessage');
  assert.equal(msg.preparedMessageId, 'abc');
  const inline = G.planShare({ ...base, preparedMessageId: '', canShareMessage: true, canSwitchInline: true });
  assert.equal(inline.type, 'inline');
  assert.equal(inline.query, 'art_4');
  assert.deepEqual(inline.chats, ['users', 'groups', 'channels']);
  const noShareApi = G.planShare({ ...base, preparedMessageId: 'abc', canShareMessage: false, canSwitchInline: true });
  assert.equal(noShareApi.type, 'inline');
  const link = G.planShare({ ...base, preparedMessageId: 'abc', canShareMessage: false, canSwitchInline: false });
  assert.equal(link.type, 'link');
  assert.match(link.start, /^https:\/\/t\.me\/Quanty101bot\?startapp=art_4$/);
  assert.match(link.href, /^https:\/\/t\.me\/share\/url\?url=/);
  assert.match(decodeURIComponent(link.href), /startapp=art_4/);
  assert.match(decodeURIComponent(link.href), /Орбита/);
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

test('normalisers keep the contract shape and stop an empty page from looping', () => {
  const art = G.normalizeArt({ id: 3, title: 'A', image: 'https://example.test/a.png', likes: 2, tags: ['неон'] });
  assert.equal(art.id, '3');
  assert.equal(art.thumb, art.image);
  assert.equal(art.liked, false);
  assert.deepEqual(G.normalizePage({ items: [], hasMore: true }), { page: 1, hasMore: false, items: [] });
  assert.deepEqual(G.normalizeTags({ tags: ['космос', { name: 'неон', count: 2 }] }), [{ name: 'космос', count: 0 }, { name: 'неон', count: 2 }]);
  assert.equal(G.normalizeArtOfDay({ date: '2026-11-28', art: null }).art, null);
  assert.deepEqual(G.normalizeLike({ liked: true, likes: 4 }), { liked: true, likes: 4 });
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
  assert.match(html, /impactOccurred|onChrome/);
  const css = read('style.css');
  assert.match(css, /\.gview/);
  assert.match(css, /safe-area-inset-top/);
  assert.match(css, /safe-area-inset-bottom/);
  assert.match(css, /touch-action:\s*none/);
  assert.match(css, /button\.glike\.pop/);
  assert.match(code, /shareMessage/);
  assert.match(code, /switchInlineQuery/);
  assert.match(code, /preparedMessageId/);
  assert.match(code, /impactOccurred/);
  assert.match(code, /IntersectionObserver/);
  assert.match(code, /loading="lazy"/);
  assert.match(code, /method === 'DELETE'|on \? 'POST' : 'DELETE'/);
  const sound = read('sound.js');
  assert.match(sound, /button, \[role=switch\]/);
});

import { after, test } from 'node:test';
import assert from 'node:assert';
import { request } from 'node:http';
import { gunzipSync, brotliDecompressSync } from 'node:zlib';

process.env.DATA_DIR = '/tmp/quanty-test-site-seo-' + process.pid;
process.env.ADMIN_TOKEN = '';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.DISCORD_BOT_TOKEN = '';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.SITE_SESSION_SECRET = 'site-session-test';
process.env.MONITOR_ALERTS = '0';
process.env.RATE_LIMIT_HTTP_BURST_MAX = '500';
process.env.RATE_LIMIT_IP_PER_MIN = '5000';
delete process.env.PORTFOLIO_MODE; delete process.env.SITE_URL; delete process.env.PUBLIC_URL;

const site = await import('../src/site.ts');
const { server } = await import('../src/server.ts');
const { db } = await import('../src/db.ts');
const gallery = await import('../src/gallery.ts');
const seo = await import('../src/site-seo.ts');
const img = await import('../src/site-images.ts');
const news = await import('../src/site-news.ts');
const channel = await import('../src/channel.ts');
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => new Promise<void>(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); }));
const owner = { 'content-type': 'application/json', 'x-site-csrf': '1', cookie: `qsite=${site.signSession({ id: 6346641244, name: 'Q' })}` };

function art(id: number, tags: string[], title = '') {
  db.prepare(`INSERT INTO gallery_arts (id, published_id, file_id, thumb_file_id, url, sha, created_at, tags, hidden, title) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`)
    .run(id, 9000 + id, 'f' + id, 't' + id, `https://t.me/quanty/${id}`, 'sha' + id, Date.UTC(2026, 10, id), JSON.stringify(tags), title);
  db.prepare('INSERT INTO portfolio_arts (art_id, added_at, position) VALUES (?, ?, 0)').run(id, Date.now());
}
art(1, ['winter'], 'Снежный лис'); art(2, ['nsfw']);
// A real 64×48 PNG made by sharp, so WebP conversion can be checked.
const sharp = (await import('sharp')).default;
const PNG = new Uint8Array(await sharp({ create: { width: 64, height: 48, channels: 3, background: '#7c3aed' } }).png().toBuffer());
let loads = 0;
gallery._setFileLoader(async () => { loads++; return { ok: true, bytes: PNG, mime: 'image/png' }; });

const get = (path: string, headers: Record<string, string> = {}) => new Promise<{ status: number; headers: any; body: Buffer }>((resolve, reject) => {
  const r = request(base + path, { headers }, res => { const c: Buffer[] = []; res.on('data', d => c.push(d)); res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(c) })); });
  r.on('error', reject); r.end();
});

test('SEO: per-page title, canonical, Open Graph and Twitter tags, JSON-LD; SITE_URL is the canonical origin', async () => {
  process.env.SITE_URL = 'https://www.quantyfamily.com';
  try {
    const home = (await get('/', { host: 'www.quantyfamily.com' })).body.toString();
    for (const s of ['<title>Кванти — портфолио артов</title>', '<link rel="canonical" href="https://www.quantyfamily.com/">', 'property="og:image" content="https://www.quantyfamily.com/static/og-image.jpg"',
      'og:image:width" content="1200"', 'og:image:height" content="630"', 'property="og:url" content="https://www.quantyfamily.com/"', 'og:site_name', 'og:locale" content="ru_RU"',
      'twitter:card" content="summary_large_image"', 'application/ld+json', '"@type":"Person"', 'https://vk.ru/quanty__family'])
      assert.ok(home.includes(s), s);
    assert.ok(!home.includes('<!--seo-->'), 'placeholder replaced');
    assert.strictEqual((home.match(/<title>/g) || []).length, 1);
    const about = (await get('/about?lang=en', { host: 'www.quantyfamily.com' })).body.toString();
    assert.match(about, /<html lang="en"/); assert.match(about, /<title>About — Quanty<\/title>/); assert.match(about, /og:locale" content="en_US"/);
    assert.match(about, /canonical" href="https:\/\/www\.quantyfamily\.com\/about\?lang=en"/);
    const cab = (await get('/cabinet', { host: 'www.quantyfamily.com' })).body.toString();
    assert.match(cab, /name="robots" content="noindex"/);
    // Shared art link: its own title and image; a non-public art falls back to the page defaults.
    const shared = (await get('/gallery?art=1', { host: 'www.quantyfamily.com' })).body.toString();
    assert.match(shared, /og:title" content="Снежный лис — Кванти"/); assert.match(shared, /og:image" content="https:\/\/www\.quantyfamily\.com\/api\/portfolio\/1\/thumb"/);
    assert.match(shared, /og:type" content="article"/);
    const hidden = (await get('/gallery?art=2', { host: 'www.quantyfamily.com' })).body.toString();
    assert.ok(!hidden.includes('/api/portfolio/2/'), 'adult art never gets a preview'); assert.match(hidden, /Галерея артов — Кванти/);
    // Titles are escaped.
    db.prepare(`UPDATE gallery_arts SET title = ? WHERE id = 1`).run('<script>x</script>"');
    assert.ok(!seo.seoTags({ route: 'gallery', lang: 'ru', artId: 1 }).includes('<script>x'), 'escaped');
    db.prepare(`UPDATE gallery_arts SET title = ? WHERE id = 1`).run('Снежный лис');
  } finally { delete process.env.SITE_URL; }
  const hub = (await get('/portfolio')).body.toString();
  assert.match(hub, /og:image" content="https:\/\/127\.0\.0\.1:\d+\/static\/og-image\.jpg"/, 'absolute URL from the host without SITE_URL');
});

test('robots.txt and sitemap.xml on the site domain', async () => {
  process.env.SITE_URL = 'https://www.quantyfamily.com';
  try {
    const r = (await get('/robots.txt', { host: 'www.quantyfamily.com' })).body.toString();
    assert.match(r, /Disallow: \/api\//); assert.match(r, /Sitemap: https:\/\/www\.quantyfamily\.com\/sitemap\.xml/);
    const sm = await get('/sitemap.xml', { host: 'www.quantyfamily.com' });
    assert.match(String(sm.headers['content-type']), /xml/);
    const x = sm.body.toString();
    for (const s of ['<loc>https://www.quantyfamily.com/</loc>', '<loc>https://www.quantyfamily.com/gallery</loc>', '<loc>https://www.quantyfamily.com/about</loc>', 'gallery?art=1', 'hreflang="en"']) assert.ok(x.includes(s), s);
    assert.ok(!x.includes('art=2'), 'adult art not in the sitemap');
  } finally { delete process.env.SITE_URL; }
});

test('speed: versioned assets are immutable, text is compressed, ETag gives 304', async () => {
  const html = (await get('/portfolio')).body.toString();
  const m = /\/static\/portfolio\.js\?v=([0-9a-f]{10})/.exec(html);
  assert.ok(m, 'portfolio.js is versioned');
  assert.match(html, /\/static\/kvanti-hero\.webp\?v=[0-9a-f]{10}/);
  const js = await get(`/static/portfolio.js?v=${m![1]}`, { 'accept-encoding': 'br, gzip' });
  assert.strictEqual(js.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.strictEqual(js.headers['content-encoding'], 'br');
  assert.ok(brotliDecompressSync(js.body).toString().includes('IntersectionObserver'));
  const gz = await get('/static/style.css', { 'accept-encoding': 'gzip' });
  assert.strictEqual(gz.headers['content-encoding'], 'gzip'); assert.ok(gunzipSync(gz.body).length > gz.body.length);
  assert.strictEqual(gz.headers['cache-control'], 'no-cache'); assert.match(String(gz.headers.vary), /Accept-Encoding/);
  const again = await get('/static/style.css', { 'if-none-match': gz.headers.etag });
  assert.strictEqual(again.status, 304); assert.strictEqual(again.body.length, 0);
  const page = await get('/portfolio', { 'accept-encoding': 'gzip' });
  assert.strictEqual(page.headers['content-encoding'], 'gzip'); assert.strictEqual(page.headers['cache-control'], 'no-cache');
});

test('speed: portfolio images as WebP when accepted, cached in memory, 304 by ETag; originals otherwise', async () => {
  img._clearImageCache(); loads = 0;
  const w = await get('/api/portfolio/1/thumb', { accept: 'image/avif,image/webp,*/*' });
  assert.strictEqual(w.status, 200); assert.strictEqual(w.headers['content-type'], 'image/webp');
  assert.strictEqual(w.body.subarray(8, 12).toString(), 'WEBP');
  assert.strictEqual(w.headers.vary, 'Accept'); assert.match(String(w.headers['cache-control']), /max-age=604800/);
  const w2 = await get('/api/portfolio/1/thumb', { accept: 'image/webp' });
  assert.ok(w2.body.equals(w.body)); assert.strictEqual(loads, 1, 'second request served from memory');
  assert.strictEqual((await get('/api/portfolio/1/thumb', { accept: 'image/webp', 'if-none-match': w.headers.etag })).status, 304);
  const o = await get('/api/portfolio/1/thumb', { accept: 'image/png,*/*' });
  assert.strictEqual(o.headers['content-type'], 'image/png'); assert.ok(Buffer.from(PNG).equals(o.body)); assert.strictEqual(loads, 1, 'original reused from cache');
  assert.strictEqual((await get('/api/portfolio/2/thumb', { accept: 'image/webp' })).status, 404, 'adult art still 404');
  // Undecodable bytes: the original is sent as is.
  gallery._setFileLoader(async () => ({ ok: true, bytes: new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]), mime: 'image/jpeg' }));
  img._clearImageCache();
  const bad = await get('/api/portfolio/1/image', { accept: 'image/webp' });
  assert.strictEqual(bad.headers['content-type'], 'image/jpeg');
  assert.ok(img.cacheStats().bytes > 0);
});

test('news: posts from the linked channel only, adult hashtags skipped, edits update, owner can hide', async () => {
  for (const [k, v] of [['ch.id', '-100777'], ['ch.username', 'quanty_family'], ['ch.title', 'Quanty']]) db.prepare('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)').run(k, v);
  const ch = channel.getChannel();
  assert.strictEqual(ch?.id, -100777);
  const chat = { id: -100777, username: 'quanty_family', type: 'channel' };
  const cid = chat.id;
  assert.strictEqual(news.noteSiteNews({ chat: { id: -100999, type: 'channel' }, message_id: 1, date: 1, text: 'other channel' }, cid), false);
  assert.strictEqual(news.noteSiteNews({ chat, message_id: 10, date: 1_796_000_000, text: 'Новый опрос! Голосуй в боте' }, cid), true);
  assert.strictEqual(news.noteSiteNews({ chat, message_id: 11, date: 1_796_000_100, caption: 'арт #NSFW', photo: [{}] }, cid), false);
  assert.strictEqual(news.noteSiteNews({ chat, message_id: 12, date: 1_796_000_200, photo: [{}], caption: 'Новый арт ✨ ' + 'длинно '.repeat(200) }, cid), true);
  news.noteSiteNews({ chat, message_id: 10, date: 1_796_000_000, text: 'Новый опрос! Голосуй в боте (обновлено)' }, cid);
  const j = await (await fetch(base + '/api/site/news')).json();
  assert.deepStrictEqual(j.items.map((n: any) => n.id), [`${cid}:12`, `${cid}:10`]);
  assert.strictEqual(j.items[1].text, 'Новый опрос! Голосуй в боте (обновлено)'); assert.strictEqual(j.items[1].url, 'https://t.me/quanty_family/10');
  assert.ok(j.items[0].text.length <= news.NEWS_TEXT_MAX + 1 && j.items[0].text.endsWith('…')); assert.strictEqual(j.items[0].media, true);
  // Through the real update handler (channel_post is already in ALLOWED_UPDATES).
  assert.strictEqual(await channel.handleChannelUpdate({ channel_post: { chat, message_id: 13, date: 1_796_000_300, text: 'Пост через апдейт' } }), true);
  assert.ok((await (await fetch(base + '/api/site/news')).json()).items.some((n: any) => n.id === `${cid}:13`));
  assert.strictEqual((await fetch(base + '/api/site/admin/news')).status, 403);
  const adm = await (await fetch(base + '/api/site/admin/news', { headers: { cookie: owner.cookie } })).json();
  assert.ok(adm.items.length >= 2 && adm.items.every((n: any) => typeof n.hidden === 'boolean'));
  assert.strictEqual((await fetch(base + '/api/site/admin/news', { method: 'POST', headers: owner, body: JSON.stringify({ id: `${cid}:10`, hidden: true }) })).status, 200);
  assert.ok(!(await (await fetch(base + '/api/site/news')).json()).items.some((n: any) => n.id === `${cid}:10`));
  assert.strictEqual((await fetch(base + '/api/site/admin/news', { method: 'POST', headers: owner, body: JSON.stringify({ id: 'x', hidden: true }) })).status, 400);
});

import { after, test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

process.env.DATA_DIR = '/tmp/quanty-test-site-cabinet-' + process.pid;
process.env.ADMIN_TOKEN = '';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.DISCORD_BOT_TOKEN = '';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.SITE_SESSION_SECRET = 'site-session-test';
process.env.MONITOR_ALERTS = '0';
process.env.RATE_LIMIT_HTTP_BURST_MAX = '500';
process.env.RATE_LIMIT_IP_PER_MIN = '5000';
delete process.env.PORTFOLIO_MODE; delete process.env.SITE_URL;

const site = await import('../src/site.ts');
const { server } = await import('../src/server.ts');
const { db } = await import('../src/db.ts');
const community = await import('../src/community.ts');
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => new Promise<void>(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); }));

const cookieFor = (id: number, name = 'U') => `qsite=${site.signSession({ id, name })}`;
const POSTH = { 'content-type': 'application/json', 'x-site-csrf': '1' };
function art(id: number, tags: string[], hidden = 0, inPortfolio = true) {
  db.prepare(`INSERT INTO gallery_arts (id, published_id, file_id, thumb_file_id, url, sha, created_at, tags, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, 9000 + id, 'f' + id, 't' + id, `https://t.me/quanty/${id}`, 'sha' + id, Date.UTC(2026, 10, id), JSON.stringify(tags), hidden);
  if (inPortfolio) db.prepare('INSERT INTO portfolio_arts (art_id, added_at, position) VALUES (?, ?, 0)').run(id, Date.now());
}
art(1, ['winter']); art(2, ['fox']); art(3, ['nsfw']); art(4, ['city'], 1); art(5, ['cozy'], 0, false);

test('cabinet needs a session; level and XP come from the bot profile (tg:<id>)', async () => {
  assert.strictEqual((await fetch(base + '/api/site/me')).status, 401);
  community.awardXp('tg:555', 'vote');
  community.awardXp('tg:555', 'idea_accepted');
  const r = await fetch(base + '/api/site/me', { headers: { cookie: cookieFor(555, 'Fox') } });
  assert.strictEqual(r.status, 200);
  const j = await r.json();
  assert.deepStrictEqual(j.me, { id: 555, name: 'Fox', admin: false });
  assert.strictEqual(j.profile.xp, 55); assert.strictEqual(j.profile.level, community.levelForXp(55));
  assert.strictEqual(j.profile.levelTo, community.xpForLevel(j.profile.level + 1));
  assert.strictEqual(j.profile.achievements.length, community.ACHIEVEMENTS.length);
  const v = j.profile.achievements.find((a: any) => a.code === 'first_vote');
  assert.ok(v.ru.title && v.en.title && v.en.title !== v.ru.title);
  assert.strictEqual(j.profile.name, 'Fox', 'falls back to the login name');
  const fresh = await (await fetch(base + '/api/site/me', { headers: { cookie: cookieFor(556, 'New') } })).json();
  assert.strictEqual(fresh.profile.level, 1); assert.strictEqual(fresh.profile.xp, 0); assert.strictEqual(fresh.favoriteCount, 0);
});

test('favorites: session + CSRF, only public arts, shared table with the Mini App, hidden/adult never listed', async () => {
  const h = { ...POSTH, cookie: cookieFor(555) };
  assert.strictEqual((await fetch(base + '/api/site/favorite', { method: 'POST', headers: POSTH, body: '{"id":1,"on":true}' })).status, 401);
  assert.strictEqual((await fetch(base + '/api/site/favorite', { method: 'POST', headers: { 'content-type': 'application/json', cookie: cookieFor(555) }, body: '{"id":1,"on":true}' })).status, 403, 'csrf');
  for (const id of [3, 4, 5, 999]) assert.strictEqual((await fetch(base + '/api/site/favorite', { method: 'POST', headers: h, body: JSON.stringify({ id, on: true }) })).status, 404, String(id));
  assert.strictEqual((await fetch(base + '/api/site/favorite', { method: 'POST', headers: h, body: '{"id":1}' })).status, 400);
  const a = await (await fetch(base + '/api/site/favorite', { method: 'POST', headers: h, body: '{"id":1,"on":true}' })).json();
  assert.deepStrictEqual(a, { ok: true, favorite: true, count: 1 });
  await fetch(base + '/api/site/favorite', { method: 'POST', headers: h, body: '{"id":2,"on":true}' });
  assert.ok(db.prepare('SELECT 1 FROM gallery_favorites WHERE user_id = 555 AND art_id = 1').get(), 'same table as the Mini App');
  // A favorite made in the Mini App on an art that is not public stays out of the site cabinet.
  db.prepare('INSERT INTO gallery_favorites (art_id, user_id, created_at) VALUES (3, 555, ?)').run(Date.now());
  const j = await (await fetch(base + '/api/site/me', { headers: { cookie: cookieFor(555) } })).json();
  assert.deepStrictEqual(j.favoriteIds.sort(), [1, 2]); assert.strictEqual(j.favoriteCount, 2);
  assert.ok(j.favorites.every((f: any) => f.thumb === `/api/portfolio/${f.id}/thumb`));
  const off = await (await fetch(base + '/api/site/favorite', { method: 'POST', headers: h, body: '{"id":1,"on":false}' })).json();
  assert.strictEqual(off.favorite, false);
  const other = await (await fetch(base + '/api/site/me', { headers: { cookie: cookieFor(777) } })).json();
  assert.deepStrictEqual(other.favoriteIds, [], 'favorites are per user');
});

test('page: cabinet route, login widget, hearts and favorites in the lightbox', async () => {
  assert.match(String((await fetch(base + '/portfolio/cabinet')).headers.get('content-type')), /text\/html/);
  const html = readFileSync(new URL('../public/portfolio.html', import.meta.url), 'utf8');
  for (const s of ['id="view-cabinet"', 'id="cabLogin"', 'id="favGrid"', 'id="achs"', 'id="viewFav"', 'data-route="cabinet"']) assert.ok(html.includes(s), s);
  const js = readFileSync(new URL('../public/portfolio.js', import.meta.url), 'utf8') + readFileSync(new URL('../public/site-i18n.js', import.meta.url), 'utf8'); // texts live in site-i18n.js
  for (const s of ['/api/site/me', '/api/site/favorite', 'telegram-widget.js', 'Кабинет', 'Cabinet', 'favoriteIds']) assert.ok(js.includes(s), s);
  assert.doesNotThrow(() => new Function(js));
});

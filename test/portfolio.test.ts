import { after, test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

process.env.DATA_DIR = '/tmp/quanty-test-portfolio-' + process.pid;
process.env.ADMIN_TOKEN = 'admin-token-test';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.MONITOR_ALERTS = '0';
process.env.RATE_LIMIT_HTTP_BURST_MAX = '500';
process.env.RATE_LIMIT_IP_PER_MIN = '5000';
delete process.env.PORTFOLIO_MODE;

const { server } = await import('../src/server.ts');
const { db } = await import('../src/db.ts');
const pf = await import('../src/portfolio.ts');
const gallery = await import('../src/gallery.ts');
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => new Promise<void>(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); }));
const ADMIN = { authorization: 'Bearer admin-token-test', 'content-type': 'application/json' };

function art(id: number, tags: string[] = [], hidden = 0) {
  db.prepare(`INSERT INTO gallery_arts (id, published_id, file_id, thumb_file_id, url, sha, created_at, tags, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, 9000 + id, 'file' + id, 'thumb' + id, `https://t.me/quanty/${id}`, 'sha' + id, Date.UTC(2026, 10, id), JSON.stringify(tags), hidden);
}
art(1, ['winter']); art(2, ['nsfw']); art(3, [], 1); art(4, ['Spicy', 'beach']); art(5, ['city']); art(6, ['pool_18plus']);
gallery._setFileLoader(async () => ({ ok: true, bytes: new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), mime: 'image/jpeg' }));

test('curated by default: nothing public until the owner picks arts', async () => {
  const r = await fetch(base + '/api/portfolio');
  assert.strictEqual(r.status, 200);
  const j = await r.json();
  assert.strictEqual(j.total, 0);
  assert.strictEqual(j.links.discord, 'https://discord.gg/RuEzVfbWYt');
  assert.strictEqual(j.links.x, 'https://x.com/Quanty_101_ion');
  assert.strictEqual(j.links.instagram, 'https://www.instagram.com/quanty_101_ion/');
  assert.strictEqual(j.links.vk, 'https://vk.ru/quanty__family');
  assert.strictEqual(j.links.vkName, 'Quanty family');
});

test('owner adds arts; adult-tagged and hidden never go public, even when picked', async () => {
  assert.strictEqual((await fetch(base + '/api/admin/portfolio', { method: 'POST', body: JSON.stringify({ ids: [1], on: true }) })).status, 403);
  const add = await fetch(base + '/api/admin/portfolio', { method: 'POST', headers: ADMIN, body: JSON.stringify({ ids: [1, 2, 3, 4, 5, 6, 999], on: true }) });
  assert.strictEqual(add.status, 200);
  const j = await (await fetch(base + '/api/portfolio')).json();
  assert.deepStrictEqual(j.arts.map((a: any) => a.id).sort(), [1, 5]);
  assert.ok(j.arts.every((a: any) => a.thumb === `/api/portfolio/${a.id}/thumb` && a.image === `/api/portfolio/${a.id}/image`));
  const list = await (await fetch(base + '/api/admin/portfolio', { headers: ADMIN })).json();
  const byId = Object.fromEntries(list.arts.map((a: any) => [a.id, a]));
  assert.strictEqual(byId[2].adult, true);
  assert.strictEqual(byId[4].adult, true, 'tag check is case-insensitive');
  assert.strictEqual(byId[6].adult, true, 'a tag that contains 18plus is blocked too');
  assert.strictEqual(byId[3].hidden, true);
  assert.strictEqual(byId[1].public, true);
});

test('portfolio images: only public arts, others 404', async () => {
  const ok = await fetch(base + '/api/portfolio/1/thumb');
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.headers.get('content-type'), 'image/jpeg');
  assert.strictEqual((await fetch(base + '/api/portfolio/2/image')).status, 404);
  assert.strictEqual((await fetch(base + '/api/portfolio/3/thumb')).status, 404);
  assert.strictEqual((await fetch(base + '/api/portfolio/4/image')).status, 404);
});

test('remove from portfolio; PORTFOLIO_MODE=all shows every visible non-adult art', async () => {
  await fetch(base + '/api/admin/portfolio', { method: 'POST', headers: ADMIN, body: JSON.stringify({ id: 5, on: false }) });
  assert.deepStrictEqual(pf.publicArts().map(a => a.id), [1]);
  assert.deepStrictEqual(pf.publicArts({ PORTFOLIO_MODE: 'all' }).map(a => a.id), [5, 1]);
  assert.deepStrictEqual(pf.publicArts({ PORTFOLIO_MODE: 'all', PORTFOLIO_BLOCK_TAGS: 'city' }).map(a => a.id), [1]);
  assert.strictEqual((await fetch(base + '/api/admin/portfolio', { method: 'POST', headers: ADMIN, body: JSON.stringify({ ids: [1] }) })).status, 400);
});

test('page is served and is bilingual with all social links', async () => {
  const r = await fetch(base + '/portfolio');
  assert.strictEqual(r.status, 200);
  assert.match(String(r.headers.get('content-type')), /text\/html/);
  const js = readFileSync(new URL('../public/portfolio.js', import.meta.url), 'utf8') + readFileSync(new URL('../public/site-i18n.js', import.meta.url), 'utf8'); // texts live in site-i18n.js
  for (const s of ['Галерея', 'Gallery', 'links.telegram', 'links.discord', 'links.x', 'links.instagram', 'links.vk', '/api/portfolio']) assert.ok(js.includes(s), s);
  for (const f of ['portfolio.js', 'site-i18n.js', 'portfolio-admin.js']) assert.doesNotThrow(() => new Function(readFileSync(new URL('../public/' + f, import.meta.url), 'utf8')), f);
  assert.ok(!/innerHTML\s*=\s*[^;]*\.title(?!\))/.test(js.replace(/esc\([^)]*\)/g, '')), 'titles are escaped');
});

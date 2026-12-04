import { after, test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

process.env.DATA_DIR = '/tmp/quanty-test-site-about-' + process.pid;
process.env.ADMIN_TOKEN = '';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.DISCORD_BOT_TOKEN = '';
process.env.MONITOR_ALERTS = '0';
process.env.RATE_LIMIT_HTTP_BURST_MAX = '500';
process.env.RATE_LIMIT_IP_PER_MIN = '5000';
delete process.env.PORTFOLIO_BOOSTY_URL;

const { server } = await import('../src/server.ts');
const pf = await import('../src/portfolio.ts');
const site = await import('../src/site.ts');
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => new Promise<void>(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); }));

test('dossier: Кванти canon look in RU and EN', async () => {
  const j = await (await fetch(base + '/api/site')).json();
  const by = Object.fromEntries(j.dossier.map((r: any) => [r.key, r]));
  assert.deepStrictEqual(Object.keys(by), ['name', 'species', 'height', 'build', 'fur', 'hair', 'eyes', 'tail', 'outfit', 'accessory']);
  assert.match(by.species.valueRu, /лис/); assert.match(by.species.valueRu, /взрослый/); assert.match(by.species.valueEn, /adult/);
  assert.match(by.height.valueRu, /170 см/); assert.match(by.build.valueEn, /slim/);
  assert.match(by.fur.valueRu, /белый/); assert.match(by.hair.valueRu, /чёрные.*чёлк/); assert.match(by.eyes.valueEn, /purple/);
  assert.match(by.tail.valueRu, /чёрный с белым кончиком/); assert.match(by.outfit.valueEn, /open black hoodie, white tee/);
  assert.match(by.accessory.valueRu, /фиолетовый кристалл/);
  for (const r of site.DOSSIER) { assert.ok(r.ru && r.en && r.valueRu && r.valueEn, r.key); if (r.swatch) assert.match(r.swatch, /^#[0-9a-f]{6}$/i); }
});

test('socials: Telegram, Discord, VK, Instagram from the configured links; Boosty only when PORTFOLIO_BOOSTY_URL is an https URL', async () => {
  const j = await (await fetch(base + '/api/site')).json();
  assert.strictEqual(j.links.discord, 'https://discord.gg/RuEzVfbWYt');
  assert.strictEqual(j.links.vk, 'https://vk.ru/quanty__family'); assert.strictEqual(j.links.vkName, 'Quanty family');
  assert.strictEqual(j.links.instagram, 'https://www.instagram.com/quanty_101_ion/');
  assert.match(j.links.telegram, /^https:\/\/t\.me\//);
  assert.strictEqual(j.links.boosty, '', 'no invented Boosty link');
  assert.strictEqual(pf.portfolioLinks({ PORTFOLIO_BOOSTY_URL: 'https://boosty.to/quanty' } as any).boosty, 'https://boosty.to/quanty');
  for (const bad of ['javascript:alert(1)', 'http://boosty.to/x', 'https://boosty.to/"x', '']) assert.strictEqual(pf.portfolioLinks({ PORTFOLIO_BOOSTY_URL: bad } as any).boosty, '', bad);
});

test('page: About shows the dossier, the owner text and brand social buttons', () => {
  const html = readFileSync(new URL('../public/portfolio.html', import.meta.url), 'utf8');
  for (const s of ['id="facts"', 'id="aboutText"', 'id="socialsAbout"', 'data-t="dossier"']) assert.ok(html.includes(s), s);
  const js = readFileSync(new URL('../public/portfolio.js', import.meta.url), 'utf8') + readFileSync(new URL('../public/site-i18n.js', import.meta.url), 'utf8'); // texts live in site-i18n.js
  for (const s of ['links.telegram', 'links.discord', 'links.vk', 'links.instagram', 'links.boosty', 'site.dossier', 'Где меня найти', 'Find me', 'rel="noopener me"']) assert.ok(js.includes(s), s);
  assert.ok(!/boosty\.to/.test(js), 'no hard-coded Boosty URL');
});

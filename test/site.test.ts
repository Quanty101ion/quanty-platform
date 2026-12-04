import { after, test } from 'node:test';
import assert from 'node:assert';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

process.env.DATA_DIR = '/tmp/quanty-test-site-' + process.pid;
process.env.ADMIN_TOKEN = '';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.DISCORD_BOT_TOKEN = '';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.SITE_SESSION_SECRET = 'site-session-test';
process.env.MONITOR_ALERTS = '0';
process.env.RATE_LIMIT_HTTP_BURST_MAX = '500';
process.env.RATE_LIMIT_IP_PER_MIN = '5000';
delete process.env.SITE_URL; delete process.env.PORTFOLIO_MODE;

const site = await import('../src/site.ts');
const { server } = await import('../src/server.ts');
const { db } = await import('../src/db.ts');
const dl = await import('../src/discord-logic.ts');
const ds = await import('../src/discord-server.ts');
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => new Promise<void>(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); }));

const FAKE = '123456:TEST-not-a-real-token';
function signed(fields: Record<string, string | number>, token = FAKE) {
  const check = Object.keys(fields).sort().map(k => `${k}=${fields[k]}`).join('\n');
  const hash = createHmac('sha256', createHash('sha256').update(token).digest()).update(check).digest('hex');
  return { ...fields, hash };
}
const NOW = Date.UTC(2026, 11, 4, 10);
const cookieFor = (id: number, name = 'U') => `qsite=${site.signSession({ id, name })}`;
const POSTH = { 'content-type': 'application/json', 'x-site-csrf': '1' };

test('Telegram Login: valid hash passes, tampered/old/foreign-token data fails', () => {
  const d = signed({ id: 6346641244, first_name: 'Quanty', username: 'quanty', auth_date: Math.floor(NOW / 1000) - 60 });
  const u = site.verifyTelegramLogin(d, FAKE, NOW);
  assert.ok(u); assert.strictEqual(u!.id, 6346641244); assert.strictEqual(u!.name, 'Quanty');
  assert.strictEqual(site.verifyTelegramLogin({ ...d, id: 1 }, FAKE, NOW), null, 'tampered id');
  assert.strictEqual(site.verifyTelegramLogin(d, '999:other', NOW), null, 'other token');
  assert.strictEqual(site.verifyTelegramLogin(d, '', NOW), null, 'no token');
  const old = signed({ id: 5, first_name: 'A', auth_date: Math.floor(NOW / 1000) - 2 * 86_400 });
  assert.strictEqual(site.verifyTelegramLogin(old, FAKE, NOW), null, 'too old');
  assert.strictEqual(site.verifyTelegramLogin({ ...d, hash: 'zz' }, FAKE, NOW), null, 'bad hash format');
});

test('session cookie: owner is admin, others view-only, tampering and expiry rejected', () => {
  assert.strictEqual(site.readSession(cookieFor(6346641244))?.admin, true);
  const other = site.readSession(cookieFor(42, 'Guest'));
  assert.deepStrictEqual(other, { id: 42, name: 'Guest', admin: false });
  const [body, sig] = site.signSession({ id: 42, name: 'x' }).split('.');
  const forged = Buffer.from(JSON.stringify({ i: 6346641244, n: 'x', e: Date.now() + 1e9 })).toString('base64url');
  assert.strictEqual(site.readSession(`qsite=${forged}.${sig}`), null);
  assert.strictEqual(site.readSession(`qsite=${body}.${sig}`, Date.now() + 40 * 86_400_000), null, 'expired');
  assert.match(site.sessionCookie('v', 60), /HttpOnly; Secure; SameSite=Lax/);
});

test('cross-links and SITE_URL', () => {
  const l = site.crossLinks({ PUBLIC_URL: 'https://hub.example/' } as any);
  assert.strictEqual(l.site, 'https://hub.example/portfolio');
  assert.strictEqual(l.bot, 'https://t.me/Quanty101bot');
  assert.strictEqual(l.miniApp, 'https://t.me/Quanty101bot?startapp');
  assert.strictEqual(l.discord, 'https://discord.gg/RuEzVfbWYt');
  assert.strictEqual(site.siteUrl({ SITE_URL: 'https://quantyfamily.com/', PUBLIC_URL: 'https://hub.example' } as any), 'https://quantyfamily.com');
  assert.strictEqual(site.siteHost({ SITE_URL: 'https://quantyfamily.com' } as any), 'quantyfamily.com');
  assert.strictEqual(site.siteHost({ SITE_URL: 'https://hub.example/portfolio' } as any), null);
  assert.strictEqual(site.siteUrlAbs({} as any), '');
  const www = { SITE_URL: 'https://www.quantyfamily.com' } as any, bare = { SITE_URL: 'https://quantyfamily.com' } as any;
  for (const env of [www, bare]) for (const h of ['quantyfamily.com', 'www.quantyfamily.com', 'WWW.QuantyFamily.com:443', 'quantyfamily.com.']) assert.ok(site.isSiteHost(h, env), `${env.SITE_URL} ${h}`);
  for (const h of ['evil.com', 'quantyfamily.com.evil.com', 'xquantyfamily.com', 'api.quantyfamily.com', '', undefined]) assert.ok(!site.isSiteHost(h, www), String(h));
  assert.ok(!site.isSiteHost('quantyfamily.com', { SITE_URL: 'https://hub.example/portfolio' } as any));
});

test('GET /api/site: links, About, no session; login refused without a bot token', async () => {
  const j = await (await fetch(base + '/api/site')).json();
  assert.strictEqual(j.me, null); assert.strictEqual(j.login, false); assert.strictEqual(j.bot, 'Quanty101bot');
  assert.strictEqual(j.links.discord, 'https://discord.gg/RuEzVfbWYt');
  assert.strictEqual(j.links.bot, 'https://t.me/Quanty101bot');
  assert.ok(j.about.ru && j.about.en);
  const me = await (await fetch(base + '/api/site', { headers: { cookie: cookieFor(6346641244, 'Q') } })).json();
  assert.deepStrictEqual(me.me, { id: 6346641244, name: 'Q', admin: true });
  const r = await fetch(base + '/api/site/login', { method: 'POST', headers: POSTH, body: JSON.stringify(signed({ id: 1, auth_date: Math.floor(Date.now() / 1000) })) });
  assert.strictEqual(r.status, 401);
});

test('admin routes: owner only, CSRF header required, About and portfolio edits work', async () => {
  db.prepare(`INSERT INTO gallery_arts (id, published_id, file_id, thumb_file_id, url, sha, created_at, tags, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(71, 9071, 'f71', 't71', 'https://t.me/quanty/71', 'sha71', Date.UTC(2026, 10, 1), JSON.stringify(['winter', 'fox']), 0);
  db.prepare(`INSERT INTO gallery_arts (id, published_id, file_id, thumb_file_id, url, sha, created_at, tags, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(72, 9072, 'f72', 't72', 'https://t.me/quanty/72', 'sha72', Date.UTC(2026, 10, 2), JSON.stringify(['city']), 0);
  const guest = { ...POSTH, cookie: cookieFor(42) }, owner = { ...POSTH, cookie: cookieFor(6346641244) };
  assert.strictEqual((await fetch(base + '/api/site/admin/arts')).status, 403);
  assert.strictEqual((await fetch(base + '/api/site/admin/arts', { headers: { cookie: cookieFor(42) } })).status, 403);
  assert.strictEqual((await fetch(base + '/api/site/admin/about', { method: 'POST', headers: guest, body: '{"ru":"x"}' })).status, 403);
  assert.strictEqual((await fetch(base + '/api/site/admin/about', { method: 'POST', headers: { 'content-type': 'application/json', cookie: cookieFor(6346641244) }, body: '{"ru":"x"}' })).status, 403, 'csrf');
  const arts = await (await fetch(base + '/api/site/admin/arts', { headers: { cookie: cookieFor(6346641244) } })).json();
  assert.ok(arts.arts.some((a: any) => a.id === 71));
  const ab = await fetch(base + '/api/site/admin/about', { method: 'POST', headers: owner, body: JSON.stringify({ ru: 'Привет, это я', en: 'Hi, it is me' }) });
  assert.strictEqual(ab.status, 200);
  assert.deepStrictEqual((await (await fetch(base + '/api/site')).json()).about, { ru: 'Привет, это я', en: 'Hi, it is me' });
  assert.strictEqual((await fetch(base + '/api/site/admin/about', { method: 'POST', headers: owner, body: JSON.stringify({ ru: 'x'.repeat(4001) }) })).status, 400);
  for (const id of [71, 72]) assert.strictEqual((await fetch(base + '/api/site/admin/portfolio', { method: 'POST', headers: owner, body: JSON.stringify({ id, on: true }) })).status, 200);
  const all = await (await fetch(base + '/api/portfolio?v=1')).json();
  assert.strictEqual(all.total, 2);
  assert.deepStrictEqual(all.themes.map((t: any) => t.tag).sort(), ['city', 'fox', 'winter']);
  const winter = await (await fetch(base + '/api/portfolio?tag=%23Winter')).json();
  assert.deepStrictEqual(winter.arts.map((a: any) => a.id), [71]); assert.strictEqual(winter.tag, 'winter');
  assert.strictEqual((await fetch(base + '/api/site/logout', { method: 'POST', headers: owner })).headers.get('set-cookie')?.includes('Max-Age=0'), true);
});

test('"/" serves the site on SITE_URL host and its www pair, Hub elsewhere', async () => {
  const get = (host: string) => new Promise<string>((resolve, reject) => {
    import('node:http').then(({ request }) => {
      const r = request(base + '/', { headers: { host } }, res => { let b = ''; res.on('data', c => b += c); res.on('end', () => resolve(b)); });
      r.on('error', reject); r.end();
    });
  });
  process.env.SITE_URL = 'https://www.quantyfamily.com';
  try {
    const pf = readFileSync(new URL('../public/portfolio.html', import.meta.url), 'utf8').slice(0, 200);
    assert.strictEqual((await get('www.quantyfamily.com')).slice(0, 200), pf);
    assert.strictEqual((await get('quantyfamily.com')).slice(0, 200), pf);
    assert.notStrictEqual((await get('quanty-hub-production.up.railway.app')).slice(0, 200), pf);
  } finally { delete process.env.SITE_URL; }
});

test('site pages: /portfolio/about served; page has login widget, theme switcher, cross-links', async () => {
  const r = await fetch(base + '/portfolio/about');
  assert.strictEqual(r.status, 200);
  assert.match(String(r.headers.get('content-type')), /text\/html/);
  const js = readFileSync(new URL('../public/portfolio.js', import.meta.url), 'utf8') + readFileSync(new URL('../public/site-i18n.js', import.meta.url), 'utf8'); // texts live in site-i18n.js
  for (const s of ['telegram-widget.js', 'x-site-csrf', '/api/site/login', 'QTheme', 'Обо мне', 'About', 'Открыть бота', 'Open the bot', 'Mini App', 'links.discord', 'links.bot', 'links.miniApp']) assert.ok(js.includes(s), s);
});

test('bot /site + Website button, Mini App link, Discord /site and welcome link', async () => {
  const tgSrc = readFileSync(new URL('../src/telegram.ts', import.meta.url), 'utf8');
  assert.ok(tgSrc.includes("command: 'site'") && tgSrc.includes('🌐 Сайт / Website'));
  const app = readFileSync(new URL('../public/app.html', import.meta.url), 'utf8');
  assert.ok(app.includes('id="btnSite"') && app.includes('l.site'));
  const links = await (await fetch(base + '/api/links')).json();
  assert.ok(String(links.site).endsWith('/portfolio'));
  process.env.SITE_URL = 'https://quantyfamily.com';
  try {
    const p: any = await dl.handleCommand({ name: 'site', userId: '1', userName: 'u' }, { notifyIdea: () => {} });
    assert.match(p.content, /quantyfamily\.com/);
    const btns = p.components[0].components;
    assert.deepStrictEqual(btns.map((b: any) => [b.style, b.url]), [[5, 'https://quantyfamily.com'], [5, 'https://t.me/Quanty101bot']]);
    assert.match(ds.welcomeDm('Fox').content, /Website: https:\/\/quantyfamily\.com/);
  } finally { delete process.env.SITE_URL; }
});

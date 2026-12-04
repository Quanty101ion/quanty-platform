import { after, test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

process.env.DATA_DIR = '/tmp/quanty-test-site-en-' + process.pid;
process.env.ADMIN_TOKEN = '';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.DISCORD_BOT_TOKEN = '';
process.env.MONITOR_ALERTS = '0';
process.env.RATE_LIMIT_HTTP_BURST_MAX = '500';
process.env.RATE_LIMIT_IP_PER_MIN = '5000';
delete process.env.PORTFOLIO_MODE; delete process.env.PUBLIC_URL;
process.env.SITE_URL = 'https://www.quantyfamily.com';

const { server } = await import('../src/server.ts');
const i18n = await import('../src/site-i18n.ts');
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => new Promise<void>(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); }));

const src = readFileSync(new URL('../public/site-i18n.js', import.meta.url), 'utf8');
const T = i18n.parseSiteTexts(src);
const html = readFileSync(new URL('../public/portfolio.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('../public/portfolio.js', import.meta.url), 'utf8');

test('every text exists in both RU and EN, and nothing the page uses is missing', () => {
  const ru = Object.keys(T.ru).sort(), en = Object.keys(T.en).sort();
  assert.deepStrictEqual(ru.filter(k => !T.en[k]), [], 'RU keys without EN');
  assert.deepStrictEqual(en.filter(k => !T.ru[k]), [], 'EN keys without RU');
  for (const k of ru) assert.ok(String(T.en[k]).trim() && String(T.ru[k]).trim(), 'empty text: ' + k);
  // No Cyrillic left in English strings.
  assert.deepStrictEqual(en.filter(k => /[а-яё]/i.test(T.en[k])), []);
  const used = new Set<string>();
  for (const m of html.matchAll(/data-t="([\w-]+)"/g)) used.add(m[1]);
  for (const m of js.matchAll(/\bt\('([\w-]+)'\)/g)) used.add(m[1]);
  assert.ok(used.size > 40);
  assert.deepStrictEqual([...used].filter(k => !(k in T.ru) || !(k in T.en)), []);
  for (const r of ['home', 'gallery', 'about', 'cabinet', 'admin']) assert.ok(T.en['page_' + r] && T.ru['page_' + r]);
});

test('translateHtml swaps leaf data-t texts and escapes them', () => {
  const out = i18n.translateHtml('<p><span class="x" data-t="a">Привет</span> <b data-t="b">x</b><i data-t="nope">оставь</i></p>', { a: 'Hi & <you>', b: 'B' });
  assert.strictEqual(out, '<p><span class="x" data-t="a">Hi &amp; &lt;you&gt;</span> <b data-t="b">B</b><i data-t="nope">оставь</i></p>');
});

test('?lang=en pages come pre-rendered in English with hreflang alternates', async () => {
  const en = await (await fetch(base + '/portfolio/about?lang=en')).text();
  assert.match(en, /<html lang="en"/);
  assert.match(en, /<title>About — Quanty<\/title>/);
  assert.ok(en.includes(`data-t="aboutTab">${T.en.aboutTab}<`));
  assert.ok(en.includes(`data-t="gallery">${T.en.gallery}<`));
  assert.ok(!en.includes(`data-t="aboutTab">${T.ru.aboutTab}<`));
  assert.match(en, /<link rel="alternate" hreflang="ru" href="https:\/\/www\.quantyfamily\.com\/about">/);
  assert.match(en, /<link rel="alternate" hreflang="en" href="https:\/\/www\.quantyfamily\.com\/about\?lang=en">/);
  assert.match(en, /hreflang="x-default" href="https:\/\/www\.quantyfamily\.com\/about"/);
  assert.match(en, /<link rel="canonical" href="https:\/\/www\.quantyfamily\.com\/about\?lang=en">/);
  assert.match(en, /src="\/static\/site-i18n\.js\?v=[0-9a-f]{10}"[^>]*><\/script>\s*<script src="\/static\/portfolio\.js\?v=/);

  const ru = await (await fetch(base + '/portfolio/about')).text();
  assert.match(ru, /<html lang="ru"/);
  assert.ok(ru.includes(`data-t="aboutTab">${T.ru.aboutTab}<`));
  assert.match(ru, /hreflang="en" href="https:\/\/www\.quantyfamily\.com\/about\?lang=en"/);
  // The cabinet is noindex and has no alternates.
  const cab = await (await fetch(base + '/portfolio/cabinet?lang=en')).text();
  assert.ok(!cab.includes('hreflang'));
  assert.match(cab, /noindex/);
});

test('the texts file is served and the page keeps ?lang in links and on switch', async () => {
  const r = await fetch(base + '/static/site-i18n.js');
  assert.strictEqual(r.status, 200);
  assert.match(r.headers.get('content-type') || '', /javascript/);
  assert.match(js, /function syncLangUrl\(\)/);
  assert.match(js, /syncLangUrl\(\); paintStatic\(\)/);
  assert.match(js, /lang === 'en' \? '\?lang=en' : ''/);
});

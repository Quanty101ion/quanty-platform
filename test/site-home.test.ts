import { after, test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';

process.env.DATA_DIR = '/tmp/quanty-test-site-home-' + process.pid;
process.env.ADMIN_TOKEN = '';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.DISCORD_BOT_TOKEN = '';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.MONITOR_ALERTS = '0';
process.env.RATE_LIMIT_HTTP_BURST_MAX = '500';
process.env.RATE_LIMIT_IP_PER_MIN = '5000';
delete process.env.SITE_URL; delete process.env.PORTFOLIO_MODE;

const { server } = await import('../src/server.ts');
const { db } = await import('../src/db.ts');
const pf = await import('../src/portfolio.ts');
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => new Promise<void>(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); }));

function art(id: number, tags: string[], hidden = 0) {
  db.prepare(`INSERT INTO gallery_arts (id, published_id, file_id, thumb_file_id, url, sha, created_at, tags, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, 9000 + id, 'f' + id, 't' + id, `https://t.me/quanty/${id}`, 'sha' + id, Date.UTC(2026, 10, id), JSON.stringify(tags), hidden);
  db.prepare('INSERT INTO portfolio_arts (art_id, added_at, position) VALUES (?, ?, 0)').run(id, Date.now());
}
art(1, ['winter', 'fox']); art(2, ['summer', 'fox', 'neon']); art(3, ['winter', 'cozy']); art(4, ['spring']); art(5, ['nsfw', 'winter']); art(6, ['halloween'], 1);
const get = (path: string, host?: string) => new Promise<{ status: number; type: string; body: string }>((resolve, reject) => {
  const r = request(base + path, { headers: host ? { host } : {} }, res => { let b = ''; res.on('data', c => b += c); res.on('end', () => resolve({ status: res.statusCode || 0, type: String(res.headers['content-type']), body: b })); });
  r.on('error', reject); r.end();
});

test('filters: seasons in calendar order and themes by use, RU/EN labels, adult and hidden arts not counted', () => {
  const f = pf.portfolioFilters();
  assert.deepStrictEqual(f.season.map(c => [c.tag, c.count]), [['winter', 2], ['spring', 1], ['summer', 1]]);
  assert.deepStrictEqual(f.season[0].label, { ru: 'зима', en: 'winter' });
  assert.strictEqual(f.theme[0].tag, 'fox'); assert.strictEqual(f.theme[0].count, 2); assert.deepStrictEqual(f.theme[0].label, { ru: 'лиса', en: 'fox' });
  assert.ok(!f.season.some(c => c.tag === 'halloween'), 'hidden art does not add a chip');
  assert.ok(!f.theme.some(c => c.tag === 'nsfw'));
});

test('GET /api/portfolio: season and tag are AND-ed, arts carry labels', async () => {
  const w = await (await fetch(base + '/api/portfolio?season=winter')).json();
  assert.deepStrictEqual(w.arts.map((a: any) => a.id), [3, 1]); assert.strictEqual(w.season, 'winter');
  const wf = await (await fetch(base + '/api/portfolio?season=Winter&tag=%23fox')).json();
  assert.deepStrictEqual(wf.arts.map((a: any) => a.id), [1]);
  assert.deepStrictEqual(wf.arts[0].labels, [{ ru: 'зима', en: 'winter' }, { ru: 'лиса', en: 'fox' }]);
  const none = await (await fetch(base + '/api/portfolio?season=summer&tag=cozy')).json();
  assert.strictEqual(none.total, 0);
  const all = await (await fetch(base + '/api/portfolio')).json();
  assert.strictEqual(all.total, 4); assert.ok(all.filters.season.length && all.filters.theme.length);
});

test('site paths: /gallery and /about on the site host, /portfolio/gallery on the Hub; unknown paths are not the site', async () => {
  for (const p of ['/portfolio/gallery', '/portfolio/about', '/portfolio/']) assert.match((await get(p)).type, /text\/html/, p);
  process.env.SITE_URL = 'https://www.quantyfamily.com';
  try {
    for (const p of ['/', '/gallery', '/about']) { const r = await get(p, 'www.quantyfamily.com'); assert.strictEqual(r.status, 200, p); assert.match(r.body, /id="view-gallery"/, p); }
    assert.notStrictEqual((await get('/gallery', 'www.quantyfamily.com')).status, 404);
    assert.ok(!/id="view-gallery"/.test((await get('/', 'quanty-hub-production.up.railway.app')).body));
  } finally { delete process.env.SITE_URL; }
});

test('hero art: WebP + JPEG fallback are served with image types and a cache header', async () => {
  const w = await fetch(base + '/static/kvanti-hero.webp');
  assert.strictEqual(w.status, 200); assert.strictEqual(w.headers.get('content-type'), 'image/webp'); assert.match(String(w.headers.get('cache-control')), /max-age/);
  const bytes = new Uint8Array(await w.arrayBuffer());
  assert.strictEqual(Buffer.from(bytes.slice(8, 12)).toString(), 'WEBP');
  assert.strictEqual((await fetch(base + '/static/kvanti-hero.jpg')).headers.get('content-type'), 'image/jpeg');
});

test('page: home hero, Mini App theme switch, season decor, filters, lazy loading and a fullscreen lightbox', () => {
  const html = readFileSync(new URL('../public/portfolio.html', import.meta.url), 'utf8');
  for (const s of ['id="view-home"', 'kvanti-hero.webp', 'id="themeSeg"', 'data-theme="auto"', 'data-theme="dark"', 'data-theme="light"', '/static/season.js', 'id="chipsSeason"', 'id="chipsTheme"', 'id="sentinel"', 'id="viewFs"', 'aria-modal="true"', '/static/portfolio.css'])
    assert.ok(html.includes(s), s);
  const js = readFileSync(new URL('../public/portfolio.js', import.meta.url), 'utf8') + readFileSync(new URL('../public/site-i18n.js', import.meta.url), 'utf8'); // texts live in site-i18n.js
  for (const s of ['IntersectionObserver', 'requestFullscreen', 'touchstart', 'ArrowRight', 'QTheme.write', "'&season='", 'loading="lazy"', 'prefers-reduced-motion', 'history.pushState'])
    assert.ok(js.includes(s), s);
  assert.doesNotThrow(() => new Function(js));
  const css = readFileSync(new URL('../public/portfolio.css', import.meta.url), 'utf8');
  assert.match(css, /prefers-reduced-motion:reduce/);
});

test('home redesign: typographic/gradient hero with no Kvanti artwork, scroll reveal, reduced-motion, reserved space', () => {
  const html = readFileSync(new URL('../public/portfolio.html', import.meta.url), 'utf8');
  const home = html.slice(html.indexOf('id="view-home"'), html.indexOf('id="newsCard"')); // the hero part (the chibi section comes later)
  for (const s of ['id="hero"', 'class="pf-aurora"', 'class="pf-orbit"', 'id="hello"', 'id="cta"', 'id="stats"', 'id="links"', 'id="login"'])
    assert.ok(home.includes(s), s);
  assert.ok(!/<img|<picture|kvanti-hero|quanty-sm|chibi/i.test(home), 'no character art in the home hero');
  assert.ok(!/preload[^>]*kvanti-hero/.test(html), 'no hero image preload');
  assert.ok(!/quanty-sm\.jpg/.test(html), 'the header uses a monogram, not the character avatar');
  const css = readFileSync(new URL('../public/portfolio.css', import.meta.url), 'utf8');
  for (const s of ['.pf-aurora', '.pf-orbit', '.js .rv', '.js .pf-rise', 'prefers-reduced-motion:reduce', '.theme-fade', 'min-height:42px']) assert.ok(css.includes(s), s);
  const js = readFileSync(new URL('../public/portfolio.js', import.meta.url), 'utf8');
  for (const s of ["classList.add('in')", 'theme-fade', 'countUp', 'pointermove', 'QTheme.write']) assert.ok(js.includes(s), s);
});

test('gallery: search (title, tag, RU/EN label), holiday row, chibi and femboy first', async () => {
  db.prepare(`INSERT INTO gallery_arts (id, published_id, file_id, thumb_file_id, url, sha, created_at, tags, hidden, title) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`).run(21, 9021, 'f21', 't21', 'https://t.me/quanty/21', 'sha21', Date.UTC(2026, 10, 21), JSON.stringify(['chibi', 'newyear', 'fox']), 'Снежный чиби');
  db.prepare('INSERT INTO portfolio_arts (art_id, added_at, position) VALUES (?, ?, 0)').run(21, Date.now());
  db.prepare(`INSERT INTO gallery_arts (id, published_id, file_id, thumb_file_id, url, sha, created_at, tags, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`).run(22, 9022, 'f22', 't22', 'https://t.me/quanty/22', 'sha22', Date.UTC(2026, 10, 22), JSON.stringify(['femboy', 'halloween']));
  db.prepare('INSERT INTO portfolio_arts (art_id, added_at, position) VALUES (?, ?, 0)').run(22, Date.now());
  const ids = async (qs: string) => (await (await fetch(base + '/api/portfolio?' + qs)).json()).arts.map((a: any) => a.id).sort((x: number, y: number) => x - y);
  assert.deepStrictEqual(await ids('q=' + encodeURIComponent('чиби')), [21], 'title and RU label');
  assert.deepStrictEqual(await ids('q=chibi'), [21]);
  assert.deepStrictEqual(await ids('q=' + encodeURIComponent('лис')), [1, 2, 21], 'label "лис" finds fox arts');
  assert.deepStrictEqual(await ids('q=fox&tag=chibi'), [21], 'search is AND-ed with the tag');
  assert.deepStrictEqual(await ids('q=zzzz'), []);
  const f = (await (await fetch(base + '/api/portfolio')).json()).filters;
  assert.deepStrictEqual(f.holiday.map((c: any) => c.tag), ['newyear', 'halloween']);
  assert.ok(!f.season.some((c: any) => ['newyear', 'halloween', 'valentine'].includes(c.tag)), 'holidays are not in the season row');
  assert.deepStrictEqual(f.theme.slice(0, 2).map((c: any) => c.tag), ['chibi', 'femboy']);
  assert.deepStrictEqual(f.theme[0].label, { ru: 'чиби', en: 'chibi' });
  const html = readFileSync(new URL('../public/portfolio.html', import.meta.url), 'utf8');
  for (const s of ['id="q"', 'id="rowHoliday"', 'id="chipsHoliday"']) assert.ok(html.includes(s), s);
  const js = readFileSync(new URL('../public/portfolio.js', import.meta.url), 'utf8');
  assert.ok(!/[ ,]q = ''/.test(js), 'q is the URL query object; the search text is sq');
  assert.ok(js.includes("'&q=' + encodeURIComponent(sq)"));
});

test('winter decor: toggle button, auto in winter, visitor choice saved, season.js hook', () => {
  const html = readFileSync(new URL('../public/portfolio.html', import.meta.url), 'utf8');
  assert.ok(html.includes('id="decorBtn"') && html.includes('aria-pressed'));
  const js = readFileSync(new URL('../public/portfolio.js', import.meta.url), 'utf8');
  for (const s of ['quanty-decor', 'winterTheme', 'QSeasonOverride', 'QSeason.refresh']) assert.ok(js.includes(s), s);
  const season = readFileSync(new URL('../public/season.js', import.meta.url), 'utf8');
  for (const s of ['QSeasonOverride', 'refresh:', 'NAMES']) assert.ok(season.includes(s), s);
  assert.ok(season.includes('prefers-reduced-motion') || readFileSync(new URL('../public/style.css', import.meta.url), 'utf8').includes('.season-fx{display:none}'), 'no snow with reduced motion');
});

test('chibi section: 8 transparent WebP poses served from /static, RU/EN captions, not in the hero', async () => {
  const names = ['wave', 'happy', 'cheer', 'heart', 'thumbs', 'wow', 'sleepy', 'think'];
  const html = readFileSync(new URL('../public/portfolio.html', import.meta.url), 'utf8');
  const hero = html.slice(html.indexOf('id="hero"'), html.indexOf('id="newsCard"'));
  assert.ok(!/chibi/i.test(hero), 'no chibi in the hero');
  assert.ok(html.includes('id="chibiCard"') && html.includes('id="chibiGrid"'));
  const texts = readFileSync(new URL('../public/site-i18n.js', import.meta.url), 'utf8');
  for (const n of names) {
    assert.ok(html.includes(`/static/chibi-${n}.webp`), n);
    assert.ok(texts.split(`cb_${n}:`).length === 3, `cb_${n} in RU and EN`);
    const r = await fetch(base + `/static/chibi-${n}.webp`);
    assert.strictEqual(r.status, 200); assert.strictEqual(r.headers.get('content-type'), 'image/webp');
    const b = Buffer.from(await r.arrayBuffer());
    assert.ok(b.length > 5000 && b.length < 120000, `${n} size ${b.length}`);
    assert.strictEqual(b.subarray(8, 12).toString(), 'WEBP');
  }
});

test('mascot: chibi.js/css are served and wired; hidden over the home hero; the visitor can hide it and bring it back', async () => {
  for (const f of ['chibi.js', 'chibi.css']) { const r = await fetch(base + '/static/' + f); assert.strictEqual(r.status, 200, f); }
  const html = readFileSync(new URL('../public/portfolio.html', import.meta.url), 'utf8');
  for (const s of ['/static/chibi.js', '/static/chibi.css', 'id="mascotBack"']) assert.ok(html.includes(s), s);
  const hero = html.slice(html.indexOf('id="hero"'), html.indexOf('id="newsCard"'));
  assert.ok(!/qcMascot|chibi/i.test(hero), 'the mascot is not part of the hero markup');
  const js = readFileSync(new URL('../public/chibi.js', import.meta.url), 'utf8');
  assert.doesNotThrow(() => new Function(js));
  for (const s of ["quanty-mascot", 'prefers-reduced-motion', 'setVisible', 'restore', 'sleepy', "react: function"]) assert.ok(js.includes(s), s);
  const site = readFileSync(new URL('../public/portfolio.js', import.meta.url), 'utf8');
  for (const s of ["curRoute === 'home' && heroSeen", 'QChibi.mount', "QChibi.react('theme')", 'mascotBack']) assert.ok(site.includes(s), s);
  const css = readFileSync(new URL('../public/chibi.css', import.meta.url), 'utf8');
  assert.ok(css.includes('prefers-reduced-motion:reduce') && css.includes('z-index:40'));
  const page = await (await fetch(base + '/portfolio/')).text();
  assert.match(page, /\/static\/chibi\.js\?v=[0-9a-f]{10}/, 'versioned for long caching');
});

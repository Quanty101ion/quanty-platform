import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const code = readFileSync(new URL('../public/icons.js', import.meta.url), 'utf8');
const sandbox: any = {};
new Function('module', 'g', code.replace(/\}\)\(typeof window.*$/s, '})(g);'))({ exports: {} }, sandbox);
const PX = sandbox.PX;
const read = (f: string) => readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
const EMOJI = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF\u2B50\uFE0F]/u;

test('icon set: 24x24 vector SVG (no pixel/crisp-edge rendering) with themed colour layers', () => {
  assert.ok(PX.names.length >= 40);
  for (const n of PX.names) {
    const svg = sandbox.px(n);
    assert.match(svg, /viewBox="0 0 24 24"/, n);
    assert.doesNotMatch(svg, /crispEdges|pixelated/, n);
    assert.match(svg, /<(path|circle|rect|line|polyline|polygon|ellipse) /, n);
  }
  assert.match(sandbox.px('vote'), /class="pb"/);
  assert.match(sandbox.px('heart_on'), /class="pf"/);
  assert.strictEqual(sandbox.px('nope'), '');
});

test('brand icons (X, Discord, Telegram) are solid official vector marks', () => {
  for (const n of ['x', 'discord', 'telegram']) {
    const svg = sandbox.px(n);
    assert.match(svg, /class="px brand"/, n);
    assert.match(svg, /<path class="pf" d="M[^"]{60,}"/, n);
  }
});

test('no low-res raster icons or pixelated downscaling in the UI', () => {
  const css = read('style.css');
  assert.ok(!/\.px\{[^}]*(crispEdges|pixelated)/.test(css), '.px must not force pixel rendering');
  assert.ok(!/\.avatar img\{[^}]*pixelated/.test(css), 'avatar must downscale smoothly');
  for (const f of ['app.html', 'index.html']) {
    const html = read(f);
    assert.ok(!html.includes('quanty-px-64.png'), `${f}: 64px avatar fallback is blurry on DPR 3`);
    assert.match(html, /rel="apple-touch-icon" href="\/static\/apple-touch-icon.png" sizes="180x180"/, f);
    assert.match(html, /rel="manifest" href="\/static\/manifest.webmanifest"/, f);
    assert.match(html, /href="\/static\/icon-192.png" sizes="192x192"/, f);
  }
  const png = (f: string) => { const b = readFileSync(new URL(`../public/${f}`, import.meta.url)); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
  assert.deepStrictEqual(png('apple-touch-icon.png'), [180, 180]);
  assert.deepStrictEqual(png('icon-192.png'), [192, 192]);
  assert.deepStrictEqual(png('favicon-32.png'), [32, 32]);
  assert.deepStrictEqual(png('quanty-bot.png'), [512, 512]);
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.ok(manifest.icons.some((i: any) => i.sizes === '512x512'));
  const ico = readFileSync(new URL('../public/favicon.ico', import.meta.url));
  assert.strictEqual(ico.readUInt16LE(2), 1, 'favicon.ico is a real ICO');
  assert.ok(ico.readUInt16LE(4) >= 3, 'favicon.ico carries several sizes');
});

test('every icon name used by the Mini App exists in the set', () => {
  const used = new Set<string>();
  for (const f of ['app.html', 'common.js', 'gallery.js']) for (const m of read(f).matchAll(/(?:data-px="|px\(\s*')([a-z_]+)['"]/g)) used.add(m[1]);
  for (const m of read('gallery.js').matchAll(/'(gallery|heart_on|heart|spark|share)'/g)) used.add(m[1]);
  for (const m of read('common.js').matchAll(/OPT_ICONS = \[([^\]]+)\]/g)) for (const x of m[1].matchAll(/'([a-z_]+)'/g)) used.add(x[1]);
  assert.ok(used.size >= 20);
  for (const n of used) assert.ok(PX.names.includes(n), `missing icon: ${n}`);
});

test('no emoji left in Mini App markup / UI widgets (toasts are sanitised, native Telegram buttons are plain text)', () => {
  const html = read('app.html').replace(/<script>[\s\S]*?<\/script>/g, s => s.split('\n').filter(l => !/toast\(|textContent|MainButton|SecondaryButton|text:|const text = /.test(l)).join('\n'));
  assert.ok(!EMOJI.test(html.replace(/<script[^>]*src[^>]*><\/script>/g, '')), 'app.html still has emoji');
  const common = read('common.js').split('\n').filter(l => !/toast\(|const lead|text = String\(msg\)|\{ '✅'/.test(l)).join('\n');
  assert.ok(!EMOJI.test(common), 'common.js still has emoji outside toast sanitiser: ' + (common.match(EMOJI) || [''])[0]);
});

test('dashboard headings use the shared icon set too', () => {
  const html = read('index.html');
  assert.ok(html.includes('/static/icons.js'));
  for (const m of html.matchAll(/data-px="([a-z_]+)"/g)) assert.ok(PX.names.includes(m[1]), m[1]);
});

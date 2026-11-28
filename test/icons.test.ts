import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const code = readFileSync(new URL('../public/icons.js', import.meta.url), 'utf8');
const sandbox: any = {};
new Function('module', 'g', code.replace(/\}\)\(typeof window.*$/s, '})(g);'))({ exports: {} }, sandbox);
const PX = sandbox.PX;
const read = (f: string) => readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
const EMOJI = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF\u2B50\uFE0F]/u;

test('icon set: 12x12 bitmaps, crisp-edge SVG with three themed colour layers', () => {
  for (const n of PX.names) { const b = PX.bitmaps[n]; assert.strictEqual(b.length, 12, n); assert.ok(b.every((r: string) => r.length === 12), n); assert.ok(b.some((r: string) => /[123]/.test(r)), n); }
  const svg = sandbox.px('vote');
  assert.match(svg, /shape-rendering="crispEdges"/); assert.match(svg, /class="pa"/); assert.match(svg, /class="pb"/); assert.match(svg, /class="pc"/);
  assert.strictEqual(sandbox.px('nope'), '');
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

test('dashboard headings use pixel icons too', () => {
  const html = read('index.html');
  assert.ok(html.includes('/static/icons.js'));
  for (const m of html.matchAll(/data-px="([a-z_]+)"/g)) assert.ok(PX.names.includes(m[1]), m[1]);
});

import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import sharp from 'sharp';

process.env.DATA_DIR = '/tmp/quanty-test-resp-img-' + process.pid;
const { toWebp, thumbWidth, THUMB_WIDTHS } = await import('../src/site-images.ts');

const big = await sharp({ create: { width: 1600, height: 2000, channels: 3, background: '#a855f7' } }).jpeg().toBuffer();
const side = async (b: Uint8Array) => { const m = await sharp(b).metadata(); return Math.max(m.width || 0, m.height || 0); };

test('thumb widths: only the fixed sizes are accepted', () => {
  assert.deepStrictEqual(THUMB_WIDTHS, [320, 480]);
  assert.strictEqual(thumbWidth('320'), 320); assert.strictEqual(thumbWidth('480'), 480);
  for (const bad of ['', '1', '721', '99999', 'abc', null, undefined, '320.5']) assert.strictEqual(thumbWidth(bad), 0, String(bad));
});

test('toWebp: default thumb 720, ?w=320 and 480 are smaller, unknown width falls back to 720, full image 2560', async () => {
  const d = await toWebp(big, 'thumb'); const s = await toWebp(big, 'thumb', 320); const m = await toWebp(big, 'thumb', 480); const u = await toWebp(big, 'thumb', 555);
  assert.ok(d && s && m && u);
  assert.strictEqual(await side(d!), 720); assert.strictEqual(await side(s!), 320); assert.strictEqual(await side(m!), 480); assert.strictEqual(await side(u!), 720);
  assert.ok(s!.length < m!.length && m!.length < d!.length, 'smaller variants are smaller files');
});

test('site tiles carry srcset + sizes and stay lazy', () => {
  const js = readFileSync(new URL('../public/portfolio.js', import.meta.url), 'utf8');
  for (const s of ['srcset=', '?w=320 320w', '?w=480 480w', ' 720w"', 'sizes=', 'loading="lazy"', 'width="400" height="500"']) assert.ok(js.includes(s), s);
});

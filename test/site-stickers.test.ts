import { after, test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';

process.env.DATA_DIR = '/tmp/quanty-test-stickers-' + process.pid;
process.env.ADMIN_TOKEN = ''; process.env.TELEGRAM_BOT_TOKEN = ''; process.env.DISCORD_BOT_TOKEN = ''; process.env.MONITOR_ALERTS = '0';
process.env.RATE_LIMIT_HTTP_BURST_MAX = '500'; process.env.RATE_LIMIT_IP_PER_MIN = '5000';

const { server } = await import('../src/server.ts');
const { buildZip, STICKERS, stickerFile } = await import('../src/site-stickers.ts');
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => new Promise<void>(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); }));

/** Reads the ZIP back: [{ name, data }] and checks every CRC. */
function unzip(buf: Buffer) {
  const eocd = buf.length - 22; assert.strictEqual(buf.readUInt32LE(eocd), 0x06054b50);
  const n = buf.readUInt16LE(eocd + 10); let p = buf.readUInt32LE(eocd + 16); const out: { name: string; data: Buffer }[] = [];
  for (let i = 0; i < n; i++) {
    assert.strictEqual(buf.readUInt32LE(p), 0x02014b50);
    const crc = buf.readUInt32LE(p + 16), size = buf.readUInt32LE(p + 24), nl = buf.readUInt16LE(p + 28), off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nl).toString();
    assert.strictEqual(buf.readUInt32LE(off), 0x04034b50);
    const ln = buf.readUInt16LE(off + 26), data = buf.subarray(off + 30 + ln, off + 30 + ln + size);
    assert.strictEqual(crc32(data), crc, name + ' crc');
    out.push({ name, data }); p += 46 + nl;
  }
  return out;
}

test('buildZip: stored entries read back byte for byte', () => {
  const files = [{ name: 'a.txt', data: Buffer.from('hello') }, { name: 'b.bin', data: Buffer.alloc(1000, 7) }];
  const r = unzip(buildZip(files));
  assert.deepStrictEqual(r.map(x => x.name), ['a.txt', 'b.bin']);
  assert.ok(r[0].data.equals(files[0].data) && r[1].data.equals(files[1].data));
});

test('stickers: 8 PNG files, 512 px on the long side, transparent; ZIP endpoint serves all of them', async () => {
  const sharp = (await import('sharp')).default;
  for (const n of STICKERS) {
    const r = await fetch(base + '/static/' + stickerFile(n));
    assert.strictEqual(r.status, 200, n); assert.strictEqual(r.headers.get('content-type'), 'image/png');
    const b = Buffer.from(await r.arrayBuffer()); const m = await sharp(b).metadata();
    assert.strictEqual(Math.max(m.width!, m.height!), 512, n + ' size'); assert.strictEqual(m.hasAlpha, true, n + ' alpha');
    assert.ok(b.length < 512 * 1024, n + ' fits the 512 KB sticker limit');
    const px = await sharp(b).extractChannel(3).raw().toBuffer(); assert.strictEqual(px[0], 0, n + ' corner is transparent');
  }
  const z = await fetch(base + '/api/site/stickers.zip');
  assert.strictEqual(z.status, 200); assert.strictEqual(z.headers.get('content-type'), 'application/zip');
  assert.match(String(z.headers.get('content-disposition')), /attachment; filename="Quanty-chibi-stickers\.zip"/);
  const files = unzip(Buffer.from(await z.arrayBuffer()));
  assert.deepStrictEqual(files.map(f => f.name), STICKERS.map(n => `Quanty-chibi-${n}.png`));
  for (const f of files) assert.ok(f.data.subarray(1, 4).toString() === 'PNG', f.name);
  assert.strictEqual((await fetch(base + '/api/site/stickers.zip', { method: 'HEAD' })).status, 200);
});

test('page: every pose has a download link, plus one for the ZIP', () => {
  const html = readFileSync(new URL('../public/portfolio.html', import.meta.url), 'utf8');
  for (const n of STICKERS) assert.ok(html.includes(`href="/static/chibi-${n}.png" download="Quanty-chibi-${n}.png"`), n);
  assert.ok(html.includes('href="/api/site/stickers.zip"'));
  const t = readFileSync(new URL('../public/site-i18n.js', import.meta.url), 'utf8');
  for (const k of ['dlAll', 'dlHint', 'dlPng']) assert.strictEqual(t.split(k + ':').length, 3, k);
});

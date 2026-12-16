import { test } from 'node:test';
import assert from 'node:assert';
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

// The watermark needs python3 + Pillow (the Docker image has both). Without them these tests are skipped, not faked.
const HAS_PY = spawnSync(process.env.WATERMARK_PYTHON || 'python3', ['-c', 'import PIL'], { stdio: 'ignore' }).status === 0;
const SKIP: string | false = HAS_PY ? false : 'python3 with Pillow is not installed here';
const SCRIPT = fileURLToPath(new URL('../assets/watermark/watermark.py', import.meta.url));

process.env.DATA_DIR = '/tmp/quanty-test-artarchive-' + process.pid;
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.MONITOR_ALERTS = '0';
delete process.env.ART_ARCHIVE;

const { db } = await import('../src/db.ts');
await import('../src/publish.ts');
const ar = await import('../src/art-archive.ts');
const ab = await import('../src/art-backup.ts');
const crops = await import('../src/crops.ts');
const { s3BackupConfig } = await import('../src/s3.ts');
const sharp = (await import('sharp')).default;

// a picture with a gradient, so a watermark is visible against it
async function picture(w: number, h: number, fmt: 'png' | 'jpeg' = 'png'): Promise<Uint8Array> {
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 3; raw[i] = (x * 255 / w) | 0; raw[i + 1] = 90; raw[i + 2] = (y * 255 / h) | 0; }
  const s = sharp(raw, { raw: { width: w, height: h, channels: 3 } });
  return new Uint8Array(fmt === 'png' ? await s.png().toBuffer() : await s.jpeg({ quality: 92 }).toBuffer());
}
async function pixels(b: Uint8Array) { return sharp(b).removeAlpha().raw().toBuffer({ resolveWithObject: true }); }
function regionDiff(a: { data: Buffer; info: any }, b: { data: Buffer; info: any }, x0: number, y0: number, x1: number, y1: number) {
  let d = 0; const W = a.info.width, ch = a.info.channels;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) for (let c = 0; c < 3; c++) { const i = (y * W + x) * ch + c; d += Math.abs(a.data[i] - b.data[i]); }
  return d / ((x1 - x0) * (y1 - y0) * 3);
}

test('watermark is made by the real watermark.py: the server output equals running the script on the same file', { skip: SKIP }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wm-test-'));
  for (const [name, bytes] of [['a.png', await picture(800, 1000)], ['b.jpg', await picture(600, 400, 'jpeg')]] as const) {
    const out = await ar.applyWatermark(bytes);
    writeFileSync(join(dir, name), bytes);
    execFileSync('python3', [SCRIPT, join(dir, name), '-o', join(dir, 'out')]); // the script with its own defaults
    const direct = readFileSync(join(dir, 'out', name.replace('.', '_wm.')));
    assert.ok(Buffer.from(out).equals(direct), name + ': byte for byte the same as watermark.py');
    const A = await pixels(bytes), B = await pixels(out);
    assert.deepStrictEqual([B.info.width, B.info.height], [A.info.width, A.info.height]);
    assert.strictEqual(out[0], name.endsWith('.png') ? 0x89 : 0xff, 'format kept');
  }
  // the mark sits bottom-right: 12% of the short side wide, 2.5% margin
  const src = await picture(800, 1000), A = await pixels(src), B = await pixels(await ar.applyWatermark(src));
  assert.ok(regionDiff(A, B, 800 - 20 - 96, 1000 - 20 - 116, 800 - 20, 1000 - 20) > 3, 'corner changed');
  assert.ok(regionDiff(A, B, 0, 0, 400, 500) < 0.01, 'top-left untouched');
  assert.ok(regionDiff(A, B, 0, 880, 600, 1000) < 0.01, 'bottom-left untouched');
  rmSync(dir, { recursive: true, force: true });
});

test('watermark assets and image: script + png ship with the app, Docker image installs python3 + Pillow', () => {
  assert.ok(existsSync(new URL('../assets/watermark/kvanti_watermark.png', import.meta.url)));
  const py = readFileSync(SCRIPT, 'utf8');
  for (const s of ['DEFAULT_TEXT = "Quanty_101_ion"', 'default=12.0', 'default=45.0', 'default=2.5', 'def apply_watermark']) assert.ok(py.includes(s), s);
  const docker = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
  assert.match(docker, /apt-get install[^\n]*python3/); assert.match(docker, /python3-pil/);
  assert.match(docker, /import PIL/, 'the build fails if Pillow is missing');
  assert.deepStrictEqual(ar.WATERMARK, { size: 12, opacity: 45, margin: 2.5, shadowOpacity: 35, text: 'Quanty_101_ion' });
});

test('no python: archiving reports an error, never throws, does not burn retries; publishing is not touched', async () => {
  const prev = process.env.WATERMARK_PYTHON;
  process.env.WATERMARK_PYTHON = '/nonexistent/python3'; ar._resetWatermarkCheck();
  assert.match(await ar.watermarkReady(), /python3/);
  await assert.rejects(ar.applyWatermark(await picture(100, 100)));
  const err = await ar.archiveArt(901, await picture(300, 300), 'upload');
  assert.match(err, /python3/);
  assert.strictEqual(ar.archiveRow(901)!.crop45, '');
  db.prepare('INSERT INTO gallery_arts (id, published_id, file_id, url, sha, created_at) VALUES (902, 9902, ?, ?, ?, ?)').run('f902', 'https://t.me/c/1/902', 's902', 1);
  let asked = 0; ar._setArchiveLoader(async () => { asked++; return { ok: false, status: 500, error: 'x' }; });
  assert.deepStrictEqual(await ar.archiveMissing(), { done: 0, failed: 0, left: 0 });
  assert.strictEqual(asked, 0, 'nothing downloaded, no attempt counted while the tool is missing');
  ar.archiveAfterPublish(903, await picture(100, 100)); // fire and forget, must not throw
  await new Promise(r => setTimeout(r, 100));
  ar._setArchiveLoader(null);
  db.exec('DELETE FROM gallery_arts WHERE id = 902; DELETE FROM art_archive WHERE art_id IN (901, 903)');
  if (prev === undefined) delete process.env.WATERMARK_PYTHON; else process.env.WATERMARK_PYTHON = prev;
  ar._resetWatermarkCheck();
});

test('archive: original + watermarked + 4:5 crop on the volume under DATA_DIR, recorded with sha256', { skip: SKIP }, async () => {
  const src = await picture(1200, 1200);
  assert.strictEqual(await ar.archiveArt(5, src, 'upload'), '');
  const r = ar.archiveRow(5)!;
  assert.ok(r.original.startsWith(ar.archiveRoot()) && r.original.startsWith(process.env.DATA_DIR!));
  assert.match(r.original, /arts-archive\/5\/original\.png$/); assert.match(r.watermarked, /watermarked\.png$/); assert.match(r.crop45, /crop-4x5\.jpg$/);
  assert.deepStrictEqual(new Uint8Array(readFileSync(r.original)), src, 'original kept byte for byte');
  const wm = await sharp(readFileSync(r.watermarked)).metadata(); assert.deepStrictEqual([wm.width, wm.height], [1200, 1200]);
  const cr = await sharp(readFileSync(r.crop45)).metadata(); assert.deepStrictEqual([cr.width, cr.height, cr.format], [1080, 1350, 'jpeg']);
  // the crop carries the watermark too: its corner differs from the plain crop
  const plain = await pixels(await crops.renderCrop(src, '4x5', 'smart', null)), marked = await pixels(new Uint8Array(readFileSync(r.crop45)));
  assert.ok(regionDiff(plain, marked, 1080 - 27 - 130, 1350 - 27 - 157, 1080 - 27, 1350 - 27) > 3);
  assert.strictEqual(r.source, 'upload'); assert.strictEqual(r.error, '');
  // not an image: recorded as an error, never throws
  assert.match(await ar.archiveArt(6, new Uint8Array([1, 2, 3]), 'upload'), /не картинка/);
  assert.strictEqual(ar.archiveRow(6)!.attempts, 1);
});

test('archiveMissing fills older gallery arts from Telegram, skips archived ones, retries failures a few times, ART_ARCHIVE=0 is off', { skip: SKIP }, async () => {
  db.exec('DELETE FROM art_archive');
  const add = (id: number, f: string) => db.prepare('INSERT INTO gallery_arts (id, published_id, file_id, url, sha, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, 2000 + id, f, `https://t.me/c/1/${id}`, 'sa' + id, Date.UTC(2026, 10, id));
  add(11, 'f11'); add(12, 'f12'); add(13, 'broken');
  const pic = await picture(640, 640, 'jpeg');
  const asked: string[] = [];
  ar._setArchiveLoader(async f => { asked.push(f); return f === 'broken' ? { ok: false, status: 502, error: 'telegram down' } : { ok: true, bytes: pic }; });
  const r1 = await ar.archiveMissing();
  assert.deepStrictEqual(r1, { done: 2, failed: 1, left: 0 });
  assert.strictEqual(ar.archiveRow(11)!.source, 'telegram'); assert.match(ar.archiveRow(11)!.watermarked, /watermarked\.jpg$/);
  asked.length = 0;
  await ar.archiveMissing();
  assert.deepStrictEqual(asked, ['broken'], 'archived arts are not downloaded again');
  for (let i = 0; i < 6; i++) await ar.archiveMissing();
  asked.length = 0; await ar.archiveMissing();
  assert.deepStrictEqual(asked, [], 'gives up after ARCHIVE_MAX_ATTEMPTS');
  const st = ar.archiveStatus();
  assert.strictEqual(st.archived, 2); assert.strictEqual(st.failing, 1); assert.ok(st.bytes > 0);
  process.env.ART_ARCHIVE = '0';
  db.exec('DELETE FROM art_archive WHERE art_id = 12');
  assert.deepStrictEqual(await ar.archiveMissing(), { done: 0, failed: 0, left: 0 });
  ar.archiveAfterPublish(77, pic); await new Promise(r => setTimeout(r, 50));
  assert.strictEqual(ar.archiveRow(77), undefined);
  delete process.env.ART_ARCHIVE;
  ar._setArchiveLoader(null);
  // the publish path calls the archive with the uploaded bytes
  assert.match(readFileSync(new URL('../src/publish.ts', import.meta.url), 'utf8'), /archiveAfterPublish\(galleryId, bytes\)/);
});

test('bucket backup includes the archive variants; a rewritten crop goes up again; nothing in the bucket is deleted', { skip: SKIP }, async () => {
  db.exec('DELETE FROM art_archive; DELETE FROM art_backups; DELETE FROM gallery_arts');
  const cfg = s3BackupConfig({ BACKUP_S3_ENDPOINT: 'https://storage.example', BACKUP_S3_BUCKET: 'quanty-backups', BACKUP_S3_ACCESS_KEY_ID: 'AKIAtest', BACKUP_S3_SECRET_ACCESS_KEY: 'secret', BACKUP_S3_PREFIX: 'quanty' })!;
  const store = new Map<string, Uint8Array>();
  const deleted: string[] = [];
  ab._setArtBackupDeps({
    config: () => cfg, pauseMs: 0,
    put: async (_c, key, bytes) => { store.set(key, bytes); return { ok: true }; },
    get: async (_c, key) => ({ ok: true, bytes: store.get(key) ?? null }),
    list: async (_c, prefix) => ({ ok: true, objects: [...store.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, b]) => ({ key, size: b.length })) }),
    loadTelegram: async () => ({ ok: false, status: 404, error: 'none' }),
  });
  db.prepare('INSERT INTO gallery_arts (id, published_id, file_id, url, sha, created_at, hidden) VALUES (21, 3021, ?, ?, ?, ?, 0)').run('', 'https://t.me/c/1/21', 's21', Date.UTC(2026, 11, 1));
  assert.strictEqual(await ar.archiveArt(21, await picture(900, 700), 'upload'), '');
  const r = await ab.runArtBackup({ verify: true });
  assert.ok(r.ok);
  const keys = [...store.keys()].sort();
  assert.ok(keys.includes('quanty/arts/archive-original/21.png'), keys.join());
  assert.ok(keys.includes('quanty/arts/archive-watermarked/21.png'));
  assert.ok(keys.includes('quanty/arts/archive-4x5/21.jpg'));
  const man = JSON.parse(new TextDecoder().decode(store.get('quanty/arts/manifest.json')!));
  assert.deepStrictEqual(man.arts.filter((a: any) => a.id === 21).map((a: any) => a.kind).sort(), ['archive-4x5', 'archive-original', 'archive-watermarked']);
  const s1 = ab.artBackupStatus();
  assert.strictEqual(s1.verified, 3); assert.strictEqual(s1.archive!.archived, 1);
  // nothing new: nothing uploaded again
  const r2 = await ab.runArtBackup({ verify: true }); assert.ok(r2.ok && r2.uploaded === 0);
  // a new focus rebuilds the 4:5 crop: only that file goes up again, same key, the rest stays
  const oldCrop = store.get('quanty/arts/archive-4x5/21.jpg')!;
  crops.setFocus(21, { x0: 0, y0: 0, x1: 0.2, y1: 0.2 });
  assert.strictEqual(await ar.refreshArchiveCrop(21), '');
  const r3 = await ab.runArtBackup({ verify: true });
  assert.ok(r3.ok); assert.strictEqual(r3.uploaded, 1);
  assert.notDeepStrictEqual(store.get('quanty/arts/archive-4x5/21.jpg'), oldCrop);
  assert.strictEqual(deleted.length, 0);
  assert.ok(store.has('quanty/arts/archive-original/21.png') && store.has('quanty/arts/archive-watermarked/21.png'));
  ab._setArtBackupDeps(null);
});

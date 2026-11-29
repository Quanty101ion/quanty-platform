import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'quanty-thumbs-'));
delete process.env.TELEGRAM_BOT_TOKEN;
const g = await import('../src/gallery.ts');
await import('../src/publish.ts'); // creates published_arts like the server does before migrate()
const { db } = await import('../src/db.ts');
const { migrate } = await import('../src/migrate.ts');

test('pickPhotoSizes: largest for the viewer, >= 640 px for the grid, never the 90 px size', () => {
  const tg = [
    { file_id: 's', width: 61, height: 90 }, { file_id: 'm', width: 219, height: 320 },
    { file_id: 'x', width: 548, height: 800 }, { file_id: 'y', width: 876, height: 1280 },
  ];
  assert.deepStrictEqual(g.pickPhotoSizes(tg), { fileId: 'y', thumbFileId: 'x', thumbPx: 800 });
  // Small source: no size reaches 640 px, the thumb is the largest one.
  assert.deepStrictEqual(g.pickPhotoSizes(tg.slice(0, 2)), { fileId: 'm', thumbFileId: 'm', thumbPx: 320 });
  // Order is not trusted.
  assert.deepStrictEqual(g.pickPhotoSizes([tg[3], tg[0], tg[2]]), { fileId: 'y', thumbFileId: 'x', thumbPx: 800 });
  // No dimensions: the last (largest) entry for both.
  assert.deepStrictEqual(g.pickPhotoSizes([{ file_id: 'a' }, { file_id: 'b' }]), { fileId: 'b', thumbFileId: 'b', thumbPx: 0 });
  assert.deepStrictEqual(g.pickPhotoSizes(undefined), { fileId: '', thumbFileId: '', thumbPx: 0 });
  assert.deepStrictEqual(g.pickPhotoSizes([{ file_id: '' }, null]), { fileId: '', thumbFileId: '', thumbPx: 0 });
});

test('migration 23 drops the old ~90 px thumbnails (thumb_px = 0) and keeps sized ones', () => {
  const old = g.recordGalleryArt({ publishedId: 70001, fileId: 'BIG-1', thumbFileId: 'TINY-1', url: 'https://t.me/c/1/1', sha: 'th-1', createdAt: 1, authorKey: '' });
  const sized = g.recordGalleryArt({ publishedId: 70002, fileId: 'BIG-2', thumbFileId: 'MID-2', thumbPx: 800, url: 'https://t.me/c/1/2', sha: 'th-2', createdAt: 2, authorKey: '' });
  // Re-run v23 as on a production database that still has the old rows.
  db.prepare('DELETE FROM schema_migrations WHERE version = 23').run();
  migrate();
  const row = (id: number) => db.prepare('SELECT file_id, thumb_file_id, thumb_px FROM gallery_arts WHERE id = ?').get(id) as any;
  assert.deepStrictEqual({ ...row(old) }, { file_id: 'BIG-1', thumb_file_id: '', thumb_px: 0 }, '/thumb falls back to the largest size');
  assert.deepStrictEqual({ ...row(sized) }, { file_id: 'BIG-2', thumb_file_id: 'MID-2', thumb_px: 800 });
  const v = db.prepare('SELECT name FROM schema_migrations WHERE version = 23').get() as any;
  assert.equal(v.name, 'gallery_sharp_thumbs');
});

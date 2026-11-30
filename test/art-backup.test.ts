import { test } from 'node:test';
import assert from 'node:assert';
import { createHash } from 'node:crypto';

process.env.DATA_DIR = '/tmp/quanty-test-artbackup-' + process.pid;
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.MONITOR_ALERTS = '0';

const { db } = await import('../src/db.ts');
await import('../src/publish.ts'); // creates published_arts + gallery tables via migrate()
const ab = await import('../src/art-backup.ts');
const { s3BackupConfig } = await import('../src/s3.ts');

const cfg = s3BackupConfig({
  BACKUP_S3_ENDPOINT: 'https://storage.example', BACKUP_S3_BUCKET: 'quanty-backups',
  BACKUP_S3_ACCESS_KEY_ID: 'AKIAtest', BACKUP_S3_SECRET_ACCESS_KEY: 'secret', BACKUP_S3_PREFIX: 'quanty',
})!;

const jpeg = (n: number) => { const b = new Uint8Array(64); b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[10] = n; return b; };
const png = (n: number) => { const b = new Uint8Array(64); b.set([0x89, 0x50, 0x4e, 0x47]); b[20] = n; return b; };

function addGallery(id: number, fileId: string) {
  db.prepare(`INSERT INTO gallery_arts (id, published_id, file_id, url, sha, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(id, 1000 + id, fileId, `https://t.me/c/1/${id}`, 'sha' + id, Date.UTC(2026, 10, id));
}
function addInbox(bytes: Uint8Array, status = 'pending') {
  return Number(db.prepare(`INSERT INTO art_inbox (created_at, sha, mime, ext, bytes, status) VALUES (?, ?, 'image/png', 'png', ?, ?)`)
    .run(Date.now(), createHash('sha256').update(bytes).digest('hex'), bytes, status).lastInsertRowid);
}

function fakeBucket(opts: { corrupt?: Set<string> } = {}) {
  const store = new Map<string, Uint8Array>();
  return {
    store,
    deps: {
      config: () => cfg,
      put: async (_c: any, key: string, bytes: Uint8Array) => { store.set(key, opts.corrupt?.has(key) ? new Uint8Array([1, 2, 3]) : bytes); return { ok: true as const }; },
      get: async (_c: any, key: string) => ({ ok: true as const, bytes: store.get(key) ?? null }),
      list: async (_c: any, prefix: string) => ({ ok: true as const, objects: [...store.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, b]) => ({ key, size: b.length })) }),
      loadTelegram: async (fileId: string) => fileId === 'broken'
        ? { ok: false as const, status: 502, error: 'Не удалось скачать файл' }
        : { ok: true as const, bytes: jpeg(Number(fileId.replace(/\D/g, '')) || 0), mime: 'image/jpeg' },
      now: () => Date.UTC(2026, 10, 30, 12),
      pauseMs: 0,
    },
  };
}

test('not configured: a clear 503, nothing written', async () => {
  ab._setArtBackupDeps({ config: () => null });
  const r = await ab.runArtBackup();
  assert.strictEqual(r.ok, false);
  if (!r.ok) assert.strictEqual(r.status, 503);
  assert.strictEqual(ab.artBackupStatus().configured, false);
});

test('uploads gallery and inbox arts, reads each back, writes a manifest; second run is a no-op', async () => {
  addGallery(1, 'f1'); addGallery(2, 'f2');
  const inboxId = addInbox(png(7));
  addInbox(png(8), 'rejected'); // not an art in the Hub any more
  const b = fakeBucket();
  ab._setArtBackupDeps(b.deps);
  const r = await ab.runArtBackup({ verify: true });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.strictEqual(r.total, 3);
  assert.strictEqual(r.uploaded, 3);
  assert.strictEqual(r.failed, 0);
  assert.ok(b.store.has('quanty/arts/gallery/1.jpg'));
  assert.ok(b.store.has('quanty/arts/gallery/2.jpg'));
  assert.ok(b.store.has(`quanty/arts/inbox/${inboxId}.png`));
  const man = JSON.parse(Buffer.from(b.store.get('quanty/arts/manifest.json')!).toString('utf8'));
  assert.strictEqual(man.arts.length, 3);
  assert.ok(man.arts.every((a: any) => a.key && a.sha256));
  const st = ab.artBackupStatus();
  assert.deepStrictEqual([st.total, st.verified, st.pending, st.failing], [3, 3, 0, 0]);
  const again = await ab.runArtBackup();
  assert.ok(again.ok && again.uploaded === 0);
});

test('a corrupted copy is not counted; a missing object is re-uploaded after verify', async () => {
  addGallery(3, 'f3');
  const b = fakeBucket({ corrupt: new Set(['quanty/arts/gallery/3.jpg']) });
  // keep earlier objects in the fake bucket
  ab._setArtBackupDeps(b.deps);
  const r = await ab.runArtBackup({ verify: true });
  assert.ok(r.ok);
  if (!r.ok) return;
  // The new fake bucket is empty: verify drops the 3 earlier records, they and art 3 are uploaded again.
  assert.strictEqual(r.verified?.missing, 3);
  assert.strictEqual(r.failed, 1);
  assert.match(r.errors[0].error, /sha256/);
  const st = ab.artBackupStatus();
  assert.strictEqual(st.failing, 1);
  assert.strictEqual(st.verified, 3);
});

test('a Telegram download error is recorded and retried next run', async () => {
  addGallery(4, 'broken');
  const b = fakeBucket();
  ab._setArtBackupDeps(b.deps);
  const r = await ab.runArtBackup({ verify: false });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.ok(r.errors.some(e => e.id === 4 && /скачать/.test(e.error)));
  db.prepare(`UPDATE gallery_arts SET file_id = 'f4' WHERE id = 4`).run();
  const r2 = await ab.runArtBackup({ verify: false });
  assert.ok(r2.ok && r2.errors.every(e => e.id !== 4));
  assert.ok(b.store.has('quanty/arts/gallery/4.jpg'));
  ab._setArtBackupDeps(null);
});

test('ART_BACKUP=0 turns the automatic run off', () => {
  assert.strictEqual(ab.autoEnabled({}), true);
  assert.strictEqual(ab.autoEnabled({ ART_BACKUP: '0' }), false);
  assert.strictEqual(ab.autoEnabled({ ART_BACKUP: '1' }), true);
});

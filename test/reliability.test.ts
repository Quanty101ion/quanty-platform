import { test } from 'node:test';
import assert from 'node:assert';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const DIR = '/tmp/quanty-test-reliab-' + process.pid;
process.env.DATA_DIR = DIR;
process.env.BACKUP_DIR = join(DIR, 'backups');
process.env.TELEGRAM_BOT_TOKEN = '';
for (const k of ['BACKUP_S3_ENDPOINT', 'BACKUP_S3_BUCKET', 'BACKUP_S3_ACCESS_KEY_ID', 'BACKUP_S3_SECRET_ACCESS_KEY']) delete process.env[k];

const rel = await import('../src/reliability.ts');
const perf = await import('../src/perf.ts');
const mon = await import('../src/monitor.ts');
const { db } = await import('../src/db.ts');
const { backupConfig, snapshotDatabase, backupFileName } = await import('../src/backup.ts');

test('off-box config: missing variable names only (never values), alert at most once a day, cleared when set', () => {
  db.exec("DELETE FROM kv WHERE k = 'backup.cfg_alert_at'");
  assert.deepStrictEqual(rel.offboxMissing({}), [...rel.S3_VARS]);
  assert.deepStrictEqual(rel.offboxMissing({ BACKUP_S3_ENDPOINT: 'https://s3.example.com', BACKUP_S3_BUCKET: 'b' }), ['BACKUP_S3_ACCESS_KEY_ID', 'BACKUP_S3_SECRET_ACCESS_KEY']);
  assert.deepStrictEqual(rel.offboxMissing({ BACKUP_S3_ENDPOINT: 'https://s3.example.com', BACKUP_S3_BUCKET: 'quanty-backups', BACKUP_S3_ACCESS_KEY_ID: 'AK', BACKUP_S3_SECRET_ACCESS_KEY: 'sekret-value' }), []);
  if (!backupConfig().enabled) return; // backups disabled in this env: nothing to alert
  const t = rel.offboxConfigAlert(1_000_000_000_000);
  assert.ok(t && /BACKUP_S3_BUCKET/.test(t) && /S3 backup not configured/.test(t));
  assert.strictEqual(rel.offboxConfigAlert(1_000_000_000_000 + 3_600_000), null);
  assert.ok(rel.offboxConfigAlert(1_000_000_000_000 + 25 * 3_600_000));
});

test('restore drill: no snapshot fails, a real snapshot passes, a broken file fails; result kept for metrics', () => {
  const dir = join(DIR, 'drill');
  rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  assert.strictEqual(rel.restoreDrill(1, dir).ok, false);
  const name = backupFileName(Date.now());
  snapshotDatabase(db, join(dir, name));
  const ok = rel.restoreDrill(2, dir);
  assert.ok(ok.ok, String(ok.error)); assert.strictEqual(ok.name, name); assert.ok(ok.tables > 3);
  assert.strictEqual(rel.lastDrill()!.at, 2);
  writeFileSync(join(dir, backupFileName(Date.now() + 86_400_000)), 'not a database at all');
  const bad = rel.restoreDrill(3, dir);
  assert.strictEqual(bad.ok, false); assert.ok(bad.error);
});

test('perf: route keys hide ids, percentiles, slow count, alert only with enough slow traffic; micro cache TTL + invalidation', () => {
  perf._resetPerf();
  assert.strictEqual(perf.routeKey('GET', '/api/gallery/123/image'), 'GET /api/gallery/:id/image');
  assert.strictEqual(perf.routeKey('GET', '/static/app.js'), 'GET /static/*');
  const now = 10_000_000;
  for (let i = 0; i < 30; i++) perf.recordRequest('GET', '/api/gallery', i < 29 ? 20 : 3000, 200, now - i * 1000);
  const s = perf.perfStats(now);
  assert.strictEqual(s.total, 30); assert.strictEqual(s.routes[0].slow, 1); assert.strictEqual(s.p50, 20);
  assert.strictEqual(perf.perfAlert(now), null); // p95 below the threshold
  for (let i = 0; i < 30; i++) perf.recordRequest('GET', '/api/top', 2500, 200, now - i * 1000);
  assert.match(String(perf.perfAlert(now)), /p95/);
  assert.strictEqual(perf.perfStats(now + 60 * 60_000).total, 0); // window passed
  perf.cachePut('/api/gallery?page=1', { status: 200, body: { a: 1 } }, now);
  assert.deepStrictEqual(perf.cacheGet('/api/gallery?page=1', now + 1000)!.body, { a: 1 });
  assert.strictEqual(perf.cacheGet('/api/gallery?page=1', now + 16_000), null);
  perf.cachePut('/api/gallery?page=1', { status: 200, body: 1 }, now);
  perf.cacheInvalidate('/api/gallery');
  assert.strictEqual(perf.cacheGet('/api/gallery?page=1', now), null);
});

test('metrics expose perf, S3 status (names only) and the drill; no secret values', () => {
  process.env.BACKUP_S3_SECRET_ACCESS_KEY = 'super-secret-value';
  const m: any = mon.metrics();
  assert.ok('perf' in m && Array.isArray(m.perf.routes));
  assert.strictEqual(m.backup.offboxConfigured, false);
  assert.ok(m.backup.offboxMissing.includes('BACKUP_S3_BUCKET'));
  assert.ok(!JSON.stringify(m).includes('super-secret-value'));
  delete process.env.BACKUP_S3_SECRET_ACCESS_KEY;
});

test('watchTick: a backup-config alert also goes to the admins chat sender', async () => {
  if (!backupConfig().enabled) return;
  db.exec("DELETE FROM kv WHERE k = 'backup.cfg_alert_at' OR k = 'monitor.alerts'");
  const owner: string[] = [], admin: string[] = [];
  mon._setAlertSender(async (t: string) => { owner.push(t); return { ok: true }; });
  mon._setAdminChatAlert(async (t: string) => { admin.push(t); });
  process.env.MONITOR_ALERTS = '1';
  await mon.watchTick(Date.now());
  assert.ok(admin.some(t => /BACKUP_S3/.test(t)));
  mon._setAlertSender(null); mon._setAdminChatAlert(null);
});

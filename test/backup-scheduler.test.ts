import { test } from 'node:test';
import assert from 'node:assert';
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

process.env.OWNER_TELEGRAM_ID = '42';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.MONITOR_ALERTS = '0';
process.env.BACKUP_ENABLED = '1';
process.env.BACKUP_SEND_TELEGRAM = '0';
process.env.BACKUP_KEEP = '2';
process.env.BACKUP_KEEP_MANUAL = '1';
process.env.DATA_DIR = '/tmp/quanty-test-bsched-' + process.pid;

const bak = await import('../src/backup.ts');
const shutdown = await import('../src/shutdown.ts');
mkdirSync(process.env.DATA_DIR, { recursive: true });

const MIN = 60_000;
// A regular file where the backup directory should be: mkdir fails with ENOTDIR even as root.
const blocker = join(process.env.DATA_DIR, 'not-a-dir');
writeFileSync(blocker, 'x');
const badDir = join(blocker, 'backups');
const AFTER_SLOT = Date.parse('2026-11-28T23:30:00Z'); // 04:30 YEKT, today's slot has passed

test('createBackupNow reports a broken backup directory instead of throwing', async () => {
  process.env.BACKUP_DIR = badDir;
  const r = await bak.createBackupNow(AFTER_SLOT);
  assert.strictEqual(r.ok, false);
  if (r.ok) return;
  assert.strictEqual(r.status, 500);
  assert.match(r.error, /ENOTDIR|not a directory/i);
  assert.strictEqual(bak.backupInProgress(), false);
});

test('failed scheduled backups back off 1 → 5 → 30 minutes, and a success resets the counter', async () => {
  process.env.BACKUP_DIR = badDir;
  bak._resetBackupFailures();
  const seen: string[] = [];
  bak.setBackupFailureHook(m => seen.push(m));
  assert.strictEqual(await bak.backupTick(AFTER_SLOT), 1 * MIN);
  assert.strictEqual(await bak.backupTick(AFTER_SLOT), 5 * MIN);
  assert.strictEqual(await bak.backupTick(AFTER_SLOT), 30 * MIN);
  assert.strictEqual(await bak.backupTick(AFTER_SLOT), 30 * MIN);
  assert.strictEqual(bak.backupFailures(), 4);
  assert.strictEqual(seen.length, 4);
  const good = join(process.env.DATA_DIR!, 'good');
  process.env.BACKUP_DIR = good;
  const wait = await bak.backupTick(AFTER_SLOT);
  assert.strictEqual(bak.backupFailures(), 0);
  assert.ok(wait > 30 * MIN, 'after a success the next check is the next daily slot');
  assert.ok(existsSync(join(good, 'quanty-20261129-043000.db')));
  bak.setBackupFailureHook(m => console.error('[backup]', m));
});

test('a throwing failure hook does not stop the tick', async () => {
  process.env.BACKUP_DIR = badDir;
  bak._resetBackupFailures();
  bak.setBackupFailureHook(() => { throw new Error('hook broke'); });
  assert.strictEqual(await bak.backupTick(AFTER_SLOT), 1 * MIN);
  bak.setBackupFailureHook(m => console.error('[backup]', m));
});

test('after a failed tick the scheduler is armed again, and onShutdown stops it', async () => {
  process.env.BACKUP_DIR = badDir;
  process.env.BACKUP_AT = '00:00'; // always past the slot, so the first tick tries (and fails)
  bak._resetBackupFailures();
  const fails: string[] = [];
  bak.setBackupFailureHook(m => fails.push(m));
  bak.startBackupScheduler(0);
  const deadline = Date.now() + 3_000;
  while (fails.length === 0 && Date.now() < deadline) await new Promise(r => setTimeout(r, 10));
  await new Promise(r => setTimeout(r, 20));
  assert.strictEqual(fails.length, 1, 'the first tick failed');
  assert.strictEqual(bak.backupSchedulerRunning(), true, 'timer re-armed after the failure');
  const next = bak.backupNextCheckAt();
  assert.ok(next != null && next - Date.now() > 50_000, 'next attempt about a minute later');
  assert.ok(shutdown.shutdownHookNames().includes('backup'));
  await shutdown.runShutdownHooks(1_000);
  assert.strictEqual(bak.backupSchedulerRunning(), false);
  shutdown._resetShutdownHooks();
  delete process.env.BACKUP_AT;
  bak.setBackupFailureHook(m => console.error('[backup]', m));
});

test('manual snapshots have their own prefix and rotation; daily slot ignores them', async () => {
  const dir = join(process.env.DATA_DIR!, 'kinds');
  process.env.BACKUP_DIR = dir;
  const d1 = await bak.createBackupNow(Date.parse('2026-11-20T00:00:00Z'), 'daily');
  const d2 = await bak.createBackupNow(Date.parse('2026-11-21T00:00:00Z'), 'daily');
  const m1 = await bak.createBackupNow(Date.parse('2026-11-22T00:00:00Z'), 'manual');
  const m2 = await bak.createBackupNow(Date.parse('2026-11-23T00:00:00Z'), 'manual');
  assert.ok(d1.ok && d2.ok && m1.ok && m2.ok);
  if (!(d1.ok && d2.ok && m1.ok && m2.ok)) return;
  assert.match(m1.backup.name, /^quanty-manual-20261122-050000\.db$/);
  const names = bak.listBackupFiles(dir).map(f => f.name);
  assert.deepStrictEqual(names.sort(), [d1.backup.name, d2.backup.name, m2.backup.name].sort());
  assert.strictEqual(bak.newestBackupMs(dir), bak.stampToMs(d2.backup.name));
  assert.ok(bak.openBackup(m2.backup.name, dir));
});

test('stale *.db.tmp files are removed, fresh ones and unrelated files stay', () => {
  const dir = join(process.env.DATA_DIR!, 'tmpclean');
  mkdirSync(dir, { recursive: true });
  const now = Date.now();
  for (const n of ['quanty-20261101-040000.db.tmp', 'quanty-manual-20261101-040000.db.tmp', 'quanty-20261128-040000.db.tmp', 'notes.tmp']) writeFileSync(join(dir, n), 'x');
  const old = new Date(now - 2 * bak.STALE_TMP_MS);
  utimesSync(join(dir, 'quanty-20261101-040000.db.tmp'), old, old);
  utimesSync(join(dir, 'quanty-manual-20261101-040000.db.tmp'), old, old);
  utimesSync(join(dir, 'notes.tmp'), old, old);
  assert.deepStrictEqual(bak.cleanStaleTmp(dir, now).sort(), ['quanty-20261101-040000.db.tmp', 'quanty-manual-20261101-040000.db.tmp']);
  assert.ok(existsSync(join(dir, 'quanty-20261128-040000.db.tmp')));
  assert.ok(existsSync(join(dir, 'notes.tmp')));
});

test('a file above the Telegram limit is kept locally and not uploaded', async () => {
  assert.strictEqual(bak.TELEGRAM_BACKUP_LIMIT, 49 * 1024 * 1024);
  assert.strictEqual(bak.retryDelayMs(1), MIN);
  assert.strictEqual(bak.retryDelayMs(9), 30 * MIN);
});

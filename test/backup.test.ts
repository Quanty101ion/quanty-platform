import { test } from 'node:test';
import assert from 'node:assert';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.TELEGRAM_BOT_TOKEN = '123:TEST';
process.env.MONITOR_ALERTS = '0';
process.env.BACKUP_ENABLED = '0';
process.env.BACKUP_SEND_TELEGRAM = '0';
process.env.BACKUP_KEEP = '7';
process.env.DATA_DIR = '/tmp/quanty-test-backup-' + process.pid;

const bak = await import('../src/backup.ts');
const { db } = await import('../src/db.ts');

const T = Date.parse('2026-11-28T12:00:00Z'); // 17:00 Asia/Yekaterinburg

function useDir(name: string) {
  const dir = join(process.env.DATA_DIR!, name);
  mkdirSync(dir, { recursive: true });
  process.env.BACKUP_DIR = dir;
  return dir;
}

test('BACKUP_AT is Yekaterinburg, send flag defaults off, bad values fall back', () => {
  const c = bak.backupConfig({ DATA_DIR: '/tmp/x' });
  assert.strictEqual(c.hour, 4);
  assert.strictEqual(c.minute, 0);
  assert.strictEqual(c.keep, 7);
  assert.strictEqual(c.sendTelegram, false);
  assert.strictEqual(c.enabled, true);
  assert.strictEqual(c.dir, join('/tmp/x', 'backups'));
  const custom = bak.backupConfig({ BACKUP_AT: '21:05', BACKUP_KEEP: '3', BACKUP_SEND_TELEGRAM: 'yes', BACKUP_ENABLED: 'off', BACKUP_DIR: '/var/b' });
  assert.strictEqual(custom.hour, 21);
  assert.strictEqual(custom.minute, 5);
  assert.strictEqual(custom.keep, 3);
  assert.strictEqual(custom.sendTelegram, true);
  assert.strictEqual(custom.enabled, false);
  assert.strictEqual(custom.dir, '/var/b');
  const bad = bak.backupConfig({ BACKUP_AT: '25:99', BACKUP_KEEP: '0' });
  assert.strictEqual(bad.hour, 4);
  assert.strictEqual(bad.minute, 0);
  assert.strictEqual(bad.keep, 7);
});

test('schedule math uses UTC+5 and catches up only after the daily slot', () => {
  assert.strictEqual(bak.backupFileName(T), 'quanty-20261128-170000.db');
  assert.strictEqual(bak.stampToMs('quanty-20261128-170000.db'), T);
  assert.strictEqual(bak.stampIso(T), '2026-11-28T17:00:00+05:00');
  assert.strictEqual(bak.nextRunAt(T, 4, 0), Date.parse('2026-11-29T04:00:00+05:00'));
  const morning = Date.parse('2026-11-28T22:30:00Z'); // 03:30 YEKT on the 29th
  assert.strictEqual(bak.backupDue(morning, 4, 0, null), false);
  const plan = bak.planBackup(morning, 4, 0, null);
  assert.strictEqual(plan.run, false);
  assert.strictEqual(morning + plan.waitMs, Date.parse('2026-11-28T23:00:00Z'));
  const after = Date.parse('2026-11-28T23:30:00Z'); // 04:30 YEKT
  const slot = Date.parse('2026-11-28T23:00:00Z');
  assert.strictEqual(bak.backupDue(after, 4, 0, null), true);
  assert.strictEqual(bak.backupDue(after, 4, 0, slot), false);
  assert.strictEqual(bak.backupDue(after, 4, 0, slot - 1000), true);
  const late = Date.parse('2026-11-30T23:30:00Z'); // 04:30 YEKT on Dec 1
  assert.strictEqual(bak.backupDue(late, 4, 0, null), true);
  assert.strictEqual(bak.nextRunAt(late, 4, 0), Date.parse('2026-12-02T04:00:00+05:00'));
});

test('VACUUM INTO snapshot contains only committed rows and passes integrity_check', async () => {
  db.prepare(`INSERT INTO kv (k, v) VALUES ('bak-a', 'v1')`).run();
  const dir = useDir('snap');
  process.env.BACKUP_SEND_TELEGRAM = '0';
  const when = Date.parse('2026-11-28T23:00:00Z');
  const r = await bak.createBackupNow(when);
  assert.strictEqual(r.ok, true);
  if (!r.ok) return;
  assert.strictEqual(r.backup.name, 'quanty-20261129-040000.db');
  assert.strictEqual(r.telegram, 'skipped');
  assert.strictEqual(r.offbox, 'skipped');
  assert.ok(r.backup.bytes > 0);
  db.prepare(`INSERT INTO kv (k, v) VALUES ('bak-b', 'v2')`).run();
  const copy = new DatabaseSync(join(dir, r.backup.name), { readOnly: true });
  try {
    assert.strictEqual((copy.prepare(`SELECT v FROM kv WHERE k = 'bak-a'`).get() as any).v, 'v1');
    assert.strictEqual(copy.prepare(`SELECT v FROM kv WHERE k = 'bak-b'`).get(), undefined);
    assert.strictEqual((copy.prepare('PRAGMA integrity_check').get() as any).integrity_check, 'ok');
  } finally { copy.close(); }
  assert.strictEqual(existsSync(join(dir, r.backup.name + '.tmp')), false);
});

test('a snapshot is refused while a transaction is open, so uncommitted rows are not copied', () => {
  const dest = join(useDir('tx'), 'quanty-20261128-180000.db');
  db.exec('BEGIN');
  try {
    db.prepare(`INSERT INTO kv (k, v) VALUES ('bak-open', 'nope')`).run();
    assert.throws(() => bak.snapshotDatabase(db, dest), /transaction/);
    assert.strictEqual(existsSync(dest), false);
  } finally { db.exec('ROLLBACK'); }
  bak.snapshotDatabase(db, dest);
  const copy = new DatabaseSync(dest, { readOnly: true });
  try { assert.strictEqual(copy.prepare(`SELECT v FROM kv WHERE k = 'bak-open'`).get(), undefined); }
  finally { copy.close(); }
});

test('rotation keeps the newest N matching files and the just-written name', () => {
  const dir = useDir('rot');
  for (const name of ['quanty-20261126-040000.db', 'quanty-20261127-040000.db', 'quanty-20261128-040000.db', 'notes.txt', 'quanty-20261128-040000.db.tmp']) {
    writeFileSync(join(dir, name), name.endsWith('.txt') ? 'x' : 'SQLite format 3\0');
  }
  assert.deepStrictEqual(bak.rotateBackups(dir, 2), ['quanty-20261126-040000.db']);
  assert.strictEqual(existsSync(join(dir, 'quanty-20261128-040000.db')), true);
  assert.strictEqual(existsSync(join(dir, 'quanty-20261127-040000.db')), true);
  assert.strictEqual(existsSync(join(dir, 'notes.txt')), true);
  assert.strictEqual(existsSync(join(dir, 'quanty-20261128-040000.db.tmp')), true);
  writeFileSync(join(dir, 'quanty-20261126-040000.db'), 'SQLite format 3\0');
  assert.deepStrictEqual(bak.rotateBackups(dir, 1, 'quanty-20261126-040000.db'), ['quanty-20261128-040000.db', 'quanty-20261127-040000.db']);
  assert.strictEqual(existsSync(join(dir, 'quanty-20261126-040000.db')), true);
  assert.strictEqual(bak.openBackup('../quanty.db', dir), null);
  assert.strictEqual(bak.openBackup('notes.txt', dir), null);
  assert.strictEqual(bak.openBackup('quanty-20261126-040000.db', dir)?.name, 'quanty-20261126-040000.db');
});

test('Telegram delivery follows BACKUP_SEND_TELEGRAM and reports a failed send', async () => {
  const dir = useDir('tg');
  process.env.BACKUP_KEEP = '5';
  let calls = 0;
  bak._setBackupSender(async () => { calls++; return { ok: true }; });
  process.env.BACKUP_SEND_TELEGRAM = '0';
  const off = await bak.createBackupNow(Date.parse('2026-11-01T00:00:00Z'));
  assert.strictEqual(off.ok && off.telegram, 'skipped');
  assert.strictEqual(calls, 0);

  const got: { chatId: number; filename: string; caption: string; bytes: number }[] = [];
  bak._setBackupSender(async (chatId, filename, bytes, caption) => {
    got.push({ chatId, filename, caption, bytes: bytes.length });
    return { ok: true };
  });
  process.env.BACKUP_SEND_TELEGRAM = '1';
  const on = await bak.createBackupNow(Date.parse('2026-11-02T00:00:00Z'));
  assert.strictEqual(on.ok, true);
  if (!on.ok) return;
  assert.strictEqual(on.telegram, 'sent');
  assert.strictEqual(got.length, 1);
  assert.strictEqual(got[0].chatId, 6346641244);
  assert.strictEqual(got[0].filename, on.backup.name);
  assert.match(got[0].caption, /Бэкап Quanty/);
  assert.ok(got[0].bytes > 0);
  assert.doesNotMatch(got[0].caption, /TEST|TOKEN|ADMIN/);

  const fails: string[] = [];
  bak.setBackupFailureHook(m => fails.push(m));
  bak._setBackupSender(async () => ({ ok: false, description: 'Forbidden' }));
  const bad = await bak.createBackupNow(Date.parse('2026-11-03T00:00:00Z'));
  assert.strictEqual(bad.ok && bad.telegram, 'failed');
  assert.match(fails[0], /Forbidden/);
  bak._setBackupSender(null);
  bak.setBackupFailureHook(m => console.error('[backup]', m));
  process.env.BACKUP_SEND_TELEGRAM = '0';
});

test('a second backup waits while the first is still sending', async () => {
  useDir('lock');
  process.env.BACKUP_SEND_TELEGRAM = '1';
  let release: (v: { ok: boolean }) => void = () => {};
  bak._setBackupSender(() => new Promise(res => { release = res; }));
  const first = bak.createBackupNow(Date.parse('2026-11-04T00:00:00Z'));
  const second = await bak.createBackupNow(Date.parse('2026-11-05T00:00:00Z'));
  assert.strictEqual(second.ok, false);
  if (second.ok) return;
  assert.strictEqual(second.status, 409);
  release({ ok: true });
  const done = await first;
  assert.strictEqual(done.ok, true);
  bak._setBackupSender(null);
  process.env.BACKUP_SEND_TELEGRAM = '0';
});

test('off-box copy is skipped until S3 is configured, then uploads the snapshot without failing the local backup', async () => {
  useDir('offbox');
  process.env.BACKUP_SEND_TELEGRAM = '0';
  const plain = await bak.createBackupNow(Date.parse('2026-11-06T00:00:00Z'));
  assert.strictEqual(plain.ok && plain.offbox, 'skipped');
  const seen: string[] = [];
  process.env.BACKUP_S3_ENDPOINT = 'https://storage.example';
  process.env.BACKUP_S3_BUCKET = 'quanty-backups';
  process.env.BACKUP_S3_ACCESS_KEY_ID = 'AKIAtest';
  process.env.BACKUP_S3_SECRET_ACCESS_KEY = 'secret-test-value';
  process.env.BACKUP_S3_PREFIX = 'quanty';
  try {
    bak._setOffboxUploader(async name => { seen.push(name); return 'sent'; });
    const sent = await bak.createBackupNow(Date.parse('2026-11-07T00:00:00Z'));
    assert.strictEqual(sent.ok && sent.offbox, 'sent');
    assert.match(seen[0] || '', /^quanty-/);
    bak._setOffboxUploader(async () => 'failed');
    const failed = await bak.createBackupNow(Date.parse('2026-11-08T00:00:00Z'));
    assert.strictEqual(failed.ok, true);
    assert.strictEqual(failed.ok && failed.offbox, 'failed');
  } finally {
    delete process.env.BACKUP_S3_ENDPOINT;
    delete process.env.BACKUP_S3_BUCKET;
    delete process.env.BACKUP_S3_ACCESS_KEY_ID;
    delete process.env.BACKUP_S3_SECRET_ACCESS_KEY;
    delete process.env.BACKUP_S3_PREFIX;
    bak._setOffboxUploader(null);
  }
});

test('scheduler stays off until BACKUP_ENABLED and can be stopped before the first tick', () => {
  process.env.BACKUP_ENABLED = '0';
  bak.startBackupScheduler();
  assert.strictEqual(bak.backupSchedulerRunning(), false);
  process.env.BACKUP_ENABLED = '1';
  bak.startBackupScheduler(60_000);
  assert.strictEqual(bak.backupSchedulerRunning(), true);
  bak._stopBackupScheduler();
  assert.strictEqual(bak.backupSchedulerRunning(), false);
  process.env.BACKUP_ENABLED = '0';
});

test('a successful off-box upload is recorded for the stale-backup watcher', async () => {
  const b = await import('../src/backup.ts');
  b.noteOffboxOk(1234);
  assert.strictEqual(b.lastOffboxOkMs(), 1234);
});

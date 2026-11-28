import { test } from 'node:test';
import assert from 'node:assert';

process.env.OWNER_TELEGRAM_ID = '42';
process.env.TELEGRAM_BOT_TOKEN = '777001:AAFakeTokenForTests_abcdefghijklmnopq';
process.env.ADMIN_TOKEN = 'admin-secret-value-1';
process.env.MONITOR_ALERTS = '1';
process.env.MONITOR_ALERT_COOLDOWN_SEC = '900';
process.env.BACKUP_ENABLED = '0';
process.env.DISCORD_BOT_TOKEN = '';
process.env.DATA_DIR = '/tmp/quanty-test-monshut-' + process.pid;

const mon = await import('../src/monitor.ts');
const shutdown = await import('../src/shutdown.ts');
const { db } = await import('../src/db.ts');
const kv = (k: string) => (db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as any)?.v ?? null;

const sent: string[] = [];
mon._setAlertSender(async text => { sent.push(text); return { ok: true }; }); // never the real Bot API

test('alert keys ignore paths, file names, times and counters', () => {
  const a = mon.alertKey('backup', "Не удалось снять снимок: unable to open database: /data/backups/quanty-20261129-011021.db.tmp");
  const b = mon.alertKey('backup', "Не удалось снять снимок: unable to open database: /data/backups/quanty-20261129-011121.db.tmp");
  assert.strictEqual(a, b);
  assert.strictEqual(mon.alertKey('x', 'heartbeat 2026-11-28T20:07:10.956Z'), mon.alertKey('x', 'heartbeat 2026-11-29T01:00:00.000Z'));
  assert.notStrictEqual(mon.alertKey('backup', 'disk full'), mon.alertKey('publish', 'disk full'));
});

test('a repeated backup failure with a new temp file name is one alert per cooldown', async () => {
  sent.length = 0;
  await mon.reportError('backup', 'unable to open database: /data/backups/quanty-20261129-011021.db.tmp');
  await mon.reportError('backup', 'unable to open database: /data/backups/quanty-20261129-011121.db.tmp');
  assert.strictEqual(sent.length, 1);
});

test('reportError masks tokens in alerts, events and metrics', async () => {
  sent.length = 0;
  await mon.reportError('telegram', 'Failed to parse URL from https://api.telegram.org/bot777001:AAFakeTokenForTests_abcdefghijklmnopq/sendMessage (admin admin-secret-value-1)');
  assert.strictEqual(sent.length, 1);
  assert.doesNotMatch(sent[0], /AAFakeTokenForTests|admin-secret-value-1/);
  assert.match(sent[0], /\[redacted\]/);
  const m = JSON.stringify(mon.metrics());
  assert.doesNotMatch(m, /AAFakeTokenForTests|admin-secret-value-1/);
});

test('signals are not handled here; stopMonitor is an onShutdown hook that marks a clean exit', async () => {
  const sigterm = process.listenerCount('SIGTERM');
  const sigint = process.listenerCount('SIGINT');
  const uncaught = process.listeners('uncaughtException');
  const rejected = process.listeners('unhandledRejection');
  try {
    mon.startMonitor();
    assert.strictEqual(process.listenerCount('SIGTERM'), sigterm);
    assert.strictEqual(process.listenerCount('SIGINT'), sigint);
    assert.strictEqual(kv('monitor.clean_exit'), '0');
    assert.ok(shutdown.shutdownHookNames().includes('monitor'));
    await shutdown.runShutdownHooks(1_000);
    assert.strictEqual(kv('monitor.clean_exit'), '1');
    assert.strictEqual(mon.isShuttingDown(), true);
  } finally {
    for (const l of process.listeners('uncaughtException')) if (!uncaught.includes(l)) process.off('uncaughtException', l);
    for (const l of process.listeners('unhandledRejection')) if (!rejected.includes(l)) process.off('unhandledRejection', l);
    shutdown._resetShutdownHooks();
    mon._resetMonitorForTests();
  }
});

test('a crash reports, drains, exits 1, and is not recorded as a clean exit', async () => {
  db.prepare(`INSERT INTO kv (k, v) VALUES ('monitor.clean_exit', '0') ON CONFLICT(k) DO UPDATE SET v = excluded.v`).run();
  sent.length = 0;
  let drained = false;
  let code: number | null = null;
  mon.setFatalDrain(async () => { drained = true; mon.stopMonitor(); });
  await mon.handleFatal('uncaughtException', new Error('boom 777001:AAFakeTokenForTests_abcdefghijklmnopq'), c => { code = c; });
  assert.strictEqual(code, 1);
  assert.strictEqual(drained, true);
  assert.strictEqual(kv('monitor.clean_exit'), '0');
  assert.strictEqual(sent.length, 1);
  assert.match(sent[0], /падение: boom/);
  assert.doesNotMatch(sent[0], /AAFakeToken/);
  mon.setFatalDrain(null);
  mon._resetMonitorForTests();
});

test('after RESTORE_ON_BOOT the restored (unclean) kv does not raise a false crash alert', () => {
  db.prepare(`INSERT INTO kv (k, v) VALUES ('monitor.heartbeat', '2026-11-28T00:00:00.000Z') ON CONFLICT(k) DO UPDATE SET v = excluded.v`).run();
  db.prepare(`INSERT INTO kv (k, v) VALUES ('monitor.clean_exit', '0') ON CONFLICT(k) DO UPDATE SET v = excluded.v`).run();
  mon.noteRestoredOnBoot('/data/restore/quanty.db');
  assert.strictEqual(mon.noteBoot(), null);
  mon._resetMonitorForTests();
  db.prepare(`UPDATE kv SET v = '0' WHERE k = 'monitor.clean_exit'`).run();
  assert.match(mon.noteBoot() || '', /чистого завершения/);
});

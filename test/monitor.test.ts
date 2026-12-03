import { test } from 'node:test';
import assert from 'node:assert';

process.env.OWNER_TELEGRAM_ID = '42';
process.env.TELEGRAM_BOT_TOKEN = '123:TEST';
process.env.MONITOR_ALERTS = '0';
process.env.BACKUP_ENABLED = '0';
process.env.BACKUP_SEND_TELEGRAM = '0';
process.env.DISCORD_BOT_TOKEN = '';
process.env.DATA_DIR = '/tmp/quanty-test-monitor-' + process.pid;

const mon = await import('../src/monitor.ts');
const { db } = await import('../src/db.ts');

db.exec(`
CREATE TABLE IF NOT EXISTS scheduled_posts (status TEXT);
CREATE TABLE IF NOT EXISTS published_arts (discord TEXT, ts INTEGER);
`);

test('admitAlert suppresses the same key inside the cooldown and caps the window', () => {
  const book = { byKey: {} as Record<string, number>, sentAt: [] as number[] };
  const policy = { cooldownMs: 1000, windowMs: 10_000, maxPerWindow: 2 };
  assert.deepStrictEqual(mon.admitAlert(book, 'a', 0, policy), { ok: true });
  assert.deepStrictEqual(mon.admitAlert(book, 'a', 500, policy), { ok: false, reason: 'cooldown' });
  assert.deepStrictEqual(mon.admitAlert(book, 'b', 500, policy), { ok: true });
  assert.deepStrictEqual(mon.admitAlert(book, 'c', 2_000, policy), { ok: false, reason: 'rate' });
  assert.deepStrictEqual(mon.admitAlert(book, 'c', 10_000, policy), { ok: true });
});

test('a restart is a crash only when the previous process did not mark a clean exit', () => {
  assert.strictEqual(mon.evaluateBoot(null, null), null);
  assert.strictEqual(mon.evaluateBoot(null, '0'), null);
  assert.strictEqual(mon.evaluateBoot('2026-11-28T00:00:00.000Z', '1'), null);
  assert.match(mon.evaluateBoot('2026-11-28T00:00:00.000Z', '0') || '', /чистого завершения/);
  assert.match(mon.evaluateBoot('2026-11-28T00:00:00.000Z', null) || '', /heartbeat/);
  assert.strictEqual(mon.noteBoot(), null);
  assert.match(mon.noteBoot() || '', /чистого завершения/);
  mon.markCleanExit();
  assert.strictEqual(mon.noteBoot(), null);
});

test('owner alerts escape HTML, send once per cooldown, and stay quiet when disabled', async () => {
  const sent: string[] = [];
  mon._setAlertSender(async text => { sent.push(text); return { ok: true }; });
  process.env.MONITOR_ALERTS = '1';
  const first = await mon.reportError('publish', 'Telegram: <boom> & co');
  const second = await mon.reportError('publish', 'Telegram: <boom> & co');
  assert.strictEqual(first.sent, true);
  assert.strictEqual(second.sent, false);
  assert.strictEqual(second.reason, 'cooldown');
  assert.strictEqual(sent.length, 1);
  assert.match(sent[0], /<code>publish<\/code>/);
  assert.match(sent[0], /&lt;boom&gt; &amp; co/);
  assert.doesNotMatch(sent[0], /<boom>/);
  process.env.MONITOR_ALERTS = '0';
  const quiet = await mon.reportError('publish', 'another failure');
  assert.strictEqual(quiet.reason, 'disabled');
  assert.strictEqual(sent.length, 1);
  const recorded = await mon.reportError('schedule', 'Пост #1 не опубликован', { alert: false });
  assert.strictEqual(recorded.reason, 'recorded');
  assert.strictEqual(sent.length, 1);
});

test('metrics cover uptime, database size, publication failures and connector status', () => {
  db.prepare(`INSERT INTO scheduled_posts (status) VALUES ('failed')`).run();
  db.prepare(`INSERT INTO published_arts (discord, ts) VALUES ('failed', ?)`).run(Date.now());
  db.prepare(`INSERT INTO published_arts (discord, ts) VALUES ('sent', ?)`).run(Date.now());
  mon.setDiscordStatus('ready');
  mon.noteTelegramActivity();
  process.env.DISCORD_BOT_TOKEN = 'discord-configured';
  const m = mon.metrics();
  delete process.env.DISCORD_BOT_TOKEN;
  assert.ok(m.uptimeSec >= 0);
  assert.ok(m.db.bytes > 0);
  assert.ok(m.publish.failedScheduled >= 1);
  assert.strictEqual(m.publish.discordFailed24h, 1);
  assert.ok(m.publish.events24h >= 1);
  assert.ok(m.publish.recent.some(e => e.source === 'publish' && e.message.includes('boom')));
  assert.strictEqual(m.telegram.mode, 'full');
  assert.ok(m.telegram.lastUpdateAt);
  assert.strictEqual(m.telegram.lastError, null);
  assert.strictEqual(m.discord.configured, true);
  assert.strictEqual(m.discord.state, 'ready');
  assert.strictEqual(m.discord.lastError, null);
  assert.strictEqual(m.alerts.enabled, false);
  assert.strictEqual(m.backup.sendTelegram, false);
  const blob = JSON.stringify(m);
  assert.doesNotMatch(blob, /123:TEST|BOT_TOKEN|ADMIN_TOKEN/);
});

test('alert policy rejects junk and keeps the defaults', () => {
  const p = mon.alertPolicy({});
  assert.strictEqual(p.cooldownMs, 900_000);
  assert.strictEqual(p.maxPerWindow, 5);
  const bad = mon.alertPolicy({ MONITOR_ALERT_COOLDOWN_SEC: '0', MONITOR_ALERT_MAX_PER_HOUR: 'nope' });
  assert.strictEqual(bad.cooldownMs, 900_000);
  assert.strictEqual(bad.maxPerWindow, 5);
  assert.strictEqual(mon.alertsEnabled({}), false);
  assert.strictEqual(mon.alertsEnabled({ TELEGRAM_BOT_TOKEN: 't', OWNER_TELEGRAM_ID: '1' }), true);
  assert.strictEqual(mon.alertsEnabled({ TELEGRAM_BOT_TOKEN: 't', OWNER_TELEGRAM_ID: '1', MONITOR_ALERTS: '0' }), false);
});

test('evaluateWatch: memory, long Discord outage once + recovery, error burst, Telegram send failures', () => {
  const cfg = mon.watchConfig({ MONITOR_MEMORY_MB: '400', MONITOR_DISCORD_DOWN_SEC: '300', MONITOR_ERROR_BURST: '10', MONITOR_TG_FAIL_BURST: '5' });
  const base = { now: 1_000_000, rssMb: 100, discordConfigured: true, discordState: 'ready' as const, discordBadSince: null, errors10m: 0, topSource: null, tgFailed10m: 0, discordAlerted: false };
  assert.deepStrictEqual(mon.evaluateWatch(base, cfg).actions, []);
  assert.strictEqual(mon.evaluateWatch({ ...base, rssMb: 512 }, cfg).actions[0].source, 'memory');
  const down = { ...base, discordState: 'error' as const, discordBadSince: base.now - 60_000 };
  assert.deepStrictEqual(mon.evaluateWatch(down, cfg).actions, []); // short drop: silent
  const long = mon.evaluateWatch({ ...down, discordBadSince: base.now - 400_000 }, cfg);
  assert.strictEqual(long.actions[0].source, 'discord');
  assert.strictEqual(long.discordAlerted, true);
  assert.deepStrictEqual(mon.evaluateWatch({ ...down, discordBadSince: base.now - 900_000, discordAlerted: true }, cfg).actions, []);
  const back = mon.evaluateWatch({ ...base, discordAlerted: true }, cfg);
  assert.deepStrictEqual(back.actions.map(a => a.kind), ['notice']);
  assert.strictEqual(back.discordAlerted, false);
  assert.match(mon.evaluateWatch({ ...base, errors10m: 12, topSource: 'channel' }, cfg).actions[0].message, /12 за 10 мин, чаще всего channel/);
  assert.strictEqual(mon.evaluateWatch({ ...base, tgFailed10m: 5 }, cfg).actions[0].source, 'telegram-send');
  assert.deepStrictEqual(mon.evaluateWatch({ ...base, discordConfigured: false, discordState: 'disabled' as const }, cfg).actions, []);
});

test('startupNotice: new commit = deploy, same commit = restart, unclean exit is mentioned; key differs per deploy', () => {
  const a = mon.startupNotice(null, { RAILWAY_GIT_COMMIT_SHA: 'abcdef1234', RAILWAY_DEPLOYMENT_ID: 'dep-1111-2222' });
  assert.match(a.message, /деплой/);
  assert.match(a.message, /abcdef1/);
  const b = mon.startupNotice('процесс упал', { RAILWAY_GIT_COMMIT_SHA: 'abcdef1234', RAILWAY_DEPLOYMENT_ID: 'dep-1111-2222' });
  assert.match(b.message, /рестарт/);
  assert.match(b.message, /процесс упал/);
  assert.notStrictEqual(a.key, b.key);
});

test('evaluateWatch: stale S3 backup alerts once past the threshold, counts from boot without a record, off at 0', () => {
  const cfg = mon.watchConfig({ MONITOR_BACKUP_STALE_HOURS: '30' });
  assert.strictEqual(cfg.backupStaleMs, 30 * 3_600_000);
  assert.strictEqual(mon.watchConfig({ MONITOR_BACKUP_STALE_HOURS: '0' }).backupStaleMs, 0);
  assert.strictEqual(mon.watchConfig({}).backupStaleMs, 30 * 3_600_000);
  const H = 3_600_000;
  const base = { now: 100 * H, rssMb: 100, discordConfigured: false, discordState: 'disabled' as const, discordBadSince: null, errors10m: 0, topSource: null, tgFailed10m: 0, discordAlerted: false };
  const w = (offbox: any, c = cfg) => mon.evaluateWatch({ ...base, offbox }, c).actions;
  assert.deepStrictEqual(w({ expected: true, lastOkMs: 90 * H, bootedAt: 0 }), []);
  assert.match(w({ expected: true, lastOkMs: 60 * H, bootedAt: 0 })[0].message, /S3 уже 40 ч/);
  assert.deepStrictEqual(w({ expected: true, lastOkMs: null, bootedAt: 99 * H }), []);
  assert.strictEqual(w({ expected: true, lastOkMs: null, bootedAt: 10 * H })[0].source, 'backup');
  assert.deepStrictEqual(w({ expected: false, lastOkMs: null, bootedAt: 0 }), []);
  assert.deepStrictEqual(w({ expected: true, lastOkMs: 1, bootedAt: 0 }, mon.watchConfig({ MONITOR_BACKUP_STALE_HOURS: '0' })), []);
});

import { test } from 'node:test';
import assert from 'node:assert';
import { createHmac } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, copyFileSync, mkdtempSync, unlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = '/tmp/quanty-test-admin-' + process.pid;
process.env.ADMIN_TOKEN = 'adm-test';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.TELEGRAM_BOT_TOKEN = '123:TEST';
process.env.TELEGRAM_WEBHOOK_SECRET = '';
process.env.DISCORD_BOT_TOKEN = '';
process.env.LAPTOP_KEY = '';
process.env.PUBLIC_URL = '';
process.env.MONITOR_ALERTS = '0';
process.env.BACKUP_ENABLED = '0';
process.env.BACKUP_SEND_TELEGRAM = '0';
process.env.BACKUP_KEEP = '2';
process.env.BACKUP_KEEP_MANUAL = '2';
delete process.env.BACKUP_DIR;
process.env.PORT = '0';

const { server } = await import('../src/server.ts');

// server.ts listens only when run as the entry point (start()); tests listen on an ephemeral port.
if (!server.listening) await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
const port: number = (() => {
  const addr = server.address();
  return typeof addr === 'object' && addr ? addr.port : 0;
})();

function sign(id: number) {
  const fields: Record<string, string> = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: 'Q' }) };
  const dc = Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update('123:TEST').digest();
  const hash = createHmac('sha256', secret).update(dc).digest('hex');
  return new URLSearchParams({ ...fields, hash }).toString();
}

async function api(method: string, path: string, headers: Record<string, string> = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers });
  const buf = Buffer.from(await res.arrayBuffer());
  let body: any = null;
  try { body = JSON.parse(buf.toString('utf8')); } catch { /* file download */ }
  return { status: res.status, body, buf, headers: res.headers };
}

test.after(() => new Promise<void>(resolve => server.close(() => resolve())));

test('backup and metrics routes use the same owner-or-admin gate', async () => {
  assert.strictEqual((await api('GET', '/api/admin/backups')).status, 403);
  assert.strictEqual((await api('GET', '/api/admin/metrics')).status, 403);
  assert.strictEqual((await api('POST', '/api/admin/backups')).status, 403);
  assert.strictEqual((await api('GET', '/api/admin/backups', { authorization: 'Bearer nope' })).status, 403);
  const stranger = await api('GET', '/api/admin/backups', { 'x-telegram-init-data': sign(42) });
  assert.strictEqual(stranger.status, 403);
  const owner = await api('GET', '/api/admin/backups', { 'x-telegram-init-data': sign(6346641244) });
  assert.strictEqual(owner.status, 200);
  assert.deepStrictEqual(owner.body.backups, []);
  assert.strictEqual(owner.body.keep, 2);
  assert.strictEqual(owner.body.sendTelegram, false);
  assert.match(owner.body.schedule, /04:00 Asia\/Yekaterinburg/);
});

test('admin can create a snapshot, list it, download it, and cannot path-traverse', async () => {
  const auth = { authorization: 'Bearer adm-test' };
  const created = await api('POST', '/api/admin/backups', auth);
  assert.strictEqual(created.status, 200);
  assert.strictEqual(created.body.telegram, 'skipped');
  assert.match(created.body.backup.name, /^quanty-manual-\d{8}-\d{6}\.db$/);
  assert.strictEqual(created.body.backup.kind, 'manual');
  const listed = await api('GET', '/api/admin/backups', auth);
  assert.strictEqual(listed.body.backups.length, 1);
  assert.strictEqual(listed.body.backups[0].name, created.body.backup.name);
  const file = await api('GET', '/api/admin/backups/' + created.body.backup.name, auth);
  assert.strictEqual(file.status, 200);
  assert.strictEqual(file.headers.get('content-type'), 'application/vnd.sqlite3');
  assert.match(file.headers.get('content-disposition') || '', /attachment; filename="quanty-/);
  assert.strictEqual(file.buf.subarray(0, 15).toString('utf8'), 'SQLite format 3');
  assert.strictEqual((await api('GET', '/api/admin/backups/../quanty.db', auth)).status, 404);
  assert.strictEqual((await api('GET', '/api/admin/backups/notes.txt', auth)).status, 404);
  assert.strictEqual((await api('GET', '/api/admin/backups/quanty-19990101-000000.db', auth)).status, 404);
  const again = await api('POST', '/api/admin/backups', auth);
  assert.strictEqual(again.status, 200);
  const third = await api('POST', '/api/admin/backups', auth);
  assert.strictEqual(third.status, 200);
  const after = await api('GET', '/api/admin/backups', auth);
  assert.strictEqual(after.body.backups.length, 2);
  const names = after.body.backups.map((b: any) => b.name);
  assert.ok(!names.includes(created.body.backup.name));
  const metrics = await api('GET', '/api/admin/metrics', auth);
  assert.strictEqual(metrics.status, 200);
  assert.ok(metrics.body.uptimeSec >= 0);
  assert.ok(metrics.body.db.bytes > 0);
  assert.strictEqual(metrics.body.telegram.mode, 'full');
  assert.strictEqual(metrics.body.discord.state, 'disabled');
  assert.strictEqual(metrics.body.backup.keep, 2);
  assert.strictEqual(metrics.body.backup.sendTelegram, false);
  assert.strictEqual(metrics.body.alerts.enabled, false);
  assert.doesNotMatch(JSON.stringify(metrics.body), /adm-test|123:TEST/);
  const health = await api('GET', '/api/health');
  assert.strictEqual(health.status, 200);
  assert.strictEqual(health.body.ok, true);
  assert.strictEqual(health.body.db, undefined);
});

test('manual snapshots rotate on their own and never push out a daily one', async () => {
  const auth = { authorization: 'Bearer adm-test' };
  const dir = join(process.env.DATA_DIR!, 'backups');
  const daily = 'quanty-20261101-040000.db';
  copyFileSync(join(dir, (await api('GET', '/api/admin/backups', auth)).body.backups[0].name), join(dir, daily));
  for (let i = 0; i < 3; i++) assert.strictEqual((await api('POST', '/api/admin/backups', auth)).status, 200);
  const names: string[] = (await api('GET', '/api/admin/backups', auth)).body.backups.map((b: any) => b.name);
  assert.ok(names.includes(daily), 'daily snapshot survived manual rotation');
  assert.strictEqual(names.filter(n => n.startsWith('quanty-manual-')).length, 2);
});

test('an unreadable or vanished backup is a JSON error, and the server keeps serving', async () => {
  const auth = { authorization: 'Bearer adm-test' };
  const dir = join(process.env.DATA_DIR!, 'backups');
  const name = 'quanty-20261102-040000.db';
  writeFileSync(join(dir, name), 'SQLite format 3\0 not really');
  chmodSync(join(dir, name), 0o000);
  try {
    const locked = await api('GET', '/api/admin/backups/' + name, auth);
    // root can read a 000 file; everyone else gets the 500 path
    assert.ok(locked.status === 500 || locked.status === 200, String(locked.status));
  } finally { chmodSync(join(dir, name), 0o644); }
  unlinkSync(join(dir, name));
  assert.strictEqual((await api('GET', '/api/admin/backups/' + name, auth)).status, 404);
  assert.strictEqual((await api('GET', '/api/health')).status, 200);
});

test('a client that hangs up mid-download does not break the server', async () => {
  const dir = join(process.env.DATA_DIR!, 'backups');
  const name = 'quanty-20261103-040000.db';
  writeFileSync(join(dir, name), Buffer.alloc(8 * 1024 * 1024, 1));
  await new Promise<void>(resolve => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/admin/backups/' + name, headers: { authorization: 'Bearer adm-test' } }, res => {
      res.once('data', () => { req.destroy(); resolve(); });
    });
    req.on('error', () => resolve());
  });
  await new Promise(r => setTimeout(r, 50));
  assert.strictEqual((await api('GET', '/api/health')).status, 200);
  unlinkSync(join(dir, name));
});

test('the server entrypoint listens and a SIGTERM is a clean exit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'quanty-entry-'));
  const child: ChildProcess = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.ts'], {
    cwd: process.cwd(),
    env: {
      PATH: process.env.PATH,
      PORT: '0',
      DATA_DIR: dir,
      ADMIN_TOKEN: 'entry',
      BACKUP_ENABLED: '0',
      MONITOR_ALERTS: '0',
      BACKUP_SEND_TELEGRAM: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout?.on('data', d => { logs += d; });
  child.stderr?.on('data', d => { logs += d; });
  const deadline = Date.now() + 8_000;
  let listenPort = 0;
  while (Date.now() < deadline) {
    const m = /listening on (\d+)/.exec(logs);
    if (m) { listenPort = Number(m[1]); break; }
    if (child.exitCode != null) break;
    await new Promise(r => setTimeout(r, 40));
  }
  try {
    assert.ok(listenPort > 0, 'server did not listen: ' + logs);
    const health = await fetch(`http://127.0.0.1:${listenPort}/api/health`);
    assert.strictEqual(health.status, 200);
    const denied = await fetch(`http://127.0.0.1:${listenPort}/api/admin/metrics`);
    assert.strictEqual(denied.status, 403);
  } finally {
    child.kill('SIGTERM');
  }
  const code: number | null = await new Promise(resolve => {
    const t = setTimeout(() => { child.kill('SIGKILL'); resolve(null); }, 3_000);
    child.on('exit', c => { clearTimeout(t); resolve(c); });
  });
  assert.strictEqual(code, 0, logs);
});

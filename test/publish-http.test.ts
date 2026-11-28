import { test, after } from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.DATA_DIR = '/tmp/quanty-test-http-' + process.pid;
process.env.ADMIN_TOKEN = 'adm-http';
process.env.PUBLISH_KEY = 'pub-http';
process.env.PORT = '0';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.TELEGRAM_WEBHOOK_SECRET = '';
process.env.DISCORD_BOT_TOKEN = '';
process.env.LAPTOP_KEY = '';

const { server } = await import('../src/server.ts');
const queue = await import('../src/artqueue.ts');
const { db } = await import('../src/db.ts');
const pub = await import('../src/publish.ts');

// server.ts listens only when run as the entry point (start()); tests listen on an ephemeral port.
if (!server.listening) await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
await new Promise(r => setImmediate(r));
const port = (server.address() as AddressInfo).port;
const base = `http://127.0.0.1:${port}`;
after(() => new Promise<void>(resolve => { queue._stopArtScheduler(); server.close(() => resolve()); }));
queue._stopArtScheduler();

const admin = { authorization: 'Bearer adm-http' };
const key = { authorization: 'Bearer pub-http' };
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 9, 9]);

async function call(method: string, path: string, headers: Record<string, string> = {}, body?: string) {
  const r = await fetch(base + path, { method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) }, body });
  const text = await r.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: r.status, json };
}

test('new publish routes reject a missing or publish-only credential', async () => {
  const jpegBody = JSON.stringify({ image: jpeg.toString('base64') });
  assert.strictEqual((await call('GET', '/api/admin/inbox')).status, 403);
  assert.strictEqual((await call('GET', '/api/admin/inbox', key)).status, 403);
  assert.strictEqual((await call('GET', '/api/admin/publish-stats')).status, 403);
  assert.strictEqual((await call('POST', '/api/admin/inbox', {}, jpegBody)).status, 403);
  assert.strictEqual((await call('POST', '/api/admin/inbox/1/approve')).status, 403);
  assert.strictEqual((await call('POST', '/api/admin/inbox/1/schedule', {}, '{"when":"2027-01-01T12:00"}')).status, 403);
  assert.strictEqual((await call('GET', '/api/admin/inbox/1/image')).status, 403);
  assert.strictEqual((await call('POST', '/api/publish-art/1/x-url', {}, '{"url":"https://x.com/q/status/1"}')).status, 401);
  assert.strictEqual((await call('POST', '/api/publish-art/1/x-url', { authorization: 'Bearer nope' }, '{"url":"https://x.com/q/status/1"}')).status, 401);
  const open = await call('GET', '/api/admin/inbox', admin);
  assert.strictEqual(open.status, 200);
  assert.ok(Array.isArray(open.json.pending));
  const stats = await call('GET', '/api/admin/publish-stats', admin);
  assert.strictEqual(stats.status, 200);
  const missing = await call('POST', '/api/publish-art/1/x-url', key, '{"url":"https://x.com/q/status/1"}');
  assert.strictEqual(missing.status, 404);
});

test('an invalid calendar date is 400 and a real one is stored', async () => {
  const up = await call('POST', '/api/admin/inbox', admin, JSON.stringify({ image: jpeg.toString('base64'), note: 'дата' }));
  assert.strictEqual(up.status, 200);
  const id = up.json.added[0].id;
  for (const when of ['2026-02-31T10:00', '2026-04-31T12:00', '2026-11-29T24:00', '2025-02-29T08:00']) {
    const bad = await call('POST', `/api/admin/inbox/${id}/schedule`, admin, JSON.stringify({ when }));
    assert.strictEqual(bad.status, 400, when);
  }
  const ok = await call('POST', `/api/admin/inbox/${id}/schedule`, admin, JSON.stringify({ when: '2027-06-01T21:05' }));
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.json.when, '01.06.2027 21:05');
});

test('hourly 429 on approve and on the scheduler retry does not burn attempts', async () => {
  const now = Date.now();
  const oldest = now - 60_000;
  const ins = db.prepare('INSERT INTO published_arts (ts, sha, tg_url) VALUES (?, ?, ?)');
  for (let i = 0; i < pub.LIMITS.perHour; i++) ins.run(oldest, 'httpcap' + i, '');
  const other = Buffer.from(jpeg);
  other[other.length - 1] = 3;
  const up2 = await call('POST', '/api/admin/inbox', admin, JSON.stringify({ image: other.toString('base64') }));
  assert.strictEqual(up2.status, 200, JSON.stringify(up2.json));
  const id = up2.json.added[0].id;
  const denied = await call('POST', `/api/admin/inbox/${id}/approve`, admin);
  assert.strictEqual(denied.status, 429);
  assert.match(denied.json.error, /30/);
  let list = await call('GET', '/api/admin/inbox', admin);
  const pending = list.json.pending.find((r: any) => r.id === id);
  assert.ok(pending);
  assert.strictEqual(pending.attempts, 0);

  const planned = await call('POST', `/api/admin/inbox/${id}/schedule`, admin, JSON.stringify({ when: '2027-08-01T12:00' }));
  assert.strictEqual(planned.status, 200);
  db.prepare('UPDATE art_inbox SET run_at = ? WHERE id = ?').run(now - 60_000, id);
  await queue.runArtQueue(now);
  list = await call('GET', '/api/admin/inbox', admin);
  const row = list.json.scheduled.find((r: any) => r.id === id);
  assert.ok(row, JSON.stringify(list.json));
  assert.strictEqual(row.attempts, 0);
  assert.match(row.error, /Лимит/);
  assert.ok(row.nextTry > now);
  assert.strictEqual(row.nextTry, pub.hourlyLimitResetAt(now));
});

test('Content-Length above the inbox limit is 413', async () => {
  const status = await new Promise<number>((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1', port, method: 'POST', path: '/api/admin/inbox',
      headers: { authorization: 'Bearer adm-http', 'content-type': 'application/json', 'content-length': String(100 * 1024 * 1024) },
    }, res => { res.resume(); resolve(res.statusCode || 0); });
    req.on('error', reject);
    req.end();
  });
  assert.strictEqual(status, 413);
});

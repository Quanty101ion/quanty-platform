import { after, test } from 'node:test';
import assert from 'node:assert';
import { createHmac } from 'node:crypto';
import http from 'node:http';

process.env.DATA_DIR = '/tmp/quanty-test-http-' + process.pid;
process.env.ADMIN_TOKEN = 'admin-token-test';
process.env.PUBLISH_KEY = 'publish-key-test';
process.env.LAPTOP_KEY = 'laptop-key-test';
process.env.TELEGRAM_WEBHOOK_SECRET = 'webhook-secret-test';
process.env.TELEGRAM_BOT_TOKEN = '123:TEST';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.RATE_LIMIT_HTTP_BURST_MAX = '500';
process.env.RATE_LIMIT_IP_PER_MIN = '5000';
process.env.RATE_LIMIT_USER_PER_MIN = '5000';
process.env.RATE_LIMIT_BURST_MAX = '500';
process.env.PUBLIC_URL = '';

const { server } = await import('../src/server.ts');
const { resetLimits } = await import('../src/ratelimit.ts');
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
const port = (server.address() as { port: number }).port;
const base = `http://127.0.0.1:${port}`;
after(() => new Promise<void>(resolve => {
  server.closeAllConnections?.();
  server.close(() => resolve());
}));

function sign(id: number, name = 'Q') {
  const fields = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: name }) };
  const dc = Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update('123:TEST').digest();
  const hash = createHmac('sha256', secret).update(dc).digest('hex');
  return new URLSearchParams({ ...fields, hash }).toString();
}
async function api(path: string, opts: RequestInit = {}) {
  const res = await fetch(base + path, opts);
  const text = await res.text();
  let body: any = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
  return { status: res.status, body };
}
const OWNER = sign(6346641244, 'Quanty');
const STRANGER = sign(42, 'Ann');
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 2, 3]).toString('base64');

test('healthz checks the database', async () => {
  const r = await api('/healthz');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.body, { ok: true });
  const h = await api('/api/health');
  assert.strictEqual(h.status, 200);
  assert.strictEqual(h.body.ok, true);
});

test('publish-art auth is scoped, and bad or private images never leave the process', async () => {
  assert.strictEqual((await api('/api/publish-art', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
  assert.strictEqual((await api('/api/publish-art', { method: 'POST', headers: { authorization: 'Bearer nope', 'content-type': 'application/json' }, body: '{}' })).status, 401);
  const pub = { authorization: 'Bearer publish-key-test', 'content-type': 'application/json' };
  const bad = await api('/api/publish-art', { method: 'POST', headers: pub, body: JSON.stringify({ image: Buffer.from('not-an-image').toString('base64') }) });
  assert.strictEqual(bad.status, 400);
  const jpegRes = await api('/api/publish-art', { method: 'POST', headers: pub, body: JSON.stringify({ image: jpeg }) });
  assert.strictEqual(jpegRes.status, 409);
  const admin = await api('/api/publish-art', { method: 'POST', headers: { authorization: 'Bearer admin-token-test', 'content-type': 'application/json' }, body: JSON.stringify({ image: jpeg }) });
  assert.strictEqual(admin.status, 409);
  assert.strictEqual((await api('/api/status', { headers: { authorization: 'Bearer publish-key-test' } })).status, 403);
  for (const url of ['https://127.0.0.1/a.jpg', 'https://[::1]/a', 'https://localhost/a', 'https://169.254.169.254/', 'http://example.com/a.jpg']) {
    const r = await api('/api/publish-art', { method: 'POST', headers: pub, body: JSON.stringify({ url }) });
    assert.ok(r.status === 400, url + ' ' + r.status);
  }
  const status = await new Promise<number>((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1', port, method: 'POST', path: '/api/publish-art',
      headers: { authorization: 'Bearer publish-key-test', 'content-type': 'application/json', 'content-length': String(30 * 1024 * 1024) },
    }, res => { res.resume(); resolve(res.statusCode || 0); });
    req.on('error', reject);
    req.end('{}');
  });
  assert.strictEqual(status, 413);
});

test('initData and admin token gate votes and owner data', async () => {
  assert.strictEqual((await api('/api/vote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"optionId":1}' })).status, 401);
  const tampered = STRANGER.replace(/42/, '43');
  assert.strictEqual((await api('/api/vote', { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-init-data': tampered }, body: '{"optionId":1}' })).status, 401);
  const voted = await api('/api/vote', { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-init-data': STRANGER }, body: '{"optionId":1}' });
  assert.strictEqual(voted.status, 200);
  assert.strictEqual(voted.body.myVote, 1);
  assert.strictEqual((await api('/api/vote', { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-init-data': STRANGER }, body: '{"optionId":"nope"}' })).status, 404);
  const me = await api('/api/me', { headers: { 'x-telegram-init-data': OWNER } });
  assert.strictEqual(me.body.owner, true);
  assert.strictEqual(me.body.user.id, 6346641244);
  assert.strictEqual((await api('/api/status')).status, 403);
  assert.strictEqual((await api('/api/status', { headers: { 'x-telegram-init-data': STRANGER } })).status, 403);
  assert.strictEqual((await api('/api/tasks', { headers: { 'x-telegram-init-data': OWNER } })).status, 200);
  assert.strictEqual((await api('/api/status', { headers: { authorization: 'Bearer admin-token-test' } })).status, 200);
  assert.strictEqual((await api('/api/admin/options', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"title":"x"}' })).status, 403);
  const opt = await api('/api/admin/options', { method: 'POST', headers: { authorization: 'Bearer admin-token-test', 'content-type': 'application/json' }, body: '{"title":"Новый"}' });
  assert.strictEqual(opt.status, 200);
  assert.ok(opt.body.id);
  const idea = await api('/api/idea', { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-init-data': STRANGER }, body: '{"text":1}' });
  assert.strictEqual(idea.status, 400);
});

test('webhook secret is required', async () => {
  assert.strictEqual((await api('/tg/webhook', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
  const ok = await api('/tg/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'webhook-secret-test' }, body: '{"update_id":1}' });
  assert.strictEqual(ok.status, 200);
});

test('public API returns 429 when the IP limit is exceeded', async () => {
  resetLimits();
  process.env.RATE_LIMIT_IP_PER_MIN = '2';
  process.env.RATE_LIMIT_HTTP_BURST_MAX = '2';
  const a = await api('/api/poll');
  const b = await api('/api/poll');
  const c = await api('/api/poll');
  assert.strictEqual(a.status, 200);
  assert.strictEqual(b.status, 200);
  assert.strictEqual(c.status, 429);
  assert.match(c.body.error, /Слишком часто/);
  const health = await api('/healthz');
  assert.strictEqual(health.status, 200);
  resetLimits();
  process.env.RATE_LIMIT_IP_PER_MIN = '5000';
  process.env.RATE_LIMIT_HTTP_BURST_MAX = '500';
});

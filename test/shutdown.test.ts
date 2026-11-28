import { test } from 'node:test';
import assert from 'node:assert';
import { createHmac } from 'node:crypto';
import http from 'node:http';

process.env.DATA_DIR = '/tmp/quanty-test-shutdown-' + process.pid;
process.env.TELEGRAM_BOT_TOKEN = '123:TEST';
process.env.ADMIN_TOKEN = 'admin-token-test';
process.env.LAPTOP_KEY = 'laptop-key-test';
process.env.TELEGRAM_WEBHOOK_SECRET = 'webhook-secret-test';
process.env.OWNER_TELEGRAM_ID = '7';
process.env.RATE_LIMIT_HTTP_BURST_MAX = '500';
process.env.RATE_LIMIT_IP_PER_MIN = '5000';
process.env.RATE_LIMIT_USER_PER_MIN = '5000';
process.env.RATE_LIMIT_BURST_MAX = '500';
process.env.SHUTDOWN_DRAIN_MS = '3000';
process.env.PUBLIC_URL = '';

const { server, gracefulShutdown } = await import('../src/server.ts');
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
const port = (server.address() as { port: number }).port;
const base = `http://127.0.0.1:${port}`;

function sign() {
  const fields = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 7, first_name: 'Q' }) };
  const dc = Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update('123:TEST').digest();
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', secret).update(dc).digest('hex') }).toString();
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

test('SIGTERM drain finishes the active request and /healthz is not-ready', async () => {
  assert.strictEqual((await fetch(base + '/healthz')).status, 200);
  const init = sign();
  let responseStatus = 0;
  const req = http.request({
    hostname: '127.0.0.1', port, method: 'POST', path: '/api/vote',
    headers: { 'content-type': 'application/json', 'x-telegram-init-data': init },
  }, res => { responseStatus = res.statusCode || 0; res.resume(); });
  req.on('error', () => {});
  req.write('{"optionId":');
  await sleep(80);
  let done = false;
  const shut = gracefulShutdown({ exit: false, signal: 'SIGTERM' }).then(() => { done = true; });
  await sleep(40);
  assert.strictEqual(done, false);
  const hz = await fetch(base + '/healthz');
  assert.strictEqual(hz.status, 503);
  assert.deepStrictEqual(await hz.json(), { ok: false, status: 'not-ready' });
  const poll = await fetch(base + '/api/poll');
  assert.strictEqual(poll.status, 503);
  req.end('1}');
  await shut;
  assert.strictEqual(done, true);
  assert.strictEqual(responseStatus, 200);
  assert.strictEqual(server.listening, false);
});

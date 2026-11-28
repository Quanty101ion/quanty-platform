import { test } from 'node:test';
import assert from 'node:assert';
import { createHmac } from 'node:crypto';
import http from 'node:http';

process.env.DATA_DIR = '/tmp/quanty-test-shutdown-hooks-' + process.pid;
process.env.TELEGRAM_BOT_TOKEN = '123:TEST';
process.env.TELEGRAM_WEBHOOK_SECRET = 'webhook-secret-test';
process.env.ADMIN_TOKEN = 'admin-token-test';
process.env.OWNER_TELEGRAM_ID = '7';
process.env.SHUTDOWN_DRAIN_MS = '5000';
process.env.NET_RETRY_ATTEMPTS = '1';
process.env.DISCORD_BOT_TOKEN = '';
process.env.PUBLIC_URL = '';

// No real network: Bot API calls hang until the test releases them; local calls go to the real fetch.
const realFetch = globalThis.fetch;
let release: (() => void) | null = null;
let tgCalls = 0;
globalThis.fetch = (async (url: any, init?: any) => {
  if (String(url).startsWith('https://api.telegram.org/')) {
    tgCalls++;
    await new Promise<void>(r => { release = r; });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
  }
  return realFetch(url, init);
}) as typeof fetch;

const srv = await import('../src/server.ts');
const { shutdownHookNames } = await import('../src/shutdown.ts');
const { server, gracefulShutdown, handleSignal, onShutdown, inflightCount } = srv;
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
const port = (server.address() as { port: number }).port;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function sign(id = 42) {
  const fields = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: 'Q' }) };
  const dc = Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update('123:TEST').digest();
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', secret).update(dc).digest('hex') }).toString();
}

test('Discord, publish-queue, channel and votes-sweep timers are registered as shutdown hooks', () => {
  const names = shutdownHookNames();
  for (const n of ['discord', 'artqueue', 'channel', 'votes']) assert.ok(names.includes(n), `${n} in ${names.join(',')}`);
});

test('drain: hooks run first, a client hang-up does not end the drain early, repeated signals are ignored', async () => {
  // A handler that is still awaiting the Bot API (POST /api/subscription → sendMessage).
  const body = JSON.stringify({ on: true });
  const req = http.request({
    hostname: '127.0.0.1', port, method: 'POST', path: '/api/subscription',
    headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)), 'x-telegram-init-data': sign() },
  });
  req.on('error', () => {});
  req.end(body);
  for (let i = 0; i < 100 && !release; i++) await sleep(10);
  assert.ok(release, 'handler reached the Bot API call');
  assert.strictEqual(inflightCount(), 1);

  // The client gives up; the handler is still running.
  req.destroy();
  await sleep(50);
  assert.strictEqual(inflightCount(), 1, 'inflight is decremented in finally, not on res close');

  const hookCalls: number[] = [];
  onShutdown(() => { hookCalls.push(inflightCount()); }, 'test-hook');

  let done = false;
  const first = handleSignal('SIGTERM', { exit: false }).then(() => { done = true; });
  await sleep(30);
  assert.deepStrictEqual(hookCalls, [1], 'hook ran at the start of the drain, before in-flight work finished');

  const second = handleSignal('SIGTERM', { exit: false });
  const third = handleSignal('SIGINT', { exit: false });
  assert.strictEqual(second, third);
  assert.strictEqual(second, gracefulShutdown({ exit: false }));
  await sleep(100);
  assert.strictEqual(done, false, 'drain waits for the handler');
  assert.strictEqual(hookCalls.length, 1, 'hooks run once');

  release!();
  await first;
  assert.strictEqual(done, true);
  assert.strictEqual(inflightCount(), 0);
  assert.strictEqual(server.listening, false);
  assert.strictEqual(tgCalls, 1);
  globalThis.fetch = realFetch;
});

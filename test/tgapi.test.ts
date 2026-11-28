import { after, test } from 'node:test';
import assert from 'node:assert';

process.env.TELEGRAM_BOT_TOKEN = '123:TEST';
process.env.NET_RETRY_ATTEMPTS = '3';
process.env.NET_RETRY_BASE_MS = '5';
process.env.NET_TIMEOUT_MS = '1000';
process.env.DATA_DIR = '/tmp/quanty-test-tgapi-' + process.pid;

const calls: { url: string }[] = [];
const original = globalThis.fetch;
let mode: 'timeout' | 'ok-after' | 'generic' | 'http400' | 'http429' = 'timeout';

globalThis.fetch = (async (url: string) => {
  calls.push({ url: String(url) });
  if (mode === 'timeout') {
    const err = new TypeError('fetch failed');
    (err as any).cause = { code: 'ETIMEDOUT' };
    throw err;
  }
  if (mode === 'generic') throw new Error('nope');
  if (mode === 'ok-after') {
    if (calls.length < 3) {
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'TimeoutError';
      throw err;
    }
    return new Response(JSON.stringify({ ok: true, result: { id: 1 } }), { status: 200 });
  }
  if (mode === 'http400') return new Response(JSON.stringify({ ok: false, description: 'Bad Request' }), { status: 400 });
  if (calls.length < 3) return new Response(JSON.stringify({ ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 0 } }), { status: 429 });
  return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
}) as typeof fetch;

const { tg } = await import('../src/tgapi.ts');

test('ETIMEDOUT is retried inside the same loop, then reported without the token', async () => {
  mode = 'timeout'; calls.length = 0;
  const r = await tg('getMe');
  assert.strictEqual(calls.length, 3);
  assert.strictEqual(r.ok, false);
  assert.match(r.description, /ETIMEDOUT/);
  assert.ok(calls.every(c => c.url.includes('/bot123:TEST/getMe')));
  assert.ok(!String(r.description).includes('123:TEST'));
});

test('a generic error is not retried', async () => {
  mode = 'generic'; calls.length = 0;
  const r = await tg('getMe');
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(r.ok, false);
});

test('timeouts then success, and 429 is retried; 400 is not', async () => {
  mode = 'ok-after'; calls.length = 0;
  const ok = await tg('sendMessage', { chat_id: 1, text: 'hi' });
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(calls.length, 3);
  mode = 'http400'; calls.length = 0;
  const bad = await tg('sendMessage', { chat_id: 1, text: 'hi' });
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(calls.length, 1);
  mode = 'http429'; calls.length = 0;
  const limited = await tg('getMe');
  assert.strictEqual(limited.ok, true);
  assert.strictEqual(calls.length, 3);
});

after(() => { globalThis.fetch = original; });

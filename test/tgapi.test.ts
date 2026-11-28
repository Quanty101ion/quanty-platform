import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert';

process.env.TELEGRAM_BOT_TOKEN = '123:TEST';
process.env.NET_RETRY_ATTEMPTS = '3';
process.env.NET_RETRY_BASE_MS = '5';
process.env.NET_TIMEOUT_MS = '1000';
delete process.env.NET_UPLOAD_TIMEOUT_MS;
process.env.DATA_DIR = '/tmp/quanty-test-tgapi-' + process.pid;

// No real network: every Bot API call goes through this queue of scripted outcomes.
type Step = { throw: unknown } | { status: number; body: unknown };
const calls: { url: string; init: RequestInit }[] = [];
let script: Step[] = [];
const original = globalThis.fetch;
globalThis.fetch = (async (url: string, init: RequestInit) => {
  calls.push({ url: String(url), init });
  const step = script.length > 1 ? script.shift()! : script[0];
  if (!step) throw new Error('unscripted fetch');
  if ('throw' in step) throw step.throw;
  return new Response(JSON.stringify(step.body), { status: step.status });
}) as typeof fetch;

const timeouts: number[] = [];
const originalTimeout = AbortSignal.timeout;
AbortSignal.timeout = ((ms: number) => { timeouts.push(ms); return originalTimeout.call(AbortSignal, ms); }) as typeof AbortSignal.timeout;

const { tg, isIdempotentMethod } = await import('../src/tgapi.ts');

const codeErr = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });
const abortTimeout = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
const OK: Step = { status: 200, body: { ok: true, result: { message_id: 1 } } };
const http = (status: number, extra: Record<string, unknown> = {}): Step => ({ status, body: { ok: false, error_code: status, description: `HTTP ${status}`, ...extra } });

beforeEach(() => { calls.length = 0; timeouts.length = 0; script = []; });

test('idempotent set: getMe, getFile, answerCallbackQuery, setWebhook, getChatMember, editMessage*', () => {
  for (const m of ['getMe', 'getFile', 'answerCallbackQuery', 'setWebhook', 'getChatMember', 'editMessageText', 'editMessageReplyMarkup', 'editMessageCaption'])
    assert.strictEqual(isIdempotentMethod(m), true, m);
  for (const m of ['sendMessage', 'sendPhoto', 'sendDocument', 'sendPoll', 'copyMessage', 'forwardMessage'])
    assert.strictEqual(isIdempotentMethod(m), false, m);
});

test('getMe: ETIMEDOUT is retried inside the same loop, then reported without the token', async () => {
  script = [{ throw: codeErr('ETIMEDOUT') }];
  const r = await tg('getMe');
  assert.strictEqual(calls.length, 3);
  assert.strictEqual(r.ok, false);
  assert.match(r.description, /ETIMEDOUT/);
  assert.ok(calls.every(c => c.url.includes('/bot123:TEST/getMe')));
  assert.ok(!String(r.description).includes('123:TEST'));
});

test('a generic error is not retried', async () => {
  script = [{ throw: new Error('nope') }];
  const r = await tg('getMe');
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(r.ok, false);
});

test('idempotent methods retry attempt timeouts and 5xx', async () => {
  script = [{ throw: abortTimeout() }, { throw: abortTimeout() }, OK];
  assert.strictEqual((await tg('getMe')).ok, true);
  assert.strictEqual(calls.length, 3);

  calls.length = 0;
  script = [http(502), http(500), OK];
  assert.strictEqual((await tg('editMessageText', { chat_id: 1, message_id: 2, text: 'x' })).ok, true);
  assert.strictEqual(calls.length, 3);

  calls.length = 0;
  script = [http(503), OK];
  assert.strictEqual((await tg('answerCallbackQuery', { callback_query_id: 'q' })).ok, true);
  assert.strictEqual(calls.length, 2);
});

for (const method of ['sendMessage', 'sendPhoto', 'sendDocument', 'sendPoll']) {
  test(`${method}: no retry on attempt timeout, ETIMEDOUT or 5xx (the message may already be delivered)`, async () => {
    script = [{ throw: abortTimeout() }, OK];
    const t = await tg(method, { chat_id: 1 });
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(t.ok, false);
    assert.match(t.description, /^network error: ETIMEDOUT/);

    calls.length = 0;
    script = [{ throw: codeErr('ETIMEDOUT') }, OK];
    assert.strictEqual((await tg(method, { chat_id: 1 })).ok, false);
    assert.strictEqual(calls.length, 1);

    for (const status of [500, 502, 503, 504]) {
      calls.length = 0;
      script = [http(status), OK];
      const r = await tg(method, { chat_id: 1 });
      assert.strictEqual(r.ok, false, `${status}`);
      assert.strictEqual(calls.length, 1, `${status}`);
    }
  });

  test(`${method}: retried when the connection never opened, and on 429`, async () => {
    for (const code of ['ECONNREFUSED', 'ENETUNREACH', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']) {
      calls.length = 0;
      script = [{ throw: codeErr(code) }, OK];
      const r = await tg(method, { chat_id: 1 });
      assert.strictEqual(r.ok, true, code);
      assert.strictEqual(calls.length, 2, code);
    }
    calls.length = 0;
    script = [http(429, { parameters: { retry_after: 0 } }), http(429), OK];
    assert.strictEqual((await tg(method, { chat_id: 1 })).ok, true);
    assert.strictEqual(calls.length, 3);
  });
}

test('400 is not retried; a long retry_after goes back to the caller with its parameters', async () => {
  script = [http(400), OK];
  assert.strictEqual((await tg('sendMessage', { chat_id: 1, text: 'hi' })).ok, false);
  assert.strictEqual(calls.length, 1);

  calls.length = 0;
  script = [http(429, { parameters: { retry_after: 120 } }), OK];
  const r = await tg('sendPhoto', { chat_id: 1 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error_code, 429);
  assert.strictEqual(r.parameters.retry_after, 120);
  assert.strictEqual(calls.length, 1);
});

test('connect retries are bounded by NET_RETRY_ATTEMPTS', async () => {
  script = [{ throw: codeErr('ECONNREFUSED') }];
  const r = await tg('sendMessage', { chat_id: 1, text: 'hi' });
  assert.strictEqual(r.ok, false);
  assert.match(r.description, /ECONNREFUSED/);
  assert.strictEqual(calls.length, 3);
});

test('uploads (Uint8Array → multipart) get the ~60 s upload timeout, JSON calls NET_TIMEOUT_MS', async () => {
  script = [OK];
  await tg('sendDocument', { chat_id: 1, document: new Uint8Array([1, 2, 3]) });
  assert.ok(calls[0].init.body instanceof FormData);
  assert.deepStrictEqual(timeouts, [60_000]);

  timeouts.length = 0;
  await tg('sendMessage', { chat_id: 1, text: 'hi' });
  assert.deepStrictEqual(timeouts, [1000]);
});

after(() => { globalThis.fetch = original; AbortSignal.timeout = originalTimeout; });

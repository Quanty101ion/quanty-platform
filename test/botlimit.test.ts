import { test } from 'node:test';
import assert from 'node:assert';

process.env.TELEGRAM_BOT_TOKEN = '';
process.env.TELEGRAM_BOT_ID = '999';
process.env.DATA_DIR = '/tmp/quanty-test-botlimit-' + process.pid;
process.env.RATE_LIMIT_BURST_MAX = '2';
process.env.RATE_LIMIT_BURST_WINDOW_MS = '60000';
process.env.RATE_LIMIT_USER_PER_MIN = '100';
process.env.RATE_LIMIT_CHAT_PER_MIN = '100';
process.env.RATE_LIMIT_DUP_WINDOW_MS = '10000';
process.env.RATE_LIMIT_NOTICE_COOLDOWN_MS = '60000';
process.env.RATE_LIMIT_UPDATE_TTL_MS = '60000';

const { handleUpdate } = await import('../src/telegram.ts');
const { resetLimits } = await import('../src/ratelimit.ts');

const msg = (id: number, text: string) => ({ update_id: id, message: { message_id: id, text, chat: { id: 5, type: 'private' }, from: { id: 5, first_name: 'A' } } });

test('webhook replies: burst notice once, duplicates and cooldown stay quiet', async () => {
  resetLimits();
  const first = await handleUpdate(msg(1, '/vote'), 'https://ex.test');
  assert.strictEqual(first?.method, 'sendMessage');
  assert.strictEqual(await handleUpdate(msg(1, '/start'), 'https://ex.test'), null);
  const second = await handleUpdate(msg(2, '/start'), 'https://ex.test');
  assert.strictEqual(second?.method, 'sendMessage'); // private /start is now the text main menu
  const dup = await handleUpdate(msg(3, '/vote'), 'https://ex.test');
  assert.strictEqual(dup, null);
  const notice = await handleUpdate(msg(4, '/idea'), 'https://ex.test');
  assert.strictEqual(notice?.method, 'sendMessage');
  assert.match(String(notice?.text), /Слишком часто/);
  assert.strictEqual(await handleUpdate(msg(5, '/stats'), 'https://ex.test'), null);
});

test('a limited callback is answered, not posted into the chat', async () => {
  resetLimits();
  process.env.RATE_LIMIT_BURST_MAX = '1';
  const cb = (id: number, data: string) => ({ update_id: id, callback_query: { id: 'q' + id, data, from: { id: 8 }, message: { chat: { id: -100 }, message_id: 3 } } });
  const ok = await handleUpdate(cb(10, 'vote:1'), 'https://ex.test');
  assert.strictEqual(ok?.method, 'answerCallbackQuery');
  assert.doesNotMatch(String(ok?.text || ''), /Слишком часто/);
  const limited = await handleUpdate(cb(11, 'vote:2'), 'https://ex.test');
  assert.strictEqual(limited?.method, 'answerCallbackQuery');
  assert.match(String(limited?.text), /Слишком часто/);
  const quiet = await handleUpdate(cb(12, 'vote:3'), 'https://ex.test');
  assert.strictEqual(quiet?.method, 'answerCallbackQuery');
  assert.strictEqual(quiet?.text, undefined);
});

import { test } from 'node:test';
import assert from 'node:assert';
import { createHmac } from 'node:crypto';

process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.TELEGRAM_BOT_TOKEN = '123:TEST';
process.env.DATA_DIR = '/tmp/quanty-test-owner-' + process.pid;

const { isTelegramOwner, isDiscordOwner } = await import('../src/auth.ts');
const { buildReplies } = await import('../src/telegram.ts');

test('isTelegramOwner matches only the configured id', () => {
  assert.strictEqual(isTelegramOwner(6346641244), true);
  assert.strictEqual(isTelegramOwner('6346641244'), true);
  assert.strictEqual(isTelegramOwner(1), false);
  assert.strictEqual(isTelegramOwner(999), false);
});

test('isDiscordOwner is false when OWNER_DISCORD_ID is unset', () => {
  assert.strictEqual(isDiscordOwner('123'), false);
});

test('non-owner /status and /tasks look like unknown commands', () => {
  const unknown = '🤔 Не знаю такую команду. Есть: /start, /vote';
  for (const cmd of ['/status', '/tasks', '/secret']) {
    const r = buildReplies({ message: { text: cmd, chat: { id: 99 }, from: { id: 99 } } }, 'https://ex.test');
    assert.strictEqual(r[0].text, unknown, cmd);
  }
});

test('owner /status and /tasks are answered', () => {
  const status = buildReplies({ message: { text: '/status', chat: { id: 6346641244 }, from: { id: 6346641244 } } }, 'https://ex.test');
  assert.match(String(status[0].text), /Ноутбук/);
  assert.strictEqual(status[0].parse_mode, 'HTML');
  const tasks = buildReplies({ message: { text: '/tasks', chat: { id: 6346641244 }, from: { id: 6346641244 } } }, 'https://ex.test');
  assert.match(String(tasks[0].text), /Задач/);
});

function sign(fields: Record<string, string>) {
  const dc = Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update('123:TEST').digest();
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', secret).update(dc).digest('hex') }).toString();
}

test('initData of a stranger is valid but not owner', async () => {
  const { verifyInitData } = await import('../src/telegram.ts');
  const s = sign({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 42, first_name: 'X' }) });
  const u = verifyInitData(s);
  assert.deepStrictEqual(u, { id: 42, name: 'X' });
  assert.strictEqual(isTelegramOwner(u!.id), false);
  const owner = sign({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 6346641244, first_name: 'Q' }) });
  assert.strictEqual(isTelegramOwner(verifyInitData(owner)!.id), true);
});

test('/vote message is HTML with progress bars and escaped titles', async () => {
  const { addOption } = await import('../src/db.ts');
  addOption('<b>X</b> & co', 'd');
  const r = buildReplies({ message: { text: '/vote', chat: { id: 5 }, from: { id: 5 } } }, 'https://ex.test');
  assert.strictEqual(r[0].parse_mode, 'HTML');
  assert.match(String(r[0].text), /▱/);
  assert.match(String(r[0].text), /&lt;b&gt;X&lt;\/b&gt; &amp; co/);
  const kb = (r[0].reply_markup as any).inline_keyboard;
  assert.ok(kb.length >= 3 && kb[0][0].callback_data.startsWith('vote:'));
});

test('/start sends a photo with caption and web_app button', () => {
  const r = buildReplies({ message: { text: '/start', chat: { id: 5 }, from: { id: 5, first_name: 'A<' } } }, 'https://ex.test');
  assert.strictEqual(r[0].method, 'sendPhoto');
  assert.match(String(r[0].caption), /A&lt;/);
  assert.strictEqual((r[0].reply_markup as any).inline_keyboard[0][0].web_app.url, 'https://ex.test/app');
});

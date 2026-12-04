import { test } from 'node:test';
import assert from 'node:assert';

process.env.DATA_DIR = '/tmp/quanty-test-apology-' + process.pid;
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.GENERAL_CHAT_ID = '-1001';
process.env.ADMIN_CHAT_ID = '-1009';

const { db } = await import('../src/db.ts');
const { noteTelegramUser, setSanction, activeSanction, clearSanction } = await import('../src/moderation.ts');
const { logMod } = await import('../src/modlog.ts');
const a = await import('../src/apology-dm.ts');

let calls: { method: string; body: any }[] = [];
let replies: Record<string, (body: any) => any> = {};
const fake = async (method: string, body?: any) => {
  calls.push({ method, body: body || {} });
  return replies[method] ? replies[method](body) : { ok: true, result: { message_id: 9 } };
};
a._setApologyApi(fake);
const reset = () => { calls = []; replies = {}; };

const BAHT = 101, TIGER = 202, NOW = 1_700_000_100_000;

test('resolves @username from tg_users and display name from mod_log; clears local sanctions without unbanChatMember; sends the exact DM once', async () => {
  reset();
  noteTelegramUser({ id: BAHT, username: 'Bahtovar13', first_name: 'Bah' }, NOW);
  // Tigers Gold only appears in the mod log (false-positive ban on «себе»)
  logMod({ platform: 'tg', chatId: -1001, userId: TIGER, name: 'Tigers Gold', action: 'ban', reason: 'мат или 18+', word: 'себе', ts: NOW - 1000 });
  setSanction(BAHT, 'ban', 'мат или 18+', NOW + 14 * 86_400_000, NOW);
  assert.ok(activeSanction(BAHT, 'ban', NOW));

  const rows = await a.sendFalsePositiveApologies(NOW);
  const by = Object.fromEntries(rows.map(r => [r.username, r]));
  assert.strictEqual(by.bahtovar13.userId, BAHT);
  assert.strictEqual(by.bahtovar13.clearedSanction, true);
  assert.strictEqual(by.bahtovar13.dm, 'sent');
  assert.strictEqual(by.tigersgold.userId, TIGER);
  assert.strictEqual(by.tigersgold.dm, 'sent');
  assert.strictEqual(activeSanction(BAHT, 'ban', NOW), null);

  const sent = calls.filter(c => c.method === 'sendMessage');
  assert.strictEqual(sent.length, 2);
  assert.deepStrictEqual(sent.map(c => c.body.chat_id).sort(), [BAHT, TIGER].sort());
  for (const c of sent) {
    assert.strictEqual(c.body.text, a.APOLOGY_TEXT);
    assert.ok(!c.body.parse_mode);
  }
  assert.strictEqual(calls.filter(c => c.method === 'unbanChatMember' || c.method === 'banChatMember').length, 0);
  assert.ok(!sent.some(c => c.body.chat_id === -1001 || c.body.chat_id === -1009));

  // second run: no more DMs
  calls = [];
  const again = await a.sendFalsePositiveApologies(NOW + 1);
  assert.ok(again.every(r => r.dm === 'skipped'));
  assert.strictEqual(calls.length, 0);
});

test('403 (user never started the bot) is recorded and not retried; no alternate channel', async () => {
  // fresh kv: use a unique username by writing directly after clearing store via a new process is hard;
  // instead, insert a third lookup by temporarily sending to a new user through resolve + store isolation.
  // The production list is fixed; simulate 403 on first send for a stored user by resetting kv and users.
  db.exec(`DELETE FROM kv WHERE k = 'repair.false-positive-sebe-apology.v1'`);
  db.exec(`DELETE FROM tg_users; DELETE FROM tg_sanctions`);
  noteTelegramUser({ id: BAHT, username: 'bahtovar13', first_name: 'Bah' }, NOW);
  noteTelegramUser({ id: TIGER, username: 'tigersgold', first_name: 'Tigers', last_name: 'Gold' }, NOW);
  reset();
  replies.sendMessage = (body: any) => body.chat_id === BAHT
    ? { ok: false, error_code: 403, description: "Forbidden: bot can't initiate conversation with a user" }
    : { ok: true, result: { message_id: 10 } };
  const rows = await a.sendFalsePositiveApologies(NOW + 2);
  const by = Object.fromEntries(rows.map(r => [r.username, r]));
  assert.strictEqual(by.bahtovar13.dm, 'forbidden');
  assert.strictEqual(by.tigersgold.dm, 'sent');
  calls = [];
  delete replies.sendMessage;
  const again = await a.sendFalsePositiveApologies(NOW + 3);
  assert.strictEqual(again.find(r => r.username === 'bahtovar13')?.dm, 'skipped');
  assert.strictEqual(again.find(r => r.username === 'tigersgold')?.dm, 'skipped');
  assert.strictEqual(calls.length, 0);
});

test('unknown users are not messaged; lookup can succeed on a later run', async () => {
  db.exec(`DELETE FROM kv WHERE k = 'repair.false-positive-sebe-apology.v1'`);
  db.exec(`DELETE FROM tg_users; DELETE FROM mod_log`);
  reset();
  const first = await a.sendFalsePositiveApologies(NOW + 4);
  assert.ok(first.every(r => r.dm === 'no-id' && r.userId === null));
  assert.strictEqual(calls.length, 0);
  noteTelegramUser({ id: BAHT, username: 'bahtovar13', first_name: 'Bah' }, NOW);
  noteTelegramUser({ id: TIGER, username: 'tigersgold', first_name: 'Tigers', last_name: 'Gold' }, NOW);
  const second = await a.sendFalsePositiveApologies(NOW + 5);
  assert.ok(second.every(r => r.dm === 'sent'));
  assert.strictEqual(calls.filter(c => c.method === 'sendMessage').length, 2);
});

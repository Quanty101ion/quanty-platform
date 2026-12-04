import { test } from 'node:test';
import assert from 'node:assert';

process.env.DATA_DIR = '/tmp/quanty-test-antispam-' + process.pid;
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.GENERAL_CHAT_ID = '-1001';
process.env.ADMIN_CHAT_ID = '-1009';
process.env.TELEGRAM_BOT_ID = '777';
process.env.CHAT_ANTISPAM = '1';
process.env.CHAT_BADWORDS = '1';
process.env.BADWORD_NOTICE_SECONDS = '0';

const s = await import('../src/antispam.ts');
const b = await import('../src/badwords.ts');
const x = await import('../src/community-extras.ts');
const ml = await import('../src/modlog.ts');
const { db } = await import('../src/db.ts');

const GEN = -1001, ADM = -1009, OWNER = 6346641244, NOW = 1_700_000_000_000;
let calls: { method: string; body: any }[] = [];
let status = 'member';
const fake = async (method: string, body?: any) => { calls.push({ method, body: body || {} }); return { ok: true, result: { message_id: 600 + calls.length, status } }; };
s._setSpamApi(fake); b._setBadwordsApi(fake); x._setExtrasApi(fake);
const used = (k: string) => calls.filter(c => c.method === k);
const reset = () => { calls = []; status = 'member'; s._resetSpam(); b._resetBadwords(); db.exec('DELETE FROM mod_log; DELETE FROM badword_extra'); };
const msg = (uid: number, text: string, extra: any = {}) => ({ chat: { id: GEN, type: 'supergroup' }, message_id: 70, from: { id: uid, first_name: 'U' + uid }, text, ...extra });

test('flood: the same text 3 times in 2 minutes mutes, with reason and text; different texts are fine', async () => {
  reset();
  assert.ok(!await x.extrasMessage(msg(5, 'Купи!'), null, NOW));
  assert.ok(!await x.extrasMessage(msg(5, 'купи!'), null, NOW + 1000));
  assert.ok(!await x.extrasMessage(msg(5, 'что-то другое'), null, NOW + 1500));
  assert.ok(await x.extrasMessage(msg(5, 'КУПИ!'), null, NOW + 2000));
  assert.strictEqual(used('restrictChatMember')[0].body.until_date, Math.floor((NOW + 2000) / 1000) + 600);
  const chat = used('sendMessage').find(c => c.body.chat_id === GEN)!.body.text;
  assert.match(chat, /Причина: флуд/); assert.match(chat, /Reason: flood/); assert.match(chat, /«КУПИ!»/);
  assert.ok(used('sendMessage').some(c => c.body.chat_id === ADM && c.body.reply_markup));
  assert.strictEqual(ml.listModLog(1)[0].reason, 'флуд / flood');
  // spread out over time: no flood
  reset();
  for (let i = 0; i < 4; i++) assert.ok(!await x.extrasMessage(msg(6, 'привет'), null, NOW + i * 200_000));
});

test('mass mentions are removed with a warning; owner and admins skipped', async () => {
  reset();
  const ents = Array.from({ length: 5 }, (_, i) => ({ type: 'mention', offset: i * 3, length: 2 }));
  assert.ok(await x.extrasMessage(msg(7, '@a @b @c @d @e', { entities: ents }), null, NOW));
  assert.match(used('sendMessage').find(c => c.body.chat_id === GEN)!.body.text, /массовые упоминания \(5\)/);
  reset();
  assert.ok(!await x.extrasMessage(msg(OWNER, '@a @b @c @d @e', { entities: ents }), null, NOW));
  status = 'administrator';
  assert.ok(!await x.extrasMessage(msg(8, '@a @b @c @d @e', { entities: ents }), null, NOW));
  process.env.CHAT_ANTISPAM = '0';
  status = 'member';
  assert.ok(!await x.extrasMessage(msg(9, '@a @b @c @d @e', { entities: ents }), null, NOW));
  process.env.CHAT_ANTISPAM = '1';
});

test('newcomer with a strict word in the name is banned once (join arrives twice); the chat notice does not repeat the name', async () => {
  reset();
  const u = { id: 31, first_name: 'Pizdec', last_name: 'Bot', username: 'x' };
  await x.extrasMessage({ chat: { id: GEN }, new_chat_members: [u] }, null, NOW);
  await x.extrasChatMember({ chat: { id: GEN }, old_chat_member: { status: 'left', user: u }, new_chat_member: { status: 'member', user: u } }, NOW + 10);
  assert.strictEqual(used('banChatMember').length, 1);
  const chat = used('sendMessage').find(c => c.body.chat_id === GEN)!.body.text;
  assert.match(chat, /в имени · Слово: «Pizdec»/); assert.ok(!chat.includes('Pizdec Bot'));
  reset();
  await x.extrasMessage({ chat: { id: GEN }, new_chat_members: [{ id: 32, first_name: 'Анна' }] }, null, NOW);
  assert.strictEqual(used('banChatMember').length, 0);
});

test('/badword phrases: matched as whole words in order, punctuation ignored', () => {
  reset();
  assert.match(b.badwordCommand('add Продам   Аккаунт'), /Added/);
  assert.strictEqual(b.findBadWord('эй, ПРОДАМ, аккаунт дёшево'), 'продам аккаунт');
  assert.strictEqual(b.findBadWord('продам старый аккаунт'), null);
  assert.strictEqual(b.findBadWord('непродам аккаунт'), null);
  assert.strictEqual(s.mentionCount({ entities: [{ type: 'mention' }, { type: 'url' }], caption_entities: [{ type: 'text_mention' }] }), 2);
});

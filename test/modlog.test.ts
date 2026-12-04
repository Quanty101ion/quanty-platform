import { test } from 'node:test';
import assert from 'node:assert';

process.env.DATA_DIR = '/tmp/quanty-test-modlog-' + process.pid;
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.GENERAL_CHAT_ID = '-1001';
process.env.ADMIN_CHAT_ID = '-1009';
process.env.TELEGRAM_BOT_ID = '777';
process.env.CHAT_BADWORDS = '1';
process.env.CHAT_STOPWORDS = '1';
process.env.BADWORD_NOTICE_SECONDS = '0';

const ml = await import('../src/modlog.ts');
const b = await import('../src/badwords.ts');
const x = await import('../src/community-extras.ts');
const m = await import('../src/community-more.ts');
const { handleAdminMod } = await import('../src/admin-mod.ts');
const { db } = await import('../src/db.ts');

const GEN = -1001, ADM = -1009, OWNER = 6346641244, NOW = 1_700_000_000_000;
let calls: { method: string; body: any }[] = [];
const fake = async (method: string, body?: any) => { calls.push({ method, body: body || {} }); return { ok: true, result: { message_id: 900 + calls.length, status: 'member' } }; };
b._setBadwordsApi(fake); x._setExtrasApi(fake); m._setMoreApi(fake);
const used = (k: string) => calls.filter(c => c.method === k);
const reset = () => { calls = []; b._resetBadwords(); db.exec("DELETE FROM mod_log; DELETE FROM stopwords; DELETE FROM stop_strikes; DELETE FROM kv WHERE k LIKE 'mod.%'"); };
const gmsg = (uid: number, text: string) => ({ chat: { id: GEN, type: 'supergroup' }, message_id: 44, from: { id: uid, first_name: 'U' + uid }, text });
const owner = { id: OWNER, name: 'Q' };

test('settings: defaults, env, kv override with validation, reset to default', () => {
  reset();
  assert.strictEqual(ml.modSetting('ban_days'), 14);
  assert.strictEqual(ml.modSetting('notice_seconds'), 0); // env BADWORD_NOTICE_SECONDS
  assert.deepStrictEqual(ml.setModSetting('ban_days', 7), { ok: true, value: 7 });
  assert.strictEqual(ml.modSetting('ban_days'), 7);
  assert.strictEqual(ml.setModSetting('ban_days', 0).ok, false);
  assert.strictEqual(ml.setModSetting('ban_days', 1.5).ok, false);
  assert.strictEqual(ml.setModSetting('nope', 1).ok, false);
  ml.setModSetting('ban_days', 'default');
  assert.strictEqual(ml.modSetting('ban_days'), 14);
  assert.match(ml.modCommand(''), /ban_days/);
  assert.match(ml.modCommand('set mute1_min 5'), /mute1_min = <b>5<\/b>/);
  assert.match(ml.modCommand('set mute1_min 99999'), /⚠️/);
});

test('badword ban uses ban_days, logs reason + word, admin alert has an unban button', async () => {
  reset();
  ml.setModSetting('ban_days', 3);
  assert.ok(await x.extrasMessage(gmsg(7, 'ну пиздец'), null, NOW));
  assert.strictEqual(used('banChatMember')[0].body.until_date, Math.floor(NOW / 1000) + 3 * 86_400);
  const chatN = used('sendMessage').find(c => c.body.chat_id === GEN)!.body.text;
  assert.match(chatN, /бан на 3 дня/); assert.match(chatN, /banned for 3 days/);
  const adm = used('sendMessage').find(c => c.body.chat_id === ADM)!.body;
  assert.strictEqual(adm.reply_markup.inline_keyboard[0][0].callback_data, 'mu:b:7');
  const row = ml.listModLog(5)[0];
  assert.strictEqual(row.action, 'ban'); assert.strictEqual(row.word, 'пиздец'); assert.strictEqual(row.userId, '7');
});

test('stopword warn and mute are logged; mute steps follow settings', async () => {
  reset();
  m.stopCommand('add казино');
  ml.setModSetting('mute1_min', 5);
  await x.extrasMessage(gmsg(8, 'казино'), null, NOW);
  await x.extrasMessage(gmsg(8, 'казино'), null, NOW + 1000);
  assert.strictEqual(used('restrictChatMember')[0].body.until_date, Math.floor((NOW + 1000) / 1000) + 300);
  const acts = ml.listModLog(10).map(r => r.action).reverse();
  assert.deepStrictEqual(acts, ['warn', 'mute']);
  const mute = used('sendMessage').find(c => c.body.chat_id === ADM && /Мут/.test(c.body.text))!.body;
  assert.strictEqual(mute.reply_markup.inline_keyboard[0][0].callback_data, 'mu:m:8');
});

test('unban button: works for owner or from the admins chat, refused elsewhere; logged', async () => {
  reset();
  assert.ok(await m.moreCallback({ id: 'q1', data: 'mu:b:7', from: { id: 55 }, message: { chat: { id: -5 }, message_id: 1 } }));
  assert.strictEqual(used('unbanChatMember').length, 0);
  assert.match(used('answerCallbackQuery')[0].body.text, /Not allowed/);
  calls = [];
  assert.ok(await m.moreCallback({ id: 'q2', data: 'mu:b:7', from: { id: 55, first_name: 'Adm' }, message: { chat: { id: ADM }, message_id: 2 } }));
  assert.deepStrictEqual(used('unbanChatMember')[0].body, { chat_id: GEN, user_id: 7, only_if_banned: true });
  assert.strictEqual(used('editMessageReplyMarkup').length, 1);
  calls = [];
  assert.ok(await m.moreCallback({ id: 'q3', data: 'mu:m:8', from: { id: OWNER }, message: { chat: { id: OWNER }, message_id: 3 } }));
  assert.strictEqual(used('restrictChatMember')[0].body.permissions.can_send_messages, true);
  assert.deepStrictEqual(ml.listModLog(5).map(r => r.action), ['unmute', 'unban']);
  assert.strictEqual(await m.moreCallback({ id: 'q4', data: 'mu:x:1', from: { id: OWNER } }), false);
});

test('summary and digest lines count actions and top words; /modlog lists entries', () => {
  reset();
  ml.logMod({ action: 'ban', word: 'Плохо', ts: NOW });
  ml.logMod({ action: 'warn', word: 'плохо', ts: NOW + 1, platform: 'dc' });
  ml.logMod({ action: 'mute', word: 'другое', ts: NOW + 2 });
  ml.logMod({ action: 'ban', ts: NOW - 10 * 86_400_000 });
  const s = ml.modSummary(NOW - 1, NOW + 10);
  assert.strictEqual(s.total, 3);
  assert.deepStrictEqual(s.topWords[0], { word: 'плохо', n: 2 });
  assert.strictEqual(s.byPlatform.dc, 1);
  const lines = ml.modDigestLines(NOW - 1, NOW + 10).join('\n');
  assert.match(lines, /баны 1 · муты 1 · предупреждения 1/); assert.match(lines, /bans 1/); assert.match(lines, /«плохо» ×2/);
  assert.match(ml.modDigestLines(0, 1).join('\n'), /нарушений не было/);
  assert.match(ml.modlogCommand('2'), /последние 2/);
});

test('Mini App API: owner-only words editor, settings, log', () => {
  reset();
  assert.strictEqual(handleAdminMod('GET', '/api/admin/modlog', { id: 5 }, {})!.status, 403);
  assert.strictEqual(handleAdminMod('POST', '/api/admin/words', { id: 5 }, { list: 'stop', op: 'add', word: 'x' })!.status, 403);
  let r: any = handleAdminMod('POST', '/api/admin/words', owner, { list: 'stop', op: 'add', word: 'Реклама тут' });
  assert.strictEqual(r.status, 200);
  assert.ok(r.body.stop.some((w: any) => w.word === 'реклама тут'));
  r = handleAdminMod('POST', '/api/admin/words', owner, { list: 'bad', op: 'add', word: 'foobarxyz' });
  assert.ok(r.body.bad.some((w: any) => w.word === 'foobarxyz'));
  assert.ok(r.body.builtIn > 40 && !JSON.stringify(r.body).includes('пизд'));
  r = handleAdminMod('POST', '/api/admin/words', owner, { list: 'bad', op: 'remove', word: 'foobarxyz' });
  assert.ok(!r.body.bad.length);
  assert.strictEqual(handleAdminMod('POST', '/api/admin/words', owner, { list: 'zzz', op: 'add', word: 'a' })!.status, 400);
  assert.strictEqual(handleAdminMod('POST', '/api/admin/modsettings', owner, { key: 'ban_days', value: 30 })!.status, 200);
  assert.strictEqual(handleAdminMod('POST', '/api/admin/modsettings', owner, { key: 'ban_days', value: -1 })!.status, 400);
  r = handleAdminMod('GET', '/api/admin/modsettings', owner, {});
  assert.strictEqual(r.body.settings.find((s: any) => s.key === 'ban_days').value, 30);
  ml.logMod({ action: 'ban', word: 'w', ts: Date.now() });
  r = handleAdminMod('GET', '/api/admin/modlog', owner, {});
  assert.strictEqual(r.body.log.length, 1); assert.strictEqual(r.body.week.total, 1);
});

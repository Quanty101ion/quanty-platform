import { test } from 'node:test';
import assert from 'node:assert';

process.env.DATA_DIR = '/tmp/quanty-test-badwords-' + process.pid;
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.GENERAL_CHAT_ID = '-1001';
process.env.ADMIN_CHAT_ID = '-1009';
process.env.TELEGRAM_BOT_ID = '777';
process.env.CHAT_BADWORDS = '1';
process.env.CHAT_STOPWORDS = '1';
process.env.BADWORD_NOTICE_SECONDS = '0'; // delete the notice immediately in tests

const b = await import('../src/badwords.ts');
const x = await import('../src/community-extras.ts');
const m = await import('../src/community-more.ts');
const { db } = await import('../src/db.ts');

const GEN = -1001, ADM = -1009, OWNER = 6346641244;
let calls: { method: string; body: any }[] = [];
let replies: Record<string, (body: any) => any> = {};
const fake = async (method: string, body?: any) => {
  calls.push({ method, body: body || {} });
  return replies[method] ? replies[method](body) : { ok: true, result: { message_id: 700 + calls.length, status: 'member' } };
};
b._setBadwordsApi(fake);
x._setExtrasApi(fake);
m._setMoreApi(fake);
const used = (k: string) => calls.filter(c => c.method === k);
const reset = () => { calls = []; replies = {}; b._resetBadwords(); db.exec('DELETE FROM badword_extra; DELETE FROM stopwords'); };
const gmsg = (uid: number, text: string, extra: any = {}) => ({ chat: { id: GEN, type: 'supergroup' }, message_id: 44, from: { id: uid, first_name: 'U' + uid }, text, ...extra });
const NOW = 1_700_000_000_000;

test('seed count is a positive number and is not printed by list', () => {
  assert.ok(b.SEED_COUNT >= 40 && b.SEED_COUNT <= 200);
  const text = b.badwordCommand('list');
  assert.match(text, /built-in roots/);
  assert.match(text, new RegExp(String(b.SEED_COUNT)));
  // the list command does not dump the built-in roots themselves
  assert.doesNotMatch(text, /хуй|пизд|fuck|porn/i);
});

test('true positives: common mat and 18+ forms, prefixes, spoofing, separators, repeats', () => {
  const hits = [
    'иди нахуй', 'НаХуЙ!!!', 'похуй', 'охуеть', 'хуйня',
    'пиздец', 'распиздяй',
    'заебись', 'ебаный', 'еблан',
    'блядь', 'блять', 'ну бля',
    'мудак', 'сука', 'сукин сын',
    'порно', 'PORN', 'pornhub',
    'минет', 'трахать',
    'fuck you', 'FUCKING', 'f*ck', 'f.u.c.k',
    'shit', 'bitch', 'asshole', 'blowjob',
    'хуууй', 'х.у.й', 'х*й', 'xуй', 'huy', 'HUI',
    'pizdec', 'blyat',
    'вагина', 'пенис',
  ];
  for (const t of hits) assert.ok(b.isBadText(t), 'should hit: ' + t);
});

test('false positives: safe words from the brief, community words, lookalikes', () => {
  const safe = [
    'хлеб', 'оскорблять', 'употреблять', 'команда', 'психолог', 'страхуй', 'небеса',
    'подстрахуй', 'застрахуй', 'страховать', 'подстрахую',
    'мандарин', 'мандат', 'мандала',
    'анализ', 'аналитика', 'аналог',
    'трахея', 'трахеит', 'трактор',
    'херсон', 'херес',
    'закончить', 'окончание', 'кончить урок',
    'сосиска', 'член клуба',
    'хутор', 'хулиган', 'художник', 'худеть', 'хурма',
    'фембой', 'фурри', 'femboy', 'furry', 'Femboys', 'фурри-арт',
    'cocktail', 'cockpit', 'peacock',
    'class', 'pass', 'assistant', 'mass',
    'pussycat',
    'привет', 'как дела', 'новогодний арт', 'лиса',
    'себе', 'тебе', 'хлеба', 'хлеб', 'небо', 'ребенок', 'ребёнок',
    'оскорблять', 'употреблять', 'корабль', 'рубля', 'сабля', 'мебель', 'гребля', 'колебания',
  ];
  for (const t of safe) assert.ok(!b.isBadText(t), 'false positive: ' + t);
  assert.strictEqual(b.findBadWord('это себе не подходит'), null);
  assert.strictEqual(b.findBadWord('тебе написали'), null);
  assert.ok(b.isSafeToken('себе'));
  assert.ok(b.isSafeToken('ребёнок'));
});

test('empty and punctuation-only tokens never match', () => {
  for (const t of ['', '   ', '\t\n', '...', '!!!', '???', '—', '***', '.', '-', '_', '.,;:!?', '  ...  ']) {
    assert.strictEqual(b.findBadWord(t), null, 'empty/punct: ' + JSON.stringify(t));
    assert.ok(!b.isBadText(t), 'isBadText empty/punct: ' + JSON.stringify(t));
  }
});

test('obfuscated real swears still match; short ёб/еб is a whole token only', () => {
  for (const t of ['еб', 'ёб', 'ЁБ', 'ну ёб', 'х*й', 'f.u.c.k', 'f*ck', 'хуууй', 'xуй', 'huy', 'писдец']) {
    assert.ok(b.isBadText(t), 'should hit obfuscated/short: ' + t);
  }
  assert.ok(!b.isBadText('себе'));
  assert.ok(!b.isBadText('хлеб'));
  assert.ok(!b.isBadText('ребенок'));
});

test('punishment: delete, 14-day ban with until_date, bilingual notice auto-deleted, reason AND exact word in chat notice and admin alert; skips owner/admins/bots/channel', async () => {
  reset();
  replies.getChatMember = () => ({ ok: true, result: { status: 'member' } });
  assert.ok(await x.extrasMessage(gmsg(7, 'ну пиздец какой арт'), null, NOW));
  assert.strictEqual(used('deleteMessage')[0].body.message_id, 44);
  const ban = used('banChatMember')[0].body;
  assert.strictEqual(ban.chat_id, GEN);
  assert.strictEqual(ban.user_id, 7);
  assert.strictEqual(ban.until_date, Math.floor(NOW / 1000) + b.BADWORD_BAN_S);
  assert.strictEqual(b.BADWORD_BAN_S, 14 * 86_400);
  const notices = used('sendMessage');
  const chatN = notices.find(c => c.body.chat_id === GEN)!;
  const admN = notices.find(c => c.body.chat_id === ADM)!;
  assert.ok(chatN.body.text.indexOf('мат или 18+') < chatN.body.text.indexOf('profanity'));
  assert.match(chatN.body.text, /14/);
  assert.ok(admN.body.text.indexOf('14 дней') < admN.body.text.indexOf('14-day'));
  assert.ok(admN.body.text.includes('7'));
  // reason and the exact word are in both the chat notice and the admins-chat alert, RU and EN
  for (const t of [chatN.body.text, admN.body.text]) {
    assert.match(t, /Причина: мат или 18\+ · Слово: «пиздец»/);
    assert.match(t, /Reason: profanity or 18\+ language · Word: «пиздец»/);
  }
  // notice auto-deleted (delay 0 in tests)
  assert.ok(used('deleteMessage').some(c => c.body.message_id !== 44));
  // skips
  calls = [];
  await x.extrasMessage(gmsg(OWNER, 'пиздец'), null, NOW);
  await x.extrasMessage({ ...gmsg(8, 'пиздец'), from: { id: 8, is_bot: true } }, null, NOW);
  await x.extrasMessage({ ...gmsg(9, 'пиздец'), sender_chat: { id: -5 } }, null, NOW);
  replies.getChatMember = () => ({ ok: true, result: { status: 'administrator' } });
  await x.extrasMessage(gmsg(10, 'пиздец'), null, NOW);
  assert.strictEqual(used('banChatMember').length, 0);
  process.env.CHAT_BADWORDS = '0';
  replies.getChatMember = () => ({ ok: true, result: { status: 'member' } });
  await x.extrasMessage(gmsg(11, 'пиздец'), null, NOW);
  assert.strictEqual(used('banChatMember').length, 0);
  process.env.CHAT_BADWORDS = '1';
});

test('findBadWord returns the exact typed token (case kept, separators kept, punctuation trimmed, html-escaped in notices)', async () => {
  reset();
  assert.strictEqual(b.findBadWord('ну ПиЗдЕц!!! какой'), 'ПиЗдЕц');
  assert.strictEqual(b.findBadWord('смотри f.u.c.k это'), 'f.u.c.k');
  assert.strictEqual(b.findBadWord('х*й'), 'х*й');
  assert.strictEqual(b.findBadWord('привет как дела'), null);
  assert.strictEqual(b.findBadWord(''), null);
  b.badwordCommand('add foobarxyz');
  assert.strictEqual(b.findBadWord('смотрите Foobarxyz скорее'), 'Foobarxyz');
  assert.ok((b.findBadWord('а' .repeat(1) + 'хуй' + 'я'.repeat(80)) || '').length <= 40);
  assert.strictEqual(b.isBadText('иди нахуй'), true);
  // a hostile token cannot inject markup into the notice
  calls = [];
  replies.getChatMember = () => ({ ok: true, result: { status: 'member' } });
  await x.extrasMessage(gmsg(21, 'x <b>хуй</b>'), null, NOW);
  const t = used('sendMessage').find(c => c.body.chat_id === GEN)!.body.text;
  assert.doesNotMatch(t, /<b>хуй/);
});

test('strict list takes priority over a regular stopword (ban, not a warning)', async () => {
  reset();
  // "казино" is a regular stop word; a seeded mat word in the same message must ban
  await m.moreDm({ chat: { id: OWNER, type: 'private' }, message_id: 1, from: { id: OWNER, first_name: 'Q' }, text: '/stopword add казино' }, NOW);
  calls = [];
  replies.getChatMember = () => ({ ok: true, result: { status: 'member' } });
  await x.extrasMessage(gmsg(12, 'казино это пиздец'), null, NOW);
  assert.strictEqual(used('banChatMember').length, 1);
  assert.strictEqual(used('restrictChatMember').length, 0);
});

test('owner /badword in DM: add/remove/list custom roots, they also match; strangers cannot use it', async () => {
  reset();
  assert.strictEqual(await m.moreDm({ chat: { id: 5, type: 'private' }, message_id: 1, from: { id: 5, first_name: 'X' }, text: '/badword add foobarxyz' }, NOW), false);
  assert.ok(await m.moreDm({ chat: { id: OWNER, type: 'private' }, message_id: 1, from: { id: OWNER, first_name: 'Q' }, text: '/badword add Foobarxyz' }, NOW));
  assert.match(used('sendMessage')[0].body.text, /Added/);
  assert.ok(b.isBadText('смотрите foobarxyz скорее'));
  assert.ok(!b.isBadText('просто foo bar'));
  const listed = b.badwordCommand('list');
  assert.match(listed, /foobarxyz/);
  assert.match(listed, new RegExp(String(b.SEED_COUNT)));
  b.badwordCommand('remove foobarxyz');
  assert.ok(!b.isBadText('смотрите foobarxyz скорее'));
  assert.match(b.badwordCommand('add аб'), /3–40/);
});

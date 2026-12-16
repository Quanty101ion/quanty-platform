import { test } from 'node:test';
import assert from 'node:assert';

process.env.DATA_DIR = '/tmp/quanty-test-extras-' + process.pid;
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.GENERAL_CHAT_ID = '-1001';
process.env.TELEGRAM_BOT_ID = '777';
for (const k of ['CHAT_CAPTCHA', 'CHAT_RULES', 'DAILY_QUESTION', 'CHAT_ACTIVITY', 'ART_ANNOUNCE', 'CHAT_FAQ']) process.env[k] = '1';
process.env.ART_ANNOUNCE_DEBOUNCE_SECONDS = '0';

const x = await import('../src/community-extras.ts');
const { db } = await import('../src/db.ts');
const GEN = -1001, EN = -1005967983499, OWNER = 6346641244;
let calls: { method: string; body: any }[] = [];
let replies: Record<string, (b: any) => any> = {};
x._setExtrasApi(async (method, body) => { calls.push({ method, body: body || {} }); return (replies[method] ? replies[method](body) : { ok: true, result: { message_id: 500 + calls.length } }); });
const used = (m: string) => calls.filter(c => c.method === m);
const reset = () => { calls = []; replies = {}; x._resetFaqLimits(); x._resetArts(); db.exec('DELETE FROM chat_captcha; DELETE FROM act_daily; DELETE FROM act_total; DELETE FROM act_names; DELETE FROM chat_faq; DELETE FROM kv'); };
const msg = (uid: number, text: string, extra: any = {}) => ({ chat: { id: GEN, type: 'supergroup' }, message_id: 10, from: { id: uid, first_name: 'U' + uid }, text, ...extra });

test('captcha: restrict on join, button only for that user, timeout kicks with ban+unban', async () => {
  reset();
  const now = 1_000_000;
  await x.extrasMessage({ chat: { id: GEN }, new_chat_members: [{ id: 42, first_name: 'N' }, { id: 43, first_name: 'B', is_bot: true }] }, null, now);
  assert.strictEqual(used('restrictChatMember').length, 1);
  assert.strictEqual(used('restrictChatMember')[0].body.permissions.can_send_messages, false);
  const s = used('sendMessage')[0].body;
  assert.match(s.text, /Я не бот|нажми/); assert.match(s.text, /Press the button/);
  assert.ok(s.text.indexOf('нажми') < s.text.indexOf('Press'));
  assert.strictEqual(s.reply_markup.inline_keyboard[0][0].callback_data, 'cap:42');
  // second join event for the same person does nothing
  await x.extrasChatMember({ chat: { id: GEN }, old_chat_member: { status: 'left', user: { id: 42 } }, new_chat_member: { status: 'member', user: { id: 42 } } }, now);
  assert.strictEqual(used('restrictChatMember').length, 1);
  // someone else presses
  calls = [];
  assert.ok(await x.extrasCallback({ id: 'q1', data: 'cap:42', from: { id: 99 }, message: { chat: { id: GEN }, message_id: 501 } }));
  assert.strictEqual(used('restrictChatMember').length, 0);
  assert.match(used('answerCallbackQuery')[0].body.text, /не для тебя/);
  // right person
  calls = [];
  await x.extrasCallback({ id: 'q2', data: 'cap:42', from: { id: 42 }, message: { chat: { id: GEN }, message_id: 501 } });
  assert.strictEqual(used('restrictChatMember')[0].body.permissions.can_send_messages, true);
  assert.strictEqual(used('deleteMessage').length, 1);
  assert.strictEqual(await x.captchaSweep(now + 10 * 60_000), 0);
  // timeout
  reset();
  await x.extrasMessage({ chat: { id: GEN }, new_chat_members: [{ id: 50, first_name: 'T' }] }, null, now);
  calls = [];
  assert.strictEqual(await x.captchaSweep(now + 60_000), 0); // not yet
  assert.strictEqual(await x.captchaSweep(now + 121_000), 1);
  assert.deepStrictEqual(calls.map(c => c.method).slice(0, 2), ['banChatMember', 'unbanChatMember']);
});

test('captcha: no rights -> no captcha message; owner and other chats are skipped; flag off does nothing', async () => {
  reset();
  replies.restrictChatMember = () => ({ ok: false, description: 'not enough rights' });
  await x.extrasMessage({ chat: { id: GEN }, new_chat_members: [{ id: 60, first_name: 'N' }] }, null, 5);
  assert.strictEqual(used('sendMessage').length, 0);
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM chat_captcha').get()!.c, 0);
  reset();
  await x.extrasMessage({ chat: { id: GEN }, new_chat_members: [{ id: OWNER, first_name: 'O' }] }, null, 5);
  await x.extrasMessage({ chat: { id: -5 }, new_chat_members: [{ id: 61 }] }, null, 5);
  assert.strictEqual(calls.length, 0);
  process.env.CHAT_CAPTCHA = '0';
  await x.extrasMessage({ chat: { id: GEN }, new_chat_members: [{ id: 62, first_name: 'N' }] }, null, 5);
  assert.strictEqual(calls.length, 0);
  process.env.CHAT_CAPTCHA = '1';
});

test('rules: posted with URL buttons, pinned, old one removed, extra links from kv/env, https only', async () => {
  reset();
  process.env.RULES_LINKS = 'Сайт|https://example.com;Bad|http://nope';
  replies.getChat = (b: any) => ({ ok: true, result: b.chat_id === GEN ? { invite_link: 'https://t.me/+abc' } : { username: 'qchan' } });
  assert.match(await x.ownerExtrasCommand('/rules add Дискорд | https://discord.gg/zzz', { id: -1002, username: null }) as string, /Добавлено/);
  assert.match(await x.ownerExtrasCommand('/rules add Bad | http://x', null) as string, /Format/);
  const out = await x.ownerExtrasCommand('/rules', { id: -1002, username: 'qchan' });
  assert.match(out!, /закреплены/);
  const sent = used('sendMessage')[0].body;
  assert.ok(sent.text.indexOf('Правила') < sent.text.indexOf('rules'));
  const urls = sent.reply_markup.inline_keyboard.flat().map((b: any) => b.url);
  assert.deepStrictEqual(urls, ['https://t.me/qchan', 'https://t.me/+abc', 'https://t.me/+Na3d0QBU4ZUxODky', 'https://example.com', 'https://discord.gg/zzz']);
  assert.strictEqual(used('pinChatMessage').length, 1);
  calls = [];
  await x.ownerExtrasCommand('/rules', { id: -1002, username: 'qchan' });
  assert.strictEqual(used('deleteMessage').length, 1); // previous message replaced
  assert.match(await x.ownerExtrasCommand('/rules list', null) as string, /example\.com/);
  assert.match(await x.ownerExtrasCommand('/rules del 2', null) as string, /Удалено/);
  delete process.env.RULES_LINKS;
  // non-owner in the group cannot run it
  calls = [];
  await x.extrasMessage(msg(5, '/rules', { entities: [{ type: 'bot_command', offset: 0, length: 6 }] }), null, 5);
  assert.strictEqual(used('pinChatMessage').length, 0);
});

test('rules in the group: works without bot_command entity, with @bot, as anonymous admin or as the channel', async () => {
  const run = async (m: any, channel: any = { id: -1002, username: 'qchan' }) => {
    reset();
    replies.getChat = (b: any) => ({ ok: true, result: b.chat_id === GEN ? { invite_link: 'https://t.me/+abc' } : { username: 'qchan' } });
    const handled = await x.extrasMessage(m, channel, 5);
    return { handled, pinned: used('pinChatMessage').length, sent: used('sendMessage').length };
  };
  // owner typed /rules, Telegram did not attach entities (unregistered in this chat)
  let r = await run(msg(OWNER, '/rules'));
  assert.ok(r.handled && r.pinned === 1 && r.sent >= 1);
  // /rules@BotName
  r = await run(msg(OWNER, '/rules@QuantyFamilyBot', { entities: [{ type: 'bot_command', offset: 0, length: 22 }] }));
  assert.ok(r.handled && r.pinned === 1);
  // anonymous admin (GroupAnonymousBot + sender_chat = general chat)
  r = await run({
    chat: { id: GEN, type: 'supergroup' }, message_id: 10,
    from: { id: 1087968824, is_bot: true, first_name: 'Group', username: 'GroupAnonymousBot' },
    sender_chat: { id: GEN, type: 'supergroup', title: 'Чат' },
    text: '/rules',
  });
  assert.ok(r.handled && r.pinned === 1, 'anonymous admin must be able to /rules');
  // posted as the linked channel
  r = await run({
    chat: { id: GEN, type: 'supergroup' }, message_id: 10,
    from: { id: 136817688, is_bot: true, first_name: 'Channel', username: 'Channel_Bot' },
    sender_chat: { id: -1002, type: 'channel', title: 'Quanty family' },
    text: '/rules',
  });
  assert.ok(r.handled && r.pinned === 1, 'as-channel must be able to /rules');
  // a random bot or a sender_chat that is not ours stays silent
  r = await run({
    chat: { id: GEN, type: 'supergroup' }, message_id: 10,
    from: { id: 999, is_bot: true, first_name: 'Other' },
    sender_chat: { id: -555, type: 'channel' },
    text: '/rules',
  });
  assert.ok(r.handled && r.pinned === 0);
});

test('daily question: seasonal first (New Year in December), no repeats, poll limits, once per day, window', async () => {
  reset();
  const dec = Date.UTC(2026, 11, 3, 13, 0); // 18:00 Ekb
  const seen = new Set<string>();
  const newyear = x.QUESTIONS.filter((q: any) => q.theme === 'newyear').length;
  for (let i = 0; i < newyear; i++) { const q = x.pickQuestion(dec); assert.strictEqual(q.theme, 'newyear'); assert.ok(!seen.has(q.id)); seen.add(q.id); }
  const next = x.pickQuestion(dec); assert.strictEqual(next.theme, 'winter'); // New Year pool spent -> winter tier, still no repeat
  for (const q of x.QUESTIONS) {
    assert.ok(q.ru && q.en);
    if (q.options) { assert.ok(q.options.length >= 2 && q.options.length <= 10); assert.ok(`💬 ${q.ru} / ${q.en}`.length <= 300); for (const o of q.options) assert.ok(`${o.ru} / ${o.en}`.length <= 100, q.id); }
  }
  // everything spent -> pool restarts
  reset();
  const total = x.QUESTIONS.filter((q: any) => ['newyear', 'winter', 'any'].includes(q.theme)).length;
  const ids = new Set<string>();
  for (let i = 0; i < total; i++) ids.add(x.pickQuestion(dec).id);
  assert.strictEqual(ids.size, total);
  assert.ok(x.pickQuestion(dec));
  // post now
  reset();
  const r = await x.ownerExtrasCommand('/question', null, dec);
  assert.match(r!, /опубликован/);
  // the same question goes to both chats: the Russian chat first, then the English chat
  const qs = calls.filter(c => ['sendPoll', 'sendMessage'].includes(c.method));
  assert.strictEqual(qs.length, 2);
  assert.deepStrictEqual(qs.map(c => c.body.chat_id), [GEN, EN]);
  // a failed send gives the question back
  reset(); replies.sendMessage = () => ({ ok: false, description: 'boom' }); replies.sendPoll = () => ({ ok: false, description: 'boom' });
  assert.match(await x.ownerExtrasCommand('/question', null, dec) as string, /Не отправилось/);
  assert.strictEqual(kvUsed().length, 0);
});
const kvUsed = () => JSON.parse(((db.prepare("SELECT v FROM kv WHERE k = 'dq.used'").get() as any)?.v) || '[]');

test('daily question schedule: 18:00 Ekb, once a day, not after 6 h, config', async () => {
  reset();
  assert.deepStrictEqual(x.dailyConfig({ DAILY_QUESTION: '1', DAILY_QUESTION_AT: '9:30' }), { enabled: true, hour: 9, minute: 30 });
  assert.deepStrictEqual(x.dailyConfig({}), { enabled: false, hour: 18, minute: 0 });
  const at1759 = Date.UTC(2026, 11, 3, 12, 59), at1800 = Date.UTC(2026, 11, 3, 13, 0), late = Date.UTC(2026, 11, 3, 20, 0);
  await x.extrasTick(at1759); assert.strictEqual(calls.filter(c => ['sendPoll', 'sendMessage'].includes(c.method)).length, 0);
  await x.extrasTick(late); assert.strictEqual(calls.filter(c => ['sendPoll', 'sendMessage'].includes(c.method)).length, 0);
  await x.extrasTick(at1800); assert.strictEqual(calls.filter(c => ['sendPoll', 'sendMessage'].includes(c.method)).length, 2); // RU + EN chat
  await x.extrasTick(at1800 + 60_000); assert.strictEqual(calls.filter(c => ['sendPoll', 'sendMessage'].includes(c.method)).length, 2);
});

test('activity: counts people not bots, week vs all time, opt-out skipped, minimal data, weekly post Sunday', async () => {
  reset();
  const sun = Date.UTC(2026, 11, 6, 14, 0); // Sunday 19:00 Ekb
  const day = 86_400_000;
  const say = (uid: number, t: number, extra: any = {}) => x.extrasMessage(msg(uid, 'hello there', extra), null, t);
  for (let i = 0; i < 3; i++) await say(1, sun - day);
  for (let i = 0; i < 2; i++) await say(2, sun - 2 * day);
  await say(2, sun - 20 * day); await say(2, sun - 20 * day);
  await x.extrasMessage({ ...msg(3, 'x'), from: { id: 3, is_bot: true } }, null, sun - day);
  await x.extrasMessage({ ...msg(4, 'x'), sender_chat: { id: -9 } }, null, sun - day);
  await x.extrasMessage({ ...msg(5, 'x'), is_automatic_forward: true }, null, sun - day);
  await x.extrasMessage({ chat: { id: -77 }, message_id: 1, from: { id: 6, first_name: 'o' }, text: 'other chat' }, null, sun - day);
  db.prepare("INSERT INTO xp_optout (user_key, ts) VALUES ('tg:7', 1)").run?.();
  await say(7, sun - day);
  const w = x.topRows(GEN, 'week', sun), a = x.topRows(GEN, 'all', sun);
  assert.deepStrictEqual(w.map((r: any) => [r.user_id, r.n]), [[1, 3], [2, 2]]);
  assert.deepStrictEqual(a.map((r: any) => [r.user_id, r.n]), [[2, 4], [1, 3]]);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM act_daily').all()).includes('hello')); // no message text stored
  const html = x.topHtml(GEN, 'week', sun);
  assert.ok(html.indexOf('Самые активные') < html.indexOf('Most active'));
  // /chattop in the chat replies once a minute for non-owner
  calls = [];
  const cmd = (uid: number, t: number) => x.extrasMessage(msg(uid, '/chattop', { entities: [{ type: 'bot_command', offset: 0, length: 8 }] }), null, t);
  assert.ok(await cmd(1, sun)); assert.ok(await cmd(1, sun + 5000));
  assert.strictEqual(used('sendMessage').length, 1);
  // weekly post once (daily question off here so only the weekly post can be sent)
  process.env.DAILY_QUESTION = '0'; calls = [];
  await x.extrasTick(sun + 60_000); await x.extrasTick(sun + 120_000);
  assert.strictEqual(used('sendMessage').length, 1);
  assert.match(used('sendMessage')[0].body.text, /неделю/);
  // Monday: not a Sunday slot of its own, nothing new
  calls = [];
  await x.extrasTick(sun + day); assert.strictEqual(used('sendMessage').length, 0);
  process.env.DAILY_QUESTION = '1';
});

test('activity: empty week sends no weekly post', async () => {
  reset();
  process.env.DAILY_QUESTION = '0'; await x.extrasTick(Date.UTC(2026, 11, 13, 14, 5)); process.env.DAILY_QUESTION = '1';
  assert.strictEqual(used('sendMessage').length, 0);
});

test('art announce: debounced into one message with post links; non-art and bad urls ignored', async () => {
  reset();
  x.queueArtAnnounce('https://t.me/qchan/10'); x.queueArtAnnounce('https://t.me/qchan/11'); x.queueArtAnnounce('https://t.me/qchan/10');
  x.queueArtAnnounce('javascript:x'); x.queueArtAnnounce('http://t.me/a/1');
  assert.strictEqual(used('sendMessage').length, 0);
  assert.strictEqual(x._pendingArts().length, 3);
  await x.flushArtAnnounce();
  const sends = used('sendMessage');
  assert.strictEqual(sends.length, 1);
  assert.strictEqual(sends[0].body.chat_id, GEN);
  assert.deepStrictEqual(sends[0].body.reply_markup.inline_keyboard.flat().map((b: any) => b.url), ['https://t.me/qchan/10', 'https://t.me/qchan/11']);
  assert.ok(sends[0].body.text.indexOf('Новые арты') < sends[0].body.text.indexOf('New art'));
  process.env.ART_ANNOUNCE = '0'; x.queueArtAnnounce('https://t.me/qchan/12');
  assert.strictEqual(x._pendingArts().length, 0); process.env.ART_ANNOUNCE = '1';
  // the real hook
  const { emitArtPublished } = await import('../src/features.ts');
  emitArtPublished({ kind: 'vote', caption: '', url: 'https://t.me/qchan/99' });
  emitArtPublished({ kind: 'art', caption: '', url: 'https://t.me/qchan/98' });
  await new Promise(r => setTimeout(r, 20));
  assert.ok(calls.some(c => c.method === 'sendMessage' && JSON.stringify(c.body).includes('qchan/98')));
  assert.ok(!JSON.stringify(calls).includes('qchan/99'));
});

test('faq: owner edits, RU/EN keywords with endings, rate limits per chat and entry, owner and bots ignored', async () => {
  reset();
  assert.match(x.faqAdd('трейнер, trainer | Трейнеры лежат в Mini App').text, /Added #\d/);
  assert.match(x.faqAdd('как скачать | Ссылка в закрепе').text, /Добавлено/);
  assert.match(x.faqAdd('ab | no').text, /3–40/);
  assert.match(x.faqAdd('nothing').text, /Format/);
  const listed = await x.ownerExtrasCommand('/faq list', null) as string;
  assert.match(listed, /трейнер/); assert.match(listed, /FAQ/);
  const say = (uid: number, t: string, now: number, extra: any = {}) => x.extrasMessage(msg(uid, t, extra), null, now);
  await say(1, 'Где взять ТРЕЙНЕРА для игры?', 1_000_000);
  assert.strictEqual(used('sendMessage').length, 1);
  assert.strictEqual(used('sendMessage')[0].body.text, 'Трейнеры лежат в Mini App');
  assert.strictEqual(used('sendMessage')[0].body.reply_to_message_id, 10);
  await say(2, 'trainer pls', 1_000_000 + 5_000);  // chat gap
  assert.strictEqual(used('sendMessage').length, 1);
  await say(2, 'где trainer?', 1_000_000 + 60_000); // entry gap
  assert.strictEqual(used('sendMessage').length, 1);
  await say(2, 'Как скачать это?', 1_000_000 + 61_000); // other entry
  assert.strictEqual(used('sendMessage').length, 2);
  await say(2, 'ретрейнер', 1_000_000 + 900_000); // not a word start
  assert.strictEqual(used('sendMessage').length, 2);
  await say(OWNER, 'trainer', 1_000_000 + 2_000_000);
  await x.extrasMessage({ ...msg(9, 'trainer'), from: { id: 9, is_bot: true } }, null, 1_000_000 + 3_000_000);
  assert.strictEqual(used('sendMessage').length, 2);
  // html in answers is escaped
  x.faqAdd('xss | <b>hi</b>'); await say(3, 'xss', 1_000_000 + 4_000_000);
  assert.match(used('sendMessage').at(-1)!.body.text, /&lt;b&gt;/);
  assert.match(await x.ownerExtrasCommand('/faq remove 1', null) as string, /Удалено/);
  assert.match(await x.ownerExtrasCommand('/faq remove 1', null) as string, /Нет такой/);
  // faq from owner inside the general chat is accepted, from others ignored
  calls = [];
  await x.extrasMessage(msg(OWNER, '/faq list', { entities: [{ type: 'bot_command', offset: 0, length: 4 }] }), null, 5);
  assert.strictEqual(used('sendMessage').length, 1);
  calls = [];
  await x.extrasMessage(msg(8, '/faq add aaa | bbb', { entities: [{ type: 'bot_command', offset: 0, length: 4 }] }), null, 5);
  assert.strictEqual(x.faqList().some((f: any) => f.triggers.includes('aaa')), false);
});

test('flags off: nothing counted, nothing answered', async () => {
  reset();
  x.faqAdd('hello | hi');
  for (const k of ['CHAT_CAPTCHA', 'CHAT_RULES', 'DAILY_QUESTION', 'CHAT_ACTIVITY', 'ART_ANNOUNCE', 'CHAT_FAQ']) process.env[k] = '';
  await x.extrasMessage(msg(1, 'hello'), null, 5);
  await x.extrasTick(Date.UTC(2026, 11, 6, 14, 0));
  assert.strictEqual(calls.length, 0);
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM act_total').get()!.c, 0);
  assert.match(await x.ownerExtrasCommand('/rules', null) as string, /выключен/);
});


// ================= English chat: daily question, activity, /chattop, weekly top =================
const flagsOn = () => { for (const k of ['CHAT_CAPTCHA', 'CHAT_RULES', 'DAILY_QUESTION', 'CHAT_ACTIVITY', 'ART_ANNOUNCE', 'CHAT_FAQ']) process.env[k] = '1'; };
const enMsg = (uid: number, text: string, extra: any = {}) => ({ chat: { id: EN, type: 'supergroup' }, message_id: 20, from: { id: uid, first_name: 'E' + uid }, text, ...extra });

test('daily question in the English chat: English first there, Russian first in the general chat; one failed chat does not lose the question', async () => {
  reset(); flagsOn();
  const dec = Date.UTC(2026, 11, 3, 13, 0);
  const r = await x.postQuestion(dec);
  assert.ok(r.ok, r.text);
  assert.match(r.text, /RU \+ EN/);
  const qs = calls.filter(c => ['sendPoll', 'sendMessage'].includes(c.method));
  const ru = qs.find(c => c.body.chat_id === GEN)!.body, en = qs.find(c => c.body.chat_id === EN)!.body;
  if (ru.text) {
    assert.ok(ru.text.indexOf('Вопрос дня') < ru.text.indexOf('Question of the day'));
    assert.ok(en.text.indexOf('Question of the day') < en.text.indexOf('Вопрос дня'));
  } else {
    const [ruA, ruB] = ru.question.replace(/^💬 /, '').split(' / ');
    assert.strictEqual(en.question, `💬 ${ruB} / ${ruA}`.slice(0, 300));
    const [o1, o2] = ru.options[0].text.split(' / ');
    assert.strictEqual(en.options[0].text, `${o2} / ${o1}`.slice(0, 100));
  }
  // English chat fails, the Russian one works: still posted, the failure is reported
  reset();
  replies.sendMessage = b => b.chat_id === EN ? { ok: false, description: 'chat not found' } : { ok: true, result: { message_id: 1 } };
  replies.sendPoll = replies.sendMessage;
  const r2 = await x.postQuestion(dec);
  assert.ok(r2.ok); assert.match(r2.text, /EN: chat not found/);
  assert.strictEqual(kvUsed().length, 1);
  // the English question text alone
  const q = { id: 't', theme: 'any', ru: 'Привет?', en: 'Hello?' } as any;
  assert.ok(x.questionHtml(q, true).indexOf('Hello?') < x.questionHtml(q, true).indexOf('Привет?'));
  assert.ok(x.questionHtml(q).indexOf('Привет?') < x.questionHtml(q).indexOf('Hello?'));
});

test('English chat: activity counted under its own chat, /chattop answers there with its own top (English first), same XP reason as the Russian chat', async () => {
  reset(); flagsOn();
  const sun = Date.UTC(2026, 11, 6, 14, 0), day = 86_400_000;
  const prevXp = process.env.CHAT_XP; process.env.CHAT_XP = '1';
  for (let i = 0; i < 4; i++) await x.extrasMessage(enMsg(31, 'hi all'), null, sun - day);
  await x.extrasMessage(enMsg(32, 'hey'), null, sun - day);
  await x.extrasMessage({ ...enMsg(33, 'bot'), from: { id: 33, is_bot: true } }, null, sun - day);
  await x.extrasMessage(msg(1, 'привет'), null, sun - day);
  assert.deepStrictEqual(x.topRows(EN, 'week', sun).map((r: any) => [r.user_id, r.n]), [[31, 4], [32, 1]]);
  assert.deepStrictEqual(x.topRows(GEN, 'week', sun).map((r: any) => [r.user_id, r.n]), [[1, 1]]);
  const { getProfile } = await import('../src/community.ts');
  assert.strictEqual(getProfile('tg:31').xp, 2, 'the English chat gives tg_chat_message XP: 2 per message, 1 min cooldown (4 messages in the same minute = one award)');
  assert.strictEqual(getProfile('tg:32').xp, 2);
  process.env.CHAT_XP = prevXp ?? '';
  calls = [];
  const cmd = (uid: number, t: number) => x.extrasMessage(enMsg(uid, '/chattop', { entities: [{ type: 'bot_command', offset: 0, length: 8 }] }), null, t);
  assert.ok(await cmd(31, sun)); assert.ok(await cmd(31, sun + 5000));
  assert.strictEqual(used('sendMessage').length, 1, 'rate limited once a minute');
  const b = used('sendMessage')[0].body;
  assert.strictEqual(b.chat_id, EN);
  assert.ok(b.text.indexOf('Most active this week') < b.text.indexOf('Самые активные'));
  assert.match(b.text, /E31/); assert.doesNotMatch(b.text, /U1\b/);
  // the /chattop command itself is not counted as activity
  assert.strictEqual(x.topRows(EN, 'week', sun)[0].n, 4);
  // owner /chattop in DM shows both chats, the Russian one first
  const dm = await x.ownerExtrasCommand('/chattop', null, sun) as string;
  assert.ok(dm.indexOf('Русский чат') < dm.indexOf('English chat'));
  assert.match(dm, /U1/); assert.match(dm, /E31/);
});

test('weekly activity top goes to both chats, each with its own counts and language order, once a week', async () => {
  reset(); flagsOn();
  const sun = Date.UTC(2026, 11, 6, 14, 0), day = 86_400_000;
  await x.extrasMessage(msg(1, 'привет'), null, sun - day);
  await x.extrasMessage(enMsg(31, 'hi'), null, sun - day);
  process.env.DAILY_QUESTION = '0'; calls = [];
  await x.extrasTick(sun + 60_000); await x.extrasTick(sun + 120_000);
  process.env.DAILY_QUESTION = '1';
  const sent = used('sendMessage');
  assert.strictEqual(sent.length, 2);
  const ru = sent.find(c => c.body.chat_id === GEN)!.body.text, en = sent.find(c => c.body.chat_id === EN)!.body.text;
  assert.ok(ru.indexOf('Самые активные') < ru.indexOf('Most active')); assert.match(ru, /U1/); assert.doesNotMatch(ru, /E31/);
  assert.ok(en.indexOf('Most active') < en.indexOf('Самые активные')); assert.match(en, /E31/); assert.doesNotMatch(en, /U1/);
  // only the English chat had activity: only it gets a post
  reset();
  await x.extrasMessage(enMsg(31, 'hi'), null, sun + 6 * day);
  process.env.DAILY_QUESTION = '0'; calls = [];
  await x.extrasTick(sun + 7 * day + 60_000);
  process.env.DAILY_QUESTION = '1';
  assert.deepStrictEqual(used('sendMessage').map(c => c.body.chat_id), [EN]);
});

test('XP from both chats: one reason tg_chat_message, one cooldown and one daily cap per person (no second allowance)', async () => {
  reset(); flagsOn();
  const prevXp = process.env.CHAT_XP; process.env.CHAT_XP = '1';
  const { getProfile } = await import('../src/community.ts');
  const t0 = Date.UTC(2026, 11, 10, 6, 0), MIN = 60_000;
  // Russian chat, then the English chat 10 s later: the shared 1-minute cooldown blocks the second award
  await x.extrasMessage(msg(61, 'привет'), null, t0);
  await x.extrasMessage(enMsg(61, 'hi'), null, t0 + 10_000);
  assert.strictEqual(getProfile('tg:61').xp, 2);
  // after the cooldown the English chat gives the same 2 XP
  await x.extrasMessage(enMsg(61, 'hi again'), null, t0 + MIN + 1);
  assert.strictEqual(getProfile('tg:61').xp, 4);
  const { db: d2 } = await import('../src/db.ts');
  const reasons = (d2.prepare("SELECT reason, amount FROM xp_log WHERE user_key = 'tg:61'").all() as any[]).map(r => r.reason + ':' + r.amount);
  assert.deepStrictEqual(reasons, ['tg_chat_message:2', 'tg_chat_message:2']);
  // daily cap of the reason (30 awards a day) is shared: alternate chats every minute, 40 tries -> 30 awards
  for (let i = 0; i < 40; i++) await x.extrasMessage(i % 2 ? enMsg(62, 'm') : msg(62, 'м'), null, t0 + i * (MIN + 1));
  assert.strictEqual(getProfile('tg:62').xp, 60, '30 awards x 2 XP, not 30 per chat');
  // CHAT_XP off: no XP from either chat
  process.env.CHAT_XP = '';
  await x.extrasMessage(enMsg(63, 'hi'), null, t0); await x.extrasMessage(msg(63, 'hi'), null, t0 + 2 * MIN);
  assert.strictEqual(getProfile('tg:63').xp, 0);
  process.env.CHAT_XP = prevXp ?? '';
});

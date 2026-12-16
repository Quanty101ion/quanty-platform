import { test } from 'node:test';
import assert from 'node:assert';

process.env.DATA_DIR = '/tmp/quanty-test-more-' + process.pid;
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.GENERAL_CHAT_ID = '-1001';
process.env.ADMIN_CHAT_ID = '-1009';
process.env.TELEGRAM_BOT_ID = '777';
for (const k of ['CHAT_RANKS', 'CHAT_STOPWORDS', 'CHAT_STATS', 'BIRTHDAYS', 'ART_SUGGEST', 'CHAT_ACTIVITY', 'CHAT_CAPTCHA']) process.env[k] = '1';
process.env.CHAT_FAQ = ''; process.env.DAILY_QUESTION = ''; process.env.ART_ANNOUNCE = ''; process.env.CHAT_RULES = '';

const x = await import('../src/community-extras.ts');
const m = await import('../src/community-more.ts');
const { db } = await import('../src/db.ts');
const { subscribe } = await import('../src/features.ts');
const { handleAdminMod } = await import('../src/admin-mod.ts');
const GEN = -1001, ADM = -1009, OWNER = 6346641244;
let calls: { method: string; body: any }[] = [];
let replies: Record<string, (b: any) => any> = {};
const fake = async (method: string, body?: any) => { calls.push({ method, body: body || {} }); return replies[method] ? replies[method](body) : { ok: true, result: { message_id: 900 + calls.length } }; };
x._setExtrasApi(fake); m._setMoreApi(fake);
const used = (k: string) => calls.filter(c => c.method === k);
const reset = () => {
  calls = []; replies = {}; m._resetMore(); x._resetFaqLimits();
  db.exec('DELETE FROM act_daily; DELETE FROM act_total; DELETE FROM act_names; DELETE FROM chat_rank; DELETE FROM stopwords; DELETE FROM stop_strikes; DELETE FROM chat_events; DELETE FROM join_seen; DELETE FROM birthdays; DELETE FROM art_suggestions; DELETE FROM suggest_wait; DELETE FROM chat_captcha; DELETE FROM subscribers; DELETE FROM kv');
};
const gmsg = (uid: number, text: string, extra: any = {}) => ({ chat: { id: GEN, type: 'supergroup' }, message_id: 10, from: { id: uid, first_name: 'U' + uid }, text, ...extra });
const dm = (uid: number, text: string, extra: any = {}) => ({ chat: { id: uid, type: 'private' }, message_id: 5, from: { id: uid, first_name: 'U' + uid }, text, ...extra });
const NOW = Date.UTC(2026, 11, 3, 8, 0);

test('ranks: thresholds, seeded silently, one rank-up announcement per gap, label in /chattop and /chatrank', async () => {
  reset();
  assert.deepStrictEqual(m.rankThresholds({}), [50, 250, 1000]);
  assert.deepStrictEqual(m.rankThresholds({ RANK_THRESHOLDS: '10,20,30' } as any), [10, 20, 30]);
  assert.deepStrictEqual(m.rankThresholds({ RANK_THRESHOLDS: '30,20,10' } as any), [50, 250, 1000]);
  assert.deepStrictEqual([0, 49, 50, 249, 250, 999, 1000].map(m.rankIndex), [0, 0, 1, 1, 2, 2, 3]);
  // a long-time member already past 50 is not announced on his next message
  db.prepare('INSERT INTO act_total (chat_id, user_id, n) VALUES (?, 1, 80)').run(GEN);
  await x.extrasMessage(gmsg(1, 'hi there'), null, NOW);
  assert.strictEqual(used('sendMessage').length, 0);
  // a newcomer climbs to 50
  db.prepare('INSERT INTO act_total (chat_id, user_id, n) VALUES (?, 2, 49)').run(GEN);
  await x.extrasMessage(gmsg(2, 'hi there'), null, NOW);
  const s = used('sendMessage');
  assert.strictEqual(s.length, 1);
  assert.ok(s[0].body.text.indexOf('Свой') < s[0].body.text.indexOf('Regular'));
  // second climber within the gap: no announcement yet, retried later
  db.prepare('INSERT INTO act_total (chat_id, user_id, n) VALUES (?, 3, 49)').run(GEN);
  await x.extrasMessage(gmsg(3, 'hi there'), null, NOW + 5000);
  assert.strictEqual(used('sendMessage').length, 1);
  await x.extrasMessage(gmsg(3, 'again here'), null, NOW + 120_000);
  assert.strictEqual(used('sendMessage').length, 2);
  // /chatrank in the chat and in DM
  calls = [];
  await x.extrasMessage(gmsg(2, '/chatrank', { entities: [{ type: 'bot_command', offset: 0, length: 9 }] }), null, NOW + 200_000);
  assert.match(used('sendMessage')[0].body.text, /Свой/);
  assert.match(used('sendMessage')[0].body.text, /Activist/);
  calls = [];
  assert.ok(await m.moreDm(dm(2, '/chatrank'), NOW));
  assert.match(used('sendMessage')[0].body.text, /Твой ранг/);
  assert.match(x.topHtml(GEN, 'all', NOW), /🦊/);
  process.env.CHAT_RANKS = '0';
  assert.doesNotMatch(x.topHtml(GEN, 'all', NOW), /🦊/);
  assert.strictEqual(await m.moreDm(dm(2, '/chatrank'), NOW), false);
  process.env.CHAT_RANKS = '1';
});

test('stopwords: owner edits in DM only, delete + warn, repeat mutes, owner/admins/bots/channel posts skipped, word start match', async () => {
  reset();
  assert.ok(await m.moreDm(dm(OWNER, '/stopword add Казино'), NOW));
  assert.ok(await m.moreDm(dm(OWNER, '/stopword add  buy now '), NOW));
  assert.match(used('sendMessage').at(-1)!.body.text, /Added/);
  assert.strictEqual(await m.moreDm(dm(5, '/stopword add hack'), NOW), false); // stranger: not ours
  assert.deepStrictEqual(m.stopList().map((r: any) => r.word), ['казино', 'buy now']);
  assert.strictEqual(m.stopMatch('Лучшее КАЗИНО тут'), 'казино');
  assert.strictEqual(m.stopMatch('казиноподобный'), 'казино'); // word start, any ending
  assert.strictEqual(m.stopMatch('бизнесказино'), null);
  assert.strictEqual(m.stopMatch('BUY   now!!'), 'buy now');
  calls = [];
  replies.getChatMember = () => ({ ok: true, result: { status: 'member' } });
  assert.ok(await x.extrasMessage(gmsg(7, 'зайди в казино', { message_id: 33 }), null, NOW));
  assert.strictEqual(used('deleteMessage')[0].body.message_id, 33);
  const warnChat = used('sendMessage').find(c => c.body.chat_id === GEN)!.body.text;
  assert.match(warnChat, /Причина: запрещённое слово · Слово: «казино»/);
  assert.match(warnChat, /Reason: banned word · Word: «казино»/);
  const warnAdm = used('sendMessage').find(c => c.body.chat_id === ADM)!;
  assert.match(warnAdm.body.text, /Слово: «казино»/);
  assert.strictEqual(used('restrictChatMember').length, 0);
  // repeat -> mute 10 min
  calls = [];
  await x.extrasMessage(gmsg(7, 'казино опять'), null, NOW + 1000);
  assert.strictEqual(used('restrictChatMember')[0].body.until_date, Math.floor((NOW + 1000) / 1000) + 600);
  const muteChat = used('sendMessage').find(c => c.body.chat_id === GEN)!.body.text;
  assert.match(muteChat, /мут на 10 мин\.\nПричина: запрещённое слово · Слово: «казино»/);
  assert.match(muteChat, /Reason: banned word · Word: «казино»/);
  const muteAdm = used('sendMessage').find(c => c.body.chat_id === ADM)!;
  assert.match(muteAdm.body.text, /Слово: «казино»/);
  // third -> 1 h
  calls = [];
  await x.extrasMessage(gmsg(7, 'казино'), null, NOW + 2000);
  assert.strictEqual(used('restrictChatMember')[0].body.until_date, Math.floor((NOW + 2000) / 1000) + 3600);
  // a day later it starts over with a warning
  calls = [];
  await x.extrasMessage(gmsg(7, 'казино'), null, NOW + 3 * 86_400_000);
  assert.strictEqual(used('restrictChatMember').length, 0);
  // skipped: owner, admin, bot, as channel, other chat, no flag
  calls = [];
  await x.extrasMessage(gmsg(OWNER, 'казино'), null, NOW);
  await x.extrasMessage({ ...gmsg(8, 'казино'), from: { id: 8, is_bot: true } }, null, NOW);
  await x.extrasMessage({ ...gmsg(9, 'казино'), sender_chat: { id: -5 } }, null, NOW);
  assert.strictEqual(used('deleteMessage').length, 0);
  replies.getChatMember = () => ({ ok: true, result: { status: 'administrator' } });
  await x.extrasMessage(gmsg(10, 'казино'), null, NOW);
  assert.strictEqual(used('deleteMessage').length, 0);
  process.env.CHAT_STOPWORDS = '0';
  m._resetMore(); await x.extrasMessage(gmsg(11, 'казино'), null, NOW);
  assert.strictEqual(used('deleteMessage').length, 0);
  process.env.CHAT_STOPWORDS = '1';
  // list / remove
  assert.match(m.stopList().length + '', /2/);
  await m.moreDm(dm(OWNER, '/stopword remove казино'), NOW);
  assert.deepStrictEqual(m.stopList().map((r: any) => r.word), ['buy now']);
});

test('stats: joins once per person, captcha pass/fail, messages and active per day, owner-only read-only API', async () => {
  reset();
  const j = { chat: { id: GEN }, new_chat_members: [{ id: 21, first_name: 'A' }, { id: 22, first_name: 'B' }, { id: 23, is_bot: true }] };
  await x.extrasMessage(j, null, NOW);
  await x.extrasChatMember({ chat: { id: GEN }, old_chat_member: { status: 'left', user: { id: 21 } }, new_chat_member: { status: 'member', user: { id: 21 } } }, NOW); // same person again
  await x.captchaCallback({ id: 'q', data: 'cap:21', from: { id: 21 }, message: { chat: { id: GEN }, message_id: 1 } }, NOW + 60_000);
  await x.captchaSweep(NOW + 10 * 60_000); // 22 fails
  await x.extrasMessage(gmsg(21, 'hello world'), null, NOW + 11 * 60_000);
  await x.extrasMessage(gmsg(21, 'hello again'), null, NOW + 12 * 60_000);
  const st = m.chatStats(NOW + 13 * 60_000);
  const today = st.days.at(-1)!;
  assert.deepStrictEqual([today.joins, today.captchaPass, today.captchaFail, today.messages, today.active], [2, 1, 1, 2, 1]);
  assert.strictEqual(st.days.length, 14);
  assert.strictEqual(st.topWeek[0].n, 2);
  assert.ok(!JSON.stringify(st).includes('hello'));
  // API: owner only, GET only
  assert.strictEqual(handleAdminMod('GET', '/api/admin/chatstats', { id: 5 }, {})!.status, 403);
  assert.strictEqual(handleAdminMod('GET', '/api/admin/chatstats', null, {})!.status, 403);
  assert.strictEqual(handleAdminMod('GET', '/api/admin/chatstats', { id: OWNER }, {})!.status, 200);
  assert.strictEqual(handleAdminMod('POST', '/api/admin/chatstats', { id: OWNER }, {})!.status, 405);
  process.env.CHAT_STATS = '0';
  calls = []; db.exec('DELETE FROM chat_events');
  m.recordEvent('join', NOW, 99);
  assert.strictEqual(Number((db.prepare('SELECT COUNT(*) c FROM chat_events').get() as any).c), 0);
  process.env.CHAT_STATS = '1';
});

test('birthdays: opt-in in DM, only day+month stored, validation, off deletes, 10:00 greeting once, Feb 29', async () => {
  reset();
  assert.match(used('sendMessage').length + '', /0/);
  await m.moreDm(dm(31, '/birthday 3.12'), NOW);
  assert.match(used('sendMessage')[0].body.text, /Saved/);
  await m.moreDm(dm(32, '/birthday 31.02'), NOW);
  assert.match(used('sendMessage')[1].body.text, /Формат/);
  await m.moreDm(dm(33, '/birthday 29.02'), NOW);
  const cols = (db.prepare('PRAGMA table_info(birthdays)').all() as any[]).map(c => c.name);
  assert.deepStrictEqual(cols, ['user_id', 'day', 'month', 'name']); // no year
  assert.deepStrictEqual(m.parseBirthday('1.1'), { day: 1, month: 1 });
  assert.strictEqual(m.parseBirthday('00.01'), null); assert.strictEqual(m.parseBirthday('12.13'), null); assert.strictEqual(m.parseBirthday('1990'), null);
  const at = (h: number, mi = 0) => Date.UTC(2026, 11, 3, h - 5, mi); // Ekb time on 3 Dec 2026
  calls = [];
  await m.moreTick(at(9, 59)); assert.strictEqual(used('sendMessage').length, 0);
  await m.moreTick(at(10, 0));
  assert.strictEqual(used('sendMessage').length, 1);
  assert.strictEqual(used('sendMessage')[0].body.chat_id, GEN);
  assert.ok(used('sendMessage')[0].body.text.indexOf('С днём рождения') < used('sendMessage')[0].body.text.indexOf('Happy birthday'));
  assert.match(used('sendMessage')[0].body.text, /user\?id=31/);
  await m.moreTick(at(11)); assert.strictEqual(used('sendMessage').length, 1); // once a day
  // late (after the 6 h window) nothing
  reset(); await m.moreDm(dm(31, '/birthday 3.12'), NOW); calls = [];
  await m.moreTick(at(17)); assert.strictEqual(used('sendMessage').length, 0);
  // Feb 29 in a common year is greeted on 28 Feb
  reset(); await m.moreDm(dm(33, '/birthday 29.02'), NOW); calls = [];
  assert.deepStrictEqual(m.birthdaysOn_(Date.UTC(2027, 1, 28, 6)).map((u: any) => u.id), [33]);
  assert.deepStrictEqual(m.birthdaysOn_(Date.UTC(2028, 1, 28, 6)).map((u: any) => u.id), []);
  assert.deepStrictEqual(m.birthdaysOn_(Date.UTC(2028, 1, 29, 6)).map((u: any) => u.id), [33]);
  // off
  calls = [];
  await m.moreDm(dm(33, '/birthday off'), NOW);
  assert.match(used('sendMessage')[0].body.text, /удалена/);
  assert.strictEqual(Number((db.prepare('SELECT COUNT(*) c FROM birthdays').get() as any).c), 0);
  // flag off -> not ours
  process.env.BIRTHDAYS = '0'; assert.strictEqual(await m.moreDm(dm(33, '/birthday 1.1'), NOW), false); process.env.BIRTHDAYS = '1';
});

test('suggestions: subscribers only, rate limit, admin chat with buttons, approve goes to the owner (not the channel), user told', async () => {
  reset();
  const photo = (uid: number, cap = '') => dm(uid, '', { text: undefined, caption: cap || undefined, photo: [{ file_id: 'small' }, { file_id: 'BIG' }] });
  // not subscribed
  assert.ok(await m.moreDm(dm(41, '/suggest'), NOW));
  assert.match(used('sendMessage')[0].body.text, /\/subscribe/);
  subscribe(41);
  calls = [];
  assert.ok(await m.moreDm(dm(41, '/suggest'), NOW));
  assert.match(used('sendMessage')[0].body.text, /Пришли картинку/);
  // a plain photo without /suggest and without waiting is not ours
  assert.strictEqual(await m.moreDm(photo(42), NOW), false);
  calls = [];
  assert.ok(await m.moreDm(photo(41, 'мой лис'), NOW + 1000));
  const sp = used('sendPhoto')[0].body;
  assert.strictEqual(sp.chat_id, ADM);
  assert.strictEqual(sp.photo, 'BIG');
  assert.deepStrictEqual(sp.reply_markup.inline_keyboard[0].map((b: any) => b.callback_data), ['sg:ok:1', 'sg:no:1']);
  assert.match(sp.caption, /мой лис/);
  assert.strictEqual(used('sendPhoto').length, 1); // nothing else, nothing to a channel
  // rate limit: second right away
  calls = [];
  await m.moreDm(dm(41, '/suggest'), NOW + 2000);
  assert.match(used('sendMessage')[0].body.text, /Подожди/);
  // photo with the /suggest caption in one go for another subscriber
  subscribe(43); calls = [];
  assert.ok(await m.moreDm(photo(43, '/suggest красивый'), NOW));
  assert.strictEqual(used('sendPhoto').length, 1);
  // a stranger pressing from nowhere does nothing
  calls = [];
  assert.ok(await m.moreCallback({ id: 'c1', data: 'sg:ok:1', from: { id: 99 }, message: { chat: { id: -777 }, message_id: 8 } }));
  assert.strictEqual(used('sendPhoto').length, 0);
  assert.strictEqual((db.prepare('SELECT status FROM art_suggestions WHERE id = 1').get() as any).status, 'new');
  // an admin in the admins chat approves
  calls = [];
  await m.moreCallback({ id: 'c2', data: 'sg:ok:1', from: { id: 555, first_name: 'Adm' }, message: { chat: { id: ADM }, message_id: 8 } });
  assert.strictEqual(used('sendPhoto')[0].body.chat_id, OWNER);
  assert.match(used('sendPhoto')[0].body.caption, /вручную/);
  assert.ok(used('sendMessage').some(c => c.body.chat_id === 41 && /одобрен/.test(c.body.text)));
  assert.ok(!calls.some(c => String(c.body.chat_id) === '-1004428564359')); // never the channel
  // second press is a no-op
  calls = [];
  await m.moreCallback({ id: 'c3', data: 'sg:no:1', from: { id: OWNER }, message: { chat: { id: ADM }, message_id: 8 } });
  assert.strictEqual(used('sendMessage').length, 0);
  // reject
  calls = [];
  await m.moreCallback({ id: 'c4', data: 'sg:no:2', from: { id: OWNER }, message: { chat: { id: ADM }, message_id: 9 } });
  assert.ok(used('sendMessage').some(c => c.body.chat_id === 43 && /не подошёл/.test(c.body.text)));
  assert.strictEqual(used('sendPhoto').length, 0);
  // 3 per day for one user
  reset(); subscribe(44);
  for (let i = 0; i < 4; i++) { await m.moreDm(dm(44, '/suggest'), NOW + i * 700_000); await m.moreDm(photo(44), NOW + i * 700_000 + 1); }
  assert.strictEqual(Number((db.prepare('SELECT COUNT(*) c FROM art_suggestions').get() as any).c), 3);
  // no admin chat -> owner gets it
  reset(); subscribe(45); delete process.env.ADMIN_CHAT_ID; db.exec("DELETE FROM kv WHERE k = 'chat.admin'");
  await m.moreDm(dm(45, '/suggest'), NOW); calls = []; await m.moreDm(photo(45), NOW);
  assert.strictEqual(used('sendPhoto')[0].body.chat_id, OWNER);
  process.env.ADMIN_CHAT_ID = '-1009';
});


test('suggestions: the admins chat sees which community chat the person came from; unknown keeps the old caption', async () => {
  reset();
  const EN = -1005967983499;
  const photo = (uid: number, cap = '/suggest') => dm(uid, '', { text: undefined, caption: cap, photo: [{ file_id: 'BIG' + uid }] });
  const cap = () => used('sendPhoto').find(c => c.body.chat_id === ADM)!.body.caption as string;
  // activity in the English chat
  db.prepare('INSERT INTO act_total (chat_id, user_id, n) VALUES (?, ?, ?)').run(EN, 51, 5);
  subscribe(51); calls = [];
  assert.ok(await m.moreDm(photo(51), NOW));
  assert.match(cap(), /Из английского чата \/ From the English chat/);
  assert.strictEqual((db.prepare('SELECT source_chat s FROM art_suggestions WHERE user_id = 51').get() as any).s, 'en');
  // activity in the Russian general chat
  db.prepare('INSERT INTO act_total (chat_id, user_id, n) VALUES (?, ?, ?)').run(GEN, 52, 2);
  subscribe(52); calls = [];
  await m.moreDm(photo(52), NOW);
  assert.match(cap(), /Из русского чата \/ From the Russian chat/);
  // both chats
  db.prepare('INSERT INTO act_total (chat_id, user_id, n) VALUES (?, ?, ?)').run(GEN, 53, 1);
  db.prepare('INSERT INTO act_total (chat_id, user_id, n) VALUES (?, ?, ?)').run(EN, 53, 1);
  subscribe(53); calls = [];
  await m.moreDm(photo(53), NOW);
  assert.match(cap(), /В обоих чатах|обоих чатах/);
  // no activity: membership decides (getChatMember)
  subscribe(54); calls = [];
  replies.getChatMember = (b: any) => ({ ok: true, result: { status: b.chat_id === EN ? 'member' : 'left' } });
  await m.moreDm(photo(54), NOW);
  assert.match(cap(), /From the English chat/);
  assert.deepStrictEqual(used('getChatMember').map(c => c.body.chat_id).sort(), [EN, GEN].sort());
  // unknown: same caption as before, no label
  subscribe(55); calls = []; replies = {};
  replies.getChatMember = () => ({ ok: false, description: 'user not found' });
  await m.moreDm(photo(55), NOW);
  assert.doesNotMatch(cap(), /чата|chat/i);
  assert.match(cap(), /^💡 <b>Предложка #\d+<\/b> от U55 \(<code>55<\/code>\)\n\n🇬🇧 Art suggestion #\d+$/);
  // approve: the owner sees the label too, nothing is published
  const id = Number((db.prepare('SELECT id FROM art_suggestions WHERE user_id = 51').get() as any).id);
  calls = [];
  await m.moreCallback({ id: 'c9', data: `sg:ok:${id}`, from: { id: OWNER }, message: { chat: { id: ADM }, message_id: 8 } });
  const own = used('sendPhoto')[0].body;
  assert.strictEqual(own.chat_id, OWNER);
  assert.match(own.caption, /From the English chat/); assert.match(own.caption, /вручную/);
  assert.strictEqual(used('sendPhoto').length, 1);
});

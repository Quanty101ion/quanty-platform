import { test } from 'node:test';
import assert from 'node:assert';

process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.OWNER_DISCORD_ID = '555';
process.env.TELEGRAM_BOT_TOKEN = '888:TEST';
process.env.MONITOR_ALERTS = '0';
process.env.PUBLIC_URL = 'https://ex.test';
process.env.DATA_DIR = '/tmp/quanty-test-features-' + process.pid;

const OWNER = 6346641244;
const f = await import('../src/features.ts');
const { db, pollResults, castVote } = await import('../src/db.ts');
const { buildReplies, resolveIdea } = await import('../src/telegram.ts');
const ch = await import('../src/channel.ts');
const sc = await import('../src/schedule.ts');
const { buildAnnouncement } = await import('../src/notify.ts');
const dl = await import('../src/discord-logic.ts');

const msg = (text: string, from = 5, extra: any = {}) => ({ message: { message_id: 1, text, chat: { id: from, type: 'private' }, from: { id: from, first_name: 'Аня' }, ...extra } });
const replies = (u: any) => buildReplies(u, 'https://ex.test').filter(c => !c.optional);
const DAY = 86_400_000;
const T = Date.parse('2026-11-29T10:00:00Z'); // 15:00 Yekaterinburg, Sunday

test('weekly stats: per-day buckets in Yekaterinburg time, unique participants, leader', () => {
  db.exec('DELETE FROM vote_log; DELETE FROM votes');
  const [a, b] = pollResults().options;
  const ins = db.prepare('INSERT INTO vote_log (ts, user_key, option_id) VALUES (?, ?, ?)');
  ins.run(T - 10 * DAY, 'tg:1', a.id);            // outside the week
  ins.run(T - 6 * DAY, 'tg:1', a.id);             // first day of the window
  ins.run(T - 3 * DAY, 'tg:2', b.id);
  ins.run(T - 3 * DAY + 1000, 'tg:2', a.id);      // changed mind: 2 events, 1 participant
  ins.run(T - 1000, 'tg:3', a.id);
  ins.run(Date.parse('2026-11-29T20:00:00Z'), 'tg:9', a.id); // 01:00 next local day = in the future relative to T: excluded
  const mark = Number((db.prepare('SELECT MAX(id) m FROM vote_log').get() as any).m);
  castVote('tg:1', a.id, 'x'); castVote('tg:2', a.id, 'y'); castVote('tg:3', b.id, 'z');
  db.prepare("DELETE FROM vote_log WHERE id > ?").run(mark); // drop castVote's "now" rows from the test timeline
  const s = f.weekStats(T);
  assert.strictEqual(s.days.length, 7);
  assert.strictEqual(s.total, 4);
  assert.strictEqual(s.unique, 3);
  assert.strictEqual(s.days[0].votes, 1);
  assert.strictEqual(s.days[6].votes, 1);
  assert.strictEqual(s.days.reduce((n, d) => n + d.votes, 0), 4);
  assert.strictEqual(s.days[6].label, 'Вс');
  assert.strictEqual(s.leader!.title, a.title); // 2 current votes vs 1
  assert.match(f.statsHtml(s), /Всего голосов: <b>4<\/b>/);
});

test('castVote records a timestamped event (Mini App / channel / Discord all share it)', () => {
  const before = Number((db.prepare('SELECT COUNT(*) c FROM vote_log').get() as any).c);
  castVote('dc:42', pollResults().options[0].id, 'D');
  assert.strictEqual(Number((db.prepare('SELECT COUNT(*) c FROM vote_log').get() as any).c), before + 1);
});

test('/stats is owner-only in Telegram', () => {
  assert.match(String(replies(msg('/stats', OWNER))[0].text), /Голоса за неделю/);
  assert.match(String(replies(msg('/stats', 5))[0].text), /Не знаю такую команду/);
});

test('/subscribe and /unsubscribe work in private chats only', () => {
  assert.match(String(replies(msg('/subscribe'))[0].text), /Готово/);
  assert.strictEqual(f.isSubscribed(5), true);
  assert.match(String(replies(msg('/subscribe'))[0].text), /уже подписан/);
  assert.match(String(replies(msg('/unsubscribe'))[0].text), /отключены/);
  assert.strictEqual(f.isSubscribed(5), false);
  const grp = replies({ message: { message_id: 1, text: '/subscribe', chat: { id: -9, type: 'supergroup' }, from: { id: 6 } } });
  assert.match(String(grp[0].text), /в личку/);
  assert.strictEqual(f.isSubscribed(6), false);
});

test('broadcast: only subscribers, <=25 msg/s pacing, 403 removes, 429 waits and retries, other errors keep the subscriber', async () => {
  db.exec('DELETE FROM subscribers');
  for (const id of [101, 102, 103, 104, 105]) f.subscribe(id);
  const sleeps: number[] = []; const sent: number[] = []; let n429 = 0;
  f._setSleep(async ms => { sleeps.push(ms); });
  f._setApi(async (_m, body: any) => {
    sent.push(body.chat_id);
    if (body.chat_id === 102) return { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' };
    if (body.chat_id === 103 && n429++ === 0) return { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 2 } };
    if (body.chat_id === 104) return { ok: false, error_code: 500, description: 'Internal' };
    return { ok: true, result: {} };
  });
  const r = await f.broadcast(uid => ({ method: 'sendMessage', body: { chat_id: uid, text: 'hi' } }));
  assert.deepStrictEqual(r, { sent: 3, removed: 1, failed: 1 });
  assert.strictEqual(f.isSubscribed(102), false);
  assert.strictEqual(f.isSubscribed(104), true);
  assert.ok(sleeps.includes(2200), 'waited retry_after');
  assert.strictEqual(sleeps.filter(s => s === 40).length, 5); // 1000/25 ms between messages
  assert.ok(!sent.includes(5) && !sent.includes(6)); // never messaged non-subscribers
});

test('announcement texts: art with photo/caption and Mini App button; vote announcement', () => {
  const art = buildAnnouncement({ kind: 'art', caption: 'Кванти <в> космосе', fileId: 'FID', url: 'https://t.me/c/1/2' }, 7);
  assert.strictEqual(art.method, 'sendPhoto');
  assert.strictEqual(art.body.photo, 'FID');
  assert.match(String(art.body.caption), /Кванти &lt;в&gt; космосе/);
  const kb = (art.body.reply_markup as any).inline_keyboard;
  assert.strictEqual(kb[0][0].web_app.url, 'https://ex.test/app');
  assert.strictEqual(kb[1][0].url, 'https://t.me/c/1/2');
  assert.match(String(art.body.caption), /unsubscribe/);
  const vote = buildAnnouncement({ kind: 'vote', caption: '', url: '' }, 7);
  assert.strictEqual(vote.method, 'sendMessage');
  assert.match(String(vote.body.text), /Новое голосование/);
});

test('publishing an art from the queue notifies subscribers (and only them)', async () => {
  db.exec('DELETE FROM subscribers'); f.subscribe(201); f.subscribe(202);
  const toSubs: any[] = [];
  f._setSleep(async () => {});
  f._setApi(async (m, body: any) => { toSubs.push({ m, body }); return { ok: true, result: {} }; });
  ch._setApi(async (m: string, body: any = {}) => {
    if (m === 'sendPhoto') return { ok: true, result: { message_id: 77, photo: [{ file_id: 's' }, { file_id: 'BIGFILE' }] } };
    if (m === 'sendMessage') return { ok: true, result: { message_id: 78 } };
    if (m === 'getChat') return { ok: true, result: { id: -1001, type: 'channel', title: 'C', username: 'c' } };
    if (m === 'getChatMember') return { ok: true, result: { status: 'administrator', can_post_messages: true, can_edit_messages: true } };
    return { ok: true, result: true };
  });
  await ch.handleChannelUpdate({ message: { message_id: 1, text: '/linkchannel @c', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
  const when = Date.now() - 1000;
  db.prepare("INSERT INTO scheduled_posts (photo_file_id, caption, run_at, status, created_at) VALUES ('X', 'новый', ?, 'pending', ?)").run(when, when);
  assert.strictEqual(await sc.runDue(ch.scheduleCtx(), Date.now()), 1);
  await new Promise(r => setTimeout(r, 50));
  const photos = toSubs.filter(x => x.m === 'sendPhoto');
  assert.deepStrictEqual(photos.map(x => x.body.chat_id).sort(), [201, 202]);
  assert.strictEqual(photos[0].body.photo, 'BIGFILE');
});

test('ideas: validation, per-user limits, duplicates', () => {
  db.exec('DELETE FROM ideas');
  assert.strictEqual(f.addIdea('tg', 'tg:1', 'A', 'ok').ok, false);                       // too short
  assert.strictEqual(f.addIdea('tg', 'tg:1', 'A', 'x'.repeat(201)).ok, false);           // too long
  const t0 = Date.now();
  assert.strictEqual(f.addIdea('tg', 'tg:1', 'A', 'Кванти в космосе', t0).ok, true);
  assert.strictEqual(f.addIdea('tg', 'tg:1', 'A', 'кванти В космосе', t0 + 1).ok, false); // duplicate
  assert.strictEqual(f.addIdea('tg', 'tg:1', 'A', 'Идея два', t0 + 2).ok, true);
  assert.strictEqual(f.addIdea('tg', 'tg:1', 'A', 'Идея три', t0 + 3).ok, true);
  const r = f.addIdea('tg', 'tg:1', 'A', 'Идея четыре', t0 + 4);
  assert.strictEqual(r.ok, false); assert.match((r as any).error, /3 идеи в сутки/);
  assert.strictEqual(f.addIdea('tg', 'tg:2', 'B', 'Идея четыре', t0 + 5).ok, true);       // other user is fine
  assert.strictEqual(f.addIdea('tg', 'tg:1', 'A', 'Идея пять', t0 + DAY + 10).ok, true);  // next day
});

test('/idea: text goes to the owner with accept/reject buttons; force-reply flow; accept creates a poll option and tells the author', () => {
  db.exec('DELETE FROM ideas');
  const r = replies(msg('/idea Кванти<на> луне', 33));
  assert.match(String(r[0].text), /Спасибо за идею/);
  const note = r[1] as any;
  assert.strictEqual(note.chat_id, OWNER);
  assert.match(note.text, /Кванти&lt;на&gt; луне/);
  const kb = note.reply_markup.inline_keyboard[0];
  assert.match(kb[0].callback_data, /^idea:\d+:ok$/); assert.match(kb[1].callback_data, /^idea:\d+:no$/);
  // no text -> ForceReply prompt, then reply
  const prompt = replies(msg('/idea', 34))[0] as any;
  assert.ok(prompt.reply_markup.force_reply);
  const viaReply = replies(msg('Кванти на пляже ночью', 34, { reply_to_message: { message_id: 5, text: prompt.text } }));
  assert.match(String(viaReply[0].text), /Спасибо за идею/);
  // owner presses "В голосование"
  const id = Number(/idea:(\d+):ok/.exec(kb[0].callback_data)![1]);
  const before = pollResults().options.length;
  const cb = (uid: number, data: string) => ({ callback_query: { id: 'q', data, from: { id: uid }, message: { chat: { id: uid }, message_id: 9 } } });
  assert.strictEqual(replies(cb(5, `idea:${id}:ok`)).length, 1);             // non-owner: just an empty ack
  assert.strictEqual(pollResults().options.length, before);
  const done = buildReplies(cb(OWNER, `idea:${id}:ok`), 'https://ex.test');
  assert.strictEqual(pollResults().options.length, before + 1);
  assert.ok(pollResults().options.some(o => o.title === 'Кванти<на> луне'));
  assert.match(String(done[1].text), /Добавлено в голосование/);
  assert.strictEqual((done[2] as any).chat_id, 33);                            // author notified (optional call)
  assert.match(String(replies(cb(OWNER, `idea:${id}:ok`))[0].text), /Уже обработано/); // double press
  // reject path
  const id2 = (f.listIdeas().find((i: any) => i.status === 'new') as any).id;
  const rej = replies(cb(OWNER, `idea:${id2}:no`));
  assert.match(String(rej[1].text), /Отклонено/);
  assert.strictEqual(pollResults().options.length, before + 1);
  assert.strictEqual(resolveIdea(id2, true), null);
});

test('Discord: /vote buttons with percentages and dc:<id> keys; owner-only /status /tasks /setchannel; /idea; /stats', async () => {
  const deps = { notifyIdea: async (i: any) => { notified.push(i); } };
  const notified: any[] = [];
  const v: any = await dl.handleCommand({ name: 'vote', userId: '1', userName: 'u' }, deps);
  assert.ok(v.components[0].components[0].custom_id.startsWith('vote:'));
  assert.match(v.components[0].components[0].label, /%/);
  const optId = pollResults().options[0].id;
  const upd: any = dl.handleButton(`vote:${optId}`, '777', 'dcuser');
  assert.ok(db.prepare("SELECT 1 FROM votes WHERE user_key = 'dc:777' AND option_id = ?").get(optId));
  assert.ok(upd.embeds[0].description.includes('%'));
  assert.strictEqual(dl.handleButton('nope', '1', 'u'), null);
  for (const name of ['status', 'tasks', 'setchannel']) {
    const r: any = await dl.handleCommand({ name, userId: '1', userName: 'u' }, deps);
    assert.strictEqual(r.ephemeral, true); assert.match(r.content, /Не знаю такую команду/);
  }
  const st: any = await dl.handleCommand({ name: 'status', userId: '555', userName: 'owner' }, deps);
  assert.match(st.content, /Ноутбук/);
  assert.strictEqual(dl.crosspostChannelId(), null);
  const sc1: any = await dl.handleCommand({ name: 'setchannel', userId: '555', userName: 'o', channelId: '9001', currentChannelId: '1' }, deps);
  assert.match(sc1.content, /9001/); assert.strictEqual(dl.crosspostChannelId(), '9001');
  const i1: any = await dl.handleCommand({ name: 'idea', userId: '8', userName: 'dcu', text: 'Кванти в аниме' }, deps);
  assert.strictEqual(i1.ephemeral, true); assert.strictEqual(notified.length, 1); assert.strictEqual(notified[0].source, 'dc');
  const i2: any = await dl.handleCommand({ name: 'idea', userId: '8', userName: 'dcu', text: 'ок' }, deps);
  assert.match(i2.content, /коротко/);
  const stats: any = await dl.handleCommand({ name: 'stats', userId: '1', userName: 'u' }, deps);
  assert.match(stats.embeds[0].title, /Голоса за неделю/);
  const cp: any = dl.crosspostPayload({ kind: 'art', caption: 'арт', url: 'https://t.me/x/1' }, true);
  assert.strictEqual(cp.embeds[0].image.url, 'attachment://art.jpg');
  assert.match(dl.inviteUrl('123'), /client_id=123&scope=bot%20applications\.commands&permissions=268553216/);
  assert.deepStrictEqual(dl.COMMANDS.map(c => c.name), ['vote', 'idea', 'stats', 'status', 'tasks', 'rank', 'top', 'link', 'xp', 'setlevelchannel', 'setchannel', 'polls', 'poll', 'ideas', 'contest', 'entry', 'site']);
});

test('/start in a private chat stores a DM subscriber (id, username, name, started_at, source)', () => {
  const t0 = 1_700_000_000_000;
  const start = (text: string, from: any, chat: any = { id: from.id, type: 'private' }) =>
    replies({ message: { message_id: 1, text, chat, from } });
  db.exec('DELETE FROM subscribers');
  const from = { id: 501, first_name: 'Тигр', last_name: 'Gold', username: 'TigersGold' };
  const r = start('/start channel', from);
  const photo = r.find(c => c.method === 'sendPhoto')!;
  assert.match(String(photo.caption), /Готово/);
  assert.match(String(photo.caption), /You're subscribed/);
  assert.match(String(photo.caption), /invite you back/);
  assert.ok(String(photo.caption).length <= 1024);
  const row = f.getSubscriber(501)!;
  assert.strictEqual(row.user_id, 501);
  assert.strictEqual(row.username, 'TigersGold');
  assert.strictEqual(row.name, 'Тигр Gold');
  assert.strictEqual(row.source, 'channel');
  assert.ok(row.started_at > 0);
  // second /start refreshes profile but keeps started_at
  db.prepare('UPDATE subscribers SET created_at = ? WHERE user_id = 501').run(t0);
  start('/start channel', { id: 501, first_name: 'Tiger', username: 'TigersGold' });
  const again = f.getSubscriber(501)!;
  assert.strictEqual(again.started_at, t0);
  assert.strictEqual(again.name, 'Tiger');
  assert.strictEqual(again.source, 'channel');
  assert.strictEqual(f.isSubscribed(501), true);
});

test('/start without payload and /start vote also subscribe in private chats; groups do not', () => {
  db.exec('DELETE FROM subscribers WHERE user_id IN (502, 503, 504)');
  replies({ message: { message_id: 1, text: '/start', chat: { id: 502, type: 'private' }, from: { id: 502, first_name: 'Аня', username: 'anya' } } });
  const plain = f.getSubscriber(502)!;
  assert.strictEqual(plain.source, 'start');
  assert.strictEqual(plain.username, 'anya');
  assert.strictEqual(plain.name, 'Аня');
  const cap = replies({ message: { message_id: 1, text: '/start', chat: { id: 502, type: 'private' }, from: { id: 502, first_name: 'Аня' } } }).find(c => c.method === 'sendPhoto')!;
  assert.match(String(cap.caption), /Подписка на личку включена/);
  assert.match(String(cap.caption), /You're subscribed to DMs/);
  assert.ok(String(cap.caption).length <= 1024);
  replies({ message: { message_id: 1, text: '/start vote', chat: { id: 503, type: 'private' }, from: { id: 503, first_name: 'Боря' } } });
  assert.strictEqual(f.getSubscriber(503)!.source, 'vote');
  replies({ message: { message_id: 1, text: '/start channel', chat: { id: -9, type: 'supergroup' }, from: { id: 504, first_name: 'Группа', username: 'grp' } } });
  assert.strictEqual(f.getSubscriber(504), null);
  assert.strictEqual(f.isSubscribed(504), false);
});

test('subscribe(id) without a profile still works; 403 broadcast marks the user unsubscribed', async () => {
  db.exec('DELETE FROM subscribers');
  assert.strictEqual(f.subscribe(601), true);
  const row = f.getSubscriber(601)!;
  assert.strictEqual(row.username, '');
  assert.strictEqual(row.name, '');
  assert.strictEqual(row.source, 'subscribe');
  f.subscribe(602, { username: '@Bahtovar13', name: 'Бахтовар', source: 'channel', now: 42 });
  assert.deepStrictEqual(f.getSubscriber(602), { user_id: 602, username: 'Bahtovar13', name: 'Бахтовар', started_at: 42, source: 'channel' });
  f._setSleep(async () => {});
  f._setApi(async (_m, body: any) => body.chat_id === 602
    ? { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }
    : { ok: true, result: {} });
  const r = await f.broadcast(uid => ({ method: 'sendMessage', body: { chat_id: uid, text: 'hi' } }));
  assert.ok(r.removed >= 1);
  assert.strictEqual(f.isSubscribed(602), false);
  assert.strictEqual(f.getSubscriber(602), null);
  assert.strictEqual(f.isSubscribed(601), true);
});


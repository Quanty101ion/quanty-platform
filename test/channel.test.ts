import { test } from 'node:test';
import assert from 'node:assert';

process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.TELEGRAM_BOT_TOKEN = '123:TEST';
process.env.MONITOR_ALERTS = '0';
process.env.DATA_DIR = '/tmp/quanty-test-channel-' + process.pid;

const OWNER = 6346641244;
const CH = -1001234567890;
const GRP = -1009876543210;
const ch = await import('../src/channel.ts');
const { castVote, pollResults, db } = await import('../src/db.ts');
const { buildReplies } = await import('../src/telegram.ts');

type Call = { method: string; body: any };
let calls: Call[] = [];
let nextId = 100;
let failEdit: string | null = null;
ch._setApi(async (method: string, body: any = {}) => {
  calls.push({ method, body });
  if (method === 'getChat') return { ok: true, result: { id: body.chat_id, linked_chat_id: GRP } };
  if (method === 'sendMessage') return { ok: true, result: { message_id: nextId++ } };
  if (method.startsWith('edit') && failEdit) return { ok: false, description: failEdit };
  return { ok: true, result: true };
});
const reset = () => { calls = []; };
const by = (m: string) => calls.filter(c => c.method === m);
const owner = (text: string) => ({ message: { message_id: 1, text, chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
const addedAsAdmin = (fromId: number, extra: any = {}) => ({ my_chat_member: { chat: { id: CH, type: 'channel', title: 'Quanty Art', username: 'quantyart' }, from: { id: fromId }, new_chat_member: { status: 'administrator', can_post_messages: true, can_edit_messages: true, ...extra } } });

test('channel is not accepted when the bot is added by someone else', async () => {
  assert.strictEqual(await ch.handleChannelUpdate(addedAsAdmin(42)), true);
  assert.strictEqual(ch.getChannel(), null);
  assert.strictEqual(calls.length, 0);
});

test('publishing is impossible and says why before a channel is connected; non-owner commands fall through', async () => {
  assert.strictEqual((await ch.publishVotePost()).ok, false);
  assert.strictEqual(by('sendMessage').length, 0);
  const nonOwner = { message: { message_id: 1, text: '/postvote', chat: { id: 5, type: 'private' }, from: { id: 5 } } };
  assert.strictEqual(await ch.handleChannelUpdate(nonOwner), false);
  const r = buildReplies(nonOwner, 'https://ex.test').filter(c => !c.optional);
  assert.match(String(r[0].text), /Не знаю такую команду/);
  assert.strictEqual(by('sendMessage').length, 0);
});

test('owner adds the bot as admin: channel saved, owner notified in DM, discussion group detected', async () => {
  assert.strictEqual(await ch.handleChannelUpdate(addedAsAdmin(OWNER)), true);
  const c = ch.getChannel()!;
  assert.strictEqual(c.id, CH); assert.strictEqual(c.discussionId, GRP); assert.ok(c.canPost && c.canEdit);
  const dm = by('sendMessage');
  assert.strictEqual(dm.length, 1); assert.strictEqual(dm[0].body.chat_id, OWNER);
  assert.match(dm[0].body.text, /Канал подключён/);
});

test('/postvote publishes a vote post with live % buttons and a Mini App deep link (no web_app button)', async () => {
  reset();
  await ch.handleChannelUpdate(owner('/postvote'));
  const [post, confirmMsg] = by('sendMessage');
  assert.strictEqual(post.body.chat_id, CH);
  const rows = post.body.reply_markup.inline_keyboard;
  const last = rows[rows.length - 1][0];
  assert.match(last.url, /^https:\/\/t\.me\/Quanty101bot\?startapp=/);
  assert.ok(!rows.flat().some((b: any) => b.web_app));
  assert.ok(rows.slice(0, -1).every((r: any) => /^vote:\d+$/.test(r[0].callback_data) && /%/.test(r[0].text)));
  assert.strictEqual(confirmMsg.body.chat_id, OWNER);
  assert.match(confirmMsg.body.text, /https:\/\/t\.me\/quantyart\/\d+/);
});

test('a vote from a channel button is one-per-user, shared with the Mini App data, and the post is edited', async () => {
  reset();
  const postId = (db.prepare("SELECT message_id FROM channel_posts WHERE kind='poll'").get() as any).message_id;
  const opts = pollResults().options;
  const cb = (uid: number, optId: number) => ({ callback_query: { id: 'q' + uid, data: `vote:${optId}`, from: { id: uid, first_name: 'U' + uid }, message: { chat: { id: CH, type: 'channel' }, message_id: postId } } });
  await ch.handleChannelUpdate(cb(11, opts[0].id));
  await ch.handleChannelUpdate(cb(11, opts[1].id)); // same user changes mind
  await ch.handleChannelUpdate(cb(12, opts[1].id));
  const res = pollResults();
  assert.strictEqual(res.total, 2);
  assert.strictEqual(res.options.find(o => o.id === opts[1].id)!.votes, 2);
  assert.strictEqual(by('answerCallbackQuery').length, 3);
  assert.strictEqual(by('sendMessage').length, 0);
  reset();
  assert.strictEqual(await ch.refreshChannelPosts(), 1);
  const edit = by('editMessageText')[0];
  assert.strictEqual(edit.body.chat_id, CH); assert.strictEqual(edit.body.message_id, postId);
  assert.match(edit.body.text, /100%/);
  assert.match(edit.body.reply_markup.inline_keyboard[1][0].text, /100% \(2\)/);
  reset();
  assert.strictEqual(await ch.refreshChannelPosts(), 0); // unchanged -> no edit
  assert.strictEqual(calls.length, 0);
});

test('Mini App vote (same castVote key) shows up on next refresh; deleted posts are dropped', async () => {
  const opts = pollResults().options;
  castVote('tg:99', opts[2].id, 'X');
  reset();
  assert.strictEqual(await ch.refreshChannelPosts(), 1);
  failEdit = 'Bad Request: message to edit not found';
  castVote('tg:98', opts[2].id, 'Y');
  reset();
  await ch.refreshChannelPosts();
  failEdit = null;
  assert.strictEqual((db.prepare("SELECT COUNT(*) c FROM channel_posts WHERE kind='poll'").get() as any).c, 0);
});

test('/pin publishes the "Открыть Quanty" post and pins it silently; re-pin unpins the old one', async () => {
  reset();
  await ch.handleChannelUpdate(owner('/pin'));
  const post = by('sendMessage')[0];
  assert.strictEqual(post.body.chat_id, CH);
  assert.strictEqual(post.body.reply_markup.inline_keyboard[0][0].text, '🚀 Открыть Quanty');
  const pin = by('pinChatMessage')[0];
  assert.strictEqual(pin.body.disable_notification, true);
  assert.strictEqual(by('unpinChatMessage').length, 0);
  reset();
  await ch.handleChannelUpdate(owner('/pin'));
  assert.strictEqual(by('unpinChatMessage').length, 1);
});

test('auto first comment appears only under OUR posts, with vote buttons for vote posts', async () => {
  await ch.handleChannelUpdate(owner('/postvote'));
  const pollMsg = (db.prepare("SELECT message_id FROM channel_posts WHERE kind='poll' ORDER BY created_at DESC").get() as any).message_id;
  reset();
  const fwd = (origin: number, id: number) => ({ message: { message_id: id, chat: { id: GRP, type: 'supergroup' }, is_automatic_forward: true, forward_origin: { type: 'channel', chat: { id: CH }, message_id: origin }, sender_chat: { id: CH } } });
  await ch.handleChannelUpdate(fwd(5555, 700)); // not ours
  assert.strictEqual(calls.length, 0);
  await ch.handleChannelUpdate(fwd(pollMsg, 701));
  const c = by('sendMessage')[0];
  assert.strictEqual(c.body.chat_id, GRP); assert.strictEqual(c.body.reply_to_message_id, 701);
  assert.ok(c.body.reply_markup.inline_keyboard.some((r: any) => /^vote:/.test(r[0].callback_data)));
  // the comment's buttons are refreshed together with the post
  assert.strictEqual((db.prepare("SELECT COUNT(*) c FROM channel_posts WHERE kind='comment'").get() as any).c, 1);
});

test('comment policy: reacts/replies respect per-user, per-thread and hourly limits', async () => {
  const always = () => 0; // always passes probability checks
  ch._setRng(always);
  db.exec('DELETE FROM bot_actions');
  const thread = 701;
  const comment = (uid: number, id: number, text = 'классный арт!') => ({ message: { message_id: id, text, chat: { id: GRP, type: 'supergroup' }, from: { id: uid, first_name: 'A' }, message_thread_id: thread, reply_to_message: { message_id: thread } } });
  const t0 = Date.now();
  reset();
  await ch.handleChannelUpdate(comment(1, 801), t0);
  assert.strictEqual(by('setMessageReaction').length, 1);
  assert.strictEqual(by('sendMessage').length, 1);
  assert.strictEqual(by('sendMessage')[0].body.reply_to_message_id, 801);
  reset();
  await ch.handleChannelUpdate(comment(1, 802), t0 + 5_000); // same user too soon
  assert.strictEqual(by('setMessageReaction').length, 0);
  assert.strictEqual(by('sendMessage').length, 0);
  reset();
  await ch.handleChannelUpdate(comment(2, 803), t0 + 10_000); // other user, but thread reply gap not passed
  assert.strictEqual(by('setMessageReaction').length, 1);
  assert.strictEqual(by('sendMessage').length, 0);
  reset();
  await ch.handleChannelUpdate(comment(3, 804, 'ok'), t0 + 400_000); // too short -> ignored
  await ch.handleChannelUpdate(comment(3, 805, '/start'), t0 + 400_000);
  assert.strictEqual(calls.length, 0);
  // hourly cap on replies
  for (let u = 10; u < 20; u++) await ch.handleChannelUpdate(comment(u, 900 + u), t0 + 1_000_000 + u * 200_000);
  const replies = Number((db.prepare("SELECT COUNT(*) c FROM bot_actions WHERE kind='reply' AND ts > ?").get(t0 + 900_000) as any).c);
  assert.ok(replies <= ch.LIMITS.replyThreadMax, `replies=${replies}`);
  assert.ok(Number((db.prepare("SELECT COUNT(*) c FROM bot_actions WHERE kind='reply'").get() as any).c) <= ch.LIMITS.replyThreadMax);
  ch._setRng(Math.random);
});

test('comments elsewhere (other threads / bots / channel senders / other groups) are ignored', async () => {
  ch._setRng(() => 0); reset();
  const base = { chat: { id: GRP, type: 'supergroup' }, message_id: 1000, message_thread_id: 12345, reply_to_message: { message_id: 12345 }, text: 'просто болтаем' };
  await ch.handleChannelUpdate({ message: { ...base, from: { id: 77 } } }, Date.now() + 9e9);
  await ch.handleChannelUpdate({ message: { ...base, message_thread_id: 701, from: { id: 78, is_bot: true } } }, Date.now() + 9e9);
  await ch.handleChannelUpdate({ message: { ...base, chat: { id: -5, type: 'supergroup' }, from: { id: 79 } } }, Date.now() + 9e9);
  assert.strictEqual(calls.length, 0);
  ch._setRng(Math.random);
});

test('bot removed from the channel resets the connection and tells the owner', async () => {
  reset();
  await ch.handleChannelUpdate({ my_chat_member: { chat: { id: CH, type: 'channel', title: 'Quanty Art' }, from: { id: OWNER }, new_chat_member: { status: 'left' } } });
  assert.strictEqual(ch.getChannel(), null);
  assert.match(by('sendMessage')[0].body.text, /убрали из канала/);
  assert.strictEqual(by('sendMessage')[0].body.chat_id, OWNER);
});

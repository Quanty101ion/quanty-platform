import { test } from 'node:test';
import assert from 'node:assert';

process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.TELEGRAM_BOT_TOKEN = '777:TEST';
process.env.MONITOR_ALERTS = '0';
process.env.DATA_DIR = '/tmp/quanty-test-schedule-' + process.pid;

const OWNER = 6346641244;
const CH = -1001234567890;
const GRP = -1009876543210;
const ch = await import('../src/channel.ts');
const sc = await import('../src/schedule.ts');
const { db } = await import('../src/db.ts');

type Call = { method: string; body: any };
let calls: Call[] = [];
let nextId = 500;
let sendPhotoFail = 0;
let knownChannel = true;
let botStatus = 'administrator';
ch._setApi(async (method: string, body: any = {}) => {
  calls.push({ method, body });
  if (method === 'getChat') {
    if (body.chat_id === '@quantyart' || body.chat_id === CH) return knownChannel ? { ok: true, result: { id: CH, type: 'channel', title: 'Quanty Art', username: 'quantyart', linked_chat_id: GRP } } : { ok: false, description: 'Bad Request: chat not found' };
    if (body.chat_id === '@somegroup') return { ok: true, result: { id: -5, type: 'supergroup', title: 'G' } };
    return { ok: false, description: 'Bad Request: chat not found' };
  }
  if (method === 'getChatMember') return { ok: true, result: { status: body.chat_id === CH ? botStatus : 'administrator', can_post_messages: true, can_edit_messages: true } };
  if (method === 'sendPhoto') { if (sendPhotoFail-- > 0) return { ok: false, description: 'Bad Request: wrong file identifier' }; return { ok: true, result: { message_id: nextId++ } }; }
  if (method === 'sendMessage') return { ok: true, result: { message_id: nextId++ } };
  return { ok: true, result: true };
});
const reset = () => { calls = []; };
const by = (m: string) => calls.filter(c => c.method === m);
const ownerMsg = (extra: any) => ({ message: { message_id: nextId++, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, ...extra } });
const T = Date.parse('2026-11-28T12:00:00Z'); // 17:00 Asia/Yekaterinburg
const local = (s: string) => Date.parse(s + ':00+05:00');

test('parseWhen understands Yekaterinburg times and rejects the past / nonsense', () => {
  assert.strictEqual(sc.parseWhen('сейчас', T), T);
  assert.strictEqual(sc.parseWhen('21:30', T), local('2026-11-28T21:30'));
  assert.strictEqual(sc.parseWhen('09:00', T), local('2026-11-29T09:00')); // already passed today -> tomorrow
  assert.strictEqual(sc.parseWhen('завтра 18:00', T), local('2026-11-29T18:00'));
  assert.strictEqual(sc.parseWhen('послезавтра 08:15', T), local('2026-11-30T08:15'));
  assert.strictEqual(sc.parseWhen('30.11 12:00', T), local('2026-11-30T12:00'));
  assert.strictEqual(sc.parseWhen('01.01.2027 00:00', T), local('2027-01-01T00:00'));
  assert.strictEqual(sc.parseWhen('2026-12-05 10:00', T), local('2026-12-05T10:00'));
  assert.strictEqual(sc.parseWhen('через 2 часа', T), T + 2 * 3600e3);
  assert.strictEqual(sc.parseWhen('через 30 мин', T), T + 30 * 60e3);
  assert.strictEqual(sc.parseWhen('27.11.2026 10:00', T), null); // past with explicit year
  assert.strictEqual(sc.parseWhen('25:00', T), null);
  assert.strictEqual(sc.parseWhen('31.02 10:00', T), null);
  assert.strictEqual(sc.parseWhen('привет', T), null);
  assert.strictEqual(sc.presetTime('t20', T), local('2026-11-28T20:00'));
  assert.strictEqual(sc.presetTime('t12', T), local('2026-11-29T12:00')); // 12:00 today has passed
  assert.strictEqual(sc.presetTime('m12', T), local('2026-11-29T12:00'));
  assert.strictEqual(sc.presetTime('+60', T), T + 3600e3);
  assert.strictEqual(sc.fmtLocal(T), '28.11.2026 17:00');
  assert.strictEqual(sc.parseLocalInput('2026-11-29T20:30'), local('2026-11-29T20:30'));
  assert.strictEqual(sc.parseLocalInput('2024-02-29T00:00'), local('2024-02-29T00:00'));
  assert.strictEqual(sc.parseLocalInput('2026-02-29T10:00'), null);
  assert.strictEqual(sc.parseLocalInput('2026-02-31T10:00'), null);
  assert.strictEqual(sc.parseLocalInput('2026-04-31T12:00'), null);
  assert.strictEqual(sc.parseLocalInput('2026-13-01T00:00'), null);
  assert.strictEqual(sc.parseLocalInput('2026-11-29T24:00'), null);
  assert.strictEqual(sc.parseLocalInput('2026-11-29T23:60'), null);
});

test('fallback: /linkchannel @username verifies admin rights, saves the channel and finds the discussion group', async () => {
  assert.strictEqual(ch.getChannel(), null);
  knownChannel = false;
  await ch.handleChannelUpdate(ownerMsg({ text: '/linkchannel @quantyart' }));
  assert.strictEqual(ch.getChannel(), null);
  assert.match(by('sendMessage').at(-1)!.body.text, /Не нашёл канал/);
  knownChannel = true; botStatus = 'member'; reset();
  await ch.handleChannelUpdate(ownerMsg({ text: '/linkchannel @quantyart' }));
  assert.strictEqual(ch.getChannel(), null);
  assert.match(by('sendMessage')[0].body.text, /не администратор/);
  botStatus = 'administrator'; reset();
  await ch.handleChannelUpdate(ownerMsg({ text: '/linkchannel @quantyart' }));
  const c = ch.getChannel()!;
  assert.strictEqual(c.id, CH); assert.strictEqual(c.discussionId, GRP); assert.ok(c.canPost);
  assert.match(by('sendMessage')[0].body.text, /Канал подключён/);
  assert.match(by('sendMessage')[0].body.text, /бот там админ/);
  assert.strictEqual(by('sendMessage').every(m => m.body.chat_id === OWNER), true); // nothing sent to the channel
  // a group is rejected
  ch.clearChannel(); reset();
  await ch.handleChannelUpdate(ownerMsg({ text: '/linkchannel @somegroup' }));
  assert.strictEqual(ch.getChannel(), null);
  assert.match(by('sendMessage')[0].body.text, /не канал/);
});

test('fallback: forwarding a channel post to the bot links the channel; non-owner is ignored', async () => {
  ch.clearChannel(); reset();
  const nonOwner = { message: { message_id: 1, chat: { id: 5, type: 'private' }, from: { id: 5 }, forward_origin: { type: 'channel', chat: { id: CH }, message_id: 3 } } };
  assert.strictEqual(await ch.handleChannelUpdate(nonOwner), false);
  assert.strictEqual(ch.getChannel(), null);
  await ch.handleChannelUpdate(ownerMsg({ forward_origin: { type: 'channel', chat: { id: CH, title: 'Quanty Art' }, message_id: 3 }, text: 'пост' }));
  assert.strictEqual(ch.getChannel()!.id, CH);
  assert.strictEqual(by('sendMessage').every(m => m.body.chat_id === OWNER), true);
});

test('owner sends a photo: draft + time prompt; "now" button publishes to the channel with the Mini App button', async () => {
  reset();
  const photoMsg = ownerMsg({ photo: [{ file_id: 'small' }, { file_id: 'BIG' }], caption: 'Новый арт ✨', caption_entities: [{ type: 'bold', offset: 0, length: 5 }] });
  await ch.handleChannelUpdate(photoMsg);
  const prompt = by('sendMessage')[0];
  assert.strictEqual(prompt.body.chat_id, OWNER);
  assert.ok(prompt.body.reply_markup.inline_keyboard.flat().some((b: any) => b.callback_data.endsWith(':now')));
  assert.strictEqual(by('sendPhoto').length, 0); // nothing published yet
  const id = (db.prepare("SELECT id FROM scheduled_posts WHERE status='draft'").get() as any).id;
  reset();
  await ch.handleChannelUpdate({ callback_query: { id: 'c1', data: `sch:${id}:now`, from: { id: OWNER }, message: { chat: { id: OWNER, type: 'private' }, message_id: 900 } } });
  const photo = by('sendPhoto')[0];
  assert.strictEqual(photo.body.chat_id, CH);
  assert.strictEqual(photo.body.photo, 'BIG');
  assert.strictEqual(photo.body.caption, 'Новый арт ✨');
  assert.deepStrictEqual(photo.body.caption_entities, [{ type: 'bold', offset: 0, length: 5 }]);
  assert.match(photo.body.reply_markup.inline_keyboard[0][0].url, /startapp/);
  assert.strictEqual((db.prepare('SELECT status FROM scheduled_posts WHERE id = ?').get(id) as any).status, 'sent');
  assert.ok(by('sendMessage').some(m => m.body.chat_id === OWNER && /Опубликован/.test(m.body.text)));
  // the post is registered so the discussion group gets a first comment with the Mini App link
  assert.strictEqual((db.prepare("SELECT COUNT(*) c FROM channel_posts WHERE kind='art'").get() as any).c, 1);
});

test('non-owner photos and callbacks do nothing', async () => {
  reset();
  assert.strictEqual(await ch.handleChannelUpdate({ message: { message_id: 1, chat: { id: 9, type: 'private' }, from: { id: 9 }, photo: [{ file_id: 'x' }] } }), false);
  await ch.handleChannelUpdate({ callback_query: { id: 'z', data: 'sch:1:now', from: { id: 9 }, message: { chat: { id: 9, type: 'private' }, message_id: 1 } } });
  assert.strictEqual(by('sendPhoto').length, 0);
});

test('scheduled for later: nothing goes out before the time, goes out once after; /queue lists it; /cancel removes', async () => {
  reset();
  await ch.handleChannelUpdate(ownerMsg({ photo: [{ file_id: 'P2' }], caption: 'вечерний арт' }));
  const prompt = by('sendMessage')[0];
  const promptId = Number((db.prepare("SELECT prompt_msg_id FROM scheduled_posts WHERE status='draft'").get() as any).prompt_msg_id);
  assert.ok(promptId);
  reset();
  await ch.handleChannelUpdate(ownerMsg({ text: 'завтра 18:00', reply_to_message: { message_id: promptId } }), T);
  assert.match(by('sendMessage')[0].body.text, /Запланировано/);
  assert.match(by('sendMessage')[0].body.text, /29\.11\.2026 18:00/);
  const row: any = db.prepare("SELECT * FROM scheduled_posts WHERE status='pending'").get();
  assert.strictEqual(row.run_at, local('2026-11-29T18:00'));
  const ctx = ch.scheduleCtx();
  reset();
  assert.strictEqual(await sc.runDue(ctx, row.run_at - 1000), 0);
  assert.strictEqual(calls.length, 0);
  reset();
  await ch.handleChannelUpdate(ownerMsg({ text: '/queue' }));
  assert.match(by('sendMessage')[0].body.text, new RegExp(`#${row.id} · 29\\.11\\.2026 18:00`));
  assert.ok(by('sendMessage')[0].body.reply_markup.inline_keyboard[0][0].callback_data.includes(`sch:${row.id}:x`));
  // cancel via command -> never published
  reset();
  await ch.handleChannelUpdate(ownerMsg({ text: `/cancel ${row.id}` }));
  assert.strictEqual(await sc.runDue(ctx, row.run_at + 1000), 0);
  assert.strictEqual(by('sendPhoto').length, 0);
});

test('scheduler publishes exactly once at the time; retries failures 3x then reports; waits when channel is missing', async () => {
  const ctx = ch.scheduleCtx();
  const when = T + 3600e3;
  const id = Number(db.prepare("INSERT INTO scheduled_posts (photo_file_id, caption, run_at, status, created_at) VALUES ('P3', 'тест', ?, 'pending', ?)").run(when, T).lastInsertRowid);
  reset();
  assert.strictEqual(await sc.runDue(ctx, when + 1), 1);
  assert.strictEqual(await sc.runDue(ctx, when + 2), 0); // not again
  assert.strictEqual(by('sendPhoto').length, 1);
  // failing post
  const id2 = Number(db.prepare("INSERT INTO scheduled_posts (photo_file_id, caption, run_at, status, created_at) VALUES ('P4', 'сбой', ?, 'pending', ?)").run(when, T).lastInsertRowid);
  sendPhotoFail = 99; reset();
  await sc.runDue(ctx, when + 10);
  assert.strictEqual((db.prepare('SELECT status, attempts FROM scheduled_posts WHERE id = ?').get(id2) as any).attempts, 1);
  await sc.runDue(ctx, when + 20);                 // retry delay (60s) not passed
  assert.strictEqual(by('sendPhoto').length, 1);
  await sc.runDue(ctx, when + 70_000);
  await sc.runDue(ctx, when + 140_000);
  const r2: any = db.prepare('SELECT status, attempts, error FROM scheduled_posts WHERE id = ?').get(id2);
  assert.strictEqual(r2.status, 'failed'); assert.strictEqual(r2.attempts, 3);
  assert.ok(by('sendMessage').some(m => /не опубликован после 3 попыток/.test(m.body.text)));
  sendPhotoFail = 0;
  // no channel -> stays pending, owner notified once
  ch.clearChannel();
  const id3 = Number(db.prepare("INSERT INTO scheduled_posts (photo_file_id, caption, run_at, status, created_at) VALUES ('P5', 'ждёт', ?, 'pending', ?)").run(when, T).lastInsertRowid);
  reset();
  await sc.runDue(ctx, when + 200_000); await sc.runDue(ctx, when + 300_000);
  assert.strictEqual(by('sendPhoto').length, 0);
  assert.strictEqual(by('sendMessage').filter(m => /канал не привязан/.test(m.body.text)).length, 1);
  assert.strictEqual((db.prepare('SELECT status FROM scheduled_posts WHERE id = ?').get(id3) as any).status, 'pending');
});

test('crash recovery: a post stuck in "sending" is failed and reported, never re-sent', async () => {
  await ch.handleChannelUpdate(ownerMsg({ forward_origin: { type: 'channel', chat: { id: CH }, message_id: 1 }, text: 'x' }));
  const ctx = ch.scheduleCtx();
  const id = Number(db.prepare("INSERT INTO scheduled_posts (photo_file_id, caption, run_at, status, next_try, created_at) VALUES ('P6', 'завис', ?, 'sending', ?, ?)").run(T, T, T).lastInsertRowid);
  reset();
  await sc.runDue(ctx, T + 10 * 60_000);
  assert.strictEqual((db.prepare('SELECT status FROM scheduled_posts WHERE id = ?').get(id) as any).status, 'failed');
  assert.strictEqual(by('sendPhoto').length, 0);
  assert.ok(by('sendMessage').some(m => /прерван/.test(m.body.text)));
});

test('admin entry: image bytes are queued and sent as a binary upload', async () => {
  const ctx = ch.scheduleCtx();
  const when = T + 5 * 3600e3;
  const id = sc.addScheduledFromAdmin(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), 'из админки', when);
  reset();
  await sc.runDue(ctx, when + 1);
  const p = by('sendPhoto').find(c => c.body.caption === 'из админки')!; // the earlier waiting post (P5) goes out first, by design
  assert.ok(p.body.photo instanceof Uint8Array);
  assert.strictEqual(p.body.caption, 'из админки');
  assert.strictEqual((db.prepare('SELECT photo_blob FROM scheduled_posts WHERE id = ?').get(id) as any).photo_blob, null); // blob dropped after send
});

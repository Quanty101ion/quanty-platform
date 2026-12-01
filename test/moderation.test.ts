import { test } from 'node:test';
import assert from 'node:assert';

// fake token (never a real one): Bot API calls go to the stub below, nothing leaves the box
process.env.TELEGRAM_BOT_TOKEN = '123:TEST';
process.env.MONITOR_ALERTS = '0';
process.env.OWNER_TG_USERNAME = 'QuantyOwner';
process.env.AD_BOT_USERNAME = 'quanty_ads_bot';
process.env.PROTECTED_TG_IDS = '5555';
process.env.DATA_DIR = '/tmp/quanty-test-moderation-' + process.pid;
delete process.env.OWNER_TELEGRAM_ID;
delete process.env.OWNER_TG_ID;

const OWNER = 6346641244;
const GRP = -1009876543210;
const CH = -1001234567890;
const auth = await import('../src/auth.ts');
const mod = await import('../src/moderation.ts');
const { db } = await import('../src/db.ts');

type C = { method: string; body: any };
let calls: C[] = [];
const api = async (method: string, body: any = {}) => { calls.push({ method, body }); return { ok: true, result: true }; };
const T = Date.UTC(2026, 11, 1, 14, 0);
let mid = 1;
const msg = (from: any, text: string, extra: any = {}) => ({ message: { message_id: mid++, chat: { id: GRP, type: 'supergroup' }, from, text, ...extra } });
const ownerU = { id: OWNER, first_name: 'Quanty', username: 'QuantyOwner' };
const alice = { id: 1001, first_name: 'Alice', username: 'alice_fox' };
const bob = { id: 1002, first_name: 'Bob' };

test('owner: default id 6346641244, OWNER_TG_ID alias, explicit empty disables; nickname alone gives no rights', () => {
  assert.strictEqual(auth.ownerTelegramId(), OWNER);
  assert.strictEqual(auth.isTelegramOwner(OWNER), true);
  process.env.OWNER_TG_ID = '42';
  assert.strictEqual(auth.ownerTelegramId(), 42);
  delete process.env.OWNER_TG_ID;
  process.env.OWNER_TELEGRAM_ID = '';
  assert.strictEqual(auth.ownerTelegramId(), null);
  delete process.env.OWNER_TELEGRAM_ID;
  assert.strictEqual(auth.isOwnerUsername('@quantyowner'), true);
  assert.strictEqual(auth.isTelegramOwner(null), false);
  assert.strictEqual(auth.isTelegramOwner(''), false);
});

test('non-owner cannot moderate, even with the owner username', async () => {
  const fake = { id: 777, first_name: 'Fake', username: 'QuantyOwner' };
  const r = await mod.moderationGate(msg(fake, `/ban ${alice.id}`), api, T);
  assert.ok(r && r.length === 1);
  assert.match(String(r[0].text), /Кванти|владельц/);
  assert.strictEqual(mod.isBlockedTelegram(alice.id, T), null);
  assert.strictEqual(calls.length, 0);
});

test('/ban by reply bans in the group, the discussion group and the channel; banned user is ignored', async () => {
  db.prepare("INSERT INTO kv (k, v) VALUES ('ch.id', ?), ('ch.disc', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(String(CH), String(GRP));
  calls = [];
  const r = await mod.moderationGate(msg(ownerU, '/ban 1d спам', { reply_to_message: { message_id: 5, from: alice, text: 'buy crypto' } }), api, T);
  assert.ok(r);
  assert.match(String(r[0].text), /alice_fox/);
  assert.match(String(r[0].text), /Причина: спам/);
  assert.match(String(r[0].text), /02\.12\.2026 19:00 \(Екб\)/);
  const bans = calls.filter(c => c.method === 'banChatMember').map(c => c.body.chat_id).sort();
  assert.deepStrictEqual(bans, [CH, GRP].sort());
  assert.strictEqual(mod.isBlockedTelegram(alice.id, T), 'ban');
  // banned user writes in the group: bot re-bans and deletes, never replies
  const g = await mod.moderationGate(msg(alice, 'привет'), api, T + 1000);
  assert.deepStrictEqual(g!.map(c => c.method), ['banChatMember', 'deleteMessage']);
  // private chat / button: silence
  const p = await mod.moderationGate({ message: { message_id: 9, chat: { id: alice.id, type: 'private' }, from: alice, text: '/start' } }, api, T);
  assert.deepStrictEqual(p, []);
  const cb = await mod.moderationGate({ callback_query: { id: 'q1', from: alice, data: 'vote:1' } }, api, T);
  assert.deepStrictEqual(cb!.map(c => c.method), ['answerCallbackQuery']);
  // temporary ban expires
  assert.strictEqual(mod.isBlockedTelegram(alice.id, T + 2 * 86_400_000), null);
});

test('/ban @username uses users the bot has seen; unknown nick asks for a reply or ID', async () => {
  const unknown = await mod.moderationGate(msg(ownerU, '/ban @nobody_here'), api, T);
  assert.match(String(unknown![0].text), /Не видел/);
  const r = await mod.moderationGate(msg(ownerU, '/ban @alice_fox'), api, T);
  assert.match(String(r![0].text), /навсегда/);
  assert.strictEqual(mod.isBlockedTelegram(alice.id, T + 10 * 86_400_000), 'ban');
  const list = await mod.moderationGate({ message: { message_id: mid++, chat: { id: OWNER, type: 'private' }, from: ownerU, text: '/bans' } }, api, T);
  assert.match(String(list![0].text), /1001/);
  calls = [];
  const un = await mod.moderationGate(msg(ownerU, '/unban 1001'), api, T);
  assert.match(String(un![0].text), /Разбанен/);
  assert.ok(calls.some(c => c.method === 'unbanChatMember'));
  assert.strictEqual(mod.isBlockedTelegram(alice.id, T), null);
});

test('/mute and /unmute restrict in groups; /kick bans then unbans', async () => {
  calls = [];
  await mod.moderationGate(msg(ownerU, `/mute ${bob.id} 30m флуд`), api, T);
  const rc = calls.find(c => c.method === 'restrictChatMember')!;
  assert.strictEqual(rc.body.permissions.can_send_messages, false);
  assert.strictEqual(rc.body.until_date, Math.floor((T + 30 * 60_000) / 1000));
  assert.ok(!calls.some(c => c.method === 'restrictChatMember' && c.body.chat_id === CH), 'mute does not touch the channel');
  assert.strictEqual(mod.isBlockedTelegram(bob.id, T), 'mute');
  await mod.moderationGate(msg(ownerU, `/unmute ${bob.id}`), api, T);
  assert.strictEqual(mod.isBlockedTelegram(bob.id, T), null);
  calls = [];
  await mod.moderationGate(msg(ownerU, `/kick ${bob.id}`), api, T);
  assert.deepStrictEqual(calls.map(c => c.method).filter((m, i, a) => a.indexOf(m) === i), ['banChatMember', 'unbanChatMember']);
  assert.strictEqual(mod.isBlockedTelegram(bob.id, T), null, 'kick is not a ban');
});

test('never a target: owner (id or nick), bots incl. the ad bot, protected ids, channel posts', async () => {
  calls = [];
  const cases: [any, RegExp][] = [
    [msg(ownerU, `/ban ${OWNER}`), /Владельца модерировать нельзя/],
    [msg(ownerU, '/ban @QuantyOwner'), /Владельца модерировать нельзя/],
    [msg(ownerU, '/ban', { reply_to_message: { message_id: 3, from: { id: 999, is_bot: true, username: 'quanty_ads_bot', first_name: 'Ads' } } }), /Ботов|защищённых/],
    [msg(ownerU, '/ban', { reply_to_message: { message_id: 6, from: { id: 998, is_bot: true, username: 'other_bot', first_name: 'B' } } }), /Ботов/],
    [msg(ownerU, '/mute 5555'), /защищённых/],
    [msg(ownerU, '/ban 777000'), /служебный/],
    [msg(ownerU, '/ban', { reply_to_message: { message_id: 4, sender_chat: { id: CH, type: 'channel' }, from: { id: 777000 } } }), /пост канала/],
  ];
  for (const [u, re] of cases) {
    const r = await mod.moderationGate(u, api, T);
    assert.match(String(r![0].text), re);
  }
  // the ad bot (seen as a bot) cannot be banned by nickname either
  const r = await mod.moderationGate(msg(ownerU, '/ban @quanty_ads_bot'), api, T);
  assert.match(String(r![0].text), /Ботов|защищённых/);
  assert.strictEqual(calls.length, 0, 'no Bot API calls for protected targets');
  assert.strictEqual(mod.listSanctions(T).length, 0);
});

test('/id for anyone, /whois for the owner shows id, nick and status', async () => {
  const me = await mod.moderationGate(msg(bob, '/id'), api, T);
  assert.match(String(me![0].text), /1002/);
  const w = await mod.moderationGate(msg(ownerU, '/whois', { reply_to_message: { message_id: 7, from: alice } }), api, T);
  assert.match(String(w![0].text), /alice_fox/);
  assert.match(String(w![0].text), /<code>1001<\/code>/);
  assert.match(String(w![0].text), /чист/);
  const nw = await mod.moderationGate(msg(bob, '/whois 1001'), api, T);
  assert.doesNotMatch(String(nw![0].text), /alice/);
});

test('ordinary messages pass through', async () => {
  assert.strictEqual(await mod.moderationGate(msg(bob, 'hello'), api, T), null);
  assert.strictEqual(await mod.moderationGate({ channel_post: { chat: { id: CH }, text: 'ad' } }, api, T), null);
  assert.strictEqual(mod.parseDuration('2h'), 7_200_000);
  assert.strictEqual(mod.parseDuration('3д'), 3 * 86_400_000);
  assert.strictEqual(mod.parseDuration('soon'), null);
});

import { test } from 'node:test';
import assert from 'node:assert';

process.env.DATA_DIR = '/tmp/quanty-test-community-' + process.pid;
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.TELEGRAM_BOT_ID = '777';
process.env.MONITOR_ALERTS = '0';
process.env.CHAT_GUARD = '1';
process.env.GENERAL_CHAT_ID = '-1001000000001';
delete process.env.ADMIN_CHAT_ID;
delete process.env.ADMIN_CHAT_MIRROR;
delete process.env.COMMUNITY_GROUP_SETUP;

const c = await import('../src/community-chats.ts');
const GEN = -1001000000001; const ADM = -1002000000002; const CH = -1003000000003; const OWNER = 6346641244;

type Call = { method: string; body: any };
let calls: Call[] = [];
let replies: Record<string, (b: any) => any> = {};
const fake = async (method: string, body: any = {}) => { calls.push({ method, body }); return replies[method] ? replies[method](body) : { ok: true, result: {} }; };
const reset = () => { calls = []; replies = {}; c._resetCommunity(); c._setCommunityApi(fake); };
const used = (m: string) => calls.filter(x => x.method === m);

test('permissions: diff vs wanted; setChatPermissions only when different', async () => {
  reset();
  assert.deepStrictEqual(c.permissionDiff({ ...c.GENERAL_PERMISSIONS }), []);
  assert.ok(c.permissionDiff({ can_send_messages: false }).includes('can_send_messages=true'));
  replies.getChat = () => ({ ok: true, result: { title: 'Чат', permissions: { can_send_messages: false, can_invite_users: true } } });
  const r = await c.setupGeneralChat(false);
  assert.strictEqual(used('setChatPermissions').length, 0); // flag off: report only
  assert.match(r.text, /not changed/);
  const r2 = await c.setupGeneralChat(true);
  assert.strictEqual(used('setChatPermissions').length, 1);
  const sent = used('setChatPermissions')[0].body;
  assert.strictEqual(sent.chat_id, GEN);
  for (const k of ['can_send_messages', 'can_send_photos', 'can_send_polls', 'can_send_other_messages', 'can_add_web_page_previews']) assert.strictEqual(sent.permissions[k], true, k);
  for (const k of ['can_change_info', 'can_pin_messages', 'can_invite_users']) assert.strictEqual(sent.permissions[k], false, k);
  assert.ok(r2.ok && r2.changed.length > 0);
  // already fine: no call
  calls = []; replies.getChat = () => ({ ok: true, result: { title: 'Чат', permissions: { ...c.GENERAL_PERMISSIONS } } });
  const r3 = await c.setupGeneralChat(true);
  assert.strictEqual(used('setChatPermissions').length, 0);
  assert.deepStrictEqual(r3.changed, []);
});

test('welcome: RU first, then EN, rules, escaped names', () => {
  const html = c.welcomeHtml([{ id: 5, name: 'A<b>' }]);
  assert.ok(html.indexOf('Добро пожаловать') < html.indexOf('Welcome'));
  assert.match(html, /Правила/); assert.match(html, /Rules/);
  assert.ok(!html.includes('A<b>') && html.includes('A&lt;b&gt;'));
  assert.ok(html.length < 4000);
});

test('guard: newcomer links and flood are deleted, others are not; no warning text is sent', async () => {
  reset();
  const now = Date.now();
  const msg = (uid: number, text: string, extra: any = {}) => ({ chat: { id: GEN, type: 'supergroup' }, message_id: Math.floor(Math.random() * 1e6), from: { id: uid, first_name: 'X' }, text, ...extra });
  // join service message greets once, records newcomer
  await c.guardMessage({ chat: { id: GEN }, new_chat_members: [{ id: 11, first_name: 'N' }, { id: 12, first_name: 'B', is_bot: true }] }, now);
  assert.strictEqual(used('sendMessage').length, 1);
  assert.match(used('sendMessage')[0].body.text, /Добро пожаловать/);
  assert.ok(c.isNewcomer(GEN, 11, now) && !c.isNewcomer(GEN, 12, now));
  calls = [];
  assert.strictEqual(await c.guardMessage(msg(11, 'привет всем'), now), false);
  assert.strictEqual(await c.guardMessage(msg(11, 'заходи https://spam.example'), now), true);
  assert.strictEqual(await c.guardMessage(msg(11, 'пиши в t.me/scam'), now), true);
  assert.strictEqual(await c.guardMessage(msg(11, 'look', { entities: [{ type: 'text_link', offset: 0, length: 4, url: 'https://x.y' }] }), now), true);
  assert.strictEqual(await c.guardMessage(msg(11, 'fwd', { forward_origin: { type: 'channel' } }), now), true);
  assert.strictEqual(used('deleteMessage').length, 4);
  assert.strictEqual(used('sendMessage').length, 0, 'no second warning');
  // old member with a link: untouched; owner untouched; bot untouched
  assert.strictEqual(await c.guardMessage(msg(99, 'https://ok.example'), now), false);
  assert.strictEqual(await c.guardMessage(msg(OWNER, 'https://ok.example'), now), false);
  c.noteJoin(GEN, 98, now - 3 * 86_400_000);
  assert.strictEqual(await c.guardMessage(msg(98, 'https://ok.example'), now), false);
  // flood: 6th message within the window is deleted and the user is muted
  calls = []; c.noteJoin(GEN, 21, now);
  let removed = 0;
  for (let i = 0; i < 7; i++) if (await c.guardMessage(msg(21, 'hi ' + i), now + i * 100)) removed++;
  assert.strictEqual(removed, 2);
  assert.ok(used('restrictChatMember').length >= 1);
  assert.strictEqual(used('restrictChatMember')[0].body.permissions.can_send_messages, false);
  // another chat: ignored
  calls = [];
  assert.strictEqual(await c.guardMessage({ ...msg(11, 'https://x.y'), chat: { id: -5 } }, now), false);
  assert.strictEqual(calls.length, 0);
});

test('admin chat: only the owner can connect it; ADMIN_CHAT_ID wins', async () => {
  reset();
  assert.strictEqual(c.adminChatId(), null);
  assert.strictEqual(await c.connectAdminChat({ id: ADM, type: 'supergroup', title: 'x' }, 555), '');
  assert.strictEqual(c.adminChatId(), null, 'not the owner');
  assert.match(await c.connectAdminChat({ id: 5, type: 'private' }, OWNER), /group/i);
  assert.strictEqual(await c.connectAdminChat({ id: ADM, type: 'supergroup', title: 'Quanty family • Админы | Admins' }, OWNER), '');
  assert.strictEqual(c.adminChatId(), ADM);
  assert.strictEqual(used('sendMessage').length, 1);
  assert.match(used('sendMessage')[0].body.text, /Админский чат подключён.*Admins chat is connected/);
  process.env.ADMIN_CHAT_ID = '-1009'; assert.strictEqual(c.adminChatId(), -1009); delete process.env.ADMIN_CHAT_ID;
});

test('auto-detect by title only when the owner is the one acting', () => {
  reset();
  // already set in the previous test: use a fresh read through noteUpdateChats on another title does nothing
  c.noteUpdateChats({ message: { chat: { id: -77, type: 'supergroup', title: 'Random' }, from: { id: OWNER } } });
  assert.notStrictEqual(c.adminChatId(), -77);
  assert.ok(c.seenChats().some(x => x.chat_id === -77));
});

const cm = (chat: number, uid: number, oldS: string, newS: string, from = OWNER, extra: any = {}) => ({ chat: { id: chat, type: 'channel' }, from: { id: from }, date: 1, old_chat_member: { status: oldS, user: { id: uid, first_name: 'Max', ...extra } }, new_chat_member: { status: newS, user: { id: uid, first_name: 'Max', ...extra } } });

test('promotion by the owner: one-time 24h link goes to the person; no link in logs', async () => {
  reset(); c.setAdminChat(ADM);
  const logs: string[] = []; const orig = console.log; console.log = (...a: any[]) => { logs.push(a.join(' ')); };
  replies.getChatMember = () => ({ ok: true, result: { status: 'left' } });
  replies.createChatInviteLink = () => ({ ok: true, result: { invite_link: 'https://t.me/+SECRETLINK' } });
  const t0 = Date.now();
  await c.onChatMemberUpdate(cm(CH, 42, 'member', 'administrator'), CH, t0);
  console.log = orig;
  const link = used('createChatInviteLink')[0].body;
  assert.strictEqual(link.chat_id, ADM); assert.strictEqual(link.member_limit, 1);
  assert.ok(Math.abs(link.expire_date - (Math.floor(t0 / 1000) + 86400)) <= 1);
  const dm = used('sendMessage'); assert.strictEqual(dm.length, 1); assert.strictEqual(dm[0].body.chat_id, 42);
  assert.match(dm[0].body.text, /SECRETLINK/);
  assert.ok(dm[0].body.text.indexOf('Тебе выданы') < dm[0].body.text.indexOf('You were made'));
  assert.ok(!logs.join('\n').includes('SECRETLINK'));
});

test('promotion: DM impossible -> the link goes to the owner with a note; failures and non-owner are quiet', async () => {
  reset(); c.setAdminChat(ADM);
  replies.getChatMember = () => ({ ok: true, result: { status: 'left' } });
  replies.createChatInviteLink = () => ({ ok: true, result: { invite_link: 'https://t.me/+LINK2' } });
  replies.sendMessage = (b: any) => b.chat_id === 43 ? { ok: false, description: 'Forbidden: bot can\'t initiate conversation with a user' } : { ok: true };
  await c.onChatMemberUpdate(cm(CH, 43, 'member', 'administrator'), CH);
  const toOwner = used('sendMessage').filter(x => x.body.chat_id === OWNER);
  assert.strictEqual(toOwner.length, 1);
  assert.match(toOwner[0].body.text, /LINK2/); assert.match(toOwner[0].body.text, /43/); assert.match(toOwner[0].body.text, /forward/i);
  // not by the owner: nothing
  calls = [];
  await c.onChatMemberUpdate(cm(CH, 44, 'member', 'administrator', 999), CH);
  assert.strictEqual(calls.length, 0);
  // owner, bot and bots are never invited
  await c.onChatMemberUpdate(cm(CH, OWNER, 'member', 'administrator'), CH);
  await c.onChatMemberUpdate(cm(CH, 777, 'member', 'administrator'), CH);
  await c.onChatMemberUpdate(cm(CH, 50, 'member', 'administrator', OWNER, { is_bot: true }), CH);
  assert.strictEqual(used('createChatInviteLink').length, 0);
  // already in the admins chat: skipped
  replies.getChatMember = () => ({ ok: true, result: { status: 'member' } });
  await c.onChatMemberUpdate(cm(CH, 45, 'member', 'administrator'), CH);
  assert.strictEqual(used('createChatInviteLink').length, 0);
  // link creation fails: owner is told, no DM to the person
  calls = []; replies.getChatMember = () => ({ ok: true, result: { status: 'left' } });
  replies.createChatInviteLink = () => ({ ok: false, description: 'not enough rights' });
  replies.sendMessage = () => ({ ok: true });
  await c.onChatMemberUpdate(cm(CH, 46, 'member', 'administrator'), CH);
  assert.ok(used('sendMessage').every(x => x.body.chat_id === OWNER));
});

test('demotion: kick (ban + unban) from the admins chat; owner/bot untouched; still admin elsewhere -> stays', async () => {
  reset(); c.setAdminChat(ADM);
  replies.getChatMember = (b: any) => ({ ok: true, result: { status: b.chat_id === ADM ? 'member' : 'member' } });
  await c.onChatMemberUpdate(cm(CH, 60, 'administrator', 'member'), CH);
  assert.deepStrictEqual(calls.filter(x => ['banChatMember', 'unbanChatMember'].includes(x.method)).map(x => [x.method, x.body.chat_id, x.body.user_id]), [['banChatMember', ADM, 60], ['unbanChatMember', ADM, 60]]);
  // still admin in the general chat: stays
  calls = [];
  replies.getChatMember = (b: any) => ({ ok: true, result: { status: b.chat_id === GEN ? 'administrator' : 'member' } });
  await c.onChatMemberUpdate(cm(CH, 61, 'administrator', 'member'), CH);
  assert.strictEqual(used('banChatMember').length, 0);
  // not in the admins chat at all: nothing
  calls = []; replies.getChatMember = () => ({ ok: true, result: { status: 'left' } });
  await c.onChatMemberUpdate(cm(CH, 62, 'administrator', 'left'), CH);
  assert.strictEqual(used('banChatMember').length, 0);
  // owner and bot are never kicked
  calls = []; replies.getChatMember = () => ({ ok: true, result: { status: 'member' } });
  await c.onChatMemberUpdate(cm(CH, OWNER, 'administrator', 'member'), CH);
  await c.onChatMemberUpdate(cm(CH, 777, 'administrator', 'member'), CH);
  assert.strictEqual(used('banChatMember').length, 0);
  // other chats are ignored
  await c.onChatMemberUpdate(cm(-12345, 63, 'administrator', 'member'), CH);
  assert.strictEqual(used('banChatMember').length, 0);
});

test('chat_member join in the general chat greets once; promoted users stop being newcomers', async () => {
  reset();
  await c.onChatMemberUpdate({ chat: { id: GEN, type: 'supergroup' }, from: { id: 70 }, old_chat_member: { status: 'left', user: { id: 70, first_name: 'Z' } }, new_chat_member: { status: 'member', user: { id: 70, first_name: 'Z' } } }, CH);
  assert.strictEqual(used('sendMessage').filter(x => /Добро пожаловать/.test(x.body.text)).length, 1);
  assert.ok(c.isNewcomer(GEN, 70));
  await c.onChatMemberUpdate({ chat: { id: GEN, type: 'supergroup' }, from: { id: OWNER }, old_chat_member: { status: 'member', user: { id: 70 } }, new_chat_member: { status: 'administrator', user: { id: 70 } } }, CH);
  assert.ok(!c.isNewcomer(GEN, 70));
});

test('mirror is off by default and only on with the flag; the owner copy never depends on it', async () => {
  reset(); c.setAdminChat(ADM);
  await c.mirrorToAdminChat('x');
  assert.strictEqual(calls.length, 0); // no token + flag off
  assert.strictEqual(c.mirrorEnabled(), false);
  process.env.ADMIN_CHAT_MIRROR = '1'; assert.strictEqual(c.mirrorEnabled(), true); delete process.env.ADMIN_CHAT_MIRROR;
});

test('Mini App ban/unban is mirrored into the general chat only', async () => {
  reset();
  await c.syncSanctionToChats('ban', 88, Date.now() + 3600_000);
  await c.syncSanctionToChats('unban', 88, null);
  assert.deepStrictEqual(calls.map(x => [x.method, x.body.chat_id, x.body.user_id]), [['banChatMember', GEN, 88], ['unbanChatMember', GEN, 88]]);
  assert.ok(calls[0].body.until_date > 0);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'quanty-menu-'));
delete process.env.TELEGRAM_BOT_TOKEN;
const OWNER = 6346641244;
process.env.OWNER_TELEGRAM_ID = String(OWNER);
const { handleUpdate, buildReplies } = await import('../src/telegram.ts');
const menu = await import('../src/menu.ts');
const mod = await import('../src/moderation.ts');

let uid = 1000;
const cb = (from: number, data: string, type = 'private') => ({ update_id: ++uid, callback_query: { id: 'q' + uid, data, from: { id: from, first_name: 'T' }, message: { message_id: 50, chat: { id: type === 'private' ? from : -100, type } } } });
const msg = (from: number, text: string) => ({ update_id: ++uid, message: { message_id: ++uid, text, chat: { id: from, type: 'private' }, from: { id: from, first_name: 'T' } } });
const kbOf = (c: any) => (c.reply_markup?.inline_keyboard || []).flat();
const URL = 'https://ex.test';

test('private /start: user menu for users, admin menu for the owner (by numeric id)', () => {
  const u = buildReplies(msg(777, '/start'), URL).find(c => c.method === 'sendMessage' && c.reply_markup)!;
  const ub = kbOf(u).map((b: any) => b.text);
  assert.deepStrictEqual(ub.slice(0, 2), ['Открыть Quanty Hub', 'Голосовать за арт']);
  assert.ok(!kbOf(u).some((b: any) => String(b.callback_data || '').startsWith('mn:a')));
  assert.match(String(u.text), /<tg-emoji emoji-id="\d+">/);
  assert.ok(kbOf(u).some((b: any) => b.icon_custom_emoji_id));
  const a = buildReplies(msg(OWNER, '/start'), URL).find(c => c.method === 'sendMessage' && c.reply_markup)!;
  assert.match(String(a.text), /Админ/);
  assert.ok(kbOf(a).some((b: any) => b.callback_data === 'mn:a:mod'));
  // same nickname as owner but other id -> user menu
  const fake = buildReplies({ message: { message_id: 1, text: '/start', chat: { id: 778, type: 'private' }, from: { id: 778, first_name: 'Quanty', username: 'quanty' } } }, URL).find(c => c.method === 'sendMessage' && c.reply_markup)!;
  assert.ok(!kbOf(fake).some((b: any) => String(b.callback_data || '').startsWith('mn:a')));
});

test('regular user cannot open or trigger admin menu callbacks', async () => {
  for (const d of ['mn:a', 'mn:a:mod', 'mn:a:run:status', 'mn:a:in:ban', 'mn:a:do:postvote', 'mn:a:ask:pin', 'mn:uv', 'mn:a:do:mod']) {
    const r: any = await handleUpdate(cb(777, d), URL);
    assert.strictEqual(r?.method, 'answerCallbackQuery', d);
    assert.strictEqual(r?.text, 'Недоступно', d);
  }
  // admin callback from a group is refused even for the owner
  const g: any = await handleUpdate(cb(OWNER, 'mn:a', 'supergroup'), URL);
  assert.strictEqual(g?.text, 'Недоступно');
});

test('user menu navigation edits the same message and returns back', async () => {
  for (const d of ['mn:profile', 'mn:top', 'mn:topall', 'mn:help', 'mn:vote', 'mn:ny', 'mn:fortune', 'mn:link', 'mn:sub', 'mn:u']) {
    const calls = await menu.menuCallback(cb(777, d).callback_query, URL);
    const edit = calls.find(c => c.method === 'editMessageText')!;
    assert.ok(edit, d);
    assert.strictEqual(edit.message_id, 50);
  }
});

test('owner admin sections open; every admin slash command is reachable', async () => {
  const seen = new Set<string>();
  const walk = async (d: string) => {
    const calls = await menu.menuCallback(cb(OWNER, d).callback_query, URL);
    const edit = calls.find(c => c.method === 'editMessageText');
    for (const b of kbOf(edit)) if (b.callback_data) seen.add(b.callback_data);
    return edit;
  };
  for (const s of ['pc', 'pub', 'ord', 'stat', 'mod', 'chat']) await walk('mn:a:' + s);
  for (const l of ['stopword', 'badword', 'faq']) await walk('mn:a:list:' + l);
  await walk('mn:a:modset');
  const need = ['run:status', 'run:tasks', 'run:ping', 'run:digest', 'run:channel', 'run:queue', 'ask:postvote', 'ask:pin', 'run:weektop', 'ask:weektopnow', 'in:linkchannel', 'in:crop', 'run:orders', 'run:stats', 'run:chattop', 'run:chattopall', 'run:bans', 'run:modlog', 'in:ban', 'in:unban', 'in:mute', 'in:unmute', 'in:kick', 'in:whois', 'run:id', 'run:adminchat', 'run:chats', 'ask:groupsetup', 'ask:rules', 'ask:question', 'in:stopwordadd', 'in:badwordadd', 'in:faqadd'];
  for (const n of need) assert.ok(seen.has('mn:a:' + n), 'missing button ' + n);
  for (const n of ['status', 'tasks', 'ping', 'digest', 'channel', 'queue', 'weektop', 'orders', 'stats', 'chattop', 'bans', 'modlog', 'id', 'adminchat', 'chats']) {
    const e = await walk('mn:a:run:' + n);
    assert.ok(e && String(e.text).length > 0, n);
  }
});

test('destructive moderation asks for confirmation and only then applies', async () => {
  menu._clearPending();
  await menu.menuCallback(cb(OWNER, 'mn:a:in:ban').callback_query, URL);
  const r: any = await menu.menuInput({ message_id: 9, text: '555001 спам', chat: { id: OWNER, type: 'private' }, from: { id: OWNER, first_name: 'Q' } }, () => null);
  assert.match(String(r[0].text), /Забанить/);
  assert.strictEqual(mod.isBlockedTelegram(555001), null);
  const done = await menu.menuCallback(cb(OWNER, 'mn:a:do:mod').callback_query, URL);
  assert.ok(done.find(c => c.method === 'editMessageText'));
  assert.strictEqual(mod.isBlockedTelegram(555001), 'ban');
  // a non-owner typing while nothing is pending is not consumed
  assert.strictEqual(await menu.menuInput({ text: 'привет', chat: { id: 777, type: 'private' }, from: { id: 777 } }, () => null), null);
});

test('user idea prompt: next text becomes an idea', async () => {
  menu._clearPending();
  await menu.menuCallback(cb(779, 'mn:idea').callback_query, URL);
  const r: any = await handleUpdate(msg(779, 'Кванти в космосе'), URL);
  assert.strictEqual(r?.method, 'editMessageText'); // webhook-reply mode returns the menu edit
  assert.match(String(r?.text), /Спасибо за идею/);
});

test('custom emoji fallback strips entities and icons', () => {
  const b = menu.stripCustomEmoji({ text: '<tg-emoji emoji-id="1">👑</tg-emoji> x', reply_markup: { inline_keyboard: [[{ text: 'a', icon_custom_emoji_id: '1' }]] } }) as any;
  assert.strictEqual(b.text, '👑 x');
  assert.strictEqual(b.reply_markup.inline_keyboard[0][0].icon_custom_emoji_id, undefined);
});

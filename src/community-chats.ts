/**
 * Community chats: the general chat (the channel's discussion group) and the private admins chat.
 *
 * General chat (GENERAL_CHAT_ID or the linked discussion group):
 *  - COMMUNITY_GROUP_SETUP=1: on boot, make sure members can write (text, media, stickers, polls, links) and cannot
 *    change info, pin or invite. Idempotent: setChatPermissions is called only when something differs.
 *  - CHAT_GUARD=1: bilingual welcome with rules (RU, then EN) and a newcomer guard: links, forwards from channels and
 *    floods from people who joined less than CHAT_NEWCOMER_HOURS (default 24) ago are deleted silently
 *    (the warning text is already written by another bot, so there is no second one). Ban/mute by ID stay in the admin.
 *
 * Admins chat (ADMIN_CHAT_ID or kv chat.admin, set by the owner with /adminchat inside that group):
 *  - the owner (only him, by numeric id) promotes someone to admin in the channel or the general chat -> that person
 *    gets a one-time link (member_limit=1, 24 h) in a private message; if the bot cannot write to them, the owner gets it;
 *  - admin rights removed -> the person is kicked from the admins chat (ban + unban), unless still an admin elsewhere;
 *  - the owner and the bot are never touched; no link is ever logged;
 *  - ADMIN_CHAT_MIRROR=1 (default off) duplicates alerts and the weekly digest into the admins chat.
 */
import { db } from './db.ts';
import { tg, TOKEN } from './tgapi.ts';
import { h } from './format.ts';
import { isTelegramOwner, ownerTelegramId } from './auth.ts';
import { formatRuleList } from './chat-rules.ts';

db.exec(`
CREATE TABLE IF NOT EXISTS tg_chats (
  chat_id INTEGER PRIMARY KEY,
  type TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  seen_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_newcomers (
  chat_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, user_id)
);
CREATE TABLE IF NOT EXISTS admin_invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  outcome TEXT NOT NULL
);
`);

type Api = (method: string, body?: Record<string, unknown>) => Promise<any>;
let api: Api = tg;
export const _setCommunityApi = (f: Api | null) => { api = f || tg; };

const kvGet = (k: string): string | null => (db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as any)?.v ?? null;
const kvSet = (k: string, v: string) => { db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v); };
const flag = (name: string) => /^(1|true|yes|on)$/i.test(String(process.env[name] ?? '').trim());
const num = (v: unknown): number | null => { const n = Number(v); return Number.isFinite(n) && n !== 0 ? n : null; };
const botId = () => Number(process.env.TELEGRAM_BOT_ID || TOKEN.split(':')[0] || 0);
const mask = (id: number) => { const s = String(id); return s.length > 6 ? `${s.slice(0, 4)}…${s.slice(-3)}` : s; };

export const groupSetupEnabled = () => flag('COMMUNITY_GROUP_SETUP');
export const guardEnabled = () => flag('CHAT_GUARD');
export const mirrorEnabled = () => flag('ADMIN_CHAT_MIRROR');
export const newcomerMs = () => { const hrs = Number(process.env.CHAT_NEWCOMER_HOURS); return (Number.isFinite(hrs) && hrs >= 0 && hrs <= 720 ? hrs : 24) * 3_600_000; };

export function generalChatId(): number | null {
  return num(process.env.GENERAL_CHAT_ID) ?? num(kvGet('ch.disc'));
}
/** English-speaking community chat, created 2026-12-16. */
export const ENGLISH_CHAT_ID = num(process.env.ENGLISH_CHAT_ID) ?? -1005967983499;
export const RU_CHAT_INVITE = 'https://t.me/+VgRFvekFE_JmNjRi';
export const EN_CHAT_INVITE = 'https://t.me/+Na3d0QBU4ZUxODky';
export const isEnglishChat = (chatId: number | null | undefined) => !!chatId && Number(chatId) === ENGLISH_CHAT_ID;
export function isCommunityChat(chatId: number | null | undefined): boolean {
  const id = Number(chatId);
  if (!id) return false;
  const general = generalChatId();
  return (!!general && id === general) || id === ENGLISH_CHAT_ID;
}
export function languageNote(chatId: number): string {
  if (isEnglishChat(chatId)) {
    return `🇬🇧 If you are a foreigner, stay here.\nIf you speak Russian, go to the Russian-speaking chat: ${RU_CHAT_INVITE}\n\n🇷🇺 Если ты иностранец, оставайся здесь.\nЕсли ты говоришь по-русски, переходи в русскоязычный чат: ${RU_CHAT_INVITE}`;
  }
  return `🇷🇺 Если ты говоришь по-русски, оставайся здесь.\nЕсли ты иностранец, переходи в англоязычный чат: ${EN_CHAT_INVITE}\n\n🇬🇧 If you speak Russian, stay here.\nIf you are a foreigner, go to the English-speaking chat: ${EN_CHAT_INVITE}`;
}
export function adminChatId(): number | null {
  return num(process.env.ADMIN_CHAT_ID) ?? num(kvGet('chat.admin'));
}
export function setAdminChat(id: number) { kvSet('chat.admin', String(id)); }

// ---------- general chat permissions ----------
export const GENERAL_PERMISSIONS = {
  can_send_messages: true, can_send_audios: true, can_send_documents: true, can_send_photos: true, can_send_videos: true,
  can_send_video_notes: true, can_send_voice_notes: true, can_send_polls: true, can_send_other_messages: true,
  can_add_web_page_previews: true,
  can_change_info: false, can_invite_users: false, can_pin_messages: false, can_manage_topics: false,
} as const;

export function permissionDiff(current: Record<string, unknown> | undefined | null): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(GENERAL_PERMISSIONS)) if (Boolean(current?.[k]) !== v) out.push(`${k}=${v}`);
  return out;
}
const permLine = (p: Record<string, unknown> | undefined | null) => Object.keys(GENERAL_PERMISSIONS).map(k => `${k.replace('can_', '')}:${p?.[k] ? 'yes' : 'no'}`).join(' ');

/** Log (and with apply=true fix) the default member permissions of the general chat. */
export async function setupGeneralChat(apply: boolean): Promise<{ ok: boolean; chatId: number | null; changed: string[]; text: string }> {
  const id = generalChatId();
  if (!id) return { ok: false, chatId: null, changed: [], text: 'general chat is not known yet (link the channel discussion group)' };
  if (!TOKEN && api === tg) return { ok: false, chatId: id, changed: [], text: 'no bot token' };
  const info = await api('getChat', { chat_id: id });
  if (!info?.ok) return { ok: false, chatId: id, changed: [], text: `getChat: ${info?.description || 'failed'}` };
  const diff = permissionDiff(info.result?.permissions);
  const title = info.result?.title || '';
  if (!diff.length) return { ok: true, chatId: id, changed: [], text: `"${title}" permissions already as intended: ${permLine(info.result?.permissions)}` };
  if (!apply) return { ok: true, chatId: id, changed: [], text: `"${title}" differs (${diff.join(', ')}); COMMUNITY_GROUP_SETUP is off, not changed` };
  const r = await api('setChatPermissions', { chat_id: id, permissions: GENERAL_PERMISSIONS, use_independent_chat_permissions: true });
  if (!r?.ok) return { ok: false, chatId: id, changed: [], text: `setChatPermissions: ${r?.description || 'failed'}` };
  const after = await api('getChat', { chat_id: id });
  return { ok: true, chatId: id, changed: diff, text: `"${title}" permissions set (${diff.join(', ')}); now: ${permLine(after?.result?.permissions)}` };
}

// ---------- seen chats ----------
const loggedChats = new Set<number>();
export function noteSeenChat(chat: any, now = Date.now()) {
  if (!chat || !['group', 'supergroup', 'channel'].includes(chat.type)) return;
  const id = Number(chat.id);
  db.prepare('INSERT INTO tg_chats (chat_id, type, title, seen_at) VALUES (?, ?, ?, ?) ON CONFLICT(chat_id) DO UPDATE SET type = excluded.type, title = excluded.title, seen_at = excluded.seen_at')
    .run(id, chat.type, String(chat.title || '').slice(0, 120), now);
  if (!loggedChats.has(id)) { loggedChats.add(id); console.log(`[community] seen ${chat.type} ${id} "${String(chat.title || '').slice(0, 80)}"`); }
}
export function seenChats(): { chat_id: number; type: string; title: string; seen_at: number }[] {
  return (db.prepare('SELECT * FROM tg_chats ORDER BY seen_at DESC LIMIT 20').all() as any[]).map(r => ({ ...r, chat_id: Number(r.chat_id) }));
}
const ADMIN_TITLE = /admin|админ/i;
const looksLikeAdminChat = (title: string) => ADMIN_TITLE.test(title) && /quanty/i.test(title);

async function announceAdminChat(id: number) {
  await api('sendMessage', { chat_id: id, text: '🔐 Админский чат подключён. / Admins chat is connected.' });
}
/** Owner-only: this chat becomes the admins chat. */
export async function connectAdminChat(chat: any, fromId: number | string | undefined): Promise<string> {
  if (!isTelegramOwner(fromId)) return '';
  if (!['group', 'supergroup'].includes(chat?.type)) return 'Это команда для группы / This command is for a group.';
  const id = Number(chat.id);
  if (adminChatId() === id) return `Уже подключён / Already connected (${mask(id)})`;
  setAdminChat(id);
  console.log(`[community] admin chat set ${id} "${String(chat.title || '').slice(0, 80)}"`);
  await announceAdminChat(id).catch(() => {});
  return '';
}

// ---------- joins, welcome, newcomer guard ----------
export function welcomeHtml(users: { id: number; name: string }[], chatId = 0): string {
  const who = users.slice(0, 3).map(u => `<a href="tg://user?id=${u.id}">${h(u.name || 'друг')}</a>`).join(', ') + (users.length > 3 ? ` +${users.length - 3}` : '');
  const note = languageNote(chatId);
  if (isEnglishChat(chatId)) {
    return `🇬🇧 <b>Welcome, ${who}!</b>\nThis is the Quanty family chat: art, polls and chatter.\n\n<b>Rules</b>\n${formatRuleList('en')}\n\n👋 <b>Добро пожаловать, ${who}!</b>\nЭто чат семьи Quanty: арты, опросы и болтовня.\n\n<b>Правила</b>\n${formatRuleList('ru')}\n\n${note}`;
  }
  return `👋 <b>Добро пожаловать, ${who}!</b>\nЭто чат семьи Quanty: арты, опросы и болтовня.\n\n<b>Правила</b>\n${formatRuleList('ru')}\n\n🇬🇧 <b>Welcome, ${who}!</b>\nThis is the Quanty family chat: art, polls and chatter.\n\n<b>Rules</b>\n${formatRuleList('en')}\n\n${note}`;
}

const lastWelcome = new Map<number, number>();
const pendingWelcome = new Map<number, { id: number; name: string }[]>();
/** Returns true when this join is new for the chat (first time seen). */
export function noteJoin(chatId: number, userId: number, now = Date.now()): boolean {
  const r = db.prepare('INSERT OR IGNORE INTO chat_newcomers (chat_id, user_id, joined_at) VALUES (?, ?, ?)').run(chatId, userId, now);
  db.prepare('DELETE FROM chat_newcomers WHERE joined_at < ?').run(now - 30 * 86_400_000);
  return Number(r.changes) > 0;
}
export const isNewcomer = (chatId: number, userId: number, now = Date.now()) => {
  const r = db.prepare('SELECT joined_at FROM chat_newcomers WHERE chat_id = ? AND user_id = ?').get(chatId, userId) as any;
  return !!r && now - Number(r.joined_at) < newcomerMs();
};
const forgetNewcomer = (chatId: number, userId: number) => { db.prepare('DELETE FROM chat_newcomers WHERE chat_id = ? AND user_id = ?').run(chatId, userId); };

async function welcome(chatId: number, users: { id: number; name: string }[], now: number) {
  if (!guardEnabled() || !users.length) return;
  const q = pendingWelcome.get(chatId) || [];
  q.push(...users);
  pendingWelcome.set(chatId, q);
  if (now - (lastWelcome.get(chatId) || 0) < 30_000) return; // a wave of joins is greeted by the next message, not one by one
  lastWelcome.set(chatId, now);
  const batch = pendingWelcome.get(chatId) || []; pendingWelcome.delete(chatId);
  await api('sendMessage', { chat_id: chatId, text: welcomeHtml(batch, chatId), parse_mode: 'HTML', link_preview_options: { is_disabled: true } }).catch(() => {});
}

const nameOf = (u: any) => [u?.first_name, u?.last_name].filter(Boolean).join(' ') || u?.username || '';
const URL_RE = /(https?:\/\/|www\.|t\.me\/|tg:\/\/|\b[a-z0-9-]{2,}\.(com|ru|org|net|io|me|xyz|gg|ly|cc|info|site|online|shop|top|club|app|link|bio)\b)/i;
export function hasLinkLike(m: any): boolean {
  const text = String(m?.text || m?.caption || '');
  const ents = [...(m?.entities || []), ...(m?.caption_entities || [])];
  if (ents.some((e: any) => e.type === 'url' || e.type === 'text_link')) return true;
  if (m?.forward_origin?.type === 'channel' || m?.forward_from_chat) return true;
  return URL_RE.test(text);
}
const floodLog = new Map<string, number[]>();
export const FLOOD_MAX = 5; export const FLOOD_WINDOW_MS = 15_000; export const FLOOD_MUTE_S = 600;
export function isFlood(chatId: number, userId: number, now: number): boolean {
  const k = `${chatId}:${userId}`;
  const arr = (floodLog.get(k) || []).filter(t => now - t < FLOOD_WINDOW_MS);
  arr.push(now); floodLog.set(k, arr);
  if (floodLog.size > 2000) floodLog.clear();
  return arr.length > FLOOD_MAX;
}
export const _resetCommunity = () => { floodLog.clear(); lastWelcome.clear(); pendingWelcome.clear(); loggedChats.clear(); };

/** Group message in the general chat. Returns true when the message was removed. */
export async function guardMessage(m: any, now = Date.now()): Promise<boolean> {
  const chatId = Number(m?.chat?.id);
  if (!guardEnabled() || !isCommunityChat(chatId)) return false;
  // join service message (when chat_member updates do not arrive)
  if (Array.isArray(m.new_chat_members)) {
    const fresh = m.new_chat_members.filter((u: any) => !u.is_bot && noteJoin(chatId, Number(u.id), now)).map((u: any) => ({ id: Number(u.id), name: nameOf(u) }));
    if (fresh.length) await welcome(chatId, fresh, now);
    return false;
  }
  const from = m.from;
  if (!from || from.is_bot || m.sender_chat || m.is_automatic_forward) return false;
  if (isTelegramOwner(from.id) || Number(from.id) === botId()) return false;
  if (!isNewcomer(chatId, Number(from.id), now)) return false;
  const flood = isFlood(chatId, Number(from.id), now);
  if (hasLinkLike(m) || flood) {
    await api('deleteMessage', { chat_id: chatId, message_id: m.message_id }).catch(() => {});
    if (flood) await api('restrictChatMember', { chat_id: chatId, user_id: Number(from.id), permissions: { can_send_messages: false }, use_independent_chat_permissions: true, until_date: Math.floor(now / 1000) + FLOOD_MUTE_S }).catch(() => {});
    console.log(`[community] removed ${flood ? 'flood' : 'link'} from newcomer ${mask(Number(from.id))}`);
    return true;
  }
  return false;
}

// ---------- chat_member: welcome + admin sync ----------
const ADMIN_STATUSES = ['administrator', 'creator'];
const IN_STATUSES = ['member', 'restricted', 'administrator', 'creator'];
const dmOwner = (text: string) => { const o = ownerTelegramId(); return o ? api('sendMessage', { chat_id: o, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } }) : Promise.resolve({ ok: false }); };

async function isInChat(chatId: number, userId: number): Promise<string | null> {
  const r = await api('getChatMember', { chat_id: chatId, user_id: userId });
  return r?.ok ? String(r.result?.status || '') : null;
}

export async function issueAdminInvite(user: any, now = Date.now()): Promise<'sent' | 'owner' | 'skipped' | 'failed'> {
  const chat = adminChatId();
  const uid = Number(user?.id);
  if (!chat || !uid || user?.is_bot || isTelegramOwner(uid) || uid === botId()) return 'skipped';
  const st = await isInChat(chat, uid);
  if (st && IN_STATUSES.includes(st)) return 'skipped';
  const link = await api('createChatInviteLink', { chat_id: chat, member_limit: 1, expire_date: Math.floor(now / 1000) + 86_400, name: `admin ${uid}`.slice(0, 32) });
  const url = link?.ok ? String(link.result?.invite_link || '') : '';
  if (!url) {
    db.prepare('INSERT INTO admin_invites (user_id, created_at, outcome) VALUES (?, ?, ?)').run(uid, now, 'failed');
    await dmOwner(`⚠️ Не смог создать ссылку в админский чат для ${h(nameOf(user) || uid)} (<code>${uid}</code>): ${h(String(link?.description || 'нет прав'))}.\nCould not create the admins chat link.`).catch(() => {});
    return 'failed';
  }
  const text = `🔐 <b>Тебе выданы права админа.</b>\nВот одноразовая ссылка в админский чат (действует 24 часа, только для тебя):\n${url}\n\n🇬🇧 <b>You were made an admin.</b>\nOne-time link to the admins chat (valid for 24 hours, for you only):\n${url}`;
  const r = await api('sendMessage', { chat_id: uid, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
  if (r?.ok) { db.prepare('INSERT INTO admin_invites (user_id, created_at, outcome) VALUES (?, ?, ?)').run(uid, now, 'sent'); return 'sent'; }
  db.prepare('INSERT INTO admin_invites (user_id, created_at, outcome) VALUES (?, ?, ?)').run(uid, now, 'owner');
  await dmOwner(`🔐 Новый админ ${h(nameOf(user) || uid)} (<code>${uid}</code>) ещё не нажимал Старт, написать ему не могу. Перешли ему эту одноразовую ссылку (24 часа):\n${url}\n\n🇬🇧 The new admin has not started the bot. Please forward this one-time link (24 h) to them.`).catch(() => {});
  return 'owner';
}

export async function kickFromAdminChat(user: any, otherChats: number[] = []): Promise<'kicked' | 'skipped'> {
  const chat = adminChatId();
  const uid = Number(user?.id);
  if (!chat || !uid || user?.is_bot || isTelegramOwner(uid) || uid === botId()) return 'skipped';
  for (const c of otherChats) { const s = await isInChat(c, uid); if (s && ADMIN_STATUSES.includes(s)) return 'skipped'; }
  const st = await isInChat(chat, uid);
  if (!st || !['member', 'restricted', 'administrator'].includes(st)) return 'skipped';
  const b = await api('banChatMember', { chat_id: chat, user_id: uid });
  if (!b?.ok) { await dmOwner(`⚠️ Не смог убрать ${h(nameOf(user) || uid)} (<code>${uid}</code>) из админского чата: ${h(String(b?.description || ''))}`).catch(() => {}); return 'skipped'; }
  await api('unbanChatMember', { chat_id: chat, user_id: uid, only_if_banned: true });
  await dmOwner(`🔒 ${h(nameOf(user) || uid)} (<code>${uid}</code>): права админа сняты, убрал из админского чата.\nAdmin rights removed, kicked from the admins chat.`).catch(() => {});
  return 'kicked';
}

/** chat_member update from the channel or the general chat. */
export async function onChatMemberUpdate(cm: any, channelId: number | null, now = Date.now()): Promise<void> {
  const chatId = Number(cm?.chat?.id);
  const general = generalChatId();
  const isChannel = !!channelId && chatId === channelId;
  const isGeneral = !!general && chatId === general;
  const isEnglish = isEnglishChat(chatId);
  if (!isChannel && !isGeneral && !isEnglish) return;
  const nm = cm.new_chat_member || {}; const om = cm.old_chat_member || {};
  const user = nm.user || om.user;
  if (!user?.id) return;
  const wasAdmin = ADMIN_STATUSES.includes(om.status); const isAdmin = ADMIN_STATUSES.includes(nm.status);
  if ((isGeneral || isEnglish) && !user.is_bot) {
    const wasIn = IN_STATUSES.includes(om.status); const isIn = IN_STATUSES.includes(nm.status);
    if (!wasIn && isIn && !isAdmin && noteJoin(chatId, Number(user.id), now)) await welcome(chatId, [{ id: Number(user.id), name: nameOf(user) }], now);
    if (isAdmin) forgetNewcomer(chatId, Number(user.id));
  }
  if (!adminChatId()) return;
  if (!wasAdmin && isAdmin && isTelegramOwner(cm.from?.id)) {
    const r = await issueAdminInvite(user, now);
    console.log(`[community] admin promoted ${mask(Number(user.id))}: invite ${r}`);
  } else if (wasAdmin && !isAdmin) {
    const others = [channelId, general].filter((x): x is number => !!x && x !== chatId);
    const r = await kickFromAdminChat(user, others);
    console.log(`[community] admin rights removed ${mask(Number(user.id))}: ${r}`);
  }
}

// ---------- update entry point ----------
export function noteUpdateChats(u: any, now = Date.now()) {
  const chat = u?.my_chat_member?.chat || u?.chat_member?.chat || u?.message?.chat || u?.edited_message?.chat || u?.callback_query?.message?.chat;
  noteSeenChat(chat, now);
  if (!adminChatId() && chat && ['group', 'supergroup'].includes(chat.type) && looksLikeAdminChat(String(chat.title || ''))) {
    const fromId = u?.my_chat_member?.from?.id ?? u?.message?.from?.id;
    if (isTelegramOwner(fromId)) connectAdminChat(chat, fromId).catch(() => {});
  }
}

// ---------- mirror ----------
/** Optional copy of alerts and the digest into the admins chat (ADMIN_CHAT_MIRROR=1). Never throws. */
export async function mirrorToAdminChat(html: string): Promise<void> {
  const chat = adminChatId();
  if (!mirrorEnabled() || !chat || !TOKEN) return;
  try { await api('sendMessage', { chat_id: chat, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true } }); } catch { /* the owner copy is the one that matters */ }
}

// ---------- ban/unban from the Mini App admin -> Telegram chats ----------
export async function syncSanctionToChats(kind: 'ban' | 'unban', userId: number, untilMs: number | null) {
  if (!TOKEN && api === tg) return;
  const chats = [generalChatId()].filter((x): x is number => !!x);
  for (const chat_id of chats) {
    try {
      if (kind === 'ban') await api('banChatMember', { chat_id, user_id: userId, ...(untilMs ? { until_date: Math.floor(untilMs / 1000) } : {}) });
      else await api('unbanChatMember', { chat_id, user_id: userId, only_if_banned: true });
    } catch { /* the sanction is stored anyway and the gate deletes their messages */ }
  }
}

// ---------- boot ----------
export async function startCommunity() {
  if (!TOKEN) return;
  try {
    const r = await setupGeneralChat(groupSetupEnabled());
    console.log(`[community] general chat ${r.chatId ? mask(r.chatId) : '-'}: ${r.text}`);
  } catch (e: any) { console.error('[community] setup failed', String(e?.message || e).replace(/\d{6,}:[\w-]{20,}/g, '[token]')); }
  const a = adminChatId();
  console.log(a ? `[community] admin chat ${mask(a)}` : '[community] admin chat not set (send /adminchat inside the admins group as the owner)');
  void import('./apology-dm.ts').then(m => m.maybeSendFalsePositiveApologies()).catch((e: any) => {
    console.error('[apology-dm] failed', String(e?.message || e));
  });
}

// ---------- owner commands (private) ----------
export async function ownerChatsCommand(cmd: string): Promise<string> {
  if (cmd === '/groupsetup') {
    const r = await setupGeneralChat(true);
    return r.ok ? `✅ ${h(r.text)}` : `⚠️ ${h(r.text)}`;
  }
  if (cmd === '/adminchat') {
    const a = adminChatId();
    return a ? `🔐 Админский чат / Admins chat: <code>${a}</code>${process.env.ADMIN_CHAT_ID ? ' (ADMIN_CHAT_ID)' : ''}\nЗеркало алертов / mirror: ${mirrorEnabled() ? 'on' : 'off'}`
      : '🔐 Админский чат не задан. Напиши <code>/adminchat</code> внутри группы «Админы | Admins» (я должен быть там админом).\nNot set: send /adminchat inside the admins group.';
  }
  const rows = seenChats();
  return rows.length ? '💬 <b>Группы, которые я видел / Chats seen</b>\n' + rows.map(r => `<code>${r.chat_id}</code> · ${r.type} · ${h(r.title)}`).join('\n') : 'Пока ничего не видел / Nothing seen yet';
}

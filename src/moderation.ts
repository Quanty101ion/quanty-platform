/**
 * Owner moderation for the Telegram bot: /ban, /unban, /mute, /unmute, /kick, /bans, /whois, /id.
 *
 * - Rights: only the owner by numeric Telegram id (OWNER_TELEGRAM_ID, default 6346641244). A nickname alone gives nothing.
 * - Target: a reply to the person's message, a text mention, a numeric id, or @username the bot has already seen.
 * - Bans and mutes live in SQLite ($DATA_DIR/quanty.db, tables tg_sanctions and tg_users) and survive restarts.
 * - The bot ignores banned/muted users everywhere (commands, buttons, reactions). Where the bot is an admin
 *   (the current group, the linked channel's discussion group, the channel for bans), it also calls
 *   banChatMember / restrictChatMember.
 * - Never a target: the owner (id or OWNER_TG_USERNAME), this bot, any bot account (the channel's ad bot included),
 *   Telegram service accounts, PROTECTED_TG_IDS / PROTECTED_TG_USERNAMES / AD_BOT_USERNAME / AD_BOT_ID.
 *   The linked channel's own posts (automatic forwards) are never touched. A comment written on behalf of some other
 *   channel is a channel sender: /ban and /kick then use banChatSenderChat.
 * - The owner may write anonymously (from = GroupAnonymousBot 1087968824, sender_chat = the group) or on behalf of the
 *   linked channel: such commands count as the owner's (only admins can send like that, same rule as /rules, /faq).
 * - Russian aliases: /кик, /бан, /разбан, /мут, /размут, /баны, /кто, /ид (also without the slash when it is a reply).
 * - Replies inside a comment thread / forum topic: when reply_to_message is only the thread root (the auto-forwarded
 *   channel post or the "topic created" service message) the real target comes from external_reply.
 */
import { db } from './db.ts';
import { h } from './format.ts';
import { isTelegramOwner, isOwnerUsername } from './auth.ts';
import { TOKEN } from './tgapi.ts';
import { getChannel } from './channel.ts';
import { notOwnerModeration, pick } from './persona.ts';
import { logMod } from './modlog.ts';

db.exec(`
CREATE TABLE IF NOT EXISTS tg_users (
  user_id INTEGER PRIMARY KEY,
  username TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  is_bot INTEGER NOT NULL DEFAULT 0,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tg_users_username ON tg_users (username);
CREATE TABLE IF NOT EXISTS tg_sanctions (
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  until INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind)
);
`);

type Call = { method: string; optional?: boolean } & Record<string, unknown>;
type Api = (method: string, body?: Record<string, unknown>) => Promise<any>;
export type Kind = 'ban' | 'mute';
export type Sanction = { user_id: number; kind: Kind; reason: string; until: number | null; created_at: number };

const EKB_OFFSET_MS = 5 * 3_600_000;
/** Telegram (777000), GroupAnonymousBot (1087968824), Channel_Bot (136817688). */
const SERVICE_IDS = new Set([777000, 1087968824, 136817688]);
const botId = () => Number(process.env.TELEGRAM_BOT_ID || TOKEN.split(':')[0] || 0);
const envList = (...keys: string[]) => keys.flatMap(k => String(process.env[k] || '').split(/[\s,]+/)).map(s => s.trim().replace(/^@/, '').toLowerCase()).filter(Boolean);

export const MOD_COMMANDS = ['/ban', '/unban', '/mute', '/unmute', '/kick', '/bans', '/whois', '/id'];
const RU_ALIASES: Record<string, string> = {
  'бан': '/ban', 'разбан': '/unban', 'анбан': '/unban', 'мут': '/mute', 'размут': '/unmute', 'анмут': '/unmute',
  'кик': '/kick', 'баны': '/bans', 'кто': '/whois', 'ид': '/id', 'айди': '/id',
};
/**
 * Canonical moderation command of a message text, or ''. Accepts /kick, /kick@Bot, /кик, and (only when the message is a
 * reply, so ordinary chat text is never taken for a command) «кик» without the slash.
 */
export function modCommandOf(text: string, isReply = false): string {
  const head = String(text || '').trim().split(/\s+/)[0] || '';
  const slash = head.startsWith('/');
  if (!slash && !isReply) return '';
  const name = head.replace(/^\//, '').split('@')[0].toLowerCase();
  const cmd = '/' + name;
  if (MOD_COMMANDS.includes(cmd)) return cmd;
  return RU_ALIASES[name] || '';
}
/** Owner by numeric id, or the owner writing anonymously / on behalf of the linked channel (only admins can). */
export function isOwnerMessage(m: any): boolean {
  if (!m) return false;
  if (m.sender_chat) {
    const sid = Number(m.sender_chat.id);
    const ch = getChannel();
    return sid === Number(m.chat?.id) || (ch?.id != null && sid === Number(ch.id)) || (ch?.discussionId != null && sid === Number(ch.discussionId));
  }
  return !!m.from && isTelegramOwner(m.from.id);
}

// ---------- storage ----------
const displayName = (u: any) => [u?.first_name, u?.last_name].filter(Boolean).join(' ').slice(0, 120);
/** Remember who wrote (id ↔ @username), so /ban @username works later. */
export function noteTelegramUser(u: any, now = Date.now()) {
  const id = Number(u?.id);
  if (!Number.isSafeInteger(id) || id <= 0) return;
  db.prepare(`INSERT INTO tg_users (user_id, username, name, is_bot, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET username = excluded.username, name = excluded.name, is_bot = excluded.is_bot, last_seen = excluded.last_seen`)
    .run(id, String(u.username || '').toLowerCase(), displayName(u), u.is_bot ? 1 : 0, now, now);
}
export function seenUser(id: number): { user_id: number; username: string; name: string; is_bot: number; first_seen: number; last_seen: number } | null {
  return (db.prepare('SELECT * FROM tg_users WHERE user_id = ?').get(id) as any) ?? null;
}
function seenByUsername(username: string) {
  return (db.prepare('SELECT * FROM tg_users WHERE username = ? ORDER BY last_seen DESC LIMIT 1').get(username.replace(/^@/, '').toLowerCase()) as any) ?? null;
}
export function setSanction(userId: number, kind: Kind, reason = '', until: number | null = null, now = Date.now()) {
  db.prepare(`INSERT INTO tg_sanctions (user_id, kind, reason, until, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id, kind) DO UPDATE SET reason = excluded.reason, until = excluded.until, created_at = excluded.created_at`)
    .run(userId, kind, reason.slice(0, 200), until, now);
}
export function clearSanction(userId: number, kind: Kind): boolean {
  return Number(db.prepare('DELETE FROM tg_sanctions WHERE user_id = ? AND kind = ?').run(userId, kind).changes) > 0;
}
export function activeSanction(userId: number | string, kind: Kind, now = Date.now()): Sanction | null {
  const id = Number(userId);
  if (!Number.isSafeInteger(id)) return null;
  const r = db.prepare('SELECT * FROM tg_sanctions WHERE user_id = ? AND kind = ?').get(id, kind) as any;
  if (!r) return null;
  if (r.until != null && Number(r.until) <= now) { clearSanction(id, kind); return null; }
  return { ...r, user_id: Number(r.user_id), until: r.until == null ? null : Number(r.until) };
}
export function listSanctions(now = Date.now()): Sanction[] {
  db.prepare('DELETE FROM tg_sanctions WHERE until IS NOT NULL AND until <= ?').run(now);
  return (db.prepare('SELECT * FROM tg_sanctions ORDER BY created_at DESC').all() as any[]).map(r => ({ ...r, user_id: Number(r.user_id), until: r.until == null ? null : Number(r.until) }));
}
/** Banned or muted (the owner never is). Used by the bot, the Mini App vote endpoint and XP hooks. */
export function isBlockedTelegram(userId: number | string | undefined | null, now = Date.now()): Kind | null {
  if (userId == null || isTelegramOwner(userId)) return null;
  if (activeSanction(userId, 'ban', now)) return 'ban';
  if (activeSanction(userId, 'mute', now)) return 'mute';
  return null;
}

// ---------- protection ----------
/** Reason the user can never be a moderation target, or null. */
export function protectedReason(id: number, username = '', isBot = false): string | null {
  const uname = username.replace(/^@/, '').toLowerCase();
  if (isTelegramOwner(id) || isOwnerUsername(uname)) return '🛡 Это твой аккаунт, Кванти. Владельца модерировать нельзя.';
  if (id === botId()) return '🦊 Себя банить? Хитро, но нет.';
  if (SERVICE_IDS.has(id)) return '🛡 Это служебный аккаунт Telegram, его не трогаю.';
  if (envList('PROTECTED_TG_IDS', 'AD_BOT_ID').includes(String(id))) return '🛡 Этот аккаунт в списке защищённых.';
  if (uname && envList('PROTECTED_TG_USERNAMES', 'AD_BOT_USERNAME').includes(uname)) return '🛡 Этот аккаунт в списке защищённых.';
  if (isBot || seenUser(id)?.is_bot) return '🛡 Ботов (и рекламного бота канала) не трогаю.';
  return null;
}

// ---------- parsing ----------
const DUR_RE = /^(\d{1,4})(m|min|м|мин|h|ч|d|д|w|н)$/i;
export function parseDuration(s: string): number | null {
  const m = DUR_RE.exec(s.trim());
  if (!m) return null;
  const n = Number(m[1]); const u = m[2].toLowerCase();
  const unit = ['m', 'min', 'м', 'мин'].includes(u) ? 60_000 : ['h', 'ч'].includes(u) ? 3_600_000 : ['d', 'д'].includes(u) ? 86_400_000 : 7 * 86_400_000;
  return n > 0 ? n * unit : null;
}
export function fmtUntil(ms: number | null): string {
  if (ms == null) return 'навсегда';
  const d = new Date(ms + EKB_OFFSET_MS); const p = (x: number) => String(x).padStart(2, '0');
  return `до ${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} (Екб)`;
}

type Target = { kind?: 'user' | 'chat'; id: number; username: string; name: string; isBot: boolean };
type Resolved = { target: Target; rest: string[] } | { error: string };
const THREAD_ROOT_HINT = '📣 Это начало ветки (пост канала или создание темы), а не сообщение человека.\nОтветь командой прямо на комментарий нужного человека или укажи его ID / @username.';
const userTarget = (u: any): Target => ({ kind: 'user', id: Number(u.id), username: u.username || '', name: displayName(u), isBot: !!u.is_bot });
const chatTarget = (c: any): Target => ({ kind: 'chat', id: Number(c.id), username: c.username || '', name: String(c.title || '').slice(0, 120), isBot: false });
/** The message only anchors a thread (auto-forwarded channel post, "topic created"), it is not somebody's comment. */
function isThreadRoot(r: any, m: any): boolean {
  if (!r) return false;
  if (r.is_automatic_forward) return true;
  if (r.forum_topic_created) return true;
  return !!m?.is_topic_message && !!m?.message_thread_id && Number(r.message_id) === Number(m.message_thread_id);
}
/** Target from the replied-to message (reply_to_message), falling back to external_reply when that is only a thread root. */
function repliedTarget(m: any): Resolved | null {
  const r = m.reply_to_message;
  const ext = m.external_reply;
  const rootOnly = !!r && isThreadRoot(r, m);
  if (r && !rootOnly) {
    if (r.sender_chat && Number(r.sender_chat.id) !== Number(m.chat?.id)) {
      // a comment written on behalf of a channel (not the linked channel's own post)
      const ch = getChannel();
      if (ch?.id != null && Number(r.sender_chat.id) === Number(ch.id)) return { error: '📣 Это пост канала (нашего), его не трогаю.' };
      return { target: chatTarget(r.sender_chat), rest: [] };
    }
    if (r.sender_chat) return { error: '🕶 Это анонимный админ группы. Telegram не показывает, кто это, поэтому выгнать его командой нельзя.' };
    if (!r.from) return { error: '🤷 Не вижу автора этого сообщения (оно удалено или недоступно). Укажи ID / @username.' };
    return { target: userTarget(r.from), rest: [] };
  }
  if (ext?.origin) {
    const o = ext.origin;
    if (o.type === 'user' && o.sender_user) return { target: userTarget(o.sender_user), rest: [] };
    if (o.type === 'chat' && o.sender_chat && Number(o.sender_chat.id) !== Number(m.chat?.id)) return { target: chatTarget(o.sender_chat), rest: [] };
    if (o.type === 'channel' && o.chat) {
      const ch = getChannel();
      if (ch?.id != null && Number(o.chat.id) === Number(ch.id)) return { error: '📣 Это пост канала (нашего), его не трогаю.' };
      return { target: chatTarget(o.chat), rest: [] };
    }
  }
  if (rootOnly) return { error: THREAD_ROOT_HINT };
  return null;
}
export function resolveTarget(m: any, args: string[]): Resolved {
  const mention = (m.entities || []).find((e: any) => e.type === 'text_mention' && e.user);
  if (mention) {
    const full = String(m.text || '');
    const rest = (full.slice(0, mention.offset) + ' ' + full.slice(mention.offset + mention.length)).trim().split(/\s+/).slice(1);
    return { target: userTarget(mention.user), rest };
  }
  const explicit = !!(args[0] && (/^\d{3,}$/.test(args[0]) || args[0].startsWith('@')));
  if (!explicit) {
    const rt = repliedTarget(m);
    if (rt) return 'error' in rt ? rt : { target: rt.target, rest: args };
  }
  const a = args[0] || '';
  if (/^\d{3,}$/.test(a)) {
    const s = seenUser(Number(a));
    return { target: { kind: 'user', id: Number(a), username: s?.username || '', name: s?.name || '', isBot: !!s?.is_bot }, rest: args.slice(1) };
  }
  if (/^@[A-Za-z0-9_]{3,32}$/.test(a)) {
    if (isOwnerUsername(a)) return { error: '🛡 Это твой аккаунт, Кванти. Владельца модерировать нельзя.' };
    const s = seenByUsername(a);
    if (!s) return { error: `🤔 Не видел ${h(a)} в чатах, поэтому не знаю его ID. Ответь командой на его сообщение или укажи числовой ID.` };
    return { target: { kind: 'user', id: Number(s.user_id), username: s.username, name: s.name, isBot: !!s.is_bot }, rest: args.slice(1) };
  }
  return { error: 'Кого? Ответь командой на сообщение или укажи ID / @username.\nНапример: <code>/ban 123456789 спам</code>' };
}
const who = (t: { id: number; username?: string; name?: string }) =>
  `${t.name ? `<b>${h(t.name)}</b> ` : ''}${t.username ? `@${h(t.username)} ` : ''}<code>${t.id}</code>`;

// ---------- Telegram side ----------
function chatsFor(kind: 'ban' | 'mute' | 'kick', chat: any): number[] {
  const out: number[] = [];
  if (chat && (chat.type === 'group' || chat.type === 'supergroup')) out.push(Number(chat.id));
  const ch = getChannel();
  if (ch?.discussionId) out.push(Number(ch.discussionId));
  if (kind === 'ban' && ch?.id) out.push(Number(ch.id));
  return [...new Set(out)];
}
type ApplyResult = { note: string; ok: number; failed: number; here: 'ok' | 'fail' | 'none' };
/** Human explanation of a Bot API refusal. */
export function explainTgError(desc: string): string {
  const d = String(desc || '').toLowerCase();
  if (/not enough rights|chat_admin_required|need administrator|can't restrict|not an admin/.test(d)) return 'у меня нет права «Блокировка пользователей» в этой группе';
  if (/user_is_an_administrator|administrator of the chat|chat owner/.test(d)) return 'это админ или владелец группы, Telegram не даёт его выгнать';
  if (/user_not_participant|participant_id_invalid|user not found|member not found/.test(d)) return 'его уже нет в группе';
  if (/chat not found/.test(d)) return 'меня нет в этом чате';
  return String(desc || 'ошибка').slice(0, 80);
}
async function applyInChats(api: Api | null, kind: 'ban' | 'unban' | 'mute' | 'unmute' | 'kick', target: Target, chat: any, until: number | null): Promise<ApplyResult> {
  const isChat = target.kind === 'chat';
  let chats = chatsFor(kind === 'unban' ? 'ban' : kind === 'unmute' ? 'mute' : kind as any, chat);
  if (isChat) chats = chats.filter(c => c !== target.id && (!getChannel()?.id || c !== Number(getChannel()!.id)));
  if (!chats.length) return { note: '', ok: 0, failed: 0, here: 'none' };
  if (!api || !TOKEN) return { note: '\n<i>Без токена бота в чатах ничего не меняю, только мой список.</i>', ok: 0, failed: 0, here: 'none' };
  const untilSec = until ? Math.floor(until / 1000) : undefined;
  const ok: number[] = [], fail: string[] = [];
  let here: ApplyResult['here'] = 'none';
  for (const chat_id of chats) {
    let r: any;
    try {
      if (isChat) {
        if (kind === 'unban') r = await api('unbanChatSenderChat', { chat_id, sender_chat_id: target.id });
        else r = await api('banChatSenderChat', { chat_id, sender_chat_id: target.id }); // /ban and /kick of a channel sender
      }
      else if (kind === 'ban') r = await api('banChatMember', { chat_id, user_id: target.id, revoke_messages: false, ...(untilSec ? { until_date: untilSec } : {}) });
      else if (kind === 'unban') r = await api('unbanChatMember', { chat_id, user_id: target.id, only_if_banned: true });
      else if (kind === 'mute') r = await api('restrictChatMember', { chat_id, user_id: target.id, permissions: { can_send_messages: false, can_send_audios: false, can_send_documents: false, can_send_photos: false, can_send_videos: false, can_send_video_notes: false, can_send_voice_notes: false, can_send_polls: false, can_send_other_messages: false, can_add_web_page_previews: false }, use_independent_chat_permissions: true, ...(untilSec ? { until_date: untilSec } : {}) });
      else if (kind === 'unmute') r = await api('restrictChatMember', { chat_id, user_id: target.id, permissions: { can_send_messages: true, can_send_audios: true, can_send_documents: true, can_send_photos: true, can_send_videos: true, can_send_video_notes: true, can_send_voice_notes: true, can_send_polls: true, can_send_other_messages: true, can_add_web_page_previews: true }, use_independent_chat_permissions: true });
      else { r = await api('banChatMember', { chat_id, user_id: target.id }); if (r?.ok) await api('unbanChatMember', { chat_id, user_id: target.id, only_if_banned: true }); }
    } catch (e: any) { r = { ok: false, description: e?.message }; }
    if (chat && Number(chat.id) === chat_id) here = r?.ok ? 'ok' : 'fail';
    if (r?.ok) ok.push(chat_id); else fail.push(`${chat_id}: ${h(explainTgError(String(r?.description || 'ошибка')))}`);
  }
  const note = (ok.length ? `\n✅ В чатах: ${ok.length}` : '') + (fail.length ? `\n⚠️ Не вышло:\n${fail.join('\n')}` : '');
  return { note, ok: ok.length, failed: fail.length, here };
}
const applied = (a: ApplyResult) => a.here === 'ok' || (a.here === 'none' && a.ok > 0);
// ---------- command handling ----------
const BAN_LINES = ['🔨 Бан выдан.', '🔨 Хвостом махнул, и нет его.', '🦊 Выгнал из норки.'];
const MUTE_LINES = ['🤐 Помолчит.', '🔇 Тихий режим включён.', '🦊 Лапкой закрыл рот.'];
const KICK_LINES = ['👢 Выкинул из чата (вернуться сможет).', '🦊 Пинок под хвост выдан.'];

export async function ownerModeration(m: any, api: Api | null, now = Date.now()): Promise<string> {
  const parts = String(m.text || '').trim().split(/\s+/);
  const cmd = modCommandOf(parts[0], true) || parts[0].split('@')[0].toLowerCase();
  const args = parts.slice(1);
  if (cmd === '/bans') {
    const rows = listSanctions(now);
    if (!rows.length) return '📋 Список пуст: никто не забанен и не в муте. Тишь да гладь 🦊';
    return '📋 <b>Баны и муты</b>\n\n' + rows.slice(0, 50).map(r => {
      const s = seenUser(r.user_id);
      return `${r.kind === 'ban' ? '🔨' : '🔇'} ${who({ id: r.user_id, username: s?.username, name: s?.name })} · ${fmtUntil(r.until)}${r.reason ? `\n   ${h(r.reason)}` : ''}`;
    }).join('\n') + (rows.length > 50 ? `\n…и ещё ${rows.length - 50}` : '');
  }
  if (cmd === '/id' || cmd === '/whois') {
    const hasTarget = !!(m.reply_to_message || m.external_reply || args[0] || (m.entities || []).some((e: any) => e.type === 'text_mention'));
    if (!hasTarget) return `🪪 Твой ID: <code>${m.from?.id ?? ''}</code>\nЧат: <code>${m.chat.id}</code>`;
    const r = resolveTarget(m, args);
    if ('error' in r) return r.error;
    const t = r.target; const s = t.kind === 'chat' ? null : seenUser(t.id);
    const ban = activeSanction(t.id, 'ban', now), mute = activeSanction(t.id, 'mute', now);
    return `🪪 ${t.kind === 'chat' ? '📣 канал ' : ''}${who(t)}${t.isBot ? ' · бот' : ''}${isTelegramOwner(t.id) ? ' · 👑 владелец' : ''}\n` +
      (s ? `Впервые видел: ${fmtUntil(s.first_seen).replace('до ', '')}\n` : t.kind === 'chat' ? '' : 'Пока не видел в чатах\n') +
      `Статус: ${ban ? `🔨 бан ${fmtUntil(ban.until)}` : mute ? `🔇 мут ${fmtUntil(mute.until)}` : '✅ чист'}`;
  }
  const r = resolveTarget(m, args);
  if ('error' in r) return r.error;
  const t = r.target;
  const isChat = t.kind === 'chat';
  const prot = isChat ? null : protectedReason(t.id, t.username, t.isBot);
  if (prot && (cmd === '/ban' || cmd === '/mute' || cmd === '/kick')) return prot;
  if (isChat && (cmd === '/mute' || cmd === '/unmute')) return '📣 Это сообщение от имени канала. Канал нельзя замутить, но можно запретить ему писать: <code>/ban</code> ответом на его сообщение.';
  let dur: number | null = null; let rest = r.rest;
  if (rest[0] && parseDuration(rest[0]) != null) { dur = parseDuration(rest[0]); rest = rest.slice(1); }
  const reason = rest.join(' ').trim();
  const until = dur ? now + dur : null;
  const label = isChat ? `📣 канал ${who(t)}` : who(t);
  const log = (action: 'ban' | 'unban' | 'mute' | 'unmute' | 'kick') => logMod({ platform: 'tg', chatId: m.chat?.id, userId: t.id, name: t.name || t.username || '', action, reason, actor: 'owner', until, ts: now });
  const noChats = '\n<i>Негде применить: команда работает в группе или в обсуждении канала, где я админ.</i>';
  if (cmd === '/ban') {
    if (!isChat) setSanction(t.id, 'ban', reason, until, now);
    log('ban');
    const a = await applyInChats(api, 'ban', t, m.chat, until);
    const head = applied(a) || !api || !TOKEN ? pick(BAN_LINES) : '❌ Бан не применён в Telegram.';
    return `${head}\n${label}${isChat ? '' : ` · ${fmtUntil(until)}`}${reason ? `\nПричина: ${h(reason)}` : ''}${a.note || (a.ok + a.failed === 0 && api && TOKEN ? noChats : '')}\nСнять: <code>/unban ${t.id}</code>`;
  }
  if (cmd === '/unban') {
    const was = isChat ? false : clearSanction(t.id, 'ban'); log('unban');
    const a = await applyInChats(api, 'unban', t, m.chat, null);
    return `${isChat ? '🕊 Снял запрет для канала' : was ? '🕊 Разбанен' : '🤷 Он и не был в бане'}: ${label}${a.note}`;
  }
  if (cmd === '/mute') {
    setSanction(t.id, 'mute', reason, until, now); log('mute');
    const a = await applyInChats(api, 'mute', t, m.chat, until);
    const head = applied(a) || !api || !TOKEN ? pick(MUTE_LINES) : '❌ Мут не применён в Telegram.';
    return `${head}\n${label} · ${fmtUntil(until)}${reason ? `\nПричина: ${h(reason)}` : ''}${a.note}\nСнять: <code>/unmute ${t.id}</code>`;
  }
  if (cmd === '/unmute') {
    const was = clearSanction(t.id, 'mute'); log('unmute');
    const a = await applyInChats(api, 'unmute', t, m.chat, null);
    return `${was ? '🔊 Мут снят' : '🤷 Он и не был в муте'}: ${label}${a.note}`;
  }
  if (cmd === '/kick') {
    log('kick');
    const a = await applyInChats(api, 'kick', t, m.chat, null);
    if (isChat) {
      return applied(a)
        ? `👢 Запретил этому каналу писать в группе (Telegram не умеет «кикать» каналы, это запрет до <code>/unban ${t.id}</code>).\n${label}${a.note}`
        : `❌ Не получилось запретить каналу писать.\n${label}${a.note || (api && TOKEN ? noChats : '')}`;
    }
    if (applied(a) || !api || !TOKEN) return `${pick(KICK_LINES)}\n${label}${a.note || (api && TOKEN ? noChats : '')}`;
    return `❌ Не получилось выгнать.\n${label}${a.note || noChats}`;
  }
  return '';
}

/**
 * Runs before every other handler. Returns calls to send when the update is consumed:
 * a moderation command, or an update from a banned/muted user (empty list = silently ignored).
 * Returns null when the update should continue to the normal handlers.
 */
export async function moderationGate(u: any, api: Api | null, now = Date.now()): Promise<Call[] | null> {
  const m = u?.message;
  if (m?.from) noteTelegramUser(m.from, now);
  if (m?.reply_to_message?.from) noteTelegramUser(m.reply_to_message.from, now);
  if (u?.callback_query?.from) noteTelegramUser(u.callback_query.from, now);

  const text = typeof m?.text === 'string' ? m.text.trim() : '';
  const cmd = m ? modCommandOf(text, !!(m.reply_to_message || m.external_reply)) : '';
  if (m && cmd && m.from) {
    const thread = m.is_topic_message && m.message_thread_id ? { message_thread_id: m.message_thread_id } : {};
    const reply = (t: string): Call => ({ method: 'sendMessage', chat_id: m.chat.id, ...thread, text: t, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } });
    const owner = isOwnerMessage(m);
    if (cmd === '/id' && !owner && !m.sender_chat) {
      if (isBlockedTelegram(m.from.id, now)) return [];
      return [reply(`🪪 Твой ID: <code>${m.from.id}</code>`)];
    }
    if (!owner) {
      if (m.sender_chat) return null; // someone else's channel: not our business
      return isBlockedTelegram(m.from.id, now) ? [] : [reply(notOwnerModeration())];
    }
    const text2 = await ownerModeration(m, api, now);
    return text2 ? [reply(text2)] : null;
  }

  // banned / muted users: the bot does not react to them at all
  const fromId = m?.from?.id ?? u?.callback_query?.from?.id ?? u?.message_reaction?.user?.id ?? u?.edited_message?.from?.id;
  if (fromId == null || m?.sender_chat) return null;
  const blocked = isBlockedTelegram(fromId, now);
  if (!blocked) return null;
  if (u.callback_query) return [{ method: 'answerCallbackQuery', callback_query_id: u.callback_query.id }];
  if (m && (m.chat?.type === 'group' || m.chat?.type === 'supergroup') && !protectedReason(Number(fromId), m.from?.username || '', !!m.from?.is_bot)) {
    const calls: Call[] = [{ method: 'deleteMessage', chat_id: m.chat.id, message_id: m.message_id, optional: true }];
    if (blocked === 'ban') {
      const until = activeSanction(fromId, 'ban', now)?.until;
      calls.unshift({ method: 'banChatMember', chat_id: m.chat.id, user_id: Number(fromId), ...(until ? { until_date: Math.floor(until / 1000) } : {}), optional: true });
    }
    return calls;
  }
  return [];
}

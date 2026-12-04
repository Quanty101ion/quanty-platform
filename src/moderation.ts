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
 *   Channel posts (sender_chat) are never touched.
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

type Target = { id: number; username: string; name: string; isBot: boolean };
type Resolved = { target: Target; rest: string[] } | { error: string };
export function resolveTarget(m: any, args: string[]): Resolved {
  const mention = (m.entities || []).find((e: any) => e.type === 'text_mention' && e.user);
  if (mention) {
    const full = String(m.text || '');
    const rest = (full.slice(0, mention.offset) + ' ' + full.slice(mention.offset + mention.length)).trim().split(/\s+/).slice(1);
    return { target: { id: Number(mention.user.id), username: mention.user.username || '', name: displayName(mention.user), isBot: !!mention.user.is_bot }, rest };
  }
  const r = m.reply_to_message;
  if (r && !(args[0] && (/^\d{5,}$/.test(args[0]) || args[0].startsWith('@')))) {
    if (r.sender_chat || !r.from) return { error: '📣 Это пост канала или анонимное сообщение. Посты канала (и рекламного бота) не трогаю.' };
    if (r.is_automatic_forward) return { error: '📣 Это пересланный пост канала, его не трогаю.' };
    return { target: { id: Number(r.from.id), username: r.from.username || '', name: displayName(r.from), isBot: !!r.from.is_bot }, rest: args };
  }
  const a = args[0] || '';
  if (/^\d{3,}$/.test(a)) {
    const s = seenUser(Number(a));
    return { target: { id: Number(a), username: s?.username || '', name: s?.name || '', isBot: !!s?.is_bot }, rest: args.slice(1) };
  }
  if (/^@[A-Za-z0-9_]{3,32}$/.test(a)) {
    if (isOwnerUsername(a)) return { error: '🛡 Это твой аккаунт, Кванти. Владельца модерировать нельзя.' };
    const s = seenByUsername(a);
    if (!s) return { error: `🤔 Не видел ${h(a)} в чатах, поэтому не знаю его ID. Ответь командой на его сообщение или укажи числовой ID.` };
    return { target: { id: Number(s.user_id), username: s.username, name: s.name, isBot: !!s.is_bot }, rest: args.slice(1) };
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
async function applyInChats(api: Api | null, kind: 'ban' | 'unban' | 'mute' | 'unmute' | 'kick', userId: number, chat: any, until: number | null): Promise<string> {
  const chats = chatsFor(kind === 'unban' ? 'ban' : kind === 'unmute' ? 'mute' : kind as any, chat);
  if (!chats.length) return '';
  if (!api || !TOKEN) return '\n<i>Без токена бота в чатах ничего не меняю, только мой список.</i>';
  const untilSec = until ? Math.floor(until / 1000) : undefined;
  const ok: number[] = [], fail: string[] = [];
  for (const chat_id of chats) {
    let r: any;
    try {
      if (kind === 'ban') r = await api('banChatMember', { chat_id, user_id: userId, revoke_messages: false, ...(untilSec ? { until_date: untilSec } : {}) });
      else if (kind === 'unban') r = await api('unbanChatMember', { chat_id, user_id: userId, only_if_banned: true });
      else if (kind === 'mute') r = await api('restrictChatMember', { chat_id, user_id: userId, permissions: { can_send_messages: false, can_send_audios: false, can_send_documents: false, can_send_photos: false, can_send_videos: false, can_send_video_notes: false, can_send_voice_notes: false, can_send_polls: false, can_send_other_messages: false, can_add_web_page_previews: false }, use_independent_chat_permissions: true, ...(untilSec ? { until_date: untilSec } : {}) });
      else if (kind === 'unmute') r = await api('restrictChatMember', { chat_id, user_id: userId, permissions: { can_send_messages: true, can_send_audios: true, can_send_documents: true, can_send_photos: true, can_send_videos: true, can_send_video_notes: true, can_send_voice_notes: true, can_send_polls: true, can_send_other_messages: true, can_add_web_page_previews: true }, use_independent_chat_permissions: true });
      else { r = await api('banChatMember', { chat_id, user_id: userId }); if (r?.ok) await api('unbanChatMember', { chat_id, user_id: userId, only_if_banned: true }); }
    } catch (e: any) { r = { ok: false, description: e?.message }; }
    if (r?.ok) ok.push(chat_id); else fail.push(`${chat_id}: ${h(String(r?.description || 'ошибка').slice(0, 80))}`);
  }
  return (ok.length ? `\n✅ В чатах: ${ok.length}` : '') + (fail.length ? `\n⚠️ Не вышло (нет прав админа?):\n${fail.join('\n')}` : '');
}

// ---------- command handling ----------
const BAN_LINES = ['🔨 Бан выдан.', '🔨 Хвостом махнул, и нет его.', '🦊 Выгнал из норки.'];
const MUTE_LINES = ['🤐 Помолчит.', '🔇 Тихий режим включён.', '🦊 Лапкой закрыл рот.'];
const KICK_LINES = ['👢 Выкинул из чата (вернуться сможет).', '🦊 Пинок под хвост выдан.'];

export async function ownerModeration(m: any, api: Api | null, now = Date.now()): Promise<string> {
  const parts = String(m.text || '').trim().split(/\s+/);
  const cmd = parts[0].split('@')[0].toLowerCase();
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
    const hasTarget = !!(m.reply_to_message || args[0] || (m.entities || []).some((e: any) => e.type === 'text_mention'));
    if (!hasTarget) return `🪪 Твой ID: <code>${m.from.id}</code>\nЧат: <code>${m.chat.id}</code>`;
    const r = resolveTarget(m, args);
    if ('error' in r) return r.error;
    const t = r.target; const s = seenUser(t.id);
    const ban = activeSanction(t.id, 'ban', now), mute = activeSanction(t.id, 'mute', now);
    return `🪪 ${who(t)}${t.isBot ? ' · бот' : ''}${isTelegramOwner(t.id) ? ' · 👑 владелец' : ''}\n` +
      (s ? `Впервые видел: ${fmtUntil(s.first_seen).replace('до ', '')}\n` : 'Пока не видел в чатах\n') +
      `Статус: ${ban ? `🔨 бан ${fmtUntil(ban.until)}` : mute ? `🔇 мут ${fmtUntil(mute.until)}` : '✅ чист'}`;
  }
  const r = resolveTarget(m, args);
  if ('error' in r) return r.error;
  const t = r.target;
  const prot = protectedReason(t.id, t.username, t.isBot);
  if (prot && (cmd === '/ban' || cmd === '/mute' || cmd === '/kick')) return prot;
  let dur: number | null = null; let rest = r.rest;
  if (rest[0] && parseDuration(rest[0]) != null) { dur = parseDuration(rest[0]); rest = rest.slice(1); }
  const reason = rest.join(' ').trim();
  const until = dur ? now + dur : null;
  const log = (action: 'ban' | 'unban' | 'mute' | 'unmute' | 'kick') => logMod({ platform: 'tg', chatId: m.chat?.id, userId: t.id, name: t.name || t.username || '', action, reason, actor: 'owner', until, ts: now });
  if (cmd === '/ban') {
    setSanction(t.id, 'ban', reason, until, now); log('ban');
    const tgNote = await applyInChats(api, 'ban', t.id, m.chat, until);
    return `${pick(BAN_LINES)}\n${who(t)} · ${fmtUntil(until)}${reason ? `\nПричина: ${h(reason)}` : ''}${tgNote}\nСнять: <code>/unban ${t.id}</code>`;
  }
  if (cmd === '/unban') {
    const was = clearSanction(t.id, 'ban'); log('unban');
    const tgNote = await applyInChats(api, 'unban', t.id, m.chat, null);
    return `${was ? '🕊 Разбанен' : '🤷 Он и не был в бане'}: ${who(t)}${tgNote}`;
  }
  if (cmd === '/mute') {
    setSanction(t.id, 'mute', reason, until, now); log('mute');
    const tgNote = await applyInChats(api, 'mute', t.id, m.chat, until);
    return `${pick(MUTE_LINES)}\n${who(t)} · ${fmtUntil(until)}${reason ? `\nПричина: ${h(reason)}` : ''}${tgNote}\nСнять: <code>/unmute ${t.id}</code>`;
  }
  if (cmd === '/unmute') {
    const was = clearSanction(t.id, 'mute'); log('unmute');
    const tgNote = await applyInChats(api, 'unmute', t.id, m.chat, null);
    return `${was ? '🔊 Мут снят' : '🤷 Он и не был в муте'}: ${who(t)}${tgNote}`;
  }
  if (cmd === '/kick') {
    log('kick');
    const tgNote = await applyInChats(api, 'kick', t.id, m.chat, null);
    return `${pick(KICK_LINES)}\n${who(t)}${tgNote || '\n<i>Кикать неоткуда: команда работает в группе или в обсуждении канала, где я админ.</i>'}`;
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
  const cmd = text.startsWith('/') ? text.split(/\s+/)[0].split('@')[0].toLowerCase() : '';
  if (m && MOD_COMMANDS.includes(cmd) && m.from && !m.sender_chat) {
    const reply = (t: string): Call => ({ method: 'sendMessage', chat_id: m.chat.id, text: t, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } });
    const owner = isTelegramOwner(m.from.id);
    if (cmd === '/id' && !owner) {
      if (isBlockedTelegram(m.from.id, now)) return [];
      return [reply(`🪪 Твой ID: <code>${m.from.id}</code>`)];
    }
    if (!owner) return isBlockedTelegram(m.from.id, now) ? [] : [reply(notOwnerModeration())];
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

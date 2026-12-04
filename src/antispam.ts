/**
 * Antispam for the general chat (CHAT_ANTISPAM=1, default off). Runs after the strict/stop word filters.
 * - flood: the same text (normalized) SPAM_REPEAT times (3) within SPAM_REPEAT_SECONDS (120) from one person →
 *   delete + mute mute1_min; notice and admins-chat line with the reason and the repeated text.
 * - mass mentions: SPAM_MENTIONS (5) or more @mentions in one message → delete + warning.
 * - names: a newcomer whose name or @username contains a strict-list word is banned for ban_days (reason + word).
 * Owner, admins, bots and channel posts are skipped. Every action goes to mod_log.
 */
import { tg } from './tgapi.ts';
import { h } from './format.ts';
import { isTelegramOwner } from './auth.ts';
import { adminChatId } from './community-chats.ts';
import { findBadWord, unbanKeyboard } from './badwords.ts';
import { logMod, modSetting } from './modlog.ts';

type Api = (method: string, body?: Record<string, unknown>) => Promise<any>;
let api: Api = tg;
export const _setSpamApi = (f: Api | null) => { api = f || tg; };
const flag = (name: string) => /^(1|true|yes|on)$/i.test(String(process.env[name] ?? '').trim());
export const antispamOn = () => flag('CHAT_ANTISPAM');
const num = (k: string, def: number, min: number, max: number) => { const n = Number(process.env[k]); return Number.isFinite(n) && n >= min && n <= max ? Math.floor(n) : def; };
export const spamConfig = () => ({ repeat: num('SPAM_REPEAT', 3, 2, 20), windowMs: num('SPAM_REPEAT_SECONDS', 120, 10, 3600) * 1000, mentions: num('SPAM_MENTIONS', 5, 2, 50) });

const nameOf = (u: any) => [u?.first_name, u?.last_name].filter(Boolean).join(' ') || u?.username || '';
const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
const recent = new Map<string, { t: number; text: string }[]>();
const joinBanned = new Map<number, number>(); // TG sends a join twice (message + chat_member)
export const _resetSpam = () => { recent.clear(); adminCache.clear(); joinBanned.clear(); };
const adminCache = new Map<string, { t: number; admin: boolean }>();
async function isChatAdmin(chat: number, uid: number, now: number): Promise<boolean> {
  const k = `${chat}:${uid}`, c = adminCache.get(k);
  if (c && now - c.t < 600_000) return c.admin;
  const r = await api('getChatMember', { chat_id: chat, user_id: uid });
  const admin = !!r?.ok && ['administrator', 'creator'].includes(String(r.result?.status));
  if (r?.ok) { adminCache.set(k, { t: now, admin }); if (adminCache.size > 500) adminCache.clear(); }
  return admin;
}
const send = (chat_id: number, text: string, extra: Record<string, unknown> = {}) => api('sendMessage', { chat_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra }).catch(() => null);
async function notice(chat: number, html: string) {
  const r = await send(chat, html);
  const mid = r?.ok ? Number(r.result?.message_id) : 0;
  const wait = modSetting('notice_seconds') * 1000;
  if (mid) { const del = () => { api('deleteMessage', { chat_id: chat, message_id: mid }).catch(() => {}); }; if (wait <= 0) del(); else setTimeout(del, wait).unref?.(); }
}
const short = (s: string) => { const a = [...s.replace(/\s+/g, ' ').trim()]; return a.length > 40 ? a.slice(0, 40).join('') + '…' : a.join(''); };
export const mentionCount = (m: any) => [...(m?.entities || []), ...(m?.caption_entities || [])].filter((e: any) => e?.type === 'mention' || e?.type === 'text_mention').length;

/** Returns true when the message was removed. */
export async function antispamCheck(m: any, general: number, now = Date.now()): Promise<boolean> {
  if (!antispamOn() || m?.chat?.id !== general) return false;
  const from = m.from;
  if (!from?.id || from.is_bot || m.sender_chat || m.is_automatic_forward || isTelegramOwner(from.id)) return false;
  const text = String(m.text || m.caption || '');
  const uid = Number(from.id), name = h(nameOf(from) || 'друг'), c = spamConfig();
  const mentions = mentionCount(m);
  let flood = false;
  if (text.trim()) {
    const key = `${general}:${uid}`, t = norm(text);
    const arr = (recent.get(key) || []).filter(x => now - x.t < c.windowMs);
    arr.push({ t: now, text: t });
    recent.set(key, arr);
    if (recent.size > 2000) for (const [k, v] of recent) if (!v.some(x => now - x.t < c.windowMs)) recent.delete(k);
    flood = arr.filter(x => x.text === t).length >= c.repeat;
  }
  if (!flood && mentions < c.mentions) return false;
  if (await isChatAdmin(general, uid, now)) return false;
  await api('deleteMessage', { chat_id: general, message_id: m.message_id }).catch(() => {});
  const adm = adminChatId();
  if (flood) {
    const secs = modSetting('mute1_min') * 60;
    await api('restrictChatMember', { chat_id: general, user_id: uid, permissions: { can_send_messages: false }, use_independent_chat_permissions: true, until_date: Math.floor(now / 1000) + secs }).catch(() => {});
    const what = `«${h(short(text))}»`;
    await notice(general, `🔇 ${name}: мут на ${secs / 60} мин.\nПричина: флуд (одно и то же ${c.repeat} раза) · Текст: ${what}\n\n🇬🇧 ${name}: muted for ${secs / 60} min.\nReason: flood (same message ${c.repeat} times) · Text: ${what}`);
    if (adm) await send(adm, `🔇 Мут ${secs / 60} мин за флуд: ${name} (<code>${uid}</code>). Текст: ${what}\n🇬🇧 ${secs / 60}-min mute for flood: ${name} (<code>${uid}</code>). Text: ${what}`, { reply_markup: unbanKeyboard(uid, 'mute') });
    logMod({ platform: 'tg', chatId: general, userId: uid, name: nameOf(from), action: 'mute', reason: 'флуд / flood', word: short(text), until: now + secs * 1000, ts: now });
    recent.delete(`${general}:${uid}`);
  } else {
    await notice(general, `⚠️ ${name}, сообщение удалено.\nПричина: массовые упоминания (${mentions})\n\n🇬🇧 ${name}, message removed.\nReason: mass mentions (${mentions})`);
    if (adm) await send(adm, `⚠️ Массовые упоминания (${mentions}): ${name} (<code>${uid}</code>), сообщение удалено.\n🇬🇧 Mass mentions (${mentions}): ${name} (<code>${uid}</code>), message removed.`);
    logMod({ platform: 'tg', chatId: general, userId: uid, name: nameOf(from), action: 'warn', reason: `массовые упоминания / mass mentions: ${mentions}`, ts: now });
  }
  console.log(`[antispam] ${flood ? 'flood mute' : 'mass mentions'}`);
  return true;
}

/** A newcomer with a strict-list word in the name or @username: ban for ban_days. Returns true when banned. */
export async function antispamJoin(general: number, user: any, now = Date.now()): Promise<boolean> {
  if (!antispamOn() || !user?.id || user.is_bot || isTelegramOwner(user.id)) return false;
  const word = findBadWord(`${nameOf(user)} ${user.username || ''}`.trim());
  if (!word) return false;
  const uid = Number(user.id), days = modSetting('ban_days');
  if (now - (joinBanned.get(uid) || 0) < 120_000) return true;
  joinBanned.set(uid, now); if (joinBanned.size > 500) joinBanned.clear();
  await api('banChatMember', { chat_id: general, user_id: uid, until_date: Math.floor(now / 1000) + days * 86_400 }).catch(() => {});
  const label = h(`ID ${uid}`); // do not repeat the offensive name in the chat
  await notice(general, `🚫 ${label}: бан на ${days} дн.\nПричина: мат или 18+ в имени · Слово: «${h(word)}»\n\n🇬🇧 ${label}: banned for ${days} d.\nReason: profanity or 18+ in the name · Word: «${h(word)}»`);
  const adm = adminChatId();
  if (adm) await send(adm, `🚫 Бан на ${days} дн. при входе: <code>${uid}</code>.\nПричина: мат или 18+ в имени · Слово: «${h(word)}»\n🇬🇧 ${days}-day ban on join: <code>${uid}</code>.\nReason: profanity or 18+ in the name · Word: «${h(word)}»`, { reply_markup: unbanKeyboard(uid) });
  logMod({ platform: 'tg', chatId: general, userId: uid, name: nameOf(user), action: 'ban', reason: 'мат или 18+ в имени / profanity or 18+ in the name', word, until: now + days * 86_400_000, ts: now });
  return true;
}

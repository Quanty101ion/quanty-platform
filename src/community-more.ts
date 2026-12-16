/**
 * Community batch 2 (general chat). Every feature has its own flag, all default off. Text is Russian first, then English.
 * Owner = Telegram id (OWNER_TELEGRAM_ID, 6346641244 by default), never a nickname.
 *
 *  1. CHAT_RANKS=1       ranks by all-time CHAT_ACTIVITY counts: Новичок | Newbie -> Свой | Regular -> Активист | Activist -> Легенда | Legend
 *                        (RANK_THRESHOLDS="50,250,1000"); shown in /chattop and /chatrank; rank-up announced in the chat,
 *                        at most one announcement per RANK_ANNOUNCE_GAP_SECONDS (60). Telegram custom admin titles are NOT set (unsafe).
 *  2. CHAT_STOPWORDS=1   owner list (/stopword add|remove|list in DM): delete, warn, 2nd strike in 24 h = 10 min mute, 3rd+ = 1 h.
 *                        Owner, admins, bots and posts as a channel are skipped.
 *  3. CHAT_STATS=1       records joins and captcha pass/fail per day; read-only owner API /api/admin/chatstats (Mini App admin tab).
 *  4. BIRTHDAYS=1        /birthday DD.MM in DM (day and month only, opt-in), /birthday off deletes it; greeting BIRTHDAY_AT (10:00 Ekb).
 *  5. ART_SUGGEST=1      /suggest in DM + a photo (subscribers only); goes to the admins chat with Approve/Reject; approved art is sent
 *                        to the owner for MANUAL posting, never to the channel; 1 per 10 min and 3 per 24 h per user; the user is told.
 * Tests replace the Bot API with _setMoreApi.
 */
import { db } from './db.ts';
import { tg, TOKEN } from './tgapi.ts';
import { h } from './format.ts';
import { isTelegramOwner, ownerTelegramId } from './auth.ts';
import { logError } from './net.ts';
import { isSubscribed } from './features.ts';
import { generalChatId, adminChatId, ENGLISH_CHAT_ID } from './community-chats.ts';
import { badwordCommand, unbanKeyboard } from './badwords.ts';
import { logMod, modSetting, modCommand, modlogCommand } from './modlog.ts';

db.exec(`
CREATE TABLE IF NOT EXISTS act_total (chat_id INTEGER NOT NULL, user_id INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (chat_id, user_id));
CREATE TABLE IF NOT EXISTS chat_rank (user_id INTEGER PRIMARY KEY, rank INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS stopwords (id INTEGER PRIMARY KEY AUTOINCREMENT, word TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS stop_strikes (chat_id INTEGER NOT NULL, user_id INTEGER NOT NULL, n INTEGER NOT NULL, last INTEGER NOT NULL, PRIMARY KEY (chat_id, user_id));
CREATE TABLE IF NOT EXISTS chat_events (day INTEGER NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, kind));
CREATE TABLE IF NOT EXISTS join_seen (day INTEGER NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY (day, user_id));
CREATE TABLE IF NOT EXISTS birthdays (user_id INTEGER PRIMARY KEY, day INTEGER NOT NULL, month INTEGER NOT NULL, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS art_suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, name TEXT NOT NULL, file_id TEXT NOT NULL, caption TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new', created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS suggest_wait (user_id INTEGER PRIMARY KEY, until INTEGER NOT NULL);
`);
// Which community chat a suggestion came from: 'ru' | 'en' | 'both', '' = unknown (old rows and people in neither chat).
if (!(db.prepare("SELECT 1 FROM pragma_table_info('art_suggestions') WHERE name = 'source_chat'").get())) {
  db.exec("ALTER TABLE art_suggestions ADD COLUMN source_chat TEXT NOT NULL DEFAULT ''");
}

type Api = (method: string, body?: Record<string, unknown>) => Promise<any>;
let api: Api = tg;
export const _setMoreApi = (f: Api | null) => { api = f || tg; };
const flag = (name: string) => /^(1|true|yes|on)$/i.test(String(process.env[name] ?? '').trim());
export const ranksOn = () => flag('CHAT_RANKS');
export const stopwordsOn = () => flag('CHAT_STOPWORDS');
export const statsOn = () => flag('CHAT_STATS');
export const birthdaysOn = () => flag('BIRTHDAYS');
export const suggestOn = () => flag('ART_SUGGEST');
const kvGet = (k: string): string | null => (db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as any)?.v ?? null;
const kvSet = (k: string, v: string) => { db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v); };
const EKB = 5 * 3_600_000, DAY = 86_400_000;
const ekbDay = (now: number) => Math.floor((now + EKB) / DAY);
const dayStr = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);
const nameOf = (u: any) => [u?.first_name, u?.last_name].filter(Boolean).join(' ') || u?.username || '';
const send = (chat_id: number, text: string, extra: Record<string, unknown> = {}) =>
  api('sendMessage', { chat_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra });

// ================= 1. ranks =================
export const RANKS = [
  { ru: 'Новичок', en: 'Newbie', icon: '🌱' }, { ru: 'Свой', en: 'Regular', icon: '🦊' },
  { ru: 'Активист', en: 'Activist', icon: '⚡' }, { ru: 'Легенда', en: 'Legend', icon: '👑' },
];
export function rankThresholds(env: NodeJS.ProcessEnv = process.env): number[] {
  const p = String(env.RANK_THRESHOLDS ?? '').split(',').map(s => Number(s.trim()));
  const ok = p.length === 3 && p.every((n, i) => Number.isInteger(n) && n > 0 && (i === 0 || n > p[i - 1]));
  return ok ? p : [50, 250, 1000];
}
export const rankIndex = (total: number) => { const t = rankThresholds(); return total >= t[2] ? 3 : total >= t[1] ? 2 : total >= t[0] ? 1 : 0; };
export const rankLabel = (i: number) => `${RANKS[i].icon} ${RANKS[i].ru} | ${RANKS[i].en}`;
export const totalOf = (chat: number, uid: number) => Number((db.prepare('SELECT n FROM act_total WHERE chat_id = ? AND user_id = ?').get(chat, uid) as any)?.n ?? 0);
/** Short label for lists, only when ranks are on. */
export function rankTag(chat: number, uid: number): string { return ranksOn() ? ` ${RANKS[rankIndex(totalOf(chat, uid))].icon}` : ''; }
export function rankInfoHtml(chat: number, uid: number): string {
  const total = totalOf(chat, uid), i = rankIndex(total), t = rankThresholds();
  const next = i < 3 ? `\nДо «${RANKS[i + 1].ru}»: ${t[i] - total} сообщ.\n🇬🇧 To «${RANKS[i + 1].en}»: ${t[i] - total} msgs` : '\nМаксимальный ранг! / Top rank!';
  return `🏅 <b>Твой ранг / Your rank:</b> ${h(rankLabel(i))}\nСообщений / messages: ${total}${next}`;
}
let lastRankAnnounce = 0;
export const _resetMore = () => { lastRankAnnounce = 0; suggestLast.clear(); rankAsk.clear(); warnLast.clear(); adminCache.clear(); };
/** After a counted message: announce a rank-up (never more than one announcement per gap; a skipped one is retried by the next message). */
export async function rankAfterCount(m: any, now = Date.now()) {
  if (!ranksOn() || !m?.from?.id) return;
  const chat = Number(m.chat.id), uid = Number(m.from.id);
  const total = totalOf(chat, uid), cur = rankIndex(total);
  const row = db.prepare('SELECT rank FROM chat_rank WHERE user_id = ?').get(uid) as any;
  const stored = row ? Number(row.rank) : rankIndex(total - 1);
  if (cur <= stored) { if (!row) db.prepare('INSERT OR IGNORE INTO chat_rank (user_id, rank) VALUES (?, ?)').run(uid, cur); return; }
  if (!row) db.prepare('INSERT OR IGNORE INTO chat_rank (user_id, rank) VALUES (?, ?)').run(uid, stored); // remembered, so a skipped announcement is retried
  const gap = Number(process.env.RANK_ANNOUNCE_GAP_SECONDS); const gapMs = (Number.isFinite(gap) && gap >= 0 ? gap : 60) * 1000;
  if (now - lastRankAnnounce < gapMs) return;
  lastRankAnnounce = now;
  db.prepare('INSERT INTO chat_rank (user_id, rank) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET rank = excluded.rank').run(uid, cur);
  const name = h(nameOf(m.from) || 'друг');
  await send(chat, `🎉 <b>${name}</b> получает ранг «${RANKS[cur].icon} ${RANKS[cur].ru}»! Так держать!\n\n🇬🇧 <b>${name}</b> reaches the rank «${RANKS[cur].icon} ${RANKS[cur].en}»! Keep it up!`);
}

// ================= 2. stop words =================
const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, '');
export const stopList = (): { id: number; word: string }[] => (db.prepare('SELECT id, word FROM stopwords ORDER BY id').all() as any[]).map(r => ({ id: Number(r.id), word: String(r.word) }));
export function stopMatch(text: string, list = stopList()): string | null {
  const t = norm(text);
  if (!t) return null;
  for (const { word } of list) {
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}`, 'u');
    if (re.test(t)) return word;
  }
  return null;
}
export function stopCommand(args: string): string {
  const a = args.trim();
  const add = /^add\s+([\s\S]+)$/i.exec(a);
  if (add) {
    const w = norm(add[1].trim());
    if (w.length < 2 || w.length > 60) return 'Слово: 2–60 символов / Word: 2–60 characters';
    if (stopList().length >= 100) return 'Максимум 100 слов / Max 100 words';
    const r = db.prepare('INSERT OR IGNORE INTO stopwords (word, created_at) VALUES (?, ?)').run(w, Date.now());
    return Number(r.changes) ? `✅ Добавлено / Added: <code>${h(w)}</code>` : 'Уже есть / Already in the list';
  }
  const rm = /^(?:remove|del)\s+([\s\S]+)$/i.exec(a);
  if (rm) {
    const q = rm[1].trim();
    const r = /^#?\d+$/.test(q) ? db.prepare('DELETE FROM stopwords WHERE id = ?').run(Number(q.replace('#', ''))) : db.prepare('DELETE FROM stopwords WHERE word = ?').run(norm(q));
    return Number(r.changes) ? '🗑 Удалено / Removed' : 'Нет такого / Not found';
  }
  const l = stopList();
  const head = `🚫 <b>Стоп-слова / Stop words</b> (${stopwordsOn() ? 'включено / on' : 'выключено / off'})\n`;
  return head + (l.length ? l.map(x => `#${x.id} <code>${h(x.word)}</code>`).join('\n') : 'Пусто / Empty') + '\n\n<code>/stopword add слово</code> · <code>/stopword remove N|слово</code>';
}
const adminCache = new Map<string, { t: number; admin: boolean }>();
async function isChatAdmin(chat: number, uid: number, now: number): Promise<boolean> {
  const k = `${chat}:${uid}`, c = adminCache.get(k);
  if (c && now - c.t < 600_000) return c.admin;
  const r = await api('getChatMember', { chat_id: chat, user_id: uid });
  const admin = !!r?.ok && ['administrator', 'creator'].includes(String(r.result?.status));
  if (r?.ok) { adminCache.set(k, { t: now, admin }); if (adminCache.size > 500) adminCache.clear(); }
  return admin;
}
async function adminNote(text: string, reply_markup?: unknown) {
  const adm = adminChatId();
  if (adm) await api('sendMessage', { chat_id: adm, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...(reply_markup ? { reply_markup } : {}) }).catch(() => {});
}
const warnLast = new Map<string, number>();
export const MUTE_S = [0, 600, 3600]; // defaults; /mod set mute1_min | mute2_min override
const muteSteps = () => [0, modSetting('mute1_min') * 60, modSetting('mute2_min') * 60];
/** Returns true when the message was removed. */
export async function stopwordCheck(m: any, general: number, now = Date.now()): Promise<boolean> {
  if (!stopwordsOn() || m?.chat?.id !== general) return false;
  const from = m.from;
  if (!from?.id || from.is_bot || m.sender_chat || m.is_automatic_forward || isTelegramOwner(from.id)) return false;
  const text = String(m.text || m.caption || '');
  if (!text) return false;
  const word = stopMatch(text);
  if (!word) return false;
  if (await isChatAdmin(general, Number(from.id), now)) return false;
  const uid = Number(from.id);
  await api('deleteMessage', { chat_id: general, message_id: m.message_id }).catch(() => {});
  const row = db.prepare('SELECT n, last FROM stop_strikes WHERE chat_id = ? AND user_id = ?').get(general, uid) as any;
  const n = (row && now - Number(row.last) < modSetting('strike_hours') * 3_600_000 ? Number(row.n) : 0) + 1;
  db.prepare('INSERT INTO stop_strikes (chat_id, user_id, n, last) VALUES (?, ?, ?, ?) ON CONFLICT(chat_id, user_id) DO UPDATE SET n = excluded.n, last = excluded.last').run(general, uid, n, now);
  const name = h(nameOf(from) || 'друг');
  if (n >= 2) {
    const steps = muteSteps();
    const secs = steps[Math.min(n - 1, steps.length - 1)];
    logMod({ platform: 'tg', chatId: general, userId: uid, name: nameOf(from), action: 'mute', reason: 'запрещённое слово / banned word', word, until: now + secs * 1000, ts: now });
    await api('restrictChatMember', { chat_id: general, user_id: uid, permissions: { can_send_messages: false }, use_independent_chat_permissions: true, until_date: Math.floor(now / 1000) + secs }).catch(() => {});
    await send(general, `🔇 ${name}: мут на ${secs / 60} мин.\nПричина: запрещённое слово · Слово: «${h(word)}»\n\n🇬🇧 ${name}: muted for ${secs / 60} min.\nReason: banned word · Word: «${h(word)}»`);
    await adminNote(`🔇 Мут ${secs / 60} мин в общем чате: ${name} (<code>${uid}</code>), страйк ${n}.\nПричина: запрещённое слово · Слово: «${h(word)}»\n🇬🇧 ${secs / 60}-min mute in the general chat: ${name} (<code>${uid}</code>), strike ${n}.\nReason: banned word · Word: «${h(word)}»`, unbanKeyboard(uid, 'mute'));
  } else if (now - (warnLast.get(`${general}:${uid}`) || 0) > 60_000) {
    warnLast.set(`${general}:${uid}`, now);
    logMod({ platform: 'tg', chatId: general, userId: uid, name: nameOf(from), action: 'warn', reason: 'запрещённое слово / banned word', word, ts: now });
    await send(general, `⚠️ ${name}, сообщение удалено. При повторе будет мут.\nПричина: запрещённое слово · Слово: «${h(word)}»\n\n🇬🇧 ${name}, message removed. A repeat means a mute.\nReason: banned word · Word: «${h(word)}»`);
    await adminNote(`⚠️ Предупреждение в общем чате: ${name} (<code>${uid}</code>), сообщение удалено.\nПричина: запрещённое слово · Слово: «${h(word)}»\n🇬🇧 Warning in the general chat: ${name} (<code>${uid}</code>), message removed.\nReason: banned word · Word: «${h(word)}»`);
  }
  console.log(`[stopword] removed message, strike ${n}`);
  return true;
}

// ================= 3. stats =================
export function recordEvent(kind: 'join' | 'captcha_pass' | 'captcha_fail', now = Date.now(), uid?: number) {
  if (!statsOn()) return;
  const day = ekbDay(now);
  if (kind === 'join' && uid) { // a join can arrive twice (service message and chat_member): count once per person and day
    if (!Number(db.prepare('INSERT OR IGNORE INTO join_seen (day, user_id) VALUES (?, ?)').run(day, uid).changes)) return;
    db.prepare('DELETE FROM join_seen WHERE day < ?').run(day - 3);
  }
  db.prepare('INSERT INTO chat_events (day, kind, n) VALUES (?, ?, 1) ON CONFLICT(day, kind) DO UPDATE SET n = n + 1').run(day, kind);
  db.prepare('DELETE FROM chat_events WHERE day < ?').run(day - 120);
}
export function chatStats(now = Date.now(), days = 14) {
  const chat = generalChatId();
  const today = ekbDay(now);
  const out: any[] = [];
  for (let d = today - days + 1; d <= today; d++) {
    const a = chat ? db.prepare('SELECT COALESCE(SUM(n), 0) m, COUNT(*) u FROM act_daily WHERE chat_id = ? AND day = ?').get(chat, d) as any : { m: 0, u: 0 };
    const ev = (k: string) => Number((db.prepare('SELECT n FROM chat_events WHERE day = ? AND kind = ?').get(d, k) as any)?.n ?? 0);
    out.push({ day: dayStr(d), messages: Number(a.m), active: Number(a.u), joins: ev('join'), captchaPass: ev('captcha_pass'), captchaFail: ev('captcha_fail') });
  }
  const top = (scope: 'week' | 'all') => {
    if (!chat) return [];
    const rows = scope === 'all'
      ? db.prepare('SELECT t.user_id, COALESCE(a.name, \'\') name, t.n n FROM act_total t LEFT JOIN act_names a ON a.user_id = t.user_id WHERE t.chat_id = ? ORDER BY t.n DESC, t.user_id LIMIT 10').all(chat)
      : db.prepare('SELECT d.user_id, COALESCE(a.name, \'\') name, SUM(d.n) n FROM act_daily d LEFT JOIN act_names a ON a.user_id = d.user_id WHERE d.chat_id = ? AND d.day > ? GROUP BY d.user_id ORDER BY n DESC, d.user_id LIMIT 10').all(chat, today - 7);
    return (rows as any[]).map(r => ({ name: String(r.name), n: Number(r.n) }));
  };
  const sum = (k: string) => out.reduce((s, r) => s + r[k], 0);
  return { enabled: { stats: statsOn(), activity: flag('CHAT_ACTIVITY'), captcha: flag('CHAT_CAPTCHA') }, days: out, totals: { messages: sum('messages'), joins: sum('joins'), captchaPass: sum('captchaPass'), captchaFail: sum('captchaFail') }, topWeek: top('week'), topAll: top('all') };
}

// ================= 4. birthdays =================
const MD = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
export function parseBirthday(s: string): { day: number; month: number } | null {
  const m = /^(\d{1,2})[./](\d{1,2})$/.exec(s.trim());
  if (!m) return null;
  const day = Number(m[1]), month = Number(m[2]);
  return month >= 1 && month <= 12 && day >= 1 && day <= MD[month - 1] ? { day, month } : null;
}
function birthdayCommand(m: any): string {
  const uid = Number(m.from.id);
  const arg = String(m.text || '').trim().split(/\s+/).slice(1).join(' ');
  if (/^(off|delete|удалить|выкл)$/i.test(arg)) {
    const r = db.prepare('DELETE FROM birthdays WHERE user_id = ?').run(uid);
    return Number(r.changes) ? '🗑 Дата удалена, поздравлять не буду.\n🇬🇧 Date deleted, no more greetings.' : 'Ничего не хранилось.\n🇬🇧 Nothing was stored.';
  }
  if (!arg) {
    const r = db.prepare('SELECT day, month FROM birthdays WHERE user_id = ?').get(uid) as any;
    return (r ? `🎂 Сохранено: ${String(r.day).padStart(2, '0')}.${String(r.month).padStart(2, '0')}. Удалить: /birthday off\n🇬🇧 Saved. Delete: /birthday off`
      : '🎂 Напиши свой день рождения: <code>/birthday 25.12</code> (только день и месяц, поздравлю в общем чате). Удалить: /birthday off\n🇬🇧 Send your birthday: <code>/birthday 25.12</code> (day and month only, I will greet you in the chat). Delete: /birthday off');
  }
  const p = parseBirthday(arg);
  if (!p) return '⚠️ Формат: <code>/birthday ДД.ММ</code>, например 25.12\n🇬🇧 Format: <code>/birthday DD.MM</code>, e.g. 25.12';
  db.prepare('INSERT INTO birthdays (user_id, day, month, name) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET day = excluded.day, month = excluded.month, name = excluded.name').run(uid, p.day, p.month, nameOf(m.from).slice(0, 40));
  return `✅ Запомнил: ${String(p.day).padStart(2, '0')}.${String(p.month).padStart(2, '0')}. Поздравлю в общем чате в 10:00 по Екатеринбургу. Хранится только день и месяц, удалить: /birthday off\n\n🇬🇧 Saved: ${String(p.day).padStart(2, '0')}.${String(p.month).padStart(2, '0')}. I will greet you in the general chat at 10:00 (Yekaterinburg). Only day and month are stored; delete with /birthday off`;
}
export function birthdayConfig(env: NodeJS.ProcessEnv = process.env) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(env.BIRTHDAY_AT ?? '').trim());
  const ok = m && Number(m[1]) < 24 && Number(m[2]) < 60;
  return { hour: ok ? Number(m![1]) : 10, minute: ok ? Number(m![2]) : 0 };
}
export function birthdayHtml(users: { id: number; name: string }[]): string {
  const who = users.slice(0, 10).map(u => `<a href="tg://user?id=${u.id}">${h(u.name || 'друг')}</a>`).join(', ');
  return `🎂 <b>С днём рождения, ${who}!</b> 🎉 Пусть будет много артов и хороших игр!\n\n🇬🇧 <b>Happy birthday, ${who}!</b> 🎉 Lots of art and good games to you!`;
}
/** Feb 29 is greeted on Feb 28 in common years. */
export function birthdaysOn_(now: number): { id: number; name: string }[] {
  const d = new Date(now + EKB), month = d.getUTCMonth() + 1, day = d.getUTCDate();
  const y = d.getUTCFullYear(), leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const rows = db.prepare('SELECT user_id, name, day, month FROM birthdays WHERE (month = ? AND day = ?)' + (!leap && month === 2 && day === 28 ? ' OR (month = 2 AND day = 29)' : '')).all(month, day) as any[];
  return rows.map(r => ({ id: Number(r.user_id), name: String(r.name) }));
}
async function birthdayTick(now: number) {
  if (!birthdaysOn()) return;
  const chat = generalChatId();
  if (!chat || (!TOKEN && api === tg)) return;
  const c = birthdayConfig();
  const slot = ekbDay(now) * DAY - EKB + c.hour * 3_600_000 + c.minute * 60_000;
  const key = dayStr(ekbDay(now));
  if (now < slot || now - slot > 6 * 3_600_000 || kvGet('bd.last') === key) return;
  kvSet('bd.last', key);
  const list = birthdaysOn_(now);
  if (!list.length) return;
  const r = await send(chat, birthdayHtml(list));
  if (!r?.ok) logError('birthday', String(r?.description || 'send failed'));
}

// ================= 5. art suggestions =================
const suggestLast = new Map<number, number[]>();
export const SUGGEST_GAP_MS = 600_000, SUGGEST_DAY_MAX = 3;
function suggestAllowed(uid: number, now: number): boolean {
  if (isTelegramOwner(uid)) return true;
  const arr = (suggestLast.get(uid) || []).filter(t => now - t < DAY);
  if (arr.length >= SUGGEST_DAY_MAX || (arr.length && now - arr[arr.length - 1] < SUGGEST_GAP_MS)) { suggestLast.set(uid, arr); return false; }
  return true;
}
const noteSuggest = (uid: number, now: number) => { const arr = (suggestLast.get(uid) || []).filter(t => now - t < DAY); arr.push(now); suggestLast.set(uid, arr); };
export type SuggestSource = 'ru' | 'en' | 'both' | null;
const MEMBER = ['member', 'administrator', 'creator'];
async function isMemberOf(chat: number, uid: number): Promise<boolean> {
  try {
    const r = await api('getChatMember', { chat_id: chat, user_id: uid });
    const st = r?.ok ? String(r.result?.status || '') : '';
    return MEMBER.includes(st) || (st === 'restricted' && r.result?.is_member === true);
  } catch { return false; }
}
/**
 * Where a suggestion came from, when it is known: activity counted in the Russian general chat or in the English chat
 * (act_total), otherwise membership (getChatMember). null = unknown, the admins message stays as before.
 */
export async function suggestSource(uid: number): Promise<SuggestSource> {
  const g = generalChatId();
  const ruN = g ? totalOf(g, uid) : 0, enN = ENGLISH_CHAT_ID && ENGLISH_CHAT_ID !== g ? totalOf(ENGLISH_CHAT_ID, uid) : 0;
  let ru = ruN > 0, en = enN > 0;
  if (!ru && !en) {
    ru = g ? await isMemberOf(g, uid) : false;
    en = ENGLISH_CHAT_ID && ENGLISH_CHAT_ID !== g ? await isMemberOf(ENGLISH_CHAT_ID, uid) : false;
  }
  return ru && en ? 'both' : ru ? 'ru' : en ? 'en' : null;
}
/** Label for the admins chat (RU first, as everywhere in the admins chat). Empty when the source is unknown. */
export function suggestSourceLabel(s: string | null | undefined): string {
  if (s === 'ru') return '🇷🇺 Из русского чата / From the Russian chat';
  if (s === 'en') return '🇬🇧 Из английского чата / From the English chat';
  if (s === 'both') return '🇷🇺🇬🇧 Есть в обоих чатах / In both chats';
  return '';
}
const sgKeyboard = (id: number) => ({ inline_keyboard: [[{ text: '✅ Одобрить | Approve', callback_data: `sg:ok:${id}` }, { text: '🗑 Отклонить | Reject', callback_data: `sg:no:${id}` }]] });

/** Private message of someone who suggests art. Returns true when consumed. */
async function suggestFlow(m: any, now: number): Promise<boolean> {
  const uid = Number(m.from.id);
  const text = String(m.text || m.caption || '').trim();
  const isCmd = /^\/suggest(@\w+)?(\s|$)/i.test(text);
  const waiting = Number((db.prepare('SELECT until FROM suggest_wait WHERE user_id = ?').get(uid) as any)?.until ?? 0) > now;
  if (!m.photo?.length) {
    if (!isCmd) return false;
    if (!isSubscribed(uid) && !isTelegramOwner(uid)) { await send(m.chat.id, '🔔 Предложки доступны подписчикам: сначала /subscribe\n🇬🇧 Suggestions are for subscribers: send /subscribe first'); return true; }
    if (!suggestAllowed(uid, now)) { await send(m.chat.id, '⏳ Подожди немного: не чаще одного арта в 10 минут и трёх в сутки.\n🇬🇧 Please wait: one art per 10 minutes, three per day.'); return true; }
    db.prepare('INSERT INTO suggest_wait (user_id, until) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET until = excluded.until').run(uid, now + 10 * 60_000);
    await send(m.chat.id, '🖼 Пришли картинку одним фото (можно с подписью). Я передам её админам. Автоматически в канал ничего не попадает.\n\n🇬🇧 Send one picture (a caption is welcome). I will pass it to the admins. Nothing goes to the channel automatically.');
    return true;
  }
  if (!isCmd && !waiting) return false;
  if (!isSubscribed(uid) && !isTelegramOwner(uid)) { await send(m.chat.id, '🔔 Предложки доступны подписчикам: сначала /subscribe\n🇬🇧 Suggestions are for subscribers: send /subscribe first'); return true; }
  if (!suggestAllowed(uid, now)) { await send(m.chat.id, '⏳ Подожди немного: не чаще одного арта в 10 минут и трёх в сутки.\n🇬🇧 Please wait: one art per 10 minutes, three per day.'); return true; }
  db.prepare('DELETE FROM suggest_wait WHERE user_id = ?').run(uid);
  const caption = text.replace(/^\/suggest(@\w+)?\s*/i, '').slice(0, 300);
  const fileId = String(m.photo[m.photo.length - 1].file_id);
  const name = nameOf(m.from).slice(0, 40) || String(uid);
  let source: SuggestSource = null;
  try { source = await suggestSource(uid); } catch { source = null; }
  const id = Number(db.prepare('INSERT INTO art_suggestions (user_id, name, file_id, caption, status, created_at, source_chat) VALUES (?, ?, ?, ?, ?, ?, ?)').run(uid, name, fileId, caption, 'new', now, source || '').lastInsertRowid);
  const srcLine = suggestSourceLabel(source);
  const target = adminChatId() || ownerTelegramId();
  if (!target) { await send(m.chat.id, '⚠️ Сейчас некому передать, попробуй позже.\n🇬🇧 Nobody to pass it to right now, try later.'); return true; }
  const cap = `💡 <b>Предложка #${id}</b> от ${h(name)} (<code>${uid}</code>)${srcLine ? `\n${srcLine}` : ''}${caption ? `\n«${h(caption)}»` : ''}\n\n🇬🇧 Art suggestion #${id}`;
  const r = await api('sendPhoto', { chat_id: target, photo: fileId, caption: cap, parse_mode: 'HTML', reply_markup: sgKeyboard(id) });
  if (!r?.ok) { await send(m.chat.id, '⚠️ Не получилось передать, попробуй позже.\n🇬🇧 Could not pass it on, try later.'); db.prepare('DELETE FROM art_suggestions WHERE id = ?').run(id); return true; }
  noteSuggest(uid, now);
  await send(m.chat.id, `✅ Принято (#${id}). Админы посмотрят, я сообщу о решении.\n🇬🇧 Received (#${id}). The admins will take a look and I will tell you the decision.`);
  return true;
}

export async function suggestCallback(q: any): Promise<boolean> {
  const mm = /^sg:(ok|no):(\d+)$/.exec(String(q?.data || ''));
  if (!mm) return false;
  const ans = (text?: string) => api('answerCallbackQuery', { callback_query_id: q.id, ...(text ? { text } : {}) });
  const chat = Number(q.message?.chat?.id), admin = adminChatId(), owner = ownerTelegramId();
  // only the owner, or someone pressing inside the admins chat (its members are the admins), or in the owner's DM
  const allowed = isTelegramOwner(q.from?.id) || (!!admin && chat === admin);
  if (!allowed) { await ans(); return true; }
  const id = Number(mm[2]);
  const row = db.prepare('SELECT * FROM art_suggestions WHERE id = ?').get(id) as any;
  if (!row) { await ans('Не найдено / Not found'); return true; }
  if (row.status !== 'new') { await ans('Уже решено / Already decided'); return true; }
  const ok = mm[1] === 'ok';
  const upd = db.prepare("UPDATE art_suggestions SET status = ? WHERE id = ? AND status = 'new'").run(ok ? 'approved' : 'rejected', id);
  if (!Number(upd.changes)) { await ans('Уже решено / Already decided'); return true; }
  const by = h(nameOf(q.from) || 'admin');
  await api('editMessageCaption', { chat_id: chat, message_id: q.message.message_id, caption: `${ok ? '✅ Одобрено / Approved' : '🗑 Отклонено / Rejected'} · #${id} · ${by}\n${row.name}`, reply_markup: { inline_keyboard: [] } }).catch(() => {});
  if (ok && owner) { // never auto-published: the owner gets the picture and posts it by hand
    await api('sendPhoto', { chat_id: owner, photo: row.file_id, caption: `✅ <b>Одобрена предложка #${id}</b> от ${h(row.name)}${suggestSourceLabel(row.source_chat) ? `\n${suggestSourceLabel(row.source_chat)}` : ''}${row.caption ? `\n«${h(row.caption)}»` : ''}\nОпубликуй вручную, если подходит.\n\n🇬🇧 Approved suggestion #${id}. Post it manually if it fits.`, parse_mode: 'HTML' });
  }
  await send(Number(row.user_id), ok ? `🎉 Твой арт #${id} одобрен! Спасибо, что делишься.\n🇬🇧 Your art #${id} was approved! Thanks for sharing.` : `Спасибо за арт #${id}! В этот раз он не подошёл, но присылай ещё 💜\n🇬🇧 Thanks for art #${id}! It did not fit this time, but please send more 💜`);
  await ans(ok ? 'Одобрено / Approved' : 'Отклонено / Rejected');
  return true;
}

// ================= entry points =================
export const MORE_PUBLIC_COMMANDS = ['/birthday', '/suggest', '/chatrank'];
const cmdOf = (m: any) => { const t = String(m?.text || m?.caption || '').trim(); return t.startsWith('/') ? t.split(/\s+/)[0].split('@')[0].toLowerCase() : ''; };

/** Private chat message of anyone (owner included). Returns true when consumed. */
export async function moreDm(m: any, now = Date.now()): Promise<boolean> {
  if (!m?.from?.id || m.from.is_bot) return false;
  try {
    const cmd = cmdOf(m);
    const say = (t: string) => send(m.chat.id, t);
    if (cmd === '/stopword' && isTelegramOwner(m.from.id)) { await say(stopCommand(String(m.text).trim().split(/\s+/).slice(1).join(' '))); return true; }
    if (cmd === '/mod' && isTelegramOwner(m.from.id)) { await say(modCommand(String(m.text).trim().split(/\s+/).slice(1).join(' '))); return true; }
    if (cmd === '/modlog' && isTelegramOwner(m.from.id)) { await say(modlogCommand(String(m.text).trim().split(/\s+/).slice(1).join(' '))); return true; }
    if (cmd === '/badword' && isTelegramOwner(m.from.id)) { await say(badwordCommand(String(m.text).trim().split(/\s+/).slice(1).join(' '))); return true; }
    if (cmd === '/birthday' && birthdaysOn()) { await say(birthdayCommand(m)); return true; }
    if (cmd === '/chatrank' && ranksOn()) { const g = generalChatId(); await say(g ? rankInfoHtml(g, Number(m.from.id)) : 'Общий чат не определён / General chat is not known'); return true; }
    if (suggestOn() && (cmd === '/suggest' || m.photo?.length)) return await suggestFlow(m, now);
  } catch (e) { logError('community-more', e); }
  return false;
}
/** Group command of the general chat. Returns true when consumed. */
const rankAsk = new Map<number, number>();
export async function moreGroupCommand(m: any, general: number, now = Date.now()): Promise<boolean> {
  if (cmdOf(m) === '/chatrank' && ranksOn() && m.from?.id && !m.from.is_bot && !m.sender_chat) {
    if (rankAsk.size > 500) rankAsk.clear();
    if (now - (rankAsk.get(Number(m.from.id)) || 0) < 30_000 && !isTelegramOwner(m.from.id)) return true; // asked a moment ago
    rankAsk.set(Number(m.from.id), now);
    await send(general, rankInfoHtml(general, Number(m.from.id)), { reply_to_message_id: m.message_id, allow_sending_without_reply: true });
    return true;
  }
  return false;
}
/** "🕊 Unban" / "🔊 Unmute" under an admins-chat alert. Owner anywhere, or anyone in the admins chat (only admins are there). */
export async function unbanCallback(q: any, now = Date.now()): Promise<boolean> {
  const m = /^mu:([bm]):(\d{1,15})$/.exec(String(q?.data || ''));
  if (!m) return false;
  const uid = Number(m[2]), kind = m[1] === 'b' ? 'ban' : 'mute';
  const fromChat = Number(q.message?.chat?.id), adm = adminChatId(), general = generalChatId();
  const allowed = isTelegramOwner(q.from?.id) || (adm != null && fromChat === adm);
  if (!allowed || !general) { await api('answerCallbackQuery', { callback_query_id: q.id, text: 'Нет прав / Not allowed' }).catch(() => {}); return true; }
  const r = kind === 'ban'
    ? await api('unbanChatMember', { chat_id: general, user_id: uid, only_if_banned: true })
    : await api('restrictChatMember', { chat_id: general, user_id: uid, use_independent_chat_permissions: true, permissions: { can_send_messages: true, can_send_audios: true, can_send_documents: true, can_send_photos: true, can_send_videos: true, can_send_video_notes: true, can_send_voice_notes: true, can_send_polls: true, can_send_other_messages: true, can_add_web_page_previews: true } });
  const ok = !!r?.ok;
  const who = h(nameOf(q.from) || String(q.from?.id || ''));
  if (ok) {
    logMod({ platform: 'tg', chatId: general, userId: uid, action: kind === 'ban' ? 'unban' : 'unmute', reason: 'кнопка в админ-чате / admins chat button', actor: nameOf(q.from) || String(q.from?.id || ''), ts: now });
    if (q.message?.message_id && fromChat) await api('editMessageReplyMarkup', { chat_id: fromChat, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
    if (fromChat) await send(fromChat, kind === 'ban' ? `🕊 Разбанен <code>${uid}</code> (${who}).\n🇬🇧 Unbanned <code>${uid}</code> (${who}).` : `🔊 Мут снят: <code>${uid}</code> (${who}).\n🇬🇧 Unmuted <code>${uid}</code> (${who}).`, q.message?.message_id ? { reply_to_message_id: q.message.message_id, allow_sending_without_reply: true } : {});
  }
  await api('answerCallbackQuery', { callback_query_id: q.id, text: ok ? 'Готово / Done' : 'Не получилось / Failed' }).catch(() => {});
  return true;
}
export async function moreCallback(q: any): Promise<boolean> {
  if (/^mu:/.test(String(q?.data || ''))) { try { return await unbanCallback(q); } catch (e) { logError('unban', e); return true; } }
  if (!/^sg:/.test(String(q?.data || ''))) return false;
  try { return await suggestCallback(q); } catch (e) { logError('suggest', e); return true; }
}
export async function moreTick(now = Date.now()) { await birthdayTick(now); }

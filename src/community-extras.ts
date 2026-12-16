/**
 * Community extras for the general chat (the channel's discussion group). Every feature has its own flag, all default off.
 * Text is Russian first, then English. The owner is recognised by Telegram id only (OWNER_TELEGRAM_ID, 6346641244 by default).
 *
 *  1. CHAT_CAPTCHA=1            new member is muted until they press "Я не бот | I'm not a bot" (only they can);
 *                               CHAT_CAPTCHA_SECONDS (default 120, 30..600), then ban+unban (a kick, they can come back).
 *  2. CHAT_RULES=1              owner /rules posts and pins the rules with URL buttons (channel, general chat, extra links
 *                               from RULES_LINKS="Title|https://...;Title|https://..." and kv rules.extra via /rules add|del|list).
 *  3. DAILY_QUESTION=1          question or poll of the day in both chats (Russian general chat RU first, English chat EN first),
 *                               DAILY_QUESTION_AT=HH:MM (Asia/Yekaterinburg, default 18:00),
 *                               seasonal pool first (New Year in winter), no repeats until the pool is used up. Owner /question posts now.
 *  4. CHAT_ACTIVITY=1           counts messages per person in the general chat and, separately, in the English chat (id, name, daily
 *                               counts only; opted-out people are skipped), /chattop (week) and /chattop all in each chat shows that
 *                               chat's own top (the plain /top is the existing XP board); weekly post in each chat ACTIVITY_WEEKLY_AT
 *                               (default `sun 19:00`). XP (CHAT_XP, reason tg_chat_message) comes from both chats, one shared allowance.
 *  5. ART_ANNOUNCE=1            announces new arts of the channel in the general chat (link to the post), debounce ART_ANNOUNCE_DEBOUNCE_SECONDS (90).
 *  6. CHAT_FAQ=1                keyword autoreplies, owner edits with /faq add k1, k2 | answer, /faq remove N, /faq list;
 *                               rate limited per chat (30 s) and per entry (10 min).
 * No message is sent by tests: the Bot API is replaced via _setExtrasApi.
 */
import { db } from './db.ts';
import { tg, TOKEN } from './tgapi.ts';
import { h } from './format.ts';
import { isTelegramOwner } from './auth.ts';
import { onShutdown, shutdownStarted } from './shutdown.ts';
import { logError } from './net.ts';
import { onArtPublished } from './features.ts';
import { generalChatId, adminChatId, GENERAL_PERMISSIONS, isEnglishChat, isCommunityChat, languageNote, EN_CHAT_INVITE, RU_CHAT_INVITE, ENGLISH_CHAT_ID } from './community-chats.ts';
import { formatRuleList } from './chat-rules.ts';
import { themeByCalendar, type ThemeKey } from './season-theme.ts';
import { parseWeekTopAt, slotOnOrBefore, weekKeyFrom } from './weektop.ts';
import { isXpOptedOut, awardXp } from './community.ts';
import { recordEvent, stopwordCheck, rankAfterCount, rankTag, moreGroupCommand, moreTick } from './community-more.ts';
import { badwordCheck, badwordsOn, SEED_COUNT } from './badwords.ts';
import { antispamCheck, antispamJoin } from './antispam.ts';
import { noteJoin, raidActive, isRaider, tgHasLink, raidEnded, raidStartHtml, raidEndHtml } from './antiraid.ts';
import { logMod } from './modlog.ts';

db.exec(`
CREATE TABLE IF NOT EXISTS chat_captcha (
  chat_id INTEGER NOT NULL, user_id INTEGER NOT NULL, msg_id INTEGER, deadline INTEGER NOT NULL,
  PRIMARY KEY (chat_id, user_id)
);
CREATE TABLE IF NOT EXISTS act_daily (
  chat_id INTEGER NOT NULL, user_id INTEGER NOT NULL, day INTEGER NOT NULL, n INTEGER NOT NULL,
  PRIMARY KEY (chat_id, user_id, day)
);
CREATE TABLE IF NOT EXISTS act_total (
  chat_id INTEGER NOT NULL, user_id INTEGER NOT NULL, n INTEGER NOT NULL,
  PRIMARY KEY (chat_id, user_id)
);
CREATE TABLE IF NOT EXISTS act_names (user_id INTEGER PRIMARY KEY, name TEXT NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS chat_faq (
  id INTEGER PRIMARY KEY AUTOINCREMENT, triggers TEXT NOT NULL, answer TEXT NOT NULL, created_at INTEGER NOT NULL
);
`);

type Api = (method: string, body?: Record<string, unknown>) => Promise<any>;
let api: Api = tg;
export const _setExtrasApi = (f: Api | null) => { api = f || tg; };

const kvGet = (k: string): string | null => (db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as any)?.v ?? null;
const kvSet = (k: string, v: string) => { db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v); };
const flag = (name: string) => /^(1|true|yes|on)$/i.test(String(process.env[name] ?? '').trim());
export const captchaOn = () => flag('CHAT_CAPTCHA');
export const rulesOn = () => flag('CHAT_RULES');
export const dailyOn = () => flag('DAILY_QUESTION');
export const activityOn = () => flag('CHAT_ACTIVITY');
export const announceOn = () => flag('ART_ANNOUNCE');
export const faqOn = () => flag('CHAT_FAQ');

const EKB = 5 * 3_600_000, DAY = 86_400_000;
const ekbDay = (now: number) => Math.floor((now + EKB) / DAY);
const dayKey = (now: number) => new Date(now + EKB).toISOString().slice(0, 10);
const nameOf = (u: any) => [u?.first_name, u?.last_name].filter(Boolean).join(' ') || u?.username || '';
const send = (chat_id: number, text: string, extra: Record<string, unknown> = {}) =>
  api('sendMessage', { chat_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra });
const botId = () => Number(process.env.TELEGRAM_BOT_ID || TOKEN.split(':')[0] || 0);

// ================= 1. captcha =================
export const captchaSeconds = () => { const s = Number(process.env.CHAT_CAPTCHA_SECONDS); return Number.isFinite(s) && s >= 30 && s <= 600 ? Math.floor(s) : 120; };
const NO_PERMS = {
  can_send_messages: false, can_send_audios: false, can_send_documents: false, can_send_photos: false, can_send_videos: false,
  can_send_video_notes: false, can_send_voice_notes: false, can_send_polls: false, can_send_other_messages: false,
  can_add_web_page_previews: false, can_invite_users: false, can_pin_messages: false, can_change_info: false,
};
export const captchaHtml = (u: { id: number; name: string }, secs: number, chatId = 0) => {
  const mins = Math.round(secs / 60 * 10) / 10 || 1;
  const who = `<a href="tg://user?id=${u.id}">${h(u.name || 'друг')}</a>`;
  const note = languageNote(chatId);
  if (isEnglishChat(chatId)) {
    return `🤖 ${who}, press the button within ${mins} min or you will be removed from the chat (you can rejoin).\n\n🇷🇺 ${who}, нажми кнопку в течение ${mins} мин., иначе тебя уберут из чата (потом можно зайти снова).\n\n${note}`;
  }
  return `🤖 ${who}, нажми кнопку в течение ${mins} мин., иначе тебя уберут из чата (потом можно зайти снова).\n\n🇬🇧 Press the button within ${mins} min or you will be removed from the chat (you can rejoin).\n\n${note}`;
};

/** A real person joined the general chat: mute and ask. Returns true when a captcha was started. */
export async function captchaOnJoin(chatId: number, user: any, now = Date.now()): Promise<boolean> {
  if (!(captchaOn() || raidActive('tg', now)) || !user?.id || user.is_bot) return false;
  if (!isCommunityChat(chatId)) return false;
  const uid = Number(user.id);
  if (isTelegramOwner(uid) || uid === botId()) return false;
  const ins = db.prepare('INSERT OR IGNORE INTO chat_captcha (chat_id, user_id, msg_id, deadline) VALUES (?, ?, NULL, ?)').run(chatId, uid, now + captchaSeconds() * 1000);
  if (!Number(ins.changes)) return false; // already pending (the join arrived twice)
  const r = await api('restrictChatMember', { chat_id: chatId, user_id: uid, permissions: NO_PERMS, use_independent_chat_permissions: true });
  if (!r?.ok) { // no rights (or an admin): do not leave a captcha nobody can pass
    db.prepare('DELETE FROM chat_captcha WHERE chat_id = ? AND user_id = ?').run(chatId, uid);
    console.log('[captcha] cannot restrict a new member: ' + String(r?.description || 'failed').slice(0, 80));
    return false;
  }
  const m = await send(chatId, captchaHtml({ id: uid, name: nameOf(user) }, captchaSeconds(), chatId), {
    reply_markup: { inline_keyboard: [[{ text: "✅ Я не бот | I'm not a bot", callback_data: `cap:${uid}` }]] },
  });
  const mid = m?.ok ? Number(m.result?.message_id) : null;
  if (mid) db.prepare('UPDATE chat_captcha SET msg_id = ? WHERE chat_id = ? AND user_id = ?').run(mid, chatId, uid);
  return true;
}

/** The member left (or was removed) before answering. */
export function captchaForget(chatId: number, userId: number) {
  const r = db.prepare('SELECT msg_id FROM chat_captcha WHERE chat_id = ? AND user_id = ?').get(chatId, userId) as any;
  if (!r) return;
  db.prepare('DELETE FROM chat_captcha WHERE chat_id = ? AND user_id = ?').run(chatId, userId);
  if (r.msg_id) api('deleteMessage', { chat_id: chatId, message_id: Number(r.msg_id) }).catch(() => {});
}

export async function captchaCallback(q: any, now = Date.now()): Promise<boolean> {
  const m = /^cap:(\d+)$/.exec(String(q?.data || ''));
  if (!m) return false;
  const uid = Number(m[1]);
  const chatId = Number(q.message?.chat?.id);
  const ans = (text?: string) => api('answerCallbackQuery', { callback_query_id: q.id, ...(text ? { text } : {}) });
  if (Number(q.from?.id) !== uid) { await ans('Эта кнопка не для тебя / This button is not for you'); return true; }
  const row = db.prepare('SELECT msg_id FROM chat_captcha WHERE chat_id = ? AND user_id = ?').get(chatId, uid) as any;
  if (!row) { await ans('Уже подтверждено / Already done'); return true; }
  const r = await api('restrictChatMember', { chat_id: chatId, user_id: uid, permissions: GENERAL_PERMISSIONS, use_independent_chat_permissions: true });
  if (!r?.ok) { await ans('Не вышло, попробуй ещё раз / Failed, try again'); return true; }
  db.prepare('DELETE FROM chat_captcha WHERE chat_id = ? AND user_id = ?').run(chatId, uid);
  recordEvent('captcha_pass', now);
  const mid = Number(row.msg_id || q.message?.message_id);
  if (mid) await api('deleteMessage', { chat_id: chatId, message_id: mid }).catch(() => {});
  await ans('Готово ✅ / Done ✅');
  return true;
}

/** Kick (ban + unban) everyone whose time is up. */
export async function captchaSweep(now = Date.now()): Promise<number> {
  const rows = db.prepare('SELECT chat_id, user_id, msg_id FROM chat_captcha WHERE deadline <= ?').all(now) as any[];
  let n = 0;
  for (const r of rows) {
    const chat_id = Number(r.chat_id), user_id = Number(r.user_id);
    const b = await api('banChatMember', { chat_id, user_id });
    if (b?.ok) { await api('unbanChatMember', { chat_id, user_id, only_if_banned: true }); n++; recordEvent('captcha_fail', now); }
    else console.log('[captcha] kick failed: ' + String(b?.description || '').slice(0, 80));
    db.prepare('DELETE FROM chat_captcha WHERE chat_id = ? AND user_id = ?').run(chat_id, user_id);
    if (r.msg_id) await api('deleteMessage', { chat_id, message_id: Number(r.msg_id) }).catch(() => {});
  }
  return n;
}

// ================= 2. rules =================
export function parseLinks(raw: string | null | undefined): { title: string; url: string }[] {
  const out: { title: string; url: string }[] = [];
  for (const part of String(raw || '').split(/[;\n]/)) {
    const i = part.indexOf('|');
    if (i < 1) continue;
    const title = part.slice(0, i).trim().slice(0, 40), url = part.slice(i + 1).trim();
    if (title && /^https:\/\/[^\s]+$/.test(url) && url.length <= 300) out.push({ title, url });
  }
  return out;
}
const extraLinks = () => [...parseLinks(process.env.RULES_LINKS), ...parseLinks(kvGet('rules.extra'))].slice(0, 6);

export function rulesHtml(): string {
  const note = languageNote(generalChatId() || 0);
  return `📌 <b>Правила чата Quanty family</b>\n${formatRuleList('ru')}\n\n${note}\n\n👇 Наши места ниже.\n\n🇬🇧 <b>Quanty family chat rules</b>\n${formatRuleList('en')}\n\n👇 Our places are below.`;
}

async function publicLink(chatId: number): Promise<string | null> {
  const r = await api('getChat', { chat_id: chatId });
  if (!r?.ok) return null;
  if (r.result?.username) return `https://t.me/${r.result.username}`;
  const inv = String(r.result?.invite_link || '');
  return /^https:\/\//.test(inv) ? inv : null;
}

export async function rulesKeyboard(channelId: number | null, channelUsername: string | null) {
  const rows: { text: string; url: string }[] = [];
  const ch = channelUsername ? `https://t.me/${channelUsername}` : channelId ? await publicLink(channelId) : null;
  if (ch) rows.push({ text: '📣 Канал | Channel', url: ch });
  const gid = generalChatId();
  const g = gid ? await publicLink(gid) : null;
  if (g) rows.push({ text: '💬 Общий чат | General chat', url: g });
  rows.push({ text: '🇬🇧 English chat', url: EN_CHAT_INVITE });
  rows.push(...extraLinks().map(l => ({ text: l.title, url: l.url })));
  const kb: { text: string; url: string }[][] = [];
  for (let i = 0; i < rows.length; i += 2) kb.push(rows.slice(i, i + 2));
  return { inline_keyboard: kb };
}

export async function postRules(channel: { id: number; username?: string | null } | null): Promise<{ ok: boolean; text: string }> {
  const chat = generalChatId();
  if (!chat) return { ok: false, text: 'Общий чат не определён / General chat is not known yet' };
  const old = Number(kvGet('rules.msg') || 0);
  if (old) await api('deleteMessage', { chat_id: chat, message_id: old }).catch(() => {});
  const kb = await rulesKeyboard(channel?.id ?? null, channel?.username ?? null);
  const r = await send(chat, rulesHtml(), { reply_markup: kb });
  if (!r?.ok) return { ok: false, text: `Не отправилось / Not sent: ${String(r?.description || 'error').slice(0, 120)}` };
  const mid = Number(r.result.message_id);
  kvSet('rules.msg', String(mid));
  const p = await api('pinChatMessage', { chat_id: chat, message_id: mid, disable_notification: true });
  return p?.ok ? { ok: true, text: `✅ Правила опубликованы и закреплены / Rules posted and pinned (${kb.inline_keyboard.flat().length} кнопок / buttons)` }
    : { ok: true, text: `⚠️ Опубликовано, но не закреплено (нужно право «Закреплять сообщения») / Posted, but not pinned (the bot needs the "Pin messages" right): ${String(p?.description || '').slice(0, 100)}` };
}

async function rulesCommand(args: string, channel: { id: number; username?: string | null } | null): Promise<string> {
  const a = args.trim();
  if (/^list$/i.test(a)) {
    const l = [...parseLinks(process.env.RULES_LINKS).map(x => ({ ...x, env: true })), ...parseLinks(kvGet('rules.extra')).map(x => ({ ...x, env: false }))];
    return l.length ? '🔗 <b>Доп. кнопки / Extra buttons</b>\n' + l.map((x, i) => `${i + 1}. ${h(x.title)} — ${h(x.url)}${x.env ? ' (env)' : ''}`).join('\n') : 'Нет доп. кнопок / No extra buttons. /rules add Название | https://t.me/…';
  }
  const add = /^add\s+(.+)$/is.exec(a);
  if (add) {
    const p = parseLinks(add[1]);
    if (!p.length) return 'Формат / Format: <code>/rules add Название | https://t.me/…</code> (только https / https only)';
    const cur = parseLinks(kvGet('rules.extra'));
    if (cur.length + parseLinks(process.env.RULES_LINKS).length >= 6) return 'Максимум 6 доп. кнопок / Max 6 extra buttons';
    cur.push(p[0]);
    kvSet('rules.extra', cur.map(x => `${x.title}|${x.url}`).join(';'));
    return `✅ Добавлено / Added: ${h(p[0].title)}. Обнови сообщение: /rules`;
  }
  const del = /^(?:del|remove)\s+(\d+)$/i.exec(a);
  if (del) {
    const envN = parseLinks(process.env.RULES_LINKS).length;
    const cur = parseLinks(kvGet('rules.extra'));
    const i = Number(del[1]) - 1 - envN;
    if (i < 0 || i >= cur.length) return 'Нет такого номера (кнопки из env удаляются в Railway) / No such number (env buttons are removed in Railway)';
    const [gone] = cur.splice(i, 1);
    kvSet('rules.extra', cur.map(x => `${x.title}|${x.url}`).join(';'));
    return `🗑 Удалено / Removed: ${h(gone.title)}. Обнови сообщение: /rules`;
  }
  const r = await postRules(channel);
  return r.text;
}

// ================= 3. daily question =================
type Q = { id: string; theme: ThemeKey | 'any'; ru: string; en: string; options?: { ru: string; en: string }[] };
const o = (ru: string, en: string) => ({ ru, en });
export const QUESTIONS: Q[] = [
  // any
  { id: 'a1', theme: 'any', ru: 'Какой жанр игр ты выберешь на вечер?', en: 'Which game genre are you picking tonight?', options: [o('Стратегии', 'Strategy'), o('RPG', 'RPG'), o('Шутеры', 'Shooters'), o('Выживание', 'Survival'), o('Что-то уютное', 'Something cozy')] },
  { id: 'a2', theme: 'any', ru: 'Какой арт из канала тебе запомнился больше всего и почему?', en: 'Which art from the channel stuck with you most, and why?' },
  { id: 'a3', theme: 'any', ru: 'Что лучше для творчества?', en: 'What is better for creating?', options: [o('Тишина', 'Silence'), o('Музыка', 'Music'), o('Фоном сериал или стрим', 'A show or stream in the background')] },
  { id: 'a4', theme: 'any', ru: 'Чай или кофе?', en: 'Tea or coffee?', options: [o('Чай', 'Tea'), o('Кофе', 'Coffee'), o('Какао', 'Cocoa'), o('Вода и сон', 'Water and sleep')] },
  { id: 'a5', theme: 'any', ru: 'Какую игру ты мог бы перепроходить бесконечно?', en: 'Which game could you replay forever?' },
  { id: 'a6', theme: 'any', ru: 'Какой арт или тему хочешь увидеть в следующий раз?', en: 'What art or theme do you want to see next?' },
  { id: 'a7', theme: 'any', ru: 'Ты сова или жаворонок?', en: 'Night owl or early bird?', options: [o('Сова', 'Night owl'), o('Жаворонок', 'Early bird'), o('Как получится', 'Whatever happens')] },
  { id: 'a8', theme: 'any', ru: 'Чем ты занимался сегодня приятным?', en: 'What nice thing did you do today?' },
  { id: 'a9', theme: 'any', ru: 'Какой стиль артов тебе нравится больше?', en: 'Which art style do you like more?', options: [o('Аниме', 'Anime'), o('Реализм', 'Realistic'), o('Пиксель-арт', 'Pixel art'), o('Мультяшный', 'Cartoon')] },
  { id: 'a10', theme: 'any', ru: 'Лучший совет новичку в любимой игре? Поделись!', en: 'Your best tip for a newcomer in your favourite game? Share it!' },
  { id: 'a11', theme: 'any', ru: 'Какой тип питомцев тебе ближе?', en: 'Which pets are closer to you?', options: [o('Коты', 'Cats'), o('Собаки', 'Dogs'), o('Лисы', 'Foxes'), o('Другие', 'Others')] },
  { id: 'a12', theme: 'any', ru: 'Что тебя вдохновляет в последнее время?', en: 'What has been inspiring you lately?' },
  { id: 'a13', theme: 'any', ru: 'Читаешь ли ты комментарии под артами?', en: 'Do you read the comments under art?', options: [o('Всегда', 'Always'), o('Иногда', 'Sometimes'), o('Только свои', 'Only mine')] },
  { id: 'a14', theme: 'any', ru: 'Что лучше: лёгкая игра или хардкор?', en: 'Easy game or hardcore?', options: [o('Лёгкая', 'Easy'), o('Хардкор', 'Hardcore'), o('Зависит от настроения', 'Depends on my mood')] },
  // winter
  { id: 'w1', theme: 'winter', ru: 'Зима: что лучше всего?', en: 'Winter: what is the best part?', options: [o('Снег', 'Snow'), o('Горячий чай', 'Hot tea'), o('Тёплый плед', 'A warm blanket'), o('Короткие дни не нравятся', 'I dislike short days')] },
  { id: 'w2', theme: 'winter', ru: 'Во что играешь холодными вечерами?', en: 'What do you play on cold evenings?' },
  { id: 'w3', theme: 'winter', ru: 'Любишь ли ты зиму?', en: 'Do you like winter?', options: [o('Да', 'Yes'), o('Нет', 'No'), o('Только со снегом', 'Only with snow')] },
  // newyear
  { id: 'n1', theme: 'newyear', ru: 'Какой главный символ Нового года для тебя?', en: 'What is the main New Year symbol for you?', options: [o('Ёлка', 'Tree'), o('Мандарины', 'Tangerines'), o('Оливье', 'Olivier salad'), o('Бой курантов', 'Chimes'), o('Подарки', 'Gifts')] },
  { id: 'n2', theme: 'newyear', ru: 'Чего ты ждёшь от Нового года больше всего?', en: 'What do you look forward to most in the New Year?' },
  { id: 'n3', theme: 'newyear', ru: 'Как будешь встречать Новый год?', en: 'How will you celebrate New Year?', options: [o('Дома с семьёй', 'At home with family'), o('С друзьями', 'With friends'), o('Играю', 'Gaming'), o('Просплю', 'I will sleep through it')] },
  { id: 'n4', theme: 'newyear', ru: 'Какой подарок хочешь получить в этом году?', en: 'What gift would you like this year?' },
  { id: 'n5', theme: 'newyear', ru: 'Ёлка: живая или искусственная?', en: 'Tree: real or artificial?', options: [o('Живая', 'Real'), o('Искусственная', 'Artificial'), o('Без ёлки', 'No tree')] },
  { id: 'n6', theme: 'newyear', ru: 'Какой новогодний арт с лисом ты хочешь увидеть?', en: 'What New Year fox art would you like to see?' },
  { id: 'n7', theme: 'newyear', ru: 'Какую новогоднюю цель на год ставишь?', en: 'What goal are you setting for the new year?' },
  { id: 'n8', theme: 'newyear', ru: 'Любимое новогоднее кино или мультфильм?', en: 'Favourite New Year movie or cartoon?' },
  // spring / summer / autumn / halloween / valentine
  { id: 's1', theme: 'spring', ru: 'Что радует весной больше всего?', en: 'What is the best thing about spring?' },
  { id: 's2', theme: 'spring', ru: 'Уже пора на прогулки?', en: 'Time for walks yet?', options: [o('Да, гуляю', 'Yes, walking'), o('Ещё холодно', 'Still cold'), o('Играю дома', 'Gaming indoors')] },
  { id: 'm1', theme: 'summer', ru: 'Лето: море, горы или дом с вентилятором?', en: 'Summer: sea, mountains or home with a fan?', options: [o('Море', 'Sea'), o('Горы', 'Mountains'), o('Дом и вентилятор', 'Home and a fan')] },
  { id: 'm2', theme: 'summer', ru: 'Что делаешь в жаркие дни?', en: 'What do you do on hot days?' },
  { id: 'u1', theme: 'autumn', ru: 'Осень: что нравится больше?', en: 'Autumn: what do you like more?', options: [o('Листья', 'Leaves'), o('Дожди и плед', 'Rain and a blanket'), o('Свитера', 'Sweaters')] },
  { id: 'u2', theme: 'autumn', ru: 'Что играешь, когда за окном дождь?', en: 'What do you play when it rains?' },
  { id: 'h1', theme: 'halloween', ru: 'Хэллоуин: конфеты или фокусы?', en: 'Halloween: treat or trick?', options: [o('Конфеты', 'Treat'), o('Фокусы', 'Trick'), o('Хоррор-игра', 'A horror game')] },
  { id: 'h2', theme: 'halloween', ru: 'Какой костюм выберешь для хэллоуинского лиса?', en: 'Which costume for a Halloween fox?' },
  { id: 'v1', theme: 'valentine', ru: 'Что подарить на 14 февраля?', en: 'What to give on 14 February?', options: [o('Открытку', 'A card'), o('Арт', 'Art'), o('Сладости', 'Sweets')] },
  { id: 'v2', theme: 'valentine', ru: 'Какой ты видишь романтичного лиса на арте?', en: 'How do you picture a romantic fox in art?' },
];
const priority = (t: ThemeKey): (ThemeKey | 'any')[] => t === 'newyear' ? ['newyear', 'winter', 'any'] : t === 'winter' ? ['winter', 'any'] : [t, 'any'];

/** Next question: seasonal tiers first, never one used before; the history resets only when the whole pool is spent. */
export function pickQuestion(now = Date.now(), pool: Q[] = QUESTIONS): Q {
  const theme = themeByCalendar(now);
  const tiers = priority(theme);
  const allowed = pool.filter(q => tiers.includes(q.theme));
  let used: string[] = [];
  try { used = JSON.parse(kvGet('dq.used') || '[]'); } catch { used = []; }
  let fresh = allowed.filter(q => !used.includes(q.id));
  if (!fresh.length) { used = used.filter(id => !allowed.some(q => q.id === id)); fresh = allowed; }
  let q: Q | undefined;
  for (const t of tiers) { const c = fresh.filter(x => x.theme === t); if (c.length) { q = c[Math.floor(rnd() * c.length)]; break; } }
  q = q || fresh[0];
  kvSet('dq.used', JSON.stringify([...used, q.id].slice(-200)));
  return q;
}
let rnd = Math.random;
export const _setRandom = (f: (() => number) | null) => { rnd = f || Math.random; };

const bi = (ru: string, en: string) => `${ru} / ${en}`;
/** Russian chat: Russian first. English chat (en = true): English first. */
export function questionHtml(q: Q, en = false): string {
  if (en) return `💬 <b>Question of the day</b>\n${h(q.en)}\n\n🇷🇺 <b>Вопрос дня</b>\n${h(q.ru)}`;
  return `💬 <b>Вопрос дня</b>\n${h(q.ru)}\n\n🇬🇧 <b>Question of the day</b>\n${h(q.en)}`;
}
/** Community chats for the daily question and the weekly activity top: the Russian general chat, then the English chat. */
export function questionChats(): { id: number; en: boolean }[] {
  const out: { id: number; en: boolean }[] = [];
  const g = generalChatId();
  if (g) out.push({ id: g, en: isEnglishChat(g) });
  if (ENGLISH_CHAT_ID && ENGLISH_CHAT_ID !== g) out.push({ id: ENGLISH_CHAT_ID, en: true });
  return out;
}
async function sendQuestion(chat: number, q: Q, en: boolean): Promise<any> {
  if (q.options) {
    const question = en ? bi('💬 ' + q.en, q.ru) : bi('💬 ' + q.ru, q.en);
    return api('sendPoll', { chat_id: chat, question: question.slice(0, 300), options: q.options.map(x => ({ text: (en ? bi(x.en, x.ru) : bi(x.ru, x.en)).slice(0, 100) })), is_anonymous: true, allows_multiple_answers: false });
  }
  return send(chat, questionHtml(q, en));
}
/** The same question goes to both chats: the Russian chat Russian first, the English chat English first. */
export async function postQuestion(now = Date.now()): Promise<{ ok: boolean; text: string }> {
  const chats = questionChats();
  if (!chats.length) return { ok: false, text: 'Общий чат не определён / General chat is not known yet' };
  const q = pickQuestion(now);
  const sent: string[] = [], failed: string[] = [];
  for (const c of chats) {
    const label = c.en ? 'EN' : 'RU';
    let r: any;
    try { r = await sendQuestion(c.id, q, c.en); } catch (e) { r = { ok: false, description: String((e as any)?.message || e) }; }
    if (r?.ok) sent.push(label);
    else { failed.push(`${label}: ${String(r?.description || 'error').slice(0, 120)}`); logError('daily-question', `${label} ${String(r?.description || 'send failed')}`); }
  }
  if (!sent.length) {
    // not sent anywhere: give the question back so it can be used later
    try { kvSet('dq.used', JSON.stringify((JSON.parse(kvGet('dq.used') || '[]') as string[]).filter(id => id !== q.id))); } catch { /* ignore */ }
    return { ok: false, text: `Не отправилось / Not sent: ${failed.join('; ')}` };
  }
  kvSet('dq.last', dayKey(now));
  return { ok: true, text: `✅ Вопрос дня опубликован / Question posted (${q.id}${q.options ? ', опрос / poll' : ''}; ${sent.join(' + ')})${failed.length ? `\n⚠️ ${h(failed.join('; '))}` : ''}` };
}
export function dailyConfig(env: NodeJS.ProcessEnv = process.env) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(env.DAILY_QUESTION_AT ?? '').trim());
  const hh = m ? Number(m[1]) : 18, mm = m ? Number(m[2]) : 0;
  return { enabled: /^(1|true|yes|on)$/i.test(String(env.DAILY_QUESTION ?? '').trim()), hour: hh < 24 && mm < 60 ? hh : 18, minute: hh < 24 && mm < 60 ? mm : 0 };
}
async function dailyTick(now: number) {
  const c = dailyConfig();
  if (!c.enabled || !questionChats().length || !TOKEN && api === tg) return;
  const slot = ekbDay(now) * DAY - EKB + c.hour * 3_600_000 + c.minute * 60_000;
  if (now < slot || now - slot > 6 * 3_600_000 || kvGet('dq.last') === dayKey(now)) return;
  kvSet('dq.last', dayKey(now)); // claim first: a failed send is not retried in a loop
  const r = await postQuestion(now);
  if (!r.ok) logError('daily-question', r.text);
}

// ================= 4. activity =================
const COUNTED = ['text', 'caption', 'photo', 'video', 'sticker', 'animation', 'voice', 'video_note', 'document', 'audio', 'poll'];
export function countMessage(m: any, now = Date.now()): boolean {
  if (!activityOn()) return false;
  const general = generalChatId();
  const chat = Number(m?.chat?.id);
  // the Russian general chat and the English chat are counted separately (per chat_id)
  if (!chat || !((general && chat === general) || isEnglishChat(chat))) return false;
  const from = m?.from;
  if (!from?.id || from.is_bot || m.sender_chat || m.is_automatic_forward) return false;
  if (!COUNTED.some(k => m[k] != null)) return false;
  if (isXpOptedOut(`tg:${from.id}`)) return false;
  const uid = Number(from.id);
  db.exec('BEGIN');
  try {
    db.prepare('INSERT INTO act_daily (chat_id, user_id, day, n) VALUES (?, ?, ?, 1) ON CONFLICT(chat_id, user_id, day) DO UPDATE SET n = n + 1').run(chat, uid, ekbDay(now));
    db.prepare('INSERT INTO act_total (chat_id, user_id, n) VALUES (?, ?, 1) ON CONFLICT(chat_id, user_id) DO UPDATE SET n = n + 1').run(chat, uid);
    db.prepare('INSERT INTO act_names (user_id, name, updated) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET name = excluded.name, updated = excluded.updated').run(uid, nameOf(from).slice(0, 40) || String(uid), now);
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch { /* ignore */ } logError('activity', e); return false; }
  // CHAT_XP=1: both community chats (Russian general + English) feed the same XP/levels as Discord messages, with the
  // same reason tg_chat_message. Its cooldown and daily cap are per person (user_key + reason), so writing in both
  // chats shares one allowance, not two.
  if (flag('CHAT_XP')) awardXp(`tg:${uid}`, 'tg_chat_message', { name: nameOf(from), now });
  return true;
}
export function topRows(chat: number, scope: 'week' | 'all', now = Date.now(), limit = 10): { user_id: number; name: string; n: number }[] {
  const q = scope === 'all'
    ? `SELECT t.user_id, COALESCE(a.name, '') name, t.n n FROM act_total t LEFT JOIN act_names a ON a.user_id = t.user_id WHERE t.chat_id = ? ORDER BY t.n DESC, t.user_id LIMIT ${limit | 0}`
    : `SELECT d.user_id, COALESCE(a.name, '') name, SUM(d.n) n FROM act_daily d LEFT JOIN act_names a ON a.user_id = d.user_id WHERE d.chat_id = ? AND d.day > ? GROUP BY d.user_id ORDER BY n DESC, d.user_id LIMIT ${limit | 0}`;
  const rows = (scope === 'all' ? db.prepare(q).all(chat) : db.prepare(q).all(chat, ekbDay(now) - 7)) as any[];
  return rows.map(r => ({ user_id: Number(r.user_id), name: String(r.name), n: Number(r.n) }));
}
export function topHtml(chat: number, scope: 'week' | 'all', now = Date.now()): string {
  const rows = topRows(chat, scope, now);
  const medal = ['🥇', '🥈', '🥉'];
  const en = isEnglishChat(chat); // English chat: English first
  const title = scope === 'week'
    ? (en ? '🏆 <b>Most active this week / Самые активные за неделю</b>' : '🏆 <b>Самые активные за неделю / Most active this week</b>')
    : (en ? '🏆 <b>Most active of all time / Самые активные за всё время</b>' : '🏆 <b>Самые активные за всё время / Most active of all time</b>');
  if (!rows.length) return `${title}\n${en ? 'No data yet / Пока нет данных' : 'Пока нет данных / No data yet'}`;
  const lines = rows.map((r, i) => `${medal[i] || `${i + 1}.`} ${h(r.name || (en ? 'anonymous' : 'аноним'))}${rankTag(chat, r.user_id)} — ${r.n}`).join('\n');
  return `${title}\n${en ? 'messages / сообщений' : 'сообщений / messages'}\n${lines}` + (scope === 'week' ? (en ? '\n\n/chattop all — all-time / за всё время' : '\n\n/chattop all — за всё время / all-time') : '');
}
export const weeklyConfig = (env: NodeJS.ProcessEnv = process.env) => ({ enabled: /^(1|true|yes|on)$/i.test(String(env.CHAT_ACTIVITY ?? '').trim()), ...parseWeekTopAt(env.ACTIVITY_WEEKLY_AT || 'sun 19:00') });
async function weeklyTick(now: number) {
  const c = weeklyConfig();
  const chats = questionChats();
  if (!c.enabled || !chats.length || !TOKEN && api === tg) return;
  const slot = slotOnOrBefore(now, c.weekday, c.hour, c.minute);
  const key = weekKeyFrom(slot);
  if (now - slot > 12 * 3_600_000) return;
  let ran = false;
  // each chat gets its own top (its own counts) once a week; kv act.last = the Russian chat, act.last.en = the English one
  for (const ch of chats) {
    const k = ch.en ? 'act.last.en' : 'act.last';
    if (kvGet(k) === key) continue;
    kvSet(k, key); ran = true;
    if (!topRows(ch.id, 'week', slot).length) continue; // nothing happened: no empty post
    const r = await send(ch.id, topHtml(ch.id, 'week', slot));
    if (!r?.ok) logError('activity-weekly', `${ch.en ? 'EN' : 'RU'} ${String(r?.description || 'send failed')}`);
  }
  if (ran) db.prepare('DELETE FROM act_daily WHERE day < ?').run(ekbDay(now) - 30);
}

// ================= 5. art announcements =================
const pendingArts: string[] = [];
let artTimer: ReturnType<typeof setTimeout> | null = null;
export const announceDelayMs = () => { const s = Number(process.env.ART_ANNOUNCE_DEBOUNCE_SECONDS); return (Number.isFinite(s) && s >= 0 && s <= 3600 ? s : 90) * 1000; };
export function artAnnounceHtml(n: number): string {
  return n > 1 ? `🎨 <b>Новые арты в канале (${n})!</b>\nЗагляни и расскажи, какой тебе понравился 👇\n\n🇬🇧 <b>New art in the channel (${n})!</b>\nHave a look and tell us your favourite 👇`
    : `🎨 <b>Новый арт в канале!</b>\nЗагляни и расскажи, как тебе 👇\n\n🇬🇧 <b>New art in the channel!</b>\nHave a look and tell us what you think 👇`;
}
export async function flushArtAnnounce(): Promise<boolean> {
  artTimer = null;
  const urls = pendingArts.splice(0).filter((u, i, a) => a.indexOf(u) === i);
  const chat = generalChatId();
  if (!urls.length || !chat || !announceOn() || shutdownStarted() || (!TOKEN && api === tg)) return false;
  const shown = urls.slice(0, 4);
  const kb = shown.map((u, i) => ({ text: shown.length > 1 ? `🎨 Арт ${i + 1} | Art ${i + 1}` : '🎨 Открыть пост | Open post', url: u }));
  const r = await send(chat, artAnnounceHtml(urls.length), { reply_markup: { inline_keyboard: kb.map(b => [b]) } });
  if (!r?.ok) logError('art-announce', String(r?.description || 'send failed'));
  return !!r?.ok;
}
export function queueArtAnnounce(url: string) {
  if (!announceOn() || !/^https:\/\/t\.me\/\S+$/.test(url)) return;
  pendingArts.push(url);
  if (artTimer) clearTimeout(artTimer);
  artTimer = setTimeout(() => { flushArtAnnounce().catch(e => logError('art-announce', e)); }, announceDelayMs());
  artTimer.unref?.();
}
export const _pendingArts = () => pendingArts.slice();
export const _resetArts = () => { pendingArts.length = 0; if (artTimer) clearTimeout(artTimer); artTimer = null; };
onArtPublished(async info => { if (info.kind === 'art') queueArtAnnounce(info.url); });

// ================= 6. FAQ =================
export type Faq = { id: number; triggers: string[]; answer: string };
export const faqList = (): Faq[] => (db.prepare('SELECT id, triggers, answer FROM chat_faq ORDER BY id').all() as any[]).map(r => ({ id: Number(r.id), triggers: String(r.triggers).split(',').filter(Boolean), answer: String(r.answer) }));
const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е');
export function faqMatch(text: string, list: Faq[] = faqList()): Faq | null {
  const t = norm(text);
  if (!t || t.length > 600 || t.startsWith('/')) return null;
  for (const f of list) {
    for (const k of f.triggers) {
      const re = new RegExp(`(^|[^\\p{L}\\p{N}])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}`, 'u'); // word start, any ending
      if (re.test(t)) return f;
    }
  }
  return null;
}
export function faqAdd(spec: string): { ok: boolean; text: string } {
  const i = spec.indexOf('|');
  if (i < 1) return { ok: false, text: 'Формат / Format: <code>/faq add слово1, word2 | ответ / answer</code>' };
  const triggers = [...new Set(spec.slice(0, i).split(',').map(s => norm(s.trim())).filter(Boolean))];
  const answer = spec.slice(i + 1).trim();
  if (!triggers.length || triggers.some(k => k.length < 3 || k.length > 40)) return { ok: false, text: 'Каждое ключевое слово: 3–40 символов / Each keyword: 3–40 characters' };
  if (!answer || answer.length > 1000) return { ok: false, text: 'Ответ: 1–1000 символов / Answer: 1–1000 characters' };
  if (faqList().length >= 50) return { ok: false, text: 'Максимум 50 записей / Max 50 entries' };
  const id = Number(db.prepare('INSERT INTO chat_faq (triggers, answer, created_at) VALUES (?, ?, ?)').run(triggers.join(','), answer, Date.now()).lastInsertRowid);
  return { ok: true, text: `✅ Добавлено / Added #${id}: ${h(triggers.join(', '))}` };
}
export function faqRemove(id: number): string {
  const r = db.prepare('DELETE FROM chat_faq WHERE id = ?').run(id);
  return Number(r.changes) ? `🗑 Удалено / Removed #${id}` : 'Нет такой записи / No such entry';
}
function faqCommand(args: string): string {
  const a = args.trim();
  const add = /^add\s+(.+)$/is.exec(a);
  if (add) return faqAdd(add[1]).text;
  const rm = /^(?:remove|del)\s+#?(\d+)$/i.exec(a);
  if (rm) return faqRemove(Number(rm[1]));
  const l = faqList();
  const head = `❓ <b>FAQ</b> (${faqOn() ? 'включён / on' : 'выключен / off'})\n`;
  return l.length ? head + l.map(f => `#${f.id} <b>${h(f.triggers.join(', '))}</b> → ${h(f.answer.length > 80 ? f.answer.slice(0, 80) + '…' : f.answer)}`).join('\n') + '\n\n<code>/faq add слово1, word2 | ответ</code> · <code>/faq remove N</code>'
    : head + 'Пусто / Empty.\n<code>/faq add слово1, word2 | ответ / answer</code>';
}
const faqChatLast = new Map<number, number>(); const faqEntryLast = new Map<string, number>();
export const FAQ_CHAT_GAP_MS = 30_000, FAQ_ENTRY_GAP_MS = 600_000;
export const _resetFaqLimits = () => { faqChatLast.clear(); faqEntryLast.clear(); topLast.clear(); };
async function faqReply(m: any, now: number) {
  const text = String(m.text || '');
  if (!text || m.from?.is_bot || isTelegramOwner(m.from?.id)) return;
  const f = faqMatch(text);
  if (!f) return;
  const key = `${m.chat.id}:${f.id}`;
  if (now - (faqChatLast.get(m.chat.id) || 0) < FAQ_CHAT_GAP_MS || now - (faqEntryLast.get(key) || 0) < FAQ_ENTRY_GAP_MS) return;
  faqChatLast.set(m.chat.id, now); faqEntryLast.set(key, now);
  if (faqEntryLast.size > 500) faqEntryLast.clear();
  await send(m.chat.id, h(f.answer), { reply_to_message_id: m.message_id, allow_sending_without_reply: true });
}

// ================= commands + entry points =================
const topLast = new Map<number, number>();
export const OWNER_EXTRAS_COMMANDS = ['/rules', '/question', '/faq', '/chattop'];
const parseCmd = (text: string) => {
  const m = /^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(String(text || '').trim());
  return m ? { cmd: '/' + m[1].toLowerCase(), args: m[2] || '' } : null;
};
/** Owner by numeric id, or an anonymous admin / "as the channel" post (only admins can send those). */
export function canRunOwnerExtras(m: any, general: number, channelId: number | null): boolean {
  if (isTelegramOwner(m?.from?.id)) return true;
  const sid = Number(m?.sender_chat?.id);
  if (!sid) return false;
  return sid === general || (channelId != null && sid === channelId);
}
/** Command from the text; the bot_command entity is not required (unregistered group commands sometimes arrive without it). */
export function commandOf(m: any): { cmd: string; args: string } | null {
  return parseCmd(String(m?.text || ''));
}

/** Owner commands in a private chat (and in groups). Returns HTML or null when the command is not ours. */
export async function ownerExtrasCommand(text: string, channel: { id: number; username?: string | null } | null, now = Date.now()): Promise<string | null> {
  const c = parseCmd(text);
  if (!c) return null;
  if (c.cmd === '/rules') return rulesOn() ? await rulesCommand(c.args, channel) : 'CHAT_RULES выключен / is off';
  if (c.cmd === '/question') { if (!dailyOn()) return 'DAILY_QUESTION выключен / is off'; return (await postQuestion(now)).text; }
  if (c.cmd === '/faq') return faqCommand(c.args);
  if (c.cmd === '/chattop') {
    if (!activityOn()) return 'CHAT_ACTIVITY выключен / is off';
    const scope = /^all/i.test(c.args.trim()) ? 'all' : 'week';
    const parts = questionChats().map(ch => `${ch.en ? '🇬🇧 <b>Английский чат / English chat</b>' : '🇷🇺 <b>Русский чат / Russian chat</b>'}\n${topHtml(ch.id, scope, now)}`);
    return parts.length ? parts.join('\n\n') : 'Общий чат не определён / General chat is not known yet';
  }
  return null;
}

// ================= anti-raid =================
async function adminSay(html: string) {
  const adm = adminChatId();
  if (adm) await send(adm, html).catch(() => {});
}
export async function raidJoin(uid: string, now: number) {
  if (noteJoin('tg', uid, now) === 'start') { console.log('[antiraid] tg raid mode on'); await adminSay(raidStartHtml('tg')); }
}
/** During a raid, links from people who joined during it are deleted silently (logged). */
async function raidLinkCheck(m: any, general: number, now: number): Promise<boolean> {
  const from = m.from;
  if (!from?.id || from.is_bot || m.sender_chat || isTelegramOwner(from.id)) return false;
  if (!raidActive('tg', now) || !isRaider('tg', String(from.id), now) || !tgHasLink(m)) return false;
  await api('deleteMessage', { chat_id: general, message_id: m.message_id }).catch(() => {});
  logMod({ platform: 'tg', chatId: general, userId: from.id, name: nameOf(from), action: 'delete', reason: 'анти-рейд: ссылка от новичка / anti-raid: link from a newcomer', ts: now });
  return true;
}
export async function raidTick(now = Date.now()) {
  for (const p of raidEnded(now)) await adminSay(raidEndHtml(p));
}

/** A message of the general chat that the guard did not remove. Returns true when it was a command we answered. */
export async function extrasMessage(m: any, channel: { id: number; username?: string | null } | null, now = Date.now()): Promise<boolean> {
  const general = generalChatId();
  const chatId = Number(m?.chat?.id);
  if (isEnglishChat(chatId)) {
    try {
      if (Array.isArray(m.new_chat_members)) {
        for (const u of m.new_chat_members) { if (!u?.is_bot && u?.id) { recordEvent('join', now, Number(u.id)); await raidJoin(String(u.id), now); } if (await antispamJoin(chatId, u, now)) continue; await captchaOnJoin(chatId, u, now); }
        return false;
      }
      if (m.left_chat_member?.id) { captchaForget(chatId, Number(m.left_chat_member.id)); return false; }
      // /chattop here shows this chat's own top, English first
      const c = commandOf(m);
      if (c && !m.is_automatic_forward && c.cmd === '/chattop' && activityOn()) {
        if (!canRunOwnerExtras(m, chatId, channel?.id ?? null) && now - (topLast.get(chatId) || 0) < 60_000) return true;
        topLast.set(chatId, now);
        await send(chatId, topHtml(chatId, /^all/i.test(c.args.trim()) ? 'all' : 'week', now), { reply_to_message_id: m.message_id, allow_sending_without_reply: true });
        return true;
      }
      const from = m.from;
      if (!from || from.is_bot || m.sender_chat || m.is_automatic_forward) return false;
      countMessage(m, now); // activity of the English chat, counted under its own chat_id
    } catch (e) { logError('community-extras', e); }
    return false;
  }
  if (!general || chatId !== general) return false;
  try {
    if (Array.isArray(m.new_chat_members)) {
      for (const u of m.new_chat_members) { if (!u?.is_bot && u?.id) { recordEvent('join', now, Number(u.id)); await raidJoin(String(u.id), now); } if (await antispamJoin(general, u, now)) continue; await captchaOnJoin(general, u, now); }
      return false;
    }
    if (m.left_chat_member?.id) captchaForget(general, Number(m.left_chat_member.id));
    const c = commandOf(m);
    if (c && !m.is_automatic_forward) {
      if (c.cmd === '/chattop' && activityOn()) {
        if (!canRunOwnerExtras(m, general, channel?.id ?? null) && now - (topLast.get(general) || 0) < 60_000) return true;
        topLast.set(general, now);
        await send(general, topHtml(general, /^all/i.test(c.args.trim()) ? 'all' : 'week', now), { reply_to_message_id: m.message_id, allow_sending_without_reply: true });
        return true;
      }
      if (['/rules', '/question', '/faq'].includes(c.cmd)) {
        if (!canRunOwnerExtras(m, general, channel?.id ?? null)) return true; // known command, not for this user: stay quiet
        const out = await ownerExtrasCommand(m.text, channel, now);
        if (out) await send(general, out, { reply_to_message_id: m.message_id, allow_sending_without_reply: true });
        return true;
      }
    }
    if (c && await moreGroupCommand(m, general, now)) return true;
    if (await raidLinkCheck(m, general, now)) return true;
    if (await badwordCheck(m, general, now)) return true;
    if (await stopwordCheck(m, general, now)) return true;
    if (await antispamCheck(m, general, now)) return true;
    const from = m.from;
    if (!from || from.is_bot || m.sender_chat || m.is_automatic_forward) return false;
    if (countMessage(m, now)) await rankAfterCount(m, now);
    if (faqOn()) await faqReply(m, now);
  } catch (e) { logError('community-extras', e); }
  return false;
}

/** chat_member update: join -> captcha; leave -> forget. */
export async function extrasChatMember(cm: any, now = Date.now()): Promise<void> {
  const chatId = Number(cm?.chat?.id);
  if (!isCommunityChat(chatId)) return;
  const nm = cm.new_chat_member || {}, om = cm.old_chat_member || {};
  const user = nm.user || om.user;
  if (!user?.id) return;
  const IN = ['member', 'restricted', 'administrator', 'creator'];
  try {
    if (!IN.includes(om.status) && nm.status === 'member') { if (!user.is_bot) { recordEvent('join', now, Number(user.id)); await raidJoin(String(user.id), now); } if (await antispamJoin(chatId, user, now)) return; await captchaOnJoin(chatId, user, now); }
    if (['left', 'kicked'].includes(nm.status)) captchaForget(chatId, Number(user.id));
  } catch (e) { logError('captcha', e); }
}

export async function extrasCallback(q: any): Promise<boolean> {
  if (!/^cap:/.test(String(q?.data || ''))) return false;
  try { return await captchaCallback(q); } catch (e) { logError('captcha', e); return true; }
}

// ================= scheduler =================
let timer: ReturnType<typeof setInterval> | null = null;
let busy = false;
export async function extrasTick(now = Date.now()) {
  if (busy || shutdownStarted()) return;
  busy = true;
  try {
    if (captchaOn() || db.prepare('SELECT 1 FROM chat_captcha LIMIT 1').get()) await captchaSweep(now);
    await dailyTick(now);
    await weeklyTick(now);
    await moreTick(now);
    await raidTick(now);
  } catch (e) { logError('community-extras', e); } finally { busy = false; }
}
export function stopExtras() { if (timer) clearInterval(timer); timer = null; }
export function startExtras() {
  if (timer || !TOKEN) return;
  const on = { captcha: captchaOn(), rules: rulesOn(), daily: dailyOn(), activity: activityOn(), artAnnounce: announceOn(), faq: faqOn(), badwords: badwordsOn() };
  console.log('[extras] ' + Object.entries(on).map(([k, v]) => `${k}=${v ? 'on' : 'off'}`).join(' ') + (badwordsOn() ? ` badword-roots=${SEED_COUNT}` : '') + ` daily=${String(dailyConfig().hour).padStart(2, '0')}:${String(dailyConfig().minute).padStart(2, '0')} Asia/Yekaterinburg`);
  timer = setInterval(() => { extrasTick().catch(() => {}); }, 20_000);
  timer.unref?.();
}
onShutdown(stopExtras, 'community-extras');

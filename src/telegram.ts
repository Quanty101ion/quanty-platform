import { createHmac, createPublicKey, timingSafeEqual, verify } from 'node:crypto';
import { pollResults, castVote } from './db.ts';
import { pollHtml, statusHtml, tasksHtml, OPT_ICONS, h } from './format.ts';
import { isTelegramOwner, ownerTelegramId } from './auth.ts';
import { TOKEN, tg } from './tgapi.ts';
export { tg };
import { checkBot, duplicateUpdate } from './ratelimit.ts';
import { logError } from './net.ts';
import { handleChannelUpdate, scheduleChannelRefresh } from './channel.ts';
import { generalChatId, adminChatId } from './community-chats.ts';
import { weekTopPreviewHtml } from './weektop.ts';
import { profileText, weeklyTop, allTimeTop, createLinkCode, setXpOptOut, isXpOptedOut } from './community.ts';
import { statsHtml, subscribe, unsubscribe, isSubscribed, addIdea, decideIdea, getIdea, ideaOwnerHtml, IDEA } from './features.ts';
import { orderOwnerHtml, ordersListHtml, orderUserHtml, setOrderStatus, ordersAccepting, setOrdersAccepting, ORDERS_CLOSED_TEXT, type ArtOrder, type OrderAction } from './orders.ts';
import { applyTelegramPoll, type CloseEffect } from './votes.ts';
import { BOT_NAME, BOT_USERNAME, DESCRIPTION_RU, DESCRIPTION_DEFAULT, SHORT_RU, SHORT_DEFAULT, EFFECT_CONFETTI } from './brand.ts';
import { reportError, metrics } from './monitor.ts';
import { dbHealthy } from './db.ts';
import { helpHtml, pingHtml, didYouMean } from './botcmds.ts';
import { newYearHtml, fortuneHtml } from './newyear.ts';
import { moderationGate, isBlockedTelegram } from './moderation.ts';
import { callApi } from './channel.ts';
import { siteUrl } from './site.ts';
import { startScreen, startMarkup, setSiteLink, setVoteRows, setHelpFn, isMenuCallback, menuCallback, menuInput, stripCustomEmoji, hasCustomEmoji } from './menu.ts';
import { pick, startIntro, startIntroEn, startSubscribeNote, smallTalk, unknownCommandIntro, ownerName, IDEA_THANKS, IDEA_THANKS_OWNER, VOTE_THANKS, VOTE_THANKS_OWNER } from './persona.ts';

/** Bot id is public (the part of the token before ':'). Enough for Ed25519 initData checks and webhook replies. */
const BOT_ID = process.env.TELEGRAM_BOT_ID || TOKEN.split(':')[0] || '';
/** full: token available (HMAC + direct API calls); reply-only: answers via webhook response, Ed25519 initData. */
export const tgMode = TOKEN ? 'full' : BOT_ID ? 'webhook-reply' : 'off';
export const tgEnabled = tgMode !== 'off';
const TG_PUBKEY_HEX = process.env.TELEGRAM_PUBKEY_HEX || (process.env.TELEGRAM_TEST_ENV ? '40055058a4ee38156a06562e52eece92a771bcd8346a8c4615cb7376eddf72ec' : 'e7bf03a2fa4602af4580703d88dda5bb59f32ed8b02a56c187fe7d34caed242d');
const TG_PUBKEY = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(TG_PUBKEY_HEX, 'hex')]), format: 'der', type: 'spki' });

/**
 * Validate Telegram WebApp initData.
 * With the bot token: HMAC-SHA256 (key = HMAC("WebAppData", bot_token)) over the data-check-string.
 * Without it: Ed25519 `signature` with Telegram's public key over "<bot_id>:WebAppData\n" + data-check-string.
 */
function safeHmacEqual(calc: string, hash: string): boolean {
  const a = Buffer.from(calc), b = Buffer.from(hash);
  if (a.length !== b.length) return false;
  try { return timingSafeEqual(a, b); } catch { return false; }
}

export function warnMissingBotToken() {
  if (!process.env.TELEGRAM_BOT_TOKEN) console.warn('[tg] TELEGRAM_BOT_TOKEN is empty: direct Bot API calls and HMAC initData are off');
}

export type WebAppUser = { id: number; name: string; photoUrl?: string };

/** Telegram userpic only. Anything else (http, data, credentials) is dropped. */
function webAppPhoto(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 500) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password) return undefined;
    return url.href;
  } catch { return undefined; }
}

export function verifyInitData(initData: string, maxAgeSec = 86400): WebAppUser | null {
  try {
    if (!initData || initData.length > 16_384 || !BOT_ID) return null;
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    const signature = params.get('signature');
    let valid = false;
    if (TOKEN && hash) {
      const p2 = new URLSearchParams(params); p2.delete('hash');
      const dc = [...p2.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
      const secret = createHmac('sha256', 'WebAppData').update(TOKEN).digest();
      const calc = createHmac('sha256', secret).update(dc).digest('hex');
      valid = safeHmacEqual(calc, hash);
    }
    if (!valid && signature) {
      const p2 = new URLSearchParams(params); p2.delete('hash'); p2.delete('signature');
      const dc = `${BOT_ID}:WebAppData\n` + [...p2.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
      try { valid = verify(null, Buffer.from(dc), TG_PUBKEY, Buffer.from(signature, 'base64url')); } catch { valid = false; }
    }
    if (!valid) return null;
    const authDate = Number(params.get('auth_date') || 0);
    const now = Date.now() / 1000;
    if (!Number.isFinite(authDate) || authDate <= 0 || authDate > now + 30 || now - authDate > maxAgeSec) return null;
    const u = JSON.parse(params.get('user') || 'null');
    const id = typeof u?.id === 'number' ? u.id : typeof u?.id === 'string' && /^\d+$/.test(u.id) ? Number(u.id) : NaN;
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    const name = [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || String(id);
    const photoUrl = webAppPhoto(u.photo_url);
    return photoUrl ? { id, name: String(name).slice(0, 120), photoUrl } : { id, name: String(name).slice(0, 120) };
  } catch { return null; }
}

function voteKeyboard(myVote: number | null = null) {
  const { options, total } = pollResults();
  return { inline_keyboard: options.map((o, i) => {
    const pct = total ? Math.round((o.votes / total) * 100) : 0;
    const mine = myVote === o.id;
    return [{ text: `${mine ? '✅' : OPT_ICONS[i % OPT_ICONS.length]} ${o.title} · ${pct}% (${o.votes})`, callback_data: `vote:${o.id}`, ...(mine ? { style: 'success' } : {}) }];
  }) };
}
const miniAppButton = (publicUrl: string, text = '🚀 Открыть Mini App') => [{ text, web_app: { url: `${publicUrl}/app` }, style: 'primary' }];
/** Website address for buttons: SITE_URL, else <public url>/portfolio. */
export const siteLink = (publicUrl: string) => siteUrl({ ...process.env, PUBLIC_URL: process.env.PUBLIC_URL || publicUrl });
const siteButton = (publicUrl: string) => [{ text: '🌐 Сайт / Website', url: siteLink(publicUrl) }];
setSiteLink(siteLink);
setVoteRows(() => voteKeyboard(null).inline_keyboard.map(r => r.map(b => ({ ...b, style: b.style as 'success' | undefined, callback_data: b.callback_data.replace(/^vote:/, 'mv:') }))));
setHelpFn(owner => helpHtml(PUBLIC_COMMANDS, owner, OWNER_COMMANDS));

type Call = { method: string; optional?: boolean } & Record<string, unknown>;

/** Build the bot's answers for an update. The first call can be returned in the webhook HTTP response. */
export const PUBLIC_COMMANDS = [
  { command: 'start', description: 'Открыть Mini App' },
  { command: 'vote', description: 'Голосовать за следующий арт' },
  { command: 'site', description: 'Сайт с артами / Website' },
  { command: 'idea', description: 'Предложить идею арта' },
  { command: 'subscribe', description: 'Уведомлять о новых артах' },
  { command: 'unsubscribe', description: 'Отключить уведомления' },
  { command: 'profile', description: 'Мой уровень, XP и достижения' },
  { command: 'top', description: 'Топ недели (/top all — за всё время)' },
  { command: 'link', description: 'Связать с Discord' },
  { command: 'xp', description: 'Участвовать в XP: /xp on | /xp off' },
  { command: 'birthday', description: 'День рождения: /birthday 25.12 | /birthday off' },
  { command: 'suggest', description: 'Предложить арт админам (потом пришли картинку)' },
  { command: 'chatrank', description: 'Мой ранг активности в общем чате' },
  { command: 'newyear', description: 'Сколько осталось до Нового года' },
  { command: 'fortune', description: 'Предсказание лиса на сегодня' },
  { command: 'help', description: 'Что умеет бот' },
];
export const ALLOWED_UPDATES = ['message', 'callback_query', 'channel_post', 'my_chat_member', 'chat_member', 'message_reaction', 'message_reaction_count', 'poll'];
export const OWNER_COMMANDS = [
  ...PUBLIC_COMMANDS,
  { command: 'status', description: 'Статус ПК' },
  { command: 'tasks', description: 'Список задач' },
  { command: 'orders', description: 'Заказы арта' },
  { command: 'stats', description: 'Статистика голосов за неделю' },
  { command: 'channel', description: 'Канал: статус подключения' },
  { command: 'postvote', description: 'Опубликовать голосование в канале' },
  { command: 'pin', description: 'Закрепить пост «Открыть Quanty»' },
  { command: 'queue', description: 'Очередь публикаций в канал' },
  { command: 'cancel', description: 'Отменить пост из очереди: /cancel номер' },
  { command: 'linkchannel', description: 'Привязать канал: /linkchannel @username' },
  { command: 'crop', description: 'Кропы арта 4:5 и 1:1: /crop номер [fit]' },
  { command: 'adminchat', description: 'Админский чат: статус или /adminchat внутри группы' },
  { command: 'groupsetup', description: 'Права участников общего чата' },
  { command: 'chats', description: 'Какие группы видел бот' },
  { command: 'digest', description: 'Сводка недели владельцу прямо сейчас' },
  { command: 'weektop', description: 'Топ артов недели: предпросмотр, /weektop now — опубликовать' },
  { command: 'rules', description: 'Опубликовать и закрепить правила в общем чате' },
  { command: 'question', description: 'Вопрос дня в общий чат прямо сейчас' },
  { command: 'faq', description: 'FAQ: /faq list | add слово | ответ | remove N' },
  { command: 'stopword', description: 'Стоп-слова чата: /stopword list | add слово | remove N' },
  { command: 'badword', description: 'Строгий список (мат, 18+): /badword list | add корень | remove N' },
  { command: 'mod', description: 'Настройки модерации: /mod | /mod set ключ значение' },
  { command: 'modlog', description: 'Журнал модерации: /modlog [N]' },
  { command: 'chattop', description: 'Топ активности чата: /chattop all — за всё время' },
  { command: 'ban', description: 'Бан: ответом или /ban ID|@ник [1d] [причина]' },
  { command: 'unban', description: 'Снять бан: /unban ID|@ник' },
  { command: 'mute', description: 'Мут: ответом или /mute ID|@ник [30m] [причина]' },
  { command: 'unmute', description: 'Снять мут' },
  { command: 'kick', description: 'Выкинуть из группы (сможет вернуться)' },
  { command: 'bans', description: 'Список банов и мутов' },
  { command: 'whois', description: 'Кто это: ID, ник, статус' },
  { command: 'ping', description: 'Состояние сервера: аптайм, база, бэкап' },
];
const cmdList = (list: readonly { command: string }[], max = 14) => list.slice(0, max).map(c => `/${c.command}`).join(', ');
export const UNKNOWN_PUBLIC = `Не знаю такую команду. Есть: ${cmdList(PUBLIC_COMMANDS)} и другие, полный список: /help`;
const UNKNOWN_OWNER = `Не знаю такую команду. Есть: ${cmdList(PUBLIC_COMMANDS, 8)}, /status, /tasks, /orders, /stats, /channel, /postvote, /pin, /queue, /cancel, /weektop, /ban, /unban, /mute, /unmute, /kick, /bans, /whois, /id, /ping; полный список: /help`;
const PUBLIC_NAMES = new Set(PUBLIC_COMMANDS.map(c => c.command));
const OWNER_ONLY_NAMES = new Set(OWNER_COMMANDS.map(c => c.command).filter(n => !PUBLIC_NAMES.has(n)));
/** Typo hint. Strangers only get hints from the public menu, and an owner command typed by a stranger gets none (it must look unknown). */
function typoHint(cmd: string, owner: boolean): string {
  const name = cmd.replace(/^\//, '');
  if (!owner && OWNER_ONLY_NAMES.has(name)) return '';
  return didYouMean(cmd, owner ? OWNER_COMMANDS.map(c => c.command) : [...PUBLIC_NAMES]);
}
function pingInfo() {
  const m = metrics();
  const last = m.backup.last ? Date.parse(m.backup.last.createdAt) : NaN;
  return {
    uptimeSec: m.uptimeSec, commit: String(process.env.RAILWAY_GIT_COMMIT_SHA || process.env.DEPLOY_REV || '').slice(0, 7), db: dbHealthy(),
    telegram: m.telegram.mode, discord: m.discord.state, backupAgeH: Number.isFinite(last) ? Math.max(0, Math.round((Date.now() - last) / 3_600_000)) : null,
  };
}

const IDEA_PROMPT = '💡 Напиши идею арта';
/** Owner: intake switch under the /orders list. */
const ordersIntakeKeyboard = () => {
  const open = ordersAccepting();
  return { inline_keyboard: [[{ text: open ? 'Приём заказов: открыт ✅ — закрыть' : 'Приём заказов: закрыт ⛔ — открыть', callback_data: open ? 'ordersintake:close' : 'ordersintake:open', style: open ? 'success' : 'danger' }]] };
};
const ordersIntakeLine = () => ordersAccepting()
  ? '✅ <b>Приём заказов: открыт</b>\n<i>Orders intake: open</i>'
  : '⛔ <b>Приём заказов: закрыт</b> — новые заказы не принимаются\n<i>Orders intake: closed</i>';
const ordersAdminHtml = () => ordersIntakeLine() + '\n\n' + ordersListHtml();
/** Customer asks to order art in the bot chat. */
const ORDER_WORDS = /^(?:(?:я\s+)?(?:хочу\s+|можно\s+|хотел(?:а)?\s+бы\s+)?(?:сделать\s+|оформить\s+)?заказ(?:ать)?(?:\s+(?:арт|арта|рисунок|комиссию))?|order(?:\s+(?:an\s+)?art)?|commission)\s*[!.?]*$/i;

const ideaOwnerKeyboard = (id: number) => ({ inline_keyboard: [[{ text: '✅ В голосование', callback_data: `idea:${id}:ok`, style: 'success' }, { text: '🗑 Отклонить', callback_data: `idea:${id}:no`, style: 'danger' }]] });
/** Message to the owner about a new idea (also used by the Mini App and Discord paths). */
export function ideaOwnerCall(idea: any): Call | null {
  const owner = ownerTelegramId();
  return owner ? { method: 'sendMessage', chat_id: owner, text: ideaOwnerHtml(idea), parse_mode: 'HTML', reply_markup: ideaOwnerKeyboard(idea.id) } : null;
}
export async function notifyOwnerIdea(idea: any) {
  const c = ideaOwnerCall(idea);
  if (c && TOKEN) { const { method, ...body } = c; await tg(method, body); }
}
const orderKeyboard = (o: ArtOrder) => {
  if (o.status === 'accepted') return { inline_keyboard: [[{ text: 'Отклонить', callback_data: `order:${o.id}:reject`, style: 'danger' }, { text: 'Готово', callback_data: `order:${o.id}:done` }]] };
  if (o.status !== 'new') return { inline_keyboard: [] as { text: string; callback_data: string }[] };
  return { inline_keyboard: [[
    { text: 'Принять', callback_data: `order:${o.id}:accept`, style: 'success' },
    { text: 'Отклонить', callback_data: `order:${o.id}:reject`, style: 'danger' },
    { text: 'Готово', callback_data: `order:${o.id}:done` },
  ]] };
};
/** Message to the owner about a new art order (Mini App). */
export function orderOwnerCall(order: ArtOrder): Call | null {
  const owner = ownerTelegramId();
  return owner ? { method: 'sendMessage', chat_id: owner, text: orderOwnerHtml(order), parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: orderKeyboard(order) } : null;
}
export async function notifyOwnerOrder(order: ArtOrder) {
  const c = orderOwnerCall(order);
  if (c && TOKEN) { const { method, ...body } = c; await tg(method, body); }
}
/** Note for the customer when the owner changes the status. optional: the chat may be unreachable. */
export function orderUserCall(order: ArtOrder): Call | null {
  if (!order.user_id) return null;
  return { method: 'sendMessage', chat_id: order.user_id, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, optional: true, text: orderUserHtml(order) };
}
/** Owner decision. Returns null when the order is missing or the action does not apply. */
export function resolveOrder(id: number, action: OrderAction): { order: ArtOrder; notify: Call | null } | null {
  const order = setOrderStatus(id, action);
  if (!order) return null;
  return { order, notify: orderUserCall(order) };
}
/** Owner decision on an idea: creates the poll option when accepted, refreshes channel posts, builds a note for the author. */
export function resolveIdea(id: number, accept: boolean): { idea: any; optionId: number | null; notify: Call | null } | null {
  const r = decideIdea(id, accept);
  if (!r) return null;
  if (accept) scheduleChannelRefresh();
  const authorId = r.idea.source === 'tg' ? Number(String(r.idea.user_key).replace('tg:', '')) : 0;
  const notify: Call | null = authorId ? { method: 'sendMessage', chat_id: authorId, parse_mode: 'HTML', optional: true,
    text: accept ? `✅ Твою идею «${h(r.idea.text)}» добавили в голосование! Заходи голосовать 💜` : `🙏 Спасибо за идею «${h(r.idea.text)}» — в этот раз не взяли, но присылай ещё!` } : null;
  return { ...r, notify };
}

export function buildReplies(u: any, publicUrl: string): Call[] {
  if (u.message?.text) {
    const chat_id = u.message.chat.id;
    const message_id = u.message.message_id;
    const isPrivate = u.message.chat.type === 'private';
    const fromId = u.message.from?.id ?? chat_id;
    const owner = isTelegramOwner(fromId);
    const parts = u.message.text.trim().split(/\s+/);
    const cmd = parts[0].split('@')[0].toLowerCase();
    const payload = (parts[1] || '').toLowerCase();
    console.log(`[tg] command ${cmd}${payload ? ' ' + payload : ''} from user ${fromId} chat ${chat_id}${owner ? ' (owner)' : ''}`);
    const html = (text: string, reply_markup?: unknown): Call => ({ method: 'sendMessage', chat_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...(reply_markup ? { reply_markup } : {}) });
    const typing = (action = 'typing'): Call => ({ method: 'sendChatAction', chat_id, action, optional: true });
    const react = (emoji: string): Call => ({ method: 'setMessageReaction', chat_id, message_id, reaction: [{ type: 'emoji', emoji }], optional: true });
    const voteReply = (): Call[] => [typing(), html(pollHtml() + '\n\n👇 <b>Нажми на вариант</b>', voteKeyboard(null))];

    const ideaFrom = (text: string): Call[] => {
      const r = addIdea('tg', `tg:${fromId}`, [u.message.from?.first_name, u.message.from?.last_name].filter(Boolean).join(' ') || u.message.from?.username || String(fromId), text);
      if (!r.ok) return [html(`⚠️ ${h(r.error)}`)];
      const note = ideaOwnerCall(getIdea(r.id));
      return [html(pick(owner ? IDEA_THANKS_OWNER : IDEA_THANKS)), ...(note ? [note] : [])];
    };
    if (!u.message.text.startsWith('/') && u.message.reply_to_message?.text?.startsWith(IDEA_PROMPT)) return ideaFrom(u.message.text);
    if (cmd === '/idea') {
      const rest = u.message.text.trim().replace(/^\S+\s*/, '');
      if (rest) return ideaFrom(rest);
      return [{ method: 'sendMessage', chat_id, text: `${IDEA_PROMPT} — ответом на это сообщение (до ${IDEA.max} символов).`, reply_markup: { force_reply: true, input_field_placeholder: 'Например: Кванти в космосе' } }];
    }
    if (cmd === '/subscribe' || cmd === '/unsubscribe') {
      if (!isPrivate) return [html('Напиши мне в личку — там и подпишу 💜')];
      if (cmd === '/subscribe') {
        const from = u.message.from;
        const fresh = subscribe(fromId, { username: from?.username, name: [from?.first_name, from?.last_name].filter(Boolean).join(' '), source: 'subscribe' });
        return [html(fresh ? '🔔 <b>Готово!</b> Напишу, когда выйдет новый арт или откроется новое голосование.\nОтключить: /unsubscribe\n🔔 <b>Done!</b> I\'ll message you about new arts and votes. Turn off: /unsubscribe' : '🔔 Ты уже подписан. Отключить: /unsubscribe\n🔔 You\'re already subscribed. Turn off: /unsubscribe')];
      }
      const was = unsubscribe(fromId); return [html(was ? '🔕 Уведомления отключены. Вернуть: /subscribe\n🔕 Notifications off. Turn back on: /subscribe' : '🔕 Ты и не был подписан. Включить: /subscribe\n🔕 You were not subscribed. Turn on: /subscribe')];
    }
    if (cmd === '/stats') return owner ? [typing(), html(statsHtml())] : [html(`🤔 ${UNKNOWN_PUBLIC}`)];
    if (cmd === '/start') {
      if (isPrivate) {
        const from = u.message.from;
        const source = payload === 'channel' ? 'channel' : payload === 'vote' ? 'vote' : 'start';
        subscribe(fromId, { username: from?.username, name: [from?.first_name, from?.last_name].filter(Boolean).join(' '), source });
      }
      if (payload === 'vote') return voteReply();
      if (isPrivate) {
        // Main menu (Bot API 9.4 style): admin menu for the owner, user menu for everyone else. Chosen by numeric id.
        const screen = startScreen(fromId, u.message.from?.first_name, owner, publicUrl, payload);
        return [typing(), {
          method: 'sendMessage', chat_id, text: screen.text, parse_mode: 'HTML', link_preview_options: { is_disabled: true },
          message_effect_id: EFFECT_CONFETTI, reply_markup: startMarkup(screen),
        }, react('❤')];
      }
      const caption =
        `${startIntro(u.message.from?.first_name, owner)}\n\n` +
        (owner
          ? `Здесь можно голосовать за арты, смотреть статус ПК и задачи.\n\n<blockquote expandable>🗳 /vote — голосуем за следующий арт\n🖥️ /status — статус ПК\n📋 /tasks — задачи\n🎨 /orders — заказы арта\n📊 /stats — голоса за неделю\n💡 /idea, 🔔 /subscribe\n📣 /channel, /postvote, /pin — канал\n🗓 фото с подписью → публикация по расписанию, /queue — очередь\n🏆 /weektop — топ артов за неделю\n🔨 /ban, /mute, /kick, /bans, /whois — порядок в чатах\n📱 Всё это есть и в Mini App</blockquote>`
          : `Здесь можно выбрать, какой арт Кванти будет следующим.\n\n<blockquote expandable>🗳 /vote — проголосовать\n💡 /idea — предложить идею арта\n🎨 Заказать арт — в Mini App\n🔔 /subscribe — уведомления о новых артах\n📱 Mini App — результаты и голосование в один тап</blockquote>`) +
        `\n<tg-spoiler>Подсказка: в Mini App всё выглядит ещё красивее 💜</tg-spoiler>`;
      return [typing('upload_photo'), {
        method: 'sendPhoto', chat_id, photo: `${publicUrl}/static/quanty-bot.png`, caption, parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [miniAppButton(publicUrl), [{ text: '🗳 Голосовать', callback_data: 'open:vote', style: 'success' }], siteButton(publicUrl)] },
      }, react('❤')];
    }
    if (cmd === '/site') return [html('🌐 <b>Сайт Кванти</b> — арты по темам, «Обо мне» и все ссылки.\n<i>Quanty’s website — art by theme, About and all links.</i>', { inline_keyboard: [siteButton(publicUrl)] })];
    if (cmd === '/vote') return voteReply();
    if (cmd === '/status') return owner ? [typing(), html(statusHtml(), { inline_keyboard: [[{ text: '🔄 Обновить', callback_data: 'refresh:status' }]] })] : [html(`🤔 ${UNKNOWN_PUBLIC}`)];
    if (cmd === '/tasks') return owner ? [typing(), html(tasksHtml(), { inline_keyboard: [[{ text: '🔄 Обновить', callback_data: 'refresh:tasks' }]] })] : [html(`🤔 ${UNKNOWN_PUBLIC}`)];
    if (cmd === '/orders') return owner ? [typing(), html(ordersAdminHtml(), ordersIntakeKeyboard())] : [html('🤔 ' + UNKNOWN_PUBLIC)];
    if (cmd === '/order' || cmd === '/zakaz') {
      if (!ordersAccepting()) return [html(ORDERS_CLOSED_TEXT)];
      return [html('🎨 Заказать арт можно в Mini App.\n<i>You can order art in the Mini App.</i>', { inline_keyboard: [miniAppButton(publicUrl, '🎨 Заказать арт')] })];
    }
    if (cmd === '/profile' || cmd === '/rank' || cmd === '/me') {
      const who = h([u.message.from?.first_name, u.message.from?.last_name].filter(Boolean).join(' '));
      return [html(`🏆 <b>Твой профиль</b>${who ? `\n${who}` : ''}\n\n${h(profileText(`tg:${fromId}`))}${isXpOptedOut(`tg:${fromId}`) ? '\n\n🚫 XP выключен: /xp on' : ''}`)];
    }
    if (cmd === '/top') {
      const all = payload === 'all';
      const rows = all ? allTimeTop(10).map(r => `${r.place}. ${h(r.name)} — ур. ${r.level}, ${r.xp} XP`) : weeklyTop(10).map(r => `${r.place}. ${h(r.name)} — ${r.weekXp} XP`);
      return [html(`${all ? '🏛 <b>Топ за всё время</b>' : '🔥 <b>Топ недели</b>'}\n\n${rows.join('\n') || 'Пока пусто — голосуй и предлагай идеи!'}${all ? '' : '\n\nЗа всё время: /top all'}`)];
    }
    if (cmd === '/link') {
      if (!isPrivate) return [html('Напиши /link мне в личку 💜')];
      const code = createLinkCode(`tg:${fromId}`);
      return [html(`🔗 Код для Discord: <code>${code}</code>\nНа сервере введи <code>/link code:${code}</code> в течение 10 минут. Уровень и XP станут общими.`)];
    }
    if (cmd === '/xp') {
      if (payload === 'off' || payload === 'on') { setXpOptOut(`tg:${fromId}`, payload === 'off'); return [html(payload === 'off' ? '🚫 XP выключен: ты не получаешь XP и не попадаешь в топы. Вернуть: /xp on' : '✅ XP снова включён.')]; }
      return [html(`XP сейчас ${isXpOptedOut(`tg:${fromId}`) ? 'выключен' : 'включён'}. /xp off — выключить, /xp on — включить.`)];
    }
    if (cmd === '/weektop') {
      if (!owner || !isPrivate) return [html(`🤔 ${UNKNOWN_PUBLIC}`)];
      const preview = weekTopPreviewHtml();
      if (payload === 'now' || payload === 'post') return [html(`Публикация нужна боту с токеном. Предпросмотр:\n\n${preview}`)];
      return [typing(), html(preview)];
    }
    if (cmd === '/help') return [html(helpHtml(PUBLIC_COMMANDS, owner && isPrivate, OWNER_COMMANDS))];
    if (cmd === '/newyear' || cmd === '/ny') return [html(newYearHtml())];
    if (cmd === '/fortune') return [typing(), html(fortuneHtml(fromId, isTelegramOwner(fromId) ? ownerName() : u.message.from?.first_name))];
    if (cmd === '/ping') return [html(pingHtml(owner && isPrivate, pingInfo()))];
    if (cmd.startsWith('/')) {
      const hint = typoHint(cmd, owner);
      return [html(owner ? `${unknownCommandIntro(true)}\n${UNKNOWN_OWNER.replace(/^Не знаю такую команду\. /, '')}${hint}` : `🤔 ${UNKNOWN_PUBLIC}${hint}`), react(pick(['🤔', '🤨', '👀']))];
    }
    // free text in a private chat: a short live answer in Кванти's voice
    if (isPrivate && !ordersAccepting() && ORDER_WORDS.test(u.message.text.trim())) return [html(ORDERS_CLOSED_TEXT)];
    if (isPrivate) return [typing(), html(smallTalk(u.message.text, u.message.from?.first_name, owner))];
  } else if (u.callback_query) {
    const q = u.callback_query;
    const chat_id = q.message?.chat?.id; const message_id = q.message?.message_id;
    const owner = isTelegramOwner(q.from?.id);
    const edit = (text: string, reply_markup: unknown): Call => ({ method: 'editMessageText', chat_id, message_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup });
    const ik = /^ordersintake:(open|close)$/.exec(q.data || '');
    if (ik) {
      if (!owner) return [{ method: 'answerCallbackQuery', callback_query_id: q.id }];
      const open = ik[1] === 'open';
      setOrdersAccepting(open);
      const calls: Call[] = [{ method: 'answerCallbackQuery', callback_query_id: q.id, text: open ? 'Приём заказов открыт ✅' : 'Приём заказов закрыт ⛔' }];
      if (chat_id && message_id) calls.push(edit(ordersAdminHtml(), ordersIntakeKeyboard()));
      return calls;
    }
    const om = /^order:(\d+):(accept|reject|done)$/.exec(q.data || '');
    if (om) {
      if (!owner) return [{ method: 'answerCallbackQuery', callback_query_id: q.id }];
      const action = om[2] as OrderAction;
      const r = resolveOrder(Number(om[1]), action);
      if (!r) return [{ method: 'answerCallbackQuery', callback_query_id: q.id, text: 'Уже обработано' }];
      const label = action === 'accept' ? 'Принято' : action === 'reject' ? 'Отклонено' : 'Готово';
      const calls: Call[] = [{ method: 'answerCallbackQuery', callback_query_id: q.id, text: label }];
      if (chat_id && message_id) calls.push({ method: 'editMessageText', chat_id, message_id, text: orderOwnerHtml(r.order), parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: orderKeyboard(r.order) });
      if (r.notify) calls.push(r.notify);
      return calls;
    }
    const im = /^idea:(\d+):(ok|no)$/.exec(q.data || '');
    if (im) {
      if (!owner) return [{ method: 'answerCallbackQuery', callback_query_id: q.id }];
      const r = resolveIdea(Number(im[1]), im[2] === 'ok');
      if (!r) return [{ method: 'answerCallbackQuery', callback_query_id: q.id, text: 'Уже обработано' }];
      const done = im[2] === 'ok' ? '\n\n✅ <b>Добавлено в голосование</b>' : '\n\n🗑 <b>Отклонено</b>';
      return [{ method: 'answerCallbackQuery', callback_query_id: q.id, text: im[2] === 'ok' ? 'Добавлено ✅' : 'Отклонено' },
        { method: 'editMessageText', chat_id, message_id, text: ideaOwnerHtml(r.idea) + done, parse_mode: 'HTML', reply_markup: { inline_keyboard: [] } }, ...(r.notify ? [r.notify] : [])];
    }
    const m = /^vote:(\d+)$/.exec(q.data || '');
    if (m) {
      const name = [q.from.first_name, q.from.last_name].filter(Boolean).join(' ');
      const ok = castVote(`tg:${q.from.id}`, Number(m[1]), name);
      const voterOwner = isTelegramOwner(q.from.id);
      console.log(`[tg] vote ${m[1]} by user ${q.from.id}: ${ok}`);
      const title = pollResults().options.find(o => o.id === Number(m[1]))?.title || '';
      const calls: Call[] = [{ method: 'answerCallbackQuery', callback_query_id: q.id, text: ok ? `Голос за «${title}» учтён ✅` : 'Вариант не найден' }];
      if (ok && q.message) calls.push(edit(pollHtml() + '\n\n' + pick(voterOwner ? VOTE_THANKS_OWNER : VOTE_THANKS), voteKeyboard(Number(m[1]))));
      return calls;
    }
    if (q.data === 'open:vote' && chat_id) return [{ method: 'answerCallbackQuery', callback_query_id: q.id }, { method: 'sendMessage', chat_id, text: pollHtml() + '\n\n👇 <b>Нажми на вариант</b>', parse_mode: 'HTML', reply_markup: voteKeyboard(null) }];
    if ((q.data === 'refresh:status' || q.data === 'refresh:tasks') && chat_id) {
      if (!owner) return [{ method: 'answerCallbackQuery', callback_query_id: q.id }];
      const isStatus = q.data === 'refresh:status';
      return [{ method: 'answerCallbackQuery', callback_query_id: q.id, text: 'Обновлено 🔄' }, edit(isStatus ? statusHtml() : tasksHtml(), { inline_keyboard: [[{ text: '🔄 Обновить', callback_data: q.data }]] })];
    }
    return [{ method: 'answerCallbackQuery', callback_query_id: q.id }];
  }
  return [];
}

const TOO_FAST = 'Слишком часто. Подожди немного.';

function botSubject(u: any): { userId: string; chatId: string; fingerprint: string } | null {
  if (u?.callback_query) {
    const q = u.callback_query;
    const userId = String(q.from?.id ?? '');
    if (!userId) return null;
    return { userId, chatId: String(q.message?.chat?.id ?? userId), fingerprint: String(q.data || 'cb') };
  }
  const m = u?.message;
  if (!m) return null;
  const userId = String(m.from?.id ?? '');
  if (!userId) return null;
  const chatId = String(m.chat?.id ?? userId);
  const text = typeof m.text === 'string' ? m.text.trim() : '';
  if (text.startsWith('/')) {
    const head = text.split(/\s+/)[0];
    const cmd = head.split('@')[0].toLowerCase();
    const rest = text.slice(head.length).trim().slice(0, 160);
    // the same command as a reply to different messages is not a double tap (e.g. /kick reply A, then /kick reply B)
    const rt = m.external_reply?.message_id ?? m.reply_to_message?.message_id;
    const replyKey = rt ? ` reply#${rt}` : '';
    return { userId, chatId, fingerprint: (rest ? `${cmd} ${rest}` : cmd) + replyKey };
  }
  if (m.chat?.type === 'private' && (text || m.photo)) {
    if (m.photo) return { userId, chatId, fingerprint: `photo:${m.message_id}` };
    return { userId, chatId, fingerprint: text.replace(/\s+/g, ' ').slice(0, 200) };
  }
  return null;
}

async function limitedReply(u: any, notify: boolean): Promise<Call | null> {
  if (u?.callback_query) {
    const body: Record<string, unknown> = { callback_query_id: u.callback_query.id };
    if (notify) body.text = TOO_FAST;
    if (!TOKEN) return { method: 'answerCallbackQuery', ...body };
    await tg('answerCallbackQuery', body);
    return null;
  }
  if (!notify) return null;
  const chat_id = u?.message?.chat?.id;
  if (chat_id == null) return null;
  if (!TOKEN) return { method: 'sendMessage', chat_id, text: TOO_FAST };
  await tg('sendMessage', { chat_id, text: TOO_FAST });
  return null;
}

/** Private note to the owner. Never posts to the channel. */
export function notifyOwnerHtml(html: string) {
  const owner = ownerTelegramId();
  if (!owner || !TOKEN) return;
  tg('sendMessage', { chat_id: owner, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true } }).catch(e => console.error('[owner] notify failed', e?.message));
}
export function deliverClose(e: CloseEffect) {
  notifyOwnerHtml(e.html);
  if (e.stopPoll && TOKEN) tg('stopPoll', { chat_id: e.stopPoll.chatId, message_id: e.stopPoll.messageId }).catch(() => {});
}

/** Handle an update; returns the body for the webhook HTTP response (a Bot API call when the token is not configured). */
export async function handleUpdate(u: any, publicUrl: string): Promise<Call | null> {
  if (u?.update_id != null && duplicateUpdate(`tg:${u.update_id}`)) return null;
  if (u.poll) {
    const e = applyTelegramPoll(u.poll);
    if (e) deliverClose(e);
    return null;
  }
  const subject = botSubject(u);
  if (subject) {
    const decision = checkBot('tg', subject.userId, subject.chatId, subject.fingerprint);
    if (!decision.ok) return isBlockedTelegram(subject.userId) ? null : limitedReply(u, decision.notify);
  }
  // owner moderation + silence for banned/muted users; runs before channel logic so it also works in groups
  const gated = await moderationGate(u, TOKEN ? callApi : null);
  if (gated) return deliver(gated);
  if (u?.message) {
    try { const mi = await menuInput(u.message, ideaOwnerCall); if (mi) return deliver(mi); } catch (e) { logError('menu', e); }
  }
  if (TOKEN && await handleChannelUpdate(u)) return null;
  if (u?.callback_query && isMenuCallback(u.callback_query.data)) {
    try { return deliver(await menuCallback(u.callback_query, publicUrl)); } catch (e) { logError('menu', e); return deliver([{ method: 'answerCallbackQuery', callback_query_id: u.callback_query.id, text: 'Не получилось, попробуй /start' }]); }
  }
  return deliver(buildReplies(u, publicUrl));
}

async function deliver(calls: Call[]): Promise<Call | null> {
  if (!calls.length) return null;
  if (!TOKEN) { const first = calls.find(c => !c.optional); if (!first) return null; const { optional, ...rest } = first; return rest; }
  for (const { method, optional, ...body } of calls) {
    const r = await tg(method, body);
    if (r.ok || optional) continue;
    // Graceful degradation: drop the effect, or fall back from a photo to plain text
    if (body.message_effect_id) {
      const { message_effect_id, ...plain } = body;
      const r2 = await tg(method, plain);
      if (r2.ok) continue;
    }
    if (hasCustomEmoji(body) && !/not modified/i.test(String(r.description || ''))) {
      const plain = stripCustomEmoji(body);
      const r3 = await tg(method, plain);
      if (r3.ok) continue;
      if (method === 'sendPhoto') await tg('sendMessage', { chat_id: body.chat_id, text: String(plain.caption || ''), parse_mode: 'HTML', reply_markup: plain.reply_markup });
      continue;
    }
    if (method === 'sendPhoto') {
      await tg('sendMessage', { chat_id: body.chat_id, text: String(body.caption || ''), parse_mode: 'HTML', reply_markup: body.reply_markup });
    }
  }
  return null;
}

/** Store a shareable poll message for a Mini App user (WebApp.shareMessage). */
export async function preparePollShare(userId: number, publicUrl: string): Promise<string | null> {
  if (!TOKEN) return null;
  const r = await tg('savePreparedInlineMessage', {
    user_id: userId,
    result: {
      type: 'article', id: 'quanty-poll-' + Date.now(), title: 'Голосование за следующий арт Кванти', description: 'Выбери, какой арт будет следующим 🦊',
      thumbnail_url: `${publicUrl}/static/quanty-bot-sm.png`,
      input_message_content: { message_text: pollHtml(), parse_mode: 'HTML', link_preview_options: { is_disabled: true } },
      reply_markup: { inline_keyboard: [[{ text: '🗳 Проголосовать', url: `https://t.me/${BOT_USERNAME}?start=vote`, style: 'primary' }]] },
    },
    allow_user_chats: true, allow_bot_chats: true, allow_group_chats: true, allow_channel_chats: false,
  });
  return r.ok ? String(r.result?.id ?? '') || null : null;
}

async function setupProfile() {
  // Name: only when it differs (Telegram rate-limits name changes)
  for (const lang of [undefined, 'ru']) {
    const cur: any = await tg('getMyName', lang ? { language_code: lang } : {});
    if (cur.ok && cur.result?.name !== BOT_NAME) await tg('setMyName', { name: BOT_NAME, ...(lang ? { language_code: lang } : {}) });
  }
  await tg('setMyDescription', { description: DESCRIPTION_DEFAULT });
  await tg('setMyDescription', { description: DESCRIPTION_RU, language_code: 'ru' });
  await tg('setMyShortDescription', { short_description: SHORT_DEFAULT });
  await tg('setMyShortDescription', { short_description: SHORT_RU, language_code: 'ru' });
  // NOTE: setMyProfilePhoto exists in Bot API, but the avatar is managed by the owner - never touched here.
}

export async function setupTelegram(publicUrl: string, webhookSecret: string) {
  console.log(`[tg] mode: ${tgMode}`);
  if (!TOKEN || !publicUrl) { console.log('[tg] auto-setup skipped (needs TELEGRAM_BOT_TOKEN and public URL); run scripts/telegram-setup.mjs'); return; }
  const wh = await tg('setWebhook', { url: `${publicUrl}/tg/webhook`, secret_token: webhookSecret, allowed_updates: ALLOWED_UPDATES, drop_pending_updates: false });
  if (!wh.ok) await reportError('telegram', `setWebhook: ${wh.description || 'failed'}`).catch(() => {});
  await tg('setMyCommands', { commands: PUBLIC_COMMANDS });
  await tg('setMyCommands', { commands: PUBLIC_COMMANDS, language_code: 'ru' });
  const ownerId = ownerTelegramId();
  if (ownerId) {
    await tg('setMyCommands', { commands: OWNER_COMMANDS, scope: { type: 'chat', chat_id: ownerId } });
    await tg('setMyCommands', { commands: OWNER_COMMANDS, language_code: 'ru', scope: { type: 'chat', chat_id: ownerId } });
    for (const chatId of [generalChatId(), adminChatId()]) {
      if (!chatId) continue;
      const scope = { type: 'chat_member', chat_id: chatId, user_id: ownerId };
      await tg('setMyCommands', { commands: OWNER_COMMANDS, scope });
      await tg('setMyCommands', { commands: OWNER_COMMANDS, language_code: 'ru', scope });
    }
    console.log(`[tg] owner commands scoped to chat ${ownerId}`);
  } else {
    console.warn('[tg] OWNER_TELEGRAM_ID not set: /status and /tasks hidden for everyone');
  }
  await setupProfile().catch(e => logError('tg', e));
  await tg('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Кванти', web_app: { url: `${publicUrl}/app` } } });
  console.log('[tg] webhook, commands and menu button configured');
}

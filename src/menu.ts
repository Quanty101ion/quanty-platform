/**
 * Main menus of @Quanty101bot in the style of Bot API 9.4: coloured buttons (style), custom-emoji button icons
 * (icon_custom_emoji_id) and custom emoji in the text (<tg-emoji>). Two menus chosen by the numeric owner id:
 * the regular user menu and the admin menu (owner only, checked again on every callback and input).
 * The admin menu reaches every owner slash command through buttons; the slash commands keep working as a fallback.
 */
import { h, pollHtml, statusHtml, tasksHtml } from './format.ts';
import { isTelegramOwner } from './auth.ts';
import { getProfile, weeklyTop, allTimeTop, createLinkCode, profileText, isXpOptedOut } from './community.ts';
import { isSubscribed, subscribe, unsubscribe, addIdea, getIdea, statsHtml, IDEA } from './features.ts';
import { laptopStatus, dbHealthy, db } from './db.ts';
import { ordersAccepting, setOrdersAccepting, ordersListHtml } from './orders.ts';
import { helpHtml, pingHtml } from './botcmds.ts';
import { newYearHtml, fortuneHtml } from './newyear.ts';
import { metrics } from './monitor.ts';
import { getChannel, publishVotePost, publishPinPost, linkChannel, callApi } from './channel.ts';
import { ownerWeekTop } from './weektop.ts';
import { ownerDigestCommand } from './owner-digest.ts';
import { ownerCropCommand } from './crops.ts';
import { ownerChatsCommand } from './community-chats.ts';
import { ownerExtrasCommand } from './community-extras.ts';
import { stopCommand } from './community-more.ts';
import { modCommand, modlogCommand } from './modlog.ts';
import { badwordCommand } from './badwords.ts';
import { ownerModeration } from './moderation.ts';
import { listQueue, cancelScheduled, fmtLocal, TZ_NAME } from './schedule.ts';
import { BOT_USERNAME } from './brand.ts';

export type Call = { method: string; optional?: boolean } & Record<string, unknown>;
type Btn = { text: string; callback_data?: string; url?: string; web_app?: { url: string }; style?: 'primary' | 'success' | 'danger'; icon_custom_emoji_id?: string };
export type Screen = { text: string; keyboard: Btn[][] };
type View = { text: string; kb: Btn[][] };

/**
 * Custom emoji ids from the public pack "News Emoji" (t.me/addemoji/NewsEmoji), read with getStickerSet.
 * If Telegram rejects them (e.g. owner Premium lapses) delivery retries without custom emoji (see stripCustomEmoji).
 */
export const CE = {
  sparkles: ['✨', '5325547803936572038'],
  crown: ['👑', '5217822164362739968'],
  star: ['⭐️', '5438496463044752972'],
  bell: ['🔔', '5458603043203327669'],
  chart: ['📊', '5231200819986047254'],
  pc: ['🖥', '5282843764451195532'],
  shield: ['🛡', '5251203410396458957'],
  globe: ['🌐', '5447410659077661506'],
  gear: ['⚙️', '5341715473882955310'],
  fire: ['🔥', '5424972470023104089'],
} as const;
type CeKey = keyof typeof CE;
/** Custom emoji are on unless MENU_CUSTOM_EMOJI=off. */
export const customEmojiOn = () => !/^(0|off|false|no)$/i.test(String(process.env.MENU_CUSTOM_EMOJI || ''));
const ce = (k: CeKey) => customEmojiOn() ? '<tg-emoji emoji-id="' + CE[k][1] + '">' + CE[k][0] + '</tg-emoji>' : CE[k][0];
const icon = (b: Btn, k: CeKey): Btn => customEmojiOn() ? { ...b, icon_custom_emoji_id: CE[k][1] } : b;

let siteLinkFn: (publicUrl: string) => string = (u) => u;
export const setSiteLink = (f: (publicUrl: string) => string) => { siteLinkFn = f; };
let voteRowsFn: () => Btn[][] = () => [];
export const setVoteRows = (f: () => { text: string; callback_data: string; style?: 'primary' | 'success' | 'danger' }[][]) => { voteRowsFn = f as () => Btn[][]; };
let helpFn: (owner: boolean) => string = () => '';
export const setHelpFn = (f: (owner: boolean) => string) => { helpFn = f; };

const hub = (publicUrl: string): Btn => icon({ text: 'Открыть Quanty Hub', web_app: { url: publicUrl + '/app' }, style: 'primary' }, 'sparkles');
const backBtn = (to: string, text = '⬅️ Назад'): Btn => ({ text, callback_data: to });

// ======================= user menu =======================
export function userMenu(userId: number, name: string | undefined, publicUrl: string, opts: { ownerView?: boolean; note?: string } = {}): View {
  let level = 1, xp = 0, streak = 0;
  try { const p = getProfile('tg:' + userId); level = p.level; xp = p.xp; streak = p.streak.current; } catch { /* defaults */ }
  const sub = isSubscribed(userId);
  const lines = [
    ce('sparkles') + ' <b>Кванти · Уровень ' + level + '</b>',
    ce('crown') + ' <b>Профиль</b> · ' + h(name || 'друг'),
    '',
    'Уровень — ' + level + ' · ' + xp + ' XP',
    'Уведомления об артах — ' + (sub ? 'включены' : 'выключены'),
    'Серия активности — ' + streak + ' дн.',
    ...(opts.note ? ['', opts.note] : []),
  ];
  const kb: Btn[][] = [
    [hub(publicUrl)],
    [icon({ text: 'Голосовать за арт', callback_data: 'mn:vote' }, 'star')],
    [{ text: 'Профиль', callback_data: 'mn:profile' }, { text: 'Топ', callback_data: 'mn:top' }],
    [{ text: 'Предложить идею', callback_data: 'mn:idea' }, icon({ text: sub ? 'Уведомления: вкл' : 'Уведомления: выкл', callback_data: 'mn:sub' }, 'bell')],
    [icon({ text: 'Сайт', url: siteLinkFn(publicUrl) }, 'globe'), { text: 'Помощь', callback_data: 'mn:help' }],
  ];
  if (opts.ownerView) kb.push([backBtn('mn:a', '⬅️ Админ-меню')]);
  return { text: lines.join('\n'), kb };
}

// ======================= admin menu =======================
function pcLine(): string {
  try { const s = laptopStatus(); if (!s.lastHeartbeat) return 'нет данных heartbeat'; return s.online ? 'онлайн 🟢' : 'офлайн 🔴'; } catch { return '—'; }
}
function queueCount(): number { try { return listQueue().pending.length; } catch { return 0; } }
export function adminMenu(publicUrl: string): View {
  let ch = 'не подключён';
  try { const c = getChannel(); if (c) ch = c.title || (c.username ? '@' + c.username : 'подключён'); } catch { /* ignore */ }
  const lines = [
    ce('gear') + ' <b>Кванти · Админ</b>',
    ce('crown') + ' <b>Панель владельца</b>',
    '',
    'ПК — ' + pcLine(),
    'Канал — ' + h(ch),
    'Приём заказов — ' + (ordersAccepting() ? 'открыт' : 'закрыт'),
    'В очереди публикаций — ' + queueCount(),
  ];
  return { text: lines.join('\n'), kb: [
    [hub(publicUrl)],
    [{ text: 'Меню пользователя', callback_data: 'mn:uv' }],
    [icon({ text: 'ПК и сервер', callback_data: 'mn:a:pc' }, 'pc'), icon({ text: 'Публикации', callback_data: 'mn:a:pub' }, 'fire')],
    [{ text: 'Заказы', callback_data: 'mn:a:ord' }, icon({ text: 'Статистика', callback_data: 'mn:a:stat' }, 'chart')],
    [icon({ text: 'Модерация', callback_data: 'mn:a:mod' }, 'shield'), { text: 'Чаты', callback_data: 'mn:a:chat' }],
  ] };
}

type Section = 'pc' | 'pub' | 'ord' | 'stat' | 'mod' | 'chat';
const SECTIONS: readonly string[] = ['pc', 'pub', 'ord', 'stat', 'mod', 'chat'];
const SECTION_TITLE: Record<Section, string> = { pc: '🖥 <b>ПК и сервер</b>', pub: '🎨 <b>Публикации и канал</b>', ord: '📦 <b>Заказы арта</b>', stat: '📊 <b>Статистика</b>', mod: '🛡 <b>Модерация</b>', chat: '💬 <b>Чаты</b>' };
function sectionMenu(s: Section): View {
  const b = (text: string, data: string, style?: Btn['style']): Btn => ({ text, callback_data: data, ...(style ? { style } : {}) });
  const rows: Record<Section, Btn[][]> = {
    pc: [[b('Статус ПК', 'mn:a:run:status'), b('Задачи', 'mn:a:run:tasks')], [b('Состояние сервера', 'mn:a:run:ping'), b('Сводка недели', 'mn:a:run:digest')]],
    pub: [
      [b('Статус канала', 'mn:a:run:channel'), b('Очередь публикаций', 'mn:a:run:queue')],
      [b('Опубликовать голосование', 'mn:a:ask:postvote'), b('Закрепить «Открыть Quanty»', 'mn:a:ask:pin')],
      [b('Топ артов недели', 'mn:a:run:weektop'), b('Опубликовать топ недели', 'mn:a:ask:weektopnow')],
      [b('Привязать канал', 'mn:a:in:linkchannel'), b('Кропы арта 4:5 и 1:1', 'mn:a:in:crop')],
      [b('Как поставить арт в расписание', 'mn:a:photo')],
    ],
    ord: [[b('Список заказов', 'mn:a:run:orders')], [ordersAccepting() ? b('Закрыть приём заказов', 'mn:a:ask:ordersclose', 'danger') : b('Открыть приём заказов', 'mn:a:ordersopen', 'success')]],
    stat: [[b('Голоса за неделю', 'mn:a:run:stats'), b('Топ артов недели', 'mn:a:run:weektop')], [b('Топ активности чатов', 'mn:a:run:chattop'), b('Активность: всё время', 'mn:a:run:chattopall')]],
    mod: [
      [b('Баны и муты', 'mn:a:run:bans'), b('Журнал модерации', 'mn:a:run:modlog')],
      [b('Бан', 'mn:a:in:ban', 'danger'), b('Разбан', 'mn:a:in:unban')],
      [b('Мут', 'mn:a:in:mute', 'danger'), b('Снять мут', 'mn:a:in:unmute')],
      [b('Кик', 'mn:a:in:kick', 'danger'), b('Кто это (whois)', 'mn:a:in:whois')],
      [b('Мой ID', 'mn:a:run:id'), b('Настройки модерации', 'mn:a:modset')],
      [b('Стоп-слова', 'mn:a:list:stopword'), b('Строгий список (мат, 18+)', 'mn:a:list:badword')],
    ],
    chat: [
      [b('Админский чат', 'mn:a:run:adminchat'), b('Какие группы видел бот', 'mn:a:run:chats')],
      [b('Права общего чата', 'mn:a:ask:groupsetup')],
      [b('Правила: опубликовать и закрепить', 'mn:a:ask:rules'), b('Вопрос дня сейчас', 'mn:a:ask:question')],
      [b('FAQ', 'mn:a:list:faq')],
    ],
  };
  return { text: SECTION_TITLE[s] + '\n\nВыбери действие. Команды через / тоже работают.', kb: [...rows[s], [backBtn('mn:a', '⬅️ Админ-меню')]] };
}
const listMenu = (kind: 'stopword' | 'badword' | 'faq', body: string): View => ({
  text: body,
  kb: [
    [{ text: '➕ Добавить', callback_data: 'mn:a:in:' + kind + 'add' }, { text: '🗑 Удалить', callback_data: 'mn:a:in:' + kind + 'rm', style: 'danger' }],
    [{ text: '🔄 Обновить', callback_data: 'mn:a:list:' + kind }],
    [backBtn(kind === 'faq' ? 'mn:a:chat' : 'mn:a:mod')],
  ],
});

// ======================= pending input =======================
type Pending = { kind: string; at: number; chatId: number; messageId: number; isPhoto: boolean; data?: string; back: string; ownerView?: boolean };
const pending = new Map<number, Pending>();
const PENDING_TTL = 15 * 60_000;
export const _clearPending = () => pending.clear();
function getPending(uid: number, now = Date.now()) { const p = pending.get(uid); if (p && now - p.at > PENDING_TTL) { pending.delete(uid); return undefined; } return p; }

type InputSpec = { prompt: string; back: string; owner: boolean };
const INPUTS: Record<string, InputSpec> = {
  idea: { owner: false, back: 'mn:u', prompt: '💡 <b>Предложить идею арта</b>\n\nНапиши идею одним сообщением (от ' + IDEA.min + ' до ' + IDEA.max + ' символов).' },
  linkchannel: { owner: true, back: 'mn:a:pub', prompt: '🔗 <b>Привязать канал</b>\n\nПришли @username или числовой id канала. Для приватного канала можно просто переслать сюда любой пост из него.' },
  crop: { owner: true, back: 'mn:a:pub', prompt: '🖼 <b>Кропы арта</b>\n\nПришли номер арта в галерее. Добавь <code>fit</code>, если нужен арт целиком на размытом фоне.\nНапример: <code>42</code> или <code>42 fit</code>' },
  ban: { owner: true, back: 'mn:a:mod', prompt: '🔨 <b>Бан</b>\n\nПришли ID или @ник, можно срок и причину.\nНапример: <code>123456789 7d спам</code>' },
  mute: { owner: true, back: 'mn:a:mod', prompt: '🔇 <b>Мут</b>\n\nПришли ID или @ник, можно срок и причину.\nНапример: <code>123456789 30m флуд</code>' },
  kick: { owner: true, back: 'mn:a:mod', prompt: '👢 <b>Кик</b>\n\nПришли ID или @ник пользователя.' },
  unban: { owner: true, back: 'mn:a:mod', prompt: '🕊 <b>Разбан</b>\n\nПришли ID или @ник пользователя.' },
  unmute: { owner: true, back: 'mn:a:mod', prompt: '🔊 <b>Снять мут</b>\n\nПришли ID или @ник пользователя.' },
  whois: { owner: true, back: 'mn:a:mod', prompt: '🪪 <b>Кто это</b>\n\nПришли ID или @ник пользователя.' },
  stopwordadd: { owner: true, back: 'mn:a:list:stopword', prompt: '🚫 <b>Добавить стоп-слово</b>\n\nПришли слово или фразу (2–60 символов).' },
  stopwordrm: { owner: true, back: 'mn:a:list:stopword', prompt: '🗑 <b>Удалить стоп-слово</b>\n\nПришли номер (#N) или само слово.' },
  badwordadd: { owner: true, back: 'mn:a:list:badword', prompt: '🚫 <b>Добавить в строгий список</b>\n\nПришли корень или фразу (3–40 символов).' },
  badwordrm: { owner: true, back: 'mn:a:list:badword', prompt: '🗑 <b>Удалить из строгого списка</b>\n\nПришли номер (#N) или сам корень.' },
  faqadd: { owner: true, back: 'mn:a:list:faq', prompt: '❓ <b>Добавить FAQ</b>\n\nПришли в формате: <code>слово1, word2 | ответ</code>' },
  faqrm: { owner: true, back: 'mn:a:list:faq', prompt: '🗑 <b>Удалить FAQ</b>\n\nПришли номер записи (#N).' },
  modset: { owner: true, back: 'mn:a:mod', prompt: '⚙️ <b>Изменить настройку модерации</b>\n\nПришли: <code>ключ значение</code>\nНапример: <code>ban_days 7</code>' },
};

const CONFIRM: Record<string, { q: string; back: string; danger?: boolean }> = {
  postvote: { q: 'Опубликовать голосование за следующий арт в канале?', back: 'mn:a:pub' },
  pin: { q: 'Опубликовать и закрепить пост «Открыть Quanty» в канале?', back: 'mn:a:pub' },
  weektopnow: { q: 'Опубликовать топ артов недели в канале сейчас?', back: 'mn:a:pub' },
  rules: { q: 'Опубликовать и закрепить правила в общем чате?', back: 'mn:a:chat' },
  question: { q: 'Отправить вопрос дня в общий чат прямо сейчас?', back: 'mn:a:chat' },
  groupsetup: { q: 'Применить настройки прав участников общего чата?', back: 'mn:a:chat' },
  ordersclose: { q: 'Закрыть приём заказов арта? Новые заказы приниматься не будут.', back: 'mn:a:ord', danger: true },
};

// ======================= admin command execution (same code paths as the slash commands) =======================
function pingInfo() {
  const m = metrics();
  const last = m.backup.last ? Date.parse(m.backup.last.createdAt) : NaN;
  return {
    uptimeSec: m.uptimeSec, commit: String(process.env.RAILWAY_GIT_COMMIT_SHA || process.env.DEPLOY_REV || '').slice(0, 7), db: dbHealthy(),
    telegram: m.telegram.mode, discord: m.discord.state, backupAgeH: Number.isFinite(last) ? Math.max(0, Math.round((Date.now() - last) / 3_600_000)) : null,
  };
}
const snip = (s: string, n = 40) => { const x = String(s || '').replace(/\s+/g, ' ').trim(); return x ? h(x.length > n ? x.slice(0, n - 1) + '…' : x) : '(без подписи)'; };
function queueView(): View {
  const q = listQueue();
  const lines = q.pending.map(r => '#' + r.id + ' · ' + (r.run_at ? fmtLocal(r.run_at) : '—') + (r.status === 'sending' ? ' (публикуется)' : '') + '\n   ' + snip(r.caption));
  let out = '🗓 <b>Очередь публикаций</b> (' + TZ_NAME + ')\n\n' + (lines.length ? lines.join('\n') : 'Пусто.');
  if (q.waiting) out += '\n\n🕓 Ждут выбора времени: ' + q.waiting;
  if (q.recent.length) out += '\n\n<b>Недавние</b>\n' + q.recent.map(r => (r.status === 'sent' ? '✅' : '❌') + ' #' + r.id + ' · ' + snip(r.caption, 30) + (r.status === 'failed' ? ' — ' + h(r.error) : '')).join('\n');
  out += '\n\nНовый арт в очередь: пришли мне фото с подписью.';
  const kb: Btn[][] = q.pending.filter(r => r.status === 'pending').slice(0, 10).map(r => [{ text: '❌ Отменить #' + r.id + ' (/cancel)', callback_data: 'mn:a:ask:cancel:' + r.id, style: 'danger' as const }]);
  kb.push([backBtn('mn:a:pub')]);
  return { text: out, kb };
}
async function channelStatusHtml(): Promise<string> {
  const ch = getChannel();
  if (!ch) return '📣 <b>Канал не подключён</b>\n\nДобавь @' + BOT_USERNAME + ' админом канала — я сам определю канал. Или нажми «Привязать канал».';
  const n = (k: string) => Number((db.prepare('SELECT COUNT(*) c FROM channel_posts WHERE kind = ?').get(k) as any).c);
  return '📣 <b>' + h(ch.title) + '</b>' + (ch.username ? ' (@' + h(ch.username) + ')' : '') + '\n' + (ch.canPost ? '✅' : '❌') + ' публикация · ' + (ch.canEdit ? '✅' : '❌') + ' редактирование\n💬 Обсуждение: ' + (ch.discussionId ? 'подключено' : 'нет') + '\n🗳 Постов с голосованием: ' + n('poll');
}
const ordersAdmin = () => (ordersAccepting() ? '✅ <b>Приём заказов: открыт</b>' : '⛔ <b>Приём заказов: закрыт</b> — новые заказы не принимаются') + '\n\n' + ordersListHtml();
const modMsg = (line: string, ownerId: number) => ownerModeration({ text: line, from: { id: ownerId }, chat: { id: ownerId, type: 'private' } }, callApi);

const RUN_SECTION: Record<string, string> = {
  status: 'pc', tasks: 'pc', ping: 'pc', digest: 'pc',
  channel: 'pub', queue: 'pub', weektop: 'pub',
  orders: 'ord',
  stats: 'stat', chattop: 'stat', chattopall: 'stat',
  bans: 'mod', modlog: 'mod', id: 'mod',
  adminchat: 'chat', chats: 'chat',
};
async function runAdmin(name: string, ownerId: number): Promise<View> {
  const back = 'mn:a:' + (RUN_SECTION[name] || '');
  const tail: Btn[][] = [[backBtn(SECTIONS.includes(RUN_SECTION[name]) ? back : 'mn:a')]];
  const refreshable = ['status', 'tasks', 'ping'].includes(name);
  if (refreshable) tail.unshift([{ text: '🔄 Обновить', callback_data: 'mn:a:run:' + name }]);
  switch (name) {
    case 'status': return { text: statusHtml(), kb: tail };
    case 'tasks': return { text: tasksHtml(), kb: tail };
    case 'ping': return { text: pingHtml(true, pingInfo()), kb: tail };
    case 'digest': return { text: await ownerDigestCommand(), kb: tail };
    case 'channel': return { text: await channelStatusHtml(), kb: tail };
    case 'queue': return queueView();
    case 'weektop': return { text: await ownerWeekTop('/weektop'), kb: tail };
    case 'orders': return { text: ordersAdmin(), kb: [[ordersAccepting() ? { text: 'Закрыть приём заказов', callback_data: 'mn:a:ask:ordersclose', style: 'danger' } : { text: 'Открыть приём заказов', callback_data: 'mn:a:ordersopen', style: 'success' }], ...tail] };
    case 'stats': return { text: statsHtml(), kb: tail };
    case 'chattop': return { text: (await ownerExtrasCommand('/chattop', getChannel())) || '—', kb: tail };
    case 'chattopall': return { text: (await ownerExtrasCommand('/chattop all', getChannel())) || '—', kb: tail };
    case 'bans': return { text: await modMsg('/bans', ownerId), kb: tail };
    case 'modlog': return { text: modlogCommand(''), kb: tail };
    case 'id': return { text: '🪪 Твой ID: <code>' + ownerId + '</code>', kb: tail };
    case 'adminchat': return { text: await ownerChatsCommand('/adminchat'), kb: tail };
    case 'chats': return { text: await ownerChatsCommand('/chats'), kb: tail };
  }
  return { text: 'Неизвестное действие', kb: [[backBtn('mn:a')]] };
}

async function doConfirmed(action: string, arg: string, ownerId: number): Promise<string> {
  switch (action) {
    case 'postvote': { const r = await publishVotePost(); return r.ok ? '✅ Опубликовано: ' + r.url : '⚠️ ' + h(r.error); }
    case 'pin': { const r = await publishPinPost(); return r.ok ? '✅ Опубликовано: ' + r.url : '⚠️ ' + h(r.error); }
    case 'weektopnow': return ownerWeekTop('/weektop now');
    case 'rules': return (await ownerExtrasCommand('/rules', getChannel())) || '—';
    case 'question': return (await ownerExtrasCommand('/question', getChannel())) || '—';
    case 'groupsetup': return ownerChatsCommand('/groupsetup');
    case 'ordersclose': setOrdersAccepting(false); return '⛔ Приём заказов закрыт.';
    case 'cancel': { const id = Number(arg); return id && cancelScheduled(id) ? '❌ Пост #' + id + ' отменён.' : 'Не нашёл такой пост в очереди.'; }
    case 'mod': return modMsg(arg, ownerId);
  }
  return 'Неизвестное действие';
}

// ======================= rendering helpers =======================
const markup = (kb: Btn[][]) => ({ inline_keyboard: kb });
const clip = (t: string) => t.length > 3900 ? t.slice(0, 3890) + '…' : t;
function editCall(chatId: number, messageId: number, isPhoto: boolean, s: View): Call {
  const text = clip(s.text);
  return isPhoto
    ? { method: 'editMessageCaption', chat_id: chatId, message_id: messageId, caption: text.slice(0, 1024), parse_mode: 'HTML', reply_markup: markup(s.kb) }
    : { method: 'editMessageText', chat_id: chatId, message_id: messageId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: markup(s.kb) };
}
const answer = (q: any, text?: string): Call => ({ method: 'answerCallbackQuery', callback_query_id: q.id, ...(text ? { text } : {}) });

/** Private /start screen: admin menu for the owner, user menu for everyone else. */
export function startScreen(userId: number, name: string | undefined, owner: boolean, publicUrl: string, payload = ''): Screen {
  const note = payload === 'channel' ? '🔔 <b>Готово!</b> Буду писать в личку про новые арты и голосования. Отключить: кнопка «Уведомления».' : undefined;
  const v = owner ? adminMenu(publicUrl) : userMenu(userId, name, publicUrl, { note });
  return { text: v.text, keyboard: v.kb };
}
export const startMarkup = (s: Screen) => markup(s.keyboard);

// ======================= callbacks =======================
export const isMenuCallback = (data: unknown) => typeof data === 'string' && (data.startsWith('mn:') || data.startsWith('mv:'));

export async function menuCallback(q: any, publicUrl: string): Promise<Call[]> {
  const data = String(q.data || '');
  const chat_id = q.message?.chat?.id, message_id = q.message?.message_id;
  const isPhoto = !!q.message?.photo?.length;
  const uid = Number(q.from?.id);
  const owner = isTelegramOwner(uid);
  const name = q.from?.first_name;
  const inPrivate = q.message?.chat?.type === 'private';
  const show = (s: View, ans?: string): Call[] => [answer(q, ans), ...(chat_id && message_id ? [editCall(chat_id, message_id, isPhoto, s)] : [])];
  const userView = (ownerView = false) => userMenu(uid, name, publicUrl, { ownerView: ownerView && owner });

  // voting from the menu: mv:<optionId>
  const mv = /^mv:(\d+)$/.exec(data);
  if (mv) {
    const { castVote } = await import('./db.ts');
    const ok = castVote('tg:' + uid, Number(mv[1]), [q.from?.first_name, q.from?.last_name].filter(Boolean).join(' '));
    if (!ok) return [answer(q, 'Вариант не найден')];
    return show({ text: pollHtml() + '\n\n✅ <b>Голос учтён</b>', kb: [...voteRowsFn(), [backBtn('mn:u')]] }, 'Голос учтён ✅');
  }

  if (data.startsWith('mn:a')) {
    // admin area: numeric owner id only, private chat only
    if (!owner || !inPrivate) return [answer(q, 'Недоступно')];
    if (data !== 'mn:a:do:mod') pending.delete(uid);
    if (data === 'mn:a') return show(adminMenu(publicUrl));
    const sm = /^mn:a:(pc|pub|ord|stat|mod|chat)$/.exec(data);
    if (sm) return show(sectionMenu(sm[1] as Section));
    if (data === 'mn:a:photo') return show({ text: '🖼 <b>Арт по расписанию</b>\n\nПришли мне фото с подписью — я спрошу, когда его опубликовать в канале. Очередь и отмена: «Очередь публикаций».', kb: [[backBtn('mn:a:pub')]] });
    if (data === 'mn:a:ordersopen') { setOrdersAccepting(true); return show({ text: '✅ Приём заказов открыт.\n\n' + ordersAdmin(), kb: [[backBtn('mn:a:ord')]] }); }
    if (data === 'mn:a:modset') return show({ text: modCommand(''), kb: [[{ text: '✏️ Изменить настройку', callback_data: 'mn:a:in:modset' }], [backBtn('mn:a:mod')]] });
    const lm = /^mn:a:list:(stopword|badword|faq)$/.exec(data);
    if (lm) {
      const k = lm[1] as 'stopword' | 'badword' | 'faq';
      const body = k === 'stopword' ? stopCommand('') : k === 'badword' ? badwordCommand('') : (await ownerExtrasCommand('/faq', getChannel())) || '';
      return show(listMenu(k, body));
    }
    const rm = /^mn:a:run:(\w+)$/.exec(data);
    if (rm) return show(await runAdmin(rm[1], uid));
    const ask = /^mn:a:ask:(\w+)(?::(\d+))?$/.exec(data);
    if (ask) {
      const a = ask[1];
      if (a === 'cancel') {
        const id = Number(ask[2]);
        return show({ text: '❓ Отменить публикацию #' + id + ' из очереди?', kb: [[{ text: '✅ Да, отменить', callback_data: 'mn:a:do:cancel:' + id, style: 'danger' }, { text: 'Нет', callback_data: 'mn:a:run:queue' }]] });
      }
      const c = CONFIRM[a];
      if (!c) return [answer(q)];
      return show({ text: '❓ ' + c.q, kb: [[{ text: '✅ Да', callback_data: 'mn:a:do:' + a, style: c.danger ? 'danger' : 'success' }, { text: '❌ Нет', callback_data: c.back }]] });
    }
    const doit = /^mn:a:do:(\w+)(?::(\d+))?$/.exec(data);
    if (doit) {
      const a = doit[1];
      let text: string, backTo: string;
      if (a === 'mod') {
        const p = getPending(uid);
        if (!p || p.kind !== 'modconfirm' || !p.data) return show({ text: '⌛ Подтверждение устарело. Начни заново из админ-меню.', kb: [[backBtn('mn:a', '🏠 Админ-меню')]] });
        pending.delete(uid);
        text = await doConfirmed('mod', p.data, uid); backTo = 'mn:a:mod';
      } else {
        if (a !== 'cancel' && !CONFIRM[a]) return [answer(q)];
        text = await doConfirmed(a, doit[2] || '', uid);
        backTo = a === 'cancel' ? 'mn:a:run:queue' : CONFIRM[a].back;
      }
      return show({ text, kb: [[backBtn(backTo)], [backBtn('mn:a', '🏠 Админ-меню')]] });
    }
    const inp = /^mn:a:in:(\w+)$/.exec(data);
    if (inp && INPUTS[inp[1]]?.owner) {
      const spec = INPUTS[inp[1]];
      if (chat_id && message_id) pending.set(uid, { kind: inp[1], at: Date.now(), chatId: chat_id, messageId: message_id, isPhoto, back: spec.back });
      return show({ text: spec.prompt + '\n\n<i>Отмена — кнопка ниже или /start.</i>', kb: [[{ text: '❌ Отмена', callback_data: spec.back }]] });
    }
    return [answer(q)];
  }

  // user area
  if (data === 'mn:uv') { if (!owner || !inPrivate) return [answer(q, 'Недоступно')]; pending.delete(uid); return show(userView(true)); }
  pending.delete(uid);
  const ov = owner && inPrivate;
  if (data === 'mn:u') return show(userView(ov));
  if (data === 'mn:vote') return show({ text: pollHtml() + '\n\n👇 <b>Нажми на вариант</b>', kb: [...voteRowsFn(), [backBtn('mn:u')]] });
  if (data === 'mn:profile') return show({ text: '🏆 <b>Твой профиль</b>\n\n' + h(profileText('tg:' + uid)) + (isXpOptedOut('tg:' + uid) ? '\n\n🚫 XP выключен: /xp on' : ''), kb: [[backBtn('mn:u')]] });
  if (data === 'mn:top' || data === 'mn:topall') {
    const all = data === 'mn:topall';
    const rows = all ? allTimeTop(10).map(r => r.place + '. ' + h(r.name) + ' — ур. ' + r.level + ', ' + r.xp + ' XP') : weeklyTop(10).map(r => r.place + '. ' + h(r.name) + ' — ' + r.weekXp + ' XP');
    return show({ text: (all ? '🏛 <b>Топ за всё время</b>' : '🔥 <b>Топ недели</b>') + '\n\n' + (rows.join('\n') || 'Пока пусто — голосуй и предлагай идеи!'),
      kb: [[{ text: all ? '🔥 Топ недели' : '🏛 За всё время', callback_data: all ? 'mn:top' : 'mn:topall' }], [backBtn('mn:u')]] });
  }
  if (data === 'mn:sub') {
    if (isSubscribed(uid)) unsubscribe(uid); else subscribe(uid, { username: q.from?.username, name: [q.from?.first_name, q.from?.last_name].filter(Boolean).join(' '), source: 'menu' });
    const on = isSubscribed(uid);
    return show(userView(ov), on ? 'Уведомления включены 🔔' : 'Уведомления выключены 🔕');
  }
  if (data === 'mn:help') return show({ text: helpFn(owner && inPrivate), kb: [
    [{ text: '🔮 Предсказание лиса', callback_data: 'mn:fortune' }, { text: '🎄 До Нового года', callback_data: 'mn:ny' }],
    [{ text: '🔗 Связать с Discord', callback_data: 'mn:link' }],
    [backBtn('mn:u')],
  ] });
  if (data === 'mn:fortune') return show({ text: fortuneHtml(uid, name), kb: [[backBtn('mn:help')]] });
  if (data === 'mn:ny') return show({ text: newYearHtml(), kb: [[backBtn('mn:help')]] });
  if (data === 'mn:link') { const code = createLinkCode('tg:' + uid); return show({ text: '🔗 Код для Discord: <code>' + code + '</code>\nНа сервере введи <code>/link code:' + code + '</code> в течение 10 минут. Уровень и XP станут общими.', kb: [[backBtn('mn:help')]] }); }
  if (data === 'mn:idea') {
    if (chat_id && message_id) pending.set(uid, { kind: 'idea', at: Date.now(), chatId: chat_id, messageId: message_id, isPhoto, back: 'mn:u', ownerView: ov });
    return show({ text: INPUTS.idea.prompt, kb: [[{ text: '❌ Отмена', callback_data: 'mn:u' }]] });
  }
  return [answer(q)];
}

// ======================= text input for prompts =======================
/** Handles the next private message after a prompt. Returns calls when consumed, null otherwise. */
export async function menuInput(m: any, ideaNotify: (idea: any) => Call | null): Promise<Call[] | null> {
  const uid = Number(m?.from?.id);
  if (!uid || m?.chat?.type !== 'private') return null;
  const p = getPending(uid);
  if (!p) return null;
  const owner = isTelegramOwner(uid);
  const text = typeof m.text === 'string' ? m.text.trim() : '';
  if (text.startsWith('/')) { pending.delete(uid); return null; } // slash commands always win
  const edit = (s: View): Call => editCall(p.chatId, p.messageId, p.isPhoto, s);
  const send = (t: string): Call => ({ method: 'sendMessage', chat_id: m.chat.id, text: t, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });

  if (p.kind === 'idea') {
    if (!text) return null;
    pending.delete(uid);
    const uname = [m.from?.first_name, m.from?.last_name].filter(Boolean).join(' ') || m.from?.username || String(uid);
    const r = addIdea('tg', 'tg:' + uid, uname, text);
    if (!r.ok) { pending.set(uid, { ...p, at: Date.now() }); return [send('⚠️ ' + h(r.error) + '\nПопробуй ещё раз или нажми «Отмена» в меню.')]; }
    const note = ideaNotify(getIdea(r.id));
    return [edit({ text: '💡 Спасибо за идею! Если её возьмут, она попадёт в голосование 💜', kb: [[backBtn('mn:u', '⬅️ В меню')]] }), ...(note ? [note] : [])];
  }

  // owner-only prompts
  if (!owner) { pending.delete(uid); return null; }
  if (p.kind === 'modconfirm') return null;

  const fwd = m.forward_origin?.type === 'channel' ? m.forward_origin.chat : m.forward_from_chat?.type === 'channel' ? m.forward_from_chat : null;
  if (p.kind === 'linkchannel' && fwd) {
    pending.delete(uid);
    const r = await linkChannel(fwd.id);
    return [edit({ text: r.ok ? r.text : '⚠️ ' + h(r.error), kb: [[backBtn('mn:a:pub')]] })];
  }
  if (!text || !INPUTS[p.kind]) return null;

  if (['ban', 'mute', 'kick'].includes(p.kind)) {
    pending.set(uid, { ...p, kind: 'modconfirm', data: '/' + p.kind + ' ' + text, at: Date.now() });
    const verb = p.kind === 'ban' ? 'Забанить' : p.kind === 'mute' ? 'Замутить' : 'Выгнать (кик)';
    return [edit({ text: '❓ ' + verb + ': <code>' + h(text) + '</code>?', kb: [[{ text: '✅ Да', callback_data: 'mn:a:do:mod', style: 'danger' }, { text: '❌ Нет', callback_data: 'mn:a:mod' }]] })];
  }
  pending.delete(uid);
  let out = '';
  switch (p.kind) {
    case 'unban': out = await modMsg('/unban ' + text, uid); break;
    case 'unmute': out = await modMsg('/unmute ' + text, uid); break;
    case 'whois': out = await modMsg('/whois ' + text, uid); break;
    case 'linkchannel': {
      const arg = text.split(/\s+/)[0];
      const ref = /^-?\d+$/.test(arg) ? Number(arg) : arg.startsWith('@') ? arg : '@' + arg.replace(/^https?:\/\/t\.me\//, '');
      const r = await linkChannel(ref);
      out = r.ok ? r.text : '⚠️ ' + h(r.error);
      break;
    }
    case 'crop': out = await ownerCropCommand('/crop ' + text); break;
    case 'stopwordadd': out = stopCommand('add ' + text); break;
    case 'stopwordrm': out = stopCommand('remove ' + text.replace(/^#/, '')); break;
    case 'badwordadd': out = badwordCommand('add ' + text); break;
    case 'badwordrm': out = badwordCommand('remove ' + text.replace(/^#/, '')); break;
    case 'faqadd': out = (await ownerExtrasCommand('/faq add ' + text, getChannel())) || '—'; break;
    case 'faqrm': out = (await ownerExtrasCommand('/faq remove ' + text.replace(/^#/, ''), getChannel())) || '—'; break;
    case 'modset': out = modCommand('set ' + text.replace(/^set\s+/i, '')); break;
    default: return null;
  }
  return [edit({ text: out, kb: [[backBtn(p.back)], [backBtn('mn:a', '🏠 Админ-меню')]] })];
}

// ======================= graceful fallback =======================
/** Removes custom emoji entities and button icons, keeping the plain emoji. */
export function stripCustomEmoji<T extends Record<string, unknown>>(body: T): T {
  const b: any = { ...body };
  for (const k of ['text', 'caption']) if (typeof b[k] === 'string') b[k] = b[k].replace(/<tg-emoji[^>]*>([\s\S]*?)<\/tg-emoji>/g, '$1');
  const kb = b.reply_markup?.inline_keyboard;
  if (Array.isArray(kb)) b.reply_markup = { ...b.reply_markup, inline_keyboard: kb.map((row: any[]) => row.map(({ icon_custom_emoji_id, ...rest }: any) => rest)) };
  return b;
}
export function hasCustomEmoji(body: Record<string, unknown>): boolean {
  const t = String((body as any).text ?? (body as any).caption ?? '');
  if (t.includes('<tg-emoji')) return true;
  const kb = (body as any).reply_markup?.inline_keyboard;
  return Array.isArray(kb) && kb.some((row: any[]) => row.some(x => x && x.icon_custom_emoji_id));
}

/**
 * Telegram channel features: vote posts with live percentages, pinned "Open Quanty" post,
 * auto-detection of the channel (my_chat_member), and light-touch engagement in the discussion group.
 * Publishing is owner-only. Nothing is ever posted unless the owner asks for it.
 */
import { noteSiteNews } from './site-news.ts';
import { recordChannelArt } from './gallery-channel-import.ts';
import { createHash } from 'node:crypto';
import { db, pollResults, castVote } from './db.ts';
import { sendPollWithFallback } from './votes.ts';
import { telegramArtReaction } from './community.ts';
import { tg, TOKEN } from './tgapi.ts';
import * as sched from './schedule.ts';
import { emitArtPublished, type ArtInfo } from './features.ts';
import { postScheduledArtToX } from './xpost.ts';
import { postScheduledArtToVk } from './vkpost.ts';
import './notify.ts';
import { pollHtml, h, OPT_ICONS } from './format.ts';
import { bilingual } from './i18n.ts';
import { isTelegramOwner, ownerTelegramId } from './auth.ts';
import { logError } from './net.ts';
import { BOT_USERNAME } from './brand.ts';
import { noteChannelPost, noteReactionCount } from './artmeta.ts';
import { onShutdown } from './shutdown.ts';
import { ownerWeekTop } from './weektop.ts';
import { ownerCropCommand } from './crops.ts';
import { ownerDigestCommand } from './owner-digest.ts';
import { noteUpdateChats, guardMessage, onChatMemberUpdate, connectAdminChat, ownerChatsCommand } from './community-chats.ts';
import { moreDm, moreCallback } from './community-more.ts';
import { extrasMessage, extrasChatMember, extrasCallback, ownerExtrasCommand, OWNER_EXTRAS_COMMANDS } from './community-extras.ts';

db.exec(`
CREATE TABLE IF NOT EXISTS channel_posts (
  chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  kind TEXT NOT NULL,              -- poll | pin | comment
  thread_msg_id INTEGER,           -- discussion-group copy of the channel post (for poll/pin)
  last_hash TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, message_id)
);
CREATE TABLE IF NOT EXISTS bot_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  chat_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  thread_id INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL               -- react | reply
);
`);

type Api = (method: string, body?: Record<string, unknown>) => Promise<any>;
let api: Api = tg;
let rng: () => number = Math.random;
export const _setApi = (f: Api) => { api = f; };
export const callApi: Api = (m, b) => api(m, b);
export const _setRng = (f: () => number) => { rng = f; };

// ---------- config in kv ----------
const kvGet = (k: string): string | null => (db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as any)?.v ?? null;
const kvSet = (k: string, v: string) => { db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v); };
const kvDel = (k: string) => { db.prepare('DELETE FROM kv WHERE k = ?').run(k); };

export type ChannelInfo = { id: number; title: string; username: string; discussionId: number | null; canPost: boolean; canEdit: boolean };
export function getChannel(): ChannelInfo | null {
  const id = kvGet('ch.id');
  if (!id) return null;
  const disc = kvGet('ch.disc');
  return { id: Number(id), title: kvGet('ch.title') || '', username: kvGet('ch.username') || '', discussionId: disc ? Number(disc) : null, canPost: kvGet('ch.post') === '1', canEdit: kvGet('ch.edit') === '1' };
}
export function clearChannel() {
  for (const k of ['ch.id', 'ch.title', 'ch.username', 'ch.disc', 'ch.post', 'ch.edit', 'ch.pin']) kvDel(k);
  db.exec('DELETE FROM channel_posts');
}

export const miniAppLink = () => process.env.MINIAPP_LINK || `https://t.me/${BOT_USERNAME}?startapp=vote`;
export const postUrl = (ch: ChannelInfo, messageId: number) => ch.username ? `https://t.me/${ch.username}/${messageId}` : `https://t.me/c/${String(ch.id).replace(/^-100/, '')}/${messageId}`;

const BOT_ID = process.env.TELEGRAM_BOT_ID || TOKEN.split(':')[0] || '';
export const scheduleCtx = (): sched.Ctx => ({
  api: (m, b) => api(m, b), getChannel, miniAppLink, postUrl,
  savePost: (c, m, k) => { savePost(c, m, k); }, ownerId: ownerTelegramId,
  onPublished: info => { emitArtPublished(info); void postScheduledArtToX(info); void postScheduledArtToVk(info); },
});
export const startChannelScheduler = () => sched.startScheduler(scheduleCtx());
export function stopChannelTasks() {
  if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
  sched.stopScheduler();
}
onShutdown(stopChannelTasks, 'channel');
export const runScheduleNow = () => sched.runDue(scheduleCtx());
export function logChannelStatus() {
  const ch = getChannel();
  const q = sched.listQueue();
  console.log(ch ? `[channel] linked: ${ch.id} "${ch.title}" post=${ch.canPost} edit=${ch.canEdit} discussion=${ch.discussionId ?? 'none'}` : '[channel] NOT linked (waiting for my_chat_member, /linkchannel or a forwarded channel post)');
  console.log(`[schedule] queue: ${q.pending.length} pending, ${q.waiting} drafts`);
}

// ---------- keyboards / texts ----------
/** Shared (non-personal) keyboard: live percentages + link to the Mini App (web_app buttons are not allowed in channels). */
export function channelVoteKeyboard() {
  const { options, total } = pollResults();
  const rows: any[][] = options.map((o, i) => {
    const pct = total ? Math.round((o.votes / total) * 100) : 0;
    return [{ text: `${OPT_ICONS[i % OPT_ICONS.length]} ${o.title} · ${pct}% (${o.votes})`, callback_data: `vote:${o.id}` }];
  });
  rows.push([{ text: '🚀 Открыть Mini App', url: miniAppLink() }]);
  return { inline_keyboard: rows };
}
export const votePostText = () => bilingual(
  `${pollHtml('ru')}\n\n👇 <b>Голосуй кнопками ниже</b> — результаты обновляются сразу.`,
  `${pollHtml('en')}\n\n👇 <b>Vote with the buttons below</b> — results update instantly.`,
);
const pinKeyboard = () => ({ inline_keyboard: [[{ text: '🚀 Открыть Quanty', url: miniAppLink() }]] });
export const pinPostText = () => bilingual(
  '💜 <b>Quanty</b>\n\nГолосуй за следующий арт, смотри новинки и результаты — всё в одном Mini App.\n\n👇 Жми кнопку',
  '💜 <b>Quanty</b>\n\nVote for the next art, see new works and results — all in one Mini App.\n\n👇 Tap the button',
);
const hashOf = (...parts: unknown[]) => createHash('sha1').update(JSON.stringify(parts)).digest('hex');

// ---------- posts registry ----------
export const savePost = (chat_id: number, message_id: number, kind: string, hash = '') =>
  db.prepare('INSERT OR REPLACE INTO channel_posts (chat_id, message_id, kind, last_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(chat_id, message_id, kind, hash, Date.now());
const findPost = (chat_id: number, message_id: number) =>
  db.prepare('SELECT * FROM channel_posts WHERE chat_id = ? AND message_id = ?').get(chat_id, message_id) as any;

// ---------- publishing (owner only; callers check) ----------
export type PublishResult = { ok: true; messageId: number; url: string } | { ok: false; error: string };

function precheck(): ChannelInfo | string {
  const ch = getChannel();
  if (!ch) return 'Канал не подключён. Сделай бота админом канала (права: публикация и редактирование сообщений).';
  if (!ch.canPost) return 'У бота нет права «Публикация сообщений» в канале.';
  return ch;
}

export async function publishVotePost(): Promise<PublishResult> {
  const ch = precheck(); if (typeof ch === 'string') return { ok: false, error: ch };
  const text = votePostText(), markup = channelVoteKeyboard();
  const r = await api('sendMessage', { chat_id: ch.id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: markup });
  if (!r.ok) return { ok: false, error: r.description || 'sendMessage failed' };
  const id = Number(r.result.message_id);
  savePost(ch.id, id, 'poll', 'v2:' + hashOf(text, markup));
  emitArtPublished({ kind: 'vote', caption: '', url: postUrl(ch, id) });
  return { ok: true, messageId: id, url: postUrl(ch, id) };
}

/** Native Telegram poll (sendPoll). Owner-initiated. Does not announce a winner. */
export async function publishNativePoll(pollId: number): Promise<PublishResult> {
  const ch = precheck(); if (typeof ch === 'string') return { ok: false, error: ch };
  const r = await sendPollWithFallback((m, b) => api(m, b), ch.id, pollId);
  if (!r.ok) return { ok: false, error: r.error };
  savePost(ch.id, r.messageId, 'tg-poll');
  return { ok: true, messageId: r.messageId, url: postUrl(ch, r.messageId) };
}

export async function publishPinPost(): Promise<PublishResult> {
  const ch = precheck(); if (typeof ch === 'string') return { ok: false, error: ch };
  const r = await api('sendMessage', { chat_id: ch.id, text: pinPostText(), parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: pinKeyboard() });
  if (!r.ok) return { ok: false, error: r.description || 'sendMessage failed' };
  const id = Number(r.result.message_id);
  savePost(ch.id, id, 'pin');
  const old = kvGet('ch.pin');
  const p = await api('pinChatMessage', { chat_id: ch.id, message_id: id, disable_notification: true });
  if (!p.ok) return { ok: false, error: `Пост опубликован, но закрепить не вышло: ${p.description || 'нет права закреплять'}` };
  kvSet('ch.pin', String(id));
  if (old && Number(old) !== id) await api('unpinChatMessage', { chat_id: ch.id, message_id: Number(old) });
  return { ok: true, messageId: id, url: postUrl(ch, id) };
}

// ---------- live refresh ----------
const MIN_REFRESH_GAP_MS = 2000;
let lastRefresh = 0, refreshTimer: NodeJS.Timeout | null = null;

/** Re-render all vote posts / vote comments (skips unchanged ones, drops deleted ones). */
export async function refreshChannelPosts(): Promise<number> {
  lastRefresh = Date.now();
  const rows = db.prepare(`SELECT * FROM channel_posts WHERE kind IN ('poll','comment') ORDER BY created_at DESC LIMIT 8`).all() as any[];
  let edited = 0;
  const text = votePostText(), markup = channelVoteKeyboard();
  for (const row of rows) {
    const isPoll = row.kind === 'poll';
    // Legacy (pre-bilingual) poll posts: refresh buttons only, never rewrite the published body.
    const legacy = isPoll && !String(row.last_hash).startsWith('v2:');
    const hash = legacy ? 'legacy:' + hashOf(markup) : isPoll ? 'v2:' + hashOf(text, markup) : hashOf(markup);
    if (hash === row.last_hash) continue;
    const r = (isPoll && !legacy)
      ? await api('editMessageText', { chat_id: row.chat_id, message_id: row.message_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: markup })
      : await api('editMessageReplyMarkup', { chat_id: row.chat_id, message_id: row.message_id, reply_markup: markup });
    const desc = String(r.description || '');
    if (r.ok || /not modified/i.test(desc)) {
      db.prepare('UPDATE channel_posts SET last_hash = ? WHERE chat_id = ? AND message_id = ?').run(hash, row.chat_id, row.message_id);
      if (r.ok) edited++;
    } else if (/not found|MESSAGE_ID_INVALID|can't be edited/i.test(desc)) {
      db.prepare('DELETE FROM channel_posts WHERE chat_id = ? AND message_id = ?').run(row.chat_id, row.message_id);
    }
  }
  return edited;
}
/** Debounced: at most one refresh per MIN_REFRESH_GAP_MS, trailing edge guaranteed. */
export function scheduleChannelRefresh() {
  if (refreshTimer || !getChannel()) return;
  const wait = Math.max(0, MIN_REFRESH_GAP_MS - (Date.now() - lastRefresh));
  refreshTimer = setTimeout(() => { refreshTimer = null; refreshChannelPosts().catch(e => logError('channel', e)); }, wait);
  refreshTimer.unref?.();
}

// ---------- engagement policy ----------
const PHRASES = [
  'Спасибо, что заглянул! 💜', 'Кванти всё заметил ✨', 'Приятно читать такое 🦊', 'Классный вайб, держим курс на новый арт 🎨',
  'Хорошая мысль! Передам Кванти 💫', 'Вот это энергия ⚡️', 'Ты в команде Кванти 🫶',
];
const VOTE_NUDGE = 'Не забудь проголосовать за следующий арт 🗳';
const REACTIONS = ['❤', '🔥', '🥰', '😍', '🤩', '💯', '👏', '🎉', '⚡', '🦄', '💘', '😎'];

export const LIMITS = {
  reactPerHour: 30, replyPerHour: 4,
  replyUserGapMs: 30 * 60_000, reactUserGapMs: 60_000,
  replyThreadMax: 5, replyThreadGapMs: 3 * 60_000,
  pReact: 0.7, pReply: 0.25, minTextLen: 3,
};
const countSince = (kind: string, sinceMs: number, extra = '', args: unknown[] = []) =>
  Number((db.prepare(`SELECT COUNT(*) AS c FROM bot_actions WHERE kind = ? AND ts > ? ${extra}`).get(kind, sinceMs, ...args as any[]) as any).c);
const lastTs = (kind: string, extra: string, args: unknown[]) =>
  Number((db.prepare(`SELECT COALESCE(MAX(ts), 0) AS t FROM bot_actions WHERE kind = ? ${extra}`).get(kind, ...args as any[]) as any).t);
const logAction = (kind: string, chat_id: number, user_id: number, thread_id: number, now: number) =>
  db.prepare('INSERT INTO bot_actions (ts, chat_id, user_id, thread_id, kind) VALUES (?, ?, ?, ?, ?)').run(now, chat_id, user_id, thread_id, kind);
const pick = <T>(a: T[]) => a[Math.min(a.length - 1, Math.floor(rng() * a.length))];

export type CommentPlan = { react?: string; reply?: string };
/** Decide what to do with a comment. Pure given the DB state, `now` and the rng. Respects all limits. */
export function planCommentActions(userId: number, chatId: number, threadId: number, text: string, now: number): CommentPlan {
  const plan: CommentPlan = {};
  if (text.trim().length < LIMITS.minTextLen) return plan;
  const hour = now - 3_600_000;
  if (rng() < LIMITS.pReact
    && countSince('react', hour) < LIMITS.reactPerHour
    && now - lastTs('react', 'AND user_id = ? AND thread_id = ?', [userId, threadId]) > LIMITS.reactUserGapMs) plan.react = pick(REACTIONS);
  if (rng() < LIMITS.pReply
    && countSince('reply', hour) < LIMITS.replyPerHour
    && now - lastTs('reply', 'AND user_id = ?', [userId]) > LIMITS.replyUserGapMs
    && now - lastTs('reply', 'AND thread_id = ?', [threadId]) > LIMITS.replyThreadGapMs
    && countSince('reply', 0, 'AND thread_id = ?', [threadId]) < LIMITS.replyThreadMax) plan.reply = rng() < 0.4 ? VOTE_NUDGE : pick(PHRASES);
  return plan;
}

// ---------- update handling ----------
const dm = (text: string, extra: Record<string, unknown> = {}) => {
  const owner = ownerTelegramId();
  return owner ? api('sendMessage', { chat_id: owner, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra }) : Promise.resolve({ ok: false });
};

function rightsLine(m: any) {
  const yes = (v: any) => (v ? '✅' : '❌');
  return `${yes(m.can_post_messages)} публикация сообщений\n${yes(m.can_edit_messages)} редактирование сообщений (нужно для живых процентов и закрепа)`;
}

/** Save the channel and return a summary for the owner. */
async function connectChannel(chat: any, member: any): Promise<string> {
  kvSet('ch.id', String(chat.id)); kvSet('ch.title', chat.title || ''); kvSet('ch.username', chat.username || '');
  kvSet('ch.post', member.can_post_messages || member.status === 'creator' ? '1' : '0');
  kvSet('ch.edit', member.can_edit_messages || member.status === 'creator' ? '1' : '0');
  let disc = '';
  const info = await api('getChat', { chat_id: chat.id });
  const linked = info.ok ? info.result?.linked_chat_id : null;
  if (linked) {
    kvSet('ch.disc', String(linked));
    const gm = await api('getChatMember', { chat_id: linked, user_id: Number(BOT_ID) });
    const isAdmin = gm.ok && ['administrator', 'creator'].includes(gm.result?.status);
    disc = gm.ok
      ? (isAdmin ? '\n💬 Группа обсуждения подключена, бот там админ — видит все комментарии ✅' : '\n💬 Группа обсуждения найдена, но бот там не админ: сделай его админом (или выключи Group Privacy в BotFather).')
      : '\n💬 Группа обсуждения найдена, но бота там нет — добавь его в группу админом.';
  } else { kvDel('ch.disc'); disc = '\n💬 Группы обсуждения у канала нет (комментарии не обрабатываются).'; }
  console.log(`[channel] connected ${chat.id}`);
  return `📣 <b>Канал подключён:</b> ${h(chat.title || chat.id)}\n\nПрава бота:\n${rightsLine(member)}${disc}\n\n/postvote — голосование · /pin — закреп · /queue — очередь постов\nПришли фото с подписью — запланирую публикацию.`;
}

/** Fallback when my_chat_member was missed: look the channel up and verify the bot is an admin there. */
export async function linkChannel(ref: string | number): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const info = await api('getChat', { chat_id: ref });
  if (!info.ok) return { ok: false, error: `Не нашёл канал ${ref}: ${info.description || 'нет доступа'}. Для приватного канала перешли боту любой пост из него.` };
  const chat = info.result;
  if (chat.type !== 'channel') return { ok: false, error: 'Это не канал (нужен именно канал, не группа).' };
  const me = await api('getChatMember', { chat_id: chat.id, user_id: Number(BOT_ID) });
  if (!me.ok || !['administrator', 'creator'].includes(me.result?.status)) return { ok: false, error: `Бот не администратор канала «${chat.title}». Добавь @${BOT_USERNAME} админом (публикация и редактирование сообщений) и повтори.` };
  return { ok: true, text: await connectChannel(chat, me.result) };
}

async function onMyChatMember(u: any): Promise<boolean> {
  const e = u.my_chat_member; const chat = e.chat; const nm = e.new_chat_member || {};
  const byOwner = isTelegramOwner(e.from?.id);
  const active = ['administrator', 'creator'].includes(nm.status);
  if (chat.type === 'channel') {
    if (active) {
      if (!byOwner) { console.log(`[channel] ignoring channel ${chat.id}: added by non-owner`); return true; }
      await dm(await connectChannel(chat, nm));
    } else if (['left', 'kicked'].includes(nm.status) && getChannel()?.id === chat.id) {
      clearChannel();
      await dm(`⚠️ Бота убрали из канала <b>${h(chat.title || chat.id)}</b>. Подключение сброшено.`);
    }
    return true;
  }
  if (chat.type === 'group' || chat.type === 'supergroup') {
    if (!byOwner || !['member', 'administrator'].includes(nm.status)) return true;
    const ch = getChannel();
    if (!ch) { await dm('💬 Бота добавили в группу, но канал ещё не подключён. Сначала сделай бота админом канала.'); return true; }
    const info = await api('getChat', { chat_id: ch.id });
    if (info.ok && info.result?.linked_chat_id === chat.id) {
      kvSet('ch.disc', String(chat.id));
      await dm(`💬 <b>Группа обсуждения подключена:</b> ${h(chat.title || chat.id)}\n${nm.status === 'administrator' ? '✅ бот админ — видит все комментарии' : '⚠️ сделай бота админом группы (или выключи Group Privacy в BotFather), чтобы он видел комментарии'}`);
    } else await dm(`ℹ️ Группа <b>${h(chat.title || chat.id)}</b> не привязана к каналу ${h(ch.title)} — комментарии там обрабатываться не будут.`);
    return true;
  }
  return false; // private chats: user blocked/unblocked the bot
}

async function onOwnerCommand(m: any): Promise<boolean> {
  const cmd = String(m.text || '').trim().split(/\s+/)[0].split('@')[0].toLowerCase();
  if (!['/channel', '/postvote', '/pin', '/linkchannel', '/weektop', '/crop', '/digest', '/adminchat', '/groupsetup', '/chats', ...OWNER_EXTRAS_COMMANDS].includes(cmd)) return false;
  const chat_id = m.chat.id;
  const say = (text: string) => api('sendMessage', { chat_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
  if (cmd === '/crop') {
    await say(await ownerCropCommand(String(m.text || '')));
    return true;
  }
  if (OWNER_EXTRAS_COMMANDS.includes(cmd)) {
    const out = await ownerExtrasCommand(String(m.text || ''), getChannel());
    if (out) { await say(out); return true; }
  }
  if (cmd === '/adminchat' || cmd === '/groupsetup' || cmd === '/chats') {
    await say(await ownerChatsCommand(cmd));
    return true;
  }
  if (cmd === '/digest') {
    await say(await ownerDigestCommand());
    return true;
  }
  if (cmd === '/weektop') {
    await say(await ownerWeekTop(String(m.text || '')));
    return true;
  }
  if (cmd === '/linkchannel') {
    const arg = String(m.text).trim().split(/\s+/)[1] || '';
    if (!arg) { await say('Использование: <code>/linkchannel @username</code> (или числовой id). Для приватного канала — просто перешли мне любой пост из него.'); return true; }
    const ref = /^-?\d+$/.test(arg) ? Number(arg) : arg.startsWith('@') ? arg : '@' + arg.replace(/^https?:\/\/t\.me\//, '');
    const r = await linkChannel(ref);
    await say(r.ok ? r.text : `⚠️ ${h(r.error)}`);
    return true;
  }
  if (cmd === '/channel') {
    const ch = getChannel();
    if (!ch) { await say('📣 <b>Канал не подключён</b>\n\nДобавь @' + BOT_USERNAME + ' админом канала (права: <i>публикация сообщений</i> и <i>редактирование сообщений</i>) — я сам определю канал. Если уже добавил: <code>/linkchannel @username</code> или перешли мне любой пост из канала.'); return true; }
    const n = (k: string) => Number((db.prepare('SELECT COUNT(*) c FROM channel_posts WHERE kind = ?').get(k) as any).c);
    await say(`📣 <b>${h(ch.title)}</b>${ch.username ? ` (@${h(ch.username)})` : ''}\n${ch.canPost ? '✅' : '❌'} публикация · ${ch.canEdit ? '✅' : '❌'} редактирование\n💬 Обсуждение: ${ch.discussionId ? 'подключено' : 'нет'}\n🗳 Постов с голосованием: ${n('poll')}\n\n/postvote — опубликовать голосование\n/pin — закрепить «Открыть Quanty»\n/queue — очередь публикаций`);
    return true;
  }
  const r = cmd === '/postvote' ? await publishVotePost() : await publishPinPost();
  await say(r.ok ? `✅ Опубликовано: ${r.url}` : `⚠️ ${h(r.error)}`);
  return true;
}

async function onVoteCallback(q: any): Promise<boolean> {
  const m = /^vote:(\d+)$/.exec(q.data || '');
  const msg = q.message;
  if (!m || !msg || !findPost(msg.chat.id, msg.message_id)) return false;
  const name = [q.from.first_name, q.from.last_name].filter(Boolean).join(' ');
  const ok = castVote(`tg:${q.from.id}`, Number(m[1]), name);
  const title = pollResults().options.find(o => o.id === Number(m[1]))?.title || '';
  await api('answerCallbackQuery', { callback_query_id: q.id, text: ok ? `Голос за «${title}» учтён ✅ Можно передумать — нажми другой вариант.` : 'Вариант не найден', show_alert: false });
  if (ok) scheduleChannelRefresh();
  return true;
}

async function onDiscussionMessage(m: any, now: number): Promise<boolean> {
  const ch = getChannel();
  if (!ch) return false;
  // 1) auto-forwarded copy of one of OUR channel posts -> first comment
  if (m.is_automatic_forward && m.forward_origin?.type === 'channel' && m.forward_origin.chat?.id === ch.id) {
    const post = findPost(ch.id, m.forward_origin.message_id);
    if (!post) return true;
    if (ch.discussionId !== m.chat.id) kvSet('ch.disc', String(m.chat.id));
    db.prepare('UPDATE channel_posts SET thread_msg_id = ? WHERE chat_id = ? AND message_id = ?').run(m.message_id, ch.id, post.message_id);
    if (['poll', 'pin', 'art'].includes(post.kind)) {
      const isPoll = post.kind === 'poll';
      const r = await api('sendMessage', {
        chat_id: m.chat.id, reply_to_message_id: m.message_id, parse_mode: 'HTML', link_preview_options: { is_disabled: true },
        text: isPoll
          ? bilingual('🗳 <b>Голосуй прямо здесь</b> — результаты общие с каналом и Mini App 💜', '🗳 <b>Vote right here</b> — results are shared with the channel and the Mini App 💜')
          : post.kind === 'art'
            ? bilingual('🎨 Новый арт! Голосуй за следующий в Mini App 👇', '🎨 New art! Vote for the next one in the Mini App 👇')
            : bilingual('💜 Открывай Quanty — голосование и новинки внутри 👇', '💜 Open Quanty — votes and new works are inside 👇'),
        reply_markup: isPoll ? channelVoteKeyboard() : pinKeyboard(),
      });
      if (r.ok && isPoll) savePost(m.chat.id, Number(r.result.message_id), 'comment', hashOf(channelVoteKeyboard()));
    }
    return true;
  }
  if (ch.discussionId !== m.chat.id) return false;
  // 2) a comment under one of our posts
  if (m.from?.is_bot || m.sender_chat || m.is_automatic_forward || !m.from) return true;
  const text = String(m.text || m.caption || '');
  if (!text || text.startsWith('/')) return true;
  const threadId = Number(m.message_thread_id || m.reply_to_message?.message_id || 0);
  const known = threadId && db.prepare('SELECT 1 FROM channel_posts WHERE thread_msg_id = ?').get(threadId);
  if (!known) return true;
  const plan = planCommentActions(m.from.id, m.chat.id, threadId, text, now);
  if (plan.react) {
    const r = await api('setMessageReaction', { chat_id: m.chat.id, message_id: m.message_id, reaction: [{ type: 'emoji', emoji: plan.react }] });
    if (r.ok) logAction('react', m.chat.id, m.from.id, threadId, now);
  }
  if (plan.reply) {
    const r = await api('sendMessage', { chat_id: m.chat.id, reply_to_message_id: m.message_id, text: plan.reply, allow_sending_without_reply: true });
    if (r.ok) logAction('reply', m.chat.id, m.from.id, threadId, now);
  }
  return true;
}

/** Returns true when the update was consumed by channel logic. */
export async function handleChannelUpdate(u: any, now = Date.now()): Promise<boolean> {
  try {
    noteUpdateChats(u, now);
    if (u.chat_member) { await onChatMemberUpdate(u.chat_member, getChannel()?.id ?? null, now); await extrasChatMember(u.chat_member, now); return true; }
    if (u.my_chat_member) return await onMyChatMember(u);
    if (u.channel_post || u.edited_channel_post) { const post = u.channel_post || u.edited_channel_post; noteChannelPost(post); noteSiteNews(post, getChannel()?.id); if (u.channel_post) recordChannelArt(u.channel_post); return true; }
    if (u.message_reaction_count) { noteReactionCount(u.message_reaction_count); return true; }
    if (u.message_reaction) { telegramArtReaction(u.message_reaction, now); return true; } // XP for reactions on art posts
    if (u.callback_query) {
      if (isTelegramOwner(u.callback_query.from?.id) && await sched.onScheduleCallback(u.callback_query, scheduleCtx(), now)) return true;
      if (await extrasCallback(u.callback_query)) return true;
      if (await moreCallback(u.callback_query)) return true;
      return await onVoteCallback(u.callback_query);
    }
    const m = u.message;
    if (!m) return false;
    if (m.chat.type === 'private') {
      if (await moreDm(m, now)) return true;
      if (!isTelegramOwner(m.from?.id)) return false;
      const fwd = m.forward_origin?.type === 'channel' ? m.forward_origin.chat : m.forward_from_chat?.type === 'channel' ? m.forward_from_chat : null;
      if (fwd) { const r = await linkChannel(fwd.id); await api('sendMessage', { chat_id: m.chat.id, text: r.ok ? r.text : `⚠️ ${h(r.error)}`, parse_mode: 'HTML', link_preview_options: { is_disabled: true } }); return true; }
      if (m.photo) return await sched.onOwnerPhoto(m, scheduleCtx());
      if (await onOwnerCommand(m)) return true;
      return await sched.onOwnerText(m, scheduleCtx(), now);
    }
    if (m.chat.type === 'group' || m.chat.type === 'supergroup') {
      if (/^\/adminchat(@\w+)?(\s|$)/i.test(String(m.text || '')) && isTelegramOwner(m.from?.id)) {
        const note = await connectAdminChat(m.chat, m.from.id);
        if (note) await api('sendMessage', { chat_id: m.chat.id, text: note, reply_to_message_id: m.message_id, allow_sending_without_reply: true });
        return true;
      }
      if (await guardMessage(m, now)) return true;
      if (await extrasMessage(m, getChannel(), now)) return true;
      return await onDiscussionMessage(m, now);
    }
  } catch (e) { logError('channel', e); return true; }
  return false;
}

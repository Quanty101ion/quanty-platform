/**
 * Owner stats panel: subscribers, reach and reactions across channels — only numbers an API or our own
 * database actually returned. Anything we cannot measure is `null` with a reason ("нет данных"), never a guess.
 *
 * Sources:
 * - Telegram channel: getChatMemberCount (bot is a channel admin). Views/reactions of our art posts come from
 *   channel_post / message_reaction_count updates already stored in published_arts (Bot API has no history).
 * - Telegram bot: notification subscribers and Mini App profiles from SQLite.
 * - Discord: guild member count from the connected bot; reactions on cross-posted arts (published_arts).
 * - Mini App gallery: likes, reactions, comments from SQLite.
 * - X: followers/posts via GET /2/users/me (public_metrics) with the X_API_* keys, if set.
 * - VK: members_count via groups.getById with VK_GROUP_TOKEN, if set.
 * - Instagram: followers_count via graph.instagram.com/me with INSTAGRAM_ACCESS_TOKEN, if set.
 * A snapshot of the measured numbers is kept per day (stats_snapshots) to show growth. No secret is logged.
 */
import { randomBytes } from 'node:crypto';
import { db } from './db.ts';
import { getChannel, callApi } from './channel.ts';
import { discordAdmin, discordEnabled } from './discord.ts';
import { subscriberCount } from './features.ts';
import { oauth1Header, xConfig } from './weektop.ts';
import { errText, redact } from './net.ts';
import { onShutdown } from './shutdown.ts';
import { generalChatId, ENGLISH_CHAT_ID } from './community-chats.ts';

db.exec(`CREATE TABLE IF NOT EXISTS stats_snapshots (
  day TEXT NOT NULL,
  metric TEXT NOT NULL,
  value INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  PRIMARY KEY (day, metric)
)`);

export const TZ_OFFSET_MS = 5 * 3_600_000;
export const dayKey = (ms: number) => new Date(ms + TZ_OFFSET_MS).toISOString().slice(0, 10);

export type Metric = { value: number | null; note?: string };
export type Channel = { key: string; title: string; connected: boolean; metrics: Record<string, Metric>; note?: string };
export type Overview = {
  generatedAt: string; tz: string; periodDays: number;
  channels: Channel[];
  growth: Record<string, { now: number; d7: number | null; d30: number | null }>;
  notes: string[];
};

const NO_DATA = (note: string): Metric => ({ value: null, note });
const val = (v: unknown): Metric => (typeof v === 'number' && Number.isFinite(v) ? { value: Math.round(v) } : NO_DATA('нет данных'));

type Fetch = typeof fetch;
let fetchImpl: Fetch = (input, init) => fetch(input, init);
type TgApi = (method: string, body?: Record<string, unknown>) => Promise<any>;
let tgApi: TgApi = (m, b) => callApi(m, b);
let dcStatus: () => Promise<any> = async () => { const a = discordAdmin(); return a ? a.status() : null; };
let nowFn = () => Date.now();
/** Tests replace the outside world. null restores the real one. */
export function _setStatsDeps(d: { fetch?: Fetch | null; tg?: TgApi | null; discord?: (() => Promise<any>) | null; now?: (() => number) | null } | null) {
  fetchImpl = d?.fetch || ((input, init) => fetch(input, init));
  tgApi = d?.tg || ((m, b) => callApi(m, b));
  dcStatus = d?.discord || (async () => { const a = discordAdmin(); return a ? a.status() : null; });
  nowFn = d?.now || (() => Date.now());
  cache = null;
}

const hasTable = (n: string) => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(n);
const count = (sql: string, ...args: any[]) => Number((db.prepare(sql).get(...args) as any)?.c ?? 0);

async function telegram(since: number): Promise<Channel> {
  const ch = getChannel();
  const metrics: Record<string, Metric> = {};
  let note: string | undefined;
  if (!ch) { metrics.subscribers = NO_DATA('канал не привязан'); note = 'канал не привязан к боту'; }
  else if (!process.env.TELEGRAM_BOT_TOKEN) metrics.subscribers = NO_DATA('нужен TELEGRAM_BOT_TOKEN');
  else {
    try {
      const r = await tgApi('getChatMemberCount', { chat_id: ch.id });
      metrics.subscribers = r?.ok ? val(Number(r.result)) : NO_DATA(`Telegram: ${String(r?.description || 'ошибка').slice(0, 80)}`);
    } catch (e) { metrics.subscribers = NO_DATA(redact(errText(e)).slice(0, 80)); }
  }
  if (hasTable('published_arts')) {
    const r = db.prepare(`SELECT COUNT(*) posts, COUNT(tg_views) wv, SUM(tg_views) views, COUNT(tg_reactions) wr, SUM(tg_reactions) reacts
      FROM published_arts WHERE status = 'published' AND ts >= ?`).get(since) as any;
    metrics.posts = val(Number(r.posts));
    metrics.views = Number(r.wv) ? { value: Number(r.views), note: `по ${r.wv} из ${r.posts} постов (просмотры приходят от Telegram только при правке/пересылке поста)` } : NO_DATA('Telegram ещё не прислал просмотры');
    metrics.reactions = Number(r.wr) ? { value: Number(r.reacts), note: `по ${r.wr} из ${r.posts} постов` } : NO_DATA('реакций пока не было или Telegram их не прислал');
  }
  return { key: 'telegram', title: ch?.title ? `Telegram · ${ch.title}` : 'Telegram-канал', connected: !!ch, metrics, note };
}

function bot(since: number): Channel {
  const metrics: Record<string, Metric> = {
    notifySubscribers: val(subscriberCount()),
    miniAppProfiles: hasTable('profiles') ? val(count(`SELECT COUNT(*) c FROM profiles WHERE user_key LIKE 'tg:%'`)) : NO_DATA('нет данных'),
  };
  if (hasTable('gallery_likes')) metrics.likes = val(count('SELECT COUNT(*) c FROM gallery_likes WHERE created_at >= ?', since));
  if (hasTable('gallery_reactions')) metrics.reactions = val(count('SELECT COUNT(*) c FROM gallery_reactions WHERE created_at >= ?', since));
  if (hasTable('gallery_comments')) metrics.comments = val(count('SELECT COUNT(*) c FROM gallery_comments WHERE created_at >= ?', since));
  return { key: 'bot', title: 'Бот @Quanty101bot и Mini App', connected: true, metrics };
}

async function discord(since: number): Promise<Channel> {
  const metrics: Record<string, Metric> = {};
  let connected = false;
  if (!discordEnabled()) metrics.members = NO_DATA('нет DISCORD_BOT_TOKEN');
  else {
    try {
      const s = await dcStatus();
      connected = !!s;
      metrics.members = s?.guild ? val(s.guild.members) : NO_DATA('бот Discord не на связи');
    } catch (e) { metrics.members = NO_DATA(redact(errText(e)).slice(0, 80)); }
  }
  if (hasTable('published_arts')) {
    const r = db.prepare(`SELECT SUM(discord = 'sent') posts, COUNT(discord_reactions) wr, SUM(discord_reactions) reacts FROM published_arts WHERE status = 'published' AND ts >= ?`).get(since) as any;
    metrics.posts = val(Number(r.posts || 0));
    metrics.reactions = Number(r.wr) ? { value: Number(r.reacts), note: `по ${r.wr} постам (обновляются кнопкой «Обновить реакции» в статистике публикаций)` } : NO_DATA('реакции ещё не запрашивались');
  }
  metrics.views = NO_DATA('у сообщений Discord нет просмотров');
  return { key: 'discord', title: 'Discord', connected, metrics };
}

const EKB_DAY = (ms: number) => Math.floor((ms + TZ_OFFSET_MS) / 86_400_000);
/** Messages and active people of one community chat from CHAT_ACTIVITY counts (act_daily, kept 30 days), days in (from, to]. */
export function chatActivity(chatId: number, from: number, to: number): { messages: number; active: number } | null {
  if (!hasTable('act_daily')) return null;
  const r = db.prepare('SELECT COALESCE(SUM(n), 0) m, COUNT(DISTINCT user_id) a FROM act_daily WHERE chat_id = ? AND day > ? AND day <= ?').get(chatId, EKB_DAY(from), EKB_DAY(to)) as any;
  return { messages: Number(r?.m || 0), active: Number(r?.a || 0) };
}
/** The Russian general chat and the English chat, separately: members (getChatMemberCount) and activity. */
async function communityChat(which: 'ru' | 'en', since: number): Promise<Channel> {
  const key = which === 'ru' ? 'chat_ru' : 'chat_en';
  const title = which === 'ru' ? 'Русский чат / Russian chat' : 'Английский чат / English chat';
  const id = which === 'ru' ? generalChatId() : ENGLISH_CHAT_ID;
  const metrics: Record<string, Metric> = {};
  if (!id) return { key, title, connected: false, metrics: { members: NO_DATA('чат не определён') } };
  if (!process.env.TELEGRAM_BOT_TOKEN) metrics.members = NO_DATA('нужен TELEGRAM_BOT_TOKEN');
  else {
    try {
      const r = await tgApi('getChatMemberCount', { chat_id: id });
      metrics.members = r?.ok ? val(Number(r.result)) : NO_DATA(`Telegram: ${String(r?.description || 'ошибка').slice(0, 80)}`);
    } catch (e) { metrics.members = NO_DATA(redact(errText(e)).slice(0, 80)); }
  }
  const act = chatActivity(id, since, nowFn());
  const off = !/^(1|true|yes|on)$/i.test(String(process.env.CHAT_ACTIVITY ?? '').trim());
  metrics.messages = act ? { value: act.messages, ...(off ? { note: 'CHAT_ACTIVITY выключен: новые сообщения не считаются' } : { note: 'счётчик CHAT_ACTIVITY, хранится 30 дней' }) } : NO_DATA('счётчик активности ещё не создан');
  metrics.active = act ? { value: act.active } : NO_DATA('нет данных');
  return { key, title, connected: metrics.members.value != null, metrics };
}

async function x(): Promise<Channel> {
  const creds = xConfig();
  if (!creds) return { key: 'x', title: 'X @Quanty_101_ion', connected: false, metrics: { followers: NO_DATA('нет ключей X API (X_API_*)') } };
  const url = 'https://api.x.com/2/users/me';
  const query = { 'user.fields': 'public_metrics' };
  try {
    const res = await fetchImpl(`${url}?user.fields=public_metrics`, {
      redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { authorization: oauth1Header({ method: 'GET', url, consumerKey: creds.key, consumerSecret: creds.secret, token: creds.token, tokenSecret: creds.tokenSecret, nonce: randomBytes(16).toString('hex'), timestamp: String(Math.floor(nowFn() / 1000)), extra: query }) },
    });
    const j: any = await res.json().catch(() => null);
    if (!res.ok) return { key: 'x', title: 'X @Quanty_101_ion', connected: false, metrics: { followers: NO_DATA(`X API: HTTP ${res.status}`) } };
    const m = j?.data?.public_metrics || {};
    return {
      key: 'x', title: `X @${j?.data?.username || 'Quanty_101_ion'}`, connected: true,
      metrics: { followers: val(m.followers_count), posts: val(m.tweet_count), likesGiven: val(m.like_count), views: NO_DATA('охват постов в этом тарифе API не запрашивается') },
    };
  } catch (e) { return { key: 'x', title: 'X @Quanty_101_ion', connected: false, metrics: { followers: NO_DATA(redact(errText(e)).slice(0, 80)) } }; }
}

async function vk(): Promise<Channel> {
  const token = String(process.env.VK_GROUP_TOKEN || '').trim();
  const group = String(process.env.VK_GROUP_ID || 'quanty__family').trim();
  if (!token) return { key: 'vk', title: 'VK «Quanty family»', connected: false, metrics: { members: NO_DATA('нет VK_GROUP_TOKEN') } };
  try {
    const u = new URL('https://api.vk.ru/method/groups.getById');
    u.searchParams.set('group_id', group); u.searchParams.set('fields', 'members_count'); u.searchParams.set('v', '5.199');
    const res = await fetchImpl(u, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ access_token: token }).toString() });
    const j: any = await res.json().catch(() => null);
    if (j?.error) return { key: 'vk', title: 'VK «Quanty family»', connected: false, metrics: { members: NO_DATA(`VK: ${String(j.error.error_msg || 'ошибка').slice(0, 80)}`) } };
    const g = j?.response?.groups?.[0] ?? (Array.isArray(j?.response) ? j.response[0] : null);
    return { key: 'vk', title: `VK «${g?.name || 'Quanty family'}»`, connected: !!g, metrics: { members: val(g?.members_count), views: NO_DATA('охват VK требует stats.get с токеном администратора') } };
  } catch (e) { return { key: 'vk', title: 'VK «Quanty family»', connected: false, metrics: { members: NO_DATA(redact(errText(e)).slice(0, 80)) } }; }
}

async function instagram(): Promise<Channel> {
  const token = String(process.env.INSTAGRAM_ACCESS_TOKEN || '').trim();
  if (!token) return { key: 'instagram', title: 'Instagram @quanty_101_ion', connected: false, metrics: { followers: NO_DATA('нет INSTAGRAM_ACCESS_TOKEN (нужен профессиональный аккаунт)') } };
  try {
    const u = new URL('https://graph.instagram.com/me');
    u.searchParams.set('fields', 'username,followers_count,media_count');
    const res = await fetchImpl(u, { redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { authorization: `Bearer ${token}` } });
    const j: any = await res.json().catch(() => null);
    if (!res.ok || j?.error) return { key: 'instagram', title: 'Instagram @quanty_101_ion', connected: false, metrics: { followers: NO_DATA(`Instagram: HTTP ${res.status}`) } };
    return { key: 'instagram', title: `Instagram @${j?.username || 'quanty_101_ion'}`, connected: true, metrics: { followers: val(j?.followers_count), posts: val(j?.media_count) } };
  } catch (e) { return { key: 'instagram', title: 'Instagram @quanty_101_ion', connected: false, metrics: { followers: NO_DATA(redact(errText(e)).slice(0, 80)) } }; }
}

/** Metrics worth a daily snapshot (audience size). */
const SNAP: [string, string][] = [['telegram', 'subscribers'], ['bot', 'notifySubscribers'], ['bot', 'miniAppProfiles'], ['discord', 'members'], ['x', 'followers'], ['vk', 'members'], ['instagram', 'followers'], ['chat_ru', 'members'], ['chat_en', 'members']];

function snapshot(channels: Channel[], now: number) {
  const day = dayKey(now);
  for (const [c, m] of SNAP) {
    const v = channels.find(x => x.key === c)?.metrics[m]?.value;
    if (typeof v !== 'number') continue;
    db.prepare(`INSERT INTO stats_snapshots (day, metric, value, ts) VALUES (?, ?, ?, ?)
      ON CONFLICT(day, metric) DO UPDATE SET value = excluded.value, ts = excluded.ts`).run(day, `${c}.${m}`, v, now);
  }
}
function growth(channels: Channel[], now: number) {
  const out: Overview['growth'] = {};
  const at = (metric: string, days: number) => {
    const r = db.prepare('SELECT value FROM stats_snapshots WHERE metric = ? AND day <= ? ORDER BY day DESC LIMIT 1').get(metric, dayKey(now - days * 86_400_000)) as any;
    return r ? Number(r.value) : null;
  };
  for (const [c, m] of SNAP) {
    const v = channels.find(x => x.key === c)?.metrics[m]?.value;
    if (typeof v !== 'number') continue;
    const key = `${c}.${m}`;
    const d7 = at(key, 7); const d30 = at(key, 30);
    out[key] = { now: v, d7: d7 == null ? null : v - d7, d30: d30 == null ? null : v - d30 };
  }
  return out;
}

let cache: { at: number; days: number; data: Overview } | null = null;
const CACHE_MS = 5 * 60_000;

/** Collect everything. Cached 5 minutes (`refresh` skips the cache). Never throws for one broken source. */
export async function statsOverview(opts: { days?: number; refresh?: boolean } = {}): Promise<Overview> {
  const days = Math.min(90, Math.max(1, Math.floor(Number(opts.days) || 30)));
  const now = nowFn();
  if (!opts.refresh && cache && cache.days === days && now - cache.at < CACHE_MS) return cache.data;
  const since = now - days * 86_400_000;
  const settle = async (f: () => Promise<Channel>, key: string, title: string): Promise<Channel> => {
    try { return await f(); } catch (e) { return { key, title, connected: false, metrics: { value: NO_DATA(redact(errText(e)).slice(0, 80)) } }; }
  };
  const channels = await Promise.all([
    settle(() => telegram(since), 'telegram', 'Telegram-канал'),
    settle(async () => bot(since), 'bot', 'Бот и Mini App'),
    settle(() => discord(since), 'discord', 'Discord'),
    settle(() => x(), 'x', 'X'),
    settle(() => vk(), 'vk', 'VK'),
    settle(() => instagram(), 'instagram', 'Instagram'),
    settle(() => communityChat('ru', since), 'chat_ru', 'Русский чат / Russian chat'),
    settle(() => communityChat('en', since), 'chat_en', 'Английский чат / English chat'),
  ]);
  try { snapshot(channels, now); } catch (e) { console.error('[stats] snapshot', errText(e)); }
  const data: Overview = {
    generatedAt: new Date(now).toISOString(), tz: 'Asia/Yekaterinburg', periodDays: days, channels,
    growth: growth(channels, now),
    notes: [
      'Только реальные числа из API и базы Hub. null = нет данных, причина рядом.',
      'Рост за 7/30 дней считается по ежедневным снимкам этой панели; первые дни после запуска — нет данных.',
      `Посты, просмотры и реакции — за последние ${days} дн.`,
    ],
  };
  cache = { at: now, days, data };
  return data;
}

let timer: ReturnType<typeof setInterval> | null = null;
/** A snapshot every 6 hours, so growth exists even when nobody opens the panel. */
export function startStatsSnapshots(everyMs = 6 * 3_600_000) {
  if (timer) return;
  const tick = () => { statsOverview({ refresh: true }).catch(e => console.error('[stats]', errText(e))); };
  setTimeout(tick, 60_000).unref?.();
  timer = setInterval(tick, everyMs);
  timer.unref?.();
  onShutdown(() => { if (timer) { clearInterval(timer); timer = null; } }, 'stats');
}

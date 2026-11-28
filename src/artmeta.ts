/**
 * Metadata around a published plain art: the X post link, Telegram views/reactions captured from
 * updates (Bot API has no history endpoint for them), Discord reaction counts when the message id
 * was stored, and the publication-error log used by the stats endpoint.
 */
import { db } from './db.ts';
import { fmtLocal, TZ_NAME } from './schedule.ts';

const TZ_OFFSET_MS = 5 * 3_600_000;
const DAY = 86_400_000;
const WD = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const X_HOSTS = new Set(['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com']);
const STATUS_PATH = /^\/(?:[A-Za-z0-9_]{1,30}\/status\/\d+|i\/web\/status\/\d+)(?:\/(?:photo|video)\/\d+)?$/;

export type DiscordEngagement = (messageId: string) => Promise<{ reactions: number } | null>;
let discordEngagement: DiscordEngagement = async () => null;
export const setDiscordEngagement = (f: DiscordEngagement) => { discordEngagement = f; };

function artsReady(): boolean {
  if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'published_arts'`).get()) return false;
  const cols = db.prepare(`PRAGMA table_info(published_arts)`).all() as { name: string }[];
  return cols.some(c => c.name === 'tg_views') && cols.some(c => c.name === 'x_url');
}

export function logPublishError(e: { stage: string; status?: number; error: string; sha?: string; artId?: number }) {
  try {
    if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'publish_errors'`).get()) return;
    db.prepare('INSERT INTO publish_errors (ts, sha, stage, status, error, art_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run(Date.now(), e.sha || '', e.stage, e.status || 0, String(e.error || '').slice(0, 300), e.artId ?? null);
  } catch (err: any) {
    console.error('[publish] error log failed', err?.message);
  }
}

/** Views from a channel_post / edited_channel_post update. No-op when the post is not one of ours. */
export function noteChannelPost(post: any) {
  if (!post || post.message_id == null) return;
  const views = Number(post.views);
  if (!Number.isFinite(views) || views < 0) return;
  if (!artsReady()) return;
  db.prepare('UPDATE published_arts SET tg_views = ?, stats_at = ? WHERE tg_message_id = ?').run(Math.floor(views), Date.now(), Number(post.message_id));
}

/** Sum of message_reaction_count.reactions[].total_count for one of our channel posts. */
export function noteReactionCount(upd: any) {
  if (!upd || upd.message_id == null || !Array.isArray(upd.reactions)) return;
  if (!artsReady()) return;
  const total = upd.reactions.reduce((s: number, r: any) => s + (Number(r?.total_count) || 0), 0);
  db.prepare('UPDATE published_arts SET tg_reactions = ?, stats_at = ? WHERE tg_message_id = ?').run(total, Date.now(), Number(upd.message_id));
}

/** https://x.com/<user>/status/<id> (twitter.com hosts too). Empty string clears the link. */
export function normalizeXUrl(raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (s.length > 500) return null;
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== 'https:' || !X_HOSTS.has(host) || u.username || u.password || u.port) return null;
  const path = u.pathname.replace(/\/+$/, '') || '/';
  if (!STATUS_PATH.test(path)) return null;
  u.hash = '';
  u.search = '';
  u.hostname = host;
  u.pathname = path;
  return u.toString();
}

export function setArtXUrl(id: number, raw: unknown): { ok: true; id: number; x_url: string } | { ok: false; status: number; error: string } {
  if (!artsReady()) return { ok: false, status: 500, error: 'Хранилище публикаций не готово' };
  const row = db.prepare('SELECT id FROM published_arts WHERE id = ?').get(id) as { id: number } | undefined;
  if (!row) return { ok: false, status: 404, error: 'Публикация не найдена' };
  const url = normalizeXUrl(raw);
  if (url == null) return { ok: false, status: 400, error: 'Нужна ссылка на пост: https://x.com/имя/status/123' };
  db.prepare('UPDATE published_arts SET x_url = ? WHERE id = ?').run(url, id);
  return { ok: true, id, x_url: url };
}

export async function refreshDiscordReactions(limit = 40): Promise<number> {
  if (!artsReady()) return 0;
  const rows = db.prepare(`SELECT id, discord_message_id FROM published_arts WHERE discord_message_id != '' ORDER BY id DESC LIMIT ?`).all(limit) as any[];
  let n = 0;
  for (const r of rows) {
    try {
      const info = await discordEngagement(String(r.discord_message_id));
      if (!info || !Number.isFinite(Number(info.reactions))) continue;
      db.prepare('UPDATE published_arts SET discord_reactions = ?, stats_at = ? WHERE id = ?')
        .run(Math.max(0, Math.floor(Number(info.reactions))), Date.now(), r.id);
      n++;
    } catch (e: any) {
      console.error('[publish] discord reactions', e?.message);
    }
  }
  return n;
}

const pad = (n: number) => String(n).padStart(2, '0');
function dayMeta(dayIndex: number) {
  const d = new Date(dayIndex * DAY);
  return { date: `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`, label: WD[d.getUTCDay()] };
}

export type PublishStats = {
  tz: string;
  since: number;
  days: { date: string; label: string; telegram: number; discordSent: number; discordFailed: number; discordSkipped: number }[];
  channels: { telegram: number; discord: { sent: number; failed: number; skipped: number } };
  withX: number;
  errorCount: number;
  errors: { id: number; ts: number; when: string; stage: string; status: number; error: string; artId: number | null }[];
  recent: {
    id: number; ts: number; when: string; source: string; tgUrl: string; xUrl: string;
    discord: string; discordError: string; discordMessageId: string;
    views: number | null; reactions: { telegram: number | null; discord: number | null };
  }[];
  notes: string[];
};

/** Counts are bucketed by Asia/Yekaterinburg calendar days, today included. `live` refreshes Discord reaction counts. */
export async function publishStats(opts: { days?: number; now?: number; live?: boolean } = {}): Promise<PublishStats> {
  const now = opts.now ?? Date.now();
  const daysN = Math.min(90, Math.max(1, Math.floor(Number(opts.days) || 14)));
  if (opts.live) await refreshDiscordReactions();
  const today = Math.floor((now + TZ_OFFSET_MS) / DAY);
  const first = today - (daysN - 1);
  const since = first * DAY - TZ_OFFSET_MS;
  const emptyDays = Array.from({ length: daysN }, (_, i) => ({ ...dayMeta(first + i), telegram: 0, discordSent: 0, discordFailed: 0, discordSkipped: 0 }));
  const channels = { telegram: 0, discord: { sent: 0, failed: 0, skipped: 0 } };
  let withX = 0;
  if (artsReady()) {
    const rows = db.prepare(`SELECT ts, discord, x_url FROM published_arts WHERE ts >= ? AND ts <= ?`).all(since, now) as any[];
    for (const r of rows) {
      const idx = Math.floor((Number(r.ts) + TZ_OFFSET_MS) / DAY) - first;
      if (idx < 0 || idx >= emptyDays.length) continue;
      const d = emptyDays[idx];
      d.telegram++;
      channels.telegram++;
      if (r.discord === 'sent') { d.discordSent++; channels.discord.sent++; }
      else if (r.discord === 'failed') { d.discordFailed++; channels.discord.failed++; }
      else if (r.discord === 'skipped') { d.discordSkipped++; channels.discord.skipped++; }
      if (String(r.x_url || '')) withX++;
    }
  }
  const errors = artsReady() || db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'publish_errors'`).get()
    ? db.prepare(`SELECT id, ts, stage, status, error, art_id FROM publish_errors WHERE ts >= ? AND ts <= ? ORDER BY id DESC LIMIT 100`).all(since, now) as any[]
    : [];
  const errorCount = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'publish_errors'`).get()
    ? Number((db.prepare('SELECT COUNT(*) c FROM publish_errors WHERE ts >= ? AND ts <= ?').get(since, now) as any).c)
    : 0;
  const recent = artsReady()
    ? (db.prepare(`SELECT id, ts, source, tg_url, x_url, discord, discord_error, discord_message_id, tg_views, tg_reactions, discord_reactions
        FROM published_arts ORDER BY id DESC LIMIT 40`).all() as any[]).map(r => ({
      id: Number(r.id),
      ts: Number(r.ts),
      when: fmtLocal(Number(r.ts)),
      source: String(r.source || 'api'),
      tgUrl: String(r.tg_url || ''),
      xUrl: String(r.x_url || ''),
      discord: String(r.discord || ''),
      discordError: String(r.discord_error || ''),
      discordMessageId: String(r.discord_message_id || ''),
      views: r.tg_views == null ? null : Number(r.tg_views),
      reactions: {
        telegram: r.tg_reactions == null ? null : Number(r.tg_reactions),
        discord: r.discord_reactions == null ? null : Number(r.discord_reactions),
      },
    }))
    : [];
  return {
    tz: TZ_NAME,
    since,
    days: emptyDays,
    channels,
    withX,
    errorCount,
    errors: errors.map(e => ({
      id: Number(e.id), ts: Number(e.ts), when: fmtLocal(Number(e.ts)), stage: String(e.stage),
      status: Number(e.status) || 0, error: String(e.error || ''), artId: e.art_id == null ? null : Number(e.art_id),
    })),
    recent,
    notes: [
      'Дни считаются по Екатеринбургу (UTC+5).',
      'Просмотры Telegram пишутся из channel_post / edited_channel_post (поле views). Историю просмотров Bot API не отдаёт.',
      'Реакции Telegram пишутся из message_reaction_count.',
      'Реакции Discord запрашиваются по сохранённому id сообщения (параметр live=1), если бот в канале. Просмотров у обычных сообщений Discord нет.',
    ],
  };
}

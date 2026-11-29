/**
 * Database side of the Discord server update: role ids, idea posts in #идеи-артов, top ideas for the
 * weekly poll (GET /api/ideas/top), "art of the week" claims and its schedule. No discord.js import.
 */
import { db } from './db.ts';
import './publish.ts'; // creates published_arts and runs migrate() in the right order
import { migrate } from './migrate.ts';
import { parseLevelRoles } from './community.ts';
import { rankGalleryWeek, parseWeekTopAt, slotOnOrBefore, weekKeyFrom, WEEK_MS } from './weektop.ts';
import { levelTiersFrom, tiersToEnv, type GalleryScore } from './discord-server.ts';

const DAY = 86_400_000;
let migrated = false;
const ready = () => { if (!migrated) { migrate(); migrated = true; } };

const kvGet = (k: string): string | null => (db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as any)?.v ?? null;
const kvSet = (k: string, v: string) => { db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v); };

// ---------- roles ----------
/** Remember role ids found/created on the server (by RoleSpec key). */
export function storeRoleIds(found: Record<string, string>) {
  for (const [k, id] of Object.entries(found)) kvSet(`dc.role.${k}`, id);
  const tiers = levelTiersFrom(found);
  if (tiers.length) kvSet('dc.levelroles', tiersToEnv(tiers));
}
const roleFromEnvOrKv = (envName: string, key: string) => {
  const v = String(process.env[envName] || '').trim();
  return /^\d{5,25}$/.test(v) ? v : kvGet(`dc.role.${key}`);
};
export const memberRoleId = () => roleFromEnvOrKv('DISCORD_MEMBER_ROLE_ID', 'member');
export const adultRoleId = () => roleFromEnvOrKv('DISCORD_ADULT_ROLE_ID', 'adult');
/** Level tiers: DISCORD_LEVEL_ROLES when set (manual setup keeps working), otherwise the auto-created roles. */
export function levelTiers() {
  if (String(process.env.DISCORD_LEVEL_ROLES || '').trim()) return parseLevelRoles();
  return parseLevelRoles(kvGet('dc.levelroles') || '');
}

// ---------- idea posts ----------
export function recordIdeaPost(messageId: string, ideaId: number, channelId: string, now = Date.now()) {
  ready();
  db.prepare('INSERT OR IGNORE INTO dc_idea_posts (message_id, idea_id, channel_id, likes, created_at) VALUES (?, ?, ?, 0, ?)').run(String(messageId), ideaId, String(channelId), now);
}
export function ideaForPost(messageId: string): number | null {
  ready();
  const r = db.prepare('SELECT idea_id FROM dc_idea_posts WHERE message_id = ?').get(String(messageId)) as any;
  return r ? Number(r.idea_id) : null;
}
export function setIdeaPostLikes(messageId: string, likes: number) {
  ready();
  db.prepare('UPDATE dc_idea_posts SET likes = ? WHERE message_id = ?').run(Math.max(0, Math.floor(likes) || 0), String(messageId));
}

export type TopIdea = { id: number; text: string; userName: string; source: string; status: string; createdAt: number; discordLikes: number; votes: number; score: number };
/**
 * Best ideas for the next poll: 👍 on the Discord post plus likes in the Mini App (idea_votes).
 * Only ideas not decided against (new / accepted) from the last `days` days. Ties: older idea first.
 */
export function topIdeas(opts: { limit?: number; days?: number; now?: number } = {}): TopIdea[] {
  ready();
  const limit = Math.min(25, Math.max(1, Math.floor(opts.limit ?? 10) || 10));
  const days = Math.min(90, Math.max(1, Math.floor(opts.days ?? 14) || 14));
  const since = (opts.now ?? Date.now()) - days * DAY;
  let hasVotes = true;
  try { db.prepare('SELECT 1 FROM idea_votes LIMIT 1').get(); } catch { hasVotes = false; }
  const votesExpr = hasVotes ? '(SELECT COUNT(*) FROM idea_votes v WHERE v.idea_id = i.id)' : '0';
  const rows = db.prepare(`
    SELECT i.id, i.text, i.user_name, i.source, i.status, i.created_at,
      COALESCE((SELECT SUM(p.likes) FROM dc_idea_posts p WHERE p.idea_id = i.id), 0) AS dc_likes,
      ${votesExpr} AS votes
    FROM ideas i
    WHERE i.status IN ('new', 'accepted') AND i.created_at >= ?
      AND i.id NOT IN (SELECT idea_id FROM idea_hidden)
    ORDER BY (dc_likes + votes) DESC, i.created_at ASC, i.id ASC
    LIMIT ?`).all(since, limit) as any[];
  return rows.map(r => ({
    id: Number(r.id), text: String(r.text), userName: String(r.user_name || ''), source: String(r.source || ''),
    status: String(r.status), createdAt: Number(r.created_at), discordLikes: Number(r.dc_likes) || 0, votes: Number(r.votes) || 0,
    score: (Number(r.dc_likes) || 0) + (Number(r.votes) || 0),
  }));
}

// ---------- art of the week ----------
const OFF = new Set(['0', 'false', 'no', 'off']);
/** DISCORD_ART_OF_WEEK_AT (same format as GALLERY_WEEK_TOP_AT), default Sunday 20:30 Asia/Yekaterinburg. */
export function artOfWeekConfig(env: Record<string, string | undefined> = process.env) {
  const raw = String(env.DISCORD_ART_OF_WEEK_AT ?? '').trim();
  const at = parseWeekTopAt(raw || 'sun 20:30');
  return { weekday: at.weekday, hour: at.hour, minute: at.minute, enabled: !OFF.has(String(env.DISCORD_ART_OF_WEEK ?? '').trim().toLowerCase()) };
}
/** A slot older than this is not posted any more (the bot was offline too long). */
export const ART_OF_WEEK_CATCHUP_MS = 36 * 3_600_000;
export const ART_OF_WEEK_PENDING_MS = 10 * 60_000;
/** The slot due now, or null: not yet due, too old, or already handled. */
export function dueArtOfWeek(now = Date.now(), cfg = artOfWeekConfig()): { weekKey: string; start: number; end: number } | null {
  if (!cfg.enabled) return null;
  const at = slotOnOrBefore(now, cfg.weekday, cfg.hour, cfg.minute);
  if (now - at > ART_OF_WEEK_CATCHUP_MS) return null;
  const weekKey = weekKeyFrom(at);
  ready();
  const row = db.prepare('SELECT status, updated_at FROM dc_art_of_week WHERE week_key = ?').get(weekKey) as any;
  if (row && row.status !== 'failed') return null;
  return { weekKey, start: at - WEEK_MS, end: at };
}
/** The latest slot (for the admin preview / manual run), regardless of catch-up window or status. */
export function artOfWeekSlot(now = Date.now(), cfg = artOfWeekConfig()): { weekKey: string; start: number; end: number } {
  const at = slotOnOrBefore(now, cfg.weekday, cfg.hour, cfg.minute);
  return { weekKey: weekKeyFrom(at), start: at - WEEK_MS, end: at };
}
/** Claim the week before posting. false = someone else already has it (or it is done). */
export function claimArtOfWeek(weekKey: string, now = Date.now()): boolean {
  ready();
  const r = db.prepare(`INSERT INTO dc_art_of_week (week_key, status, created_at, updated_at) VALUES (?, 'publishing', ?, ?)
    ON CONFLICT(week_key) DO UPDATE SET status = 'publishing', error = '', updated_at = excluded.updated_at WHERE dc_art_of_week.status = 'failed'`).run(weekKey, now, now);
  return Number(r.changes) > 0;
}
/** posted | empty | failed (failed = nothing was sent, retried next tick) | uncertain (maybe sent, never retried). */
export function finishArtOfWeek(weekKey: string, status: 'posted' | 'empty' | 'failed' | 'uncertain', extra: { messageId?: string; winner?: unknown; error?: string } = {}, now = Date.now()) {
  ready();
  db.prepare('UPDATE dc_art_of_week SET status = ?, message_id = ?, winner_json = ?, error = ?, updated_at = ? WHERE week_key = ?')
    .run(status, extra.messageId || '', extra.winner ? JSON.stringify(extra.winner).slice(0, 4000) : '', String(extra.error || '').slice(0, 300), now, weekKey);
}
export function artOfWeekRow(weekKey: string) {
  ready();
  return (db.prepare('SELECT * FROM dc_art_of_week WHERE week_key = ?').get(weekKey) as any) ?? null;
}
/** Gallery likes in [start, end) with the Discord message of the same art, for the shared ballot. */
export function galleryScores(start: number, end: number): GalleryScore[] {
  ready();
  const ranked = rankGalleryWeek(start, end, 50);
  return ranked.map(a => {
    let dcId = '';
    try {
      const r = db.prepare('SELECT p.discord_message_id d FROM gallery_arts g JOIN published_arts p ON p.id = g.published_id WHERE g.id = ?').get(a.id) as any;
      dcId = String(r?.d || '');
    } catch { /* no published_arts link */ }
    return { galleryId: a.id, likes: a.likes, discordMessageId: dcId || undefined, title: a.title, url: a.url, fileId: a.fileId };
  });
}

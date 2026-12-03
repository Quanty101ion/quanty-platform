/**
 * Public art gallery. Every successful publish (POST /api/publish-art, the inbox queue and the
 * calendar all go through publishPlainArt) is stored here: file id, post URL, sha256, time,
 * optional tags and author. Likes are one per Telegram user.
 *
 * Schema lives in src/migrate.ts (v3 gallery_arts_and_likes, v20 reactions and comments); this module runs no DDL on import.
 * The X link is published_arts.x_url (migration v1, also set by POST /api/publish-art/:id/x-url):
 * the gallery reads it through a join and does not keep a copy.
 *
 * Art of the day is pinned per Yekaterinburg day in kv (`gallery.aotd.pick.<date>`): the first
 * request of the day stores the pick with INSERT OR IGNORE, so new arts do not change it. GET never
 * posts; the scheduler posts that same pinned id.
 */
import { createHash } from 'node:crypto';
import { db } from './db.ts';
import { isTelegramOwner, ownerTelegramId } from './auth.ts';
import { getChannel, callApi } from './channel.ts';
import { tg as realTg } from './tgapi.ts';
import { verifyInitData } from './telegram.ts';
import { awardGalleryLike, awardXp } from './xp-hook.ts';
import { normalizeXUrl as normalizeXPostUrl } from './artmeta.ts';
import { columnExists } from './migrate.ts';
import { weekTopView } from './weektop.ts';
import { hit, resetLimits } from './ratelimit.ts';
import { onShutdown, shutdownStarted } from './shutdown.ts';
import { readEnvInt } from './net.ts';
import { favoritesAmong, favoriteCount, isGroup, likeEscape, normalizeQuery, setFavorite, tagGroup, tagLabel, tagsMatching, tagsOfGroup, TAG_GROUPS, type TagGroup } from './gallery-tags.ts';

const PAGE_SIZE = 20;
export const GALLERY_PAGE_SIZE = PAGE_SIZE;
/** One row per user per emoji. Pressing the same emoji again deletes that row. */
export const REACTION_EMOJIS = ['🔥', '😍', '🤩', '👏', '✨'] as const;
export const COMMENT_MAX = 500;
export const COMMENT_PAGE = 20;
/** Comments one user may leave on a single art. */
export const COMMENT_PER_ART = 40;
const COMMENT_DUP_MS = 10 * 60_000;
/** Fixed windows on the shared `hit` limiter. The owner is not counted, same as checkHttp. */
export const SOCIAL_LIMITS = {
  react: { burst: 20, burstMs: 10_000, perMin: 60 },
  comment: { burst: 8, burstMs: 10_000, perMin: 20 },
} as const;
export const TZ_NAME = 'Asia/Yekaterinburg';
const TZ_OFFSET_MS = 5 * 3_600_000;
const TAG_RE = /^[\p{L}\p{N}_-]{1,32}$/u;
const AUTHOR_NAME = 'Quanty';
const SHARE_LIMIT = 8;
const SHARE_WINDOW_MS = 10 * 60_000;
const PENDING_MS = 10 * 60_000;
const FILE_CACHE = 'public, max-age=86400';
/** Same cap as publishing (Telegram photo limit). */
const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Telegram keeps a file_path valid for at least an hour; reuse it for 30 minutes. */
const FILE_PATH_TTL_MS = 30 * 60_000;
const FILE_PATH_CACHE_MAX = 2000;
/**
 * /image and /thumb per client IP (X-Real-IP via net.clientIp, same as the generic API limiter), on the shared
 * fixed-window `hit` from ratelimit.ts: 120 a minute and 90 per 10 s. A page of 20 thumbnails and a few
 * scrolls pass; a flood does not. server.ts leaves these two routes out of the generic /api limiter
 * (its 40-per-10-s burst would trip on one page of thumbnails). Env: GALLERY_IMAGE_PER_MIN, GALLERY_IMAGE_BURST.
 */
export const imageRate = () => ({
  perMinute: readEnvInt('GALLERY_IMAGE_PER_MIN', 120, 1, 100_000),
  burst: readEnvInt('GALLERY_IMAGE_BURST', 90, 1, 10_000),
  burstWindowMs: 10_000,
});

export type PublicArt = {
  id: number;
  title: string | null;
  caption: string | null;
  author: { name: string };
  tags: string[];
  likes: number;
  liked: boolean;
  /** In the viewer's favorites (always false without initData). */
  favorite: boolean;
  commentCount: number;
  reactions: ReactionCount[];
  createdAt: string;
  postUrl: string;
  xUrl: string | null;
  hasImage: boolean;
  image: string;
  thumb: string;
};
export type ReactionCount = { emoji: string; count: number; mine: boolean };
export type PublicComment = {
  id: number;
  author: { name: string };
  text: string;
  createdAt: string;
  mine: boolean;
  canDelete: boolean;
};
export type TgUser = { id: number; name: string } | null;
export type GalleryReply = {
  status: number;
  body?: unknown;
  file?: { bytes: Uint8Array; headers: Record<string, string> };
  headers?: Record<string, string>;
};
/** client: rate-limit key for /image and /thumb (client IP from server.ts). body: JSON already read by server.ts. */
export type GalleryAuth = { initData?: string; admin?: boolean; client?: string; body?: unknown };

let nowFn = () => Date.now();
/** Tests pin the clock (art of the day and like XP timestamps). */
export const _setNow = (f: () => number) => { nowFn = f; };

type Api = (method: string, body?: Record<string, unknown>) => Promise<any>;
let shareApi: Api | null = null;
/** Tests stub savePreparedInlineMessage. Production uses the Bot API, and only when a token is set. */
export const _setShareApi = (f: Api) => { shareApi = f; };

type Loaded = { ok: true; bytes: Uint8Array; mime: string } | { ok: false; status: number; error: string };
let fileLoader: ((fileId: string) => Promise<Loaded>) | null = null;
/** Tests stub the Telegram file download. The real loader never returns a bot file URL. */
export const _setFileLoader = (f: ((fileId: string) => Promise<Loaded>) | null) => { fileLoader = f; };

const shareHits = new Map<number, number[]>();
const filePaths = new Map<string, { path: string; at: number }>();
/** Tests reset the in-memory caches. */
export const _resetCaches = () => { filePaths.clear(); resetLimits(); };

const kvGet = (k: string): string | null => ((db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as any)?.v) ?? null;
const kvSet = (k: string, v: string) => {
  db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v);
};

export function defaultAuthorKey(): string {
  const id = ownerTelegramId();
  return id ? `tg:${id}` : '';
}

export function yekaterinburgDateKey(now = Date.now()): string {
  const d = new Date(now + TZ_OFFSET_MS);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

/** Stable pick: sha256(day) modulo the sorted id list. Used once per day, then pinned in kv. */
export function pickArtId(ids: number[], dayKey: string): number {
  const sorted = [...ids].sort((a, b) => a - b);
  const n = createHash('sha256').update(`quanty-art-of-day:${dayKey}`).digest().readUInt32BE(0);
  return sorted[n % sorted.length];
}

export function artOfDayPostEnabled(env = process.env): boolean {
  return /^(1|true|yes)$/i.test(String(env.GALLERY_ART_OF_DAY_POST || '').trim());
}

export function normalizeTags(input: unknown): { ok: true; tags: string[] } | { ok: false; error: string } {
  if (input == null || input === '') return { ok: true, tags: [] };
  let parts: string[] = [];
  if (Array.isArray(input)) parts = input.map(x => String(x));
  else if (typeof input === 'string') {
    const s = input.trim();
    if (!s) return { ok: true, tags: [] };
    if (s.startsWith('[')) {
      try {
        const j = JSON.parse(s);
        if (!Array.isArray(j)) return { ok: false, error: 'tags: ожидается список' };
        parts = j.map(x => String(x));
      } catch { return { ok: false, error: 'tags: некорректный JSON' }; }
    } else parts = s.split(/[,#\s]+/);
  } else return { ok: false, error: 'tags: ожидается список' };
  const tags: string[] = [];
  for (const raw of parts) {
    const t = raw.trim().toLowerCase().replace(/^#/, '');
    if (!t) continue;
    if (!TAG_RE.test(t)) return { ok: false, error: `Некорректный тег: ${t.slice(0, 40)}` };
    if (!tags.includes(t)) tags.push(t);
  }
  if (tags.length > 8) return { ok: false, error: 'Не больше 8 тегов' };
  return { ok: true, tags };
}

/** Same rule as POST /api/publish-art/:id/x-url (artmeta): https://x.com/<user>/status/<id>. */
export function normalizeXUrl(input: unknown): { ok: true; xUrl: string } | { ok: false; error: string } {
  if (input == null || input === '') return { ok: true, xUrl: '' };
  const u = normalizeXPostUrl(input);
  if (u == null) return { ok: false, error: 'Некорректный x_url: нужна ссылка на пост https://x.com/имя/status/123' };
  return { ok: true, xUrl: u };
}

/** `tg:123`, `dc:123` or a bare Telegram id. Empty input is empty. */
export function normalizeAuthorKey(input: unknown): string {
  if (input == null || input === '') return '';
  const s = String(input).trim();
  if (/^(tg|dc):\d{1,25}$/.test(s)) return s;
  if (/^\d{1,25}$/.test(s)) return `tg:${s}`;
  return '';
}

export function parsePublishMeta(src: any): { ok: true; tags: string[]; xUrl: string; authorKey?: string } | { ok: false; error: string } {
  const tags = normalizeTags(src?.tags);
  if (!tags.ok) return tags;
  const x = normalizeXUrl(src?.x_url ?? src?.xUrl);
  if (!x.ok) return x;
  const hasAuthor = (src?.author != null && src.author !== '') || (src?.authorKey != null && src.authorKey !== '');
  if (!hasAuthor) return { ok: true, tags: tags.tags, xUrl: x.xUrl };
  const authorKey = normalizeAuthorKey(src.author ?? src.authorKey);
  if (!authorKey) return { ok: false, error: 'Некорректный author' };
  return { ok: true, tags: tags.tags, xUrl: x.xUrl, authorKey };
}

function parseTags(s: string): string[] {
  try {
    const j = JSON.parse(s || '[]');
    return Array.isArray(j) ? j.map(x => String(x)) : [];
  } catch { return []; }
}

function toPublic(r: any): PublicArt {
  const id = Number(r.id);
  const title = String(r.title || '');
  const caption = String(r.caption || '');
  return {
    id,
    title: title || null,
    caption: caption || null,
    author: { name: String(r.author_name || '') || AUTHOR_NAME },
    tags: parseTags(String(r.tags || '[]')),
    likes: Number(r.likes || 0),
    liked: Number(r.liked) === 1,
    favorite: false,
    commentCount: Number(r.comment_count || 0),
    reactions: emptyReactions(),
    createdAt: new Date(Number(r.created_at)).toISOString(),
    postUrl: String(r.url || ''),
    xUrl: r.x_url ? String(r.x_url) : null,
    hasImage: !!r.file_id,
    image: `/api/gallery/${id}/image`,
    thumb: `/api/gallery/${id}/thumb?v=${THUMB_VERSION}`,
  };
}

const ART_SELECT = `
  SELECT g.id, g.file_id, g.thumb_file_id, g.url, g.sha, g.created_at, g.tags, COALESCE(p.x_url, '') AS x_url,
    g.title, g.caption, g.author_name, g.author_key, g.hidden,
    (SELECT COUNT(*) FROM gallery_likes l WHERE l.art_id = g.id) AS likes,
    EXISTS(SELECT 1 FROM gallery_likes l WHERE l.art_id = g.id AND l.user_id = ?) AS liked,
    (SELECT COUNT(*) FROM gallery_comments cm WHERE cm.art_id = g.id) AS comment_count
  FROM gallery_arts g LEFT JOIN published_arts p ON p.id = g.published_id`;
const VISIBLE = `g.hidden = 0 AND g.file_id != ''`;

/** Copy published arts into the gallery. Idempotent. Runs after migrate() (publish.ts). Does not touch published_arts. */
export function backfillPublishedArts() {
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='published_arts'").get();
  if (!has) return 0;
  const author = defaultAuthorKey();
  const fileExpr = columnExists('published_arts', 'file_id') ? `COALESCE(p.file_id, '')` : `''`;
  const publishedOnly = columnExists('published_arts', 'status') ? `AND COALESCE(p.status, 'published') = 'published'` : '';
  const n = db.prepare(`
    INSERT INTO gallery_arts (published_id, file_id, url, sha, created_at, tags, author_key)
    SELECT p.id, ${fileExpr}, COALESCE(p.tg_url, ''), p.sha, p.ts, '[]', ?
    FROM published_arts p
    WHERE NOT EXISTS (SELECT 1 FROM gallery_arts g WHERE g.published_id = p.id)
    ${publishedOnly}
  `).run(author).changes;
  restoreMissingFileIds();
  return n;
}

/**
 * Fill empty gallery file_id from published_arts when that table actually stored one
 * (file_id or photo_file_id). The plain sendPhoto response is not kept today, so rows
 * that never had a file id stay empty and are left out of the grid.
 */
export function restoreMissingFileIds(): number {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='published_arts'").get()) return 0;
  const col = columnExists('published_arts', 'file_id') ? 'file_id'
    : columnExists('published_arts', 'photo_file_id') ? 'photo_file_id' : '';
  if (!col) return 0;
  return Number(db.prepare(`
    UPDATE gallery_arts SET file_id = (
      SELECT p.${col} FROM published_arts p
      WHERE p.id = gallery_arts.published_id AND COALESCE(p.${col}, '') != ''
    )
    WHERE file_id = '' AND published_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM published_arts p
        WHERE p.id = gallery_arts.published_id AND COALESCE(p.${col}, '') != ''
      )
  `).run().changes);
}

/** Longest side a grid thumbnail should have: a 2-3 column grid cell is ~180 CSS px, ~540 device px at DPR 3. */
export const THUMB_MIN_SIDE = 640;
/** Bumped when stored thumbnails change, so Mini App WebViews drop a cached (blurry) /thumb. */
export const THUMB_VERSION = 2;

type PhotoSize = { file_id?: unknown; width?: unknown; height?: unknown };
/**
 * Pick file ids from a Telegram PhotoSize[] (sorted small -> large: ~90, 320, 800, 1280 px).
 * image = the largest size; thumb = the smallest size whose longest side is >= THUMB_MIN_SIDE,
 * else the largest. photo[0] (~90 px) is never used as a thumbnail: stretched to a grid cell it is a blur.
 */
export function pickPhotoSizes(photos: unknown): { fileId: string; thumbFileId: string; thumbPx: number } {
  const list = (Array.isArray(photos) ? photos : []).filter((p: PhotoSize) => p && typeof p.file_id === 'string' && p.file_id) as PhotoSize[];
  if (!list.length) return { fileId: '', thumbFileId: '', thumbPx: 0 };
  const side = (p: PhotoSize) => Math.max(Number(p.width) || 0, Number(p.height) || 0);
  const largest = list.reduce((a, b) => (side(b) >= side(a) ? b : a), list[list.length - 1]);
  const big = list.filter(p => side(p) >= THUMB_MIN_SIDE).sort((a, b) => side(a) - side(b))[0];
  const thumb = big || largest;
  return { fileId: String(largest.file_id), thumbFileId: String(thumb.file_id), thumbPx: side(thumb) };
}

export type GalleryRecord = {
  publishedId: number;
  fileId: string;
  thumbFileId?: string;
  /** Longest side of the thumbnail in px (0 = unknown). */
  thumbPx?: number;
  url: string;
  sha: string;
  createdAt: number;
  tags?: string[];
  xUrl?: string;
  title?: string;
  caption?: string;
  /** undefined → channel owner (OWNER_TELEGRAM_ID). '' → no author key (display name stays Quanty). */
  authorKey?: string;
  authorName?: string;
};

export function recordGalleryArt(row: GalleryRecord): number {
  const tagsNorm = normalizeTags(row.tags || []);
  const tags = JSON.stringify(tagsNorm.ok ? tagsNorm.tags : []);
  const xNorm = normalizeXUrl(row.xUrl || '');
  const xUrl = xNorm.ok ? xNorm.xUrl : '';
  const author = row.authorKey === undefined ? defaultAuthorKey() : row.authorKey;
  const authorName = String(row.authorName || '').slice(0, 80);
  const title = String(row.title || '').slice(0, 120);
  const caption = String(row.caption || '').slice(0, 1000);
  const thumb = row.thumbFileId || '';
  const thumbPx = Math.max(0, Math.floor(Number(row.thumbPx) || 0));
  // The X link lives on published_arts (one copy). Empty input never clears a link set elsewhere.
  if (xUrl) db.prepare('UPDATE published_arts SET x_url = ? WHERE id = ?').run(xUrl, row.publishedId);
  const existing = db.prepare('SELECT id FROM gallery_arts WHERE published_id = ?').get(row.publishedId) as any;
  if (existing) {
    db.prepare(`UPDATE gallery_arts SET file_id = ?, thumb_file_id = ?, thumb_px = ?, url = ?, sha = ?, tags = ?,
      author_key = ?, author_name = ?, title = ?, caption = ? WHERE id = ?`)
      .run(row.fileId, thumb, thumbPx, row.url, row.sha, tags, author, authorName, title, caption, existing.id);
    return Number(existing.id);
  }
  return Number(db.prepare(`INSERT INTO gallery_arts
    (published_id, file_id, thumb_file_id, thumb_px, url, sha, created_at, tags, author_key, author_name, title, caption)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(row.publishedId, row.fileId, thumb, thumbPx, row.url, row.sha, row.createdAt, tags, author, authorName, title, caption).lastInsertRowid);
}

export type ListFilter = { q?: string; group?: TagGroup | ''; favOnly?: boolean };
function listArts(page: number, sort: 'new' | 'top', tag: string, userId: number | null, f: ListFilter = {}) {
  const conds = [VISIBLE, `(? = '' OR EXISTS (SELECT 1 FROM json_each(g.tags) j WHERE j.value = ?))`];
  const binds: (string | number)[] = [tag, tag];
  const q = normalizeQuery(f.q);
  if (q) {
    const like = `%${likeEscape(q)}%`;
    const known = tagsMatching(q);
    conds.push(`(LOWER(g.title) LIKE ? ESCAPE '\\' OR LOWER(g.caption) LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM json_each(g.tags) j WHERE j.value LIKE ? ESCAPE '\\'${known.length ? ` OR j.value IN (${known.map(() => '?').join(',')})` : ''}))`);
    binds.push(like, like, like, ...known);
  }
  if (f.group === 'theme') {
    // theme: has a tag that is neither a species nor a season
    const other = [...tagsOfGroup('species'), ...tagsOfGroup('season')];
    conds.push(`EXISTS (SELECT 1 FROM json_each(g.tags) j WHERE j.value NOT IN (${other.map(() => '?').join(',')}))`);
    binds.push(...other);
  } else if (f.group) {
    const inGroup = tagsOfGroup(f.group);
    conds.push(`EXISTS (SELECT 1 FROM json_each(g.tags) j WHERE j.value IN (${inGroup.map(() => '?').join(',')}))`);
    binds.push(...inGroup);
  }
  if (f.favOnly) {
    conds.push('EXISTS (SELECT 1 FROM gallery_favorites fv WHERE fv.art_id = g.id AND fv.user_id = ?)');
    binds.push(userId ?? 0);
  }
  const where = `WHERE ${conds.join(' AND ')}`;
  const order = sort === 'top' ? 'ORDER BY likes DESC, g.created_at DESC, g.id DESC' : 'ORDER BY g.created_at DESC, g.id DESC';
  const total = Number((db.prepare(`SELECT COUNT(*) c FROM gallery_arts g ${where}`).get(...binds) as any).c);
  const pages = total === 0 ? 0 : Math.ceil(total / PAGE_SIZE);
  const rows = db.prepare(`${ART_SELECT} ${where} ${order} LIMIT ? OFFSET ?`)
    .all(userId ?? 0, ...binds, PAGE_SIZE, (page - 1) * PAGE_SIZE) as any[];
  return {
    arts: finishArts(rows, userId),
    page,
    pageSize: PAGE_SIZE,
    pages,
    total,
    hasMore: page < pages,
  };
}

export type LikedArt = PublicArt & { likedAt: string };

/** Arts this Telegram user liked, newest like first. Hidden arts and arts without a file are omitted. */
export function listLikedByUser(userId: number, page: number) {
  const safePage = Number.isInteger(page) && page > 0 ? page : 1;
  const empty = { arts: [] as LikedArt[], page: safePage, pageSize: PAGE_SIZE, pages: 0, total: 0, hasMore: false };
  if (!Number.isInteger(userId) || userId <= 0) return empty;
  if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'gallery_likes'`).get()) return empty;
  const hasPub = !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'published_arts'`).get();
  const join = hasPub ? 'LEFT JOIN published_arts p ON p.id = g.published_id' : '';
  const xurl = hasPub ? `COALESCE(p.x_url, '')` : `''`;
  const where = `FROM gallery_likes l JOIN gallery_arts g ON g.id = l.art_id ${join} WHERE l.user_id = ? AND ${VISIBLE}`;
  const total = Number((db.prepare(`SELECT COUNT(*) c ${where}`).get(userId) as { c?: number }).c || 0);
  const pages = total === 0 ? 0 : Math.ceil(total / PAGE_SIZE);
  const rows = db.prepare(`
    SELECT g.id, g.file_id, g.url, g.created_at, g.tags, ${xurl} AS x_url,
      g.title, g.caption, g.author_name,
      (SELECT COUNT(*) FROM gallery_likes x WHERE x.art_id = g.id) AS likes,
      1 AS liked, l.created_at AS liked_at,
      (SELECT COUNT(*) FROM gallery_comments cm WHERE cm.art_id = g.id) AS comment_count
    ${where}
    ORDER BY l.created_at DESC, g.id DESC
    LIMIT ? OFFSET ?`).all(userId, PAGE_SIZE, (safePage - 1) * PAGE_SIZE) as any[];
  const arts = finishArts(rows, userId).map((a, i) => ({ ...a, likedAt: new Date(Number(rows[i].liked_at)).toISOString() }));
  return {
    arts,
    page: safePage,
    pageSize: PAGE_SIZE,
    pages,
    total,
    hasMore: safePage < pages,
  };
}

function getArtRow(id: number, userId: number | null) {
  return db.prepare(`${ART_SELECT} WHERE g.id = ? AND g.hidden = 0`).get(userId ?? 0, id) as any;
}

function listTags() {
  const rows = db.prepare(`
    SELECT j.value AS tag, COUNT(*) AS count
    FROM gallery_arts g, json_each(g.tags) j
    WHERE ${VISIBLE}
    GROUP BY j.value
    ORDER BY count DESC, tag ASC`).all() as any[];
  return {
    tags: rows.map(r => ({ tag: String(r.tag), count: Number(r.count), group: tagGroup(String(r.tag)), label: tagLabel(String(r.tag)) })),
    groups: TAG_GROUPS,
  };
}

function likeCount(artId: number, userId: number) {
  const likes = Number((db.prepare('SELECT COUNT(*) c FROM gallery_likes WHERE art_id = ?').get(artId) as any).c);
  const liked = !!db.prepare('SELECT 1 FROM gallery_likes WHERE art_id = ? AND user_id = ?').get(artId, userId);
  return { liked, likes };
}

function setLike(artId: number, user: { id: number; name: string }, on: boolean): GalleryReply {
  const row = db.prepare('SELECT id, author_key, hidden FROM gallery_arts WHERE id = ?').get(artId) as any;
  if (!row || row.hidden) return { status: 404, body: { error: 'Арт не найден' } };
  if (on) {
    const inserted = columnExists('gallery_likes', 'user_key')
      ? db.prepare('INSERT OR IGNORE INTO gallery_likes (art_id, user_id, created_at, user_key) VALUES (?, ?, ?, ?)').run(artId, user.id, nowFn(), `tg:${user.id}`).changes
      : db.prepare('INSERT OR IGNORE INTO gallery_likes (art_id, user_id, created_at) VALUES (?, ?, ?)').run(artId, user.id, nowFn()).changes;
    if (inserted) {
      try { awardGalleryLike(artId, user, String(row.author_key || ''), nowFn()); }
      catch (e: any) { console.error('[gallery] xp', e?.message); }
    }
  } else {
    db.prepare('DELETE FROM gallery_likes WHERE art_id = ? AND user_id = ?').run(artId, user.id);
  }
  return { status: 200, body: likeCount(artId, user.id) };
}

const aotdPickKey = (date: string) => `gallery.aotd.pick.${date}`;
const isVisibleArt = (id: number) => !!db.prepare(`SELECT 1 FROM gallery_arts g WHERE g.id = ? AND ${VISIBLE}`).get(id);

/**
 * Art of the day, pinned for the whole Yekaterinburg day. The first call of the day stores the
 * pick (INSERT OR IGNORE — the only write, idempotent). If the pinned art was hidden or lost its
 * image, a new pick among visible arts replaces the pin, so the API and the scheduler agree.
 */
export function resolveArtOfDay(now = nowFn()): { date: string; artId: number } | null {
  const date = yekaterinburgDateKey(now);
  const key = aotdPickKey(date);
  const pinned = Number(kvGet(key) || 0);
  if (pinned && isVisibleArt(pinned)) return { date, artId: pinned };
  const ids = (db.prepare(`SELECT g.id FROM gallery_arts g WHERE ${VISIBLE} ORDER BY g.id`).all() as any[]).map(r => Number(r.id));
  if (!ids.length) return null;
  const pick = pickArtId(ids, date);
  if (pinned) {
    db.prepare('UPDATE kv SET v = ? WHERE k = ? AND v = ?').run(String(pick), key, String(pinned));
  } else {
    db.prepare('INSERT OR IGNORE INTO kv (k, v) VALUES (?, ?)').run(key, String(pick));
  }
  const stored = Number(kvGet(key) || 0);
  return { date, artId: stored && isVisibleArt(stored) ? stored : pick };
}

/** Channel post for the art of the day. Not called from GET. A pending flag older than 10 minutes is retried. */
export async function postArtOfDayIfDue(now = nowFn()): Promise<void> {
  if (!artOfDayPostEnabled() || shutdownStarted()) return;
  const pick = resolveArtOfDay(now);
  if (!pick) return;
  const flag = `gallery.aotd.posted.${pick.date}`;
  const cur = kvGet(flag) || '';
  if (cur === '1' || cur === 'err' || cur === 'skip') return;
  if (cur.startsWith('pending:')) {
    const ts = Number(cur.slice(8));
    if (Number.isFinite(ts) && now - ts < PENDING_MS) return;
  }
  const row = db.prepare('SELECT file_id FROM gallery_arts WHERE id = ?').get(pick.artId) as any;
  if (!row?.file_id) { kvSet(flag, 'skip'); return; }
  const ch = getChannel();
  if (!ch?.canPost) return;
  kvSet(flag, `pending:${now}`);
  try {
    const [y, mo, d] = pick.date.split('-');
    const r = await callApi('sendPhoto', {
      chat_id: ch.id,
      photo: row.file_id,
      caption: `🎨 <b>Арт дня</b> · ${d}.${mo}.${y}`,
      parse_mode: 'HTML',
    });
    kvSet(flag, r?.ok ? '1' : 'err');
    if (!r?.ok) console.error('[gallery] art of day post failed', r?.description || '');
  } catch (e: any) {
    kvSet(flag, 'err');
    console.error('[gallery] art of day post failed', e?.message);
  }
}

let aotdTimer: NodeJS.Timeout | null = null;
export function stopArtOfDayScheduler() {
  if (aotdTimer) { clearInterval(aotdTimer); aotdTimer = null; }
}
export const artOfDaySchedulerRunning = () => aotdTimer != null;
/** The gallery's only timer; stopped at the start of the SIGTERM drain together with the other modules' timers. */
onShutdown(stopArtOfDayScheduler, 'gallery');

export function startArtOfDayScheduler() {
  if (aotdTimer || shutdownStarted() || !artOfDayPostEnabled()) return;
  aotdTimer = setInterval(() => postArtOfDayIfDue().catch(e => console.error('[gallery] art of day', e?.message)), 60_000);
  aotdTimer.unref?.();
  postArtOfDayIfDue().catch(e => console.error('[gallery] art of day', e?.message));
}

function shareAllowed(userId: number, now: number): boolean {
  const prev = (shareHits.get(userId) || []).filter(t => now - t < SHARE_WINDOW_MS);
  if (prev.length >= SHARE_LIMIT) { shareHits.set(userId, prev); return false; }
  prev.push(now);
  shareHits.set(userId, prev);
  return true;
}

async function callShare(method: string, body: Record<string, unknown>) {
  if (shareApi) return shareApi(method, body);
  if (!process.env.TELEGRAM_BOT_TOKEN) return { ok: false, description: 'no token' };
  return realTg(method, body);
}

async function shareArt(artId: number, user: { id: number; name: string }): Promise<GalleryReply> {
  const row = getArtRow(artId, user.id);
  if (!row) return { status: 404, body: { error: 'Арт не найден' } };
  if (!row.file_id) return { status: 409, body: { error: 'У арта нет картинки — поделиться им нельзя' } };
  if (!shareApi && !process.env.TELEGRAM_BOT_TOKEN) return { status: 503, body: { error: 'Нужен TELEGRAM_BOT_TOKEN' } };
  if (!shareAllowed(user.id, nowFn())) return { status: 429, body: { error: 'Слишком много отправок, попробуй чуть позже' } };
  const r = await callShare('savePreparedInlineMessage', {
    user_id: user.id,
    result: {
      type: 'photo',
      id: `g${artId}u${user.id}`.slice(0, 64),
      photo_file_id: row.file_id,
      ...(row.x_url ? { caption: String(row.x_url).slice(0, 1024) } : {}),
    },
    allow_user_chats: true,
    allow_bot_chats: true,
    allow_group_chats: true,
    allow_channel_chats: true,
  });
  const prepared = typeof r?.result === 'string' ? r.result : r?.result?.id;
  if (!r?.ok || !prepared) return { status: 502, body: { error: 'Не получилось подготовить сообщение' } };
  return { status: 200, body: { preparedMessageId: String(prepared) } };
}

/** Download a Telegram file by file_id. The bot file URL stays on the server. */
/** file_id -> file_path, cached for FILE_PATH_TTL_MS so a feed does not call getFile per thumbnail. */
async function telegramFilePath(fileId: string): Promise<string> {
  const now = nowFn();
  const hit = filePaths.get(fileId);
  if (hit && now - hit.at < FILE_PATH_TTL_MS) return hit.path;
  const meta = await realTg('getFile', { file_id: fileId });
  const path = String(meta?.result?.file_path || '');
  if (!meta?.ok || !path || path.includes('..') || path.startsWith('/') || !/^[\w./-]+$/.test(path)) return '';
  filePaths.delete(fileId);
  filePaths.set(fileId, { path, at: now });
  if (filePaths.size > FILE_PATH_CACHE_MAX) filePaths.delete(filePaths.keys().next().value as string);
  return path;
}

/** Reads at most `max` bytes; null when the body is longer (the download is cancelled there). */
async function readCapped(r: Response, max: number): Promise<Uint8Array | null> {
  if (!r.body) return new Uint8Array(0);
  const reader = r.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { await reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.byteLength; }
  return out;
}

/**
 * Download a Telegram file by file_id. The bot file URL (it carries the token) stays on the server:
 * no redirects, 10 MB cap (Content-Length and while streaming), and the bytes must be JPEG/PNG/WEBP —
 * Content-Type comes from that sniff, not from the file name.
 */
async function loadTelegramFile(fileId: string): Promise<Loaded> {
  if (fileLoader) return fileLoader(fileId);
  const token = process.env.TELEGRAM_BOT_TOKEN || '';
  if (!token) return { ok: false, status: 503, error: 'Нужен TELEGRAM_BOT_TOKEN' };
  const path = await telegramFilePath(fileId);
  if (!path) return { ok: false, status: 502, error: 'Не удалось получить файл' };
  let bytes: Uint8Array | null;
  try {
    const r = await fetch(`https://api.telegram.org/file/bot${token}/${path}`, { redirect: 'error', signal: AbortSignal.timeout(20_000) });
    if (!r.ok) {
      filePaths.delete(fileId); // the path may have expired
      await r.body?.cancel().catch(() => {});
      return { ok: false, status: 502, error: 'Не удалось скачать файл' };
    }
    const len = Number(r.headers.get('content-length') || 0);
    if (len > MAX_FILE_BYTES) {
      await r.body?.cancel().catch(() => {});
      return { ok: false, status: 502, error: 'Файл больше 10 МБ' };
    }
    bytes = await readCapped(r, MAX_FILE_BYTES);
  } catch {
    filePaths.delete(fileId);
    return { ok: false, status: 502, error: 'Не удалось скачать файл' };
  }
  if (!bytes) return { ok: false, status: 502, error: 'Файл больше 10 МБ' };
  // Lazy import: publish.ts imports this module, a static import back would be a cycle.
  const { sniffImage } = await import('./publish.ts');
  const img = sniffImage(bytes);
  if (!img) return { ok: false, status: 502, error: 'Файл не похож на картинку' };
  return { ok: true, bytes, mime: img.mime };
}

/** Full-size bytes of a Telegram file (art backup). Same checks as the public image endpoint. */
export const downloadTelegramFile = (fileId: string): Promise<Loaded> => loadTelegramFile(fileId);

/** Per-IP limit for /image and /thumb. */
function imageAllowed(client: string, now: number): { ok: true } | { ok: false; retryAfter: number } {
  const c = imageRate();
  const ip = client || 'unknown';
  const checks = [
    hit(`gallery:img:burst:${ip}`, c.burst, c.burstWindowMs, now),
    hit(`gallery:img:min:${ip}`, c.perMinute, 60_000, now),
  ];
  const failed = checks.find(x => !x.ok);
  return failed ? { ok: false, retryAfter: failed.retryAfterSec } : { ok: true };
}

async function sendImage(artId: number, kind: 'image' | 'thumb'): Promise<GalleryReply> {
  const row = db.prepare('SELECT file_id, thumb_file_id, hidden FROM gallery_arts WHERE id = ?').get(artId) as any;
  if (!row || row.hidden) return { status: 404, body: { error: 'Арт не найден' } };
  const fileId = kind === 'thumb' ? (row.thumb_file_id || row.file_id) : row.file_id;
  if (!fileId) return { status: 404, body: { error: 'У арта нет картинки' } };
  const got = await loadTelegramFile(fileId);
  if (!got.ok) return { status: got.status, body: { error: got.error } };
  return {
    status: 200,
    file: {
      bytes: got.bytes,
      headers: { 'content-type': got.mime, 'cache-control': FILE_CACHE, 'x-content-type-options': 'nosniff' },
    },
  };
}

function hideArt(artId: number): GalleryReply {
  const row = db.prepare('SELECT id FROM gallery_arts WHERE id = ? AND hidden = 0').get(artId) as any;
  if (!row) return { status: 404, body: { error: 'Арт не найден' } };
  db.prepare('UPDATE gallery_arts SET hidden = 1 WHERE id = ?').run(artId);
  return { status: 200, body: { ok: true, hidden: true } };
}

function emptyReactions(): ReactionCount[] {
  return REACTION_EMOJIS.map(emoji => ({ emoji, count: 0, mine: false }));
}

function loadReactionBag(ids: number[], userId: number | null) {
  const counts = new Map<string, number>();
  const mine = new Set<string>();
  if (!ids.length) return { counts, mine };
  if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'gallery_reactions'`).get()) return { counts, mine };
  const ph = ids.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT art_id, emoji, COUNT(*) AS c FROM gallery_reactions WHERE art_id IN (${ph}) GROUP BY art_id, emoji`
  ).all(...ids) as { art_id: number; emoji: string; c: number }[];
  for (const r of rows) counts.set(`${r.art_id}:${r.emoji}`, Number(r.c));
  if (userId) {
    const mineRows = db.prepare(
      `SELECT art_id, emoji FROM gallery_reactions WHERE user_id = ? AND art_id IN (${ph})`
    ).all(userId, ...ids) as { art_id: number; emoji: string }[];
    for (const r of mineRows) mine.add(`${r.art_id}:${r.emoji}`);
  }
  return { counts, mine };
}

function applyReactions(art: PublicArt, bag: { counts: Map<string, number>; mine: Set<string> }) {
  art.reactions = REACTION_EMOJIS.map(emoji => ({
    emoji,
    count: bag.counts.get(`${art.id}:${emoji}`) || 0,
    mine: bag.mine.has(`${art.id}:${emoji}`),
  }));
}

function finishArts(rows: any[], userId: number | null): PublicArt[] {
  const arts = rows.map(toPublic);
  const bag = loadReactionBag(arts.map(a => a.id), userId);
  for (const a of arts) applyReactions(a, bag);
  const favs = favoritesAmong(arts.map(a => a.id), userId);
  for (const a of arts) a.favorite = favs.has(a.id);
  return arts;
}

function reactionsOf(artId: number, userId: number | null): ReactionCount[] {
  const bag = loadReactionBag([artId], userId);
  return REACTION_EMOJIS.map(emoji => ({
    emoji,
    count: bag.counts.get(`${artId}:${emoji}`) || 0,
    mine: bag.mine.has(`${artId}:${emoji}`),
  }));
}

function visibleArt(artId: number): boolean {
  return !!db.prepare('SELECT 1 FROM gallery_arts WHERE id = ? AND hidden = 0').get(artId);
}

function socialAllowed(kind: 'react' | 'comment', userId: number, now: number) {
  if (isTelegramOwner(userId)) return { ok: true as const };
  const c = SOCIAL_LIMITS[kind];
  const checks = [
    hit(`gallery:${kind}:burst:${userId}`, c.burst, c.burstMs, now),
    hit(`gallery:${kind}:min:${userId}`, c.perMin, 60_000, now),
  ];
  const failed = checks.find(x => !x.ok);
  return failed ? { ok: false as const, retryAfter: failed.retryAfterSec } : { ok: true as const };
}

function tooFast(retryAfter: number): GalleryReply {
  return {
    status: 429,
    body: { error: 'Слишком часто. Подожди немного.', code: 'rate' },
    headers: { 'retry-after': String(retryAfter) },
  };
}

function displayName(name: string): string {
  const s = String(name || '').replace(/[\u0000-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return s || 'User';
}

const ZW_RE = /[\u200B-\u200D\uFEFF\u2060]/g;

function normalizeCommentText(input: unknown): { ok: true; text: string } | { ok: false; status: number; error: string; code: string } {
  if (typeof input !== 'string') return { ok: false, status: 400, error: 'Напиши комментарий', code: 'empty' };
  const s = input.replace(ZW_RE, '').replace(/\r\n/g, '\n').replace(/[^\S\n]+/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(s)) return { ok: false, status: 400, error: 'Некорректный комментарий', code: 'bad_chars' };
  const n = [...s].length;
  if (n === 0) return { ok: false, status: 400, error: 'Напиши комментарий', code: 'empty' };
  if (n > COMMENT_MAX) return { ok: false, status: 400, error: `Не длиннее ${COMMENT_MAX} символов`, code: 'too_long' };
  const links = s.match(/https?:\/\//gi);
  if (links && links.length > 3) return { ok: false, status: 400, error: 'Слишком много ссылок', code: 'links' };
  return { ok: true, text: s };
}

function commentView(r: any, userId: number | null): PublicComment {
  const mine = userId != null && Number(r.user_id) === userId;
  return {
    id: Number(r.id),
    author: { name: displayName(String(r.author_name || '')) },
    text: String(r.body || ''),
    createdAt: new Date(Number(r.created_at)).toISOString(),
    mine,
    canDelete: mine || (userId != null && isTelegramOwner(userId)),
  };
}

function listComments(artId: number, userId: number | null, pageRaw: string | null): GalleryReply {
  if (!visibleArt(artId)) return { status: 404, body: { error: 'Арт не найден' } };
  let page = 1;
  if (pageRaw != null && pageRaw !== '') {
    if (!/^[1-9]\d*$/.test(pageRaw) || Number(pageRaw) > 100000) return { status: 400, body: { error: 'Некорректная страница' } };
    page = Number(pageRaw);
  }
  const total = Number((db.prepare('SELECT COUNT(*) c FROM gallery_comments WHERE art_id = ?').get(artId) as any).c);
  const pages = total === 0 ? 0 : Math.ceil(total / COMMENT_PAGE);
  const rows = db.prepare(
    `SELECT id, user_id, author_name, body, created_at FROM gallery_comments WHERE art_id = ? ORDER BY id DESC LIMIT ? OFFSET ?`
  ).all(artId, COMMENT_PAGE, (page - 1) * COMMENT_PAGE) as any[];
  return {
    status: 200,
    body: {
      comments: rows.map(r => commentView(r, userId)),
      page,
      pageSize: COMMENT_PAGE,
      pages,
      total,
      hasMore: page < pages,
    },
  };
}

function addComment(artId: number, user: { id: number; name: string }, raw: unknown): GalleryReply {
  if (!visibleArt(artId)) return { status: 404, body: { error: 'Арт не найден' } };
  const text = normalizeCommentText(raw);
  if (!text.ok) return { status: text.status, body: { error: text.error, code: text.code } };
  const now = nowFn();
  const dup = db.prepare(
    'SELECT 1 FROM gallery_comments WHERE art_id = ? AND user_id = ? AND body = ? AND created_at > ?'
  ).get(artId, user.id, text.text, now - COMMENT_DUP_MS);
  if (dup) return { status: 429, body: { error: 'Такой комментарий уже есть', code: 'duplicate' }, headers: { 'retry-after': '30' } };
  const have = Number((db.prepare('SELECT COUNT(*) c FROM gallery_comments WHERE art_id = ? AND user_id = ?').get(artId, user.id) as any).c);
  if (have >= COMMENT_PER_ART) return { status: 429, body: { error: 'Слишком много комментариев к этому арту', code: 'cap' }, headers: { 'retry-after': '3600' } };
  const rl = socialAllowed('comment', user.id, now);
  if (!rl.ok) return tooFast(rl.retryAfter);
  const name = displayName(user.name);
  const id = Number(db.prepare(
    'INSERT INTO gallery_comments (art_id, user_id, author_name, body, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(artId, user.id, name, text.text, now).lastInsertRowid);
  const total = Number((db.prepare('SELECT COUNT(*) c FROM gallery_comments WHERE art_id = ?').get(artId) as any).c);
  return { status: 200, body: { comment: commentView({ id, user_id: user.id, author_name: name, body: text.text, created_at: now }, user.id), total } };
}

function deleteComment(artId: number, commentId: number, user: { id: number; name: string }): GalleryReply {
  if (!visibleArt(artId)) return { status: 404, body: { error: 'Арт не найден' } };
  const row = db.prepare('SELECT id, user_id FROM gallery_comments WHERE id = ? AND art_id = ?').get(commentId, artId) as any;
  if (!row) return { status: 404, body: { error: 'Комментарий не найден' } };
  if (Number(row.user_id) !== user.id && !isTelegramOwner(user.id)) return { status: 403, body: { error: 'forbidden' } };
  db.prepare('DELETE FROM gallery_comments WHERE id = ? AND art_id = ?').run(commentId, artId);
  const total = Number((db.prepare('SELECT COUNT(*) c FROM gallery_comments WHERE art_id = ?').get(artId) as any).c);
  return { status: 200, body: { ok: true, total } };
}

function toggleReaction(artId: number, user: { id: number; name: string }, emoji: unknown): GalleryReply {
  if (typeof emoji !== 'string' || !(REACTION_EMOJIS as readonly string[]).includes(emoji)) {
    return { status: 400, body: { error: 'Неизвестная реакция', code: 'bad_emoji' } };
  }
  if (!visibleArt(artId)) return { status: 404, body: { error: 'Арт не найден' } };
  const now = nowFn();
  const rl = socialAllowed('react', user.id, now);
  if (!rl.ok) return tooFast(rl.retryAfter);
  const existing = db.prepare('SELECT 1 FROM gallery_reactions WHERE art_id = ? AND user_id = ? AND emoji = ?').get(artId, user.id, emoji);
  if (existing) {
    db.prepare('DELETE FROM gallery_reactions WHERE art_id = ? AND user_id = ? AND emoji = ?').run(artId, user.id, emoji);
  } else {
    const inserted = db.prepare(
      'INSERT OR IGNORE INTO gallery_reactions (art_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)'
    ).run(artId, user.id, emoji, now).changes;
    if (inserted) {
      try {
        awardXp(`tg:${user.id}`, 'art_reaction', {
          eventKey: `gallery-react:${artId}:${user.id}:${emoji}`,
          name: user.name,
          now,
        });
      } catch (e: any) { console.error('[gallery] reaction xp', e?.message); }
    }
  }
  return { status: 200, body: { reactions: reactionsOf(artId, user.id) } };
}

function handleSocial(method: string, artId: number, kind: string, commentId: number | null, auth: GalleryAuth, pageRaw: string | null): GalleryReply {
  if (kind === 'reactions') {
    if (commentId != null) return { status: 404, body: { error: 'not found' } };
    if (method === 'GET') {
      if (!visibleArt(artId)) return { status: 404, body: { error: 'Арт не найден' } };
      return { status: 200, body: { reactions: reactionsOf(artId, userOf(auth)?.id ?? null) } };
    }
    if (method === 'POST') {
      const user = userOf(auth);
      if (!user) return { status: 401, body: { error: 'Только из Telegram Mini App' } };
      const emoji = auth.body && typeof auth.body === 'object' ? (auth.body as any).emoji : undefined;
      return toggleReaction(artId, user, emoji);
    }
    return { status: 405, body: { error: 'method not allowed' } };
  }
  if (kind === 'comments') {
    if (method === 'GET' && commentId == null) return listComments(artId, userOf(auth)?.id ?? null, pageRaw);
    if (method === 'POST' && commentId == null) {
      const user = userOf(auth);
      if (!user) return { status: 401, body: { error: 'Только из Telegram Mini App' } };
      const raw = auth.body && typeof auth.body === 'object' ? ((auth.body as any).text ?? (auth.body as any).body) : undefined;
      return addComment(artId, user, raw);
    }
    if (method === 'DELETE' && commentId != null) {
      const user = userOf(auth);
      if (!user) return { status: 401, body: { error: 'Только из Telegram Mini App' } };
      return deleteComment(artId, commentId, user);
    }
    return { status: 405, body: { error: 'method not allowed' } };
  }
  return { status: 404, body: { error: 'not found' } };
}

function userOf(auth: GalleryAuth): TgUser {
  if (!auth.initData) return null;
  return verifyInitData(auth.initData);
}

/**
 * Gallery HTTP API. Returns null when the path is not under /api/gallery.
 * initData is checked only for routes that need the user (list/detail/art-of-day when the
 * header is present, and like/share/hide). Image and thumb never verify it.
 */
export async function handleGallery(method: string, url: URL, auth: GalleryAuth = {}): Promise<GalleryReply | null> {
  const p = url.pathname;
  if (p !== '/api/gallery' && !p.startsWith('/api/gallery/')) return null;
  const m = method.toUpperCase();

  const media = /^\/api\/gallery\/(\d+)\/(image|thumb)$/.exec(p);
  if (media && m === 'GET') {
    const rl = imageAllowed(String(auth.client || ''), nowFn());
    if (!rl.ok) return { status: 429, body: { error: 'Слишком много запросов картинок, подожди немного' }, headers: { 'retry-after': String(rl.retryAfter) } };
    return sendImage(Number(media[1]), media[2] as 'image' | 'thumb');
  }
  if (media) return { status: 405, body: { error: 'method not allowed' } };

  if (p === '/api/gallery') {
    if (m !== 'GET') return { status: 405, body: { error: 'method not allowed' } };
    const sortRaw = url.searchParams.get('sort') || 'new';
    if (sortRaw !== 'new' && sortRaw !== 'top') return { status: 400, body: { error: 'sort: new или top' } };
    const pageRaw = url.searchParams.get('page');
    let page = 1;
    if (pageRaw != null && pageRaw !== '') {
      if (!/^[1-9]\d*$/.test(pageRaw) || Number(pageRaw) > 100000) return { status: 400, body: { error: 'Некорректная страница' } };
      page = Number(pageRaw);
    }
    let tag = '';
    const tagRaw = url.searchParams.get('tag');
    if (tagRaw != null && tagRaw.trim() !== '') {
      const tags = normalizeTags(tagRaw);
      if (!tags.ok) return { status: 400, body: { error: tags.error } };
      if (tags.tags.length !== 1) return { status: 400, body: { error: 'Укажи один тег' } };
      tag = tags.tags[0];
    }
    const user = userOf(auth);
    const groupRaw = (url.searchParams.get('group') || '').trim();
    if (groupRaw && !isGroup(groupRaw)) return { status: 400, body: { error: 'group: species, season или theme' } };
    const favOnly = /^(1|true)$/i.test(url.searchParams.get('fav') || '');
    if (favOnly && !user) return { status: 401, body: { error: 'Избранное только из Telegram Mini App' } };
    return { status: 200, body: listArts(page, sortRaw, tag, user?.id ?? null, { q: url.searchParams.get('q') || '', group: groupRaw as TagGroup | '', favOnly }) };
  }

  if (p === '/api/gallery/tags') {
    if (m !== 'GET') return { status: 405, body: { error: 'method not allowed' } };
    return { status: 200, body: listTags() };
  }

  if (p === '/api/gallery/art-of-day') {
    if (m !== 'GET') return { status: 405, body: { error: 'method not allowed' } };
    const pick = resolveArtOfDay();
    if (!pick) return { status: 404, body: { error: 'В галерее пока нет артов' } };
    const row = getArtRow(pick.artId, userOf(auth)?.id ?? null);
    if (!row) return { status: 404, body: { error: 'В галерее пока нет артов' } };
    const viewer = userOf(auth)?.id ?? null;
    return { status: 200, body: { date: pick.date, art: finishArts([row], viewer)[0] } };
  }

  if (p === '/api/gallery/week-top') {
    if (m !== 'GET') return { status: 405, body: { error: 'method not allowed' } };
    const view = weekTopView(nowFn());
    const userId = userOf(auth)?.id ?? null;
    const arts: (ReturnType<typeof toPublic> & { place: number; weekLikes: number })[] = [];
    for (const item of view.arts) {
      const row = getArtRow(item.id, userId);
      if (!row) continue;
      arts.push({ ...toPublic(row), place: item.place, weekLikes: item.likes });
    }
    return { status: 200, body: { week: view.week, from: view.from, to: view.to, tz: view.tz, posted: view.posted, arts } };
  }

  const one = /^\/api\/gallery\/(\d+)$/.exec(p);
  if (one) {
    const id = Number(one[1]);
    if (m === 'GET') {
      const viewer = userOf(auth)?.id ?? null;
      const row = getArtRow(id, viewer);
      return row ? { status: 200, body: finishArts([row], viewer)[0] } : { status: 404, body: { error: 'Арт не найден' } };
    }
    if (m === 'DELETE') {
      const admin = !!auth.admin;
      const user = admin ? null : userOf(auth);
      if (!admin && !(user && isTelegramOwner(user.id))) return { status: 403, body: { error: 'forbidden' } };
      return hideArt(id);
    }
    return { status: 405, body: { error: 'method not allowed' } };
  }

  const thread = /^\/api\/gallery\/(\d+)\/(reactions|comments)(?:\/(\d+))?$/.exec(p);
  if (thread) {
    return handleSocial(m, Number(thread[1]), thread[2], thread[3] != null ? Number(thread[3]) : null, auth, url.searchParams.get('page'));
  }

  const favRoute = /^\/api\/gallery\/(\d+)\/favorite$/.exec(p);
  if (favRoute) {
    const user = userOf(auth);
    if (!user) return { status: 401, body: { error: 'Только из Telegram Mini App' } };
    if (m !== 'POST' && m !== 'DELETE') return { status: 405, body: { error: 'method not allowed' } };
    const id = Number(favRoute[1]);
    if (!visibleArt(id)) return { status: 404, body: { error: 'Арт не найден' } };
    return { status: 200, body: { favorite: setFavorite(id, user.id, m === 'POST'), count: favoriteCount(user.id) } };
  }

  const tagsRoute = /^\/api\/gallery\/(\d+)\/tags$/.exec(p);
  if (tagsRoute) {
    if (m !== 'PUT') return { status: 405, body: { error: 'method not allowed' } };
    const user = auth.admin ? null : userOf(auth);
    if (!auth.admin && !(user && isTelegramOwner(user.id))) return { status: 403, body: { error: 'forbidden' } };
    const id = Number(tagsRoute[1]);
    if (!visibleArt(id)) return { status: 404, body: { error: 'Арт не найден' } };
    const norm = normalizeTags((auth.body as any)?.tags);
    if (!norm.ok) return { status: 400, body: { error: norm.error } };
    db.prepare('UPDATE gallery_arts SET tags = ? WHERE id = ?').run(JSON.stringify(norm.tags), id);
    const row = getArtRow(id, user?.id ?? null);
    return { status: 200, body: row ? finishArts([row], user?.id ?? null)[0] : { ok: true, tags: norm.tags } };
  }

  const sub = /^\/api\/gallery\/(\d+)\/(like|share)$/.exec(p);
  if (sub) {
    const id = Number(sub[1]);
    const action = sub[2];
    const user = userOf(auth);
    if (!user) return { status: 401, body: { error: 'Только из Telegram Mini App' } };
    if (action === 'like' && m === 'POST') return setLike(id, user, true);
    if (action === 'like' && m === 'DELETE') return setLike(id, user, false);
    if (action === 'share' && m === 'POST') return shareArt(id, user);
    return { status: 405, body: { error: 'method not allowed' } };
  }

  return { status: 404, body: { error: 'not found' } };
}

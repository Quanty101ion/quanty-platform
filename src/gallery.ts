/**
 * Public art gallery. Every successful POST /api/publish-art is stored here
 * (file id, post URL, sha256, time, optional tags and x_url). Likes are one per
 * Telegram user. Art of the day is chosen once per Asia/Yekaterinburg date.
 */
import { createHash } from 'node:crypto';
import { db } from './db.ts';
import { ownerTelegramId } from './auth.ts';
import { getChannel, callApi } from './channel.ts';
import { tg as realTg } from './tgapi.ts';
import { awardXp } from './xp-hook.ts';

const PAGE_SIZE = 20;
export const GALLERY_PAGE_SIZE = PAGE_SIZE;
export const TZ_NAME = 'Asia/Yekaterinburg';
const TZ_OFFSET_MS = 5 * 3_600_000;
const TAG_RE = /^[\p{L}\p{N}_-]{1,32}$/u;

db.exec(`
CREATE TABLE IF NOT EXISTS gallery_arts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  published_id INTEGER UNIQUE,
  file_id TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  sha TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]',
  x_url TEXT NOT NULL DEFAULT '',
  author_key TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS gallery_arts_created ON gallery_arts (created_at DESC, id DESC);
CREATE TABLE IF NOT EXISTS gallery_likes (
  art_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (art_id, user_id)
);
CREATE INDEX IF NOT EXISTS gallery_likes_art ON gallery_likes (art_id);
`);

export type GalleryArt = {
  id: number;
  fileId: string;
  url: string;
  sha: string;
  createdAt: string;
  tags: string[];
  xUrl: string | null;
  likes: number;
  liked: boolean;
};
export type TgUser = { id: number; name: string } | null;
export type GalleryReply = { status: number; body: unknown };

let nowFn = () => Date.now();
/** Tests pin the clock (art of the day and like XP timestamps). */
export const _setNow = (f: () => number) => { nowFn = f; };

type ShareApi = (method: string, body?: Record<string, unknown>) => Promise<any>;
let shareApi: ShareApi = realTg;
/** Tests stub savePreparedInlineMessage. */
export const _setShareApi = (f: ShareApi) => { shareApi = f; };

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

/** Stable pick: sha256(day) modulo the sorted id list. The stored id does not move for the rest of that date. */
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

export function normalizeXUrl(input: unknown): { ok: true; xUrl: string } | { ok: false; error: string } {
  if (input == null || input === '') return { ok: true, xUrl: '' };
  const s = String(input).trim();
  if (s.length > 500) return { ok: false, error: 'x_url слишком длинный' };
  let u: URL;
  try { u = new URL(s); } catch { return { ok: false, error: 'Некорректный x_url' }; }
  if (u.protocol !== 'https:') return { ok: false, error: 'x_url: только https' };
  return { ok: true, xUrl: u.toString() };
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

function toArt(r: any): GalleryArt {
  return {
    id: Number(r.id),
    fileId: String(r.file_id || ''),
    url: String(r.url || ''),
    sha: String(r.sha || ''),
    createdAt: new Date(Number(r.created_at)).toISOString(),
    tags: parseTags(String(r.tags || '[]')),
    xUrl: r.x_url ? String(r.x_url) : null,
    likes: Number(r.likes || 0),
    liked: Number(r.liked) === 1,
  };
}

const ART_SELECT = `
  SELECT id, file_id, url, sha, created_at, tags, x_url,
    (SELECT COUNT(*) FROM gallery_likes l WHERE l.art_id = gallery_arts.id) AS likes,
    EXISTS(SELECT 1 FROM gallery_likes l WHERE l.art_id = gallery_arts.id AND l.user_id = ?) AS liked
  FROM gallery_arts`;

/** Copy already-published arts into the gallery. Idempotent; does not update or delete published_arts. */
export function backfillPublishedArts() {
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='published_arts'").get();
  if (!has) return 0;
  const author = defaultAuthorKey();
  return db.prepare(`
    INSERT INTO gallery_arts (published_id, file_id, url, sha, created_at, tags, x_url, author_key)
    SELECT p.id, '', COALESCE(p.tg_url, ''), p.sha, p.ts, '[]', '', ?
    FROM published_arts p
    WHERE NOT EXISTS (SELECT 1 FROM gallery_arts g WHERE g.published_id = p.id)
  `).run(author).changes;
}

export type GalleryRecord = {
  publishedId: number;
  fileId: string;
  url: string;
  sha: string;
  createdAt: number;
  tags?: string[];
  xUrl?: string;
  /** undefined → channel owner (OWNER_TELEGRAM_ID). '' → no author. */
  authorKey?: string;
};

export function recordGalleryArt(row: GalleryRecord): number {
  const tagsNorm = normalizeTags(row.tags || []);
  const tags = JSON.stringify(tagsNorm.ok ? tagsNorm.tags : []);
  const xNorm = normalizeXUrl(row.xUrl || '');
  const xUrl = xNorm.ok ? xNorm.xUrl : '';
  const author = row.authorKey === undefined ? defaultAuthorKey() : row.authorKey;
  const existing = db.prepare('SELECT id FROM gallery_arts WHERE published_id = ?').get(row.publishedId) as any;
  if (existing) {
    db.prepare('UPDATE gallery_arts SET file_id = ?, url = ?, sha = ?, tags = ?, x_url = ?, author_key = ? WHERE id = ?')
      .run(row.fileId, row.url, row.sha, tags, xUrl, author, existing.id);
    return Number(existing.id);
  }
  return Number(db.prepare(`INSERT INTO gallery_arts (published_id, file_id, url, sha, created_at, tags, x_url, author_key)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(row.publishedId, row.fileId, row.url, row.sha, row.createdAt, tags, xUrl, author).lastInsertRowid);
}

function listArts(page: number, sort: 'new' | 'top', tag: string, userId: number | null) {
  const where = `WHERE (? = '' OR EXISTS (SELECT 1 FROM json_each(gallery_arts.tags) j WHERE j.value = ?))`;
  const order = sort === 'top' ? 'ORDER BY likes DESC, created_at DESC, id DESC' : 'ORDER BY created_at DESC, id DESC';
  const total = Number((db.prepare(`SELECT COUNT(*) c FROM gallery_arts ${where}`).get(tag, tag) as any).c);
  const rows = db.prepare(`${ART_SELECT} ${where} ${order} LIMIT ? OFFSET ?`)
    .all(userId ?? 0, tag, tag, PAGE_SIZE, (page - 1) * PAGE_SIZE) as any[];
  return {
    arts: rows.map(toArt),
    page,
    pageSize: PAGE_SIZE,
    pages: total === 0 ? 0 : Math.ceil(total / PAGE_SIZE),
    total,
    sort,
    tag: tag || null,
  };
}

function getArt(id: number, userId: number | null): GalleryArt | null {
  const r = db.prepare(`${ART_SELECT} WHERE id = ?`).get(userId ?? 0, id) as any;
  return r ? toArt(r) : null;
}

function listTags() {
  const rows = db.prepare(`
    SELECT j.value AS tag, COUNT(*) AS count
    FROM gallery_arts, json_each(gallery_arts.tags) j
    GROUP BY j.value
    ORDER BY count DESC, tag ASC`).all() as any[];
  return { tags: rows.map(r => ({ tag: String(r.tag), count: Number(r.count) })) };
}

function likeCount(artId: number, userId: number) {
  const likes = Number((db.prepare('SELECT COUNT(*) c FROM gallery_likes WHERE art_id = ?').get(artId) as any).c);
  const liked = !!db.prepare('SELECT 1 FROM gallery_likes WHERE art_id = ? AND user_id = ?').get(artId, userId);
  return { liked, likes };
}

function setLike(artId: number, user: { id: number; name: string }, on: boolean): GalleryReply {
  const row = db.prepare('SELECT id, author_key FROM gallery_arts WHERE id = ?').get(artId) as any;
  if (!row) return { status: 404, body: { error: 'Арт не найден' } };
  if (on) {
    const inserted = db.prepare('INSERT OR IGNORE INTO gallery_likes (art_id, user_id, created_at) VALUES (?, ?, ?)').run(artId, user.id, nowFn()).changes;
    if (inserted) {
      const author = String(row.author_key || '');
      try {
        awardXp(`tg:${user.id}`, 'like', {
          eventKey: `like:${artId}:${user.id}`,
          ...(author ? { targetUserId: author } : {}),
          name: user.name,
          now: nowFn(),
        });
      } catch (e: any) { console.error('[gallery] xp', e?.message); }
    }
  } else {
    db.prepare('DELETE FROM gallery_likes WHERE art_id = ? AND user_id = ?').run(artId, user.id);
  }
  return { status: 200, body: likeCount(artId, user.id) };
}

export function resolveArtOfDay(now = nowFn()): { date: string; artId: number } | null {
  const date = yekaterinburgDateKey(now);
  const key = `gallery.aotd.${date}`;
  const ids = (db.prepare('SELECT id FROM gallery_arts ORDER BY id').all() as any[]).map(r => Number(r.id));
  if (!ids.length) return null;
  const saved = Number(kvGet(key) || 0);
  if (saved && ids.includes(saved)) return { date, artId: saved };
  const artId = pickArtId(ids, date);
  kvSet(key, String(artId));
  return { date, artId };
}

async function maybePostArtOfDay(date: string, art: GalleryArt) {
  if (!artOfDayPostEnabled()) return;
  const flag = `gallery.aotd.posted.${date}`;
  const cur = kvGet(flag);
  if (cur === '1' || cur === 'pending' || cur === 'err' || cur === 'skip') return;
  if (!art.fileId) { kvSet(flag, 'skip'); return; }
  const ch = getChannel();
  if (!ch?.canPost) return;
  kvSet(flag, 'pending');
  try {
    const [y, mo, d] = date.split('-');
    const r = await callApi('sendPhoto', {
      chat_id: ch.id,
      photo: art.fileId,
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

async function shareArt(artId: number, user: { id: number; name: string }): Promise<GalleryReply> {
  const art = getArt(artId, user.id);
  if (!art) return { status: 404, body: { error: 'Арт не найден' } };
  if (!process.env.TELEGRAM_BOT_TOKEN) return { status: 503, body: { error: 'Нужен TELEGRAM_BOT_TOKEN' } };
  if (!art.fileId) return { status: 409, body: { error: 'У арта нет file_id — поделиться им пока нельзя' } };
  const r = await shareApi('savePreparedInlineMessage', {
    user_id: user.id,
    result: {
      type: 'photo',
      id: `g${art.id}u${user.id}`.slice(0, 64),
      photo_file_id: art.fileId,
      ...(art.xUrl ? { caption: art.xUrl.slice(0, 1024) } : {}),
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

const needUser = (user: TgUser): GalleryReply | null => user ? null : { status: 401, body: { error: 'Только из Telegram Mini App' } };

/**
 * Gallery HTTP API. Returns null when the path is not under /api/gallery.
 * `user` is the verified Mini App user (X-Telegram-Init-Data), or null.
 */
export async function handleGallery(method: string, url: URL, user: TgUser): Promise<GalleryReply | null> {
  const p = url.pathname;
  if (p !== '/api/gallery' && !p.startsWith('/api/gallery/')) return null;
  const m = method.toUpperCase();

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
    return { status: 200, body: listArts(page, sortRaw, tag, user?.id ?? null) };
  }

  if (p === '/api/gallery/tags') {
    if (m !== 'GET') return { status: 405, body: { error: 'method not allowed' } };
    return { status: 200, body: listTags() };
  }

  if (p === '/api/gallery/art-of-day') {
    if (m !== 'GET') return { status: 405, body: { error: 'method not allowed' } };
    const pick = resolveArtOfDay();
    if (!pick) return { status: 404, body: { error: 'В галерее пока нет артов' } };
    const art = getArt(pick.artId, user?.id ?? null);
    if (!art) return { status: 404, body: { error: 'В галерее пока нет артов' } };
    await maybePostArtOfDay(pick.date, art);
    return { status: 200, body: { date: pick.date, tz: TZ_NAME, art } };
  }

  const one = /^\/api\/gallery\/(\d+)$/.exec(p);
  if (one) {
    if (m !== 'GET') return { status: 405, body: { error: 'method not allowed' } };
    const art = getArt(Number(one[1]), user?.id ?? null);
    return art ? { status: 200, body: art } : { status: 404, body: { error: 'Арт не найден' } };
  }

  const sub = /^\/api\/gallery\/(\d+)\/(like|share)$/.exec(p);
  if (sub) {
    const id = Number(sub[1]);
    const action = sub[2];
    const denied = needUser(user);
    if (denied || !user) return denied;
    if (action === 'like' && m === 'POST') return setLike(id, user, true);
    if (action === 'like' && m === 'DELETE') return setLike(id, user, false);
    if (action === 'share' && m === 'POST') return shareArt(id, user);
    return { status: 405, body: { error: 'method not allowed' } };
  }

  return { status: 404, body: { error: 'not found' } };
}

/**
 * Channel arts that were posted to @Quanty_family outside the Hub (directly through the Telegram bot API)
 * never reached published_arts / gallery_arts, so the gallery and the admin card "Сайт-портфолио" stopped at TG 528.
 *
 * This module only writes to the Hub database (and local image files on the volume):
 * - recordChannelArt(): called for new channel_post updates that carry a single photo; uses the file_id from the update.
 * - importChannelArts(): admin import of already published posts by Telegram message id, with a stored file_id
 *   (vk_backfill.file_id) or an uploaded image kept on the volume.
 * Nothing here calls Telegram, Discord, X or VK, and nothing is added to portfolio_arts:
 * imported arts show in the admin list as "не на сайте" until the owner picks them.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { db } from './db.ts';

export const LOCAL_PREFIX = 'local:';
const CHANNEL_USERNAME = 'Quanty_family';
const CHANNEL_ID = -1004428564359;

export const localRoot = (env: NodeJS.ProcessEnv = process.env) => join(env.DATA_DIR || './data', 'gallery-local');

export function isLocalFileId(fileId: string): boolean {
  return typeof fileId === 'string' && fileId.startsWith(LOCAL_PREFIX);
}

function localName(fileId: string): string | null {
  const name = fileId.slice(LOCAL_PREFIX.length);
  return /^tg-\d{1,12}$/.test(name) ? name : null;
}

function sniff(b: Uint8Array): { ext: string; mime: string } | null {
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8) return { ext: 'jpg', mime: 'image/jpeg' };
  if (b.length > 12 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { ext: 'png', mime: 'image/png' };
  if (b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  return null;
}

/** Bytes of an image kept on the volume (file_id "local:tg-<message id>"). Same reply shape as the Telegram loader. */
export function readLocalImage(fileId: string): { ok: true; bytes: Uint8Array; mime: string } | { ok: false; status: number; error: string } {
  const name = localName(fileId);
  if (!name) return { ok: false, status: 404, error: 'У арта нет картинки' };
  for (const ext of ['jpg', 'png', 'webp']) {
    const p = join(localRoot(), `${name}.${ext}`);
    if (!existsSync(p)) continue;
    try {
      const bytes = new Uint8Array(readFileSync(p));
      const img = sniff(bytes);
      if (!img) return { ok: false, status: 502, error: 'Файл не похож на картинку' };
      return { ok: true, bytes, mime: img.mime };
    } catch {
      return { ok: false, status: 502, error: 'Не удалось прочитать файл' };
    }
  }
  return { ok: false, status: 404, error: 'Файла арта нет на сервере' };
}

function saveLocalImage(messageId: number, bytes: Uint8Array): string {
  const img = sniff(bytes);
  if (!img) throw new Error('not an image');
  mkdirSync(localRoot(), { recursive: true });
  const name = `tg-${messageId}`;
  const final = join(localRoot(), `${name}.${img.ext}`);
  const tmp = `${final}.tmp`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, final);
  return `${LOCAL_PREFIX}${name}`;
}

function kvGet(k: string): string | null {
  try { return (db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as any)?.v ?? null; } catch { return null; }
}

const tableExists = (name: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);

export function channelPostUrl(messageId: number): string {
  const u = kvGet('ch.username');
  return `https://t.me/${u || CHANNEL_USERNAME}/${messageId}`;
}

function messageIdFromUrl(url: string): number {
  const m = /\/(\d+)(?:\?.*)?$/.exec(String(url || ''));
  return m ? Number(m[1]) : 0;
}

/** Telegram message ids already represented in the gallery or in published_arts. */
export function knownChannelIds(): Set<number> {
  const ids = new Set<number>();
  if (tableExists('gallery_arts')) {
    for (const r of db.prepare('SELECT url FROM gallery_arts').all() as any[]) {
      const id = messageIdFromUrl(r.url);
      if (id) ids.add(id);
    }
  }
  if (tableExists('published_arts')) {
    for (const r of db.prepare('SELECT tg_message_id FROM published_arts WHERE tg_message_id IS NOT NULL').all() as any[]) ids.add(Number(r.tg_message_id));
  }
  return ids;
}

function defaultAuthor(): string {
  const owner = String(process.env.OWNER_TELEGRAM_ID || '').trim();
  return owner ? `tg:${owner}` : '';
}

function insertGalleryRow(row: { messageId: number; fileId: string; thumbFileId: string; thumbPx: number; sha: string; createdAt: number; tags: string[] }): number {
  return Number(db.prepare(`INSERT INTO gallery_arts
    (published_id, file_id, thumb_file_id, thumb_px, url, sha, created_at, tags, author_key, author_name, title, caption)
    VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, '', '', '')`)
    .run(row.fileId, row.thumbFileId, row.thumbPx, channelPostUrl(row.messageId), row.sha, row.createdAt, JSON.stringify(row.tags), defaultAuthor()).lastInsertRowid);
}

function isOurChannel(chat: any): boolean {
  if (!chat) return false;
  const chId = Number(kvGet('ch.id') || 0);
  if (chId && Number(chat.id) === chId) return true;
  if (Number(chat.id) === CHANNEL_ID) return true;
  return String(chat.username || '').toLowerCase() === CHANNEL_USERNAME.toLowerCase();
}

// Same choice as gallery.pickPhotoSizes, kept local so this module does not import gallery.ts (cycle).
function pickSizes(photos: any[]): { fileId: string; thumbFileId: string; thumbPx: number } {
  const list = photos.filter(p => p && typeof p.file_id === 'string' && p.file_id);
  if (!list.length) return { fileId: '', thumbFileId: '', thumbPx: 0 };
  const side = (p: any) => Math.max(Number(p.width) || 0, Number(p.height) || 0);
  const largest = list.reduce((a, b) => (side(b) >= side(a) ? b : a), list[list.length - 1]);
  const big = list.filter(p => side(p) >= 640).sort((a, b) => side(a) - side(b))[0];
  const thumb = big || largest;
  return { fileId: String(largest.file_id), thumbFileId: String(thumb.file_id), thumbPx: side(thumb) };
}

const NOT_ART = /топ недели|top of the week|итоги голосования|poll results/i;

/**
 * New post in the channel (channel_post update). Records a single photo as a gallery art unless the post
 * is already known (published through the Hub, or imported). Albums, videos and non-photo posts are ignored.
 * Returns the new gallery id, or 0 when nothing was added.
 */
export function recordChannelArt(post: any): number {
  try {
    if (!post || !isOurChannel(post.chat)) return 0;
    const messageId = Number(post.message_id);
    if (!Number.isInteger(messageId) || messageId <= 0) return 0;
    if (post.media_group_id) return 0;
    const photos = Array.isArray(post.photo) ? post.photo : [];
    if (!photos.length) return 0;
    const text = String(post.caption || post.text || '');
    if (NOT_ART.test(text)) return 0;
    if (!tableExists('gallery_arts')) return 0;
    if (knownChannelIds().has(messageId)) return 0;
    const { fileId, thumbFileId, thumbPx } = pickSizes(photos);
    if (!fileId) return 0;
    const tags = post.has_media_spoiler || /^\s*18\s*\+/i.test(text) ? ['18plus'] : [];
    const sha = createHash('sha256').update(`tg:${messageId}:${fileId}`).digest('hex');
    const createdAt = Number(post.date) > 0 ? Number(post.date) * 1000 : Date.now();
    const id = insertGalleryRow({ messageId, fileId, thumbFileId, thumbPx, sha, createdAt, tags });
    console.log(`[gallery] channel post ${messageId} -> gallery #${id}`);
    return id;
  } catch (e: any) {
    console.error('[gallery] channel post not recorded:', e?.message);
    return 0;
  }
}

export type ImportItem = {
  tgMessageId: number;
  fileId?: string;
  image?: string;
  createdAt?: number | string;
  tags?: string[];
  adult?: boolean;
};

export type ImportReport = {
  dryRun: boolean;
  added: { tgMessageId: number; galleryId: number | null; source: 'file_id' | 'stored' | 'upload' }[];
  skipped: { tgMessageId: number; reason: string }[];
};

function storedFileId(messageId: number): string {
  if (!tableExists('vk_backfill')) return '';
  const r = db.prepare("SELECT file_id FROM vk_backfill WHERE tg_message_id = ? AND COALESCE(file_id, '') != '' ORDER BY rowid DESC LIMIT 1").get(messageId) as any;
  return r ? String(r.file_id) : '';
}

function decodeImage(raw: unknown): Uint8Array | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const bytes = new Uint8Array(Buffer.from(s.replace(/^data:image\/[\w+.-]+;base64,/, ''), 'base64'));
  return bytes.length ? bytes : null;
}

export const IMPORT_MAX_ITEMS = 40;

/**
 * Admin import. dryRun defaults to true. Never posts anywhere and never touches portfolio_arts.
 * Image source per item: explicit fileId, else vk_backfill.file_id, else uploaded base64 image (kept on the volume).
 */
export function importChannelArts(body: any): { ok: true; report: ImportReport } | { ok: false; status: number; error: string } {
  const dryRun = body?.dryRun !== false;
  const items: ImportItem[] = Array.isArray(body?.items) ? body.items : [];
  if (!items.length) return { ok: false, status: 400, error: 'items: [{tgMessageId, fileId?, image?, createdAt?, tags?, adult?}]' };
  if (items.length > IMPORT_MAX_ITEMS) return { ok: false, status: 400, error: `Не больше ${IMPORT_MAX_ITEMS} артов за раз` };
  const known = knownChannelIds();
  const report: ImportReport = { dryRun, added: [], skipped: [] };
  const seen = new Set<number>();
  for (const it of items) {
    const messageId = Number(it?.tgMessageId);
    if (!Number.isInteger(messageId) || messageId <= 0) { report.skipped.push({ tgMessageId: messageId || 0, reason: 'неверный tgMessageId' }); continue; }
    if (seen.has(messageId)) { report.skipped.push({ tgMessageId: messageId, reason: 'повтор в запросе' }); continue; }
    seen.add(messageId);
    if (known.has(messageId)) { report.skipped.push({ tgMessageId: messageId, reason: 'уже в галерее' }); continue; }
    let fileId = String(it?.fileId || '').trim();
    let source: 'file_id' | 'stored' | 'upload' = 'file_id';
    let bytes: Uint8Array | null = null;
    if (fileId && (isLocalFileId(fileId) || !/^[\w-]{10,200}$/.test(fileId))) { report.skipped.push({ tgMessageId: messageId, reason: 'неверный fileId' }); continue; }
    if (!fileId) {
      fileId = storedFileId(messageId);
      if (fileId) source = 'stored';
    }
    if (!fileId) {
      bytes = decodeImage(it?.image);
      if (!bytes) { report.skipped.push({ tgMessageId: messageId, reason: 'нет file_id и нет картинки' }); continue; }
      if (!sniff(bytes)) { report.skipped.push({ tgMessageId: messageId, reason: 'нужна картинка JPEG, PNG или WEBP' }); continue; }
      if (bytes.length > 10 * 1024 * 1024) { report.skipped.push({ tgMessageId: messageId, reason: 'файл больше 10 МБ' }); continue; }
      source = 'upload';
    }
    let createdAt = Date.now();
    if (it?.createdAt != null) {
      const t = typeof it.createdAt === 'number' ? it.createdAt : Date.parse(String(it.createdAt));
      if (!Number.isFinite(t)) { report.skipped.push({ tgMessageId: messageId, reason: 'неверная дата createdAt' }); continue; }
      createdAt = t;
    }
    const tags = Array.isArray(it?.tags) ? it.tags.map(t => String(t).toLowerCase().slice(0, 40)).filter(Boolean).slice(0, 20) : [];
    if (it?.adult && !tags.includes('18plus')) tags.push('18plus');
    let galleryId: number | null = null;
    if (!dryRun) {
      if (bytes) fileId = saveLocalImage(messageId, bytes);
      const sha = bytes ? createHash('sha256').update(bytes).digest('hex') : createHash('sha256').update(`tg:${messageId}:${fileId}`).digest('hex');
      galleryId = insertGalleryRow({ messageId, fileId, thumbFileId: '', thumbPx: 0, sha, createdAt, tags });
      known.add(messageId);
    }
    report.added.push({ tgMessageId: messageId, galleryId, source });
  }
  return { ok: true, report };
}

/** Stored channel file ids that are not in the gallery yet (read-only helper for the admin preview). */
export function storedChannelCandidates(): { tgMessageId: number; hasFileId: boolean }[] {
  if (!tableExists('vk_backfill')) return [];
  const known = knownChannelIds();
  return (db.prepare('SELECT tg_message_id, file_id FROM vk_backfill ORDER BY tg_message_id').all() as any[])
    .filter(r => !known.has(Number(r.tg_message_id)))
    .map(r => ({ tgMessageId: Number(r.tg_message_id), hasFileId: !!r.file_id }));
}

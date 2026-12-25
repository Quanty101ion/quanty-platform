/**
 * VK backfill of channel arts that are not on the Quanty family wall yet.
 *
 * Anchor confirmed by the owner: the last arts already on VK are Telegram posts 601–610
 * (@Quanty_family, shark beach batch, 2026-12-18). Backfill is every single-art post after that
 * in the ranges from VK_BACKFILL_RANGES (default 611–710, 716–745 and 747–756).
 * Non-art posts (711 «Топ недели» and the rest of 711–715) stay outside those ranges.
 * A post with no single photo, or a deleted channel post, is skipped.
 *
 * Image and caption come from Hub history when published_arts.tg_message_id (or tg_url) matches.
 * Otherwise the bot, as channel admin, forwards the channel post to the owner, reads the photo
 * and caption, and deletes the forward. Preview does not start the queue. Start and pause are
 * explicit. The queue is stored in SQLite, throttled to 40 posts / 24 h and ~30 min apart, and
 * never posts the same Telegram message twice.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { db } from './db.ts';
import { onShutdown } from './shutdown.ts';
import { ownerTelegramId } from './auth.ts';
import { callApi, getChannel } from './channel.ts';
import { vkReady } from './vkauth.ts';
import { postArtToVk, vkCaption, type VkArtResult } from './vkpost.ts';
import { redact } from './net.ts';

export const VK_BACKFILL_PER_DAY = 40;
export const VK_BACKFILL_SPACING_MS = 2 * 60_000;
/** Pause between backfill posts. Override with VK_BACKFILL_SPACING_MS. */
export function vkBackfillSpacingMs(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.VK_BACKFILL_SPACING_MS);
  if (Number.isFinite(n) && n >= 1_000 && n <= 30 * 60_000) return Math.floor(n);
  return VK_BACKFILL_SPACING_MS;
}
const FLOOD_CODES = new Set([9, 14]);
function isVkFlood(result: VkArtResult): boolean {
  if (result.status !== 'failed') return false;
  if (result.code && FLOOD_CODES.has(result.code)) return true;
  return /flood control|too many requests|captcha/i.test(result.error);
}
/** Temporary upload/save failures and flood control. These stay pending and are retried. */
export function isRetryableVkError(error: string, code?: number): boolean {
  if (code === 9 || code === 14 || code === 6 || code === 10 || code === 22) return true;
  return /flood control|too many requests|captcha|photo is undefined|пустой photo|загрузка фото|HTTP 5|timeout|fetch failed|network/i.test(error);
}
export const VK_BACKFILL_CHANNEL = 'Quanty_family';
/** Last Telegram message already represented on the VK wall. */
export const VK_BACKFILL_ANCHOR = 610;
/** Default Telegram ranges. Override with VK_BACKFILL_RANGES, e.g. "611-710,716-745,747-756". */
export const VK_BACKFILL_RANGES_DEFAULT = '611-710,716-745,747-756';
export const VK_BACKFILL_TICK_MS = 15_000;
const DAY_MS = 24 * 60 * 60_000;

/** Parse "611-710,716-745,747-756". A bare id is a one-post range. Invalid text returns null. */
export function parseVkBackfillRanges(raw: string): [number, number][] | null {
  const parts = String(raw || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  const ranges: [number, number][] = [];
  for (const part of parts) {
    const m = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part);
    if (!m) return null;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 1 || b < a || b - a > 5000) return null;
    ranges.push([a, b]);
  }
  return ranges;
}

export function vkBackfillRanges(env: NodeJS.ProcessEnv = process.env): [number, number][] {
  const parsed = parseVkBackfillRanges(String(env.VK_BACKFILL_RANGES || ''));
  return parsed || parseVkBackfillRanges(VK_BACKFILL_RANGES_DEFAULT)!;
}

/** @deprecated Use vkBackfillRanges(). Kept so older callers still see the default ranges. */
export const VK_BACKFILL_RANGES: [number, number][] = parseVkBackfillRanges(VK_BACKFILL_RANGES_DEFAULT)!;

const kvGet = (k: string): string | null => (db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as any)?.v ?? null;
const kvSet = (k: string, v: string) => { db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v); };

export function backfillMessageIds(env: NodeJS.ProcessEnv = process.env): number[] {
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const [a, b] of vkBackfillRanges(env)) {
    for (let n = a; n <= b; n++) {
      if (seen.has(n)) continue;
      seen.add(n);
      ids.push(n);
    }
  }
  return ids;
}

export type VkBackfillState = 'idle' | 'running' | 'paused';
export function vkBackfillState(): VkBackfillState {
  const s = kvGet('vk.backfill.state');
  return s === 'running' || s === 'paused' ? s : 'idle';
}
function setState(s: VkBackfillState) { kvSet('vk.backfill.state', s); }

export function noteVkPost(row: { publishedId?: number; postId: number; source: 'live' | 'backfill'; ts?: number }) {
  db.prepare('INSERT INTO vk_post_log (ts, published_id, vk_post_id, source) VALUES (?, ?, ?, ?)')
    .run(row.ts ?? Date.now(), row.publishedId ?? null, row.postId, row.source);
}

function postsSince(since: number): number {
  return Number((db.prepare('SELECT COUNT(*) c FROM vk_post_log WHERE ts > ?').get(since) as any).c);
}
function lastPostAt(): number {
  return Number((db.prepare('SELECT MAX(ts) t FROM vk_post_log').get() as any)?.t || 0);
}

type HubHit = {
  published_id: number; gallery_id: number | null; file_id: string; caption: string; vk_url: string; vk_post_id: number; ts: number;
};

function hubByMessage(messageId: number): HubHit | null {
  const row = db.prepare(`
    SELECT p.id AS published_id, p.ts, COALESCE(p.caption, '') AS caption,
           COALESCE(p.vk_url, '') AS vk_url, COALESCE(p.vk_post_id, 0) AS vk_post_id,
           g.id AS gallery_id, COALESCE(g.file_id, '') AS file_id, COALESCE(g.caption, '') AS gallery_caption
    FROM published_arts p
    LEFT JOIN gallery_arts g ON g.published_id = p.id
    WHERE p.status = 'published' AND (p.tg_message_id = ? OR p.tg_url LIKE ?)
    ORDER BY p.id DESC LIMIT 1
  `).get(messageId, `%/${messageId}`) as any;
  if (!row) return null;
  return {
    published_id: Number(row.published_id), gallery_id: row.gallery_id == null ? null : Number(row.gallery_id),
    file_id: String(row.file_id || ''), caption: vkCaption(row.caption || row.gallery_caption || ''),
    vk_url: String(row.vk_url || ''), vk_post_id: Number(row.vk_post_id || 0), ts: Number(row.ts || 0),
  };
}

async function archiveBytes(galleryId: number | null): Promise<Uint8Array | null> {
  if (!galleryId) return null;
  const root = join(process.env.DATA_DIR || './data', 'arts-archive', String(galleryId));
  for (const ext of ['jpg', 'png', 'webp']) {
    try { return new Uint8Array(await readFile(join(root, `original.${ext}`))); } catch { /* next */ }
  }
  return null;
}

export type ChannelArt = { ok: true; fileId: string; caption: string; date: number } | { ok: false; skip: boolean; error: string };
type ChannelReader = (messageId: number) => Promise<ChannelArt>;

async function readChannelPost(messageId: number): Promise<ChannelArt> {
  const owner = ownerTelegramId();
  if (!owner) return { ok: false, skip: false, error: 'нет OWNER_TELEGRAM_ID, пост канала не прочитать' };
  const ch = getChannel();
  const from = ch?.id || `@${VK_BACKFILL_CHANNEL}`;
  const fwd = await callApi('forwardMessage', { chat_id: owner, from_chat_id: from, message_id: messageId, disable_notification: true });
  if (!fwd?.ok || !fwd.result) {
    const desc = String(fwd?.description || 'не удалось переслать пост канала');
    // Deleted or never-existed channel posts must not fail the queue.
    if (/message to forward not found|message not found|MESSAGE_ID_INVALID|message_id_invalid/i.test(desc)) {
      return { ok: false, skip: true, error: 'пост удалён или не найден' };
    }
    return { ok: false, skip: false, error: desc.slice(0, 180) };
  }
  const msg = fwd.result;
  const fwdId = Number(msg.message_id);
  try {
    const text = vkCaption(msg.caption || msg.text || '');
    if (/топ недели|top of the week/i.test(text)) return { ok: false, skip: true, error: 'не арт: Топ недели' };
    if (msg.media_group_id) return { ok: false, skip: true, error: 'не одиночный арт: альбом' };
    const photos = Array.isArray(msg.photo) ? msg.photo : [];
    const best = photos.at(-1);
    if (!best?.file_id) return { ok: false, skip: true, error: 'нет одной картинки арта' };
    return { ok: true, fileId: String(best.file_id), caption: text, date: Number(msg.date || 0) * 1000 };
  } finally {
    if (fwdId) await callApi('deleteMessage', { chat_id: owner, message_id: fwdId }).catch(() => {});
  }
}
let channelReader: ChannelReader = readChannelPost;
export const _setVkChannelReader = (f: ChannelReader | null) => { channelReader = f || readChannelPost; };

export type BackfillItem = {
  tgMessageId: number;
  tgUrl: string;
  publishedId: number | null;
  ts: number;
  hasImage: boolean;
  imageSource: 'hub' | 'channel' | '';
  caption: string;
  missing: string[];
  skip?: string;
};

async function describe(messageId: number, resolveChannel: boolean): Promise<BackfillItem> {
  const hub = hubByMessage(messageId);
  const archived = hub ? await archiveBytes(hub.gallery_id) : null;
  let caption = hub?.caption || '';
  let hasImage = !!(archived || hub?.file_id);
  let imageSource: BackfillItem['imageSource'] = hasImage ? 'hub' : '';
  let skip: string | undefined;
  const missing: string[] = [];
  const cached = db.prepare(`SELECT file_id, caption, error FROM vk_backfill WHERE tg_message_id = ?`).get(messageId) as { file_id: string; caption: string; error: string } | undefined;
  if (!caption && cached?.caption) caption = vkCaption(cached.caption);
  if (!hasImage && cached?.file_id) {
    hasImage = true;
    imageSource = 'channel';
  }
  if (!hasImage && cached?.error) skip = cached.error;
  if (!hasImage && !skip && resolveChannel) {
    const got = await channelReader(messageId);
    if (got.ok) {
      hasImage = true;
      imageSource = 'channel';
      if (!caption) caption = got.caption;
      db.prepare(`INSERT INTO vk_backfill (tg_message_id, published_id, status, file_id, caption, updated_at)
        VALUES (?, ?, 'pending', ?, ?, ?)
        ON CONFLICT(tg_message_id) DO UPDATE SET file_id = CASE WHEN vk_backfill.file_id = '' THEN excluded.file_id ELSE vk_backfill.file_id END,
          caption = CASE WHEN vk_backfill.caption = '' THEN excluded.caption ELSE vk_backfill.caption END`)
        .run(messageId, hub?.published_id ?? null, got.fileId, got.caption, Date.now());
    } else if (got.skip) {
      skip = got.error;
      db.prepare(`INSERT INTO vk_backfill (tg_message_id, published_id, status, error, updated_at) VALUES (?, ?, 'pending', ?, ?)
        ON CONFLICT(tg_message_id) DO UPDATE SET error = excluded.error, updated_at = excluded.updated_at`)
        .run(messageId, hub?.published_id ?? null, got.error.slice(0, 300), Date.now());
    } else missing.push('image');
  } else if (!hasImage) {
    missing.push('image');
  }
  if (!caption) missing.push('caption');
  return {
    tgMessageId: messageId,
    tgUrl: `https://t.me/${VK_BACKFILL_CHANNEL}/${messageId}`,
    publishedId: hub?.published_id ?? null,
    ts: hub?.ts || 0,
    hasImage, imageSource, caption, missing, ...(skip ? { skip } : {}),
  };
}

function alreadyPosted(messageId: number): boolean {
  const hub = hubByMessage(messageId);
  if (hub && (hub.vk_url || hub.vk_post_id)) return true;
  const row = db.prepare(`SELECT status, vk_post_id, vk_url FROM vk_backfill WHERE tg_message_id = ?`).get(messageId) as any;
  return !!(row && (row.status === 'posted' || row.vk_post_id || row.vk_url));
}

/** Preview of the anchored range. Does not start the queue and does not post to VK. */
export async function previewVkBackfill(opts: { resolveChannel?: boolean } = {}) {
  const resolveChannel = opts.resolveChannel !== false;
  const items: BackfillItem[] = [];
  const skipped: { tgMessageId: number; reason: string }[] = [];
  for (const id of backfillMessageIds()) {
    if (alreadyPosted(id)) continue;
    const item = await describe(id, resolveChannel);
    if (item.skip) { skipped.push({ tgMessageId: id, reason: item.skip }); continue; }
    items.push(item);
  }
  const missingImage = items.filter(i => i.missing.includes('image')).length;
  const missingCaption = items.filter(i => i.missing.includes('caption')).length;
  const fromHub = items.filter(i => i.imageSource === 'hub').length;
  const fromChannel = items.filter(i => i.imageSource === 'channel').length;
  const notes: string[] = [
    `Якорь: на стене VK уже есть арты Telegram-постов 601–${VK_BACKFILL_ANCHOR}. Бэкафилл — одиночные арты ${vkBackfillRanges().map(([a, b]) => `${a}–${b}`).join(' и ')}, сначала старые.`,
  ];
  if (fromChannel) notes.push(`${fromChannel} артов нет в истории Hub (нет tg_message_id / file_id). Картинка и подпись читаются из поста канала @${VK_BACKFILL_CHANNEL}.`);
  if (fromHub) notes.push(`${fromHub} артов найдены в истории Hub по Telegram message id.`);
  if (missingCaption) notes.push(`У ${missingCaption} из ${items.length} постов нет текста подписи ни в Hub, ни в канале. Они уйдут на стену картинкой без текста.`);
  if (missingImage) notes.push(`У ${missingImage} постов не удалось получить картинку ни из Hub, ни из канала.`);
  if (skipped.length) notes.push(`Пропущены ${skipped.length}: ${skipped.map(s => `${s.tgMessageId} (${s.reason})`).join(', ')}.`);
  if (!items.length) notes.push('В диапазоне бэкафилла нет артов без поста VK.');
  return {
    count: items.length,
    ready: items.filter(i => i.hasImage).length,
    missingImage,
    missingCaption,
    fromHub,
    fromChannel,
    skipped,
    anchor: { lastOnVk: [601, VK_BACKFILL_ANCHOR], ranges: vkBackfillRanges() },
    oldestFirst: true,
    notes,
    items,
    queue: queueStatus(),
    recentErrors: recentVkBackfillErrors(),
  };
}

export function recentVkBackfillErrors(limit = 20) {
  return (db.prepare(`
    SELECT tg_message_id AS tgMessageId, status, error, updated_at AS updatedAt
    FROM vk_backfill
    WHERE error != ''
    ORDER BY updated_at DESC, tg_message_id DESC
    LIMIT ?
  `).all(limit) as { tgMessageId: number; status: string; error: string; updatedAt: number }[]);
}

/** Put retryable failed rows back to pending. Posted rows and rows with a VK post id stay untouched. */
export function requeueRetryableVkFailures(): number {
  const rows = db.prepare(`
    SELECT tg_message_id AS id, error FROM vk_backfill
    WHERE status = 'failed' AND COALESCE(vk_post_id, 0) = 0 AND COALESCE(vk_url, '') = ''
  `).all() as { id: number; error: string }[];
  let n = 0;
  const now = Date.now();
  for (const row of rows) {
    if (alreadyPosted(row.id)) continue;
    if (!isRetryableVkError(String(row.error || ''))) continue;
    db.prepare(`UPDATE vk_backfill SET status = 'pending', updated_at = ? WHERE tg_message_id = ? AND status = 'failed' AND COALESCE(vk_post_id, 0) = 0`).run(now, row.id);
    n++;
  }
  if (n) console.log(`[vk-backfill] requeued ${n} retryable failed posts`);
  return n;
}

export function queueStatus() {
  const now = Date.now();
  const posted24h = postsSince(now - DAY_MS);
  const last = lastPostAt();
  const counts = db.prepare(`SELECT status, COUNT(*) c FROM vk_backfill GROUP BY status`).all() as { status: string; c: number }[];
  const by: Record<string, number> = {};
  for (const r of counts) by[r.status] = Number(r.c);
  return {
    state: vkBackfillState(),
    perDay: VK_BACKFILL_PER_DAY,
    spacingMs: vkBackfillSpacingMs(),
    posted24h,
    lastPostAt: last || null,
    nextAt: last ? last + vkBackfillSpacingMs() : null,
    pending: by.pending || 0,
    posted: by.posted || 0,
    skipped: by.skipped || 0,
    failed: by.failed || 0,
    uncertain: by.uncertain || 0,
  };
}

async function enqueueOne(id: number, now: number, onlyIfMissing: boolean) {
  if (onlyIfMissing && db.prepare('SELECT 1 FROM vk_backfill WHERE tg_message_id = ?').get(id)) return false;
  if (alreadyPosted(id)) {
    db.prepare(`INSERT INTO vk_backfill (tg_message_id, status, updated_at) VALUES (?, 'posted', ?)
      ON CONFLICT(tg_message_id) DO UPDATE SET status = 'posted', updated_at = excluded.updated_at`).run(id, now);
    return true;
  }
  const item = await describe(id, true);
  if (item.skip || !item.hasImage) {
    // A temporary channel read stays pending so the next tick can try again. A deleted post is skipped.
    if (!item.skip && item.missing.includes('image')) {
      db.prepare(`INSERT INTO vk_backfill (tg_message_id, published_id, status, error, updated_at) VALUES (?, ?, 'pending', ?, ?)
        ON CONFLICT(tg_message_id) DO UPDATE SET status = CASE WHEN vk_backfill.status IN ('posted', 'uncertain', 'posting') THEN vk_backfill.status ELSE 'pending' END,
          error = excluded.error, updated_at = excluded.updated_at`)
        .run(id, item.publishedId, 'нет картинки', now);
      return true;
    }
    db.prepare(`INSERT INTO vk_backfill (tg_message_id, published_id, status, error, updated_at) VALUES (?, ?, 'skipped', ?, ?)
      ON CONFLICT(tg_message_id) DO UPDATE SET status = 'skipped', error = excluded.error, updated_at = excluded.updated_at`)
      .run(id, item.publishedId, item.skip || 'нет картинки', now);
    return true;
  }
  db.prepare(`INSERT INTO vk_backfill (tg_message_id, published_id, status, caption, updated_at) VALUES (?, ?, 'pending', ?, ?)
    ON CONFLICT(tg_message_id) DO UPDATE SET status = CASE WHEN vk_backfill.status IN ('posted', 'uncertain', 'posting') THEN vk_backfill.status ELSE 'pending' END,
      published_id = COALESCE(vk_backfill.published_id, excluded.published_id),
      caption = CASE WHEN excluded.caption != '' THEN excluded.caption ELSE vk_backfill.caption END,
      updated_at = excluded.updated_at`)
    .run(id, item.publishedId, item.caption, now);
  return true;
}

async function enqueueRange() {
  const now = Date.now();
  for (const id of backfillMessageIds()) await enqueueOne(id, now, false);
}

/**
 * Add Telegram ids that are in the current ranges but not yet in the queue.
 * Existing rows stay as they are, so a running backfill keeps its place and new posts go last
 * (the tick always takes the lowest pending Telegram id).
 */
export async function appendMissingBackfillItems(): Promise<number> {
  const state = vkBackfillState();
  if (state !== 'running' && state !== 'paused') return 0;
  const now = Date.now();
  let added = 0;
  for (const id of backfillMessageIds()) {
    if (await enqueueOne(id, now, true)) added++;
  }
  if (added) console.log(`[vk-backfill] appended ${added} posts from the current ranges`);
  return added;
}

export async function startVkBackfill(): Promise<{ ok: true; queue: ReturnType<typeof queueStatus> } | { ok: false; status: number; error: string }> {
  if (!vkReady()) return { ok: false, status: 409, error: 'VK не подключён' };
  await enqueueRange();
  db.prepare(`UPDATE vk_backfill SET status = 'pending', error = '', updated_at = ? WHERE status = 'failed'`).run(Date.now());
  setState('running');
  return { ok: true, queue: queueStatus() };
}

export function pauseVkBackfill() {
  if (vkBackfillState() === 'running') setState('paused');
  return { ok: true as const, queue: queueStatus() };
}

type Poster = (bytes: Uint8Array, mime: string, caption: string) => Promise<VkArtResult>;
let poster: Poster = (bytes, mime, _caption) => postArtToVk(bytes, mime, process.env, { force: true, text: '' });
export const _setVkBackfillPoster = (f: Poster | null) => {
  poster = f || ((bytes, mime, _caption) => postArtToVk(bytes, mime, process.env, { force: true, text: '' }));
};

async function download(fileId: string): Promise<Uint8Array | null> {
  const { downloadTelegramFile } = await import('./gallery.ts');
  const got = await downloadTelegramFile(fileId);
  return got.ok ? got.bytes : null;
}

type Loader = (messageId: number) => Promise<{ ok: true; bytes: Uint8Array; mime: string; caption: string } | { ok: false; error: string }>;
async function loadArt(messageId: number): Promise<{ ok: true; bytes: Uint8Array; mime: string; caption: string } | { ok: false; error: string }> {
  const hub = hubByMessage(messageId);
  const cached = db.prepare(`SELECT file_id, caption FROM vk_backfill WHERE tg_message_id = ?`).get(messageId) as { file_id: string; caption: string } | undefined;
  let caption = hub?.caption || cached?.caption || '';
  let bytes = hub ? await archiveBytes(hub.gallery_id) : null;
  if (!bytes && hub?.file_id) bytes = await download(hub.file_id);
  if (!bytes && cached?.file_id) bytes = await download(cached.file_id);
  if (!bytes) {
    const got = await channelReader(messageId);
    if (!got.ok) return { ok: false, error: got.error };
    if (!caption) caption = got.caption;
    bytes = await download(got.fileId);
  }
  if (!bytes) return { ok: false, error: 'нет картинки: нет файла в Hub и не удалось скачать пост канала' };
  const { sniffImage } = await import('./publish.ts');
  const img = sniffImage(bytes);
  if (!img) return { ok: false, error: 'файл не похож на картинку' };
  return { ok: true, bytes, mime: img.mime, caption: vkCaption(caption) };
}
let loader: Loader = loadArt;
export const _setVkBackfillLoader = (f: Loader | null) => { loader = f || loadArt; };

let ticking = false;
let appending = false;
export async function runVkBackfillTick(now = Date.now()): Promise<'idle' | 'wait' | 'posted' | 'skipped' | 'failed'> {
  if (vkBackfillState() !== 'running') return 'idle';
  if (ticking || appending) return 'wait';
  ticking = true;
  try {
    db.prepare(`UPDATE vk_backfill SET status = 'uncertain', error = 'прервано при публикации — проверь стену, автоповтора нет', updated_at = ?
      WHERE status = 'posting' AND updated_at < ?`).run(now, now - 5 * 60_000);
    if (!vkReady()) return 'wait';
    if (postsSince(now - DAY_MS) >= VK_BACKFILL_PER_DAY) return 'wait';
    const last = lastPostAt();
    const retryAt = Number(kvGet('vk.backfill.retryAt') || 0);
    if (retryAt && now < retryAt) return 'wait';
    if (last && now - last < vkBackfillSpacingMs()) return 'wait';

    const row = db.prepare(`SELECT tg_message_id AS id FROM vk_backfill WHERE status = 'pending' ORDER BY tg_message_id ASC LIMIT 1`).get() as { id: number } | undefined;
    if (!row) {
      const left = Number((db.prepare(`SELECT COUNT(*) c FROM vk_backfill WHERE status IN ('pending', 'posting')`).get() as any).c);
      if (!left) setState('idle');
      return 'idle';
    }
    if (alreadyPosted(row.id)) {
      db.prepare(`UPDATE vk_backfill SET status = 'posted', updated_at = ? WHERE tg_message_id = ?`).run(now, row.id);
      return 'skipped';
    }
    const claimed = db.prepare(`UPDATE vk_backfill SET status = 'posting', attempts = attempts + 1, updated_at = ? WHERE tg_message_id = ? AND status = 'pending'`).run(now, row.id);
    if (!claimed.changes) return 'wait';

    const img = await loader(row.id);
    if (!img.ok) {
      db.prepare(`UPDATE vk_backfill SET status = 'skipped', error = ?, updated_at = ? WHERE tg_message_id = ?`).run(img.error.slice(0, 300), now, row.id);
      return 'skipped';
    }
    let result: VkArtResult;
    try { result = await poster(img.bytes, img.mime, img.caption); }
    catch (e: any) { result = { status: 'failed', error: String(e?.message || e).slice(0, 200) }; }

    if (result.status === 'posted') {
      const hub = hubByMessage(row.id);
      if (hub) db.prepare(`UPDATE published_arts SET vk_url = ?, vk_post_id = ? WHERE id = ? AND COALESCE(vk_url, '') = ''`).run(result.url, result.postId, hub.published_id);
      db.prepare(`UPDATE vk_backfill SET status = 'posted', vk_post_id = ?, vk_url = ?, caption = ?, error = '', updated_at = ? WHERE tg_message_id = ?`)
        .run(result.postId, result.url, img.caption, now, row.id);
      noteVkPost({ publishedId: hub?.published_id, postId: result.postId, source: 'backfill', ts: now });
      console.log(`[vk-backfill] t.me/${VK_BACKFILL_CHANNEL}/${row.id} -> ${result.url}`);
      return 'posted';
    }
    const error = result.status === 'failed' ? result.error : result.reason;
    if (isVkFlood(result) || (result.status === 'failed' && isRetryableVkError(result.error, result.code))) {
      // Flood control / captcha: leave the row pending and retry after the spacing. Do not mark failed.
      db.prepare(`UPDATE vk_backfill SET status = 'pending', error = ?, updated_at = ? WHERE tg_message_id = ?`)
        .run(String(error || 'vk flood').slice(0, 300), now, row.id);
      kvSet('vk.backfill.retryAt', String(now + Math.max(vkBackfillSpacingMs(), 2 * 60_000)));
      console.error(redact(`[vk-backfill] post ${row.id} temporary VK error, retry later: ${error}`));
      return 'wait';
    }
    db.prepare(`UPDATE vk_backfill SET status = 'failed', error = ?, updated_at = ? WHERE tg_message_id = ?`).run(String(error || 'vk failed').slice(0, 300), now, row.id);
    console.error(redact(`[vk-backfill] post ${row.id} failed: ${error}`));
    return 'failed';
  } finally { ticking = false; }
}

let timer: ReturnType<typeof setInterval> | null = null;
export function startVkBackfillScheduler(everyMs = VK_BACKFILL_TICK_MS) {
  if (timer) return;
  timer = setInterval(() => { runVkBackfillTick().catch(e => console.error('[vk-backfill] tick', e?.message || e)); }, everyMs);
  timer.unref?.();
  requeueRetryableVkFailures();
  if (vkBackfillState() === 'running' || vkBackfillState() === 'paused') {
    appending = true;
    appendMissingBackfillItems()
      .catch(e => console.error('[vk-backfill] append', e?.message || e))
      .finally(() => { appending = false; });
  }
  if (vkBackfillState() === 'running') console.log('[vk-backfill] resuming queue started earlier');
  else console.log('[vk-backfill] idle until the owner starts it');
}
export function stopVkBackfillScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
onShutdown(stopVkBackfillScheduler, 'vk-backfill');

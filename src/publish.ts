/**
 * Publish an approved art: photo WITHOUT caption -> Telegram channel first, then the very same file to the
 * Discord channel chosen with /setchannel. One at a time. A Discord failure never rolls back the Telegram post.
 */
import { createHash } from 'node:crypto';
import { secretEquals } from './auth.ts';
import { redact } from './net.ts';
import { db } from './db.ts';
import { getChannel, savePost, postUrl, callApi } from './channel.ts';
import { emitArtPublished } from './features.ts';
import { migrate } from './migrate.ts';
import { logPublishError } from './artmeta.ts';
import { reportError } from './monitor.ts';
import { autoCropsAfterPublish } from './crops.ts';
import { archiveAfterPublish } from './art-archive.ts';
import { backfillPublishedArts, pickPhotoSizes, recordGalleryArt, downloadTelegramFile } from './gallery.ts';
import { postArtToX, xCaption, type XArtResult, type XPostOpts } from './xpost.ts';
import { postArtToVk, type VkArtResult, type VkPostOpts } from './vkpost.ts';
import { noteVkPost } from './vk-backfill.ts';

db.exec(`
CREATE TABLE IF NOT EXISTS published_arts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  sha TEXT NOT NULL,
  tg_message_id INTEGER,
  tg_url TEXT NOT NULL DEFAULT '',
  discord TEXT NOT NULL DEFAULT '',
  discord_error TEXT NOT NULL DEFAULT '',
  x_url TEXT NOT NULL DEFAULT '',
  vk_url TEXT NOT NULL DEFAULT '',
  vk_post_id INTEGER NOT NULL DEFAULT 0,
  caption TEXT NOT NULL DEFAULT '',
  discord_message_id TEXT NOT NULL DEFAULT '',
  tg_views INTEGER,
  tg_reactions INTEGER,
  discord_reactions INTEGER,
  stats_at INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'api',
  status TEXT NOT NULL DEFAULT 'published'
);`);
migrate();
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS published_arts_inflight ON published_arts (sha) WHERE status = 'publishing'`);
backfillPublishedArts();

export const MAX_BYTES = 10 * 1024 * 1024;
export const LIMITS = { perHour: 30, dedupeMs: 24 * 3_600_000 };

export type DiscordResult = { status: 'sent' | 'skipped' | 'failed'; error?: string };
export type DiscordSender = (bytes: Uint8Array, filename: string) => Promise<{ status: 'sent' | 'skipped'; reason?: string; messageId?: string }>;
let discordSender: DiscordSender = async () => ({ status: 'skipped', reason: 'Discord не подключён' });
export const setDiscordSender = (f: DiscordSender) => { discordSender = f; };
export type XArtPoster = (bytes: Uint8Array, mime: string, opts?: XPostOpts) => Promise<XArtResult>;
let xArtPoster: XArtPoster = (bytes, mime, opts) => postArtToX(bytes, mime, process.env, opts);
/** Tests replace the X step. null restores the real one. */
export const _setXArtPoster = (f: XArtPoster | null) => { xArtPoster = f || ((bytes, mime, opts) => postArtToX(bytes, mime, process.env, opts)); };
export type VkArtPoster = (bytes: Uint8Array, mime: string, opts?: VkPostOpts) => Promise<VkArtResult>;
let vkArtPoster: VkArtPoster = (bytes, mime, opts) => postArtToVk(bytes, mime, process.env, opts);
/** Tests replace the VK step. null restores the real one. */
export const _setVkArtPoster = (f: VkArtPoster | null) => { vkArtPoster = f || ((bytes, mime, opts) => postArtToVk(bytes, mime, process.env, opts)); };

/** Bearer check for the publish endpoint: ADMIN_TOKEN or the dedicated PUBLISH_KEY (scoped to this endpoint only). */
export function isPublishAuth(authorization: string | undefined, env = process.env): boolean {
  const given = String(authorization || '').replace(/^Bearer\s+/i, '');
  if (!given) return false;
  return secretEquals(given, env.ADMIN_TOKEN) || secretEquals(given, env.PUBLISH_KEY);
}

export function sniffImage(b: Uint8Array): { ext: string; mime: string } | null {
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8) return { ext: 'jpg', mime: 'image/jpeg' };
  if (b.length > 12 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { ext: 'png', mime: 'image/png' };
  if (b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  return null;
}

export type PublishResult =
  | { ok: true; id: number; galleryId: number; telegram: { messageId: number; url: string }; discord: DiscordResult; x?: XArtResult }
  | { ok: false; status: number; error: string; retryAfter?: number; uncertain?: boolean };

/** When the oldest post in the current hour ages out, one hourly slot frees. */
export function hourlyLimitResetAt(now = Date.now()): number {
  const row = db.prepare('SELECT MIN(ts) AS ts FROM published_arts WHERE ts > ?').get(now - 3_600_000) as { ts: number | null } | undefined;
  return row?.ts ? Number(row.ts) + 3_600_000 + 1 : now + 3_600_000;
}

let chain: Promise<unknown> = Promise.resolve();
/** Serialised: concurrent calls are processed strictly one after another (TG -> Discord, then the next art). */
export type PublishOpts = {
  force?: boolean; notify?: boolean; source?: 'api' | 'queue' | 'schedule';
  /** Gallery metadata (optional). x_url goes to published_arts.x_url, tags/author to gallery_arts. */
  tags?: string[]; xUrl?: string; authorKey?: string;
  /** X step: true = post now (even with X_ART_AUTOPOST off), false = skip, undefined = X_ART_AUTOPOST decides. */
  x?: boolean;
  /** Text under the picture in X (≤ 280). Undefined = X_ART_TEXT. The Telegram post stays picture-only. */
  caption?: string;
};
export function publishPlainArt(bytes: Uint8Array, opts: PublishOpts = {}): Promise<PublishResult> {
  const run = chain.then(() => doPublish(bytes, opts), () => doPublish(bytes, opts));
  chain = run.catch(() => {});
  return run;
}

const sourceOf = (opts: PublishOpts): 'api' | 'queue' | 'schedule' =>
  opts.source === 'queue' || opts.source === 'schedule' ? opts.source : 'api';

/** Drop a claim that never received a message id. A claim with a message id stays: the photo may already be in the channel. */
function releaseClaim(id: number) {
  db.prepare(`DELETE FROM published_arts WHERE id = ? AND status = 'publishing' AND tg_message_id IS NULL`).run(id);
}

/**
 * Insert the publish row BEFORE sendPhoto. A second caller (retry, overlapping trigger, another process)
 * hits the unique partial index or the existing row and does not send. `force` skips a finished post
 * inside the dedupe window, but never an in-flight claim.
 */
function claimPublish(sha: string, now: number, source: string, force: boolean): { ok: true; id: number } | { ok: false; status: number; error: string } {
  db.prepare(`DELETE FROM published_arts WHERE sha = ? AND status = 'publishing' AND tg_message_id IS NULL AND ts <= ?`).run(sha, now - LIMITS.dedupeMs);
  const inflight = db.prepare(`SELECT id FROM published_arts WHERE sha = ? AND status = 'publishing' AND ts > ? ORDER BY id DESC LIMIT 1`).get(sha, now - LIMITS.dedupeMs) as { id: number } | undefined;
  if (inflight) return { ok: false, status: 409, error: `Этот файл уже публикуется (#${inflight.id}). Повтор не отправляется, чтобы не было дубля` };
  if (!force) {
    const dup = db.prepare(`SELECT id FROM published_arts WHERE sha = ? AND ts > ? AND status = 'published' ORDER BY id DESC LIMIT 1`).get(sha, now - LIMITS.dedupeMs) as { id: number } | undefined;
    if (dup) return { ok: false, status: 409, error: `Этот файл уже публиковался (#${dup.id}). Для повтора добавь ?force=1` };
  }
  try {
    const id = Number(db.prepare(`INSERT INTO published_arts (ts, sha, source, status) VALUES (?, ?, ?, 'publishing')`).run(now, sha, source).lastInsertRowid);
    return { ok: true, id };
  } catch (e) {
    if (/UNIQUE/i.test(String((e as { message?: string })?.message))) {
      const row = db.prepare(`SELECT id FROM published_arts WHERE sha = ? AND status = 'publishing' ORDER BY id DESC LIMIT 1`).get(sha) as { id: number } | undefined;
      return { ok: false, status: 409, error: `Этот файл уже публикуется (#${row?.id ?? '?'}). Повтор не отправляется, чтобы не было дубля` };
    }
    throw e;
  }
}

async function doPublish(bytes: Uint8Array, opts: PublishOpts): Promise<PublishResult> {
  const img = sniffImage(bytes);
  if (!bytes.length || !img) return { ok: false, status: 400, error: 'Нужна картинка JPEG, PNG или WEBP' };
  if (bytes.length > MAX_BYTES) return { ok: false, status: 413, error: 'Файл больше 10 МБ (лимит Telegram)' };
  const sha = createHash('sha256').update(bytes).digest('hex');
  const now = Date.now();
  if (Number((db.prepare(`SELECT COUNT(*) c FROM published_arts WHERE ts > ? AND status IN ('published', 'publishing')`).get(now - 3_600_000) as any).c) >= LIMITS.perHour)
    return { ok: false, status: 429, error: `Лимит: ${LIMITS.perHour} публикаций в час` };
  const ch = getChannel();
  if (!ch || !ch.canPost) return { ok: false, status: 409, error: 'Канал не привязан или у бота нет права публикации' };
  const source = sourceOf(opts);
  const claim = claimPublish(sha, now, source, !!opts.force);
  if (!claim.ok) return claim;

  // 1) Telegram: photo only, no caption, no buttons. The row already exists, so a retry will not send again.
  const r = await callApi('sendPhoto', { chat_id: ch.id, photo: bytes });
  if (!r.ok) {
    const desc = String(r.description || 'sendPhoto failed');
    const error = `Telegram: ${desc}`;
    if (Number(r.error_code) === 429) {
      releaseClaim(claim.id);
      const retryAfter = Math.max(1, Math.min(3_600, Number(r.parameters?.retry_after) || 1));
      logPublishError({ stage: 'telegram', status: 429, error, sha });
      return { ok: false, status: 429, error, retryAfter };
    }
    // "network error:" is how tg() reports a failed fetch, including a timeout after the body may have been sent.
    const uncertain = /^network error:/i.test(desc);
    if (!uncertain) releaseClaim(claim.id);
    logPublishError({ stage: 'telegram', status: 502, error, sha });
    await reportError('publish', error).catch(() => {});
    return uncertain ? { ok: false, status: 502, error, uncertain: true } : { ok: false, status: 502, error };
  }
  const mid = Number(r.result.message_id);
  const url = postUrl(ch, mid);
  savePost(ch.id, mid, 'art_plain'); // no auto-comment under plain posts
  const id = claim.id;
  db.prepare(`UPDATE published_arts SET status = 'published', tg_message_id = ?, tg_url = ? WHERE id = ?`).run(mid, url, id);
  // Largest size for the viewer, a >= 640 px size for the grid (never the ~90 px photo[0]).
  const { fileId, thumbFileId, thumbPx } = pickPhotoSizes(r.result?.photo);
  // The Telegram post already exists: a gallery write error must not turn it into a failed (and retried) publish.
  let galleryId = 0;
  try {
    galleryId = recordGalleryArt({
      publishedId: id, fileId, thumbFileId, thumbPx, url, sha, createdAt: now,
      tags: opts.tags, xUrl: opts.xUrl, authorKey: opts.authorKey,
      caption: opts.caption !== undefined ? opts.caption : '',
    });
    if (opts.caption) db.prepare(`UPDATE published_arts SET caption = ? WHERE id = ?`).run(String(opts.caption).slice(0, 4000), id);
  } catch (e: any) { console.error(`[publish] art #${id}: gallery record failed`, e?.message); }
  console.log(`[publish] art #${id} -> gallery #${galleryId}, telegram message ${mid}`);

  // 2) Discord: same file, only after Telegram succeeded; never rolls Telegram back
  let discord: DiscordResult;
  let discordMessageId = '';
  try {
    const d = await discordSender(bytes, `art.${img.ext}`);
    if (d.messageId) discordMessageId = String(d.messageId).slice(0, 40);
    discord = d.status === 'sent' ? { status: 'sent' } : { status: 'skipped', error: d.reason };
  } catch (e: any) {
    discord = { status: 'failed', error: String(e?.message || e).slice(0, 200) };
    console.error(redact(`[publish] art #${id}: Discord cross-post failed (Telegram post kept): ${discord.error}`));
  }
  db.prepare('UPDATE published_arts SET discord = ?, discord_error = ?, discord_message_id = ? WHERE id = ?').run(discord.status, discord.error || '', discordMessageId, id);
  if (discord.status === 'failed') logPublishError({ stage: 'discord', status: 502, error: discord.error || 'discord failed', sha, artId: id });
  console.log(`[publish] art #${id} -> discord ${discord.status}${discord.error ? ` (${discord.error})` : ''}`);
  if (discord.status === 'failed') await reportError('publish', `Discord: ${discord.error || 'cross-post failed'}`).catch(() => {});

  // 3) X (optional, X_ART_AUTOPOST=1 + keys): same file, after Telegram and Discord; never rolls them back.
  // A link given by the caller means the X post already exists: nothing is posted twice.
  let x: XArtResult;
  if (opts.xUrl) x = { status: 'skipped', reason: 'ссылка на пост в X уже есть' };
  else if (opts.x === false) x = { status: 'skipped', reason: 'x=0 в запросе' };
  else {
    const xo: XPostOpts = { ...(opts.x ? { force: true } : {}), ...(opts.caption !== undefined ? { text: opts.caption } : {}) };
    try { x = await xArtPoster(bytes, img.mime, xo); }
    catch (e: any) { x = { status: 'failed', error: String(e?.message || e).slice(0, 200) }; }
  }
  if (x.status === 'posted') {
    db.prepare(`UPDATE published_arts SET x_url = ? WHERE id = ? AND x_url = ''`).run(x.url, id);
    console.log(`[publish] art #${id} -> x posted`);
  } else if (x.status === 'failed') {
    console.error(redact(`[publish] art #${id}: X post failed (Telegram/Discord kept): ${x.error}`));
    logPublishError({ stage: 'x', status: 502, error: x.error, sha, artId: id });
    await reportError('publish', `X: ${x.error}`).catch(() => {});
  }

  // 4) VK wall (only when a VK ID token is stored). Same file; never rolls Telegram/Discord/X back.
  let vk: VkArtResult;
  try { vk = await vkArtPoster(bytes, img.mime, opts.caption !== undefined ? { text: opts.caption } : {}); }
  catch (e: any) { vk = { status: 'failed', error: String(e?.message || e).slice(0, 200) }; }
  if (vk.status === 'posted') {
    db.prepare(`UPDATE published_arts SET vk_url = ?, vk_post_id = ? WHERE id = ? AND vk_url = ''`).run(vk.url, vk.postId, id);
    noteVkPost({ publishedId: id, postId: vk.postId, source: 'live' });
    console.log(`[publish] art #${id} -> vk posted`);
  } else if (vk.status === 'failed') {
    console.error(redact(`[publish] art #${id}: VK post failed (Telegram/Discord/X kept): ${vk.error}`));
    logPublishError({ stage: 'vk', status: 502, error: vk.error, sha, artId: id });
    await reportError('publish', `VK: ${vk.error}`).catch(() => {});
  }

  autoCropsAfterPublish(galleryId, bytes); // ART_CROPS_AUTO=1: crops to the owner in Telegram, fire and forget
  archiveAfterPublish(galleryId, bytes); // ART_ARCHIVE (default on): original + watermarked + 4:5 on the volume, fire and forget
  if (opts.notify) emitArtPublished({ kind: 'art', caption: '', fileId: r.result.photo?.at(-1)?.file_id, url });
  // The X result is not in the response (the publish contract stays id/telegram/discord); see x_url and publish_errors.
  // x is in the response only when the caller asked about X (x flag or caption); the old contract is unchanged.
  return { ok: true, id, galleryId, telegram: { messageId: mid, url }, discord, ...(opts.x !== undefined || opts.caption !== undefined ? { x } : {}) };
}

export type StoredXResult =
  | { ok: true; id: number; x_url: string; xId: string }
  | { ok: false; status: number; error: string; x_url?: string };
/**
 * Admin: post an already published art (published_arts.id) to X with an optional caption, save x_url.
 * The picture is the gallery copy (Telegram file). An existing x_url blocks a second post unless `force`.
 * Serialised with publishPlainArt, so a double click never posts twice.
 */
export function publishStoredArtToX(id: number, opts: { caption?: string; force?: boolean } = {}): Promise<StoredXResult> {
  const run = chain.then(() => doStoredX(id, opts), () => doStoredX(id, opts));
  chain = run.catch(() => {});
  return run;
}
async function doStoredX(id: number, opts: { caption?: string; force?: boolean }): Promise<StoredXResult> {
  const row = db.prepare(`SELECT id, x_url, status FROM published_arts WHERE id = ?`).get(id) as { id: number; x_url: string; status: string } | undefined;
  if (!row || row.status !== 'published') return { ok: false, status: 404, error: 'Публикация не найдена' };
  if (row.x_url && !opts.force) return { ok: false, status: 409, error: 'Уже есть пост в X (force: true — опубликовать ещё раз)', x_url: row.x_url };
  const g = db.prepare(`SELECT file_id FROM gallery_arts WHERE published_id = ? AND file_id != '' ORDER BY id DESC LIMIT 1`).get(id) as { file_id: string } | undefined;
  if (!g) return { ok: false, status: 409, error: 'У этой публикации нет сохранённой картинки' };
  const file = await downloadTelegramFile(g.file_id);
  if (!file.ok) return { ok: false, status: 502, error: `картинка: ${file.error}` };
  const img = sniffImage(file.bytes);
  if (!img) return { ok: false, status: 502, error: 'файл не похож на картинку' };
  let x: XArtResult;
  try { x = await xArtPoster(file.bytes, img.mime, { force: true, ...(opts.caption !== undefined ? { text: xCaption(opts.caption) } : {}) }); }
  catch (e: any) { x = { status: 'failed', error: String(e?.message || e).slice(0, 200) }; }
  if (x.status === 'posted') {
    db.prepare('UPDATE published_arts SET x_url = ? WHERE id = ?').run(x.url, id);
    console.log(`[publish] art #${id} -> x posted (admin)`);
    return { ok: true, id, x_url: x.url, xId: x.id };
  }
  if (x.status === 'skipped') return { ok: false, status: 503, error: `X: ${x.reason}` };
  console.error(redact(`[publish] art #${id}: X post failed (admin): ${x.error}`));
  logPublishError({ stage: 'x', status: 502, error: x.error, artId: id });
  return { ok: false, status: 502, error: `X: ${x.error}` };
}

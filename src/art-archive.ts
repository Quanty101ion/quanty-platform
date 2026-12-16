/**
 * Art archive on the volume: for every published art, three files under $DATA_DIR/arts-archive/<gallery id>/:
 *  - original.<ext>      the file as uploaded for publishing (or, for arts published before the archive existed,
 *                        the largest photo Telegram keeps for the post, see source = 'telegram');
 *  - watermarked.<ext>   the same picture with the Кванти watermark bottom-right (head + caption Quanty_101_ion),
 *                        same size and format family (JPEG stays JPEG, PNG stays PNG, WebP stays WebP);
 *  - crop-4x5.jpg        Instagram 4:5 (1080×1350) crop of the original (owner focus box if set, else sharp's
 *                        attention strategy, as src/crops.ts), then watermarked.
 *
 * The watermark reproduces /workspace/watermark/watermark.py with sharp (the server image has no Python):
 * width 12% of the short side, opacity 45%, margin 2.5%, a soft dark shadow (35%) and a light glow, using the same
 * assets/watermark/kvanti_watermark.png. Blur radii are approximated (PIL GaussianBlur radius ≈ sharp sigma).
 *
 * ART_ARCHIVE=0 turns it off (default on). Archiving never blocks or breaks a publish. Older arts are filled in by
 * archiveMissing() (run before the daily art backup), at most ARCHIVE_BATCH per run. src/art-backup.ts copies the
 * three files to the bucket as kinds archive-original / archive-watermarked / archive-4x5.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { db } from './db.ts';
import { errText, logError } from './net.ts';
import { downloadTelegramFile } from './gallery.ts';
import { renderCrop, getFocus } from './crops.ts';
import { sniffImage } from './publish.ts';

db.exec(`CREATE TABLE IF NOT EXISTS art_archive (
  art_id INTEGER PRIMARY KEY,
  source TEXT NOT NULL DEFAULT '',
  original TEXT NOT NULL DEFAULT '',
  original_sha TEXT NOT NULL DEFAULT '',
  watermarked TEXT NOT NULL DEFAULT '',
  watermarked_sha TEXT NOT NULL DEFAULT '',
  crop45 TEXT NOT NULL DEFAULT '',
  crop45_sha TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  error TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0
)`);

export const archiveEnabled = (env: NodeJS.ProcessEnv = process.env) => !/^(0|false|no|off)$/i.test(String(env.ART_ARCHIVE ?? '').trim());
export const archiveRoot = (env: NodeJS.ProcessEnv = process.env) => join(env.DATA_DIR || './data', 'arts-archive');
export const ARCHIVE_BATCH = 30;
export const ARCHIVE_MAX_ATTEMPTS = 5;
export const WATERMARK = { size: 12, opacity: 45, margin: 2.5, shadowOpacity: 35, text: 'Quanty_101_ion' } as const;

type Sharp = typeof import('sharp').default;
let sharpMod: Sharp | null | undefined;
async function loadSharp(): Promise<Sharp | null> {
  if (sharpMod !== undefined) return sharpMod;
  try { sharpMod = ((await import('sharp')) as any).default as Sharp; } catch { sharpMod = null; }
  return sharpMod;
}
let markCache: Buffer | null = null;
const markPath = () => new URL('../assets/watermark/kvanti_watermark.png', import.meta.url);
async function markPng(): Promise<Buffer> { if (!markCache) markCache = await readFile(markPath()); return markCache; }

type Loader = (fileId: string) => Promise<{ ok: true; bytes: Uint8Array } | { ok: false; status: number; error: string }>;
let loader: Loader = fileId => downloadTelegramFile(fileId);
/** Tests: replace the Telegram download. null restores it. */
export const _setArchiveLoader = (f: Loader | null) => { loader = f || (fileId => downloadTelegramFile(fileId)); };

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const scaleAlpha = (a: Buffer, k: number) => { const o = Buffer.alloc(a.length); for (let i = 0; i < a.length; i++) o[i] = Math.floor(a[i] * k); return o; };
/** RGBA raw of one colour with the given alpha channel. */
const solid = (alpha: Buffer, r: number, g: number, b: number) => { const o = Buffer.alloc(alpha.length * 4); for (let i = 0; i < alpha.length; i++) { o[i * 4] = r; o[i * 4 + 1] = g; o[i * 4 + 2] = b; o[i * 4 + 3] = alpha[i]; } return o; };

export type OutFormat = 'jpeg' | 'png' | 'webp';
/**
 * The watermark bottom-right, as watermark.py does it. Returns the picture encoded in the given format
 * (JPEG quality 95 with 4:4:4 chroma, like the script's subsampling=0).
 */
export async function applyWatermark(bytes: Uint8Array, format: OutFormat = 'png'): Promise<Buffer> {
  const sharp = await loadSharp();
  if (!sharp) throw new Error('sharp не установлен / sharp is not installed');
  const base = await sharp(bytes).rotate().ensureAlpha().png().toBuffer({ resolveWithObject: true });
  const W = base.info.width, H = base.info.height, short = Math.min(W, H);
  const wm = await sharp(await markPng()).metadata();
  const tw = Math.max(8, Math.round(short * WATERMARK.size / 100));
  const th = Math.max(1, Math.round((wm.height || 1) * tw / (wm.width || 1)));
  const mark = await sharp(await markPng()).ensureAlpha().resize(tw, th, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer();
  const alpha = Buffer.alloc(tw * th); for (let i = 0; i < alpha.length; i++) alpha[i] = mark[i * 4 + 3];
  const m = Math.round(short * WATERMARK.margin / 100);
  const x = W - m - tw, y = H - m - th;
  const blur = Math.max(1, short * 0.004), off = Math.max(1, Math.round(short * 0.002));
  const raw1 = { width: tw, height: th, channels: 1 as const };
  const layers: { input: Buffer; raw: { width: number; height: number; channels: 4 }; left: number; top: number }[] = [];
  // light glow: alpha dilated (3×3) and blurred, at 35% × 0.55
  const glowA = await sharp(alpha, { raw: raw1 }).dilate(1).blur(Math.max(0.3, blur * 1.6)).extractChannel(0).raw().toBuffer();
  layers.push({ input: solid(scaleAlpha(glowA, WATERMARK.shadowOpacity / 100 * 0.55), 255, 255, 255), raw: { width: tw, height: th, channels: 4 }, left: Math.max(0, x), top: Math.max(0, y) });
  // soft dark shadow, shifted down-right, at 35%
  const shA = await sharp(alpha, { raw: raw1 }).blur(Math.max(0.3, blur)).extractChannel(0).raw().toBuffer();
  layers.push({ input: solid(scaleAlpha(shA, WATERMARK.shadowOpacity / 100), 0, 0, 0), raw: { width: tw, height: th, channels: 4 }, left: Math.min(W - tw, x + off), top: Math.min(H - th, y + off) });
  // the mark itself at 45%
  const mk = Buffer.from(mark); for (let i = 0; i < alpha.length; i++) mk[i * 4 + 3] = Math.floor(alpha[i] * WATERMARK.opacity / 100);
  layers.push({ input: mk, raw: { width: tw, height: th, channels: 4 }, left: x, top: y });
  const out = sharp(base.data).composite(layers);
  if (format === 'jpeg') return out.flatten({ background: '#ffffff' }).jpeg({ quality: 95, chromaSubsampling: '4:4:4' }).toBuffer();
  if (format === 'webp') return out.webp({ quality: 95 }).toBuffer();
  return out.png().toBuffer();
}

const formatOf = (mime: string): { fmt: OutFormat; ext: string } => mime === 'image/jpeg' ? { fmt: 'jpeg', ext: 'jpg' } : mime === 'image/webp' ? { fmt: 'webp', ext: 'webp' } : { fmt: 'png', ext: 'png' };
async function writeAtomic(path: string, data: Uint8Array) { const tmp = path + '.tmp'; await writeFile(tmp, data); await rename(tmp, path); }

export type ArchiveRow = { art_id: number; source: string; original: string; original_sha: string; watermarked: string; watermarked_sha: string; crop45: string; crop45_sha: string; created_at: number; updated_at: number; error: string; attempts: number };
export const archiveRow = (artId: number) => db.prepare('SELECT * FROM art_archive WHERE art_id = ?').get(artId) as ArchiveRow | undefined;

/** Write (or rewrite) the three files of one art. Never throws: returns an error text or ''. */
export async function archiveArt(artId: number, bytes: Uint8Array, source: 'upload' | 'telegram', now = Date.now()): Promise<string> {
  try {
    if (!(await loadSharp())) throw new Error('sharp не установлен / sharp is not installed');
    const img = sniffImage(bytes);
    if (!img) throw new Error('не картинка / not an image');
    const dir = join(archiveRoot(), String(artId));
    await mkdir(dir, { recursive: true });
    const { fmt, ext } = formatOf(img.mime);
    const original = join(dir, `original.${img.ext}`);
    const wmBytes = await applyWatermark(bytes, fmt);
    const crop = await renderCrop(bytes, '4x5', 'smart', getFocus(artId));
    const cropWm = await applyWatermark(crop, 'jpeg');
    const watermarked = join(dir, `watermarked.${ext}`), crop45 = join(dir, 'crop-4x5.jpg');
    await writeAtomic(original, bytes); await writeAtomic(watermarked, wmBytes); await writeAtomic(crop45, cropWm);
    db.prepare(`INSERT INTO art_archive (art_id, source, original, original_sha, watermarked, watermarked_sha, crop45, crop45_sha, created_at, updated_at, error, attempts)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0)
      ON CONFLICT(art_id) DO UPDATE SET source = excluded.source,
        original = excluded.original, original_sha = excluded.original_sha, watermarked = excluded.watermarked, watermarked_sha = excluded.watermarked_sha,
        crop45 = excluded.crop45, crop45_sha = excluded.crop45_sha, updated_at = excluded.updated_at, error = '', attempts = 0`)
      .run(artId, source, original, sha256(bytes), watermarked, sha256(wmBytes), crop45, sha256(cropWm), now, now);
    return '';
  } catch (e) {
    const err = errText(e).slice(0, 300);
    db.prepare(`INSERT INTO art_archive (art_id, created_at, updated_at, error, attempts) VALUES (?, ?, ?, ?, 1)
      ON CONFLICT(art_id) DO UPDATE SET error = excluded.error, attempts = art_archive.attempts + 1, updated_at = excluded.updated_at`).run(artId, now, now, err);
    return err;
  }
}

/** After a publish, with the uploaded bytes. Fire and forget; never blocks or breaks the publish. */
export function archiveAfterPublish(artId: number, bytes: Uint8Array) {
  if (!artId || !archiveEnabled()) return;
  archiveArt(artId, bytes, 'upload').then(e => { if (e) logError('art-archive', `#${artId}: ${e}`); }, e => logError('art-archive', e));
}

/** The owner moved the focus box: rebuild the files (the 4:5 crop changes) from the archived original. */
export async function refreshArchiveCrop(artId: number): Promise<string> {
  const r = archiveRow(artId);
  if (!r?.original || !r.crop45) return 'нет в архиве / not archived';
  try { return await archiveArt(artId, new Uint8Array(await readFile(r.original)), r.source === 'upload' ? 'upload' : 'telegram'); } catch (e) { return errText(e); }
}

/** Gallery arts without a complete archive: download the Telegram copy and archive it. At most the given limit per run. */
export async function archiveMissing(limit = ARCHIVE_BATCH): Promise<{ done: number; failed: number; left: number }> {
  if (!archiveEnabled() || !(await loadSharp())) return { done: 0, failed: 0, left: 0 };
  const hasGallery = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'gallery_arts'").get();
  if (!hasGallery) return { done: 0, failed: 0, left: 0 };
  const todo = db.prepare(`SELECT g.id, g.file_id FROM gallery_arts g LEFT JOIN art_archive a ON a.art_id = g.id
    WHERE g.file_id != '' AND (a.art_id IS NULL OR (a.crop45 = '' AND a.attempts < ?)) ORDER BY g.id DESC`).all(ARCHIVE_MAX_ATTEMPTS) as { id: number; file_id: string }[];
  let done = 0, failed = 0;
  for (const t of todo.slice(0, limit)) {
    let err = '';
    try {
      const got = await loader(String(t.file_id));
      err = got.ok ? await archiveArt(Number(t.id), got.bytes, 'telegram') : noteFail(Number(t.id), got.error);
    } catch (e) { err = noteFail(Number(t.id), errText(e)); }
    if (err) failed++; else done++;
  }
  return { done, failed, left: Math.max(0, todo.length - limit) };
}
function noteFail(artId: number, error: string): string {
  const now = Date.now();
  db.prepare(`INSERT INTO art_archive (art_id, created_at, updated_at, error, attempts) VALUES (?, ?, ?, ?, 1)
    ON CONFLICT(art_id) DO UPDATE SET error = excluded.error, attempts = art_archive.attempts + 1, updated_at = excluded.updated_at`).run(artId, now, now, `не скачать: ${error}`.slice(0, 300));
  return error || 'download failed';
}

export type ArchiveFile = { kind: 'archive-original' | 'archive-watermarked' | 'archive-4x5'; artId: number; path: string; sha: string; createdAt: number };
/** Archived files (complete archives only), for the bucket backup. */
export function archiveFiles(): ArchiveFile[] {
  const out: ArchiveFile[] = [];
  for (const r of db.prepare("SELECT * FROM art_archive WHERE crop45 != '' ORDER BY art_id").all() as ArchiveRow[]) {
    if (r.original) out.push({ kind: 'archive-original', artId: r.art_id, path: r.original, sha: r.original_sha, createdAt: r.created_at });
    if (r.watermarked) out.push({ kind: 'archive-watermarked', artId: r.art_id, path: r.watermarked, sha: r.watermarked_sha, createdAt: r.created_at });
    out.push({ kind: 'archive-4x5', artId: r.art_id, path: r.crop45, sha: r.crop45_sha, createdAt: r.created_at });
  }
  return out;
}

/** Owner status: how many arts are archived and how much disk they use. */
export function archiveStatus() {
  const rows = db.prepare('SELECT * FROM art_archive').all() as ArchiveRow[];
  let bytes = 0;
  for (const f of archiveFiles()) { try { bytes += statSync(f.path).size; } catch { /* missing file */ } }
  const hasGallery = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'gallery_arts'").get();
  const arts = hasGallery ? Number((db.prepare("SELECT COUNT(*) c FROM gallery_arts WHERE file_id != ''").get() as any).c) : 0;
  return {
    enabled: archiveEnabled(), arts,
    archived: rows.filter(r => r.crop45).length, failing: rows.filter(r => !r.crop45 && r.error).length,
    fromUpload: rows.filter(r => r.crop45 && r.source === 'upload').length, bytes,
    problems: rows.filter(r => !r.crop45 && r.error).slice(0, 20).map(r => ({ id: r.art_id, error: r.error, attempts: r.attempts })),
  };
}

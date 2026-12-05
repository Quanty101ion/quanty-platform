/**
 * Fast images for the public site (/api/portfolio/:id/thumb|image):
 * - WebP when the browser sends Accept: image/webp (sharp, loaded lazily; without it or on a decode error the
 *   original JPEG/PNG is sent). Thumb: longest side 720, q78; `?w=320|480` gives a smaller thumb for `srcset`. Full image: longest side 2560, q86, and only when it
 *   is actually smaller than the original.
 * - In-memory LRU of the ready bytes (SITE_IMAGE_CACHE_MB, default 64), so a repeat view does not download from
 *   Telegram or re-encode. Key includes the Telegram file_id, so a replaced file is never served stale.
 * - ETag + 304, Cache-Control 7 days (+ stale-while-revalidate), Vary: Accept.
 * The caller checks that the art is public before calling this.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { db } from './db.ts';
import { etagOf, notModified } from './http-util.ts';

type Sharp = typeof import('sharp').default;
let sharpMod: Sharp | null | undefined;
async function loadSharp(): Promise<Sharp | null> {
  if (sharpMod !== undefined) return sharpMod;
  try { sharpMod = ((await import('sharp')) as any).default as Sharp; } catch { sharpMod = null; }
  return sharpMod;
}
export const _setSharp = (s: Sharp | null | undefined) => { sharpMod = s; };

export type Kind = 'thumb' | 'image';
export const IMAGE_CACHE_CONTROL = 'public, max-age=604800, stale-while-revalidate=86400';
type Entry = { bytes: Uint8Array; type: string; etag: string };
const lru = new Map<string, Entry>();
let used = 0;
const capBytes = () => Math.max(4, Math.min(1024, Number(process.env.SITE_IMAGE_CACHE_MB) || 64)) * 1024 * 1024;
function put(k: string, e: Entry) {
  const old = lru.get(k); if (old) { used -= old.bytes.length; lru.delete(k); }
  if (e.bytes.length > capBytes() / 4) return; // one huge file must not flush the cache
  lru.set(k, e); used += e.bytes.length;
  while (used > capBytes() && lru.size) { const [ok, ov] = lru.entries().next().value as [string, Entry]; lru.delete(ok); used -= ov.bytes.length; }
}
function take(k: string): Entry | undefined { const e = lru.get(k); if (e) { lru.delete(k); lru.set(k, e); } return e; }
export const cacheStats = () => ({ entries: lru.size, bytes: used, capBytes: capBytes() });
export const _clearImageCache = () => { lru.clear(); used = 0; };

export const wantsWebp = (req: IncomingMessage) => /image\/webp/i.test(String(req.headers.accept || ''));

/** Re-encode to WebP; null when sharp is missing, the bytes do not decode, or (full image) WebP is not smaller. */
export const THUMB_WIDTHS = [320, 480];
/** Only the fixed sizes are allowed, so a client cannot fill the cache with arbitrary variants. */
export const thumbWidth = (raw: unknown): number => { const n = Number(raw); return THUMB_WIDTHS.includes(n) ? n : 0; };
export async function toWebp(bytes: Uint8Array, kind: Kind, width = 0): Promise<Uint8Array | null> {
  const sharp = await loadSharp();
  if (!sharp) return null;
  try {
    const side = kind === 'thumb' ? (THUMB_WIDTHS.includes(width) ? width : 720) : 2560;
    const out = await sharp(bytes, { failOn: 'error' }).rotate().resize(side, side, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: kind === 'thumb' ? 78 : 86, effort: 4 }).toBuffer();
    if (kind === 'image' && out.length >= bytes.length) return null;
    return new Uint8Array(out);
  } catch { return null; }
}

type Loader = () => Promise<{ status: number; bytes?: Uint8Array; type?: string; headers?: Record<string, string>; body?: unknown }>;
/**
 * Serve a public art image. `load` fetches the original (the gallery proxy with its own rate limit), used only
 * on a cache miss. Returns false when the loader failed (the caller sends its error).
 */
export async function sendSiteImage(req: IncomingMessage, res: ServerResponse, artId: number, kind: Kind, load: Loader, width = 0): Promise<{ ok: true } | { ok: false; status: number; body: unknown; headers?: Record<string, string> }> {
  const row = db.prepare('SELECT file_id, thumb_file_id FROM gallery_arts WHERE id = ?').get(artId) as any;
  const fileId = String((kind === 'thumb' ? row?.thumb_file_id || row?.file_id : row?.file_id) || '');
  const webp = wantsWebp(req);
  const w = kind === 'thumb' && webp && THUMB_WIDTHS.includes(width) ? width : 0;
  const key = `${artId}:${kind}:${webp ? 'w' + (w || '') : 'o'}:${fileId}`;
  let e = take(key);
  if (!e) {
    const orig = take(`${artId}:${kind}:o:${fileId}`);
    let bytes = orig?.bytes, type = orig?.type;
    if (!bytes) {
      const got = await load();
      if (got.status !== 200 || !got.bytes) return { ok: false, status: got.status, body: got.body || { error: 'not found' }, headers: got.headers };
      bytes = got.bytes; type = got.type || 'image/jpeg';
      put(`${artId}:${kind}:o:${fileId}`, { bytes, type, etag: etagOf(bytes) });
    }
    if (webp) {
      const out = await toWebp(bytes, kind, w);
      e = out ? { bytes: out, type: 'image/webp', etag: etagOf(out) } : { bytes, type: type!, etag: etagOf(bytes) };
      put(key, e);
    } else e = take(key) || { bytes, type: type!, etag: etagOf(bytes) };
  }
  const headers = { 'content-type': e.type, 'cache-control': IMAGE_CACHE_CONTROL, etag: e.etag, vary: 'Accept', 'x-content-type-options': 'nosniff' };
  if (notModified(req, e.etag)) { res.writeHead(304, headers); res.end(); return { ok: true }; }
  res.writeHead(200, { ...headers, 'content-length': String(e.bytes.length) });
  res.end(e.bytes);
  return { ok: true };
}

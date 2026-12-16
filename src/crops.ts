/**
 * Crops of published arts for VK / Instagram (no auto-posting there: the owner downloads or receives files).
 *
 * Sizes: 4:5 = 1080×1350, 1:1 = 1080×1080 (JPEG). Two modes:
 * - smart (default): a crop window of the target aspect. With a focus box set by the owner (head and tail as a
 *   box, or one point) the window contains the whole box whenever it fits, and is centred on it otherwise.
 *   Without a focus, sharp's `attention` strategy picks the window (a heuristic: it can miss a tail).
 * - fit: the whole art, padded to the target aspect over a blurred, darkened copy of itself. Nothing is cut,
 *   so head and tail are always in frame (the art is smaller in the frame).
 *
 * Source: the largest photo Telegram keeps for the published post (Telegram re-encodes uploads and caps the
 * longest side at 1280 px), so a small source is upscaled to 1080 wide. Only gallery arts that are published
 * and not hidden count as approved. Needs the `sharp` package; without it the feature answers 503.
 * ART_CROPS_AUTO=1 sends both crops to the owner in Telegram right after each publish (default off).
 */
import { db } from './db.ts';
import { ownerTelegramId } from './auth.ts';
import { tg, TOKEN } from './tgapi.ts';
import { downloadTelegramFile } from './gallery.ts';
import { errText, logError } from './net.ts';

db.exec(`CREATE TABLE IF NOT EXISTS art_focus (
  art_id INTEGER PRIMARY KEY,
  x0 REAL NOT NULL, y0 REAL NOT NULL, x1 REAL NOT NULL, y1 REAL NOT NULL,
  updated_at INTEGER NOT NULL
)`);

export const RATIOS = { '4x5': { w: 1080, h: 1350, label: '4:5' }, '1x1': { w: 1080, h: 1080, label: '1:1' } } as const;
export type RatioKey = keyof typeof RATIOS;
export type Mode = 'smart' | 'fit';
export type Box = { x0: number; y0: number; x1: number; y1: number };
export type Win = { left: number; top: number; width: number; height: number };

export const isRatio = (v: unknown): v is RatioKey => typeof v === 'string' && Object.prototype.hasOwnProperty.call(RATIOS, v);

const num01 = (v: unknown): number | null => {
  if (typeof v === 'string' && v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : null;
};
/** {x, y} (a point) or {x0, y0, x1, y1} (a box), all in 0..1 of the image. Anything else is rejected. */
export function parseFocus(body: any): { ok: true; box: Box } | { ok: false; error: string } {
  const bad = { ok: false as const, error: 'Нужны x, y или x0, y0, x1, y1 в диапазоне 0..1 / x, y or x0, y0, x1, y1 within 0..1' };
  if (!body || typeof body !== 'object') return bad;
  if (body.x0 !== undefined || body.x1 !== undefined) {
    const [x0, y0, x1, y1] = [body.x0, body.y0, body.x1, body.y1].map(num01);
    if (x0 == null || y0 == null || x1 == null || y1 == null) return bad;
    return { ok: true, box: { x0: Math.min(x0, x1), y0: Math.min(y0, y1), x1: Math.max(x0, x1), y1: Math.max(y0, y1) } };
  }
  const x = num01(body.x), y = num01(body.y);
  if (x == null || y == null) return bad;
  return { ok: true, box: { x0: x, y0: y, x1: x, y1: y } };
}

/**
 * Largest window of the target aspect inside W×H. With a box: it contains the box when it can, otherwise it is
 * centred on the box; always inside the image. Integer pixels.
 */
export function cropWindow(W: number, H: number, tw: number, th: number, box: Box | null): Win {
  const s = Math.min(W / tw, H / th);
  const width = Math.max(1, Math.min(W, Math.round(tw * s)));
  const height = Math.max(1, Math.min(H, Math.round(th * s)));
  const place = (size: number, total: number, a: number, b: number) => {
    const lo = Math.max(0, b - size), hi = Math.min(total - size, a);
    const ideal = (a + b) / 2 - size / 2;
    const v = lo <= hi ? Math.min(hi, Math.max(lo, ideal)) : Math.min(total - size, Math.max(0, ideal));
    return Math.round(v);
  };
  if (!box) return { left: Math.round((W - width) / 2), top: Math.round((H - height) / 2), width, height };
  return { left: place(width, W, box.x0 * W, box.x1 * W), top: place(height, H, box.y0 * H, box.y1 * H), width, height };
}

// ---------- storage ----------
export function getFocus(artId: number): Box | null {
  const r = db.prepare('SELECT x0, y0, x1, y1 FROM art_focus WHERE art_id = ?').get(artId) as any;
  return r ? { x0: Number(r.x0), y0: Number(r.y0), x1: Number(r.x1), y1: Number(r.y1) } : null;
}
export function setFocus(artId: number, box: Box, now = Date.now()) {
  db.prepare(`INSERT INTO art_focus (art_id, x0, y0, x1, y1, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(art_id) DO UPDATE SET x0 = excluded.x0, y0 = excluded.y0, x1 = excluded.x1, y1 = excluded.y1, updated_at = excluded.updated_at`)
    .run(artId, box.x0, box.y0, box.x1, box.y1, now);
}
export function clearFocus(artId: number): boolean {
  return Number(db.prepare('DELETE FROM art_focus WHERE art_id = ?').run(artId).changes) > 0;
}

/** Approved = published in the gallery, with an image, not hidden. */
export function approvedArt(artId: number): { id: number; fileId: string } | null {
  const r = db.prepare(`SELECT g.id, g.file_id FROM gallery_arts g LEFT JOIN published_arts p ON p.id = g.published_id
    WHERE g.id = ? AND g.hidden = 0 AND g.file_id != '' AND (p.id IS NULL OR p.status = 'published')`).get(artId) as any;
  return r ? { id: Number(r.id), fileId: String(r.file_id) } : null;
}

// ---------- image work (sharp is loaded lazily) ----------
type Sharp = typeof import('sharp').default;
let sharpMod: Sharp | null | undefined;
async function loadSharp(): Promise<Sharp | null> {
  if (sharpMod !== undefined) return sharpMod;
  try { sharpMod = ((await import('sharp')) as any).default as Sharp; } catch { sharpMod = null; }
  return sharpMod;
}
export const cropsAvailable = async () => !!(await loadSharp());

export type Plan = { width: number; height: number; focus: Box | null; windows: Record<RatioKey, Win & { source: 'focus' | 'auto' | 'center' }> };

export async function planCrops(bytes: Uint8Array, focus: Box | null): Promise<Plan> {
  const sharp = await loadSharp();
  if (!sharp) throw new Error('sharp не установлен / sharp is not installed');
  const meta = await sharp(bytes).rotate().toBuffer({ resolveWithObject: true }).then(r => r.info);
  const W = meta.width, H = meta.height;
  const windows = {} as Plan['windows'];
  for (const k of Object.keys(RATIOS) as RatioKey[]) {
    const { w, h } = RATIOS[k];
    if (focus) { windows[k] = { ...cropWindow(W, H, w, h, focus), source: 'focus' }; continue; }
    const s = Math.max(w / W, h / H);
    const { info } = await sharp(bytes).rotate().resize(w, h, { fit: 'cover', position: sharp.strategy.attention }).toBuffer({ resolveWithObject: true });
    const win = cropWindow(W, H, w, h, null);
    const offL = (info as any).cropOffsetLeft, offT = (info as any).cropOffsetTop;
    if (Number.isFinite(offL) && Number.isFinite(offT)) {
      const left = Math.min(W - win.width, Math.max(0, Math.round(Math.abs(offL) / s)));
      const top = Math.min(H - win.height, Math.max(0, Math.round(Math.abs(offT) / s)));
      windows[k] = { ...win, left, top, source: 'auto' };
    } else windows[k] = { ...win, source: 'center' };
  }
  return { width: W, height: H, focus, windows };
}

export async function renderCrop(bytes: Uint8Array, ratio: RatioKey, mode: Mode, focus: Box | null): Promise<Buffer> {
  const sharp = await loadSharp();
  if (!sharp) throw new Error('sharp не установлен / sharp is not installed');
  const { w, h } = RATIOS[ratio];
  const base = () => sharp(bytes).rotate().flatten({ background: '#ffffff' });
  if (mode === 'fit') {
    const bg = await base().resize(w, h, { fit: 'cover' }).blur(40).modulate({ brightness: 0.55 }).toBuffer();
    const fg = await base().resize(w, h, { fit: 'inside' }).toBuffer();
    return sharp(bg).composite([{ input: fg, gravity: 'centre' }]).jpeg({ quality: 92 }).toBuffer();
  }
  if (!focus) return base().resize(w, h, { fit: 'cover', position: sharp.strategy.attention }).jpeg({ quality: 92 }).toBuffer();
  const meta = await sharp(bytes).rotate().toBuffer({ resolveWithObject: true }).then(r => r.info);
  const win = cropWindow(meta.width, meta.height, w, h, focus);
  return base().extract(win).resize(w, h, { fit: 'fill' }).jpeg({ quality: 92 }).toBuffer();
}

// ---------- source bytes ----------
type Source = { ok: true; bytes: Uint8Array } | { ok: false; status: number; error: string };
let loader: ((fileId: string) => Promise<Source>) | null = null;
/** Tests: replace the Telegram download. */
export const _setSourceLoader = (f: typeof loader) => { loader = f; cache.clear(); };
const cache = new Map<string, Uint8Array>();
async function sourceBytes(fileId: string): Promise<Source> {
  const hit = cache.get(fileId);
  if (hit) return { ok: true, bytes: hit };
  const r = loader ? await loader(fileId) : await downloadTelegramFile(fileId);
  if (!r.ok) return r;
  cache.set(fileId, r.bytes);
  if (cache.size > 4) cache.delete(cache.keys().next().value as string);
  return { ok: true, bytes: r.bytes };
}

// ---------- API (owner or ADMIN_TOKEN is checked by server.ts) ----------
export type CropReply = { status: number; body?: unknown; file?: { bytes: Uint8Array; filename: string } };
type Sender = (chatId: number, filename: string, bytes: Uint8Array, caption: string) => Promise<{ ok: boolean; description?: string }>;
let sender: Sender = async (chatId, filename, bytes, caption) => {
  const r = await tg('sendDocument', { chat_id: chatId, caption, document: { bytes, filename, mime: 'image/jpeg' } });
  return { ok: !!r.ok, description: r.description as string | undefined };
};
export const _setCropSender = (f: Sender | null) => { sender = f || (async (chatId, filename, bytes, caption) => {
  const r = await tg('sendDocument', { chat_id: chatId, caption, document: { bytes, filename, mime: 'image/jpeg' } });
  return { ok: !!r.ok, description: r.description as string | undefined };
}); };

const fileName = (id: number, ratio: RatioKey, mode: Mode) => `quanty-art-${id}-${ratio}${mode === 'fit' ? '-fit' : ''}-${RATIOS[ratio].w}x${RATIOS[ratio].h}.jpg`;

/** Sends both crops to the owner as documents (no Telegram recompression). */
export async function sendCrops(artId: number, bytes: Uint8Array, mode: Mode): Promise<{ ok: true; sent: number } | { ok: false; status: number; error: string }> {
  const owner = ownerTelegramId();
  if (!owner || !TOKEN) return { ok: false, status: 503, error: 'Нужны TELEGRAM_BOT_TOKEN и OWNER_TELEGRAM_ID' };
  const focus = getFocus(artId);
  let sent = 0;
  for (const k of Object.keys(RATIOS) as RatioKey[]) {
    let out: Buffer;
    try { out = await renderCrop(bytes, k, mode, focus); } catch (e) { return { ok: false, status: 503, error: errText(e) }; }
    const cap = `🖼 Арт #${artId} · ${RATIOS[k].label} ${RATIOS[k].w}×${RATIOS[k].h} · ${mode === 'fit' ? 'целиком / whole art' : focus ? 'по фокусу / by focus' : 'авто / auto'}`;
    const r = await sender(owner, fileName(artId, k, mode), out, cap);
    if (!r.ok) return { ok: false, status: 502, error: `Telegram: ${r.description || 'sendDocument failed'}` };
    sent++;
  }
  return { ok: true, sent };
}

export const autoCropsEnabled = (env: NodeJS.ProcessEnv = process.env) => /^(1|true|yes|on)$/i.test(String(env.ART_CROPS_AUTO ?? '').trim());
/** Called after a publish with the original bytes. Never throws, never blocks the publish. */
export function autoCropsAfterPublish(artId: number, bytes: Uint8Array) {
  if (!artId || !autoCropsEnabled()) return;
  sendCrops(artId, bytes, 'smart').then(r => { if (!r.ok) logError('crops', r.error); }, e => logError('crops', e));
}

export async function handleCrops(method: string, path: string, query: URLSearchParams, body: any): Promise<CropReply | null> {
  const m = /^\/api\/admin\/arts\/(\d{1,9})\/(crops|crop|focus|crops\/send)$/.exec(path);
  if (!m) return null;
  const id = Number(m[1]); const what = m[2];
  const art = approvedArt(id);
  if (!art) return { status: 404, body: { error: 'Арт не найден или не опубликован / Art not found or not published' } };
  if (what === 'focus') {
    if (method === 'DELETE') {
      const cleared = clearFocus(id);
      if (cleared) import('./art-archive.ts').then(a => a.refreshArchiveCrop(id)).catch(e => logError('art-archive', e));
      return { status: 200, body: { ok: true, cleared } };
    }
    if (method !== 'POST') return { status: 405, body: { error: 'method not allowed' } };
    const f = parseFocus(body);
    if (!f.ok) return { status: 400, body: { error: f.error } };
    setFocus(id, f.box);
    // the archived 4:5 crop follows the new focus (fire and forget; nothing happens when the art is not archived yet)
    import('./art-archive.ts').then(a => a.refreshArchiveCrop(id)).catch(e => logError('art-archive', e));
    return { status: 200, body: { ok: true, focus: f.box } };
  }
  if (!(await cropsAvailable())) return { status: 503, body: { error: 'Обработка картинок недоступна (sharp) / Image processing unavailable (sharp)' } };
  const src = await sourceBytes(art.fileId);
  if (!src.ok) return { status: src.status, body: { error: src.error } };
  const mode: Mode = (method === 'POST' ? body?.mode : query.get('mode')) === 'fit' ? 'fit' : 'smart';
  try {
    if (what === 'crops' && method === 'GET') return { status: 200, body: { id, sizes: RATIOS, plan: await planCrops(src.bytes, getFocus(id)) } };
    if (what === 'crops/send' && method === 'POST') {
      const r = await sendCrops(id, src.bytes, mode);
      return r.ok ? { status: 200, body: r } : { status: r.status, body: { error: r.error } };
    }
    if (what === 'crop' && method === 'GET') {
      const ratio = query.get('ratio') || '4x5';
      if (!isRatio(ratio)) return { status: 400, body: { error: 'ratio: 4x5 или 1x1 / 4x5 or 1x1' } };
      const out = await renderCrop(src.bytes, ratio, mode, getFocus(id));
      return { status: 200, file: { bytes: out, filename: fileName(id, ratio, mode) } };
    }
  } catch (e) { logError('crops', e); return { status: 500, body: { error: 'Не удалось обработать картинку / Could not process the image' } }; }
  return { status: 405, body: { error: 'method not allowed' } };
}

/** Text for the owner's /crop command, plus the send. */
export async function ownerCropCommand(text: string): Promise<string> {
  const args = text.trim().split(/\s+/).slice(1);
  const id = Number(args[0]);
  const mode: Mode = args[1] === 'fit' ? 'fit' : 'smart';
  if (!Number.isInteger(id) || id <= 0) return 'Использование: <code>/crop номер</code> или <code>/crop номер fit</code> (арт целиком на размытом фоне). Номер — id арта в галерее.\nUsage: <code>/crop id</code> or <code>/crop id fit</code>.';
  const art = approvedArt(id);
  if (!art) return `🤷 Арт #${id} не найден или не опубликован.\nArt #${id} not found or not published.`;
  if (!(await cropsAvailable())) return '⚠️ Обработка картинок недоступна (нет sharp).\nImage processing unavailable (no sharp).';
  const src = await sourceBytes(art.fileId);
  if (!src.ok) return `⚠️ ${src.error}`;
  const r = await sendCrops(id, src.bytes, mode);
  return r.ok ? `✅ Отправил ${r.sent} файла (4:5 и 1:1) документами.\nSent ${r.sent} files (4:5 and 1:1) as documents.` : `⚠️ ${r.error}`;
}

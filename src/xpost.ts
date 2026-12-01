/**
 * Optional: the same art goes to X right after Telegram and Discord.
 * Needs X credentials (xauth.ts: OAuth 1.0a keys, or OAuth 2.0 connected by the owner) and X_ART_AUTOPOST=1 for the
 * automatic step. Off by default, so a post made by hand is never doubled. An explicit request (publish-art x=1,
 * POST /api/admin/arts/:id/x) posts with `force` even when the autopost flag is off.
 * Upload: POST /2/media/upload (base64 JSON, media_category tweet_image, up to 5 MB), then POST /2/tweets with media_ids.
 * Keys never reach a log line.
 */
import { xAuthorization, xReady } from './xauth.ts';
import { errText, redact } from './net.ts';

export const X_MEDIA_UPLOAD = 'https://api.x.com/2/media/upload';
export const X_TWEETS = 'https://api.x.com/2/tweets';
export const X_IMAGE_MAX = 5 * 1024 * 1024;
const X_HANDLE = 'Quanty_101_ion';

export type XArtResult = { status: 'posted'; url: string; id: string } | { status: 'skipped'; reason: string } | { status: 'failed'; error: string };

const truthy = (v: unknown) => /^(1|true|yes|on)$/i.test(String(v ?? '').trim());
/** Auto-post is on only with X_ART_AUTOPOST=1 and all four keys. */
export function xArtAutopostEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return truthy(env.X_ART_AUTOPOST) && xReady(env);
}
/** Optional text under the picture (X_ART_TEXT, up to 280 chars). Empty = picture only, like the Telegram post. */
export function xArtText(env: NodeJS.ProcessEnv = process.env): string {
  return String(env.X_ART_TEXT || '').trim().slice(0, 280);
}
export const xStatusUrl = (id: string) => `https://x.com/${X_HANDLE}/status/${id}`;

type Fetch = typeof fetch;
let fetchImpl: Fetch = (input, init) => fetch(input, init);
/** Tests replace fetch. null restores the real one. */
export function _setXFetch(f: Fetch | null) { fetchImpl = f || ((input, init) => fetch(input, init)); }

async function postJson(url: string, body: unknown, env: NodeJS.ProcessEnv): Promise<{ ok: true; json: any } | { ok: false; error: string }> {
  const res = await fetchImpl(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: { authorization: await xAuthorization('POST', url, env), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  let json: any = null;
  try { json = await res.json(); } catch { json = null; }
  if (!res.ok) {
    const detail = String(json?.detail || json?.title || json?.errors?.[0]?.message || '').slice(0, 160);
    return { ok: false, error: redact(`HTTP ${res.status}${detail ? ` ${detail}` : ''}`) };
  }
  return { ok: true, json };
}

export type XPostOpts = { text?: string; force?: boolean };
/** Normalised caption for X: trimmed, max 280 chars. */
export const xCaption = (raw: unknown) => String(raw ?? '').replace(/\r\n?/g, '\n').trim().slice(0, 280);
/** Upload one picture and post it. `force` = explicit request, ignores X_ART_AUTOPOST. `text` overrides X_ART_TEXT. Never throws. */
export async function postArtToX(bytes: Uint8Array, mime: string, env: NodeJS.ProcessEnv = process.env, opts: XPostOpts = {}): Promise<XArtResult> {
  if (!opts.force && !truthy(env.X_ART_AUTOPOST)) return { status: 'skipped', reason: 'X_ART_AUTOPOST выключен' };
  if (!xReady(env)) return { status: 'skipped', reason: 'нет ключей X API' };
  if (bytes.length > X_IMAGE_MAX) return { status: 'failed', error: 'картинка больше 5 МБ (лимит X)' };
  if (!/^image\/(jpeg|png|webp)$/.test(mime)) return { status: 'failed', error: 'X принимает JPEG, PNG или WEBP' };
  try {
    const up = await postJson(X_MEDIA_UPLOAD, { media: Buffer.from(bytes).toString('base64'), media_category: 'tweet_image' }, env);
    if (!up.ok) return { status: 'failed', error: `загрузка: ${up.error}` };
    const mediaId = String(up.json?.data?.id || up.json?.media_id_string || '');
    if (!/^\d+$/.test(mediaId)) return { status: 'failed', error: 'загрузка: X не вернул id медиа' };
    const text = opts.text !== undefined ? xCaption(opts.text) : xArtText(env);
    const tw = await postJson(X_TWEETS, { ...(text ? { text } : {}), media: { media_ids: [mediaId] } }, env);
    if (!tw.ok) return { status: 'failed', error: `пост: ${tw.error}` };
    const id = String(tw.json?.data?.id || '');
    if (!/^\d+$/.test(id)) return { status: 'failed', error: 'пост: X не вернул id' };
    return { status: 'posted', id, url: xStatusUrl(id) };
  } catch (e) {
    return { status: 'failed', error: redact(errText(e)).slice(0, 200) };
  }
}

/**
 * Posts from the caption queue (schedule.ts: owner DM / dashboard "Очередь публикаций") reach Discord through
 * onArtPublished; this sends the same picture to X. Called from channel.ts. Never throws.
 */
export async function postScheduledArtToX(info: { kind: string; fileId?: string; bytes?: Uint8Array; url: string }, env: NodeJS.ProcessEnv = process.env): Promise<XArtResult> {
  if (info.kind !== 'art') return { status: 'skipped', reason: 'не арт' };
  if (!xArtAutopostEnabled(env)) return { status: 'skipped', reason: 'X_ART_AUTOPOST выключен или нет ключей' };
  try {
    let bytes = info.bytes;
    if (!bytes && info.fileId) {
      const { downloadTelegramFile } = await import('./gallery.ts');
      const got = await downloadTelegramFile(info.fileId);
      if (got.ok) bytes = got.bytes;
    }
    if (!bytes) return report({ status: 'failed', error: 'нет файла картинки' }, info.url);
    const { sniffImage } = await import('./publish.ts');
    const img = sniffImage(bytes);
    if (!img) return report({ status: 'failed', error: 'файл не похож на картинку' }, info.url);
    return report(await postArtToX(bytes, img.mime, env), info.url);
  } catch (e) {
    return report({ status: 'failed', error: redact(errText(e)).slice(0, 200) }, info.url);
  }
}
async function report(r: XArtResult, tgUrl: string): Promise<XArtResult> {
  if (r.status === 'posted') console.log(`[schedule] x posted for ${tgUrl}`);
  if (r.status === 'failed') {
    console.error(redact(`[schedule] X post failed (Telegram kept): ${r.error}`));
    try {
      const { logPublishError } = await import('./artmeta.ts');
      logPublishError({ stage: 'x', status: 502, error: r.error });
      const { reportError } = await import('./monitor.ts');
      await reportError('publish', `X: ${r.error}`);
    } catch { /* logging must not throw */ }
  }
  return r;
}

/**
 * Post one approved art to the Quanty family VK wall.
 * photos.getWallUploadServer → upload → photos.saveWallPhoto → wall.post
 * owner_id=-240416218, from_group=1. API v=5.199. Runs only when a VK ID token is stored.
 * Failures never throw to the Telegram/Discord/X pipeline.
 */
import { vkAccessToken, vkGroupId, vkReady, vkStatus } from './vkauth.ts';
import { errText, redact } from './net.ts';

export const VK_API = 'https://api.vk.ru/method';
export const VK_API_VERSION = '5.199';

export type VkArtResult =
  | { status: 'posted'; url: string; postId: number }
  | { status: 'skipped'; reason: string }
  | { status: 'failed'; error: string; code?: number };

type Fetch = typeof fetch;
let fetchImpl: Fetch = (input, init) => fetch(input, init);
export function _setVkFetch(f: Fetch | null) { fetchImpl = f || ((input, init) => fetch(input, init)); }

const truthy = (v: unknown) => /^(1|true|yes|on)$/i.test(String(v ?? '').trim());
/** VK posts never carry a caption. Kept so old env docs do not break callers. */
export function vkArtText(_env: NodeJS.ProcessEnv = process.env): string {
  return '';
}
export const vkCaption = (raw: unknown) => String(raw ?? '').replace(/\r\n?/g, '\n').trim().slice(0, 4000);

/** Autopost is on when a token exists. VK_ART_AUTOPOST=0 turns the automatic step off. */
export function vkArtAutopostEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (/^(0|false|no|off)$/i.test(String(env.VK_ART_AUTOPOST ?? '').trim())) return false;
  return vkReady();
}

function vkUploadHost(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return h === 'vk.com' || h.endsWith('.vk.com') || h === 'vk.ru' || h.endsWith('.vk.ru')
      || h === 'userapi.com' || h.endsWith('.userapi.com');
  } catch { return false; }
}

async function vkMethod(method: string, params: Record<string, string>, token: string): Promise<{ ok: true; response: any } | { ok: false; error: string; code?: number }> {
  const body = new URLSearchParams({ ...params, access_token: token, v: VK_API_VERSION });
  const res = await fetchImpl(`${VK_API}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  let json: any = null;
  try { json = await res.json(); } catch { json = null; }
  if (!res.ok) return { ok: false, error: redact(`HTTP ${res.status}`) };
  if (json?.error) {
    const code = Number(json.error.error_code) || 0;
    const msg = String(json.error.error_msg || json.error.error_code || 'VK error').slice(0, 180);
    return { ok: false, error: redact(msg), ...(code ? { code } : {}) };
  }
  return { ok: true, response: json?.response };
}

export type VkPostOpts = { text?: string; caption?: string; force?: boolean };

const VK_JPEG_QUALITY = 92;
const VK_MAX_SIDE = 2560;

type Sharp = typeof import('sharp').default;
let sharpMod: Sharp | null | undefined;
async function loadSharp(): Promise<Sharp | null> {
  if (sharpMod !== undefined) return sharpMod;
  try { sharpMod = ((await import('sharp')) as any).default as Sharp; } catch { sharpMod = null; }
  return sharpMod;
}

/**
 * VK wall upload is unreliable with PNG/WebP and with alpha. Re-encode to JPEG q92,
 * flatten transparency onto white, and keep the long side at most 2560.
 * If the bytes are not a real image (tests), the original bytes are uploaded unchanged.
 */
export async function jpegForVk(bytes: Uint8Array): Promise<Uint8Array> {
  const sharp = await loadSharp();
  if (!sharp) return bytes;
  try {
    const out = await sharp(bytes)
      .rotate()
      .flatten({ background: '#ffffff' })
      .resize({ width: VK_MAX_SIDE, height: VK_MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: VK_JPEG_QUALITY })
      .toBuffer();
    return new Uint8Array(out);
  } catch {
    return bytes;
  }
}

/** VK upload sometimes returns photo "" or "[]". saveWallPhoto then fails with "photo is undefined". */
export function wallPhotoPayload(photo: unknown): string {
  if (photo == null) return '';
  const text = typeof photo === 'string' ? photo.trim() : JSON.stringify(photo);
  if (!text || text === '[]' || text === 'undefined' || text === 'null') return '';
  return text;
}

/** Upload one picture and post it to the community wall. Never throws. */
export async function postArtToVk(bytes: Uint8Array, mime: string, env: NodeJS.ProcessEnv = process.env, opts: VkPostOpts = {}): Promise<VkArtResult> {
  if (!opts.force && !vkArtAutopostEnabled(env)) {
    return { status: 'skipped', reason: vkReady() ? 'VK_ART_AUTOPOST выключен' : 'VK не подключён' };
  }
  if (!vkReady()) return { status: 'skipped', reason: 'VK не подключён' };
  const st = vkStatus(env);
  // wall + photos are required when the token reports scopes. groups is requested but not required to try the post.
  if (st.scopes.length && st.missing.length) return { status: 'skipped', reason: `нет доступов: ${st.missing.join(', ')}` };
  if (!/^image\/(jpeg|png|webp)$/.test(mime)) return { status: 'failed', error: 'VK принимает JPEG, PNG или WEBP' };
  const groupId = vkGroupId(env);
  try {
    const token = await vkAccessToken(env);
    const jpeg = await jpegForVk(bytes);
    let upJson: { photo: string; server: string; hash: string } | null = null;
    let lastUploadError = 'загрузка фото на сервер VK не удалась: пустой photo';
    for (let attempt = 0; attempt < 3 && !upJson; attempt++) {
      if (attempt) await new Promise(r => setTimeout(r, 1500 * attempt));
      const up = await vkMethod('photos.getWallUploadServer', { group_id: String(groupId) }, token);
      if (!up.ok) { lastUploadError = `сервер загрузки: ${up.error}`; continue; }
      const uploadUrl = String(up.response?.upload_url || '');
      if (!vkUploadHost(uploadUrl)) { lastUploadError = 'VK вернул недопустимый адрес загрузки'; continue; }
      const form = new FormData();
      form.set('photo', new Blob([Buffer.from(jpeg)], { type: 'image/jpeg' }), 'art.jpg');
      const uploaded = await fetchImpl(uploadUrl, { method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(60_000) });
      let raw: any = null;
      try { raw = await uploaded.json(); } catch { raw = null; }
      const photo = wallPhotoPayload(raw?.photo);
      if (uploaded.ok && photo && raw?.server != null && raw?.hash) upJson = { photo, server: String(raw.server), hash: String(raw.hash) };
    }
    if (!upJson) return { status: 'failed', error: lastUploadError, code: 22 };

    const saved = await vkMethod('photos.saveWallPhoto', {
      group_id: String(groupId),
      photo: upJson.photo,
      server: upJson.server,
      hash: upJson.hash,
    }, token);
    if (!saved.ok) return { status: 'failed', error: `сохранение фото: ${saved.error}`, ...(saved.code ? { code: saved.code } : {}) };
    const photo = Array.isArray(saved.response) ? saved.response[0] : saved.response;
    const ownerId = photo?.owner_id;
    const photoId = photo?.id;
    if (ownerId == null || photoId == null) return { status: 'failed', error: 'VK не вернул id фото' };

    // VK wall posts are picture-only unless an explicit caption is provided.
    const caption = vkCaption(opts.caption);
    const posted = await vkMethod('wall.post', {
      owner_id: String(-groupId),
      from_group: '1',
      attachments: `photo${ownerId}_${photoId}`,
      ...(caption ? { message: caption } : {}),
    }, token);
    if (!posted.ok) return { status: 'failed', error: `пост: ${posted.error}`, ...(posted.code ? { code: posted.code } : {}) };
    const postId = Number(posted.response?.post_id);
    if (!Number.isSafeInteger(postId) || postId <= 0) return { status: 'failed', error: 'VK не вернул id поста' };
    return { status: 'posted', postId, url: `https://vk.com/wall-${groupId}_${postId}` };
  } catch (e) {
    return { status: 'failed', error: redact(errText(e)).slice(0, 200) };
  }
}

/** Caption-queue arts (schedule.ts) reach Discord/X through onArtPublished; this sends the same picture to VK. */
export async function postScheduledArtToVk(info: { kind: string; fileId?: string; bytes?: Uint8Array; url: string }, env: NodeJS.ProcessEnv = process.env): Promise<VkArtResult> {
  if (info.kind !== 'art') return { status: 'skipped', reason: 'не арт' };
  if (!vkArtAutopostEnabled(env)) return { status: 'skipped', reason: 'VK не подключён или автопост выключен' };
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
    return report(await postArtToVk(bytes, img.mime, env), info.url);
  } catch (e) {
    return report({ status: 'failed', error: redact(errText(e)).slice(0, 200) }, info.url);
  }
}

async function report(r: VkArtResult, tgUrl: string): Promise<VkArtResult> {
  if (r.status === 'posted') console.log(`[schedule] vk posted for ${tgUrl}`);
  if (r.status === 'failed') {
    console.error(redact(`[schedule] VK post failed (Telegram kept): ${r.error}`));
    try {
      const { logPublishError } = await import('./artmeta.ts');
      logPublishError({ stage: 'vk', status: 502, error: r.error });
      const { reportError } = await import('./monitor.ts');
      await reportError('publish', `VK: ${r.error}`);
    } catch { /* logging must not throw */ }
  }
  return r;
}

/** Read back a community post to verify the published caption and attachment. */
export async function verifyVkArt(postId: number, env: NodeJS.ProcessEnv = process.env) {
  try {
    const groupId = vkGroupId(env);
    const token = await vkAccessToken(env);
    const r = await vkMethod('wall.getById', { posts: `-${groupId}_${postId}` }, token);
    if (!r.ok) return { verified: false, error: r.error };
    const items = Array.isArray(r.response) ? r.response : r.response?.items;
    const post = Array.isArray(items) ? items.find((x: any) => Number(x.id) === postId && Number(x.owner_id) === -groupId) : null;
    if (!post) return { verified: false, error: 'VK не вернул пост для проверки' };
    return { verified: true, text: String(post.text ?? ''), ownerId: post.owner_id, fromId: post.from_id, attachments: (post.attachments || []).map((x: any) => x.type) };
  } catch (e) {
    return { verified: false, error: redact(errText(e)).slice(0, 200) };
  }
}

export { vkStatus };

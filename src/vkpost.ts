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

export type VkPostOpts = { text?: string; force?: boolean };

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
    const up = await vkMethod('photos.getWallUploadServer', { group_id: String(groupId) }, token);
    if (!up.ok) return { status: 'failed', error: `сервер загрузки: ${up.error}`, ...(up.code ? { code: up.code } : {}) };
    const uploadUrl = String(up.response?.upload_url || '');
    if (!vkUploadHost(uploadUrl)) return { status: 'failed', error: 'VK вернул недопустимый адрес загрузки' };

    const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
    let upJson: { photo: string; server: string; hash: string } | null = null;
    for (let attempt = 0; attempt < 3 && !upJson; attempt++) {
      if (attempt) await new Promise(r => setTimeout(r, 1500 * attempt));
      const form = new FormData();
      form.set('photo', new Blob([Buffer.from(bytes)], { type: mime }), `art.${ext}`);
      const uploaded = await fetchImpl(uploadUrl, { method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(60_000) });
      let raw: any = null;
      try { raw = await uploaded.json(); } catch { raw = null; }
      const photo = wallPhotoPayload(raw?.photo);
      if (uploaded.ok && photo && raw?.server != null && raw?.hash) upJson = { photo, server: String(raw.server), hash: String(raw.hash) };
    }
    if (!upJson) return { status: 'failed', error: 'загрузка фото на сервер VK не удалась: пустой photo', code: 22 };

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

    // VK wall posts are picture-only. Lore captions stay on Telegram and X.
    const posted = await vkMethod('wall.post', {
      owner_id: String(-groupId),
      from_group: '1',
      attachments: `photo${ownerId}_${photoId}`,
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

export { vkStatus };

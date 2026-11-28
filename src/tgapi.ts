import { errorCode, fetchWithTimeout, logError, netAttempts, readEnvInt, redact, retryDelayMs, safeConnectError, sleep, timeoutError } from './net.ts';

export const TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';

/** Named upload. A bare Uint8Array stays a JPEG (photos); this form is for other files, such as a SQLite backup. */
export type TgUpload = { bytes: Uint8Array; filename: string; mime?: string };
function isUpload(v: unknown): v is TgUpload {
  return !!v && typeof v === 'object' && !(v instanceof Uint8Array)
    && (v as TgUpload).bytes instanceof Uint8Array && typeof (v as TgUpload).filename === 'string';
}

/**
 * Methods that are safe to repeat when the outcome is unknown (attempt timeout, 5xx):
 * reads, webhook setup, callback answers and edits converge to the same state.
 * Everything else (send*, sendDocument, sendPoll, …) may already have been delivered,
 * so it is repeated only when the request provably never reached Telegram or on 429.
 */
const IDEMPOTENT = new Set(['getMe', 'getFile', 'answerCallbackQuery', 'setWebhook', 'getChatMember']);
export function isIdempotentMethod(method: string): boolean {
  return IDEMPOTENT.has(method) || method.startsWith('editMessage');
}

/** 429 with retry_after above this goes back to the caller (queues reschedule) instead of blocking here. */
const MAX_INLINE_RETRY_AFTER_MS = 30_000;

export const uploadTimeoutMs = () => readEnvInt('NET_UPLOAD_TIMEOUT_MS', 60_000, 1_000, 300_000);

export type RetryDecision = { retry: false } | { retry: true; waitMs: number };

/** Response-level retry policy (exported for tests). */
export function retryAfterResponse(method: string, status: number, j: any, attempt: number): RetryDecision {
  if (status === 429) {
    const ra = Number(j?.parameters?.retry_after);
    if (!Number.isFinite(ra) || ra <= 0) return { retry: true, waitMs: retryDelayMs(attempt) };
    const ms = Math.round(ra * 1000);
    if (ms > MAX_INLINE_RETRY_AFTER_MS) return { retry: false };
    return { retry: true, waitMs: ms + Math.floor(Math.random() * 300) };
  }
  if (status >= 500 && status <= 599 && isIdempotentMethod(method)) return { retry: true, waitMs: retryDelayMs(attempt) };
  return { retry: false };
}

/** Error-level retry policy (exported for tests). ETIMEDOUT / attempt timeout = outcome unknown. */
export function retryAfterError(method: string, e: unknown): boolean {
  if (safeConnectError(e)) return true;
  return isIdempotentMethod(method) && timeoutError(e);
}

/**
 * Bot API call. Never throws: network failures come back as { ok: false, description: 'network error: CODE' }.
 * One retry loop, NET_RETRY_ATTEMPTS attempts, each bounded by NET_TIMEOUT_MS
 * (NET_UPLOAD_TIMEOUT_MS, ~60 s, for multipart uploads). Backoff is the 1.5s·n schedule plus jitter.
 * Buffer values become multipart uploads.
 */
export async function tg(method: string, body: Record<string, unknown> = {}) {
  const attempts = netAttempts();
  const hasBin = Object.values(body).some(v => v instanceof Uint8Array || isUpload(v));
  const timeoutMs = hasBin ? uploadTimeoutMs() : undefined;
  const build = (): RequestInit => {
    if (!hasBin) return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
    const fd = new FormData();
    for (const [k, v] of Object.entries(body)) {
      if (v == null) continue;
      if (v instanceof Uint8Array) fd.append(k, new Blob([v as any], { type: 'image/jpeg' }), `${k}.jpg`);
      else if (isUpload(v)) fd.append(k, new Blob([v.bytes as any], { type: v.mime || 'application/octet-stream' }), v.filename);
      else fd.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
    return { method: 'POST', body: fd };
  };
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const r = await fetchWithTimeout(`https://api.telegram.org/bot${TOKEN}/${method}`, build(), timeoutMs);
      const j: any = await r.json().catch(() => ({ ok: false, error_code: r.status }));
      if (!j.ok && attempt + 1 < attempts) {
        const d = retryAfterResponse(method, r.status, j, attempt);
        if (d.retry) { await sleep(d.waitMs); continue; }
      }
      if (!j.ok) console.error(redact(`[tg] ${method} failed: ${j.description || r.status}`));
      return j;
    } catch (e) {
      if (attempt + 1 < attempts && retryAfterError(method, e)) {
        await sleep(retryDelayMs(attempt));
        continue;
      }
      const code = errorCode(e);
      logError('tg', `${method} network error: ${code}`);
      return { ok: false, description: `network error: ${code}` };
    }
  }
  return { ok: false, description: 'network error: fetch failed' };
}

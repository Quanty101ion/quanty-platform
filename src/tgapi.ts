import { errorCode, fetchWithTimeout, logError, netAttempts, readEnvInt, redact, retryDelayMs, safeConnectError, sleep, timeoutError } from './net.ts';

export const TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';

// ---------- delivery counters (admin metrics + owner alert on a burst of failures) ----------
export type TgStats = { calls: number; ok: number; failed: number; benign: number; network: number; retries: number; lastError: string | null; lastFailedAt: number | null; byMethod: Record<string, { ok: number; failed: number }> };
const stats: TgStats = { calls: 0, ok: 0, failed: 0, benign: 0, network: 0, retries: 0, lastError: null, lastFailedAt: null, byMethod: {} };
let failTimes: number[] = [];
const bump = (method: string, ok: boolean) => {
  const m = stats.byMethod[method] ??= { ok: 0, failed: 0 };
  if (ok) { stats.ok++; m.ok++; } else { stats.failed++; m.failed++; stats.lastFailedAt = Date.now(); failTimes.push(Date.now()); if (failTimes.length > 500) failTimes = failTimes.slice(-500); }
};
/**
 * Recipient-side refusals that say nothing about the bot's health. They are logged as info and counted apart,
 * so the "many failed calls" alert is not triggered by one blocked user.
 */
export function isBenignRecipientError(description: unknown): boolean {
  return /bot can't initiate conversation with a user|bot was blocked by the user|user is deactivated|bot can't send messages to bots/i.test(String(description || ''));
}
/** Bot API delivery counters since start. Failures = calls that finally returned ok:false (after retries). */
export function tgStats(): TgStats & { failedLast10m: number } {
  const now = Date.now();
  return { ...stats, byMethod: { ...stats.byMethod }, failedLast10m: failTimes.filter(t => now - t < 10 * 60_000).length };
}
/** Tests only. */
export function _resetTgStats() { Object.assign(stats, { calls: 0, ok: 0, failed: 0, benign: 0, network: 0, retries: 0, lastError: null, lastFailedAt: null, byMethod: {} }); failTimes = []; }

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
  stats.calls++;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) stats.retries++;
    try {
      const r = await fetchWithTimeout(`https://api.telegram.org/bot${TOKEN}/${method}`, build(), timeoutMs);
      const j: any = await r.json().catch(() => ({ ok: false, error_code: r.status }));
      if (!j.ok && attempt + 1 < attempts) {
        const d = retryAfterResponse(method, r.status, j, attempt);
        if (d.retry) { await sleep(d.waitMs); continue; }
      }
      if (!j.ok && isBenignRecipientError(j.description)) {
        // The person blocked the bot, never opened a chat with it, or deleted the account: not our failure.
        stats.benign++;
        console.log(redact(`[tg] ${method} skipped: ${j.description}`));
        return j;
      }
      if (!j.ok) { console.error(redact(`[tg] ${method} failed: ${j.description || r.status}`)); stats.lastError = redact(`${method}: ${j.description || r.status}`).slice(0, 200); }
      bump(method, !!j.ok);
      return j;
    } catch (e) {
      if (attempt + 1 < attempts && retryAfterError(method, e)) {
        await sleep(retryDelayMs(attempt));
        continue;
      }
      const code = errorCode(e);
      logError('tg', `${method} network error: ${code}`);
      stats.network++; stats.lastError = `${method}: network error ${code}`; bump(method, false);
      return { ok: false, description: `network error: ${code}` };
    }
  }
  stats.network++; bump(method, false);
  return { ok: false, description: 'network error: fetch failed' };
}

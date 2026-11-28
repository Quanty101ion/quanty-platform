import { errorCode, fetchWithTimeout, logError, netAttempts, redact, retryableConnectError, retryDelayMs, sleep } from './net.ts';

export const TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';

/**
 * Bot API call. Never throws: network failures come back as { ok: false }.
 * Single retry loop (the resilient Bot API path): connect failures and attempt timeouts,
 * plus 429 / 502 / 503 / 504. Each attempt is bounded by NET_TIMEOUT_MS; backoff is the
 * original 1.5s·n schedule plus jitter. Buffer values become multipart uploads.
 */
export async function tg(method: string, body: Record<string, unknown> = {}) {
  const attempts = netAttempts();
  const build = (): RequestInit => {
    const hasBin = Object.values(body).some(v => v instanceof Uint8Array);
    if (!hasBin) return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
    const fd = new FormData();
    for (const [k, v] of Object.entries(body)) {
      if (v == null) continue;
      if (v instanceof Uint8Array) fd.append(k, new Blob([v as any], { type: 'image/jpeg' }), `${k}.jpg`);
      else fd.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
    return { method: 'POST', body: fd };
  };
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const r = await fetchWithTimeout(`https://api.telegram.org/bot${TOKEN}/${method}`, build());
      const j: any = await r.json().catch(() => ({ ok: false, error_code: r.status }));
      const retryStatus = r.status === 429 || r.status === 502 || r.status === 503 || r.status === 504;
      if (retryStatus && attempt + 1 < attempts) {
        const ra = Number(j?.parameters?.retry_after);
        const wait = Number.isFinite(ra) && ra > 0 ? Math.min(30_000, Math.round(ra * 1000)) + Math.floor(Math.random() * 300) : retryDelayMs(attempt);
        await sleep(wait);
        continue;
      }
      if (!j.ok) console.error(redact(`[tg] ${method} failed: ${j.description || r.status}`));
      return j;
    } catch (e) {
      if (attempt + 1 < attempts && retryableConnectError(e)) {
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

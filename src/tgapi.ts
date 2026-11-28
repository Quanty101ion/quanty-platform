export const TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';

/** Named upload. A bare Uint8Array stays a JPEG (photos); this form is for other files, such as a SQLite backup. */
export type TgUpload = { bytes: Uint8Array; filename: string; mime?: string };
function isUpload(v: unknown): v is TgUpload {
  return !!v && typeof v === 'object' && !(v instanceof Uint8Array)
    && (v as TgUpload).bytes instanceof Uint8Array && typeof (v as TgUpload).filename === 'string';
}

const CONNECT_ERRORS = new Set(['ETIMEDOUT', 'ENETUNREACH', 'ECONNREFUSED', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);
function connectError(e: any): boolean {
  const c = e?.cause; const codes = [c?.code, ...(c?.errors || []).map((x: any) => x?.code)];
  return codes.some((x: string) => CONNECT_ERRORS.has(x));
}

const TG_TIMEOUT_MS = 30_000;
/** Bot API call. Never throws: network failures come back as { ok: false }. Retries only when the connection could not be opened (nothing was sent). A timeout is not retried: the request may already have been written. Buffer values become multipart uploads. */
export async function tg(method: string, body: Record<string, unknown> = {}) {
  const hasBin = Object.values(body).some(v => v instanceof Uint8Array || isUpload(v));
  let init: RequestInit;
  if (hasBin) {
    const fd = new FormData();
    for (const [k, v] of Object.entries(body)) {
      if (v == null) continue;
      if (v instanceof Uint8Array) fd.append(k, new Blob([v as any], { type: 'image/jpeg' }), `${k}.jpg`);
      else if (isUpload(v)) fd.append(k, new Blob([v.bytes as any], { type: v.mime || 'application/octet-stream' }), v.filename);
      else fd.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
    init = { method: 'POST', body: fd };
  } else init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { ...init, signal: AbortSignal.timeout(TG_TIMEOUT_MS) });
      const j: any = await r.json().catch(() => ({ ok: false }));
      if (!j.ok) console.error(`[tg] ${method} failed: ${j.description || r.status}`);
      return j;
    } catch (e: any) {
      if (attempt < 2 && connectError(e)) { await new Promise(r => setTimeout(r, 1500 * (attempt + 1))); continue; }
      console.error(`[tg] ${method} network error: ${e?.cause?.code || e?.message}`);
      return { ok: false, description: `network error: ${e?.cause?.code || e?.message}` };
    }
  }
}

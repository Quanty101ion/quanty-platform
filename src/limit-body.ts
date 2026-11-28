/**
 * Read an HTTP body up to `limit` bytes.
 * A declared Content-Length above the limit is rejected before any byte is buffered.
 * A request without Content-Length is counted as it arrives and rejected once it passes the limit.
 */
import type { IncomingMessage } from 'node:http';

export async function readLimited(req: IncomingMessage, limit: number): Promise<{ buf: Buffer } | { status: number; error: string }> {
  const raw = req.headers['content-length'];
  if (raw != null && raw !== '') {
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return { status: 400, error: 'Некорректный Content-Length' };
    if (n > limit) return { status: 413, error: 'Слишком большой запрос' };
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array);
    size += b.length;
    if (size > limit) return { status: 413, error: 'Слишком большой запрос' };
    chunks.push(b);
  }
  return { buf: Buffer.concat(chunks) };
}

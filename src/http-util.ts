/** HTTP helpers shared by server.ts: JSON replies, JSON body reader with a size limit, static files from public/. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLimited as readLimitedOrThrow } from './net.ts';

export const PUB = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
export function json(res: ServerResponse, code: number, body: unknown, extra: Record<string, string> = {}) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra });
  res.end(JSON.stringify(body));
}
export async function readBody(req: IncomingMessage, limit = 256 * 1024): Promise<any> {
  const raw = await readLimitedOrThrow(req, limit);
  const s = raw.toString('utf8');
  return s ? JSON.parse(s) : {};
}
export const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg' };
export async function sendFile(res: ServerResponse, name: string) {
  try {
    const data = await readFile(join(PUB, name));
    const ext = name.slice(name.lastIndexOf('.'));
    res.writeHead(200, { 'content-type': TYPES[ext] || 'application/octet-stream', 'cache-control': ext === '.jpg' || ext === '.webp' || ext === '.png' || ext === '.ico' || ext === '.ogg' || ext === '.mp3' ? 'public, max-age=3600' : 'no-cache' });
    res.end(data);
  } catch { json(res, 404, { error: 'not found' }); }
}

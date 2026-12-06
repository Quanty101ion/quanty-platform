/** HTTP helpers shared by server.ts: JSON replies, JSON body reader with a size limit, static files from public/. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import zlib, { brotliCompressSync, gzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLimited as readLimitedOrThrow } from './net.ts';

export const PUB = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
/** JSON bodies above this size are gzipped when the client asks for it (gallery lists, admin cards). */
export const JSON_GZIP_MIN = 1400;
export function json(res: ServerResponse, code: number, body: unknown, extra: Record<string, string> = {}) {
  const text = JSON.stringify(body);
  const req = (res as ServerResponse & { req?: IncomingMessage }).req;
  const head: Record<string, string> = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra };
  // 204/304 and HEAD carry no body; the encoding is only chosen for real payloads.
  if (text.length > JSON_GZIP_MIN && code !== 204 && code !== 304 && req?.method !== 'HEAD' && /\bgzip\b/i.test(String(req?.headers['accept-encoding'] || '')) && !head['content-encoding']) {
    const out = gzipSync(text, { level: 5 });
    head['content-encoding'] = 'gzip';
    head.vary = head.vary ? `${head.vary}, Accept-Encoding` : 'Accept-Encoding';
    head['content-length'] = String(out.length);
    res.writeHead(code, head);
    res.end(out);
    return;
  }
  res.writeHead(code, head);
  res.end(req?.method === 'HEAD' ? undefined : text);
}
export async function readBody(req: IncomingMessage, limit = 256 * 1024): Promise<any> {
  const raw = await readLimitedOrThrow(req, limit);
  const s = raw.toString('utf8');
  return s ? JSON.parse(s) : {};
}
export const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8' };
const MEDIA = new Set(['.jpg', '.webp', '.png', '.ico', '.ogg', '.mp3']);
const COMPRESSIBLE = /^(text\/|application\/(json|xml|manifest\+json)|image\/svg)/;

/** Strong ETag of a body (sha1, 16 hex). */
export const etagOf = (bytes: Uint8Array) => `"${createHash('sha1').update(bytes).digest('hex').slice(0, 16)}"`;
/** True when the request's If-None-Match already has this ETag (send 304). */
export function notModified(req: IncomingMessage | undefined, etag: string): boolean {
  const inm = String(req?.headers['if-none-match'] || '');
  return !!inm && inm.split(',').some(x => x.trim().replace(/^W\//, '') === etag);
}
/** br > gzip by Accept-Encoding. */
export function pickEncoding(req: IncomingMessage | undefined): 'br' | 'gzip' | '' {
  const ae = String(req?.headers['accept-encoding'] || '').toLowerCase();
  return /\bbr\b/.test(ae) ? 'br' : /\bgzip\b/.test(ae) ? 'gzip' : '';
}
// Compressed copies of static text files, keyed by etag + encoding (public/ does not change while the process runs).
const packed = new Map<string, Buffer>();
function compressed(bytes: Uint8Array, etag: string, enc: 'br' | 'gzip'): Buffer {
  const k = etag + enc;
  let out = packed.get(k);
  if (!out) {
    out = enc === 'br' ? brotliCompressSync(bytes, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 } }) : gzipSync(bytes, { level: 7 });
    packed.set(k, out);
    if (packed.size > 200) packed.delete(packed.keys().next().value as string);
  }
  return out;
}
/**
 * Sends bytes with an ETag (304 when unchanged) and, for text types over 1 KB, br/gzip by Accept-Encoding.
 * HEAD gets the headers only.
 */
export function sendBytes(req: IncomingMessage | undefined, res: ServerResponse, bytes: Uint8Array, type: string, cacheControl: string, extra: Record<string, string> = {}) {
  const etag = etagOf(bytes);
  const base: Record<string, string> = { 'content-type': type, 'cache-control': cacheControl, etag, ...extra };
  const canPack = COMPRESSIBLE.test(type) && bytes.length > 1024;
  if (canPack) base.vary = base.vary ? `${base.vary}, Accept-Encoding` : 'Accept-Encoding';
  if (notModified(req, etag)) { res.writeHead(304, base); res.end(); return; }
  const enc = canPack ? pickEncoding(req) : '';
  const body = enc ? compressed(bytes, etag, enc) : bytes;
  res.writeHead(200, { ...base, ...(enc ? { 'content-encoding': enc } : {}), 'content-length': String(body.length) });
  res.end(req?.method === 'HEAD' ? undefined : body);
}
const files = new Map<string, Buffer>();
/** File bytes from public/, cached in memory (the folder is part of the image and does not change at runtime). */
export async function publicFile(name: string): Promise<Buffer> {
  let b = files.get(name);
  if (!b) { b = await readFile(join(PUB, name)); if (b.length < 4 * 1024 * 1024) files.set(name, b); }
  return b;
}
/**
 * Static file from public/. Media: 1 day; with `immutable` (a ?v= versioned URL): 1 year.
 * html/js/css: no-cache + ETag, so a repeat visit is a cheap 304.
 */
export async function sendFile(res: ServerResponse, name: string, opts: { req?: IncomingMessage; immutable?: boolean } = {}) {
  let data: Buffer;
  try { data = await publicFile(name); } catch { return json(res, 404, { error: 'not found' }); }
  const ext = name.slice(name.lastIndexOf('.'));
  const cache = opts.immutable ? 'public, max-age=31536000, immutable' : MEDIA.has(ext) ? 'public, max-age=86400' : 'no-cache';
  sendBytes(opts.req, res, data, TYPES[ext] || 'application/octet-stream', cache);
}

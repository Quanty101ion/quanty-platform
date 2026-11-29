/**
 * Shared outbound HTTP: one timeout and one connect-retry policy (jitter on the existing
 * 1.5s · attempt schedule). Telegram Bot API keeps its own loop and calls these helpers;
 * nothing here retries a call that the caller already retries.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import type { IncomingHttpHeaders } from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';

const blocks = new BlockList();
for (const [addr, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocks.addSubnet(addr, prefix, 'ipv4');
for (const [addr, prefix] of [
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10],
  ['ff00::', 8], ['2001:db8::', 32],
] as const) blocks.addSubnet(addr, prefix, 'ipv6');

const CONNECT_ERRORS = new Set([
  'ETIMEDOUT', 'ENETUNREACH', 'ECONNREFUSED', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT',
]);
/** The connection was never opened, so nothing was sent: safe to repeat any request. ETIMEDOUT is not here. */
const SAFE_CONNECT_ERRORS = new Set(['ECONNREFUSED', 'ENETUNREACH', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);
/** The request may have been written: repeat only idempotent requests. */
const TIMEOUT_ERRORS = new Set(['ETIMEDOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

export function readEnvInt(name: string, def: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw == null || raw === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export const netTimeoutMs = () => readEnvInt('NET_TIMEOUT_MS', 20_000, 500, 120_000);
export const netAttempts = () => readEnvInt('NET_RETRY_ATTEMPTS', 3, 1, 8);

/** Same base delay as the original Bot API retry (1.5s, 3s, …) plus jitter. */
export function retryDelayMs(attempt: number): number {
  const base = readEnvInt('NET_RETRY_BASE_MS', 1500, 1, 60_000);
  const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(base / 3)));
  return base * (attempt + 1) + jitter;
}

export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

function walkErrors(e: unknown, visit: (err: any) => void) {
  const seen = new Set<unknown>();
  const rec = (err: any, depth: number) => {
    if (!err || depth > 6 || seen.has(err)) return;
    seen.add(err);
    visit(err);
    rec(err.cause, depth + 1);
    if (Array.isArray(err.errors)) for (const x of err.errors) rec(x, depth + 1);
  };
  rec(e, 0);
}

/** Connect failure or attempt timeout. Only for idempotent requests (file download GET); tg() uses safeConnectError/timeoutError. */
export function retryableConnectError(e: unknown): boolean {
  let hit = false;
  walkErrors(e, err => {
    const code = typeof err.code === 'string' ? err.code : '';
    if (CONNECT_ERRORS.has(code)) hit = true;
    if (err.name === 'TimeoutError' || err.name === 'ConnectTimeoutError') hit = true;
    if (typeof err.message === 'string' && /ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|Connect Timeout/i.test(err.message)) hit = true;
  });
  return hit;
}

/** True only when the TCP connection was not established (ECONNREFUSED, ENETUNREACH, EAI_AGAIN, UND_ERR_CONNECT_TIMEOUT). */
export function safeConnectError(e: unknown): boolean {
  let hit = false;
  walkErrors(e, err => {
    const code = typeof err.code === 'string' ? err.code : '';
    if (SAFE_CONNECT_ERRORS.has(code) || err.name === 'ConnectTimeoutError') hit = true;
    // ETIMEDOUT while connecting (Happy Eyeballs: AggregateError from internalConnectMultiple, syscall 'connect'):
    // the TCP connection was never established, so the request never reached the server.
    if (code === 'ETIMEDOUT' && (err.syscall === 'connect' || /internalConnectMultiple/.test(String(err.stack || '')))) hit = true;
  });
  return hit;
}

/** True for an attempt timeout or ETIMEDOUT: the request may already have reached the server. */
export function timeoutError(e: unknown): boolean {
  let hit = false;
  walkErrors(e, err => {
    const code = typeof err.code === 'string' ? err.code : '';
    if (TIMEOUT_ERRORS.has(code) || err.name === 'TimeoutError') hit = true;
  });
  return hit && !safeConnectError(e);
}

export function errorCode(e: unknown): string {
  let code = '';
  walkErrors(e, err => {
    if (!code && typeof err.code === 'string') code = err.code;
    if (!code && (err.name === 'TimeoutError' || err.name === 'ConnectTimeoutError')) code = 'ETIMEDOUT';
  });
  return code || 'fetch failed';
}

const SECRET_ENV = ['TELEGRAM_BOT_TOKEN', 'DISCORD_BOT_TOKEN', 'ADMIN_TOKEN', 'LAPTOP_KEY', 'PUBLISH_KEY', 'TELEGRAM_WEBHOOK_SECRET', 'BACKUP_S3_ACCESS_KEY_ID', 'BACKUP_S3_SECRET_ACCESS_KEY'];
/** Any other env variable whose name looks like a secret is masked too. */
const SECRET_NAME = /(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|_KEY$)/i;
/** Bare Telegram bot token (<bot id>:<35 chars>), with or without the `bot` URL prefix. */
const BOT_TOKEN = /\b\d{5,16}:[A-Za-z0-9_-]{30,}/g;

function secretValues(env: NodeJS.ProcessEnv): string[] {
  const out = new Set<string>();
  for (const [k, v] of Object.entries(env)) {
    if (!v || v.length < 8) continue;
    if (SECRET_ENV.includes(k) || SECRET_NAME.test(k)) out.add(v);
  }
  return [...out].sort((a, b) => b.length - a.length); // longest first
}

/** Mask secret env values and anything shaped like a Telegram bot token. Used for logs, monitor events and owner alerts. */
export function redact(text: string, env: NodeJS.ProcessEnv = process.env): string {
  let out = String(text ?? '');
  for (const v of secretValues(env)) out = out.split(v).join('[redacted]');
  return out.replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot[redacted]').replace(BOT_TOKEN, '[redacted]');
}

/** One-line, redacted error message (no object or stack dump), for alerts and short log lines. */
export function errText(e: unknown, max = 300): string {
  const raw = e instanceof Error ? e.message : e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e ?? '');
  return redact(raw).replace(/\s+/g, ' ').trim().slice(0, max);
}

export function logError(scope: string, e: unknown) {
  const msg = e instanceof Error ? (e.stack || e.message) : String(e ?? '');
  console.error(redact(`[${scope}] ${msg}`).slice(0, 2000));
}

export function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = netTimeoutMs()): Promise<Response> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = init.signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([init.signal, timeout]) : timeout;
  // Do not follow redirects here: a 3xx to a private host would skip the checks in fetchPublicHttps.
  const redirect = init.redirect ?? 'manual';
  return fetch(url, { ...init, signal, redirect });
}

/** One connect-retry wrapper for callers that do not already retry (file download, not tg()). */
export async function retryConnect<T>(fn: () => Promise<T>, attempts = netAttempts()): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await fn(); }
    catch (e) {
      if (attempt + 1 < attempts && retryableConnectError(e)) { await sleep(retryDelayMs(attempt)); continue; }
      throw e;
    }
  }
}

/** IPv4-mapped IPv6 (`::ffff:127.0.0.1` and `::ffff:7f00:1`) checked as the embedded IPv4 address. */
function unwrapMappedV4(raw: string): string | null {
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(raw);
  if (dotted && isIP(dotted[1]) === 4) return dotted[1];
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(raw);
  if (!hex) return null;
  const n = (parseInt(hex[1], 16) << 16) + parseInt(hex[2], 16);
  if (!Number.isFinite(n)) return null;
  return `${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
}

export function isPrivateAddress(ip: string): boolean {
  let raw = ip.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const mapped = unwrapMappedV4(raw);
  if (mapped) return isPrivateAddress(mapped);
  const kind = isIP(raw);
  if (kind !== 4 && kind !== 6) return true;
  try { return blocks.check(raw, kind === 4 ? 'ipv4' : 'ipv6'); }
  catch { return true; }
}

export function blockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  if (host === 'metadata.google.internal' || host === 'metadata.goog') return true;
  // Decimal (2130706433) and hex (0x7f000001) forms of an address bypass isIP and still hit loopback.
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return true;
  if (isIP(host)) return isPrivateAddress(host);
  return false;
}

/** One public address, or null when the set is empty or any address is private/reserved (split-horizon). */
export function choosePublicAddress(addrs: { address: string; family: number }[]): { address: string; family: number } | null {
  if (!addrs.length || addrs.some(a => isPrivateAddress(a.address))) return null;
  return { address: addrs[0].address, family: addrs[0].family };
}

/** DNS lookup that refuses a private answer and pins the connection to the address it just checked. */
export function pinnedLookup(hostname: string, options: unknown, cb: (err: NodeJS.ErrnoException | null, address: string | { address: string; family: number }[], family?: number) => void) {
  const all = typeof options === 'object' && options && 'all' in (options as object) ? !!(options as { all?: boolean }).all : false;
  lookup(hostname, { all: true, verbatim: true }).then(addrs => {
    const chosen = choosePublicAddress(addrs);
    if (!chosen) {
      cb(Object.assign(new Error('blocked'), { code: 'EBLOCKED' }), '', 0);
      return;
    }
    if (all) cb(null, [{ address: chosen.address, family: chosen.family }] as any);
    else cb(null, chosen.address, chosen.family);
  }).catch(err => cb(err, '', 0));
}

const MAX_REDIRECTS = 3;

/** Next hop of a redirect. Refuses non-https, credentials, odd ports and literal private hosts. DNS is checked when that hop is requested. */
export function resolveRedirect(from: URL, location: string): URL | null {
  let next: URL;
  try { next = new URL(location, from); } catch { return null; }
  if (next.protocol !== 'https:') return null;
  if (next.username || next.password || (next.port && next.port !== '443')) return null;
  if (blockedHost(next.hostname)) return null;
  return next;
}

function gatePublicUrl(url: URL): string | null {
  if (url.protocol !== 'https:') return 'Только https-ссылки';
  if (url.username || url.password || (url.port && url.port !== '443')) return 'Адрес недоступен';
  if (blockedHost(url.hostname)) return 'Адрес недоступен';
  return null;
}

export type FetchImage = { ok: true; bytes: Uint8Array } | { ok: false; status: number; error: string };

type Hop = { kind: 'redirect'; location: string } | { kind: 'done'; result: FetchImage };

/** One HTTPS request. Redirects are not followed here; the caller re-checks the next URL (and its DNS) before connecting. */
function requestOnce(url: URL, maxBytes: number, timeoutMs: number): Promise<Hop> {
  return new Promise(resolve => {
    let settled = false;
    const finish = (v: Hop) => { if (!settled) { settled = true; resolve(v); } };
    const req = https.request(url, {
      method: 'GET',
      timeout: timeoutMs,
      headers: { 'user-agent': 'quanty-hub', accept: 'image/*' },
      lookup: pinnedLookup,
    }, res => {
      const code = res.statusCode || 0;
      if (code >= 300 && code < 400) {
        const location = String(res.headers.location || '');
        res.resume();
        finish({ kind: 'redirect', location });
        return;
      }
      if (code !== 200) { res.resume(); finish({ kind: 'done', result: { ok: false, status: 400, error: 'Не удалось скачать картинку по ссылке' } }); return; }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) {
          res.destroy();
          req.destroy();
          finish({ kind: 'done', result: { ok: false, status: 413, error: 'Файл больше 10 МБ' } });
        } else chunks.push(c);
      });
      res.on('end', () => { if (size <= maxBytes) finish({ kind: 'done', result: { ok: true, bytes: new Uint8Array(Buffer.concat(chunks)) } }); });
      res.on('error', () => finish({ kind: 'done', result: { ok: false, status: 400, error: 'Не удалось скачать картинку по ссылке' } }));
    });
    req.on('timeout', () => { req.destroy(); finish({ kind: 'done', result: { ok: false, status: 400, error: 'Не удалось скачать картинку по ссылке' } }); });
    req.on('error', (e: NodeJS.ErrnoException) => {
      finish({ kind: 'done', result: { ok: false, status: 400, error: e?.code === 'EBLOCKED' ? 'Адрес недоступен' : 'Не удалось скачать картинку по ссылке' } });
    });
    req.end();
  });
}

/** HTTPS GET pinned to a resolved public address. Each redirect is checked again, including DNS, before the next connection. Body is capped. */
export async function fetchPublicHttps(url: URL, maxBytes: number, timeoutMs = netTimeoutMs()): Promise<FetchImage> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const gate = gatePublicUrl(current);
    if (gate) return { ok: false, status: 400, error: gate };
    const res = await requestOnce(current, maxBytes, timeoutMs);
    if (res.kind === 'done') return res.result;
    if (hop === MAX_REDIRECTS) return { ok: false, status: 400, error: 'Адрес недоступен' };
    const next = resolveRedirect(current, res.location);
    if (!next) return { ok: false, status: 400, error: 'Адрес недоступен' };
    current = next;
  }
  return { ok: false, status: 400, error: 'Адрес недоступен' };
}

export async function readLimited(stream: AsyncIterable<Uint8Array>, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of stream) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
    size += b.length;
    if (size > limit) {
      const err: any = new Error('too large');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}

/**
 * Client IP for rate limiting. Railway's edge sets X-Real-IP to the connecting client and
 * overwrites any value the client sent; the last X-Forwarded-For hop is Railway's own proxy,
 * so XFF is not used. Without a valid X-Real-IP (local runs) the socket peer is used.
 */
export function clientIp(headers: IncomingHttpHeaders, peer: string | undefined): string {
  const raw = headers['x-real-ip'];
  const v = (Array.isArray(raw) ? raw[0] : raw || '').trim().replace(/^\[|\]$/g, '');
  if (v && isIP(v)) return v;
  return peer || 'unknown';
}

export function secretEquals(given: string, expected: string | undefined | null): boolean {
  if (!given || !expected) return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

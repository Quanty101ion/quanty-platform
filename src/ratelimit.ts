/**
 * In-memory anti-spam. Fixed windows, no timers: expired buckets are overwritten on the next hit.
 * Bot commands: burst, per user / per chat each minute, duplicate drop, cooldown on the "too fast" notice.
 * HTTP: separate burst and per-IP / per verified user. All knobs are RATE_LIMIT_*.
 * The owner (OWNER_TELEGRAM_ID / OWNER_DISCORD_ID) is never counted.
 */
import { readEnvInt } from './net.ts';
import { isDiscordOwner, isTelegramOwner } from './auth.ts';
import { onShutdown } from './shutdown.ts';

type Bucket = { start: number; count: number; windowMs: number };
const buckets = new Map<string, Bucket>();
const dups = new Map<string, number>();
const notices = new Map<string, number>();
const updates = new Map<string, number>();

export type LimitDecision = { ok: true } | { ok: false; notify: boolean; retryAfterSec: number };

function cfg() {
  return {
    burstMax: readEnvInt('RATE_LIMIT_BURST_MAX', 8, 1, 10_000),
    burstWindowMs: readEnvInt('RATE_LIMIT_BURST_WINDOW_MS', 10_000, 100, 3_600_000),
    userPerMin: readEnvInt('RATE_LIMIT_USER_PER_MIN', 30, 1, 100_000),
    chatPerMin: readEnvInt('RATE_LIMIT_CHAT_PER_MIN', 300, 1, 100_000),
    ipPerMin: readEnvInt('RATE_LIMIT_IP_PER_MIN', 180, 1, 100_000),
    httpUserPerMin: readEnvInt('RATE_LIMIT_HTTP_USER_PER_MIN', 120, 1, 100_000),
    httpBurst: readEnvInt('RATE_LIMIT_HTTP_BURST_MAX', 40, 1, 10_000),
    dupWindowMs: readEnvInt('RATE_LIMIT_DUP_WINDOW_MS', 3000, 0, 3_600_000),
    noticeCooldownMs: readEnvInt('RATE_LIMIT_NOTICE_COOLDOWN_MS', 20_000, 0, 3_600_000),
    updateTtlMs: readEnvInt('RATE_LIMIT_UPDATE_TTL_MS', 600_000, 1_000, 86_400_000),
  };
}

function prune(map: Map<string, number>, now: number) {
  if (map.size < 4000) return;
  for (const [k, until] of map) if (until <= now) map.delete(k);
}

export function hit(key: string, max: number, windowMs: number, now = Date.now()): { ok: boolean; retryAfterSec: number } {
  if (buckets.size > 8000) sweepExpired(now);
  let b = buckets.get(key);
  if (!b || now - b.start >= windowMs) {
    b = { start: now, count: 0, windowMs };
    buckets.set(key, b);
  }
  b.count++;
  if (b.count > max) return { ok: false, retryAfterSec: Math.max(1, Math.ceil((b.start + windowMs - now) / 1000)) };
  return { ok: true, retryAfterSec: 0 };
}

/** Drop expired buckets and TTL maps. Runs on a timer so idle keys do not stay forever. */
export function sweepExpired(now = Date.now()) {
  for (const [k, b] of buckets) if (now - b.start >= (b.windowMs || 60_000)) buckets.delete(k);
  for (const [k, until] of dups) if (until <= now) dups.delete(k);
  for (const [k, until] of notices) if (until <= now) notices.delete(k);
  for (const [k, until] of updates) if (until <= now) updates.delete(k);
}

export function limitMapSizes() {
  return { buckets: buckets.size, dups: dups.size, notices: notices.size, updates: updates.size };
}

const SWEEP_MS = 60_000;
let sweepTimer: ReturnType<typeof setInterval> | null = null;

export function startLimitSweep(everyMs = SWEEP_MS) {
  if (sweepTimer) return;
  const t = setInterval(() => { try { sweepExpired(); } catch { /* map mutation during shutdown */ } }, everyMs);
  t.unref?.();
  sweepTimer = t;
}

export function stopLimitSweep() {
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = null;
}

startLimitSweep();
onShutdown(stopLimitSweep, 'ratelimit');

function isDup(key: string, windowMs: number, now: number): boolean {
  prune(dups, now);
  const until = dups.get(key) || 0;
  if (windowMs > 0 && now < until) return true;
  if (windowMs > 0) dups.set(key, now + windowMs);
  return false;
}

function noticeDue(key: string, cooldownMs: number, now: number): boolean {
  prune(notices, now);
  const until = notices.get(key) || 0;
  if (cooldownMs > 0 && now < until) return false;
  if (cooldownMs > 0) notices.set(key, now + cooldownMs);
  return true;
}

/** Telegram update_id (or any idempotency key). True when this id was already seen and should be ignored. */
export function duplicateUpdate(id: unknown, now = Date.now()): boolean {
  if (id == null || id === '') return false;
  const key = String(id);
  if (!key || key.length > 96) return false;
  prune(updates, now);
  const until = updates.get(key) || 0;
  if (now < until) return true;
  updates.set(key, now + cfg().updateTtlMs);
  return false;
}

/** Owner ids from env; platform is 'tg' or 'dc', userKey is 'tg:<id>' / 'dc:<id>'. */
export function isOwnerSubject(platform: string, userId: string | number): boolean {
  if (platform === 'tg') return isTelegramOwner(userId);
  if (platform === 'dc') return isDiscordOwner(userId);
  return false;
}
function isOwnerKey(userKey: string | null): boolean {
  if (!userKey) return false;
  const i = userKey.indexOf(':');
  return i > 0 && isOwnerSubject(userKey.slice(0, i), userKey.slice(i + 1));
}

export function checkHttp(ip: string, userKey: string | null, now = Date.now()): LimitDecision {
  // Verified owner (initData HMAC already checked by the caller): not counted at all, also not against the IP.
  if (isOwnerKey(userKey)) return { ok: true };
  const c = cfg();
  const checks = [
    hit(`http:burst:ip:${ip}`, c.httpBurst, c.burstWindowMs, now),
    hit(`http:min:ip:${ip}`, c.ipPerMin, 60_000, now),
  ];
  if (userKey) {
    checks.push(hit(`http:burst:user:${userKey}`, c.httpBurst, c.burstWindowMs, now));
    checks.push(hit(`http:min:user:${userKey}`, c.httpUserPerMin, 60_000, now));
  }
  const failed = checks.find(x => !x.ok);
  if (!failed) return { ok: true };
  return { ok: false, notify: false, retryAfterSec: failed.retryAfterSec };
}

export function checkBot(platform: string, userId: string, chatId: string, fingerprint: string, now = Date.now()): LimitDecision {
  const c = cfg();
  const fp = fingerprint.slice(0, 200);
  // Duplicate drop still applies to the owner (a double tap must not run a command twice); counters do not.
  if (fp && isDup(`${platform}:${userId}:${chatId}:${fp}`, c.dupWindowMs, now)) return { ok: false, notify: false, retryAfterSec: 1 };
  if (isOwnerSubject(platform, userId)) return { ok: true };
  const user = `${platform}:${userId}`;
  const checks = [
    hit(`bot:burst:${user}`, c.burstMax, c.burstWindowMs, now),
    hit(`bot:user:${user}`, c.userPerMin, 60_000, now),
    hit(`bot:chat:${platform}:${chatId}`, c.chatPerMin, 60_000, now),
  ];
  const failed = checks.find(x => !x.ok);
  if (!failed) return { ok: true };
  return { ok: false, notify: noticeDue(`bot:${user}`, c.noticeCooldownMs, now), retryAfterSec: failed.retryAfterSec };
}

export function resetLimits() {
  buckets.clear(); dups.clear(); notices.clear(); updates.clear();
}

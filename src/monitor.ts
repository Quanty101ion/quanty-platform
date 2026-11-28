/**
 * Process metrics and owner alerts.
 * Alerts go to OWNER_TELEGRAM_ID when TELEGRAM_BOT_TOKEN is set, unless MONITOR_ALERTS=0.
 * The same source+message is quiet for MONITOR_ALERT_COOLDOWN_SEC (default 15 min),
 * and at most MONITOR_ALERT_MAX_PER_HOUR messages are sent. The book is stored in kv
 * so a crash loop does not page the owner on every restart.
 */
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { db } from './db.ts';
import { ownerTelegramId } from './auth.ts';
import { tg, TOKEN } from './tgapi.ts';
import { backupConfig, listBackupFiles, newestBackupMs, planBackup, stampIso, stampToMs } from './backup.ts';

const bootedAt = Date.now();
const HB = 'monitor.heartbeat';
const CLEAN = 'monitor.clean_exit';
const ALERTS = 'monitor.alerts';

const OFF = new Set(['0', 'false', 'no', 'off']);

db.exec(`
CREATE TABLE IF NOT EXISTS monitor_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  source TEXT NOT NULL,
  message TEXT NOT NULL
);`);

function kvGet(k: string): string | null {
  const r = db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as { v: string } | undefined;
  return r?.v ?? null;
}
function kvSet(k: string, v: string) {
  db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v);
}

export type AlertPolicy = { cooldownMs: number; windowMs: number; maxPerWindow: number };
export type AlertBook = { byKey: Record<string, number>; sentAt: number[] };
export type AlertDecision = { ok: true } | { ok: false; reason: 'cooldown' | 'rate' };

function positiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw == null || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) return fallback;
  return n;
}

export function alertPolicy(env: NodeJS.ProcessEnv = process.env): AlertPolicy {
  return {
    cooldownMs: positiveInt(env.MONITOR_ALERT_COOLDOWN_SEC, 900, 1, 86_400) * 1000,
    windowMs: 3_600_000,
    maxPerWindow: positiveInt(env.MONITOR_ALERT_MAX_PER_HOUR, 5, 1, 100),
  };
}

export function alertsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (OFF.has((env.MONITOR_ALERTS ?? '').trim().toLowerCase())) return false;
  return !!(env.TELEGRAM_BOT_TOKEN && env.OWNER_TELEGRAM_ID);
}

/** Mutates `book`. A repeated key inside the cooldown, or too many sends in the window, is refused. */
export function admitAlert(book: AlertBook, key: string, now: number, policy: AlertPolicy): AlertDecision {
  book.sentAt = book.sentAt.filter(t => now - t < policy.windowMs);
  const last = book.byKey[key];
  if (last != null && now - last < policy.cooldownMs) return { ok: false, reason: 'cooldown' };
  if (book.sentAt.length >= policy.maxPerWindow) return { ok: false, reason: 'rate' };
  book.byKey[key] = now;
  book.sentAt.push(now);
  const keepFor = Math.max(policy.windowMs, policy.cooldownMs);
  for (const k of Object.keys(book.byKey)) {
    if (now - book.byKey[k] >= keepFor) delete book.byKey[k];
  }
  return { ok: true };
}

export function evaluateBoot(prevHeartbeat: string | null, cleanExit: string | null): string | null {
  if (!prevHeartbeat) return null;
  if (cleanExit === '1') return null;
  return `Бот перезапустился без чистого завершения (последний heartbeat ${prevHeartbeat})`;
}

export function noteBoot(): string | null {
  const msg = evaluateBoot(kvGet(HB), kvGet(CLEAN));
  kvSet(CLEAN, '0');
  kvSet(HB, new Date().toISOString());
  return msg;
}
export function markCleanExit() { kvSet(CLEAN, '1'); }

let stopping = false;
export function markShuttingDown() { stopping = true; }
export function isShuttingDown() { return stopping; }

export type DiscordState = 'unknown' | 'disabled' | 'starting' | 'ready' | 'error' | 'disconnected';
let discordState: DiscordState = 'unknown';
let discordError: string | null = null;
export function setDiscordStatus(state: DiscordState, error?: string) {
  discordState = state;
  if (state === 'ready' || state === 'disabled') discordError = null;
  else if (error) discordError = error.slice(0, 300);
}

let lastTgAt: number | null = null;
let lastTgError: string | null = null;
export function noteTelegramActivity() { lastTgAt = Date.now(); lastTgError = null; }

function esc(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
export function alertText(source: string, message: string) {
  return `⚠️ <b>Quanty</b>\n<code>${esc(source)}</code>\n${esc(message)}`;
}

function loadBook(): AlertBook {
  const raw = kvGet(ALERTS);
  if (!raw) return { byKey: {}, sentAt: [] };
  try {
    const p = JSON.parse(raw);
    return { byKey: p.byKey && typeof p.byKey === 'object' ? p.byKey : {}, sentAt: Array.isArray(p.sentAt) ? p.sentAt.filter((n: unknown) => typeof n === 'number') : [] };
  } catch { return { byKey: {}, sentAt: [] }; }
}
function saveBook(book: AlertBook) {
  kvSet(ALERTS, JSON.stringify({ byKey: book.byKey, sentAt: book.sentAt.slice(-100) }));
}

function recordEvent(source: string, message: string) {
  db.prepare('INSERT INTO monitor_events (ts, source, message) VALUES (?, ?, ?)').run(Date.now(), source.slice(0, 40), message.slice(0, 300));
  db.prepare('DELETE FROM monitor_events WHERE id NOT IN (SELECT id FROM monitor_events ORDER BY id DESC LIMIT 200)').run();
}

type AlertSender = (text: string) => Promise<{ ok: boolean; description?: string }>;
async function defaultAlertSender(text: string) {
  const owner = ownerTelegramId();
  if (!TOKEN || !owner) return { ok: false, description: 'unconfigured' };
  const r = await tg('sendMessage', {
    chat_id: owner, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true },
  });
  return { ok: !!r.ok, description: r.description as string | undefined };
}
let alertSender: AlertSender = defaultAlertSender;
export function _setAlertSender(f: AlertSender | null) { alertSender = f || defaultAlertSender; }

export async function reportError(source: string, message: string, opts: { alert?: boolean } = {}) {
  const text = String(message || 'error').replace(/\s+/g, ' ').slice(0, 300);
  recordEvent(source, text);
  if (source === 'telegram') lastTgError = text;
  if (opts.alert === false) return { sent: false as const, reason: 'recorded' as const };
  console.error(`[monitor] ${source}: ${text}`);
  if (!alertsEnabled()) return { sent: false as const, reason: 'disabled' as const };
  const now = Date.now();
  const book = loadBook();
  const decision = admitAlert(book, `${source}:${text}`, now, alertPolicy());
  saveBook(book);
  if (!decision.ok) {
    console.log(`[monitor] alert suppressed (${decision.reason}) ${source}`);
    return { sent: false as const, reason: decision.reason };
  }
  try {
    const r = await alertSender(alertText(source, text));
    if (!r.ok) return { sent: false as const, reason: 'send_failed' as const };
    return { sent: true as const, reason: 'sent' as const };
  } catch (e: any) {
    console.error('[monitor] alert send failed', e?.message || e);
    return { sent: false as const, reason: 'send_failed' as const };
  }
}

export function databaseBytes(dir = process.env.DATA_DIR || './data'): number {
  let n = 0;
  for (const name of ['quanty.db', 'quanty.db-wal', 'quanty.db-shm']) {
    try { n += statSync(join(dir, name)).size; } catch { /* not created yet */ }
  }
  return n;
}

function scalar(sql: string, ...args: (string | number)[]): number {
  try { return Number((db.prepare(sql).get(...args) as { c?: number } | undefined)?.c ?? 0); }
  catch { return 0; }
}

export function metrics() {
  const since = Date.now() - 86_400_000;
  const cfg = backupConfig();
  const files = listBackupFiles(cfg.dir);
  const lastMs = newestBackupMs(cfg.dir);
  const plan = planBackup(Date.now(), cfg.hour, cfg.minute, lastMs);
  const book = loadBook();
  const policy = alertPolicy();
  const recent = (() => {
    try {
      return (db.prepare('SELECT ts, source, message FROM monitor_events ORDER BY id DESC LIMIT 20').all() as { ts: number; source: string; message: string }[])
        .map(r => ({ at: new Date(r.ts).toISOString(), source: r.source, message: r.message }));
    } catch { return []; }
  })();
  const token = process.env.TELEGRAM_BOT_TOKEN || '';
  const botId = process.env.TELEGRAM_BOT_ID || '';
  const discordConfigured = !!process.env.DISCORD_BOT_TOKEN;
  return {
    uptimeSec: Math.max(0, Math.round((Date.now() - bootedAt) / 1000)),
    startedAt: new Date(bootedAt).toISOString(),
    db: { bytes: databaseBytes() },
    publish: {
      failedScheduled: scalar(`SELECT COUNT(*) c FROM scheduled_posts WHERE status = 'failed'`),
      discordFailed24h: scalar(`SELECT COUNT(*) c FROM published_arts WHERE discord = 'failed' AND ts > ?`, since),
      events24h: scalar(`SELECT COUNT(*) c FROM monitor_events WHERE ts > ?`, since),
      recent,
    },
    telegram: {
      mode: token ? 'full' : botId ? 'webhook-reply' : 'off',
      lastUpdateAt: lastTgAt ? new Date(lastTgAt).toISOString() : null,
      lastError: lastTgError,
    },
    discord: {
      configured: discordConfigured,
      state: !discordConfigured ? 'disabled' : discordState === 'unknown' ? 'starting' : discordState,
      lastError: discordError,
    },
    backup: {
      enabled: cfg.enabled,
      keep: cfg.keep,
      schedule: `${String(cfg.hour).padStart(2, '0')}:${String(cfg.minute).padStart(2, '0')} Asia/Yekaterinburg`,
      sendTelegram: cfg.sendTelegram,
      directory: cfg.dir,
      last: files[0] ? { name: files[0].name, bytes: files[0].bytes, createdAt: stampIso(stampToMs(files[0].name) ?? files[0].mtimeMs) } : null,
      nextAt: stampIso(plan.run ? Date.now() : Date.now() + plan.waitMs),
    },
    alerts: {
      enabled: alertsEnabled(),
      cooldownSec: Math.round(policy.cooldownMs / 1000),
      maxPerHour: policy.maxPerWindow,
      sentInWindow: book.sentAt.filter(t => Date.now() - t < policy.windowMs).length,
    },
  };
}

let guards = false;
export function installProcessGuards() {
  if (guards) return;
  guards = true;
  const stop = () => {
    markShuttingDown();
    try { markCleanExit(); } catch { /* db already closed */ }
    process.exit(0);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  process.on('uncaughtException', (err) => {
    console.error('[monitor] uncaughtException', err);
    Promise.race([
      reportError('process', `падение: ${err?.message || err}`),
      new Promise(r => setTimeout(r, 2500)),
    ]).finally(() => process.exit(1));
  });
  process.on('unhandledRejection', (err: any) => {
    console.error('[monitor] unhandledRejection', err);
    reportError('process', `unhandledRejection: ${err?.message || err}`).catch(() => {});
  });
}

let monitorStarted = false;
export function startMonitor() {
  if (monitorStarted) return;
  monitorStarted = true;
  const msg = noteBoot();
  if (msg) reportError('process', msg).catch(() => {});
  const beat = setInterval(() => { try { kvSet(HB, new Date().toISOString()); } catch { /* ignore */ } }, 60_000);
  beat.unref?.();
  installProcessGuards();
}

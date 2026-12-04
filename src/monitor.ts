/**
 * Process metrics and owner alerts.
 * Alerts go to OWNER_TELEGRAM_ID when TELEGRAM_BOT_TOKEN is set, unless MONITOR_ALERTS=0.
 * The same source+message is quiet for MONITOR_ALERT_COOLDOWN_SEC (default 15 min),
 * and at most MONITOR_ALERT_MAX_PER_HOUR messages are sent. The book is stored in kv
 * so a crash loop does not page the owner on every restart.
 */
import { offboxConfigAlert, offboxMissing, drillTick, lastDrill } from './reliability.ts';
import { perfAlert, perfStats, cacheSize } from './perf.ts';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { db, restoredOnBoot } from './db.ts';
import { ownerTelegramId } from './auth.ts';
import { tg, TOKEN, tgStats } from './tgapi.ts';
import { errText, logError, redact } from './net.ts';
import { onShutdown, shutdownStarted } from './shutdown.ts';
import { backupConfig, lastOffboxOkMs, listBackupFiles, newestBackupMs, planBackup, stampIso, stampToMs } from './backup.ts';
import { s3BackupConfig } from './s3.ts';
import { mirrorToAdminChat, adminChatId, mirrorEnabled } from './community-chats.ts';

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
  // After RESTORE_ON_BOOT the kv rows come from the snapshot, which was taken from a running process.
  const msg = restoredFrom ? null : evaluateBoot(kvGet(HB), kvGet(CLEAN));
  kvSet(CLEAN, '0');
  kvSet(HB, new Date().toISOString());
  return msg;
}
export function markCleanExit() { kvSet(CLEAN, '1'); }

/** Set by db.ts when RESTORE_ON_BOOT swapped the database in: the restored kv carries the old clean_exit/heartbeat. */
let restoredFrom: string | null = null;
export function noteRestoredOnBoot(from: string) { restoredFrom = from; }

let stopping = false;
export function markShuttingDown() { stopping = true; }
export function isShuttingDown() { return stopping || shutdownStarted(); }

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

/**
 * Cooldown key for a message: the same failure with a different path, file name, timestamp or
 * counter is the same alert (a backup retry names a new .tmp file every time).
 */
export function alertKey(source: string, message: string): string {
  const norm = message
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?/g, '<time>')
    .replace(/(?:[A-Za-z]:)?(?:\/|\\)[^\s'"`,;)]+/g, '<path>')
    .replace(/\bquanty-[\w.-]+/g, '<file>')
    .replace(/\d{3,}/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return `${source}:${norm}`;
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
  if (r.ok) void mirrorToAdminChat(text);
  return { ok: !!r.ok, description: r.description as string | undefined };
}
let alertSender: AlertSender = defaultAlertSender;
type AdminSender = (html: string) => Promise<unknown>;
const defaultAdminSender: AdminSender = async (html) => {
  const chat = adminChatId();
  if (!TOKEN || !chat || mirrorEnabled()) return; // mirrored already
  await tg('sendMessage', { chat_id: chat, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
};
let adminChatAlert: AdminSender = defaultAdminSender;
export function _setAdminChatAlert(f: AdminSender | null) { adminChatAlert = f || defaultAdminSender; }
export function _setAlertSender(f: AlertSender | null) { alertSender = f || defaultAlertSender; }

export async function reportError(source: string, message: string, opts: { alert?: boolean } = {}) {
  const text = redact(String(message || 'error')).replace(/\s+/g, ' ').slice(0, 300);
  recordEvent(source, text);
  if (source === 'telegram') lastTgError = text;
  if (opts.alert === false) return { sent: false as const, reason: 'recorded' as const };
  console.error(`[monitor] ${source}: ${text}`);
  if (!alertsEnabled()) return { sent: false as const, reason: 'disabled' as const };
  const now = Date.now();
  const book = loadBook();
  const decision = admitAlert(book, alertKey(source, text), now, alertPolicy());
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

/**
 * Owner notice that is not an error (start, recovery): same anti-spam book and sender as alerts,
 * but not recorded in monitor_events, so it never counts towards the error-burst watcher.
 */
export async function notifyOwner(source: string, message: string, key = message): Promise<boolean> {
  const text = redact(String(message || '')).slice(0, 900);
  console.log(`[monitor] ${source}: ${text.replace(/\s+/g, ' ').slice(0, 200)}`);
  if (!alertsEnabled()) return false;
  const book = loadBook();
  const decision = admitAlert(book, `${source}:${key}`, Date.now(), alertPolicy());
  saveBook(book);
  if (!decision.ok) return false;
  try { return !!(await alertSender(`ℹ️ <b>Quanty</b>\n<code>${esc(source)}</code>\n${esc(text)}`)).ok; }
  catch { return false; }
}

// ---------- watchers: memory, Discord outage, error bursts, Telegram delivery failures ----------
export type WatchConfig = { memoryMb: number; discordDownMs: number; errorBurst: number; tgFailBurst: number; startupNotice: boolean; backupStaleMs: number };
export function watchConfig(env: NodeJS.ProcessEnv = process.env): WatchConfig {
  return {
    memoryMb: positiveInt(env.MONITOR_MEMORY_MB, 450, 50, 65_536),
    discordDownMs: positiveInt(env.MONITOR_DISCORD_DOWN_SEC, 300, 30, 86_400) * 1000,
    errorBurst: positiveInt(env.MONITOR_ERROR_BURST, 10, 2, 10_000),
    tgFailBurst: positiveInt(env.MONITOR_TG_FAIL_BURST, 5, 1, 10_000),
    startupNotice: !OFF.has((env.MONITOR_STARTUP_NOTICE ?? '').trim().toLowerCase()),
    // 0 turns the stale-backup watcher off. Default 30 h: one missed daily S3 upload plus slack.
    backupStaleMs: (env.MONITOR_BACKUP_STALE_HOURS?.trim() === '0' ? 0 : positiveInt(env.MONITOR_BACKUP_STALE_HOURS, 30, 2, 24 * 30)) * 3_600_000,
  };
}
export type WatchInput = {
  now: number; rssMb: number; discordConfigured: boolean; discordState: DiscordState; discordBadSince: number | null;
  errors10m: number; topSource: string | null; tgFailed10m: number; discordAlerted: boolean;
  /** Off-box backup is configured and enabled; the last successful upload (or null) and process start. */
  offbox?: { expected: boolean; lastOkMs: number | null; bootedAt: number };
};
export type WatchAction = { kind: 'alert' | 'notice'; source: string; message: string };
/** Pure decision for one watcher tick (unit-tested). Alerts still go through the cooldown book. */
export function evaluateWatch(i: WatchInput, c: WatchConfig): { actions: WatchAction[]; discordAlerted: boolean } {
  const actions: WatchAction[] = [];
  if (i.rssMb > c.memoryMb) actions.push({ kind: 'alert', source: 'memory', message: `Высокая память: RSS ${Math.round(i.rssMb)} МБ (порог ${c.memoryMb} МБ)` });
  let discordAlerted = i.discordAlerted;
  const bad = i.discordConfigured && i.discordState !== 'ready' && i.discordState !== 'disabled';
  if (bad && i.discordBadSince != null && i.now - i.discordBadSince >= c.discordDownMs && !discordAlerted) {
    actions.push({ kind: 'alert', source: 'discord', message: `Discord-бот не на связи уже ${Math.round((i.now - i.discordBadSince) / 60_000)} мин (состояние: ${i.discordState})` });
    discordAlerted = true;
  }
  if (!bad && discordAlerted) { actions.push({ kind: 'notice', source: 'discord', message: 'Discord-бот снова на связи ✅' }); discordAlerted = false; }
  if (i.errors10m >= c.errorBurst) actions.push({ kind: 'alert', source: 'errors', message: `Повторяющиеся ошибки: ${i.errors10m} за 10 мин${i.topSource ? `, чаще всего ${i.topSource}` : ''}` });
  if (i.tgFailed10m >= c.tgFailBurst) actions.push({ kind: 'alert', source: 'telegram-send', message: `Не доставлено ${i.tgFailed10m} запросов в Telegram за 10 мин` });
  if (c.backupStaleMs > 0 && i.offbox?.expected) {
    // Without any recorded upload, count from process start so a fresh deploy does not alert at once.
    const since = i.offbox.lastOkMs ?? i.offbox.bootedAt;
    const age = i.now - since;
    if (age >= c.backupStaleMs) actions.push({ kind: 'alert', source: 'backup', message: `Нет успешного бэкапа в S3 уже ${Math.round(age / 3_600_000)} ч (порог ${Math.round(c.backupStaleMs / 3_600_000)} ч). Проверь ключи бакета и планировщик / No successful S3 backup for ${Math.round(age / 3_600_000)} h` });
  }
  return { actions, discordAlerted };
}

let discordBadSince: number | null = null;
let discordAlerted = false;
let watchTimer: ReturnType<typeof setInterval> | null = null;
export async function watchTick(now = Date.now()) {
  const cfg = watchConfig();
  const discordConfigured = !!process.env.DISCORD_BOT_TOKEN;
  const state = !discordConfigured ? 'disabled' : discordState;
  if (state === 'ready' || state === 'disabled') discordBadSince = null;
  else if (discordBadSince == null) discordBadSince = now;
  const since = now - 10 * 60_000;
  let errors10m = 0, topSource: string | null = null;
  try {
    const rows = db.prepare(`SELECT source, COUNT(*) c FROM monitor_events WHERE ts > ? AND source NOT IN ('errors', 'memory', 'telegram-send') GROUP BY source ORDER BY c DESC`).all(since) as { source: string; c: number }[];
    for (const r of rows) errors10m += Number(r.c);
    topSource = rows[0]?.source ?? null;
  } catch { /* db closed */ }
  const r = evaluateWatch({
    now, rssMb: process.memoryUsage().rss / 1_048_576, discordConfigured, discordState: state as DiscordState, discordBadSince,
    errors10m, topSource, tgFailed10m: tgStats().failedLast10m, discordAlerted,
    offbox: { expected: backupConfig().enabled && !!s3BackupConfig(), lastOkMs: lastOffboxOkMs(), bootedAt },
  }, cfg);
  discordAlerted = r.discordAlerted;
  const extra: WatchAction[] = [];
  try { const t = offboxConfigAlert(now); if (t) extra.push({ kind: 'alert', source: 'backup-config', message: t }); } catch { /* ignore */ }
  try { const t = drillTick(now); if (t) extra.push({ kind: 'alert', source: 'backup-drill', message: t }); } catch { /* ignore */ }
  try { const t = perfAlert(now); if (t) extra.push({ kind: 'alert', source: 'perf', message: t }); } catch { /* ignore */ }
  for (const a of [...r.actions, ...extra]) {
    if (a.kind === 'notice') await notifyOwner(a.source, a.message).catch(() => {});
    else {
      const sent = await reportError(a.source, a.message).catch(() => null);
      // backup problems also go to the admins chat (the owner copy is mirrored only with ADMIN_CHAT_MIRROR=1)
      if (a.source.startsWith('backup') && sent && sent.reason !== 'cooldown' && sent.reason !== 'rate') await adminChatAlert(alertText(a.source, redact(a.message))).catch(() => {});
    }
  }
  return [...r.actions, ...extra];
}
export function startWatchers(everyMs = 60_000) {
  if (watchTimer) return;
  watchTimer = setInterval(() => { if (!isShuttingDown()) watchTick().catch(() => {}); }, everyMs);
  watchTimer.unref?.();
}
export function stopWatchers() { if (watchTimer) clearInterval(watchTimer); watchTimer = null; }

/** Start notice: deploy (new commit) or restart (same commit; says when it was not clean). */
export function startupNotice(unclean: string | null, env: NodeJS.ProcessEnv = process.env): { message: string; key: string } {
  const commit = String(env.RAILWAY_GIT_COMMIT_SHA || env.DEPLOY_REV || '').slice(0, 7);
  const deployment = String(env.RAILWAY_DEPLOYMENT_ID || '').slice(0, 8);
  const prev = kvGet('monitor.last_commit');
  kvSet('monitor.last_commit', commit);
  const kind = commit && prev !== commit ? 'деплой' : 'рестарт';
  const lines = [`🚀 Quanty Hub запущен (${kind})`, commit ? `коммит ${commit}` : '', deployment ? `деплой ${deployment}` : '', unclean ? `⚠️ ${unclean}` : ''].filter(Boolean);
  return { message: lines.join('\n'), key: `${kind}:${commit}:${deployment}:${unclean ? 'unclean' : 'clean'}` };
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
      delivery: tgStats(),
    },
    memory: { rssMb: Math.round(process.memoryUsage().rss / 1_048_576), limitMb: watchConfig().memoryMb },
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
      offboxLastOkAt: lastOffboxOkMs() ? new Date(lastOffboxOkMs()!).toISOString() : null,
      offboxConfigured: offboxMissing().length === 0,
      offboxMissing: offboxMissing(),
      restoreDrill: lastDrill(),
      directory: cfg.dir,
      last: files[0] ? { name: files[0].name, bytes: files[0].bytes, createdAt: stampIso(stampToMs(files[0].name) ?? files[0].mtimeMs) } : null,
      nextAt: stampIso(plan.run ? Date.now() : Date.now() + plan.waitMs),
    },
    perf: { ...perfStats(), cacheEntries: cacheSize() },
    alerts: {
      enabled: alertsEnabled(),
      cooldownSec: Math.round(policy.cooldownMs / 1000),
      maxPerHour: policy.maxPerWindow,
      sentInWindow: book.sentAt.filter(t => Date.now() - t < policy.windowMs).length,
    },
  };
}

/**
 * Fatal path (uncaughtException / unhandledRejection). The server registers its drain here
 * (gracefulShutdown with exit:false), so onShutdown hooks still run; the process then exits 1,
 * so Railway's ON_FAILURE policy restarts it. clean_exit stays 0: the next boot reports it.
 */
type FatalDrain = () => Promise<unknown>;
let fatalDrain: FatalDrain | null = null;
export function setFatalDrain(fn: FatalDrain | null) { fatalDrain = fn; }
let crashing = false;
export function isCrashing() { return crashing; }
const FATAL_REPORT_MS = 2_500;
const FATAL_DRAIN_MS = 5_000;
const within = (p: Promise<unknown>, ms: number) => Promise.race([p.catch(() => {}), new Promise(r => setTimeout(r, ms).unref?.())]);

export async function handleFatal(kind: string, err: unknown, exit: (code: number) => void = code => process.exit(code)) {
  if (crashing) return;
  crashing = true;
  logError('monitor', `${kind}: ${err instanceof Error ? (err.stack || err.message) : String(err)}`);
  await within(reportError('process', `${kind === 'uncaughtException' ? 'падение' : kind}: ${errText(err)}`), FATAL_REPORT_MS);
  if (fatalDrain) await within(Promise.resolve().then(() => fatalDrain!()), FATAL_DRAIN_MS);
  exit(1);
}

let guards = false;
/**
 * SIGTERM/SIGINT are not handled here: server.ts installSignalHandlers() drains and runs the
 * onShutdown hooks (stopMonitor marks the clean exit there). This only turns a crash into
 * report → drain → exit 1. An unhandled rejection is treated as a crash, like Node's default.
 */
export function installProcessGuards() {
  if (guards) return;
  guards = true;
  process.on('uncaughtException', err => { void handleFatal('uncaughtException', err); });
  process.on('unhandledRejection', err => { void handleFatal('unhandledRejection', err); });
}

let beat: ReturnType<typeof setInterval> | null = null;
export function startBeat() {
  if (beat) return;
  beat = setInterval(() => { try { kvSet(HB, new Date().toISOString()); } catch { /* db closed */ } }, 60_000);
  beat.unref?.();
}
export function stopBeat() {
  if (beat) clearInterval(beat);
  beat = null;
}

/**
 * onShutdown hook: stop the heartbeat and record a clean exit. Runs at the start of the drain,
 * before the database is closed. A crash (handleFatal) does not count as clean.
 */
export function stopMonitor() {
  markShuttingDown();
  stopBeat();
  stopWatchers();
  if (crashing) return;
  try { markCleanExit(); } catch { /* db already closed */ }
}

let monitorStarted = false;
export function startMonitor() {
  if (monitorStarted) return;
  monitorStarted = true;
  if (restoredOnBoot?.ok) restoredFrom = restoredOnBoot.from;
  const msg = noteBoot();
  if (restoredOnBoot && !restoredOnBoot.ok) reportError('restore', `Восстановление при старте не выполнено: ${restoredOnBoot.error}`).catch(() => {});
  // One message per start: deploy/restart (+ unclean exit). Still recorded as an event when unclean.
  if (msg) reportError('process', msg, { alert: false }).catch(() => {});
  if (watchConfig().startupNotice) { const n = startupNotice(msg); notifyOwner('start', n.message, n.key).catch(() => {}); }
  else if (msg) reportError('process', msg).catch(() => {});
  startWatchers();
  if (restoredFrom) reportError('restore', `База восстановлена из бэкапа при старте (${restoredFrom})`).catch(() => {});
  startBeat();
  onShutdown(stopMonitor, 'monitor');
  installProcessGuards();
}

/** Tests only. */
export function _resetMonitorForTests() {
  stopBeat();
  stopWatchers();
  discordBadSince = null;
  discordAlerted = false;
  monitorStarted = false;
  stopping = false;
  crashing = false;
  restoredFrom = null;
}

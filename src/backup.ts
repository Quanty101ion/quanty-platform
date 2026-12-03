/**
 * Consistent SQLite snapshots (VACUUM INTO) for the Railway volume.
 * Once a day at BACKUP_AT in Asia/Yekaterinburg (UTC+5, no DST), keep BACKUP_KEEP daily
 * files in BACKUP_DIR (default $DATA_DIR/backups). Manual snapshots (POST /api/admin/backups)
 * are named quanty-manual-*.db and rotate separately (BACKUP_KEEP_MANUAL), so they never push
 * the daily ones out. Sending the file to the owner in Telegram is off unless
 * BACKUP_SEND_TELEGRAM=1; files above 49 MB stay local only. sendDocument is not idempotent,
 * so tg() never repeats it after a timeout (only when the connection provably never opened).
 * VACUUM INTO writes a self-contained snapshot of committed data, including the WAL.
 * It cannot run inside a transaction, so a busy connection is retried and then failed
 * rather than copying uncommitted rows.
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, statSync, unlinkSync, renameSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { db } from './db.ts';
import { ownerTelegramId } from './auth.ts';
import { tg, TOKEN } from './tgapi.ts';
import { errText } from './net.ts';
import { onShutdown } from './shutdown.ts';
import { s3BackupConfig, uploadBackupObject } from './s3.ts';

export const TZ_NAME = 'Asia/Yekaterinburg';
export const TZ_OFFSET_MS = 5 * 3_600_000;
export const TELEGRAM_BACKUP_LIMIT = 49 * 1024 * 1024;
/** Daily (quanty-YYYYMMDD-HHMMSS.db) or manual (quanty-manual-YYYYMMDD-HHMMSS.db). */
export const BACKUP_NAME = /^quanty-(?:manual-)?\d{8}-\d{6}\.db$/;
const STAMP = /^quanty-(manual-)?(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.db$/;
const TMP_NAME = /^quanty-(?:manual-)?\d{8}-\d{6}\.db\.tmp$/;
/** A .tmp older than this is left over from a crash mid-snapshot. */
export const STALE_TMP_MS = 60 * 60_000;
/** Delays after consecutive failed scheduled backups: 1, 5, then 30 minutes. */
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000];

export type BackupKind = 'daily' | 'manual';

const ON = new Set(['1', 'true', 'yes', 'on']);
const OFF = new Set(['0', 'false', 'no', 'off']);

export type BackupConfig = {
  dir: string;
  keep: number;
  keepManual: number;
  hour: number;
  minute: number;
  sendTelegram: boolean;
  enabled: boolean;
};

function intIn(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw == null || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) return fallback;
  return n;
}

export function backupConfig(env: NodeJS.ProcessEnv = process.env): BackupConfig {
  const dataDir = env.DATA_DIR || './data';
  const at = /^(\d{1,2}):(\d{2})$/.exec((env.BACKUP_AT || '04:00').trim());
  let hour = at ? Number(at[1]) : 4;
  let minute = at ? Number(at[2]) : 0;
  if (!at || hour > 23 || minute > 59) { hour = 4; minute = 0; }
  const send = ON.has((env.BACKUP_SEND_TELEGRAM || '').trim().toLowerCase());
  const enabled = !OFF.has((env.BACKUP_ENABLED ?? '').trim().toLowerCase());
  return {
    dir: env.BACKUP_DIR || join(dataDir, 'backups'),
    keep: intIn(env.BACKUP_KEEP, 7, 1, 100),
    keepManual: intIn(env.BACKUP_KEEP_MANUAL, 3, 1, 100),
    hour, minute, sendTelegram: send, enabled,
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

export function localParts(ms: number) {
  const d = new Date(ms + TZ_OFFSET_MS);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), hh: d.getUTCHours(), mi: d.getUTCMinutes(), ss: d.getUTCSeconds() };
}
export function atLocal(y: number, mo: number, d: number, hh: number, mi: number, ss = 0) {
  return Date.UTC(y, mo, d, hh, mi, ss) - TZ_OFFSET_MS;
}
export function backupFileName(now: number, kind: BackupKind = 'daily'): string {
  const p = localParts(now);
  return `quanty-${kind === 'manual' ? 'manual-' : ''}${p.y}${pad(p.mo + 1)}${pad(p.d)}-${pad(p.hh)}${pad(p.mi)}${pad(p.ss)}.db`;
}
export function backupKind(name: string): BackupKind {
  return name.startsWith('quanty-manual-') ? 'manual' : 'daily';
}
export function stampToMs(name: string): number | null {
  const m = STAMP.exec(name);
  if (!m) return null;
  const y = Number(m[2]), mo = Number(m[3]), d = Number(m[4]), hh = Number(m[5]), mi = Number(m[6]), ss = Number(m[7]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mi > 59 || ss > 59) return null;
  return atLocal(y, mo - 1, d, hh, mi, ss);
}
export function stampIso(ms: number): string {
  const p = localParts(ms);
  return `${p.y}-${pad(p.mo + 1)}-${pad(p.d)}T${pad(p.hh)}:${pad(p.mi)}:${pad(p.ss)}+05:00`;
}

/** Next HH:MM in Yekaterinburg strictly after `now`. */
export function nextRunAt(now: number, hour: number, minute: number): number {
  const p = localParts(now);
  let ts = atLocal(p.y, p.mo, p.d, hour, minute, 0);
  if (ts <= now) ts = atLocal(p.y, p.mo, p.d + 1, hour, minute, 0);
  return ts;
}

/** Today's slot has passed and the newest daily snapshot is older than that slot (or missing). */
export function backupDue(now: number, hour: number, minute: number, lastBackupMs: number | null): boolean {
  const p = localParts(now);
  const slot = atLocal(p.y, p.mo, p.d, hour, minute, 0);
  if (now < slot) return false;
  return lastBackupMs == null || lastBackupMs < slot;
}

export function planBackup(now: number, hour: number, minute: number, lastBackupMs: number | null): { run: boolean; waitMs: number } {
  const run = backupDue(now, hour, minute, lastBackupMs);
  if (run) {
    const p = localParts(now);
    const tomorrow = atLocal(p.y, p.mo, p.d + 1, hour, minute, 0);
    return { run: true, waitMs: Math.max(1000, tomorrow - now) };
  }
  return { run: false, waitMs: Math.max(1000, nextRunAt(now, hour, minute) - now) };
}

/** Delay before the next scheduled attempt after `failures` consecutive failures (>= 1). */
export function retryDelayMs(failures: number): number {
  return RETRY_DELAYS_MS[Math.min(Math.max(1, failures), RETRY_DELAYS_MS.length) - 1];
}

export type BackupFile = { name: string; bytes: number; mtimeMs: number; kind: BackupKind };

/** Newest first. Only names matching BACKUP_NAME; optionally one kind. */
export function listBackupFiles(dir: string, kind?: BackupKind): BackupFile[] {
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return []; }
  const out: BackupFile[] = [];
  for (const name of names) {
    if (!BACKUP_NAME.test(name)) continue;
    const k = backupKind(name);
    if (kind && k !== kind) continue;
    try {
      const st = statSync(join(dir, name));
      if (!st.isFile()) continue;
      out.push({ name, bytes: st.size, mtimeMs: st.mtimeMs, kind: k });
    } catch { /* raced with delete */ }
  }
  out.sort((a, b) => ((stampToMs(b.name) ?? 0) - (stampToMs(a.name) ?? 0)) || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
  return out;
}

/** Newest daily snapshot time: manual ones do not count towards the daily slot. */
export function newestBackupMs(dir: string): number | null {
  const files = listBackupFiles(dir, 'daily');
  if (!files.length) return null;
  return stampToMs(files[0].name);
}

/**
 * Delete the oldest snapshots of one kind beyond `keep`. Never removes a non-matching file or a
 * file of the other kind, and always keeps `protect` (the file just written).
 */
export function rotateBackups(dir: string, keep: number, protect?: string, kind: BackupKind = protect ? backupKind(protect) : 'daily'): string[] {
  const files = listBackupFiles(dir, kind);
  const keepSet = new Set<string>();
  if (protect) keepSet.add(protect);
  for (const f of files) {
    if (keepSet.size >= Math.max(1, keep)) break;
    keepSet.add(f.name);
  }
  const removed: string[] = [];
  for (const f of files) {
    if (keepSet.has(f.name)) continue;
    try { unlinkSync(join(dir, f.name)); removed.push(f.name); }
    catch (e) { console.error(`[backup] rotate: cannot remove ${f.name}: ${errText(e)}`); }
  }
  return removed;
}

/** Remove quanty-*.db.tmp files older than `maxAgeMs` (left behind by a crash mid-snapshot). */
export function cleanStaleTmp(dir: string, now = Date.now(), maxAgeMs = STALE_TMP_MS): string[] {
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return []; }
  const removed: string[] = [];
  for (const name of names) {
    if (!TMP_NAME.test(name)) continue;
    try {
      const st = statSync(join(dir, name));
      if (!st.isFile() || now - st.mtimeMs < maxAgeMs) continue;
      unlinkSync(join(dir, name));
      removed.push(name);
    } catch { /* raced with delete */ }
  }
  return removed;
}

export function openBackup(name: string, dir = backupConfig().dir): { name: string; path: string; bytes: number } | null {
  if (!BACKUP_NAME.test(name)) return null;
  const root = resolve(dir);
  const full = resolve(root, name);
  if (full !== join(root, name)) return null;
  try {
    const st = statSync(full);
    if (!st.isFile()) return null;
    return { name, path: full, bytes: st.size };
  } catch { return null; }
}

function verifySnapshot(file: string) {
  const c = new DatabaseSync(file, { readOnly: true });
  try {
    const row = c.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined;
    if (!row || row.integrity_check !== 'ok') throw new Error('integrity_check failed');
  } finally { c.close(); }
}

/** Consistent committed snapshot. Destination must not exist. Refuses to run inside a transaction. */
export function snapshotDatabase(database: DatabaseSync, destFile: string) {
  if (database.isTransaction) throw new Error('database is in a transaction');
  if (existsSync(destFile)) throw new Error('backup destination already exists');
  mkdirSync(dirname(destFile), { recursive: true });
  const tmp = `${destFile}.tmp`;
  if (existsSync(tmp)) unlinkSync(tmp);
  const escaped = tmp.replaceAll("'", "''");
  try {
    database.exec(`VACUUM INTO '${escaped}'`);
    verifySnapshot(tmp);
    renameSync(tmp, destFile);
  } catch (e) {
    try { if (existsSync(tmp)) unlinkSync(tmp); } catch { /* already gone */ }
    throw e;
  }
}

export type BackupInfo = { name: string; bytes: number; createdAt: string; kind: BackupKind };
export type OffboxStatus = 'sent' | 'skipped' | 'failed';
export type CreateResult =
  | { ok: true; backup: BackupInfo; telegram: 'sent' | 'skipped' | 'failed'; offbox: OffboxStatus }
  | { ok: false; status: number; error: string };

export type BackupSender = (chatId: number, filename: string, bytes: Uint8Array, caption: string) => Promise<{ ok: boolean; description?: string }>;

async function defaultSender(chatId: number, filename: string, bytes: Uint8Array, caption: string) {
  const r = await tg('sendDocument', {
    chat_id: chatId,
    caption,
    document: { bytes, filename, mime: 'application/octet-stream' },
  });
  return { ok: !!r.ok, description: r.description as string | undefined };
}
let sender: BackupSender = defaultSender;
export function _setBackupSender(f: BackupSender | null) { sender = f || defaultSender; }

type OffboxUploader = (name: string, bytes: Uint8Array) => Promise<OffboxStatus>;
let offboxUploader: OffboxUploader = (name, bytes) => uploadBackupObject(name, bytes);
/** Tests: replace the S3 upload. null restores the real one. */
export function _setOffboxUploader(f: OffboxUploader | null) { offboxUploader = f || ((name, bytes) => uploadBackupObject(name, bytes)); }

let afterDaily: (() => void) | null = null;
/** Called (not awaited) after each successful scheduled daily snapshot, e.g. the art backup. */
export function setAfterDailyBackupHook(fn: (() => void) | null) { afterDaily = fn; }

let onFailure: (message: string) => void = (message) => console.error('[backup]', message);
export function setBackupFailureHook(fn: (message: string) => void) { onFailure = fn; }
function fail(message: string) {
  try { onFailure(message); } catch (e) { console.error(`[backup] failure hook: ${errText(e)}`); }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

let running = false;
export function backupInProgress() { return running; }

/** Never throws: every failure comes back as { ok: false }. */
export async function createBackupNow(now = Date.now(), kind: BackupKind = 'daily'): Promise<CreateResult> {
  if (running) return { ok: false, status: 409, error: 'Бэкап уже выполняется' };
  running = true;
  try {
    const cfg = backupConfig();
    mkdirSync(cfg.dir, { recursive: true });
    const stale = cleanStaleTmp(cfg.dir, now);
    if (stale.length) console.log(`[backup] removed stale temp files: ${stale.join(', ')}`);
    let picked: { name: string; full: string; at: number } | null = null;
    for (let i = 0; i < 5; i++) {
      const at = now + i * 1000;
      const name = backupFileName(at, kind);
      const full = join(cfg.dir, name);
      if (!existsSync(full)) { picked = { name, full, at }; break; }
    }
    if (!picked) return { ok: false, status: 500, error: 'Не удалось подобрать имя бэкапа' };
    let lastErr = 'снимок не создан';
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        snapshotDatabase(db, picked.full);
        lastErr = '';
        break;
      } catch (e) {
        lastErr = errText(e);
        if (!/transaction/i.test(lastErr) || attempt === 4) break;
        await sleep(50);
      }
    }
    if (lastErr) return { ok: false, status: 500, error: `Не удалось снять снимок: ${lastErr}`.slice(0, 300) };
    const removed = rotateBackups(cfg.dir, kind === 'manual' ? cfg.keepManual : cfg.keep, picked.name, kind);
    if (removed.length) console.log(`[backup] rotated ${removed.length}: ${removed.join(', ')}`);
    const bytes = statSync(picked.full).size;
    const telegram = await deliver(cfg, picked.full, picked.name, bytes, picked.at);
    const offbox = await deliverOffbox(picked.full, picked.name);
    const info: BackupInfo = { name: picked.name, bytes, createdAt: stampIso(stampToMs(picked.name) ?? picked.at), kind };
    console.log(`[backup] wrote ${info.name} (${info.bytes} bytes, telegram ${telegram}, offbox ${offbox})`);
    return { ok: true, backup: info, telegram, offbox };
  } catch (e) {
    return { ok: false, status: 500, error: `Бэкап не удался: ${errText(e)}`.slice(0, 300) };
  } finally { running = false; }
}

/** Time of the last successful off-box (S3) upload, kept in kv so the stale-backup watcher survives restarts. */
export const OFFBOX_OK_KEY = 'backup.offbox_ok_at';
export function noteOffboxOk(now = Date.now()) {
  try { db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(OFFBOX_OK_KEY, String(now)); } catch { /* db closed */ }
}
export function lastOffboxOkMs(): number | null {
  try {
    const r = db.prepare('SELECT v FROM kv WHERE k = ?').get(OFFBOX_OK_KEY) as { v: string } | undefined;
    const n = Number(r?.v);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch { return null; }
}

async function deliverOffbox(full: string, name: string): Promise<OffboxStatus> {
  if (!s3BackupConfig()) return 'skipped';
  try {
    const status = await offboxUploader(name, readFileSync(full));
    if (status === 'failed') fail(`не удалось отправить бэкап во внешнее хранилище`);
    else if (status === 'sent') noteOffboxOk();
    return status;
  } catch (e) {
    fail(`не удалось отправить бэкап во внешнее хранилище: ${errText(e)}`.slice(0, 300));
    return 'failed';
  }
}

async function deliver(cfg: BackupConfig, full: string, name: string, bytes: number, at: number): Promise<'sent' | 'skipped' | 'failed'> {
  if (!cfg.sendTelegram) return 'skipped';
  const owner = ownerTelegramId();
  if (!TOKEN || !owner) {
    console.warn('[backup] BACKUP_SEND_TELEGRAM is on, but TELEGRAM_BOT_TOKEN or OWNER_TELEGRAM_ID is missing');
    return 'skipped';
  }
  if (bytes > TELEGRAM_BACKUP_LIMIT) {
    const message = `файл бэкапа ${bytes} байт больше лимита Telegram (49 МБ), локальная копия сохранена`;
    console.warn(`[backup] ${message}`);
    fail(message);
    return 'skipped';
  }
  const caption = `Бэкап Quanty ${stampIso(at)} · ${bytes} байт`;
  try {
    const r = await sender(owner, name, readFileSync(full), caption);
    if (r.ok) return 'sent';
    fail(`не удалось отправить бэкап в Telegram: ${r.description || 'sendDocument failed'}`.slice(0, 300));
    return 'failed';
  } catch (e) {
    fail(`не удалось отправить бэкап в Telegram: ${errText(e)}`.slice(0, 300));
    return 'failed';
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;
let failures = 0;
let nextCheckAt: number | null = null;
export function backupSchedulerRunning() { return timer != null; }
export function backupFailures() { return failures; }
export function backupNextCheckAt() { return nextCheckAt; }

export function listBackups() {
  const cfg = backupConfig();
  const files = listBackupFiles(cfg.dir);
  const plan = planBackup(Date.now(), cfg.hour, cfg.minute, newestBackupMs(cfg.dir));
  return {
    directory: cfg.dir,
    keep: cfg.keep,
    keepManual: cfg.keepManual,
    schedule: `${pad(cfg.hour)}:${pad(cfg.minute)} ${TZ_NAME}`,
    sendTelegram: cfg.sendTelegram,
    offbox: !!s3BackupConfig(),
    enabled: cfg.enabled,
    nextAt: stampIso(nextCheckAt ?? (plan.run ? Date.now() : Date.now() + plan.waitMs)),
    failures,
    backups: files.map(f => ({
      name: f.name,
      kind: f.kind,
      bytes: f.bytes,
      createdAt: stampIso(stampToMs(f.name) ?? f.mtimeMs),
    })),
  };
}

/** Stop the daily scheduler; safe to call twice. Registered with onShutdown by startBackupScheduler. */
export function stopBackupScheduler() {
  if (timer) clearTimeout(timer);
  timer = null;
  nextCheckAt = null;
}
/** Old name, kept for tests. */
export const _stopBackupScheduler = stopBackupScheduler;
/** Tests only. */
export function _resetBackupFailures() { failures = 0; }

/**
 * One scheduler step: back up when due, then return the delay until the next check.
 * Never throws. Failures back off 1 → 5 → 30 minutes; a success resets the counter.
 */
export async function backupTick(now = Date.now()): Promise<number> {
  try {
    const cfg = backupConfig();
    const started = Date.now();
    const plan = planBackup(now, cfg.hour, cfg.minute, newestBackupMs(cfg.dir));
    if (plan.run) {
      const r = await createBackupNow(now, 'daily');
      if (r.ok) {
        failures = 0;
        try { afterDaily?.(); } catch (e) { console.error(`[backup] after-daily hook: ${errText(e)}`); }
      } else { failures++; fail(r.error); }
    }
    if (failures > 0) return retryDelayMs(failures);
    // Same clock as the plan (tests pass a fixed `now`), advanced by how long the snapshot took.
    const after = planBackup(now + Math.max(0, Date.now() - started), cfg.hour, cfg.minute, newestBackupMs(cfg.dir));
    return after.run ? retryDelayMs(1) : after.waitMs;
  } catch (e) {
    failures++;
    fail(`планировщик бэкапа: ${errText(e)}`);
    return retryDelayMs(failures);
  }
}

let shutdownHooked = false;
/** Daily snapshot. A missed slot (restart after BACKUP_AT) is taken on the first tick, then the clock waits until tomorrow. */
export function startBackupScheduler(bootDelayMs = 5_000) {
  const cfg0 = backupConfig();
  if (!cfg0.enabled) { console.log('[backup] scheduler off (BACKUP_ENABLED=0)'); return; }
  if (timer) return;
  if (!shutdownHooked) { shutdownHooked = true; onShutdown(stopBackupScheduler, 'backup'); }
  console.log(`[backup] daily ${pad(cfg0.hour)}:${pad(cfg0.minute)} ${TZ_NAME}, keep ${cfg0.keep} (+${cfg0.keepManual} manual), dir ${cfg0.dir}, telegram ${cfg0.sendTelegram ? 'on' : 'off'}`);
  const arm = (delay: number) => {
    nextCheckAt = Date.now() + delay;
    const t = setTimeout(() => {
      let wait = retryDelayMs(Math.max(1, failures));
      backupTick()
        .then(w => { wait = w; }, () => { /* backupTick never rejects */ })
        .finally(() => {
          if (timer !== t) return; // stopped (or restarted) while the tick was running
          arm(wait);
          console.log(`[backup] next check in ${Math.round(wait / 1000)}s`);
        });
    }, delay);
    t.unref?.();
    timer = t;
  };
  arm(bootDelayMs);
}

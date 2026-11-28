/**
 * Consistent SQLite snapshots (VACUUM INTO) for the Railway volume.
 * Once a day at BACKUP_AT in Asia/Yekaterinburg (UTC+5, no DST), keep BACKUP_KEEP
 * files in BACKUP_DIR (default $DATA_DIR/backups). Sending the file to the owner
 * in Telegram is off unless BACKUP_SEND_TELEGRAM=1.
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

export const TZ_NAME = 'Asia/Yekaterinburg';
export const TZ_OFFSET_MS = 5 * 3_600_000;
export const TELEGRAM_BACKUP_LIMIT = 49 * 1024 * 1024;
export const BACKUP_NAME = /^quanty-\d{8}-\d{6}\.db$/;

const ON = new Set(['1', 'true', 'yes', 'on']);
const OFF = new Set(['0', 'false', 'no', 'off']);

export type BackupConfig = {
  dir: string;
  keep: number;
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
export function backupFileName(now: number): string {
  const p = localParts(now);
  return `quanty-${p.y}${pad(p.mo + 1)}${pad(p.d)}-${pad(p.hh)}${pad(p.mi)}${pad(p.ss)}.db`;
}
export function stampToMs(name: string): number | null {
  const m = /^quanty-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.db$/.exec(name);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]), hh = Number(m[4]), mi = Number(m[5]), ss = Number(m[6]);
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

/** Today's slot has passed and the newest snapshot is older than that slot (or missing). */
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

export type BackupFile = { name: string; bytes: number; mtimeMs: number };

export function listBackupFiles(dir: string): BackupFile[] {
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return []; }
  const out: BackupFile[] = [];
  for (const name of names) {
    if (!BACKUP_NAME.test(name)) continue;
    try {
      const st = statSync(join(dir, name));
      if (!st.isFile()) continue;
      out.push({ name, bytes: st.size, mtimeMs: st.mtimeMs });
    } catch { /* raced with delete */ }
  }
  out.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
  return out;
}

export function newestBackupMs(dir: string): number | null {
  const files = listBackupFiles(dir);
  if (!files.length) return null;
  return stampToMs(files[0].name);
}

/** Delete oldest snapshots beyond `keep`. Never removes a non-matching file, and always keeps `protect` (the file just written). */
export function rotateBackups(dir: string, keep: number, protect?: string): string[] {
  const files = listBackupFiles(dir);
  const keepSet = new Set<string>();
  if (protect) keepSet.add(protect);
  for (const f of files) {
    if (keepSet.size >= Math.max(1, keep)) break;
    keepSet.add(f.name);
  }
  const removed: string[] = [];
  for (const f of files) {
    if (keepSet.has(f.name)) continue;
    unlinkSync(join(dir, f.name));
    removed.push(f.name);
  }
  return removed;
}

export function openBackup(name: string, dir = backupConfig().dir): { name: string; path: string; bytes: number } | null {
  if (!BACKUP_NAME.test(name)) return null;
  const root = resolve(dir);
  const full = resolve(root, name);
  if (full !== join(root, name)) return null;
  if (!existsSync(full)) return null;
  const st = statSync(full);
  if (!st.isFile()) return null;
  return { name, path: full, bytes: st.size };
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

export type BackupInfo = { name: string; bytes: number; createdAt: string };
export type CreateResult =
  | { ok: true; backup: BackupInfo; telegram: 'sent' | 'skipped' | 'failed' }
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

let onFailure: (message: string) => void = (message) => console.error('[backup]', message);
export function setBackupFailureHook(fn: (message: string) => void) { onFailure = fn; }

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

let running = false;
export function backupInProgress() { return running; }

export async function createBackupNow(now = Date.now()): Promise<CreateResult> {
  if (running) return { ok: false, status: 409, error: 'Бэкап уже выполняется' };
  running = true;
  try {
    const cfg = backupConfig();
    mkdirSync(cfg.dir, { recursive: true });
    let picked: { name: string; full: string; at: number } | null = null;
    for (let i = 0; i < 5; i++) {
      const at = now + i * 1000;
      const name = backupFileName(at);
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
      } catch (e: any) {
        lastErr = String(e?.message || e);
        if (!/transaction/i.test(lastErr) || attempt === 4) break;
        await sleep(50);
      }
    }
    if (lastErr) return { ok: false, status: 500, error: `Не удалось снять снимок: ${lastErr}`.slice(0, 300) };
    const removed = rotateBackups(cfg.dir, cfg.keep, picked.name);
    if (removed.length) console.log(`[backup] rotated ${removed.length}: ${removed.join(', ')}`);
    const bytes = statSync(picked.full).size;
    const telegram = await deliver(cfg, picked.full, picked.name, bytes, picked.at);
    const info: BackupInfo = { name: picked.name, bytes, createdAt: stampIso(stampToMs(picked.name) ?? picked.at) };
    console.log(`[backup] wrote ${info.name} (${info.bytes} bytes, telegram ${telegram})`);
    return { ok: true, backup: info, telegram };
  } finally { running = false; }
}

async function deliver(cfg: BackupConfig, full: string, name: string, bytes: number, at: number): Promise<'sent' | 'skipped' | 'failed'> {
  if (!cfg.sendTelegram) return 'skipped';
  const owner = ownerTelegramId();
  if (!TOKEN || !owner) {
    console.warn('[backup] BACKUP_SEND_TELEGRAM is on, but TELEGRAM_BOT_TOKEN or OWNER_TELEGRAM_ID is missing');
    return 'skipped';
  }
  if (bytes > TELEGRAM_BACKUP_LIMIT) {
    const message = `файл бэкапа ${bytes} байт больше лимита Telegram, локальная копия сохранена`;
    console.warn(`[backup] ${message}`);
    onFailure(message);
    return 'skipped';
  }
  const caption = `Бэкап Quanty ${stampIso(at)} · ${bytes} байт`;
  try {
    const r = await sender(owner, name, readFileSync(full), caption);
    if (r.ok) return 'sent';
    onFailure(`не удалось отправить бэкап в Telegram: ${r.description || 'sendDocument failed'}`.slice(0, 300));
    return 'failed';
  } catch (e: any) {
    onFailure(`не удалось отправить бэкап в Telegram: ${e?.message || e}`.slice(0, 300));
    return 'failed';
  }
}

export function listBackups() {
  const cfg = backupConfig();
  const files = listBackupFiles(cfg.dir);
  const last = newestBackupMs(cfg.dir);
  const plan = planBackup(Date.now(), cfg.hour, cfg.minute, last);
  return {
    directory: cfg.dir,
    keep: cfg.keep,
    schedule: `${pad(cfg.hour)}:${pad(cfg.minute)} ${TZ_NAME}`,
    sendTelegram: cfg.sendTelegram,
    enabled: cfg.enabled,
    nextAt: stampIso(plan.run ? Date.now() : Date.now() + plan.waitMs),
    backups: files.map(f => ({
      name: f.name,
      bytes: f.bytes,
      createdAt: stampIso(stampToMs(f.name) ?? f.mtimeMs),
    })),
  };
}

let timer: NodeJS.Timeout | null = null;
export function backupSchedulerRunning() { return timer != null; }
export function _stopBackupScheduler() {
  if (timer) clearTimeout(timer);
  timer = null;
}

/** Daily snapshot. A missed slot (restart after BACKUP_AT) is taken on the first tick, then the clock waits until tomorrow. */
export function startBackupScheduler(bootDelayMs = 5_000) {
  const cfg0 = backupConfig();
  if (!cfg0.enabled) { console.log('[backup] scheduler off (BACKUP_ENABLED=0)'); return; }
  if (timer) return;
  console.log(`[backup] daily ${pad(cfg0.hour)}:${pad(cfg0.minute)} ${TZ_NAME}, keep ${cfg0.keep}, dir ${cfg0.dir}, telegram ${cfg0.sendTelegram ? 'on' : 'off'}`);
  const arm = (delay: number) => {
    timer = setTimeout(() => { tick().catch(e => onFailure(String(e?.message || e))); }, delay);
    timer.unref?.();
  };
  const tick = async () => {
    const cfg = backupConfig();
    const now = Date.now();
    const plan = planBackup(now, cfg.hour, cfg.minute, newestBackupMs(cfg.dir));
    if (plan.run) {
      const r = await createBackupNow(now);
      if (!r.ok) onFailure(r.error);
    }
    const after = planBackup(Date.now(), cfg.hour, cfg.minute, newestBackupMs(cfg.dir));
    const wait = after.run ? 60_000 : after.waitMs;
    arm(wait);
    console.log(`[backup] next check in ${Math.round(wait / 1000)}s`);
  };
  arm(bootDelayMs);
}

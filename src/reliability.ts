/**
 * Backup safety net (on top of src/backup.ts):
 * - Off-box copy is mandatory: when BACKUP_S3_* is incomplete, the watcher alerts the owner AND the admins chat
 *   (names of the missing variables only, never values) — at most once per BACKUP_CONFIG_ALERT_HOURS (24).
 * - Restore drill: every RESTORE_DRILL_DAYS (7) the newest local snapshot is opened read-only, checked with
 *   integrity_check and compared with the live table list. The result is kept in kv and shown in /api/admin/metrics;
 *   a failure alerts the owner and the admins chat.
 */
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { db } from './db.ts';
import { backupConfig, listBackupFiles } from './backup.ts';
import { s3BackupConfig } from './s3.ts';

export const S3_VARS = ['BACKUP_S3_ENDPOINT', 'BACKUP_S3_BUCKET', 'BACKUP_S3_ACCESS_KEY_ID', 'BACKUP_S3_SECRET_ACCESS_KEY'] as const;
/** Names of required S3 variables that are empty (or [] when the copy is configured and valid). */
export function offboxMissing(env: NodeJS.ProcessEnv = process.env): string[] {
  const missing = S3_VARS.filter(k => !String(env[k] ?? '').trim());
  if (missing.length) return missing;
  return s3BackupConfig(env) ? [] : ['BACKUP_S3_* (значение не подходит, см. лог / invalid value, see the log)'];
}
const kvGet = (k: string): string | null => { try { return (db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as any)?.v ?? null; } catch { return null; } };
const kvSet = (k: string, v: string) => { try { db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v); } catch { /* db closed */ } };
const num = (k: string, def: number, min: number, max: number) => { const n = Number(process.env[k]); return Number.isFinite(n) && n >= min && n <= max ? n : def; };

/** Alert text for a missing off-box config, or null when not due (configured, backups off, or alerted recently). */
export function offboxConfigAlert(now = Date.now()): string | null {
  if (!backupConfig().enabled) return null;
  const missing = offboxMissing();
  if (!missing.length) { kvSet('backup.cfg_alert_at', '0'); return null; }
  const last = Number(kvGet('backup.cfg_alert_at') || 0);
  if (now - last < num('BACKUP_CONFIG_ALERT_HOURS', 24, 1, 720) * 3_600_000) return null;
  kvSet('backup.cfg_alert_at', String(now));
  return `Внешний бэкап S3 не настроен, база только на томе. Нужны: ${missing.join(', ')} / S3 backup not configured. Set: ${missing.join(', ')}`;
}

export type DrillResult = { at: number; name: string | null; ok: boolean; tables: number; missingTables: string[]; error: string | null };
export function lastDrill(): DrillResult | null { try { return JSON.parse(kvGet('backup.drill') || 'null'); } catch { return null; } }
const tablesOf = (d: DatabaseSync) => (d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as any[]).map(r => String(r.name));

/** Open the newest snapshot read-only and check it. Pure on the filesystem; does not touch the live database file. */
export function restoreDrill(now = Date.now(), dir = backupConfig().dir): DrillResult {
  const f = listBackupFiles(dir)[0];
  let res: DrillResult;
  if (!f) res = { at: now, name: null, ok: false, tables: 0, missingTables: [], error: 'нет локальных снимков / no local snapshots' };
  else {
    let snap: DatabaseSync | null = null;
    try {
      snap = new DatabaseSync(join(dir, f.name), { readOnly: true });
      const integ = String((snap.prepare('PRAGMA integrity_check').get() as any)?.integrity_check ?? '');
      const have = new Set(tablesOf(snap));
      // Tables created after the snapshot (a fresh deploy) are not an error; the core set must be there.
      const core = ['kv', 'votes', 'options'].filter(t => tablesOf(db).includes(t));
      const missing = core.filter(t => !have.has(t));
      const ok = integ === 'ok' && missing.length === 0;
      res = { at: now, name: f.name, ok, tables: have.size, missingTables: missing, error: ok ? null : integ !== 'ok' ? `integrity_check: ${integ.slice(0, 120)}` : 'нет таблиц / missing tables' };
    } catch (e: any) {
      res = { at: now, name: f.name, ok: false, tables: 0, missingTables: [], error: String(e?.message || e).slice(0, 160) };
    } finally { try { snap?.close(); } catch { /* ignore */ } }
  }
  kvSet('backup.drill', JSON.stringify(res));
  return res;
}
/** Runs the drill when due. Returns an alert text on failure, otherwise null. */
export function drillTick(now = Date.now()): string | null {
  if (!backupConfig().enabled) return null;
  const last = lastDrill();
  if (last && now - last.at < num('RESTORE_DRILL_DAYS', 7, 1, 90) * 86_400_000) return null;
  const r = restoreDrill(now);
  if (r.ok) { console.log(`[backup] restore drill ok: ${r.name} (${r.tables} tables)`); return null; }
  return `Проверка восстановления не прошла / Restore drill failed: ${r.name || '—'} — ${r.error}`;
}

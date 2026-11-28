/**
 * RESTORE_ON_BOOT: swap a prepared backup in before the database is opened.
 *
 * scripts/restore-sqlite.mjs checks a backup and copies it to $DATA_DIR/restore/quanty.db.
 * With RESTORE_ON_BOOT=1, the next start (db.ts, before `new DatabaseSync`) does:
 *   1. integrity_check on restore/quanty.db (a bad file is renamed to *.rejected-<stamp>, live DB untouched);
 *   2. quanty.db, quanty.db-wal, quanty.db-shm → quanty.db.before-restore-<stamp>[-wal|-shm]
 *      (renamed together, so the saved copy still opens with its WAL);
 *   3. restore/quanty.db → quanty.db (rename on the same volume, so it cannot run twice).
 * No process has the database open at that point, so there is no live WAL to mix in.
 * Nothing here imports db.ts (it runs inside it).
 */
import { DatabaseSync } from 'node:sqlite';
import { closeSync, existsSync, openSync, readSync, renameSync } from 'node:fs';
import { join } from 'node:path';

export type RestoreOutcome =
  | { ok: true; from: string; savedAs: string | null }
  | { ok: false; error: string; rejectedAs?: string };

const ON = new Set(['1', 'true', 'yes', 'on']);
const pad = (n: number) => String(n).padStart(2, '0');

/** Local Yekaterinburg stamp (UTC+5), same style as backup names. */
export function restoreStamp(now: number): string {
  const d = new Date(now + 5 * 3_600_000);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
}

export function restoreFilePath(dataDir: string) { return join(dataDir, 'restore', 'quanty.db'); }

function checkSqlite(file: string): string | null {
  const header = Buffer.alloc(16);
  try {
    const fd = openSync(file, 'r');
    try { if (readSync(fd, header, 0, 16, 0) < 16) return 'файл короче заголовка SQLite'; }
    finally { closeSync(fd); }
  } catch (e: any) { return `не читается: ${e?.code || e?.message || e}`; }
  if (header.toString('utf8', 0, 15) !== 'SQLite format 3') return 'нет заголовка SQLite';
  try {
    const c = new DatabaseSync(file, { readOnly: true });
    try {
      const row = c.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined;
      if (!row || row.integrity_check !== 'ok') return `integrity_check: ${String(row?.integrity_check || 'пусто').slice(0, 200)}`;
    } finally { c.close(); }
  } catch (e: any) { return `не открывается: ${String(e?.message || e).slice(0, 200)}`; }
  return null;
}

/** Returns null when there is nothing to do. Never throws. */
export function restoreOnBoot(dataDir: string, env: NodeJS.ProcessEnv = process.env, now = Date.now()): RestoreOutcome | null {
  const src = restoreFilePath(dataDir);
  const enabled = ON.has(String(env.RESTORE_ON_BOOT || '').trim().toLowerCase());
  if (!enabled) {
    if (existsSync(src)) console.warn(`[restore] ${src} is prepared, but RESTORE_ON_BOOT is not set: the live database is used`);
    return null;
  }
  if (!existsSync(src)) {
    console.log('[restore] RESTORE_ON_BOOT=1, but there is no restore/quanty.db: nothing to do (remove the variable)');
    return null;
  }
  const stamp = restoreStamp(now);
  const bad = checkSqlite(src);
  if (bad) {
    const rejectedAs = `${src}.rejected-${stamp}`;
    try { renameSync(src, rejectedAs); } catch { /* leave it; the check fails again next time */ }
    console.error(`[restore] backup rejected (${bad}); live database kept, file moved to ${rejectedAs}`);
    return { ok: false, error: bad, rejectedAs };
  }
  const live = join(dataDir, 'quanty.db');
  const saved = `${live}.before-restore-${stamp}`;
  const moved: [string, string][] = [];
  try {
    for (const suffix of ['', '-wal', '-shm']) {
      if (existsSync(live + suffix)) { renameSync(live + suffix, saved + suffix); moved.push([live + suffix, saved + suffix]); }
    }
    renameSync(src, live);
  } catch (e: any) {
    for (const [from, to] of moved.reverse()) { try { renameSync(to, from); } catch { /* best effort */ } }
    const error = `не удалось подменить базу: ${e?.code || e?.message || e}`;
    console.error(`[restore] ${error}; live database kept`);
    return { ok: false, error };
  }
  const savedAs = moved.length ? saved : null;
  console.log(`[restore] database restored from ${src}${savedAs ? `; previous database saved as ${savedAs}` : ''}. Remove RESTORE_ON_BOOT.`);
  return { ok: true, from: src, savedAs };
}

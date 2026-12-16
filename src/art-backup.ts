/**
 * Off-box copy of every art in the Hub to the same S3 bucket as the SQLite snapshots (BACKUP_S3_*).
 *
 * - Published arts (gallery_arts): the largest photo Telegram keeps for the post, fetched by file_id.
 *   Telegram re-encodes photos, so this is the copy the channel shows, not the original upload.
 * - Arts waiting in the approval inbox / calendar (art_inbox with bytes): the uploaded file as is.
 *
 * - The on-volume archive (src/art-archive.ts): original, watermarked version and 4:5 crop of each art, as
 *   <prefix>arts/archive-original/<id>.<ext>, arts/archive-watermarked/<id>.<ext>, arts/archive-4x5/<id>.jpg.
 *   A file rewritten on the volume (new focus -> new crop) has a new sha256 and is uploaded again under the same key.
 *
 * Objects: <prefix>arts/gallery/<id>.<ext>, <prefix>arts/inbox/<id>.<ext>, plus <prefix>arts/manifest.json.
 * Every upload is read back and compared by sha256 before it counts as backed up. A verify pass lists the
 * bucket and re-queues any object that is missing or has a different size. Backup rotation never touches
 * arts/ (it only deletes quanty-*.db names). Bucket keys are never logged.
 */
import { createHash } from 'node:crypto';
import { db } from './db.ts';
import { errText } from './net.ts';
import { s3BackupConfig, putS3Object, getS3Object, listS3Objects, type S3Config } from './s3.ts';
import { downloadTelegramFile } from './gallery.ts';
import { sniffImage } from './publish.ts';
import { readFile } from 'node:fs/promises';
import { archiveFiles, archiveStatus } from './art-archive.ts';

db.exec(`
CREATE TABLE IF NOT EXISTS art_backups (
  key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  sha256 TEXT NOT NULL DEFAULT '',
  bytes INTEGER NOT NULL DEFAULT 0,
  mime TEXT NOT NULL DEFAULT '',
  uploaded_at INTEGER,
  verified_at INTEGER,
  error TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS art_backups_ref ON art_backups (kind, ref_id);
`);

export type ArtKind = 'gallery' | 'inbox' | 'archive-original' | 'archive-watermarked' | 'archive-4x5';
export const ARCHIVE_KINDS: ArtKind[] = ['archive-original', 'archive-watermarked', 'archive-4x5'];
/** path + sha256: archive files on the volume (the sha tells when a file was rewritten and needs a new upload). */
export type ArtCandidate = { kind: ArtKind; refId: number; createdAt: number; fileId?: string; hidden?: boolean; tags?: string; postUrl?: string; path?: string; sha?: string };
export type Loaded = { ok: true; bytes: Uint8Array; mime: string } | { ok: false; status: number; error: string };

/** Per run: at most this many uploads, so one tick never hammers getFile. The rest goes next run. */
export const ART_BACKUP_BATCH = 200;
/** A broken art stops being retried after this many failed runs (shown in the status as failed). */
export const ART_BACKUP_MAX_ATTEMPTS = 5;

type Deps = {
  config: () => S3Config | null;
  put: (cfg: S3Config, key: string, bytes: Uint8Array) => Promise<{ ok: true } | { ok: false; error: string }>;
  get: (cfg: S3Config, key: string) => Promise<{ ok: true; bytes: Uint8Array | null } | { ok: false; error: string }>;
  list: (cfg: S3Config, prefix: string) => Promise<{ ok: true; objects: { key: string; size: number }[] } | { ok: false; error: string }>;
  loadTelegram: (fileId: string) => Promise<Loaded>;
  now: () => number;
  pauseMs: number;
};
const realDeps: Deps = {
  config: () => s3BackupConfig(),
  put: (cfg, key, bytes) => putS3Object(cfg, key, bytes),
  get: (cfg, key) => getS3Object(cfg, key),
  list: (cfg, prefix) => listS3Objects(cfg, 30_000, prefix),
  loadTelegram: fileId => downloadTelegramFile(fileId),
  now: () => Date.now(),
  pauseMs: 250,
};
let deps: Deps = realDeps;
/** Tests replace S3 / Telegram. null restores the real ones. */
export function _setArtBackupDeps(d: Partial<Deps> | null) { deps = d ? { ...realDeps, ...d } : realDeps; }

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
export const artsPrefix = (cfg: S3Config) => `${cfg.prefix}arts/`;
export const objectKey = (cfg: S3Config, kind: ArtKind, refId: number, ext: string) => `${artsPrefix(cfg)}${kind}/${refId}.${ext}`;

function tableExists(name: string) {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name);
}

/** Every art the Hub holds right now. */
export function listArtCandidates(): ArtCandidate[] {
  const out: ArtCandidate[] = [];
  if (tableExists('gallery_arts')) {
    for (const r of db.prepare(`SELECT id, created_at, file_id, hidden, tags, url FROM gallery_arts WHERE file_id != '' ORDER BY id`).all() as any[]) {
      out.push({ kind: 'gallery', refId: Number(r.id), createdAt: Number(r.created_at), fileId: String(r.file_id), hidden: !!r.hidden, tags: String(r.tags || '[]'), postUrl: String(r.url || '') });
    }
  }
  if (tableExists('art_inbox')) {
    for (const r of db.prepare(`SELECT id, created_at FROM art_inbox WHERE bytes IS NOT NULL AND status IN ('pending','scheduled','publishing','failed') ORDER BY id`).all() as any[]) {
      out.push({ kind: 'inbox', refId: Number(r.id), createdAt: Number(r.created_at) });
    }
  }
  if (tableExists('art_archive')) {
    for (const f of archiveFiles()) out.push({ kind: f.kind, refId: f.artId, createdAt: f.createdAt, path: f.path, sha: f.sha });
  }
  return out;
}

async function loadArt(c: ArtCandidate): Promise<Loaded> {
  if (c.kind === 'gallery') return deps.loadTelegram(c.fileId || '');
  if (ARCHIVE_KINDS.includes(c.kind)) {
    try { return { ok: true, bytes: new Uint8Array(await readFile(c.path || '')), mime: '' }; }
    catch (e) { return { ok: false, status: 404, error: `файла архива нет: ${errText(e).slice(0, 120)}` }; }
  }
  const row = db.prepare('SELECT bytes, mime FROM art_inbox WHERE id = ?').get(c.refId) as any;
  if (!row?.bytes) return { ok: false, status: 404, error: 'картинки уже нет' };
  return { ok: true, bytes: new Uint8Array(row.bytes), mime: String(row.mime || '') };
}

type Row = { key: string; kind: ArtKind; ref_id: number; sha256: string; bytes: number; verified_at: number | null; attempts: number; error: string };
const rowOf = (kind: ArtKind, refId: number) => db.prepare('SELECT * FROM art_backups WHERE kind = ? AND ref_id = ?').get(kind, refId) as Row | undefined;

/** Upload one art and read it back. Returns an error text, or '' when the copy in the bucket matches. */
async function backupOne(cfg: S3Config, c: ArtCandidate): Promise<string> {
  const got = await loadArt(c);
  if (!got.ok) return `не скачать: ${got.error}`;
  const img = sniffImage(got.bytes);
  if (!img) return 'не картинка';
  const key = objectKey(cfg, c.kind, c.refId, img.ext);
  const hash = sha256(got.bytes);
  const put = await deps.put(cfg, key, got.bytes);
  if (!put.ok) return `загрузка: ${put.error}`;
  const back = await deps.get(cfg, key);
  if (!back.ok) return `проверка: ${back.error}`;
  if (!back.bytes) return 'проверка: объекта нет в бакете';
  if (sha256(back.bytes) !== hash) return 'проверка: sha256 не совпал';
  const now = deps.now();
  const old = rowOf(c.kind, c.refId);
  if (old && old.key !== key) db.prepare('DELETE FROM art_backups WHERE key = ?').run(old.key);
  db.prepare(`INSERT INTO art_backups (key, kind, ref_id, sha256, bytes, mime, uploaded_at, verified_at, error, attempts)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', 0)
    ON CONFLICT(key) DO UPDATE SET sha256 = excluded.sha256, bytes = excluded.bytes, mime = excluded.mime,
      uploaded_at = excluded.uploaded_at, verified_at = excluded.verified_at, error = '', attempts = 0`)
    .run(key, c.kind, c.refId, hash, got.bytes.length, img.mime, now, now);
  return '';
}

function noteFailure(cfg: S3Config, c: ArtCandidate, error: string) {
  const old = rowOf(c.kind, c.refId);
  if (old) {
    db.prepare('UPDATE art_backups SET error = ?, attempts = attempts + 1, verified_at = NULL WHERE key = ?').run(error.slice(0, 300), old.key);
  } else {
    db.prepare(`INSERT INTO art_backups (key, kind, ref_id, error, attempts) VALUES (?, ?, ?, ?, 1)`)
      .run(objectKey(cfg, c.kind, c.refId, 'pending'), c.kind, c.refId, error.slice(0, 300));
  }
}

/** Bucket listing vs. our records: a missing object or a size mismatch drops `verified_at`, so the next run re-uploads it. */
async function verifyBucket(cfg: S3Config): Promise<{ ok: true; checked: number; missing: number } | { ok: false; error: string }> {
  const list = await deps.list(cfg, artsPrefix(cfg));
  if (!list.ok) return list;
  const sizes = new Map(list.objects.map(o => [o.key, o.size]));
  let checked = 0; let missing = 0;
  for (const r of db.prepare('SELECT key, bytes FROM art_backups WHERE verified_at IS NOT NULL').all() as { key: string; bytes: number }[]) {
    checked++;
    if (sizes.get(r.key) !== Number(r.bytes)) {
      missing++;
      db.prepare(`UPDATE art_backups SET verified_at = NULL, error = 'нет в бакете или другой размер' WHERE key = ?`).run(r.key);
    }
  }
  return { ok: true, checked, missing };
}

function manifest(cfg: S3Config, candidates: ArtCandidate[]) {
  const byRef = new Map((db.prepare('SELECT * FROM art_backups WHERE verified_at IS NOT NULL').all() as Row[]).map(r => [`${r.kind}:${r.ref_id}`, r]));
  return {
    generatedAt: new Date(deps.now()).toISOString(),
    note: 'gallery = largest photo Telegram keeps for the channel post (re-encoded by Telegram); inbox = file as uploaded; archive-original / archive-watermarked / archive-4x5 = the on-volume archive (original, watermarked copy, watermarked 4:5 crop)',
    arts: candidates.map(c => {
      const r = byRef.get(`${c.kind}:${c.refId}`);
      return {
        kind: c.kind, id: c.refId, createdAt: new Date(c.createdAt).toISOString(),
        key: r?.key ?? null, sha256: r?.sha256 ?? null, bytes: r ? Number(r.bytes) : null,
        ...(c.kind === 'gallery' ? { hidden: !!c.hidden, tags: safeTags(c.tags), postUrl: c.postUrl || '' } : {}),
      };
    }),
    prefix: artsPrefix(cfg),
  };
}
const safeTags = (raw?: string) => { try { const t = JSON.parse(raw || '[]'); return Array.isArray(t) ? t.map(String) : []; } catch { return []; } };

export type ArtBackupResult =
  | { ok: true; total: number; uploaded: number; failed: number; skipped: number; verified: { checked: number; missing: number } | null; manifest: boolean; durationMs: number; errors: { kind: ArtKind; id: number; error: string }[] }
  | { ok: false; status: number; error: string };

let running = false;
let last: (ArtBackupResult & { at: number }) | null = null;
export const artBackupRunning = () => running;

/**
 * Upload every art that has no verified copy yet. `verify`: first list the bucket and re-queue anything
 * missing. Never throws.
 */
export async function runArtBackup(opts: { verify?: boolean } = {}): Promise<ArtBackupResult> {
  const cfg = deps.config();
  if (!cfg) return { ok: false, status: 503, error: 'Внешнее хранилище не настроено (BACKUP_S3_*)' };
  if (running) return { ok: false, status: 409, error: 'Бэкап артов уже идёт' };
  running = true;
  const started = deps.now();
  try {
    let verified: { checked: number; missing: number } | null = null;
    if (opts.verify) {
      const v = await verifyBucket(cfg);
      if (!v.ok) return finish({ ok: false, status: 502, error: `Проверка бакета: ${v.error}` });
      verified = { checked: v.checked, missing: v.missing };
    }
    const candidates = listArtCandidates();
    let uploaded = 0; let failed = 0; let skipped = 0;
    const errors: { kind: ArtKind; id: number; error: string }[] = [];
    for (const c of candidates) {
      const r = rowOf(c.kind, c.refId);
      if (r?.verified_at && (!c.sha || r.sha256 === c.sha)) continue; // an archive file rewritten on the volume goes up again
      if (r && r.attempts >= ART_BACKUP_MAX_ATTEMPTS && !opts.verify) { skipped++; continue; }
      if (uploaded + failed >= ART_BACKUP_BATCH) { skipped++; continue; }
      let error = '';
      try { error = await backupOne(cfg, c); } catch (e) { error = errText(e); }
      if (error) { failed++; noteFailure(cfg, c, error); if (errors.length < 20) errors.push({ kind: c.kind, id: c.refId, error }); }
      else uploaded++;
      if (deps.pauseMs) await sleep(deps.pauseMs);
    }
    let manifestOk = false;
    try {
      const body = new TextEncoder().encode(JSON.stringify(manifest(cfg, candidates), null, 1));
      const put = await deps.put(cfg, `${artsPrefix(cfg)}manifest.json`, body);
      manifestOk = put.ok;
    } catch { manifestOk = false; }
    const res: ArtBackupResult = { ok: true, total: candidates.length, uploaded, failed, skipped, verified, manifest: manifestOk, durationMs: deps.now() - started, errors };
    console.log(`[art-backup] total ${res.total}, uploaded ${uploaded}, failed ${failed}, skipped ${skipped}${verified ? `, verify ${verified.checked}/${verified.missing} missing` : ''}`);
    return finish(res);
  } catch (e) {
    return finish({ ok: false, status: 500, error: `Бэкап артов не удался: ${errText(e)}`.slice(0, 300) });
  } finally { running = false; }
}
function finish(r: ArtBackupResult): ArtBackupResult { last = { ...r, at: deps.now() }; return r; }

/** Owner status: how many arts exist, how many have a verified copy, the last run. */
export function artBackupStatus() {
  const cfg = deps.config();
  const candidates = listArtCandidates();
  const rows = new Map((db.prepare('SELECT * FROM art_backups').all() as Row[]).map(r => [`${r.kind}:${r.ref_id}`, r]));
  let verified = 0; let failing = 0; let pending = 0; let bytes = 0;
  const problems: { kind: ArtKind; id: number; error: string; attempts: number }[] = [];
  for (const c of candidates) {
    const r = rows.get(`${c.kind}:${c.refId}`);
    if (r?.verified_at && (!c.sha || r.sha256 === c.sha)) { verified++; bytes += Number(r.bytes) || 0; continue; }
    if (r?.error) { failing++; if (problems.length < 20) problems.push({ kind: c.kind, id: c.refId, error: r.error, attempts: Number(r.attempts) }); }
    else pending++;
  }
  const lastVerified = (db.prepare('SELECT MAX(verified_at) t FROM art_backups').get() as any)?.t;
  return {
    configured: !!cfg,
    auto: autoEnabled(),
    running,
    total: candidates.length,
    verified, pending, failing, bytes,
    lastVerifiedAt: lastVerified ? new Date(Number(lastVerified)).toISOString() : null,
    last,
    problems,
    archive: (() => { try { return archiveStatus(); } catch { return null; } })(),
  };
}

/** ART_BACKUP=0 turns off the run after each daily DB snapshot. The admin endpoint works either way. */
export const autoEnabled = (env = process.env) => !/^(0|false|no|off)$/i.test(String(env.ART_BACKUP ?? '').trim());

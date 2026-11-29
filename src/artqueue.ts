/**
 * Approval inbox and calendar for caption-less arts.
 * Approve / a due calendar slot both call publishPlainArt (Telegram, then the same file to Discord).
 * The queue lives in SQLite: a restart keeps scheduled rows and publishes them when they are due.
 * Times are Asia/Yekaterinburg (UTC+5), same clock as the captioned post queue.
 */
import { createHash } from 'node:crypto';
import { db } from './db.ts';
import { hourlyLimitResetAt, publishPlainArt, sniffImage, MAX_BYTES } from './publish.ts';
import { fmtLocal, parseLocalInput, TZ_NAME } from './schedule.ts';
import { onShutdown } from './shutdown.ts';

export const INBOX_CAP = 40;
export const QUEUE_RETRY_MS = 60_000;
export const QUEUE_MAX_ATTEMPTS = 5;
export const MISSED_SLOT_MS = 24 * 60 * 60 * 1000;
export const BLOB_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const STUCK_MS = 5 * 60_000;
const CHANNEL_CHECK = 'проверь канал, автоповтора нет';

export type InboxItem = {
  id: number; status: string; createdAt: number; runAt: number | null; when: string;
  mime: string; ext: string; note: string; error: string; attempts: number;
  publishedId: number | null; hasImage: boolean; sha: string; nextTry: number;
};

function mapRow(r: any): InboxItem {
  return {
    id: Number(r.id),
    status: String(r.status),
    createdAt: Number(r.created_at),
    runAt: r.run_at == null ? null : Number(r.run_at),
    when: r.run_at ? fmtLocal(Number(r.run_at)) : '',
    mime: String(r.mime || ''),
    ext: String(r.ext || ''),
    note: String(r.note || ''),
    error: String(r.error || ''),
    attempts: Number(r.attempts) || 0,
    publishedId: r.published_id == null ? null : Number(r.published_id),
    hasImage: !!r.has_image,
    sha: String(r.sha || '').slice(0, 12),
    nextTry: Number(r.next_try) || 0,
  };
}

export function listInbox(): { tz: string; pending: InboxItem[]; failed: InboxItem[]; scheduled: InboxItem[] } {
  const rows = db.prepare(`SELECT id, created_at, sha, mime, ext, note, status, run_at, published_id, error, attempts, next_try,
      CASE WHEN bytes IS NULL THEN 0 ELSE 1 END AS has_image
    FROM art_inbox WHERE status IN ('pending','scheduled','failed','publishing')
    ORDER BY COALESCE(run_at, created_at), id`).all() as any[];
  const all = rows.map(mapRow);
  return {
    tz: TZ_NAME,
    pending: all.filter(r => r.status === 'pending' || r.status === 'publishing'),
    failed: all.filter(r => r.status === 'failed'),
    scheduled: all.filter(r => r.status === 'scheduled'),
  };
}

export function addToInbox(bytes: Uint8Array, opts: { note?: string; filename?: string } = {})
  : { ok: true; id: number; mime: string; ext: string } | { ok: false; status: number; error: string } {
  const img = sniffImage(bytes);
  if (!bytes.length || !img) return { ok: false, status: 400, error: 'Нужна картинка JPEG, PNG или WEBP' };
  if (bytes.length > MAX_BYTES) return { ok: false, status: 413, error: 'Файл больше 10 МБ (лимит Telegram)' };
  const sha = createHash('sha256').update(bytes).digest('hex');
  const dup = db.prepare(`SELECT id FROM art_inbox WHERE sha = ? AND status IN ('pending','scheduled','publishing','failed') LIMIT 1`).get(sha) as any;
  if (dup) return { ok: false, status: 409, error: `Этот файл уже в очереди (#${dup.id})` };
  const n = Number((db.prepare(`SELECT COUNT(*) c FROM art_inbox WHERE status IN ('pending','scheduled','publishing','failed')`).get() as any).c);
  if (n >= INBOX_CAP) return { ok: false, status: 429, error: `В очереди уже ${INBOX_CAP} артов` };
  const note = String(opts.note || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const filename = String(opts.filename || '').replace(/[\\/]/g, '').slice(0, 80);
  const id = Number(db.prepare(`INSERT INTO art_inbox (created_at, sha, mime, ext, bytes, filename, note, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`).run(Date.now(), sha, img.mime, img.ext, Buffer.from(bytes), filename, note).lastInsertRowid);
  return { ok: true, id, mime: img.mime, ext: img.ext };
}

export function inboxImage(id: number): { mime: string; bytes: Uint8Array } | null {
  const r = db.prepare('SELECT mime, bytes FROM art_inbox WHERE id = ?').get(id) as any;
  if (!r?.bytes) return null;
  const bytes = r.bytes instanceof Uint8Array ? r.bytes : new Uint8Array(r.bytes);
  return { mime: String(r.mime || 'application/octet-stream'), bytes };
}

export function scheduleInbox(id: number, when: number | string, now = Date.now())
  : { ok: true; id: number; runAt: number; when: string } | { ok: false; status: number; error: string } {
  const ts = typeof when === 'number' ? when : parseLocalInput(String(when || ''));
  if (ts == null || !Number.isFinite(ts)) return { ok: false, status: 400, error: `Время в формате ГГГГ-ММ-ДДTчч:мм (${TZ_NAME}, UTC+5)` };
  if (ts <= now) return { ok: false, status: 400, error: `Время должно быть в будущем (${TZ_NAME})` };
  if (ts > now + 366 * 86_400_000) return { ok: false, status: 400, error: 'Слишком далеко: максимум год вперёд' };
  const changed = db.prepare(`UPDATE art_inbox SET status = 'scheduled', run_at = ?, next_try = 0, attempts = 0, error = '', decided_at = NULL
    WHERE id = ? AND status IN ('pending','scheduled','failed')`).run(ts, id).changes;
  if (!changed) return { ok: false, status: 404, error: 'Нельзя запланировать: арт не найден или уже опубликован' };
  return { ok: true, id, runAt: ts, when: fmtLocal(ts) };
}

/** Take a scheduled art off the calendar and back into the approval queue. */
export function cancelInbox(id: number): { ok: true; id: number } | { ok: false; status: number; error: string } {
  const changed = db.prepare(`UPDATE art_inbox SET status = 'pending', run_at = NULL, next_try = 0, attempts = 0, error = '', decided_at = NULL
    WHERE id = ? AND status = 'scheduled'`).run(id).changes;
  if (!changed) return { ok: false, status: 404, error: 'В календаре нет такого арта' };
  return { ok: true, id };
}

export function rejectInbox(id: number): { ok: true; id: number } | { ok: false; status: number; error: string } {
  const changed = db.prepare(`UPDATE art_inbox SET status = 'rejected', bytes = NULL, run_at = NULL, decided_at = ?, error = ''
    WHERE id = ? AND status IN ('pending','scheduled','failed')`).run(Date.now(), id).changes;
  if (!changed) return { ok: false, status: 404, error: 'Нельзя отклонить: арт не найден или уже опубликован' };
  return { ok: true, id };
}

async function publishFromInbox(id: number, opts: { force?: boolean; scheduler?: boolean }, now = Date.now())
  : Promise<{ ok: true; id: number; publishedId: number } | { ok: false; status: number; error: string }> {
  const allowed = opts.scheduler ? ['scheduled'] : ['pending', 'scheduled', 'failed'];
  const cur = db.prepare('SELECT * FROM art_inbox WHERE id = ?').get(id) as any;
  if (!cur || !allowed.includes(cur.status)) return { ok: false, status: 404, error: cur ? 'Этот арт уже нельзя опубликовать' : 'Арт не найден' };
  if (!cur.bytes) return { ok: false, status: 409, error: 'Файл арта уже удалён' };
  const prev = String(cur.status);
  if (db.prepare(`UPDATE art_inbox SET status = 'publishing', decided_at = ? WHERE id = ? AND status = ?`).run(now, id, prev).changes !== 1)
    return { ok: false, status: 409, error: 'Этот арт уже обрабатывается' };
  const bytes = cur.bytes instanceof Uint8Array ? cur.bytes : new Uint8Array(cur.bytes);
  const r = await publishPlainArt(bytes, { force: !!opts.force, source: opts.scheduler ? 'schedule' : 'queue' });
  if (r.ok) {
    db.prepare(`UPDATE art_inbox SET status = 'published', published_id = ?, bytes = NULL, error = '', decided_at = ? WHERE id = ?`).run(r.id, now, id);
    return { ok: true, id, publishedId: r.id };
  }
  const channelDown = r.status === 409 && /Канал не привязан|нет права/.test(r.error);
  if (opts.scheduler && channelDown) {
    db.prepare(`UPDATE art_inbox SET status = 'scheduled', error = ?, next_try = ?, decided_at = NULL WHERE id = ?`).run(r.error, now + QUEUE_RETRY_MS, id);
    return { ok: false, status: r.status, error: r.error };
  }
  // A timeout or other network failure may mean the photo already left. Do not send it again.
  if (r.uncertain) {
    const error = /проверь канал/.test(r.error) ? r.error : `${r.error} — ${CHANNEL_CHECK}`;
    db.prepare(`UPDATE art_inbox SET status = 'failed', error = ?, decided_at = ? WHERE id = ?`).run(error, now, id);
    return { ok: false, status: r.status, error };
  }
  // Telegram flood wait: retry only this, and only after retry_after.
  if (opts.scheduler && r.status === 429 && r.retryAfter) {
    const attempts = Number(cur.attempts) + 1;
    const wait = r.retryAfter * 1000;
    if (attempts >= QUEUE_MAX_ATTEMPTS)
      db.prepare(`UPDATE art_inbox SET status = 'failed', attempts = ?, error = ?, decided_at = ? WHERE id = ?`).run(attempts, r.error, now, id);
    else
      db.prepare(`UPDATE art_inbox SET status = 'scheduled', attempts = ?, error = ?, next_try = ?, decided_at = NULL WHERE id = ?`).run(attempts, r.error, now + wait, id);
    return { ok: false, status: r.status, error: r.error };
  }
  // Our own 30/hour cap: wait until a slot frees, and do not burn attempts.
  if (opts.scheduler && r.status === 429) {
    const reset = Math.max(hourlyLimitResetAt(now), now + 1000);
    db.prepare(`UPDATE art_inbox SET status = 'scheduled', error = ?, next_try = ?, decided_at = NULL WHERE id = ?`).run(r.error, reset, id);
    return { ok: false, status: r.status, error: r.error };
  }
  if (opts.scheduler) {
    db.prepare(`UPDATE art_inbox SET status = 'failed', error = ?, decided_at = ? WHERE id = ?`).run(r.error, now, id);
    return { ok: false, status: r.status, error: r.error };
  }
  const back = prev === 'failed' ? 'failed' : prev === 'scheduled' ? 'scheduled' : 'pending';
  db.prepare(`UPDATE art_inbox SET status = ?, error = ?, decided_at = NULL WHERE id = ?`).run(back, r.error, id);
  return { ok: false, status: r.status, error: r.error };
}

export function approveInbox(id: number, opts: { force?: boolean } = {}) {
  return publishFromInbox(id, { force: opts.force, scheduler: false });
}

let ticking = false;
/**
 * Publish due calendar rows and close rows left in "publishing" by a restart.
 * A restart mid-send is not retried automatically: the art may already be in the channel.
 * If the sha was recorded in published_arts, the inbox row is linked instead of failed.
 */
export async function runArtQueue(now = Date.now()): Promise<number> {
  if (ticking) return 0;
  ticking = true;
  let sent = 0;
  try {
    db.prepare(`UPDATE art_inbox SET status = 'failed', error = 'просрочено', bytes = NULL, decided_at = ?
      WHERE status = 'scheduled' AND run_at IS NOT NULL AND run_at < ?`).run(now, now - MISSED_SLOT_MS);
    db.prepare(`UPDATE art_inbox SET bytes = NULL
      WHERE status = 'failed' AND bytes IS NOT NULL AND COALESCE(decided_at, created_at) < ?`).run(now - BLOB_TTL_MS);
    const stuck = db.prepare(`SELECT id, sha, decided_at FROM art_inbox WHERE status = 'publishing' AND decided_at IS NOT NULL AND decided_at < ?`).all(now - STUCK_MS) as any[];
    for (const row of stuck) {
      const since = Number(row.decided_at) - 10_000;
      const pub = db.prepare(`SELECT id FROM published_arts WHERE sha = ? AND ts >= ? AND status = 'published' ORDER BY id DESC LIMIT 1`).get(row.sha, since) as any;
      if (pub) db.prepare(`UPDATE art_inbox SET status = 'published', published_id = ?, bytes = NULL, error = '' WHERE id = ? AND status = 'publishing'`).run(pub.id, row.id);
      else db.prepare(`UPDATE art_inbox SET status = 'failed', error = ? WHERE id = ? AND status = 'publishing'`).run('прервано при публикации (перезапуск) — проверь канал, автоповтора нет', row.id);
    }
    const due = db.prepare(`SELECT id FROM art_inbox WHERE status = 'scheduled' AND run_at <= ? AND next_try <= ? ORDER BY run_at, id LIMIT 3`).all(now, now) as any[];
    for (const row of due) {
      const r = await publishFromInbox(Number(row.id), { scheduler: true }, now);
      if (r.ok) sent++;
    }
  } finally { ticking = false; }
  return sent;
}

let timer: ReturnType<typeof setInterval> | null = null;
export function startArtScheduler(everyMs?: number) {
  if (timer) return;
  const raw = everyMs ?? Number(process.env.PUBLISH_QUEUE_MS || 20_000);
  const ms = Number.isFinite(raw) && raw >= 5_000 && raw <= 600_000 ? raw : 20_000;
  const tick = () => { runArtQueue().catch(e => console.error('[artqueue] tick error', e)); };
  timer = setInterval(tick, ms);
  timer.unref?.();
  console.log(`[artqueue] scheduler every ${ms}ms (${TZ_NAME})`);
  tick();
}
/** Stops the publish-queue timer (PR #5). Registered as a shutdown hook. */
export function stopArtScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
export const _stopArtScheduler = stopArtScheduler;
onShutdown(stopArtScheduler, 'artqueue');

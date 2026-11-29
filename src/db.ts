import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { restoreOnBoot } from './restore-boot.ts';

const dir = process.env.DATA_DIR || './data';
mkdirSync(dir, { recursive: true });
/** RESTORE_ON_BOOT=1: swap $DATA_DIR/restore/quanty.db in before the database is opened. */
export const restoredOnBoot = restoreOnBoot(dir);
export const db = new DatabaseSync(join(dir, 'quanty.db'));
db.exec(`
PRAGMA journal_mode=WAL;
PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS options (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS votes (
  user_key TEXT PRIMARY KEY,
  option_id INTEGER NOT NULL,
  user_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'todo',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS vote_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  user_key TEXT NOT NULL,
  option_id INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS vote_log_ts ON vote_log (ts);
`);

// every vote event is kept with a timestamp (the `votes` row only holds each user's current choice); backfill once
if ((db.prepare('SELECT COUNT(*) AS c FROM vote_log').get() as any).c === 0) {
  db.exec(`INSERT INTO vote_log (ts, user_key, option_id) SELECT CAST(strftime('%s', created_at) AS INTEGER) * 1000, user_key, option_id FROM votes`);
}

if ((db.prepare('SELECT COUNT(*) AS c FROM options').get() as any).c === 0) {
  const ins = db.prepare('INSERT INTO options (title, description) VALUES (?, ?)');
  ins.run('Кванти зимой', 'Снежный фон, тёплый свитер');
  ins.run('Кванти на пляже', 'Лето, море, закат');
  ins.run('Кванти в киберпанке', 'Неон, ночной город');
}

export type Option = { id: number; title: string; description: string; votes: number };

export function pollResults(): { options: Option[]; total: number } {
  const options = db.prepare(`
    SELECT o.id, o.title, o.description, COUNT(v.user_key) AS votes
    FROM options o LEFT JOIN votes v ON v.option_id = o.id
    WHERE o.active = 1 GROUP BY o.id ORDER BY o.id`).all() as any[];
  const total = options.reduce((s, o) => s + Number(o.votes), 0);
  return { options: options.map(o => ({ ...o, votes: Number(o.votes) })), total };
}

/** Canonical ballot key. community.ts points this at resolveKey so a linked Discord id votes as its Telegram id. */
let voteKey: (userKey: string) => string = k => k;
/** Other keys of the same person (the raw Discord id, or the linked Discord id of a Telegram key). Deleted on cast so one person is one row. */
let voteAliases: (userKey: string) => string[] = () => [];
export function setVoteKeyResolver(fn: (userKey: string) => string) { voteKey = fn; }
export function setVoteAliases(fn: (userKey: string) => string[]) { voteAliases = fn; }

export function myVote(userKey: string): number | null {
  const key = voteKey(userKey) || userKey;
  const keys = [key, ...voteAliases(userKey).filter(k => k && k !== key)];
  for (const k of keys) {
    const r = db.prepare('SELECT option_id FROM votes WHERE user_key = ?').get(k) as any;
    if (r) return Number(r.option_id);
  }
  return null;
}

type VoteHook = (userKey: string, optionId: number, userName: string, eventKey?: string) => void;
const voteHooks: VoteHook[] = [];
/** Subscribe to a successful vote. `eventKey` is set by multi-polls/contests so XP does not collide with the art poll. */
export const onVoteCast = (f: VoteHook) => { voteHooks.push(f); };
/** Notify onVoteCast listeners. Art-poll votes omit eventKey; other ballots pass their own idempotency key. */
export function emitVoteCast(userKey: string, optionId: number, userName = '', eventKey?: string) {
  for (const f of voteHooks) { try { f(userKey, optionId, userName, eventKey); } catch (e: any) { console.error('[vote] hook error', e?.message); } }
}

export function castVote(userKey: string, optionId: number, userName = ''): boolean {
  const key = voteKey(userKey) || userKey;
  const o = db.prepare('SELECT id FROM options WHERE id = ? AND active = 1').get(optionId);
  if (!o) return false;
  db.prepare(`INSERT INTO votes (user_key, option_id, user_name) VALUES (?, ?, ?)
    ON CONFLICT(user_key) DO UPDATE SET option_id = excluded.option_id, user_name = excluded.user_name, created_at = datetime('now')`)
    .run(key, optionId, userName);
  for (const alias of voteAliases(userKey)) {
    if (alias && alias !== key) db.prepare('DELETE FROM votes WHERE user_key = ?').run(alias);
  }
  db.prepare('INSERT INTO vote_log (ts, user_key, option_id) VALUES (?, ?, ?)').run(Date.now(), key, optionId);
  emitVoteCast(key, optionId, userName);
  return true;
}

export function addOption(title: string, description = '') {
  return Number(db.prepare('INSERT INTO options (title, description) VALUES (?, ?)').run(title, description).lastInsertRowid);
}
export function removeOption(id: number) {
  db.prepare('UPDATE options SET active = 0 WHERE id = ?').run(id);
  db.prepare('DELETE FROM votes WHERE option_id = ?').run(id);
}
export function resetVotes() { db.exec('DELETE FROM votes'); }

export const TASK_STATUSES = ['todo', 'doing', 'done'];
export function listTasks() {
  return db.prepare(`SELECT * FROM tasks ORDER BY CASE status WHEN 'doing' THEN 0 WHEN 'todo' THEN 1 ELSE 2 END, id DESC`).all();
}
export function addTask(title: string, status = 'todo') {
  return Number(db.prepare('INSERT INTO tasks (title, status) VALUES (?, ?)').run(title, status).lastInsertRowid);
}
export function updateTask(id: number, fields: { title?: string; status?: string }) {
  if (fields.title) db.prepare(`UPDATE tasks SET title = ?, updated_at = datetime('now') WHERE id = ?`).run(fields.title, id);
  if (fields.status) db.prepare(`UPDATE tasks SET status = ?, updated_at = datetime('now') WHERE id = ?`).run(fields.status, id);
}
export function deleteTask(id: number) { db.prepare('DELETE FROM tasks WHERE id = ?').run(id); }

export const OFFLINE_AFTER_MS = 3 * 60 * 1000;
export function saveHeartbeat(status: unknown) {
  db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
    .run('heartbeat', JSON.stringify({ receivedAt: new Date().toISOString(), status }));
}
export function dbHealthy(): boolean {
  try { return Number((db.prepare('SELECT 1 AS ok').get() as { ok?: number } | undefined)?.ok) === 1; }
  catch { return false; }
}
export function closeDb() {
  try { db.close(); } catch { /* already closed */ }
}

export function laptopStatus() {
  const r = db.prepare('SELECT v FROM kv WHERE k = ?').get('heartbeat') as any;
  if (!r) return { online: false, lastHeartbeat: null, status: null };
  const hb = JSON.parse(r.v);
  return { online: Date.now() - Date.parse(hb.receivedAt) < OFFLINE_AFTER_MS, lastHeartbeat: hb.receivedAt, status: hb.status };
}

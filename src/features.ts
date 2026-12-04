/**
 * Weekly vote stats, art-notification subscribers (with a rate-limited broadcaster) and the idea box.
 * Shared by Telegram, the Mini App/dashboard API and Discord.
 */
import { db, pollResults, addOption } from './db.ts';
import { tg } from './tgapi.ts';
import { awardXp } from './community.ts';
import { h } from './format.ts';
import { logError } from './net.ts';

const TZ_OFFSET_MS = 5 * 3_600_000; // Asia/Yekaterinburg
const DAY = 86_400_000;
const WD = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

db.exec(`
CREATE TABLE IF NOT EXISTS subscribers (
  user_id INTEGER PRIMARY KEY,
  created_at INTEGER NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS ideas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,            -- tg | dc
  user_key TEXT NOT NULL,
  user_name TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',   -- new | accepted | rejected
  option_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ideas_user ON ideas (user_key, created_at);
-- Admin moderation: a hidden idea is kept but never shown publicly nor offered in the weekly poll.
CREATE TABLE IF NOT EXISTS idea_hidden (idea_id INTEGER PRIMARY KEY, hidden_at INTEGER NOT NULL);
`);

// ---------- weekly stats ----------
export type Stats = {
  since: number; total: number; unique: number;
  days: { date: string; label: string; votes: number }[];
  leader: { title: string; votes: number; pct: number } | null;
  currentTotal: number;
};
/** Last 7 local days (today included). total/unique/days come from the timestamped vote log; leader from current standings. */
export function weekStats(now = Date.now()): Stats {
  const localDay = (ms: number) => Math.floor((ms + TZ_OFFSET_MS) / DAY);
  const today = localDay(now);
  const first = today - 6;
  const since = first * DAY - TZ_OFFSET_MS;
  const rows = db.prepare('SELECT ts, user_key FROM vote_log WHERE ts >= ? AND ts <= ?').all(since, now) as any[];
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date((first + i) * DAY);
    return { date: `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}`, label: WD[d.getUTCDay()], votes: 0 };
  });
  const users = new Set<string>();
  for (const r of rows) { days[localDay(r.ts) - first].votes++; users.add(r.user_key); }
  const cur = pollResults();
  const top = [...cur.options].sort((a, b) => b.votes - a.votes)[0];
  return {
    since, total: rows.length, unique: users.size, days, currentTotal: cur.total,
    leader: top && top.votes > 0 ? { title: top.title, votes: top.votes, pct: Math.round(top.votes / cur.total * 100) } : null,
  };
}
export function statsHtml(s = weekStats()): string {
  const max = Math.max(1, ...s.days.map(d => d.votes));
  const rows = s.days.map(d => { const n = Math.round(d.votes / max * 10); return `<code>${d.label} ${d.date}</code> ${'▰'.repeat(n)}${'▱'.repeat(10 - n)} <b>${d.votes}</b>`; });
  return `📊 <b>Голоса за неделю</b>\n\n🗳 Всего голосов: <b>${s.total}</b>\n👥 Участников: <b>${s.unique}</b>\n` +
    (s.leader ? `👑 Лидер: <b>${h(s.leader.title)}</b> — ${s.leader.votes} (${s.leader.pct}%)\n` : '👑 Лидера пока нет\n') + `\n${rows.join('\n')}`;
}

// ---------- subscribers ----------
function columnExists(table: string, column: string) {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some(c => c.name === column);
}
function ensureColumn(table: string, column: string, ddl: string) {
  if (!columnExists(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}
// Existing DBs already have the table from an older CREATE TABLE; add profile columns in place.
ensureColumn('subscribers', 'username', "username TEXT NOT NULL DEFAULT ''");
ensureColumn('subscribers', 'name', "name TEXT NOT NULL DEFAULT ''");
ensureColumn('subscribers', 'source', "source TEXT NOT NULL DEFAULT ''");

export type Subscriber = { user_id: number; username: string; name: string; started_at: number; source: string };
export type SubscribeProfile = { username?: string; name?: string; source?: string; now?: number };

const clip = (s: string, n: number) => s.slice(0, n);
const cleanUsername = (raw?: string) => clip(String(raw || '').trim().replace(/^@/, ''), 64);
const cleanName = (raw?: string) => clip(String(raw || '').replace(/\s+/g, ' ').trim(), 80);
const cleanSource = (raw?: string) => clip(String(raw || '').trim(), 32);

export const isSubscribed = (userId: number) => !!db.prepare('SELECT 1 FROM subscribers WHERE user_id = ?').get(userId);
export function getSubscriber(userId: number): Subscriber | null {
  const r = db.prepare('SELECT user_id, username, name, created_at, source FROM subscribers WHERE user_id = ?').get(userId) as any;
  if (!r) return null;
  return { user_id: Number(r.user_id), username: String(r.username || ''), name: String(r.name || ''), started_at: Number(r.created_at), source: String(r.source || '') };
}
/** Store or refresh a DM subscriber. First seen time (started_at) is kept. Returns true when this is a new row. */
export function subscribe(userId: number, profile?: SubscribeProfile): boolean {
  const now = profile?.now ?? Date.now();
  const username = cleanUsername(profile?.username);
  const name = cleanName(profile?.name);
  const source = cleanSource(profile?.source) || 'subscribe';
  const row = getSubscriber(userId);
  if (!row) {
    db.prepare('INSERT INTO subscribers (user_id, created_at, username, name, source) VALUES (?, ?, ?, ?, ?)').run(userId, now, username, name, source);
    return true;
  }
  db.prepare('UPDATE subscribers SET username = CASE WHEN ? != \'\' THEN ? ELSE username END, name = CASE WHEN ? != \'\' THEN ? ELSE name END, source = CASE WHEN ? != \'\' THEN ? ELSE source END WHERE user_id = ?')
    .run(username, username, name, name, source, source, userId);
  return false;
}
export function unsubscribe(userId: number): boolean {
  return db.prepare('DELETE FROM subscribers WHERE user_id = ?').run(userId).changes > 0;
}
export const subscriberCount = () => Number((db.prepare('SELECT COUNT(*) c FROM subscribers').get() as any).c);

type Api = (method: string, body?: Record<string, unknown>) => Promise<any>;
let api: Api = tg;
let sleep: (ms: number) => Promise<void> = ms => new Promise(r => setTimeout(r, ms));
export const _setApi = (f: Api) => { api = f; };
export const _setSleep = (f: (ms: number) => Promise<void>) => { sleep = f; };
export const BROADCAST_RATE_PER_SEC = 25;
const GONE = /blocked|deactivated|chat not found|kicked|user is deleted|not enough rights to send/i;

/** Send one message per subscriber, sequentially at <= 25 msg/s. 403 (bot blocked) removes the subscriber; 429 waits retry_after. */
export async function broadcast(build: (userId: number) => { method: string; body: Record<string, unknown> }): Promise<{ sent: number; removed: number; failed: number }> {
  const ids = (db.prepare('SELECT user_id FROM subscribers ORDER BY created_at').all() as any[]).map(r => Number(r.user_id));
  const res = { sent: 0, removed: 0, failed: 0 };
  const gap = Math.ceil(1000 / BROADCAST_RATE_PER_SEC);
  for (const id of ids) {
    const { method, body } = build(id);
    let r = await api(method, body);
    if (!r.ok && r.error_code === 429) { await sleep((Number(r.parameters?.retry_after) || 1) * 1000 + 200); r = await api(method, body); }
    if (r.ok) res.sent++;
    else if (r.error_code === 403 || (r.error_code === 400 && GONE.test(String(r.description)))) { unsubscribe(id); res.removed++; }
    else res.failed++;
    await sleep(gap);
  }
  console.log(`[notify] broadcast done: sent=${res.sent} removed=${res.removed} failed=${res.failed}`);
  return res;
}

// ---------- ideas ----------
export const IDEA = { min: 5, max: 200, perDay: 3, perWeek: 8 };
export type IdeaResult = { ok: true; id: number } | { ok: false; error: string };
export function addIdea(source: 'tg' | 'dc', userKey: string, userName: string, raw: string, now = Date.now()): IdeaResult {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (text.length < IDEA.min) return { ok: false, error: `Слишком коротко — опиши идею хотя бы в ${IDEA.min} символа.` };
  if (text.length > IDEA.max) return { ok: false, error: `Слишком длинно: максимум ${IDEA.max} символов (сейчас ${text.length}).` };
  const n = (since: number) => Number((db.prepare('SELECT COUNT(*) c FROM ideas WHERE user_key = ? AND created_at > ?').get(userKey, since) as any).c);
  if (n(now - DAY) >= IDEA.perDay) return { ok: false, error: `Лимит: ${IDEA.perDay} идеи в сутки. Приходи завтра 💜` };
  if (n(now - 7 * DAY) >= IDEA.perWeek) return { ok: false, error: `Лимит: ${IDEA.perWeek} идей в неделю.` };
  const mine = (db.prepare('SELECT text FROM ideas WHERE user_key = ?').all(userKey) as any[]).map(r => String(r.text).toLowerCase());
  if (mine.includes(text.toLowerCase())) return { ok: false, error: 'Такая идея от тебя уже есть 🙂' };
  const id = Number(db.prepare('INSERT INTO ideas (source, user_key, user_name, text, created_at) VALUES (?, ?, ?, ?, ?)').run(source, userKey, userName.slice(0, 80), text, now).lastInsertRowid);
  awardXp(userKey, 'idea_submitted', { eventKey: `idea:${id}`, name: userName, now });
  return { ok: true, id };
}
export const getIdea = (id: number) => db.prepare('SELECT * FROM ideas WHERE id = ?').get(id) as any;
/** Hide / restore an idea (admin). Returns false when the idea does not exist. */
export function setIdeaHidden(id: number, hidden: boolean, now = Date.now()): boolean {
  if (!getIdea(id)) return false;
  if (hidden) db.prepare('INSERT OR IGNORE INTO idea_hidden (idea_id, hidden_at) VALUES (?, ?)').run(id, now);
  else db.prepare('DELETE FROM idea_hidden WHERE idea_id = ?').run(id);
  return true;
}
export function listIdeas(limit = 50) {
  return db.prepare(`SELECT id, source, user_name, text, status, created_at, EXISTS(SELECT 1 FROM idea_hidden x WHERE x.idea_id = ideas.id) AS hidden FROM ideas ORDER BY CASE status WHEN 'new' THEN 0 ELSE 1 END, id DESC LIMIT ?`).all(limit) as any[];
}
/** Owner decision. Accepting creates a poll option. Returns the idea or null when it was already decided / missing. */
export function decideIdea(id: number, accept: boolean): { idea: any; optionId: number | null } | null {
  const idea = getIdea(id);
  if (!idea || idea.status !== 'new') return null;
  let optionId: number | null = null;
  if (accept) optionId = addOption(idea.text.slice(0, 120), `Идея от ${idea.user_name || 'участника'}`);
  db.prepare('UPDATE ideas SET status = ?, option_id = ? WHERE id = ?').run(accept ? 'accepted' : 'rejected', optionId, id);
  if (accept) awardXp(idea.user_key, 'idea_accepted', { eventKey: `idea:${id}` });
  return { idea: getIdea(id), optionId };
}
export const ideaOwnerHtml = (i: any) => `💡 <b>Новая идея арта</b> · #${i.id}\n«${h(i.text)}»\n\n👤 ${h(i.user_name || 'аноним')} · ${i.source === 'dc' ? 'Discord' : 'Telegram'}`;

// ---------- art-published hooks (Discord cross-post etc.) ----------
export type ArtInfo = { kind: 'art' | 'vote'; caption: string; fileId?: string; bytes?: Uint8Array; url: string };
type Hook = (info: ArtInfo) => Promise<void>;
const hooks: Hook[] = [];
export const onArtPublished = (f: Hook) => { hooks.push(f); };
export function emitArtPublished(info: ArtInfo) {
  for (const f of hooks) f(info).catch(e => logError('hook', e));
}

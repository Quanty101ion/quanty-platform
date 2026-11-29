/**
 * Multi-polls, idea likes and phased contests.
 * Shared ballots for the Mini App and Discord. A Telegram channel poll is a native sendPoll
 * (counts stored separately). Closing never posts a winner — the owner gets a private note.
 *
 * XP is not implemented here: ballots call emitVoteCast (community onVoteCast → awardXp 'vote'),
 * idea likes call awardXp('like_given' | 'like_received') from community.ts.
 */
import { db, emitVoteCast } from './db.ts';
import { awardXp, discordKeyFor, migrateLinkedDiscordVotes, resolveKey } from './community.ts';
import { h as escHtml } from './format.ts';

const DAY = 86_400_000;
const TZ_OFFSET_MS = 5 * 3_600_000;
const MIGRATION = '20261128_votes_ideas';

type Api = (method: string, body?: Record<string, unknown>) => Promise<any>;
export type Fail = { ok: false; error: string; status: number };
export type CloseEffect = { html: string; stopPoll?: { chatId: number; messageId: number } };
export type Viewer = { userKey?: string; reveal?: boolean };

const fail = (status: number, error: string): Fail => ({ ok: false, error, status });
const sameUser = (a: string, b: string) => !!a && !!b && resolveKey(a) === resolveKey(b);
/** Canonical id, the raw platform key, and the linked Discord id, so one person is one ballot from either side. */
function identityKeys(userKey: string): string[] {
  const key = resolveKey(userKey);
  const keys = new Set<string>();
  if (key) keys.add(key);
  if (userKey) keys.add(userKey);
  if (key.startsWith('tg:')) {
    const dc = discordKeyFor(key);
    if (dc) keys.add(dc);
  }
  return keys.size ? [...keys] : [userKey || key];
}
const inList = (keys: string[]) => keys.map(() => '?').join(',');

function columnExists(table: string, column: string) {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as any[]).some(c => c.name === column);
}
function ensureColumn(table: string, column: string, ddl: string) {
  if (!columnExists(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}

/** Idempotent. Creates new tables and adds columns; never drops or rewrites existing rows. */
export function migrate() {
  db.exec(`CREATE TABLE IF NOT EXISTS votes_migrations (
    id TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  const done = !!db.prepare('SELECT 1 FROM votes_migrations WHERE id = ?').get(MIGRATION);
  if (done) {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'contests'").get()) {
      ensureColumn('contests', 'hide_results', 'hide_results INTEGER NOT NULL DEFAULT 1');
    }
    backfillAccounts();
    return;
  }
  db.exec(`
CREATE TABLE IF NOT EXISTS polls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  multi INTEGER NOT NULL DEFAULT 0,
  max_choices INTEGER NOT NULL DEFAULT 1,
  closes_at INTEGER,
  hide_results INTEGER NOT NULL DEFAULT 0,
  block_own INTEGER NOT NULL DEFAULT 1,
  suggestions INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL,
  closed_at INTEGER,
  close_notified INTEGER NOT NULL DEFAULT 0,
  tg_poll_id TEXT,
  tg_chat_id INTEGER,
  tg_message_id INTEGER,
  tg_dropped TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS poll_options (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  poll_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  author_key TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  tg_votes INTEGER
);
CREATE TABLE IF NOT EXISTS poll_ballots (
  poll_id INTEGER NOT NULL,
  option_id INTEGER NOT NULL,
  user_key TEXT NOT NULL,
  user_name TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (poll_id, option_id, user_key)
);
CREATE INDEX IF NOT EXISTS poll_ballots_poll ON poll_ballots (poll_id);
CREATE TABLE IF NOT EXISTS accounts (
  user_key TEXT PRIMARY KEY,
  first_seen INTEGER NOT NULL,
  platform_created INTEGER
);
CREATE TABLE IF NOT EXISTS idea_votes (
  idea_id INTEGER NOT NULL,
  user_key TEXT NOT NULL,
  user_name TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (idea_id, user_key)
);
CREATE TABLE IF NOT EXISTS contests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  phase TEXT NOT NULL DEFAULT 'draft',
  jury INTEGER NOT NULL DEFAULT 0,
  audience INTEGER NOT NULL DEFAULT 1,
  submit_closes_at INTEGER,
  vote_closes_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  result_json TEXT,
  result_notified INTEGER NOT NULL DEFAULT 0,
  hide_results INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS contest_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contest_id INTEGER NOT NULL,
  user_key TEXT NOT NULL,
  user_name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'in',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS contest_jury (
  contest_id INTEGER NOT NULL,
  user_key TEXT NOT NULL,
  PRIMARY KEY (contest_id, user_key)
);
CREATE TABLE IF NOT EXISTS contest_votes (
  contest_id INTEGER NOT NULL,
  entry_id INTEGER NOT NULL,
  user_key TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (contest_id, user_key, role)
);
`);
  const hasIdeas = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ideas'").get();
  if (!hasIdeas) {
    db.exec(`CREATE TABLE ideas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL,
      user_key TEXT NOT NULL,
      user_name TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'new',
      option_id INTEGER,
      created_at INTEGER NOT NULL,
      closed_at INTEGER
    )`);
  } else ensureColumn('ideas', 'closed_at', 'closed_at INTEGER');
  db.prepare('INSERT INTO votes_migrations (id) VALUES (?)').run(MIGRATION);
  backfillAccounts();
}

/** First time we saw a user, from the vote log and the idea box. Safe to repeat. */
export function backfillAccounts() {
  const has = (name: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  if (!has('accounts')) return;
  if (has('vote_log')) db.exec(`INSERT OR IGNORE INTO accounts (user_key, first_seen) SELECT user_key, MIN(ts) FROM vote_log GROUP BY user_key`);
  if (has('ideas')) db.exec(`INSERT OR IGNORE INTO accounts (user_key, first_seen) SELECT user_key, MIN(created_at) FROM ideas GROUP BY user_key`);
}

migrate();
migrateLinkedDiscordVotes();

// ---------- accounts ----------
/** Discord snowflake → account creation time. Telegram ids are not snowflakes. */
export function discordCreatedMs(id: string): number | null {
  if (!/^\d{17,20}$/.test(id)) return null;
  try {
    const ms = Number((BigInt(id) >> 22n) + 1420070400000n);
    return Number.isFinite(ms) && ms > 1_420_070_400_000 ? ms : null;
  } catch { return null; }
}
export function minAccountAgeMs() {
  const h = Number(process.env.VOTE_MIN_ACCOUNT_AGE_HOURS ?? 0);
  return Number.isFinite(h) && h > 0 ? h * 3_600_000 : 0;
}
/** Remember the account. Does not move first_seen forward. */
export function noteAccount(userKey: string, now = Date.now(), platformCreated?: number | null) {
  if (!userKey) return;
  const row = db.prepare('SELECT first_seen, platform_created FROM accounts WHERE user_key = ?').get(userKey) as any;
  const plat = platformCreated ?? null;
  if (!row) db.prepare('INSERT INTO accounts (user_key, first_seen, platform_created) VALUES (?, ?, ?)').run(userKey, now, plat);
  else if (plat != null && row.platform_created == null) db.prepare('UPDATE accounts SET platform_created = ? WHERE user_key = ?').run(plat, userKey);
}
function accountBorn(userKey: string, now: number, platformCreated?: number | null): number {
  noteAccount(userKey, now, platformCreated);
  const row = db.prepare('SELECT first_seen, platform_created FROM accounts WHERE user_key = ?').get(userKey) as any;
  const plat = row?.platform_created != null ? Number(row.platform_created) : null;
  return plat ?? Number(row?.first_seen ?? now);
}
function ageError(userKey: string, now: number, platformCreated?: number | null): string | null {
  const need = minAccountAgeMs();
  if (need <= 0) return null;
  const born = accountBorn(userKey, now, platformCreated);
  if (now - born >= need) return null;
  const hours = Math.max(1, Math.ceil((need - (now - born)) / 3_600_000));
  return `Голосовать можно с аккаунтов старше ${need / 3_600_000} ч. Подожди ещё около ${hours} ч.`;
}

// ---------- time ----------
/** `YYYY-MM-DDTHH:mm` is Asia/Yekaterinburg, same as the post queue. Number is epoch ms. */
export function parseClosesAt(v: unknown): number | null | undefined {
  if (v == null || v === '') return null;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const s = String(v).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(s);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - TZ_OFFSET_MS;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : undefined;
}

// ---------- polls ----------
export type PollOptionView = { id: number; title: string; votes: number | null; channelVotes: number | null; authored: boolean; mine: boolean };
export type PollView = {
  id: number; title: string; description: string; multi: boolean; maxChoices: number;
  hideResults: boolean; hidden: boolean; blockOwn: boolean; suggestions: boolean;
  status: 'open' | 'closed'; closesAt: number | null; closedAt: number | null;
  total: number | null; channelTotal: number | null; myVotes: number[]; options: PollOptionView[];
};

function pollRow(id: number) { return db.prepare('SELECT * FROM polls WHERE id = ?').get(id) as any; }
function optionRows(pollId: number) {
  return db.prepare('SELECT * FROM poll_options WHERE poll_id = ? ORDER BY position, id').all(pollId) as any[];
}
function ballotCounts(pollId: number) {
  const rows = db.prepare('SELECT option_id, COUNT(*) c FROM poll_ballots WHERE poll_id = ? GROUP BY option_id').all(pollId) as any[];
  return new Map(rows.map(r => [Number(r.option_id), Number(r.c)]));
}
function myBallot(pollId: number, userKey?: string) {
  if (!userKey) return new Set<number>();
  const keys = identityKeys(userKey);
  const rows = db.prepare(`SELECT option_id FROM poll_ballots WHERE poll_id = ? AND user_key IN (${inList(keys)})`).all(pollId, ...keys) as any[];
  return new Set(rows.map(r => Number(r.option_id)));
}
export function pollView(id: number, viewer: Viewer = {}): PollView | null {
  const row = pollRow(id);
  if (!row) return null;
  const hidden = !!row.hide_results && row.status === 'open' && !viewer.reveal;
  const counts = ballotCounts(id);
  const mine = myBallot(id, viewer.userKey);
  const options = optionRows(id).map(o => ({
    id: Number(o.id), title: String(o.title),
    votes: hidden ? null : (counts.get(Number(o.id)) || 0),
    channelVotes: hidden || o.tg_votes == null ? null : Number(o.tg_votes),
    authored: sameUser(viewer.userKey || '', o.author_key),
    mine: mine.has(Number(o.id)),
  }));
  const total = hidden ? null : options.reduce((s, o) => s + (o.votes || 0), 0);
  const channelVals = options.map(o => o.channelVotes).filter((n): n is number => n != null);
  return {
    id: Number(row.id), title: row.title, description: row.description || '',
    multi: !!row.multi, maxChoices: Number(row.max_choices),
    hideResults: !!row.hide_results, hidden, blockOwn: !!row.block_own, suggestions: !!row.suggestions,
    status: row.status === 'closed' ? 'closed' : 'open',
    closesAt: row.closes_at == null ? null : Number(row.closes_at),
    closedAt: row.closed_at == null ? null : Number(row.closed_at),
    total, channelTotal: channelVals.length ? channelVals.reduce((s, n) => s + n, 0) : null,
    myVotes: [...mine], options,
  };
}
export function listPolls(viewer: Viewer = {}): PollView[] {
  const ids = (db.prepare('SELECT id FROM polls ORDER BY id DESC LIMIT 30').all() as any[]).map(r => Number(r.id));
  return ids.map(id => pollView(id, viewer)!).filter(Boolean);
}

type OptionIn = string | { title: string; authorKey?: string };
export function createPoll(input: {
  title: string; description?: string; options: OptionIn[];
  multi?: boolean; maxChoices?: number; closesAt?: number | null;
  hideResults?: boolean; blockOwn?: boolean; suggestions?: boolean;
}, now = Date.now()): { ok: true; id: number } | Fail {
  const title = String(input.title || '').trim();
  if (title.length < 1 || title.length > 300) return fail(400, 'Вопрос: от 1 до 300 символов');
  const options = (input.options || []).map(o => typeof o === 'string' ? { title: o, authorKey: '' } : { title: String(o?.title || ''), authorKey: String(o?.authorKey || '') });
  const clean = options.map(o => ({ title: o.title.trim(), authorKey: o.authorKey.trim() })).filter(o => o.title);
  if (clean.length < 2 || clean.length > 25) return fail(400, 'Нужно от 2 до 25 вариантов');
  if (clean.some(o => o.title.length > 100)) return fail(400, 'Вариант длиннее 100 символов');
  const folded = clean.map(o => o.title.toLowerCase());
  if (new Set(folded).size !== folded.length) return fail(400, 'Варианты не должны повторяться');
  const multi = !!input.multi;
  let maxChoices = multi ? Number(input.maxChoices || clean.length) : 1;
  if (!Number.isInteger(maxChoices) || maxChoices < 1 || maxChoices > clean.length) return fail(400, 'Сколько вариантов можно выбрать — от 1 до числа вариантов');
  if (!multi) maxChoices = 1;
  const closesAt = input.closesAt ?? null;
  if (closesAt != null && (!Number.isFinite(closesAt) || closesAt <= now)) return fail(400, 'Время закрытия должно быть в будущем (Екатеринбург)');
  if (closesAt != null && closesAt > now + 366 * DAY) return fail(400, 'Таймер закрытия не длиннее года');
  const id = Number(db.prepare(`INSERT INTO polls (title, description, multi, max_choices, closes_at, hide_results, block_own, suggestions, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    title, String(input.description || '').slice(0, 500), multi ? 1 : 0, maxChoices, closesAt,
    input.hideResults ? 1 : 0, input.blockOwn === false ? 0 : 1, input.suggestions ? 1 : 0, now,
  ).lastInsertRowid);
  const ins = db.prepare('INSERT INTO poll_options (poll_id, title, author_key, position) VALUES (?, ?, ?, ?)');
  clean.forEach((o, i) => ins.run(id, o.title, o.authorKey, i));
  return { ok: true, id };
}

const SUGGEST_MIN = 3;
const SUGGEST_PER_USER = 2;
export function addPollOption(pollId: number, userKey: string, userName: string, raw: string, now = Date.now()): { ok: true; poll: PollView } | Fail {
  const row = pollRow(pollId);
  if (!row) return fail(404, 'Опрос не найден');
  if (row.status !== 'open' || (row.closes_at != null && Number(row.closes_at) <= now)) return fail(409, 'Опрос закрыт');
  if (!row.suggestions) return fail(403, 'В этот опрос варианты добавляет только владелец');
  const title = String(raw || '').trim();
  if (title.length < SUGGEST_MIN || title.length > 100) return fail(400, `Вариант: от ${SUGGEST_MIN} до 100 символов`);
  const key = resolveKey(userKey);
  const existing = optionRows(pollId);
  if (existing.length >= 25) return fail(400, 'Уже 25 вариантов — это потолок');
  if (existing.some(o => String(o.title).toLowerCase() === title.toLowerCase())) return fail(400, 'Такой вариант уже есть');
  const mine = existing.filter(o => sameUser(String(o.author_key || ''), key)).length;
  if (mine >= SUGGEST_PER_USER) return fail(429, `Не больше ${SUGGEST_PER_USER} своих вариантов`);
  const pos = existing.length;
  db.prepare('INSERT INTO poll_options (poll_id, title, author_key, position) VALUES (?, ?, ?, ?)').run(pollId, title, key, pos);
  return { ok: true, poll: pollView(pollId, { userKey, reveal: false })! };
}

export function castPollVote(pollId: number, userKey: string, userName: string, optionIds: number[], now = Date.now(), platformCreated?: number | null): { ok: true; poll: PollView } | Fail {
  const key = resolveKey(userKey);
  const age = ageError(userKey, now, platformCreated);
  if (age) return fail(403, age);
  const ids = [...new Set((optionIds || []).map(n => Number(n)).filter(n => Number.isInteger(n)))];
  if (!ids.length) return fail(400, 'Выбери вариант');
  const who = identityKeys(userKey);
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = pollRow(pollId);
    if (!row) { db.exec('ROLLBACK'); return fail(404, 'Опрос не найден'); }
    if (row.status !== 'open' || (row.closes_at != null && Number(row.closes_at) <= now)) { db.exec('ROLLBACK'); return fail(409, 'Опрос закрыт'); }
    const options = optionRows(pollId);
    const allowed = new Set(options.map(o => Number(o.id)));
    if (ids.some(id => !allowed.has(id))) { db.exec('ROLLBACK'); return fail(400, 'Вариант не из этого опроса'); }
    const max = Number(row.max_choices);
    if (!row.multi && ids.length !== 1) { db.exec('ROLLBACK'); return fail(400, 'В этом опросе можно выбрать один вариант'); }
    if (ids.length > max) { db.exec('ROLLBACK'); return fail(400, `Можно выбрать не больше ${max}`); }
    if (row.block_own) {
      const authors = new Map(options.map(o => [Number(o.id), String(o.author_key || '')]));
      if (ids.some(id => sameUser(key, authors.get(id) || ''))) { db.exec('ROLLBACK'); return fail(403, 'Нельзя голосовать за свой вариант'); }
    }
    db.prepare(`DELETE FROM poll_ballots WHERE poll_id = ? AND user_key IN (${inList(who)})`).run(pollId, ...who);
    const ins = db.prepare('INSERT INTO poll_ballots (poll_id, option_id, user_key, user_name, created_at) VALUES (?, ?, ?, ?, ?)');
    for (const id of ids) ins.run(pollId, id, key, userName.slice(0, 80), now);
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw e;
  }
  emitVoteCast(key, ids[0], userName, `poll:${pollId}`);
  return { ok: true, poll: pollView(pollId, { userKey, reveal: false })! };
}

function resultsHtml(view: PollView, head: string) {
  const lines = view.options.map(o => `• ${escHtml(o.title)} — ${o.votes ?? 0}`);
  const ch = view.channelTotal != null ? `\nВ канале Telegram (отдельный счёт): ${view.channelTotal}` : '';
  return `${head}\n\n${lines.join('\n') || 'Вариантов нет'}\n\nВсего в Mini App и Discord: ${view.total ?? 0}${ch}\n\nПобедитель в канал не публикуется.`;
}
export function closePoll(id: number, now = Date.now(), fromTelegram = false): CloseEffect | null {
  const row = pollRow(id);
  if (!row || row.status === 'closed') return null;
  db.prepare(`UPDATE polls SET status = 'closed', closed_at = ?, close_notified = 1 WHERE id = ?`).run(now, id);
  const view = pollView(id, { reveal: true })!;
  const effect: CloseEffect = { html: resultsHtml(view, `🗳 <b>Опрос закрыт</b> · #${id}\n${escHtml(view.title)}`) };
  if (!fromTelegram && row.tg_chat_id && row.tg_message_id) effect.stopPoll = { chatId: Number(row.tg_chat_id), messageId: Number(row.tg_message_id) };
  return effect;
}

// ---------- ideas (likes on top of the existing moderation flow) ----------
export function enrichIdeas(ideas: any[]) {
  return ideas.map(i => {
    const votes = Number((db.prepare('SELECT COUNT(*) c FROM idea_votes WHERE idea_id = ?').get(i.id) as any).c);
    return { ...i, votes, voting: i.status === 'accepted' };
  });
}
export function listPublicIdeas(viewer: Viewer = {}) {
  const rows = db.prepare(`SELECT id, user_key, user_name, text, status, created_at, closed_at FROM ideas
    WHERE status IN ('accepted', 'closed') AND id NOT IN (SELECT idea_id FROM idea_hidden) ORDER BY id DESC LIMIT 50`).all() as any[];
  return rows.map(i => ({
    id: Number(i.id), text: String(i.text), userName: String(i.user_name || ''),
    status: String(i.status), createdAt: Number(i.created_at),
    votes: Number((db.prepare('SELECT COUNT(*) c FROM idea_votes WHERE idea_id = ?').get(i.id) as any).c),
    mine: !!(viewer.userKey && db.prepare(`SELECT 1 FROM idea_votes WHERE idea_id = ? AND user_key IN (${inList(identityKeys(viewer.userKey))})`).get(i.id, ...identityKeys(viewer.userKey))),
    own: sameUser(viewer.userKey || '', i.user_key),
  }));
}
export function voteIdea(id: number, userKey: string, userName: string, now = Date.now(), platformCreated?: number | null): { ok: true; on: boolean; votes: number } | Fail {
  const idea = db.prepare('SELECT * FROM ideas WHERE id = ?').get(id) as any;
  if (!idea) return fail(404, 'Идея не найдена');
  if (idea.status !== 'accepted') return fail(409, idea.status === 'closed' ? 'Голосование за идею закрыто' : 'Идея ещё не в голосовании');
  const key = resolveKey(userKey);
  if (sameUser(key, idea.user_key)) return fail(403, 'Нельзя голосовать за свою идею');
  const age = ageError(userKey, now, platformCreated);
  if (age) return fail(403, age);
  const who = identityKeys(userKey);
  const had = db.prepare(`SELECT 1 FROM idea_votes WHERE idea_id = ? AND user_key IN (${inList(who)})`).get(id, ...who);
  // A second tap from the same login removes the like. The linked account is the same person: it must not add a second row or toggle the first one off.
  if (had && userKey === key) db.prepare(`DELETE FROM idea_votes WHERE idea_id = ? AND user_key IN (${inList(who)})`).run(id, ...who);
  else if (!had) {
    db.prepare('INSERT INTO idea_votes (idea_id, user_key, user_name, created_at) VALUES (?, ?, ?, ?)').run(id, key, userName.slice(0, 80), now);
    awardXp(key, 'like_given', { eventKey: `like:idea:${id}`, targetUserId: idea.user_key, name: userName, now });
    awardXp(idea.user_key, 'like_received', { eventKey: `like:idea:${id}:${key}`, targetUserId: key, now });
  }
  const votes = Number((db.prepare('SELECT COUNT(*) c FROM idea_votes WHERE idea_id = ?').get(id) as any).c);
  return { ok: true, on: !!db.prepare(`SELECT 1 FROM idea_votes WHERE idea_id = ? AND user_key IN (${inList(who)})`).get(id, ...who), votes };
}
export function closeIdeaVoting(id: number, now = Date.now()): { ok: true; html: string } | Fail {
  const idea = db.prepare('SELECT * FROM ideas WHERE id = ?').get(id) as any;
  if (!idea) return fail(404, 'Идея не найдена');
  if (idea.status !== 'accepted') return fail(409, 'Голосование за эту идею не открыто');
  db.prepare(`UPDATE ideas SET status = 'closed', closed_at = ? WHERE id = ?`).run(now, id);
  const votes = Number((db.prepare('SELECT COUNT(*) c FROM idea_votes WHERE idea_id = ?').get(id) as any).c);
  const html = `💡 <b>Голосование за идею закрыто</b> · #${id}\n«${escHtml(idea.text)}»\nГолосов: ${votes}\n\nПобедитель в канал не публикуется.`;
  return { ok: true, html };
}

// ---------- contests ----------
const PHASES = ['draft', 'submit', 'vote', 'results'] as const;
export type Phase = typeof PHASES[number];
const NEXT: Record<string, Phase | undefined> = { draft: 'submit', submit: 'vote', vote: 'results' };

function contestRow(id: number) { return db.prepare('SELECT * FROM contests WHERE id = ?').get(id) as any; }
function isJury(contestId: number, userKey?: string) {
  if (!userKey) return false;
  const key = resolveKey(userKey);
  return (db.prepare('SELECT user_key FROM contest_jury WHERE contest_id = ?').all(contestId) as any[]).some(r => resolveKey(String(r.user_key)) === key);
}
function entryVotes(contestId: number, entryId: number, role: string) {
  return Number((db.prepare('SELECT COUNT(*) c FROM contest_votes WHERE contest_id = ? AND entry_id = ? AND role = ?').get(contestId, entryId, role) as any).c);
}
function tally(contestId: number, role: string) {
  const entries = db.prepare(`SELECT id, title FROM contest_entries WHERE contest_id = ? AND status = 'in' ORDER BY id`).all(contestId) as any[];
  const rows = entries.map(e => ({ entryId: Number(e.id), title: String(e.title), votes: entryVotes(contestId, e.id, role) }));
  const top = Math.max(0, ...rows.map(r => r.votes));
  return { rows, leaders: top > 0 ? rows.filter(r => r.votes === top) : [] };
}
export function contestView(id: number, viewer: Viewer = {}) {
  const row = contestRow(id);
  if (!row) return null;
  if (row.phase === 'draft' && !viewer.reveal) return null;
  const hide = row.hide_results == null ? true : !!row.hide_results;
  const showVotes = !!viewer.reveal || row.phase === 'results' || (row.phase === 'vote' && !hide);
  const entries = (db.prepare('SELECT * FROM contest_entries WHERE contest_id = ? ORDER BY id').all(id) as any[])
    .filter(e => e.status === 'in' || viewer.reveal)
    .map(e => ({
      id: Number(e.id), title: String(e.title), body: String(e.body || ''),
      authorName: String(e.user_name || ''), status: String(e.status),
      own: sameUser(viewer.userKey || '', e.user_key),
      votesAudience: showVotes || viewer.reveal ? entryVotes(id, e.id, 'audience') : null,
      votesJury: (showVotes || viewer.reveal) && row.jury ? entryVotes(id, e.id, 'jury') : null,
    }));
  const mine = (role: string) => {
    if (!viewer.userKey) return null;
    const keys = identityKeys(viewer.userKey);
    return Number((db.prepare(`SELECT entry_id FROM contest_votes WHERE contest_id = ? AND role = ? AND user_key IN (${inList(keys)})`).get(id, role, ...keys) as any)?.entry_id) || null;
  };
  let result = null;
  if (row.result_json) { try { result = JSON.parse(row.result_json); } catch { result = null; } }
  return {
    id: Number(row.id), title: row.title, description: row.description || '',
    phase: row.phase as Phase, jury: !!row.jury, audience: !!row.audience, hideResults: hide,
    submitClosesAt: row.submit_closes_at == null ? null : Number(row.submit_closes_at),
    voteClosesAt: row.vote_closes_at == null ? null : Number(row.vote_closes_at),
    entries, result,
    myAudienceVote: mine('audience'), myJuryVote: mine('jury'),
    amJury: isJury(id, viewer.userKey),
    juryKeys: viewer.reveal ? (db.prepare('SELECT user_key FROM contest_jury WHERE contest_id = ? ORDER BY user_key').all(id) as any[]).map(r => String(r.user_key)) : undefined,
    canSubmit: row.phase === 'submit' && !!viewer.userKey,
    canVote: row.phase === 'vote' && !!viewer.userKey,
  };
}
export function listContests(viewer: Viewer = {}) {
  return (db.prepare('SELECT id FROM contests ORDER BY id DESC LIMIT 20').all() as any[])
    .map(r => contestView(Number(r.id), viewer)).filter(Boolean);
}
export function createContest(input: {
  title: string; description?: string; jury?: boolean; audience?: boolean; hideResults?: boolean;
  submitClosesAt?: number | null; voteClosesAt?: number | null;
}, now = Date.now()): { ok: true; id: number } | Fail {
  const title = String(input.title || '').trim();
  if (title.length < 1 || title.length > 200) return fail(400, 'Название конкурса: от 1 до 200 символов');
  if (input.jury === false && input.audience === false) return fail(400, 'Нужно жюри, аудитория или оба');
  const id = Number(db.prepare(`INSERT INTO contests (title, description, jury, audience, hide_results, submit_closes_at, vote_closes_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    title, String(input.description || '').slice(0, 1000), input.jury ? 1 : 0, input.audience === false ? 0 : 1,
    input.hideResults === false ? 0 : 1,
    input.submitClosesAt ?? null, input.voteClosesAt ?? null, now, now,
  ).lastInsertRowid);
  return { ok: true, id };
}
export function setContestJury(id: number, userKey: string, on: boolean): { ok: true } | Fail {
  if (!contestRow(id)) return fail(404, 'Конкурс не найден');
  if (!/^(tg|dc):\d{1,25}$/.test(userKey)) return fail(400, 'Ключ жюри: tg:123 или dc:123');
  if (on) db.prepare('INSERT OR IGNORE INTO contest_jury (contest_id, user_key) VALUES (?, ?)').run(id, userKey);
  else db.prepare('DELETE FROM contest_jury WHERE contest_id = ? AND user_key = ?').run(id, userKey);
  return { ok: true };
}
function contestResultsHtml(row: any, snap: any) {
  const line = (label: string, block: any) => {
    if (!block) return '';
    if (!block.leaders?.length) return `${label}: голосов нет`;
    return `${label}: ${block.leaders.map((l: any) => `«${escHtml(l.title)}» — ${l.votes}`).join(', ')}`;
  };
  return `🏁 <b>Итоги конкурса</b> · #${row.id}\n${escHtml(row.title)}\n\n${line('Аудитория', snap.audience)}\n${line('Жюри', snap.jury)}\n\nПобедитель в канал не публикуется.`;
}
export function advanceContest(id: number, target: Phase, now = Date.now()): { ok: true; effect: CloseEffect | null } | Fail {
  const row = contestRow(id);
  if (!row) return fail(404, 'Конкурс не найден');
  if (NEXT[row.phase] !== target) return fail(409, `Сейчас фаза «${row.phase}». Дальше только «${NEXT[row.phase] || '—'}»`);
  let effect: CloseEffect | null = null;
  let resultJson: string | null = row.result_json;
  if (target === 'results') {
    const snap = {
      audience: row.audience ? tally(id, 'audience') : null,
      jury: row.jury ? tally(id, 'jury') : null,
      at: now,
    };
    resultJson = JSON.stringify(snap);
    effect = { html: contestResultsHtml(row, snap) };
  }
  db.prepare(`UPDATE contests SET phase = ?, updated_at = ?, result_json = ?, result_notified = ? WHERE id = ?`)
    .run(target, now, resultJson, effect ? 1 : row.result_notified, id);
  return { ok: true, effect };
}
export function submitEntry(contestId: number, userKey: string, userName: string, titleRaw: string, bodyRaw = '', now = Date.now()): { ok: true; id: number } | Fail {
  const row = contestRow(contestId);
  if (!row) return fail(404, 'Конкурс не найден');
  if (row.phase !== 'submit') return fail(409, 'Приём работ сейчас закрыт');
  if (row.submit_closes_at != null && Number(row.submit_closes_at) <= now) return fail(409, 'Приём работ закончился');
  const key = resolveKey(userKey);
  const title = String(titleRaw || '').trim();
  const body = String(bodyRaw || '').trim();
  if (title.length < 3 || title.length > 120) return fail(400, 'Название работы: от 3 до 120 символов');
  if (body.length > 1000) return fail(400, 'Описание длиннее 1000 символов');
  const who = identityKeys(userKey);
  const n = Number((db.prepare(`SELECT COUNT(*) c FROM contest_entries WHERE contest_id = ? AND status = 'in' AND user_key IN (${inList(who)})`).get(contestId, ...who) as any).c);
  if (n >= 3) return fail(429, 'Не больше 3 работ на человека');
  const id = Number(db.prepare(`INSERT INTO contest_entries (contest_id, user_key, user_name, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(contestId, key, userName.slice(0, 80), title, body, now).lastInsertRowid);
  return { ok: true, id };
}
export function rejectEntry(contestId: number, entryId: number): { ok: true } | Fail {
  const e = db.prepare('SELECT * FROM contest_entries WHERE id = ? AND contest_id = ?').get(entryId, contestId) as any;
  if (!e) return fail(404, 'Работа не найдена');
  db.prepare(`UPDATE contest_entries SET status = 'out' WHERE id = ?`).run(entryId);
  db.prepare('DELETE FROM contest_votes WHERE contest_id = ? AND entry_id = ?').run(contestId, entryId);
  return { ok: true };
}
export function castContestVote(contestId: number, userKey: string, userName: string, entryId: number, now = Date.now(), platformCreated?: number | null): { ok: true; role: 'audience' | 'jury' } | Fail {
  const row = contestRow(contestId);
  if (!row) return fail(404, 'Конкурс не найден');
  if (row.phase !== 'vote') return fail(409, 'Голосование ещё не идёт или уже закончилось');
  if (row.vote_closes_at != null && Number(row.vote_closes_at) <= now) return fail(409, 'Голосование закончилось');
  const entry = db.prepare(`SELECT * FROM contest_entries WHERE id = ? AND contest_id = ? AND status = 'in'`).get(entryId, contestId) as any;
  if (!entry) return fail(404, 'Работа не найдена');
  const key = resolveKey(userKey);
  if (sameUser(key, entry.user_key)) return fail(403, 'Нельзя голосовать за свою работу');
  const age = ageError(userKey, now, platformCreated);
  if (age) return fail(403, age);
  const jury = !!row.jury && isJury(contestId, key);
  const role: 'audience' | 'jury' = jury || !row.audience ? 'jury' : 'audience';
  if (role === 'jury' && !jury) return fail(403, 'Голосует только жюри');
  if (role === 'audience' && !row.audience) return fail(403, 'Голосование аудитории выключено');
  const who = identityKeys(userKey);
  db.prepare(`DELETE FROM contest_votes WHERE contest_id = ? AND role = ? AND user_key IN (${inList(who)})`).run(contestId, role, ...who);
  db.prepare('INSERT INTO contest_votes (contest_id, entry_id, user_key, role, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(contestId, entryId, key, role, now);
  emitVoteCast(key, entryId, userName, `contest:${contestId}`);
  return { ok: true, role };
}

// ---------- sweep (no channel posts) ----------
export function sweep(now = Date.now()): CloseEffect[] {
  const out: CloseEffect[] = [];
  for (const r of db.prepare(`SELECT id FROM polls WHERE status = 'open' AND closes_at IS NOT NULL AND closes_at <= ?`).all(now) as any[]) {
    const e = closePoll(Number(r.id), now);
    if (e) out.push(e);
  }
  for (const r of db.prepare(`SELECT id, phase FROM contests WHERE phase = 'submit' AND submit_closes_at IS NOT NULL AND submit_closes_at <= ?`).all(now) as any[]) {
    const a = advanceContest(Number(r.id), 'vote', now);
    if (a.ok && a.effect) out.push(a.effect);
  }
  for (const r of db.prepare(`SELECT id FROM contests WHERE phase = 'vote' AND vote_closes_at IS NOT NULL AND vote_closes_at <= ?`).all(now) as any[]) {
    const a = advanceContest(Number(r.id), 'results', now);
    if (a.ok && a.effect) out.push(a.effect);
  }
  return out;
}

// ---------- Telegram sendPoll ----------
export function membersOnlyDefault() { return process.env.POLL_MEMBERS_ONLY !== '0'; }

export function buildSendPollBody(poll: PollView, chatId: number, now = Date.now()) {
  const body: Record<string, unknown> = {
    chat_id: chatId,
    question: poll.title.slice(0, 300),
    options: poll.options.map(o => ({ text: o.title.slice(0, 100) })),
    is_anonymous: true,
    allows_multiple_answers: poll.multi && poll.maxChoices >= poll.options.length,
  };
  if (poll.hideResults) body.hide_results_until_closes = true;
  if (membersOnlyDefault()) body.members_only = true;
  if (poll.closesAt) {
    const delta = Math.floor(poll.closesAt / 1000) - Math.floor(now / 1000);
    if (delta >= 5 && delta <= 600) body.close_date = Math.floor(poll.closesAt / 1000);
  }
  return body;
}
const mentions = (desc: string, key: string) => desc.toLowerCase().includes(key.toLowerCase());
const genericParam = (desc: string) => /unsupported parameter|unknown parameter|can't parse|cannot parse|wrong type|must be a string/i.test(desc);

/** Sends sendPoll. members_only and object options may be dropped if the API rejects them. hide_results_until_closes is never dropped: a hidden poll is not published without it. */
export async function sendPollWithFallback(api: Api, chatId: number, pollId: number, now = Date.now()): Promise<{ ok: true; messageId: number; pollId: string; dropped: string[] } | Fail> {
  const poll = pollView(pollId, { reveal: true });
  if (!poll) return fail(404, 'Опрос не найден');
  if (poll.status !== 'open') return fail(409, 'Опрос уже закрыт');
  if (poll.options.length < 2 || poll.options.length > 10) return fail(400, 'В канал Telegram можно отправить от 2 до 10 вариантов');
  if (poll.multi && poll.maxChoices < poll.options.length) return fail(400, 'Telegram не ограничивает число ответов: включи выбор всех вариантов или выключи мультивыбор');
  const base = buildSendPollBody(poll, chatId, now);
  const obj = poll.options.map(o => ({ text: o.title.slice(0, 100) }));
  const str = obj.map(o => o.text);
  let body: Record<string, unknown> = { ...base, options: obj };
  const dropped: string[] = [];
  for (let i = 0; i < 4; i++) {
    const r = await api('sendPoll', body);
    if (r?.ok) {
      const messageId = Number(r.result?.message_id);
      const tgPollId = String(r.result?.poll?.id || '');
      db.prepare('UPDATE polls SET tg_poll_id = ?, tg_chat_id = ?, tg_message_id = ?, tg_dropped = ? WHERE id = ?')
        .run(tgPollId, chatId, messageId, dropped.join(','), pollId);
      const tgOpts = r.result?.poll?.options || [];
      optionRows(pollId).forEach((o, idx) => {
        if (tgOpts[idx]?.voter_count != null) db.prepare('UPDATE poll_options SET tg_votes = ? WHERE id = ?').run(Number(tgOpts[idx].voter_count), o.id);
      });
      return { ok: true, messageId, pollId: tgPollId, dropped };
    }
    const desc = String(r?.description || '');
    if (body.hide_results_until_closes != null && (mentions(desc, 'hide_results') || (genericParam(desc) && !mentions(desc, 'members_only') && !mentions(desc, 'option') && !/must be a string/i.test(desc)))) {
      return fail(400, 'Канал не скрывает результаты до закрытия (hide_results_until_closes). Опрос не опубликован, чтобы счёт не открылся раньше времени.');
    }
    if (body.members_only != null && mentions(desc, 'members_only')) {
      delete body.members_only; dropped.push('members_only'); continue;
    }
    if (Array.isArray(body.options) && body.options[0] && typeof body.options[0] === 'object' && (mentions(desc, 'option') || /must be a string/i.test(desc))) {
      body = { ...body, options: str }; dropped.push('input_poll_option'); continue;
    }
    if (genericParam(desc)) {
      if (body.hide_results_until_closes != null) return fail(400, 'Канал не скрывает результаты до закрытия (hide_results_until_closes). Опрос не опубликован, чтобы счёт не открылся раньше времени.');
      if (body.members_only != null) { delete body.members_only; dropped.push('members_only'); continue; }
      if (Array.isArray(body.options) && body.options[0] && typeof body.options[0] === 'object') {
        body = { ...body, options: str }; dropped.push('input_poll_option'); continue;
      }
    }
    return fail(400, desc || 'sendPoll failed');
  }
  return fail(400, 'sendPoll failed');
}

/** Apply a Telegram poll update (aggregate counts, close). Does not merge those votes into Mini App ballots. */
export function applyTelegramPoll(p: any, now = Date.now()): CloseEffect | null {
  if (!p?.id) return null;
  const row = db.prepare('SELECT * FROM polls WHERE tg_poll_id = ?').get(String(p.id)) as any;
  if (!row) return null;
  const opts = optionRows(row.id);
  (p.options || []).forEach((o: any, i: number) => {
    if (opts[i] && o?.voter_count != null) db.prepare('UPDATE poll_options SET tg_votes = ? WHERE id = ?').run(Number(o.voter_count), opts[i].id);
  });
  if (p.is_closed) return closePoll(Number(row.id), now, true);
  return null;
}

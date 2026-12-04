/**
 * Community: XP, levels, achievements, weekly top, Telegram<->Discord account linking.
 *
 * Public API for other features (votes, ideas, likes, ...):
 *   awardXp(userId, reason, opts?) -> AwardResult
 * userId is the shared user key: `tg:<telegram id>` or `dc:<discord id>`.
 * Discord keys that were linked to Telegram are resolved to the Telegram key automatically.
 */
import { randomInt } from 'node:crypto';
import { db, onVoteCast, setVoteAliases, setVoteKeyResolver } from './db.ts';

const DAY = 86_400_000;
const TZ_OFFSET_MS = 5 * 3_600_000; // Asia/Yekaterinburg, same as weekStats

db.exec(`
CREATE TABLE IF NOT EXISTS profiles (
  user_key TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  xp INTEGER NOT NULL DEFAULT 0,
  level INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  theme TEXT
);
CREATE TABLE IF NOT EXISTS xp_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_key TEXT NOT NULL,
  reason TEXT NOT NULL,
  amount INTEGER NOT NULL,
  event_key TEXT,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS xp_log_user_ts ON xp_log (user_key, ts);
CREATE INDEX IF NOT EXISTS xp_log_ts ON xp_log (ts);
CREATE UNIQUE INDEX IF NOT EXISTS xp_log_event ON xp_log (user_key, reason, event_key) WHERE event_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS achievements (
  user_key TEXT NOT NULL,
  code TEXT NOT NULL,
  ts INTEGER NOT NULL,
  PRIMARY KEY (user_key, code)
);
CREATE TABLE IF NOT EXISTS account_links (
  dc_key TEXT PRIMARY KEY,
  tg_key TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS xp_optout (
  user_key TEXT PRIMARY KEY,
  ts INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS account_links_tg ON account_links (tg_key);
CREATE TABLE IF NOT EXISTS link_codes (
  code TEXT PRIMARY KEY,
  tg_key TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS link_failures (
  dc_key TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS link_failures_ts ON link_failures (ts);
`);

// ---------- config ----------
export type ReasonRule = { xp: number; perDay?: number; cooldownMs?: number; title: string };
/** reason -> XP and anti-farm limits. Add new reasons here. */
export const XP_RULES: Record<string, ReasonRule> = {
  vote:            { xp: 5,  perDay: 5,  title: 'Голос' },
  idea_submitted:  { xp: 10, perDay: 3,  title: 'Идея' },
  idea_accepted:   { xp: 50,             title: 'Идею взяли в голосование' },
  like_given:      { xp: 1,  perDay: 20, cooldownMs: 5_000, title: 'Лайк' },
  like_received:   { xp: 2,  perDay: 30, title: 'Лайк твоей идее' },
  discord_message: { xp: 2,  perDay: 30, cooldownMs: 60_000, title: 'Активность в Discord' },
  tg_chat_message: { xp: 2,  perDay: 30, cooldownMs: 60_000, title: 'Активность в общем чате Telegram' }, // CHAT_XP=1
  art_reaction:    { xp: 2,  perDay: 10, title: 'Реакция на арт' },
};
/** Hard cap of XP per user per rolling 24h, across all reasons (idea_accepted is exempt). */
export const DAILY_XP_CAP = 300;
const CAP_EXEMPT = new Set(['idea_accepted']);

/** Mini App colour theme stored on the profile. `auto` follows Telegram themeParams. */
export const PROFILE_THEMES = ['auto', 'dark', 'light'] as const;
/** Themes that were removed. A stored value is read back as `auto`; new saves are rejected. */
export const LEGACY_PROFILE_THEMES: readonly string[] = ['quanty'];
export type ProfileTheme = (typeof PROFILE_THEMES)[number];
export function normalizeProfileTheme(value: unknown): ProfileTheme | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  return (PROFILE_THEMES as readonly string[]).includes(v) ? v as ProfileTheme : null;
}

/** Total XP needed to reach `level`: L2=50, L3=150, L4=300, L5=500, ... (50 * L*(L-1)/2). */
export const xpForLevel = (level: number) => 25 * level * (level - 1);
export function levelForXp(xp: number): number {
  let l = 1;
  while (xpForLevel(l + 1) <= xp) l++;
  return l;
}
export function levelProgress(xp: number) {
  const level = levelForXp(xp);
  const from = xpForLevel(level), to = xpForLevel(level + 1);
  return { level, xp, levelFrom: from, levelTo: to, pct: Math.floor((xp - from) / (to - from) * 100) };
}

export type Achievement = { code: string; title: string; icon: string; desc: string };
export const ACHIEVEMENTS: Achievement[] = [
  { code: 'first_like',      icon: '💜', title: 'Первый лайк',   desc: 'Поставить первый лайк' },
  { code: 'likes_given_10',  icon: '💗', title: '10 лайков',      desc: 'Поставить 10 лайков' },
  { code: 'likes_given_50',  icon: '💖', title: '50 лайков',      desc: 'Поставить 50 лайков' },
  { code: 'first_vote',      icon: '🗳', title: 'Первый голос',   desc: 'Проголосовать впервые' },
  { code: 'votes_10',        icon: '📮', title: 'Избиратель',     desc: '10 голосов' },
  { code: 'first_idea',      icon: '💡', title: 'Идейный',        desc: 'Предложить первую идею' },
  { code: 'idea_accepted',   icon: '🎨', title: 'Соавтор',        desc: 'Идею взяли в голосование' },
  { code: 'published',       icon: '🖼', title: 'Публикация',     desc: 'Стать автором арта в галерее' },
  { code: 'streak_3',        icon: '🔥', title: 'Серия 3 дня',    desc: 'Быть активным 3 дня подряд' },
  { code: 'streak_7',        icon: '📅', title: 'Серия 7 дней',   desc: 'Быть активным 7 дней подряд' },
  { code: 'likes_10',        icon: '💜', title: 'Любимчик',       desc: 'Получить 10 лайков' },
  { code: 'chatter_50',      icon: '💬', title: 'Душа сервера',   desc: '50 активностей в Discord' },
  { code: 'art_fan',         icon: '🖼', title: 'Ценитель',       desc: '10 реакций на арты' },
  { code: 'linked',          icon: '🔗', title: 'Везде свой',     desc: 'Связать Telegram и Discord' },
  { code: 'level_5',         icon: '⭐', title: 'Уровень 5',      desc: 'Достичь 5 уровня' },
  { code: 'level_10',        icon: '🌟', title: 'Уровень 10',     desc: 'Достичь 10 уровня' },
];
const reasonCount = (key: string, reason: string) =>
  Number((db.prepare('SELECT COUNT(*) c FROM xp_log WHERE user_key = ? AND reason = ?').get(key, reason) as any).c);

type Snap = {
  likesGiven: number; votes: number; ideas: number; acceptedIdeas: number;
  published: number; best: number; current: number;
};
let active: Snap | null = null;

type SqlArg = string | number | bigint | null;
/** Count query. Missing tables (a module not imported yet) count as zero, never throw. */
function countOf(sql: string, ...args: SqlArg[]): number {
  try { return Number((db.prepare(sql).get(...args) as { c?: number } | undefined)?.c || 0); }
  catch { return 0; }
}
function collectTimes(sql: string, args: SqlArg[], into: Set<number>) {
  try {
    for (const r of db.prepare(sql).all(...args) as { t?: number }[]) {
      const n = Number(r.t);
      if (Number.isFinite(n) && n > 0) into.add(Math.floor((n + TZ_OFFSET_MS) / DAY));
    }
  } catch { /* table not created yet */ }
}
/** Canonical key plus a linked Discord key, so activity stored before /link still counts. */
function relatedKeys(key: string): string[] {
  const keys = [key];
  if (key.startsWith('tg:')) {
    try {
      const dc = discordKeyFor(key);
      if (dc && dc !== key) keys.push(dc);
    } catch { /* account_links may not exist yet */ }
  }
  return keys;
}
function buildSnap(key: string, now: number): Snap {
  const keys = relatedKeys(key);
  const tg = /^tg:(\d+)$/.exec(key);
  const tgId = tg ? Number(tg[1]) : 0;
  let galleryLikes = tgId ? countOf('SELECT COUNT(*) c FROM gallery_likes WHERE user_id = ?', tgId) : 0;
  let ideaLikes = 0, votes = reasonCount(key, 'vote'), ideas = reasonCount(key, 'idea_submitted');
  let accepted = reasonCount(key, 'idea_accepted'), published = 0;
  const inList = keys.map(() => '?').join(',');
  votes = Math.max(
    votes,
    countOf(`SELECT COUNT(DISTINCT option_id) c FROM vote_log WHERE user_key IN (${inList})`, ...keys),
    countOf(`SELECT COUNT(DISTINCT poll_id) c FROM poll_ballots WHERE user_key IN (${inList})`, ...keys),
    countOf(`SELECT COUNT(*) c FROM votes WHERE user_key IN (${inList})`, ...keys),
  );
  ideas = Math.max(ideas, countOf(`SELECT COUNT(*) c FROM ideas WHERE user_key IN (${inList})`, ...keys));
  accepted = Math.max(accepted, countOf(`SELECT COUNT(*) c FROM ideas WHERE status IN ('accepted', 'closed') AND user_key IN (${inList})`, ...keys));
  ideaLikes = countOf(`SELECT COUNT(*) c FROM idea_votes WHERE user_key IN (${inList})`, ...keys);
  published = countOf(`SELECT COUNT(*) c FROM gallery_arts WHERE hidden = 0 AND author_key IN (${inList})`, ...keys);
  const days = new Set<number>();
  for (const k of keys) {
    collectTimes('SELECT ts AS t FROM xp_log WHERE user_key = ?', [k], days);
    collectTimes('SELECT ts AS t FROM vote_log WHERE user_key = ?', [k], days);
    collectTimes('SELECT created_at AS t FROM ideas WHERE user_key = ?', [k], days);
    collectTimes('SELECT created_at AS t FROM idea_votes WHERE user_key = ?', [k], days);
    collectTimes('SELECT created_at AS t FROM poll_ballots WHERE user_key = ?', [k], days);
  }
  if (tgId) collectTimes('SELECT created_at AS t FROM gallery_likes WHERE user_id = ?', [tgId], days);
  const sorted = [...days].sort((a, b) => a - b);
  let best = 0, run = 0, prev = Number.NaN;
  for (const d of sorted) {
    run = d === prev + 1 ? run + 1 : 1;
    prev = d;
    if (run > best) best = run;
  }
  const today = Math.floor((now + TZ_OFFSET_MS) / DAY);
  let current = 0;
  if (sorted.length) {
    const last = sorted[sorted.length - 1];
    if (last === today || last === today - 1) {
      current = 1;
      for (let i = sorted.length - 1; i > 0 && sorted[i] === sorted[i - 1] + 1; i--) current++;
    }
  }
  return {
    likesGiven: Math.max(reasonCount(key, 'like_given'), galleryLikes + ideaLikes),
    votes, ideas, acceptedIdeas: accepted, published, best, current,
  };
}
function metric(key: string): Snap {
  return active ?? buildSnap(key, Date.now());
}
/** Current streak (alive today or yesterday, Yekaterinburg) and the best run ever. */
export function activityStreak(userId: string, now = Date.now()) {
  const s = buildSnap(resolveKey(userId), now);
  return { current: s.current, best: s.best };
}

const RULES: Record<string, (key: string, level: number) => boolean> = {
  first_like: k => metric(k).likesGiven >= 1,
  likes_given_10: k => metric(k).likesGiven >= 10,
  likes_given_50: k => metric(k).likesGiven >= 50,
  first_vote: k => metric(k).votes >= 1,
  votes_10: k => metric(k).votes >= 10,
  first_idea: k => metric(k).ideas >= 1,
  idea_accepted: k => metric(k).acceptedIdeas >= 1,
  published: k => metric(k).published >= 1,
  streak_3: k => metric(k).best >= 3,
  streak_7: k => metric(k).best >= 7,
  likes_10: k => reasonCount(k, 'like_received') >= 10,
  chatter_50: k => reasonCount(k, 'discord_message') >= 50,
  art_fan: k => reasonCount(k, 'art_reaction') >= 10,
  linked: k => !!db.prepare('SELECT 1 FROM account_links WHERE tg_key = ?').get(k),
  level_5: (_k, l) => l >= 5,
  level_10: (_k, l) => l >= 10,
};

// ---------- hooks ----------
export type LevelUpEvent = { userKey: string; level: number; prevLevel: number; xp: number };
const levelHooks: ((e: LevelUpEvent) => void | Promise<void>)[] = [];
/** Called after a level change (e.g. Discord role sync). Errors are logged, never thrown into awardXp. */
export const onLevelUp = (f: (e: LevelUpEvent) => void | Promise<void>) => { levelHooks.push(f); };
function emitLevelUp(e: LevelUpEvent) {
  for (const f of levelHooks) { try { Promise.resolve(f(e)).catch(err => console.error('[xp] levelUp hook', err?.message)); } catch (err: any) { console.error('[xp] levelUp hook', err?.message); } }
}

// ---------- identity ----------
/** Canonical key: a linked `dc:` key maps to its `tg:` key. */
export function resolveKey(userKey: string): string {
  const k = String(userKey || '').trim();
  if (k.startsWith('dc:')) {
    const r = db.prepare('SELECT tg_key FROM account_links WHERE dc_key = ?').get(k) as any;
    if (r) return String(r.tg_key);
  }
  return k;
}
export const discordKeyFor = (tgKey: string): string | null =>
  ((db.prepare('SELECT dc_key FROM account_links WHERE tg_key = ?').get(tgKey) as any)?.dc_key) ?? null;
const VALID_KEY = /^(tg|dc):\d{1,25}$/;

function ensureProfile(key: string, name: string, now: number) {
  db.prepare('INSERT OR IGNORE INTO profiles (user_key, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(key, name.slice(0, 80), now, now);
  if (name) db.prepare("UPDATE profiles SET name = ? WHERE user_key = ? AND name != ?").run(name.slice(0, 80), key, name.slice(0, 80));
}

// ---------- awardXp ----------
export type AwardOptions = {
  /** Idempotency key: the same (user, reason, eventKey) is awarded at most once, ever. E.g. `idea:42`, `like:idea:42`. */
  eventKey?: string;
  /** Owner of the content the action targets (for like_given etc.). Actions on your own content give no XP. */
  targetUserId?: string;
  /** Display name to store on the profile. */
  name?: string;
  /** For tests. */
  now?: number;
};
export type AwardResult = {
  ok: boolean;
  /** XP actually added (0 when blocked). */
  awarded: number;
  /** Why nothing was awarded. */
  blocked?: 'unknown_reason' | 'bad_user' | 'opted_out' | 'self' | 'duplicate' | 'cooldown' | 'reason_daily_cap' | 'daily_cap' | 'db_error';
  userKey: string;
  xp: number;
  level: number;
  leveledUp: boolean;
  newAchievements: Achievement[];
};

/**
 * Award XP for one community action. Safe to call for every event: duplicates, cooldowns and daily caps are
 * enforced here, and it never throws for normal input. Synchronous (node:sqlite), so callers can ignore the result.
 */
export function awardXp(userId: string, reason: string, opts: AwardOptions = {}): AwardResult {
  const now = opts.now ?? Date.now();
  const key = resolveKey(userId);
  const base = (blocked: AwardResult['blocked']): AwardResult => {
    let p: ReturnType<typeof getProfileRow> = null;
    try { p = getProfileRow(key); } catch {} // never throw from awardXp, even with a broken DB
    return { ok: false, awarded: 0, blocked, userKey: key, xp: p?.xp ?? 0, level: p?.level ?? 1, leveledUp: false, newAchievements: [] };
  };
  const rule = XP_RULES[reason];
  if (!rule) return base('unknown_reason');
  if (!VALID_KEY.test(key)) return base('bad_user');
  if (isXpOptedOut(key)) return base('opted_out');
  if (opts.targetUserId && resolveKey(opts.targetUserId) === key) return base('self');
  const eventKey = opts.eventKey ? String(opts.eventKey).slice(0, 200) : null;

  // All limit checks and the insert run in one IMMEDIATE transaction, so concurrent calls can't both pass a limit.
  let prevLevel = 1, xp = 0, level = 1, amount = rule.xp;
  let blocked: AwardResult['blocked'] | null = null;
  try {
    db.exec('BEGIN IMMEDIATE');
  } catch (e: any) {
    console.error('[xp] begin failed', e?.message);
    return base('db_error');
  }
  try {
    if (isXpOptedOut(key)) blocked = 'opted_out';
    else if (eventKey && db.prepare('SELECT 1 FROM xp_log WHERE user_key = ? AND reason = ? AND event_key = ?').get(key, reason, eventKey)) blocked = 'duplicate';
    if (!blocked && rule.cooldownMs) {
      const last = db.prepare('SELECT MAX(ts) t FROM xp_log WHERE user_key = ? AND reason = ?').get(key, reason) as any;
      if (last?.t != null && now - Number(last.t) < rule.cooldownMs) blocked = 'cooldown';
    }
    if (!blocked && rule.perDay) {
      const n = Number((db.prepare('SELECT COUNT(*) c FROM xp_log WHERE user_key = ? AND reason = ? AND ts > ?').get(key, reason, now - DAY) as any).c);
      if (n >= rule.perDay) blocked = 'reason_daily_cap';
    }
    if (!blocked && !CAP_EXEMPT.has(reason)) {
      const today = Number((db.prepare(`SELECT COALESCE(SUM(amount), 0) s FROM xp_log WHERE user_key = ? AND ts > ? AND reason NOT IN (${[...CAP_EXEMPT].map(() => '?').join(',')})`).get(key, now - DAY, ...CAP_EXEMPT) as any).s);
      amount = Math.min(amount, DAILY_XP_CAP - today);
      if (amount <= 0) blocked = 'daily_cap';
    }
    if (blocked) { db.exec('ROLLBACK'); return base(blocked); }
    ensureProfile(key, opts.name || '', now);
    db.prepare('INSERT INTO xp_log (user_key, reason, amount, event_key, ts) VALUES (?, ?, ?, ?, ?)').run(key, reason, amount, eventKey, now);
    const p = getProfileRow(key)!;
    prevLevel = p.level;
    xp = p.xp + amount;
    level = levelForXp(xp);
    db.prepare('UPDATE profiles SET xp = ?, level = ?, updated_at = ? WHERE user_key = ?').run(xp, level, now, key);
    db.exec('COMMIT');
  } catch (e: any) {
    try { db.exec('ROLLBACK'); } catch {}
    if (/UNIQUE/i.test(String(e?.message))) return base('duplicate');
    console.error(`[xp] award failed (${reason}):`, e?.message);
    return base('db_error');
  }
  const newAchievements = checkAchievements(key, level, now);
  const leveledUp = level > prevLevel;
  if (leveledUp) emitLevelUp({ userKey: key, level, prevLevel, xp });
  return { ok: true, awarded: amount, userKey: key, xp, level, leveledUp, newAchievements };
}

function getProfileRow(key: string): { user_key: string; name: string; xp: number; level: number } | null {
  const r = db.prepare('SELECT user_key, name, xp, level FROM profiles WHERE user_key = ?').get(key) as any;
  return r ? { user_key: r.user_key, name: r.name, xp: Number(r.xp), level: Number(r.level) } : null;
}

/**
 * Grant every achievement the user already earned. INSERT OR IGNORE, so a second call
 * (or a repeated profile open) does not duplicate rows and returns only the new ones.
 */
export function checkAchievements(key: string, level: number, now = Date.now()): Achievement[] {
  const prev = active;
  active = buildSnap(key, now);
  try {
    const have = new Set((db.prepare('SELECT code FROM achievements WHERE user_key = ?').all(key) as any[]).map(r => r.code));
    const got: Achievement[] = [];
    for (const a of ACHIEVEMENTS) {
      if (have.has(a.code) || !RULES[a.code]?.(key, level)) continue;
      if (db.prepare('INSERT OR IGNORE INTO achievements (user_key, code, ts) VALUES (?, ?, ?)').run(key, a.code, now).changes) got.push(a);
    }
    return got;
  } finally { active = prev; }
}

// ---------- opt-out ----------
export const isXpOptedOut = (userId: string) => !!db.prepare('SELECT 1 FROM xp_optout WHERE user_key = ?').get(resolveKey(userId));
/** Opt out of XP: no new XP, hidden from boards. Existing XP is kept and returns when the user opts back in. */
export function setXpOptOut(userId: string, off: boolean, now = Date.now()): boolean {
  const key = resolveKey(userId);
  if (!VALID_KEY.test(key)) return false;
  if (off) db.prepare('INSERT OR IGNORE INTO xp_optout (user_key, ts) VALUES (?, ?)').run(key, now);
  else db.prepare('DELETE FROM xp_optout WHERE user_key = ?').run(key);
  return true;
}

// ---------- theme ----------
export function profileTheme(userId: string): ProfileTheme | null {
  const key = resolveKey(userId);
  const r = db.prepare('SELECT theme FROM profiles WHERE user_key = ?').get(key) as { theme?: unknown } | undefined;
  if (typeof r?.theme === 'string' && LEGACY_PROFILE_THEMES.includes(r.theme.trim())) return 'auto';
  return normalizeProfileTheme(r?.theme);
}
/** Save a theme. Returns null for a bad user or a value outside auto|dark|light, and does not overwrite. */
export function setProfileTheme(userId: string, theme: unknown, now = Date.now()): ProfileTheme | null {
  const key = resolveKey(userId);
  if (!VALID_KEY.test(key)) return null;
  const next = normalizeProfileTheme(theme);
  if (!next) return null;
  ensureProfile(key, '', now);
  db.prepare('UPDATE profiles SET theme = ?, updated_at = ? WHERE user_key = ?').run(next, now, key);
  return next;
}

// ---------- reads ----------
/** Start of the current local week (Monday 00:00 Asia/Yekaterinburg) in ms. */
export function weekStart(now = Date.now()): number {
  const localDay = Math.floor((now + TZ_OFFSET_MS) / DAY);
  const wd = (new Date(localDay * DAY).getUTCDay() + 6) % 7; // 0 = Monday
  return (localDay - wd) * DAY - TZ_OFFSET_MS;
}

export function getProfile(userId: string, now = Date.now()) {
  const key = resolveKey(userId);
  const p = getProfileRow(key);
  const xp = p?.xp ?? 0;
  const progress = levelProgress(xp);
  try { checkAchievements(key, progress.level, now); }
  catch (e: any) { console.error('[xp] achievements', e?.message); }
  const ach = new Map((db.prepare('SELECT code, ts FROM achievements WHERE user_key = ?').all(key) as any[]).map(r => [r.code, Number(r.ts)]));
  const weekXp = Number((db.prepare('SELECT COALESCE(SUM(amount), 0) s FROM xp_log WHERE user_key = ? AND ts >= ?').get(key, weekStart(now)) as any).s);
  const streak = activityStreak(key, now);
  return {
    userKey: key, name: p?.name ?? '', ...progress, weekXp, streak,
    theme: profileTheme(key),
    optedOut: isXpOptedOut(key),
    linkedDiscord: key.startsWith('tg:') ? !!discordKeyFor(key) : false,
    achievements: ACHIEVEMENTS.map(a => ({ ...a, unlocked: ach.has(a.code), at: ach.get(a.code) ?? null })),
  };
}

/** Top by XP earned since Monday 00:00 (Yekaterinburg). Names only, no ids. */
export function weeklyTop(limit = 10, now = Date.now()) {
  const rows = db.prepare(`
    SELECT l.user_key, COALESCE(p.name, '') name, COALESCE(p.level, 1) level, SUM(l.amount) week_xp
    FROM xp_log l LEFT JOIN profiles p ON p.user_key = l.user_key
    WHERE l.ts >= ? AND l.ts < ? AND l.user_key NOT IN (SELECT user_key FROM xp_optout)
    GROUP BY l.user_key ORDER BY week_xp DESC, MIN(l.ts) ASC LIMIT ?`).all(weekStart(now), weekStart(now) + 7 * DAY, limit) as any[];
  return rows.map((r, i) => ({ place: i + 1, userKey: String(r.user_key), name: r.name || 'Участник', level: Number(r.level), weekXp: Number(r.week_xp) }));
}
/** All-time board by total XP. */
export function allTimeTop(limit = 10) {
  const rows = db.prepare(`SELECT user_key, name, level, xp FROM profiles WHERE xp > 0 AND user_key NOT IN (SELECT user_key FROM xp_optout)
    ORDER BY xp DESC, created_at ASC LIMIT ?`).all(limit) as any[];
  return rows.map((r, i) => ({ place: i + 1, userKey: String(r.user_key), name: r.name || 'Участник', level: Number(r.level), xp: Number(r.xp) }));
}
/** Champion of the PREVIOUS week (top of last Mon..Sun), or null. Used for the rotating "champion of the week" role. */
export function lastWeekChampion(now = Date.now()) {
  const prev = weekStart(now) - 1;
  return weeklyTop(1, prev)[0] ?? null;
}

// ---------- account linking (Telegram <-> Discord) ----------
const LINK_TTL = 10 * 60_000;
/** One-time 6-digit code for `/link` in Discord. Valid 10 minutes; a new code replaces the old one. */
export function createLinkCode(tgKey: string, now = Date.now()): string {
  if (!/^tg:\d+$/.test(tgKey)) throw new Error('tg key expected');
  db.prepare('DELETE FROM link_codes WHERE tg_key = ? OR expires_at < ?').run(tgKey, now);
  let code = '';
  for (let i = 0; i < 5; i++) {
    code = String(randomInt(100000, 1000000));
    if (!db.prepare('SELECT 1 FROM link_codes WHERE code = ?').get(code)) break;
  }
  db.prepare('INSERT INTO link_codes (code, tg_key, expires_at) VALUES (?, ?, ?)').run(code, tgKey, now + LINK_TTL);
  return code;
}

export type LinkResult = { ok: true; tgKey: string; mergedXp: number } | { ok: false; error: string };
const LINK_FAIL_WINDOW = 10 * 60_000;
/** Wrong codes allowed per Discord user per window; after that /link is refused until the window passes. */
export const LINK_MAX_FAILS_PER_USER = 5;
/** Wrong codes across all users per window; after that every pending code is burned (brute-force protection). */
export const LINK_MAX_FAILS_GLOBAL = 30;

function linkFailed(dcKey: string, now: number): string {
  db.prepare('DELETE FROM link_failures WHERE ts < ?').run(now - LINK_FAIL_WINDOW);
  db.prepare('INSERT INTO link_failures (dc_key, ts) VALUES (?, ?)').run(dcKey, now);
  const mine = Number((db.prepare('SELECT COUNT(*) c FROM link_failures WHERE dc_key = ? AND ts >= ?').get(dcKey, now - LINK_FAIL_WINDOW) as any).c);
  const all = Number((db.prepare('SELECT COUNT(*) c FROM link_failures WHERE ts >= ?').get(now - LINK_FAIL_WINDOW) as any).c);
  if (all >= LINK_MAX_FAILS_GLOBAL) {
    db.prepare('DELETE FROM link_codes').run();
    console.warn('[link] too many wrong codes overall - all pending link codes were burned');
  }
  if (mine >= LINK_MAX_FAILS_PER_USER) return 'Слишком много неверных кодов. Попробуй через 10 минут с новым кодом из Telegram: /link';
  return 'Код не найден или истёк. Получи новый в Telegram: /link';
}
const xpSum = (key: string) => Number((db.prepare('SELECT COALESCE(SUM(amount), 0) s FROM xp_log WHERE user_key = ?').get(key) as any).s);

/** Link a Discord account with the code from Telegram. Discord XP/history/achievements/opt-out are merged into the Telegram profile. */
export function linkDiscord(dcKey: string, rawCode: string, now = Date.now()): LinkResult {
  if (!/^dc:\d+$/.test(dcKey)) return { ok: false, error: 'Некорректный аккаунт Discord.' };
  const fails = Number((db.prepare('SELECT COUNT(*) c FROM link_failures WHERE dc_key = ? AND ts >= ?').get(dcKey, now - LINK_FAIL_WINDOW) as any).c);
  if (fails >= LINK_MAX_FAILS_PER_USER) return { ok: false, error: 'Слишком много неверных кодов. Попробуй через 10 минут с новым кодом из Telegram: /link' };
  const code = String(rawCode || '').replace(/\D/g, '');
  const row = db.prepare('SELECT tg_key, expires_at FROM link_codes WHERE code = ?').get(code) as any;
  if (!row || Number(row.expires_at) < now) return { ok: false, error: linkFailed(dcKey, now) };
  const tgKey = String(row.tg_key);
  let mergedXp = 0, total = 0, prevLevel = 1;
  db.exec('BEGIN IMMEDIATE');
  try {
    // re-check inside the transaction (a parallel /link may have won)
    const again = db.prepare('SELECT tg_key, expires_at FROM link_codes WHERE code = ?').get(code) as any;
    if (!again || Number(again.expires_at) < now) { db.exec('ROLLBACK'); return { ok: false, error: 'Код не найден или истёк. Получи новый в Telegram: /link' }; }
    if (db.prepare('SELECT 1 FROM account_links WHERE dc_key = ?').get(dcKey)) { db.exec('ROLLBACK'); return { ok: false, error: 'Этот Discord уже связан с Telegram.' }; }
    if (db.prepare('SELECT 1 FROM account_links WHERE tg_key = ?').get(tgKey)) { db.exec('ROLLBACK'); return { ok: false, error: 'Этот Telegram уже связан с другим Discord.' }; }
    db.prepare('DELETE FROM link_codes WHERE code = ?').run(code);
    db.prepare('INSERT INTO account_links (dc_key, tg_key, ts) VALUES (?, ?, ?)').run(dcKey, tgKey, now);
    ensureProfile(tgKey, '', now);
    prevLevel = getProfileRow(tgKey)!.level;
    const before = xpSum(tgKey);
    // move history; on duplicate events keep the Telegram one
    db.prepare('UPDATE OR IGNORE xp_log SET user_key = ? WHERE user_key = ?').run(tgKey, dcKey);
    db.prepare('DELETE FROM xp_log WHERE user_key = ?').run(dcKey);
    db.prepare('INSERT OR IGNORE INTO achievements (user_key, code, ts) SELECT ?, code, ts FROM achievements WHERE user_key = ?').run(tgKey, dcKey);
    db.prepare('DELETE FROM achievements WHERE user_key = ?').run(dcKey);
    // an opt-out made on either side survives the link
    db.prepare('INSERT OR IGNORE INTO xp_optout (user_key, ts) SELECT ?, ts FROM xp_optout WHERE user_key = ?').run(tgKey, dcKey);
    db.prepare('DELETE FROM xp_optout WHERE user_key = ?').run(dcKey);
    const dc = getProfileRow(dcKey);
    total = xpSum(tgKey);
    mergedXp = total - before; // what really moved over (duplicate events are not counted)
    db.prepare(`UPDATE profiles SET xp = ?, level = ?, name = CASE WHEN name = '' THEN ? ELSE name END,
      theme = COALESCE(theme, (SELECT p2.theme FROM profiles p2 WHERE p2.user_key = ?)),
      updated_at = ? WHERE user_key = ?`)
      .run(total, levelForXp(total), dc?.name ?? '', dcKey, now, tgKey);
    db.prepare('DELETE FROM profiles WHERE user_key = ?').run(dcKey);
    mergeLinkedVoteKeys(dcKey, tgKey);
    db.exec('COMMIT');
  } catch (e: any) {
    try { db.exec('ROLLBACK'); } catch {}
    console.error('[link] failed', e?.message);
    return { ok: false, error: 'Не получилось связать аккаунты, попробуй ещё раз.' };
  }
  const level = levelForXp(total);
  checkAchievements(tgKey, level, now);
  // always emitted: syncs level roles for the freshly linked Discord account (announce only when the level really grew)
  emitLevelUp({ userKey: tgKey, level, prevLevel, xp: total });
  return { ok: true, tgKey, mergedXp };
}

// ---------- Discord level roles ----------
/** DISCORD_LEVEL_ROLES="5:123456789012345678,10:234...,20:345..." -> sorted [{level, roleId}]. */
export function parseLevelRoles(raw = process.env.DISCORD_LEVEL_ROLES || ''): { level: number; roleId: string }[] {
  return raw.split(',').map(s => s.trim()).filter(Boolean).map(s => {
    const [l, r] = s.split(':').map(x => x.trim());
    return { level: Number(l), roleId: r };
  }).filter(x => Number.isInteger(x.level) && x.level > 0 && /^\d{5,25}$/.test(x.roleId || '')).sort((a, b) => a.level - b.level);
}
/** Which level roles to add/remove for a member: only the highest reached tier is kept. */
export function rolePlan(level: number, currentRoleIds: string[], tiers = parseLevelRoles()) {
  const target = [...tiers].reverse().find(t => level >= t.level)?.roleId ?? null;
  const tierIds = new Set(tiers.map(t => t.roleId));
  const cur = new Set(currentRoleIds);
  return {
    add: target && !cur.has(target) ? [target] : [],
    remove: [...cur].filter(id => tierIds.has(id) && id !== target),
  };
}

// ---------- text ----------
export const bar10 = (pct: number) => '▰'.repeat(Math.round(pct / 10)) + '▱'.repeat(10 - Math.round(pct / 10));
export function profileText(userId: string): string {
  const p = getProfile(userId);
  const got = p.achievements.filter(a => a.unlocked);
  return `Уровень ${p.level} · ${p.xp} XP\n${bar10(p.pct)} ${p.xp - p.levelFrom}/${p.levelTo - p.levelFrom} до ${p.level + 1}\nЗа неделю: ${p.weekXp} XP\nСерия: ${p.streak.current} дн.\n` +
    `Достижения (${got.length}/${p.achievements.length}): ${got.length ? got.map(a => a.icon + ' ' + a.title).join(', ') : 'пока нет'}`;
}

// ---------- built-in XP sources ----------
// Votes: XP once per (user, eventKey). The art poll uses `option:<id>`; multi-polls and contests pass their own key
// so a poll option id cannot collide with an art-poll option id. Daily cap still applies.
onVoteCast((userKey, optionId, userName, eventKey) => { awardXp(userKey, 'vote', { eventKey: eventKey || `option:${optionId}`, name: userName }); });

function tableExists(name: string) {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name);
}

/**
 * Move one linked Discord account's ballots onto its Telegram key.
 * The shared tally is the Telegram key: one person, one current choice.
 * If both sides already voted, the newer art-poll choice wins; poll/idea/contest
 * rows that already exist on Telegram are kept and the Discord copies are dropped.
 * Safe to run again: a second pass finds no `dc:` rows for this link.
 */
export function mergeLinkedVoteKeys(dcKey: string, tgKey: string): number {
  if (!/^dc:\d{1,25}$/.test(dcKey) || !/^tg:\d{1,25}$/.test(tgKey)) return 0;
  let n = 0;
  const add = (changes: number | bigint) => { n += Number(changes); };
  if (tableExists('votes')) {
    const dc = db.prepare('SELECT option_id, user_name, created_at FROM votes WHERE user_key = ?').get(dcKey) as { option_id: number; user_name: string; created_at: string } | undefined;
    const tg = db.prepare('SELECT option_id, user_name, created_at FROM votes WHERE user_key = ?').get(tgKey) as { option_id: number; user_name: string; created_at: string } | undefined;
    if (dc && tg) {
      if (String(dc.created_at) > String(tg.created_at)) {
        add(db.prepare('UPDATE votes SET option_id = ?, user_name = ?, created_at = ? WHERE user_key = ?').run(dc.option_id, dc.user_name, dc.created_at, tgKey).changes);
      }
      add(db.prepare('DELETE FROM votes WHERE user_key = ?').run(dcKey).changes);
    } else if (dc) {
      add(db.prepare('UPDATE votes SET user_key = ? WHERE user_key = ?').run(tgKey, dcKey).changes);
    }
  }
  if (tableExists('vote_log')) add(db.prepare('UPDATE vote_log SET user_key = ? WHERE user_key = ?').run(tgKey, dcKey).changes);
  if (tableExists('poll_ballots')) {
    for (const p of db.prepare('SELECT DISTINCT poll_id FROM poll_ballots WHERE user_key = ?').all(dcKey) as { poll_id: number }[]) {
      const tgHas = db.prepare('SELECT 1 FROM poll_ballots WHERE poll_id = ? AND user_key = ?').get(p.poll_id, tgKey);
      if (tgHas) add(db.prepare('DELETE FROM poll_ballots WHERE poll_id = ? AND user_key = ?').run(p.poll_id, dcKey).changes);
      else add(db.prepare('UPDATE poll_ballots SET user_key = ? WHERE poll_id = ? AND user_key = ?').run(tgKey, p.poll_id, dcKey).changes);
    }
  }
  if (tableExists('idea_votes')) {
    for (const r of db.prepare('SELECT idea_id FROM idea_votes WHERE user_key = ?').all(dcKey) as { idea_id: number }[]) {
      const tgHas = db.prepare('SELECT 1 FROM idea_votes WHERE idea_id = ? AND user_key = ?').get(r.idea_id, tgKey);
      if (tgHas) add(db.prepare('DELETE FROM idea_votes WHERE idea_id = ? AND user_key = ?').run(r.idea_id, dcKey).changes);
      else add(db.prepare('UPDATE idea_votes SET user_key = ? WHERE idea_id = ? AND user_key = ?').run(tgKey, r.idea_id, dcKey).changes);
    }
  }
  if (tableExists('contest_votes')) {
    for (const r of db.prepare('SELECT contest_id, role FROM contest_votes WHERE user_key = ?').all(dcKey) as { contest_id: number; role: string }[]) {
      const tgHas = db.prepare('SELECT 1 FROM contest_votes WHERE contest_id = ? AND role = ? AND user_key = ?').get(r.contest_id, r.role, tgKey);
      if (tgHas) add(db.prepare('DELETE FROM contest_votes WHERE contest_id = ? AND role = ? AND user_key = ?').run(r.contest_id, r.role, dcKey).changes);
      else add(db.prepare('UPDATE contest_votes SET user_key = ? WHERE contest_id = ? AND role = ? AND user_key = ?').run(tgKey, r.contest_id, r.role, dcKey).changes);
    }
  }
  if (tableExists('gallery_likes') && (db.prepare(`PRAGMA table_info(gallery_likes)`).all() as { name: string }[]).some(c => c.name === 'user_key')) {
    const tgId = Number(tgKey.slice(3));
    for (const r of db.prepare('SELECT art_id, user_id FROM gallery_likes WHERE user_key = ?').all(dcKey) as { art_id: number; user_id: number }[]) {
      const sameRow = Number(r.user_id) === tgId;
      const tgHas = db.prepare('SELECT 1 FROM gallery_likes WHERE art_id = ? AND user_id = ?').get(r.art_id, tgId);
      if (tgHas && !sameRow) add(db.prepare('DELETE FROM gallery_likes WHERE art_id = ? AND user_key = ?').run(r.art_id, dcKey).changes);
      else if (!sameRow) add(db.prepare('UPDATE gallery_likes SET user_key = ?, user_id = ? WHERE art_id = ? AND user_key = ?').run(tgKey, tgId, r.art_id, dcKey).changes);
      else add(db.prepare('UPDATE gallery_likes SET user_key = ? WHERE art_id = ? AND user_id = ?').run(tgKey, r.art_id, tgId).changes);
    }
  }
  return n;
}

/** Backfill: every existing link, once per process start and safe to repeat. */
export function migrateLinkedDiscordVotes(): number {
  if (!tableExists('account_links')) return 0;
  const links = db.prepare('SELECT dc_key, tg_key FROM account_links').all() as { dc_key: string; tg_key: string }[];
  let n = 0;
  for (const l of links) n += mergeLinkedVoteKeys(String(l.dc_key), String(l.tg_key));
  if (n) console.log(`[votes] merged ${n} discord vote rows into the shared telegram tally`);
  return n;
}

function voteAliasKeys(userKey: string): string[] {
  const key = resolveKey(userKey);
  const out = new Set<string>();
  if (userKey && userKey !== key) out.add(userKey);
  if (key.startsWith('tg:')) {
    const dc = discordKeyFor(key);
    if (dc && dc !== key) out.add(dc);
  }
  return [...out];
}
setVoteKeyResolver(resolveKey);
setVoteAliases(voteAliasKeys);

/** Telegram `message_reaction` on an art post (channel post or its discussion-group copy). Channel reactions are anonymous, so only attributable ones count. */
export function telegramArtReaction(r: any, now = Date.now()): AwardResult | null {
  if (!r?.user?.id || r.user.is_bot || !Array.isArray(r.new_reaction) || !r.new_reaction.length) return null;
  let post: any;
  try {
    const kv = (k: string) => (db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as any)?.v ?? null;
    const chatId = Number(r.chat?.id), channelId = Number(kv('ch.id')), discId = Number(kv('ch.disc'));
    if (chatId && chatId === channelId) {
      post = db.prepare(`SELECT chat_id, message_id FROM channel_posts WHERE kind = 'art' AND chat_id = ? AND message_id = ?`).get(chatId, r.message_id);
    } else if (chatId && chatId === discId) {
      post = db.prepare(`SELECT chat_id, message_id FROM channel_posts WHERE kind = 'art' AND chat_id = ? AND thread_msg_id = ?`).get(channelId, r.message_id);
    } else return null; // reactions in other chats never count
  } catch { return null; } // channel module not initialised
  if (!post) return null;
  const name = [r.user.first_name, r.user.last_name].filter(Boolean).join(' ') || r.user.username || '';
  return awardXp(`tg:${r.user.id}`, 'art_reaction', { eventKey: `tg:${post.chat_id}:${post.message_id}`, name, now });
}

// ---------- Discord art posts (for reaction XP) ----------
db.exec('CREATE TABLE IF NOT EXISTS dc_art_posts (message_id TEXT PRIMARY KEY, ts INTEGER NOT NULL)');
export const rememberDiscordArt = (messageId: string, now = Date.now()) => { db.prepare('INSERT OR IGNORE INTO dc_art_posts (message_id, ts) VALUES (?, ?)').run(String(messageId), now); };
export const isDiscordArt = (messageId: string) => !!db.prepare('SELECT 1 FROM dc_art_posts WHERE message_id = ?').get(String(messageId));

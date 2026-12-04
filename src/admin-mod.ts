/**
 * Owner-only moderation and overview for the Mini App admin tab.
 *
 * Auth is stricter than the rest of /api/admin/*: only a verified Telegram initData whose numeric user id is the
 * owner (OWNER_TELEGRAM_ID) passes. ADMIN_TOKEN, a username or a display name never do. Every change is written
 * to admin_audit (who, what, target, time), and the owner can never be a target (protectedReason).
 * Bans and unbans reuse src/moderation.ts, so the bot, the Mini App and XP hooks see them at once.
 */
import { db } from './db.ts';
import { isTelegramOwner } from './auth.ts';
import { clearSanction, listSanctions, protectedReason, seenUser, setSanction } from './moderation.ts';
import { listInbox } from './artqueue.ts';
import { listQueue } from './schedule.ts';
import { subscriberCount } from './features.ts';
import { chatStats, stopCommand, stopList } from './community-more.ts';
import { badwordCommand, extraList, SEED_COUNT } from './badwords.ts';
import { listModLog, logMod, modSettingsState, setModSetting, modSummary } from './modlog.ts';

db.exec(`CREATE TABLE IF NOT EXISTS admin_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  actor INTEGER NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT ''
)`);

export type AdminUser = { id: number; name?: string } | null | undefined;
export type AdminReply = { status: number; body: unknown };

const MAX_HOURS = 24 * 365;

function audit(actor: number, action: string, target: string, detail = '', now = Date.now()) {
  db.prepare('INSERT INTO admin_audit (ts, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)').run(now, actor, action, target.slice(0, 40), detail.slice(0, 200));
  db.prepare('DELETE FROM admin_audit WHERE id NOT IN (SELECT id FROM admin_audit ORDER BY id DESC LIMIT 500)').run();
}

/** Telegram user ids are positive safe integers. Strings of digits are accepted, nothing else. */
export function parseUserId(raw: unknown): number | null {
  const s = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  if (!/^\d{1,15}$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function modState(now = Date.now()) {
  const rows = listSanctions(now).map(r => {
    const s = seenUser(r.user_id);
    return { userId: r.user_id, kind: r.kind, reason: r.reason, until: r.until, since: r.created_at, name: s?.name || '', username: s?.username || '' };
  });
  const audit_ = db.prepare('SELECT ts, action, target, detail FROM admin_audit ORDER BY id DESC LIMIT 20').all() as any[];
  return { sanctions: rows, audit: audit_.map(a => ({ ts: Number(a.ts), action: a.action, target: a.target, detail: a.detail })) };
}

export function banUser(actor: number, body: any, now = Date.now()): AdminReply {
  const id = parseUserId(body?.userId);
  if (id == null) return { status: 400, body: { error: 'Нужен числовой Telegram ID / Numeric Telegram ID required' } };
  const prot = protectedReason(id);
  if (prot) return { status: 403, body: { error: prot } };
  const reason = String(body?.reason ?? '').trim().slice(0, 200);
  let until: number | null = null;
  if (body?.hours != null && body.hours !== '') {
    const hours = Number(body.hours);
    if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_HOURS) return { status: 400, body: { error: `hours: от 1 до ${MAX_HOURS} / 1..${MAX_HOURS}` } };
    until = now + Math.round(hours * 3_600_000);
  }
  setSanction(id, 'ban', reason, until, now);
  logMod({ platform: 'tg', userId: id, name: seenUser(id)?.name || '', action: 'ban', reason, actor: 'miniapp', until, ts: now });
  audit(actor, 'ban', String(id), `${reason}${until ? ` · до ${new Date(until).toISOString()}` : ' · навсегда'}`, now);
  return { status: 200, body: { ok: true, userId: id, until } };
}

export function unbanUser(actor: number, body: any, now = Date.now()): AdminReply {
  const id = parseUserId(body?.userId);
  if (id == null) return { status: 400, body: { error: 'Нужен числовой Telegram ID / Numeric Telegram ID required' } };
  const was = clearSanction(id, 'ban');
  const mute = clearSanction(id, 'mute');
  if (was || mute) logMod({ platform: 'tg', userId: id, name: seenUser(id)?.name || '', action: was ? 'unban' : 'unmute', actor: 'miniapp', ts: now });
  audit(actor, 'unban', String(id), was || mute ? '' : 'не был в бане', now);
  return { status: 200, body: { ok: true, userId: id, wasBanned: was } };
}

/** Counts only; the queue itself is already in /api/admin/schedule and /api/admin/inbox. */
export function adminSummary(now = Date.now()) {
  const scalar = (sql: string, ...p: any[]) => { try { return Number((db.prepare(sql).get(...p) as any)?.c ?? 0); } catch { return 0; } };
  const inbox = listInbox(); const q = listQueue();
  return {
    queue: { inboxPending: inbox.pending.length, inboxScheduled: inbox.scheduled.length, inboxFailed: inbox.failed.length, calendarPending: q.pending.length, calendarWaiting: q.waiting },
    stats: {
      arts: scalar(`SELECT COUNT(*) c FROM published_arts WHERE status = 'published'`),
      arts7d: scalar(`SELECT COUNT(*) c FROM published_arts WHERE status = 'published' AND ts > ?`, now - 7 * 86_400_000),
      publishErrors24h: scalar(`SELECT COUNT(*) c FROM publish_errors WHERE ts > ?`, now - 86_400_000),
      subscribers: subscriberCount(),
      banned: listSanctions(now).filter(s => s.kind === 'ban').length,
    },
  };
}

/** Stop words and custom strict roots for the Mini App editor. Built-in roots are never listed, only counted. */
export function wordsState() {
  return { stop: stopList(), bad: extraList(), builtIn: SEED_COUNT };
}
export function editWords(actor: number, body: any, now = Date.now()): AdminReply {
  const list = body?.list, op = body?.op;
  const word = String(body?.word ?? '').replace(/\s+/g, ' ').trim();
  if (!['stop', 'bad'].includes(list) || !['add', 'remove'].includes(op)) return { status: 400, body: { error: 'list: stop|bad, op: add|remove' } };
  if (!word || word.length > 60) return { status: 400, body: { error: 'Слово: 1–60 символов / Word: 1–60 characters' } };
  const run = list === 'stop' ? stopCommand : badwordCommand;
  const text = run(`${op} ${word}`).replace(/<[^>]+>/g, '');
  audit(actor, `words.${list}.${op}`, word, '', now);
  return { status: 200, body: { ok: true, message: text, ...wordsState() } };
}
export function editModSettings(actor: number, body: any, now = Date.now()): AdminReply {
  const r = setModSetting(String(body?.key ?? ''), body?.value);
  if (!r.ok) return { status: 400, body: { error: r.error } };
  audit(actor, 'mod.set', String(body.key), String(r.value), now);
  return { status: 200, body: { ok: true, settings: modSettingsState() } };
}

/** Routes /api/admin/mod*, /api/admin/summary. Returns null when the path is not ours. */
export function handleAdminMod(method: string, path: string, user: AdminUser, body: unknown, now = Date.now()): AdminReply | null {
  const mine = ['/api/admin/modlog', '/api/admin/modsettings', '/api/admin/words'].includes(path) || path === '/api/admin/mod' || path === '/api/admin/mod/ban' || path === '/api/admin/mod/unban' || path === '/api/admin/summary' || path === '/api/admin/chatstats';
  if (!mine) return null;
  if (!user || !isTelegramOwner(user.id)) return { status: 403, body: { error: 'forbidden' } };
  if (method === 'GET' && path === '/api/admin/mod') return { status: 200, body: modState(now) };
  if (method === 'GET' && path === '/api/admin/summary') return { status: 200, body: adminSummary(now) };
  if (method === 'GET' && path === '/api/admin/chatstats') return { status: 200, body: chatStats(now) };
  if (method === 'GET' && path === '/api/admin/modlog') return { status: 200, body: { log: listModLog(100), week: modSummary(now - 7 * 86_400_000, now + 1) } };
  if (method === 'GET' && path === '/api/admin/modsettings') return { status: 200, body: { settings: modSettingsState() } };
  if (method === 'POST' && path === '/api/admin/modsettings') return editModSettings(user.id, body, now);
  if (method === 'GET' && path === '/api/admin/words') return { status: 200, body: wordsState() };
  if (method === 'POST' && path === '/api/admin/words') return editWords(user.id, body, now);
  if (method === 'POST' && path === '/api/admin/mod/ban') return banUser(user.id, body, now);
  if (method === 'POST' && path === '/api/admin/mod/unban') return unbanUser(user.id, body, now);
  return { status: 405, body: { error: 'method not allowed' } };
}

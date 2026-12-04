/**
 * Moderation journal and runtime settings (moderation 2.0).
 *
 * - mod_log: every automatic and manual action (ban, mute, warn, unban, unmute, kick, delete) on Telegram and Discord,
 *   with the reason and the trigger word. The journal is visible only to the owner (/modlog in DM, Mini App admin tab)
 *   and to the weekly owner digest; the server log never gets the word.
 * - Settings live in kv (mod.*) and override env defaults: /mod in the owner DM or POST /api/admin/modsettings.
 */
import { db } from './db.ts';
import { h } from './format.ts';

db.exec(`CREATE TABLE IF NOT EXISTS mod_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  platform TEXT NOT NULL DEFAULT 'tg',
  chat_id TEXT NOT NULL DEFAULT '',
  user_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  word TEXT NOT NULL DEFAULT '',
  actor TEXT NOT NULL DEFAULT 'auto',
  until INTEGER
);
CREATE INDEX IF NOT EXISTS mod_log_ts ON mod_log (ts);`);

export type ModAction = 'ban' | 'mute' | 'warn' | 'unban' | 'unmute' | 'kick' | 'delete';
export type ModEntry = {
  platform?: 'tg' | 'dc'; chatId?: number | string; userId?: number | string; name?: string; action: ModAction;
  reason?: string; word?: string; actor?: string; until?: number | null; ts?: number;
};
const MAX_ROWS = 5000;

export function logMod(e: ModEntry): void {
  try {
    db.prepare('INSERT INTO mod_log (ts, platform, chat_id, user_id, name, action, reason, word, actor, until) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      e.ts ?? Date.now(), e.platform || 'tg', String(e.chatId ?? ''), String(e.userId ?? ''), String(e.name || '').slice(0, 80),
      e.action, String(e.reason || '').slice(0, 200), String(e.word || '').slice(0, 60), String(e.actor || 'auto').slice(0, 40), e.until ?? null);
    db.prepare('DELETE FROM mod_log WHERE id <= (SELECT id FROM mod_log ORDER BY id DESC LIMIT 1 OFFSET ?)').run(MAX_ROWS);
  } catch (err) { console.error('[modlog] write failed', (err as Error)?.message); }
}

export type ModRow = { id: number; ts: number; platform: string; chatId: string; userId: string; name: string; action: string; reason: string; word: string; actor: string; until: number | null };
export function listModLog(limit = 50, since = 0): ModRow[] {
  const n = Math.max(1, Math.min(500, Math.floor(Number(limit) || 50)));
  return (db.prepare('SELECT * FROM mod_log WHERE ts >= ? ORDER BY id DESC LIMIT ?').all(since, n) as any[]).map(r => ({
    id: Number(r.id), ts: Number(r.ts), platform: String(r.platform), chatId: String(r.chat_id), userId: String(r.user_id), name: String(r.name),
    action: String(r.action), reason: String(r.reason), word: String(r.word), actor: String(r.actor), until: r.until == null ? null : Number(r.until),
  }));
}

export type ModSummary = { total: number; byAction: Record<string, number>; byPlatform: Record<string, number>; topWords: { word: string; n: number }[] };
export function modSummary(from: number, to: number): ModSummary {
  const rows = db.prepare('SELECT action, platform, word FROM mod_log WHERE ts >= ? AND ts < ?').all(from, to) as any[];
  const byAction: Record<string, number> = {}, byPlatform: Record<string, number> = {}, words = new Map<string, number>();
  for (const r of rows) {
    byAction[r.action] = (byAction[r.action] || 0) + 1;
    byPlatform[r.platform] = (byPlatform[r.platform] || 0) + 1;
    const w = String(r.word || '').toLowerCase();
    if (w) words.set(w, (words.get(w) || 0) + 1);
  }
  const topWords = [...words].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([word, n]) => ({ word, n }));
  return { total: rows.length, byAction, byPlatform, topWords };
}
/** Lines for the weekly owner digest (HTML). */
export function modDigestLines(from: number, to: number): string[] {
  const s = modSummary(from, to);
  const out = ['', '🛡 <b>Модерация / Moderation</b>'];
  if (!s.total) { out.push('• нарушений не было / no violations'); return out; }
  const a = (k: string) => s.byAction[k] || 0;
  out.push(`• баны ${a('ban')} · муты ${a('mute')} · предупреждения ${a('warn')} · удаления ${a('delete')} · разбаны ${a('unban') + a('unmute')}`);
  out.push(`• bans ${a('ban')} · mutes ${a('mute')} · warnings ${a('warn')} · deletions ${a('delete')} · unbans ${a('unban') + a('unmute')}`);
  out.push(`• Telegram ${s.byPlatform.tg || 0} · Discord ${s.byPlatform.dc || 0}`);
  if (s.topWords.length) out.push('• частые слова / top words: ' + s.topWords.map(w => `«${h(w.word)}» ×${w.n}`).join(', '));
  return out;
}

// ================= settings =================
type Spec = { env: string; def: number; min: number; max: number; ru: string; en: string };
export const MOD_SETTINGS: Record<string, Spec> = {
  ban_days: { env: 'BADWORD_BAN_DAYS', def: 14, min: 1, max: 365, ru: 'бан за мат/18+, дней', en: 'profanity/18+ ban, days' },
  mute1_min: { env: 'STOPWORD_MUTE1_MIN', def: 10, min: 1, max: 1440, ru: 'мут за 2-й страйк, мин', en: '2nd strike mute, min' },
  mute2_min: { env: 'STOPWORD_MUTE2_MIN', def: 60, min: 1, max: 10080, ru: 'мут за 3-й+ страйк, мин', en: '3rd+ strike mute, min' },
  strike_hours: { env: 'STOPWORD_STRIKE_HOURS', def: 24, min: 1, max: 720, ru: 'окно страйков, часов', en: 'strike window, hours' },
  notice_seconds: { env: 'BADWORD_NOTICE_SECONDS', def: 60, min: 0, max: 600, ru: 'уведомление в чате живёт, сек', en: 'chat notice lifetime, sec' },
};
const kvGet = (k: string): string | null => (db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as any)?.v ?? null;
export function modSetting(key: keyof typeof MOD_SETTINGS | string): number {
  const s = MOD_SETTINGS[key];
  if (!s) throw new Error('unknown setting ' + key);
  const ok = (v: unknown) => { const n = Number(v); return v != null && v !== '' && Number.isFinite(n) && n >= s.min && n <= s.max ? Math.floor(n) : null; };
  return ok(kvGet('mod.' + key)) ?? ok(process.env[s.env]) ?? s.def;
}
export function setModSetting(key: string, raw: unknown): { ok: true; value: number } | { ok: false; error: string } {
  const s = MOD_SETTINGS[key];
  if (!s) return { ok: false, error: `Нет такой настройки / Unknown setting: ${key}` };
  if (raw === null || raw === 'default' || raw === '') { db.prepare('DELETE FROM kv WHERE k = ?').run('mod.' + key); return { ok: true, value: modSetting(key) }; }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < s.min || n > s.max || Math.floor(n) !== n) return { ok: false, error: `${key}: целое ${s.min}–${s.max} / integer ${s.min}–${s.max}` };
  db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run('mod.' + key, String(n));
  return { ok: true, value: n };
}
export function modSettingsState() {
  return Object.entries(MOD_SETTINGS).map(([key, s]) => ({ key, value: modSetting(key), def: s.def, min: s.min, max: s.max, ru: s.ru, en: s.en }));
}

// ================= owner DM commands =================
const ACT: Record<string, string> = { ban: '🔨', mute: '🔇', warn: '⚠️', unban: '🕊', unmute: '🔊', kick: '👢', delete: '🗑' };
const fmt = (ms: number) => new Date(ms + 5 * 3_600_000).toISOString().slice(5, 16).replace('T', ' ');
export function modlogCommand(args: string): string {
  const n = Math.max(1, Math.min(30, Number(args.trim()) || 10));
  const rows = listModLog(n);
  if (!rows.length) return '🛡 Журнал модерации пуст / Moderation log is empty';
  return `🛡 <b>Журнал модерации / Moderation log</b> (последние ${rows.length}, Екб / Yekaterinburg)\n\n` + rows.map(r =>
    `${ACT[r.action] || '•'} ${fmt(r.ts)} ${r.platform.toUpperCase()} · ${h(r.name || r.userId)} (<code>${h(r.userId)}</code>)` +
    (r.reason ? `\n   Причина / Reason: ${h(r.reason)}` : '') + (r.word ? ` · Слово / Word: «${h(r.word)}»` : '') +
    (r.actor !== 'auto' ? ` · ${h(r.actor)}` : '')).join('\n');
}
export function modCommand(args: string): string {
  const m = /^set\s+(\w+)\s+(\S+)$/i.exec(args.trim());
  if (m) {
    const r = setModSetting(m[1].toLowerCase(), m[2]);
    return r.ok ? `✅ ${h(m[1].toLowerCase())} = <b>${r.value}</b>` : `⚠️ ${h(r.error)}`;
  }
  return '⚙️ <b>Настройки модерации / Moderation settings</b>\n\n' +
    modSettingsState().map(s => `<code>${s.key}</code> = <b>${s.value}</b> — ${h(s.ru)} / ${h(s.en)} (${s.min}–${s.max}, по умолч. / default ${s.def})`).join('\n') +
    '\n\n<code>/mod set ban_days 7</code> · <code>/mod set mute1_min default</code>\n<code>/modlog 20</code> — журнал / log';
}

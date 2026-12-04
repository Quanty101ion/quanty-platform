/**
 * Discord word filter (DISCORD_WORDFILTER=1, default off). Same lists as Telegram: the strict mat/18+ roots plus the
 * owner's /badword extras, and the /stopword list. Pure logic here; src/discord.ts does delete + timeout + notice.
 * - strict hit: delete, timeout for min(ban_days, 28) days (Discord's maximum), notice with reason and word.
 * - stop word: delete; 1st strike in strike_hours = warning, 2nd = mute1_min, 3rd+ = mute2_min.
 * Owner (OWNER_DISCORD_ID), bots and members with Manage Messages are skipped by the caller.
 */
import { db } from './db.ts';
import { findBadWord } from './badwords.ts';
import { stopMatch, stopList } from './community-more.ts';
import { modSetting } from './modlog.ts';

db.exec(`CREATE TABLE IF NOT EXISTS dc_strikes (user_id TEXT PRIMARY KEY, n INTEGER NOT NULL, last INTEGER NOT NULL)`);

const flag = (name: string) => /^(1|true|yes|on)$/i.test(String(process.env[name] ?? '').trim());
export const discordFilterOn = () => flag('DISCORD_WORDFILTER');
export const DC_MAX_TIMEOUT_MS = 28 * 86_400_000;

export type Verdict = { kind: 'bad' | 'stop'; word: string };
export function dcVerdict(text: string): Verdict | null {
  const t = String(text || '');
  if (!t.trim()) return null;
  const bad = findBadWord(t);
  if (bad) return { kind: 'bad', word: bad };
  const stop = stopList().length ? stopMatch(t) : null;
  return stop ? { kind: 'stop', word: stop } : null;
}
export function dcStrike(userId: string, now = Date.now()): number {
  const row = db.prepare('SELECT n, last FROM dc_strikes WHERE user_id = ?').get(userId) as any;
  const n = (row && now - Number(row.last) < modSetting('strike_hours') * 3_600_000 ? Number(row.n) : 0) + 1;
  db.prepare('INSERT INTO dc_strikes (user_id, n, last) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET n = excluded.n, last = excluded.last').run(userId, n, now);
  return n;
}
const md = (s: string) => s.replace(/[\\`*_~|>@#<]/g, c => '\\' + c).replace(/\s+/g, ' ').slice(0, 40);
const mins = (ms: number) => Math.round(ms / 60_000);
const dur = (ms: number) => ms >= 86_400_000 ? { ru: `${Math.round(ms / 86_400_000)} дн.`, en: `${Math.round(ms / 86_400_000)} d` } : { ru: `${mins(ms)} мин`, en: `${mins(ms)} min` };

export type Plan = { action: 'mute' | 'warn'; timeoutMs: number; reasonRu: string; reasonEn: string; notice: string; strike: number };
/** What to do for a verdict. `mention` is the member mention (e.g. <@123>), already safe. */
export function dcPlan(v: Verdict, strike: number, mention: string): Plan {
  const word = `«${md(v.word)}»`;
  if (v.kind === 'bad') {
    const ms = Math.min(modSetting('ban_days') * 86_400_000, DC_MAX_TIMEOUT_MS);
    const d = dur(ms);
    return { action: 'mute', timeoutMs: ms, strike, reasonRu: 'мат или 18+', reasonEn: 'profanity or 18+ language',
      notice: `🚫 ${mention}: таймаут ${d.ru}.\nПричина: мат или 18+ · Слово: ${word}\n🇬🇧 ${mention}: timed out for ${d.en}.\nReason: profanity or 18+ language · Word: ${word}` };
  }
  if (strike < 2) {
    return { action: 'warn', timeoutMs: 0, strike, reasonRu: 'запрещённое слово', reasonEn: 'banned word',
      notice: `⚠️ ${mention}, сообщение удалено. При повторе будет мут.\nПричина: запрещённое слово · Слово: ${word}\n🇬🇧 ${mention}, message removed. A repeat means a mute.\nReason: banned word · Word: ${word}` };
  }
  const ms = (strike === 2 ? modSetting('mute1_min') : modSetting('mute2_min')) * 60_000;
  const d = dur(ms);
  return { action: 'mute', timeoutMs: ms, strike, reasonRu: 'запрещённое слово', reasonEn: 'banned word',
    notice: `🔇 ${mention}: мут на ${d.ru}.\nПричина: запрещённое слово · Слово: ${word}\n🇬🇧 ${mention}: muted for ${d.en}.\nReason: banned word · Word: ${word}` };
}
/** HTML line for the Telegram admins chat. */
export function dcAdminHtml(p: Plan, name: string, userId: string, word: string, hEsc: (s: string) => string): string {
  const d = dur(p.timeoutMs);
  const what = p.action === 'warn' ? { ru: 'Предупреждение', en: 'Warning' } : { ru: `Таймаут ${d.ru}`, en: `${d.en} timeout` };
  return `🎮 Discord · ${what.ru}: ${hEsc(name)} (<code>${hEsc(userId)}</code>).\nПричина: ${p.reasonRu} · Слово: «${hEsc(word)}»\n🇬🇧 Discord · ${what.en}: ${hEsc(name)} (<code>${hEsc(userId)}</code>).\nReason: ${p.reasonEn} · Word: «${hEsc(word)}»`;
}

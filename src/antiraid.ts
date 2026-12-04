/**
 * Anti-raid (ANTI_RAID=1, default off), for the Telegram general chat and the Discord community server.
 * RAID_JOINS joins (default 8) within RAID_WINDOW_MIN minutes (default 5) start raid mode for RAID_MINUTES (default 30).
 * While on: Telegram forces the join captcha even when CHAT_CAPTCHA is off, and messages with links from people who joined
 * during the raid are deleted on both platforms. Start and end go to the admins chat (bilingual); state survives restarts.
 */
import { db } from './db.ts';

type P = 'tg' | 'dc';
const flag = (name: string) => /^(1|true|yes|on)$/i.test(String(process.env[name] ?? '').trim());
export const antiRaidOn = () => flag('ANTI_RAID');
const num = (k: string, def: number, min: number, max: number) => { const n = Number(process.env[k]); return Number.isFinite(n) && n >= min && n <= max ? Math.floor(n) : def; };
export const raidConfig = () => ({ joins: num('RAID_JOINS', 8, 2, 1000), windowMs: num('RAID_WINDOW_MIN', 5, 1, 120) * 60_000, durationMs: num('RAID_MINUTES', 30, 5, 1440) * 60_000 });

const joins: Record<P, number[]> = { tg: [], dc: [] };
const seen: Record<P, Map<string, number>> = { tg: new Map(), dc: new Map() }; // one person = one join per window (TG sends two updates)
const raiders: Record<P, Map<string, number>> = { tg: new Map(), dc: new Map() };
const kvGet = (k: string): string | null => (db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as any)?.v ?? null;
const kvSet = (k: string, v: string) => { db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v); };
export const _resetRaid = () => { for (const p of ['tg', 'dc'] as P[]) { joins[p] = []; raiders[p].clear(); seen[p].clear(); } db.exec("DELETE FROM kv WHERE k LIKE 'raid.%'"); };

export function raidUntil(p: P): number { return Number(kvGet(`raid.${p}.until`) || 0); }
export function raidActive(p: P, now = Date.now()): boolean { return antiRaidOn() && raidUntil(p) > now; }

/** Count a join. Returns 'start' when this join switched raid mode on. */
export function noteJoin(p: P, userId: string, now = Date.now()): 'start' | null {
  if (!antiRaidOn()) return null;
  const c = raidConfig();
  const prev = seen[p].get(userId);
  if (prev != null && now - prev < c.windowMs) return null;
  seen[p].set(userId, now);
  if (seen[p].size > 5000) for (const [k, t] of seen[p]) if (now - t >= c.windowMs) seen[p].delete(k);
  joins[p] = joins[p].filter(t => now - t < c.windowMs);
  joins[p].push(now);
  if (raidActive(p, now)) { raiders[p].set(userId, now); kvSet(`raid.${p}.until`, String(Math.max(raidUntil(p), now + c.durationMs))); return null; }
  if (joins[p].length >= c.joins) {
    kvSet(`raid.${p}.until`, String(now + c.durationMs)); kvSet(`raid.${p}.announced`, '0');
    raiders[p].set(userId, now);
    return 'start';
  }
  return null;
}
/** Joined during the current raid (newer than the raid window). */
export function isRaider(p: P, userId: string, now = Date.now()): boolean {
  const t = raiders[p].get(userId);
  return t != null && raidActive(p, now) && now - t < raidConfig().durationMs;
}
const LINK = /(https?:\/\/|www\.|t\.me\/|discord\.gg\/|discord(?:app)?\.com\/invite\/|@[a-z0-9_]{5,}bot\b)/i;
export const hasLink = (text: string) => LINK.test(String(text || ''));
/** Telegram message entities with links count too. */
export const tgHasLink = (m: any) => hasLink(String(m?.text || m?.caption || '')) || [...(m?.entities || []), ...(m?.caption_entities || [])].some((e: any) => ['url', 'text_link', 'mention'].includes(e?.type));

/** Returns platforms whose raid mode just ended (once), so the caller can announce it. */
export function raidEnded(now = Date.now()): P[] {
  const out: P[] = [];
  for (const p of ['tg', 'dc'] as P[]) {
    const u = raidUntil(p);
    if (u && u <= now && kvGet(`raid.${p}.ended`) !== String(u)) { kvSet(`raid.${p}.ended`, String(u)); raiders[p].clear(); joins[p] = []; out.push(p); }
  }
  return out;
}
const PN = { tg: 'Telegram (общий чат / general chat)', dc: 'Discord' };
export function raidStartHtml(p: P): string {
  const c = raidConfig();
  return `🛡 <b>Анти-рейд включён</b> · ${PN[p]}: ${c.joins}+ входов за ${c.windowMs / 60_000} мин. На ${c.durationMs / 60_000} мин: капча для всех новых${p === 'tg' ? '' : ' (TG)'}, ссылки от новичков удаляются.\n🇬🇧 <b>Anti-raid on</b> · ${PN[p]}: ${c.joins}+ joins in ${c.windowMs / 60_000} min. For ${c.durationMs / 60_000} min: captcha for every newcomer, links from newcomers are deleted.`;
}
export const raidEndHtml = (p: P) => `✅ Анти-рейд выключен · ${PN[p]}.\n🇬🇧 Anti-raid off · ${PN[p]}.`;

/**
 * One-shot repair after the «себе» false-positive ban:
 *  - clear leftover local tg_sanctions so moderationGate cannot re-apply a Telegram ban;
 *  - do not call banChatMember / unbanChatMember (those users are already unbanned);
 *  - send one private apology DM each to @Bahtovar13 and @TigersGold, via the bot API wrapper.
 * User ids come from tg_users / mod_log. Idempotent (kv). No posts to group or admin chats.
 */
import { db } from './db.ts';
import { tg, TOKEN } from './tgapi.ts';
import { clearSanction } from './moderation.ts';
import { kvGet, kvSet } from './discord-logic.ts';

export const APOLOGY_TEXT = 'Привет! Бан в чате Quanty был по ошибке: фильтр сработал на обычное слово. Бан снят, возвращайся в чат 🙂 Извини за неудобство!';

export const APOLOGY_TARGETS: { username: string; name?: string }[] = [
  { username: 'bahtovar13' },
  { username: 'tigersgold', name: 'Tigers Gold' },
];

const KV_KEY = 'repair.false-positive-sebe-apology.v1';

type Api = (method: string, body?: Record<string, unknown>) => Promise<any>;
let api: Api = tg;
export const _setApologyApi = (f: Api | null) => { api = f || tg; };

export type ApologyStatus = 'sent' | 'forbidden' | 'failed' | 'no-id' | 'skipped';
export type ApologyResult = {
  username: string;
  userId: number | null;
  clearedSanction: boolean;
  dm: ApologyStatus;
};

type Store = Record<string, { userId: number | null; dm: ApologyStatus; at: number }>;

function readStore(): Store {
  try { return JSON.parse(kvGet(KV_KEY) || '{}') as Store; } catch { return {}; }
}
function writeStore(s: Store) { kvSet(KV_KEY, JSON.stringify(s)); }

/** Resolve a chat member the bot has already seen (username first, then display name in the mod log). */
export function resolveKnownUser(username: string, name?: string): { id: number; username: string; name: string } | null {
  const uname = username.replace(/^@/, '').toLowerCase();
  const byUser = db.prepare('SELECT user_id, username, name FROM tg_users WHERE username = ? ORDER BY last_seen DESC LIMIT 1').get(uname) as any;
  if (byUser?.user_id) return { id: Number(byUser.user_id), username: String(byUser.username || uname), name: String(byUser.name || '') };
  if (name) {
    const row = db.prepare(`SELECT user_id, name FROM mod_log WHERE lower(name) = lower(?) AND user_id != '' ORDER BY id DESC LIMIT 1`).get(name) as any;
    if (row?.user_id && Number(row.user_id) > 0) return { id: Number(row.user_id), username: uname, name: String(row.name || name) };
  }
  return null;
}

function isForbidden(r: any): boolean {
  const d = String(r?.description || r?.error || '');
  const code = Number(r?.error_code ?? r?.status ?? 0);
  return code === 403 || /can't initiate conversation|bot was blocked|Forbidden/i.test(d);
}

/**
 * Clear local sanctions (so a later message cannot retrigger banChatMember) and send the apology once.
 * Does not unban or post in chats. Safe to call on every boot.
 */
export async function sendFalsePositiveApologies(now = Date.now()): Promise<ApologyResult[]> {
  const store = readStore();
  const out: ApologyResult[] = [];
  for (const t of APOLOGY_TARGETS) {
    const key = t.username.toLowerCase();
    const prev = store[key];
    if (prev && (prev.dm === 'sent' || prev.dm === 'forbidden' || prev.dm === 'skipped')) {
      out.push({ username: key, userId: prev.userId, clearedSanction: false, dm: 'skipped' });
      continue;
    }
    const known = resolveKnownUser(t.username, t.name);
    if (!known) {
      store[key] = { userId: null, dm: 'no-id', at: now };
      writeStore(store);
      out.push({ username: key, userId: null, clearedSanction: false, dm: 'no-id' });
      // leave as no-id so a later boot can retry lookup if the user appears in the db
      delete store[key];
      writeStore(store);
      continue;
    }
    const clearedSanction = clearSanction(known.id, 'ban') || clearSanction(known.id, 'mute');
    let dm: ApologyStatus = 'failed';
    try {
      const r = await api('sendMessage', { chat_id: known.id, text: APOLOGY_TEXT, link_preview_options: { is_disabled: true } });
      if (r?.ok) dm = 'sent';
      else if (isForbidden(r)) dm = 'forbidden';
      else dm = 'failed';
    } catch (e: any) {
      dm = isForbidden(e) ? 'forbidden' : 'failed';
    }
    store[key] = { userId: known.id, dm, at: now };
    writeStore(store);
    out.push({ username: key, userId: known.id, clearedSanction, dm });
    console.log(`[apology-dm] @${key} dm=${dm}`);
  }
  return out;
}

/** Boot hook: only when the bot token is present (production). Tests call sendFalsePositiveApologies directly. */
export async function maybeSendFalsePositiveApologies(): Promise<void> {
  if (!TOKEN) return;
  await sendFalsePositiveApologies();
}

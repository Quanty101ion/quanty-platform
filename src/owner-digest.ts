/**
 * Weekly digest for the owner in Telegram, Sunday 20:00 Asia/Yekaterinburg by default.
 *
 * Sections (only real numbers; "нет данных / no data" when a source has none):
 *  1. Growth: Telegram subscribers and Discord members over 7 days (daily snapshots of the owner stats panel).
 *  2. Top arts by reactions: arts published in the week, ranked by Telegram + Discord + Mini App reactions.
 *  3. Poll: results of the weekly poll that closed this week (Telegram + Discord), else the Mini App vote this week.
 * The digest goes only to the owner's private chat (OWNER_TELEGRAM_ID), never to the channel.
 *
 * OWNER_DIGEST=1 turns the scheduler on (default off). OWNER_DIGEST_AT = `sun 20:00` format (same as GALLERY_WEEK_TOP_AT).
 * /digest (owner) sends a digest for the last 7 days right now, whatever the flag. A week is sent once (kv digest.last).
 */
import { modDigestLines } from './modlog.ts';
import { db } from './db.ts';
import { ownerTelegramId } from './auth.ts';
import { tg, TOKEN } from './tgapi.ts';
import { h } from './format.ts';
import { errText, logError } from './net.ts';
import { onShutdown, shutdownStarted } from './shutdown.ts';
import { parseWeekTopAt, slotOnOrBefore, weekKeyFrom, fmtYekt, WEEK_MS } from './weektop.ts';
import { statsOverview, chatActivity, type Overview } from './owner-stats.ts';
import { refreshDiscordReactions } from './artmeta.ts';
import { weekStats } from './features.ts';
import { kvGet, kvSet } from './discord-logic.ts';
import { mirrorToAdminChat, generalChatId, ENGLISH_CHAT_ID } from './community-chats.ts';

export type DigestConfig = { enabled: boolean; weekday: number; hour: number; minute: number };
export function digestConfig(env: NodeJS.ProcessEnv = process.env): DigestConfig {
  const at = parseWeekTopAt(env.OWNER_DIGEST_AT);
  return { enabled: /^(1|true|yes|on)$/i.test(String(env.OWNER_DIGEST ?? '').trim()), weekday: at.weekday, hour: at.hour, minute: at.minute };
}

type Deps = {
  stats: () => Promise<Overview>;
  refreshDiscord: () => Promise<number>;
  send: (chatId: number, html: string) => Promise<{ ok: boolean; description?: string }>;
};
const realDeps: Deps = {
  stats: () => statsOverview({ days: 7, refresh: true }),
  refreshDiscord: () => refreshDiscordReactions(40),
  send: async (chatId, html) => {
    const r = await tg('sendMessage', { chat_id: chatId, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
    if (r.ok) void mirrorToAdminChat(html);
    return { ok: !!r.ok, description: r.description as string | undefined };
  },
};
let deps: Deps = realDeps;
/** Tests replace the outside world. null restores it. */
export const _setDigestDeps = (d: Partial<Deps> | null) => { deps = d ? { ...realDeps, ...d } : realDeps; };

const fmtDelta = (n: number | null | undefined) => n == null ? 'нет данных / no data yet' : `${n > 0 ? '+' : ''}${n}`;

export type DigestArt = { id: number; url: string; title: string; tg: number; dc: number; app: number; total: number };
export function topArtsByReactions(from: number, to: number, limit = 3): DigestArt[] {
  const rows = db.prepare(`
    SELECT p.id, p.tg_url, COALESCE(p.tg_reactions, 0) tr, COALESCE(p.discord_reactions, 0) dr,
      COALESCE(g.title, '') title,
      COALESCE((SELECT COUNT(*) FROM gallery_reactions r WHERE r.art_id = g.id), 0) ar
    FROM published_arts p LEFT JOIN gallery_arts g ON g.published_id = p.id
    WHERE p.status = 'published' AND p.ts >= ? AND p.ts < ?`).all(from, to) as any[];
  return rows.map(r => ({ id: Number(r.id), url: String(r.tg_url || ''), title: String(r.title || ''), tg: Number(r.tr), dc: Number(r.dr), app: Number(r.ar), total: Number(r.tr) + Number(r.dr) + Number(r.ar) }))
    .filter(a => a.total > 0)
    .sort((a, b) => b.total - a.total || a.id - b.id)
    .slice(0, limit);
}

type PollRun = { weekKey: string; updatedAt: number; results: { label: string; tg: number; dc: number; total: number }[] };
/** Newest finished weekly poll run (kv wp.run.*) updated inside [from, to]. */
export function latestPollRun(from: number, to: number): PollRun | null {
  const rows = db.prepare(`SELECT k, v FROM kv WHERE k LIKE 'wp.run.%'`).all() as { k: string; v: string }[];
  let best: PollRun | null = null;
  for (const r of rows) {
    try {
      const j = JSON.parse(r.v);
      if (j?.status !== 'done' || !Array.isArray(j.results) || !Number.isFinite(j.updatedAt)) continue;
      if (j.updatedAt < from || j.updatedAt > to) continue;
      if (!best || j.updatedAt > best.updatedAt) best = { weekKey: String(j.weekKey || r.k.slice(7)), updatedAt: j.updatedAt, results: j.results };
    } catch { /* skip a broken row */ }
  }
  return best;
}

export async function buildDigest(from: number, to: number): Promise<string> {
  const lines: string[] = [`📊 <b>Сводка недели / Weekly digest</b>`, `${h(fmtYekt(from).slice(0, 10))} – ${h(fmtYekt(to).slice(0, 10))} (Екб / Yekaterinburg)`, ''];

  // 1. growth
  lines.push('👥 <b>Рост / Growth</b>');
  try {
    const o = await deps.stats();
    const row = (label: string, key: string) => {
      const g = o.growth[key];
      lines.push(g ? `• ${label}: ${g.now} (${fmtDelta(g.d7)} за 7 дн. / in 7 days)` : `• ${label}: нет данных / no data`);
    };
    row('Telegram', 'telegram.subscribers');
    row('Discord', 'discord.members');
    row('Русский чат / Russian chat', 'chat_ru.members');
    row('Английский чат / English chat', 'chat_en.members');
  } catch (e) {
    lines.push(`• нет данных / no data (${h(errText(e).slice(0, 80))})`);
  }

  // 1b. activity of both community chats (CHAT_ACTIVITY counts), each on its own
  lines.push('', '💬 <b>Активность чатов / Chat activity</b>');
  const chats: [string, number | null][] = [['Русский чат / Russian chat', generalChatId()], ['Английский чат / English chat', ENGLISH_CHAT_ID]];
  for (const [label, id] of chats) {
    const a = id ? chatActivity(id, from, to) : null;
    lines.push(a ? `• ${label}: ${a.messages} сообщ. от ${a.active} чел. / ${a.messages} messages from ${a.active} ${a.active === 1 ? 'person' : 'people'}` : `• ${label}: нет данных / no data`);
  }

  // 2. top arts
  lines.push('', '🏆 <b>Топ-арты по реакциям / Top arts by reactions</b>');
  try { await deps.refreshDiscord(); } catch { /* stale Discord counts are still real */ }
  const top = topArtsByReactions(from, to, 3);
  if (!top.length) lines.push('• реакций на арты недели пока нет / no reactions on this week\'s arts yet');
  const medal = ['🥇', '🥈', '🥉'];
  top.forEach((a, i) => {
    const name = a.title ? `${h(a.title)} ` : '';
    const link = a.url ? `<a href="${h(a.url)}">арт #${a.id} / art #${a.id}</a>` : `арт #${a.id} / art #${a.id}`;
    lines.push(`${medal[i]} ${name}${link} — ${a.total} (TG ${a.tg} · DC ${a.dc} · Mini App ${a.app})`);
  });

  // 3. poll
  lines.push('', '🗳 <b>Опрос / Poll</b>');
  const run = latestPollRun(from - 2 * 86_400_000, to + 3_600_000);
  if (run) {
    const voted = run.results.filter(r => r.total > 0).slice(0, 3);
    lines.push(voted.length ? `Итоги ${h(run.weekKey)} / Results ${h(run.weekKey)}:` : `${h(run.weekKey)}: голосов не было / no votes`);
    voted.forEach((r, i) => lines.push(`${medal[i]} ${h(r.label)} — ${r.total} (TG ${r.tg} · DC ${r.dc})`));
  } else {
    const s = weekStats(to);
    lines.push(s.total
      ? `Mini App: ${s.total} голосов от ${s.unique} чел. / ${s.total} votes from ${s.unique} people${s.leader ? `; лидер «${h(s.leader.title)}» ${s.leader.pct}% / leader` : ''}`
      : 'итогов опроса за неделю нет / no poll results this week');
  }
  // 4. moderation
  try { lines.push(...modDigestLines(from, to)); } catch { /* journal is optional */ }
  return lines.join('\n').slice(0, 4000);
}

export async function sendDigest(from: number, to: number): Promise<{ ok: true } | { ok: false; error: string }> {
  const owner = ownerTelegramId();
  if (!owner || (deps === realDeps && !TOKEN)) return { ok: false, error: 'Нужны TELEGRAM_BOT_TOKEN и OWNER_TELEGRAM_ID' };
  const html = await buildDigest(from, to);
  try {
    const r = await deps.send(owner, html);
    return r.ok ? { ok: true } : { ok: false, error: `Telegram: ${r.description || 'sendMessage failed'}` };
  } catch (e) { return { ok: false, error: errText(e) }; }
}

/** Owner command /digest: the last 7 days, now. */
export async function ownerDigestCommand(now = Date.now()): Promise<string> {
  const r = await sendDigest(now - WEEK_MS, now);
  return r.ok ? '✅ Сводка отправлена выше / Digest sent above' : `⚠️ ${h(r.error)}`;
}

const LAST = 'digest.last';
/** One scheduler step. Sends the slot's digest once, only within 12 h after the slot. Returns ms until the next check. */
export async function digestTick(now = Date.now(), cfg = digestConfig()): Promise<number> {
  if (shutdownStarted() || !cfg.enabled) return 10 * 60_000;
  try {
    const slot = slotOnOrBefore(now, cfg.weekday, cfg.hour, cfg.minute);
    const key = weekKeyFrom(slot);
    if (kvGet(LAST) !== key && now - slot < 12 * 3_600_000) {
      const r = await sendDigest(slot - WEEK_MS, slot);
      if (r.ok) kvSet(LAST, key);
      else { logError('digest', r.error); return 5 * 60_000; }
    }
  } catch (e) { logError('digest', e); return 5 * 60_000; }
  return 5 * 60_000;
}

let timer: ReturnType<typeof setTimeout> | null = null;
let generation = 0;
export const digestSchedulerRunning = () => timer != null;
export function stopDigestScheduler() { generation++; if (timer) clearTimeout(timer); timer = null; }
export function startDigestScheduler(bootDelayMs = 20_000) {
  if (timer || shutdownStarted()) return;
  const cfg = digestConfig();
  if (!cfg.enabled) { console.log('[digest] off (OWNER_DIGEST=1 turns it on)'); return; }
  console.log(`[digest] weekday ${cfg.weekday} ${String(cfg.hour).padStart(2, '0')}:${String(cfg.minute).padStart(2, '0')} Asia/Yekaterinburg`);
  const gen = ++generation;
  const arm = (delay: number) => {
    const t = setTimeout(() => {
      let wait = 5 * 60_000;
      digestTick().then(w => { wait = w; }, () => {}).finally(() => { if (gen !== generation || timer !== t) return; arm(wait); });
    }, delay);
    t.unref?.();
    timer = t;
  };
  arm(bootDelayMs);
}
onShutdown(stopDigestScheduler, 'digest');

/**
 * Weekly art-theme poll (moved from the box routine «Еженедельный опрос тем артов»).
 *
 * Every Monday 00:00 Asia/Yekaterinburg (night Sun→Mon) (WEEKLY_POLL_AT): close the Telegram poll (stopPoll), add up
 * Telegram votes and Discord reactions 1️⃣–🔟, publish bilingual results in both places, build the next
 * poll from the best /idea ideas plus a theme pool (no repeats), send + pin it in Telegram, duplicate it
 * in #🗳голосования with reactions, and tell the owner which leaders need arts.
 *
 * Off unless WEEKLY_POLL=1, so it never runs twice alongside the box routine. Each step is persisted per
 * week (kv `wp.run.<week>`): a retry continues where it stopped; a send that may have gone through
 * (network error) marks the week `uncertain` and is never repeated automatically.
 */
import { kvGet, kvSet } from './discord-logic.ts';
import { topIdeas, type TopIdea } from './discord-community.ts';
import { tg } from './tgapi.ts';
import { ownerTelegramId } from './auth.ts';
import { getChannel } from './channel.ts';
import { fetchWithTimeout, errText } from './net.ts';
import { parseWeekTopAt, slotOnOrBefore, weekKeyFrom, fmtYekt, WEEK_MS } from './weektop.ts';
import { onShutdown } from './shutdown.ts';
import { h } from './format.ts';
import { reportError } from './monitor.ts';
import { seasonPlan, ideaFits, type SeasonPlan } from './poll-seasons.ts';

export const KEYCAPS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];
export const QUESTION = 'Какие фурри-фембой арты делаем? / Which furry femboy arts next?';
const CATCHUP_MS = 36 * 3_600_000;
const ON = new Set(['1', 'true', 'yes', 'on']);

export type PollOption = { label: string; ideaId?: number };
export type PollState = {
  weekKey: string;
  tg: { chat: string | number; messageId: number } | null;
  dc: { channelId: string; messageId: string } | null;
  options: PollOption[];
  createdAt: number;
};

/** The poll that is live right now (posted by the box routine on 2026-11-29): picked up when kv has none yet. */
export const BOOTSTRAP: PollState = {
  weekKey: 'routine',
  tg: { chat: '@Quanty_family', messageId: 443 },
  dc: { channelId: '1576527159714127993', messageId: '1576528112550674433' },
  options: [
    'Уютное утро / Cozy morning ☕', 'Зимняя прогулка / Winter walk ❄️', 'Мейд-кафе / Maid café 🎀', 'Геймер-сетап / Gamer setup 🎮',
    'Пляж и закат / Beach sunset 🌅', 'Школьная форма / School uniform 📚', 'Спортзал и йога / Gym & yoga 🧘', 'Онсэн, юката / Onsen & yukata ♨️',
    'Киберпанк-город / Cyberpunk city 🌃', 'Эльф-маг / Elf mage 🧝',
  ].map(label => ({ label })),
  createdAt: Date.UTC(2026, 10, 29, 9, 20),
};

/**
 * Legacy all-year pool (fallback when no season plan is given). The live poll uses seasonal/holiday pools from
 * poll-seasons.ts. Used themes are remembered (wp.history) and not offered again until the pool runs out.
 */
export const THEME_POOL = [
  'Пижамная вечеринка / Pajama party 🛌', 'Кофейня-бариста / Barista café ☕', 'Осенний парк / Autumn park 🍂', 'Дождливый вечер / Rainy evening 🌧️',
  'Новогодняя ёлка / New Year tree 🎄', 'Горячий шоколад и плед / Cocoa & blanket 🍫', 'Рок-концерт / Rock concert 🎸', 'Диджей-пульт / DJ booth 🎧',
  'Космонавт / Astronaut 🚀', 'Пират / Pirate 🏴‍☠️', 'Ниндзя / Ninja 🥷', 'Рыцарь / Knight 🛡️',
  'Вампир / Vampire 🦇', 'Хэллоуин-костюм / Halloween costume 🎃', 'Ведьмочка / Little witch 🧙', 'Ангел и демон / Angel & demon 😇',
  'Сакура / Cherry blossoms 🌸', 'Летний фестиваль / Summer festival 🎆', 'Аквапарк / Water park 💦', 'Пикник / Picnic 🧺',
  'Кемпинг у костра / Campfire camping 🏕️', 'Лыжи и сноуборд / Ski & snowboard 🏂', 'Каток / Ice rink ⛸️', 'Скейтпарк / Skate park 🛹',
  'Библиотека / Library 📖', 'Художник у мольберта / Painter at easel 🎨', 'Музыкант-пианист / Pianist 🎹', 'Балет / Ballet 🩰',
  'Повар на кухне / Chef in the kitchen 🍳', 'Кондитер / Pastry chef 🧁', 'Садовник / Gardener 🌻', 'Детектив / Detective 🔍',
  'Стимпанк / Steampunk ⚙️', 'Ретро 80-х / Retro 80s 📼', 'Готика / Goth style 🖤', 'Пастельная мода / Pastel fashion 🎀',
  'Кошачья кофейня / Cat café 🐱', 'Аркадный зал / Arcade 🕹️', 'Караоке / Karaoke 🎤', 'Ночной город / Night city 🌆',
  'Морской круиз / Sea cruise 🛳️', 'Подводное царство / Underwater kingdom 🐠', 'Лесная фея / Forest fairy 🧚', 'Дракон-хранитель / Dragon keeper 🐉',
];

// ---------- config & state ----------
export type WeeklyPollConfig = { enabled: boolean; weekday: number; hour: number; minute: number; tgChat: string | number | null; dcChannelId: string; maxIdeas: number; ideaDays: number };
export function weeklyPollConfig(env: NodeJS.ProcessEnv = process.env): WeeklyPollConfig {
  const at = parseWeekTopAt(String(env.WEEKLY_POLL_AT ?? '').trim() || 'mon 00:00');
  const n = (raw: string | undefined, d: number, lo: number, hi: number) => { const v = Number(raw); return Number.isInteger(v) && v >= lo && v <= hi ? v : d; };
  const chatRaw = String(env.WEEKLY_POLL_TG_CHAT ?? '').trim();
  return {
    enabled: ON.has(String(env.WEEKLY_POLL ?? '').trim().toLowerCase()),
    weekday: at.weekday, hour: at.hour, minute: at.minute,
    tgChat: chatRaw ? (/^-?\d+$/.test(chatRaw) ? Number(chatRaw) : chatRaw) : null,
    dcChannelId: /^\d{5,25}$/.test(String(env.WEEKLY_POLL_DC_CHANNEL_ID ?? '').trim()) ? String(env.WEEKLY_POLL_DC_CHANNEL_ID).trim() : BOOTSTRAP.dc!.channelId,
    maxIdeas: n(env.WEEKLY_POLL_MAX_IDEAS, 4, 0, 10),
    ideaDays: n(env.WEEKLY_POLL_IDEA_DAYS, 14, 1, 90),
  };
}
const readJson = <T>(k: string, d: T): T => { try { const v = kvGet(k); return v ? JSON.parse(v) as T : d; } catch { return d; } };
export function currentPoll(): PollState { return readJson<PollState | null>('wp.current', null) ?? BOOTSTRAP; }
export const normTheme = (s: string) => String(s).toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export function themeHistory(): string[] { return readJson<string[] | null>('wp.history', null) ?? BOOTSTRAP.options.map(o => normTheme(o.label)); }
export function usedIdeaIds(): number[] { return readJson<number[]>('wp.used_ideas', []); }

export type WeekRun = {
  weekKey: string; status: 'running' | 'done' | 'failed' | 'uncertain'; manual: boolean;
  steps: Record<string, unknown>; results?: TallyRow[]; next?: PollOption[]; question?: string; error?: string; updatedAt: number;
};
export const weekRun = (weekKey: string): WeekRun | null => readJson<WeekRun | null>(`wp.run.${weekKey}`, null);
const saveRun = (r: WeekRun) => { r.updatedAt = Date.now(); kvSet(`wp.run.${r.weekKey}`, JSON.stringify(r)); };

// ---------- pure helpers (unit-tested) ----------
export type TallyRow = { index: number; label: string; tg: number; dc: number; total: number };
export function tally(options: PollOption[], tgCounts: number[] | null, dcCounts: number[] | null): TallyRow[] {
  return options.map((o, index) => {
    const t = Math.max(0, Number(tgCounts?.[index]) || 0);
    const d = Math.max(0, Number(dcCounts?.[index]) || 0);
    return { index, label: o.label, tg: t, dc: d, total: t + d };
  }).sort((a, b) => b.total - a.total || a.index - b.index);
}
/** Top 3 places with votes (ties included, at most 5 rows). */
export function leaders(rows: TallyRow[]): TallyRow[] {
  const voted = rows.filter(r => r.total > 0);
  if (!voted.length) return [];
  const third = voted[Math.min(2, voted.length - 1)].total;
  return voted.filter(r => r.total >= third).slice(0, 5);
}
const MEDAL = ['🥇', '🥈', '🥉'];
export function resultsText(rows: TallyRow[], html: boolean): string {
  const esc = (s: string) => html ? h(s) : s;
  const b = (s: string) => html ? `<b>${s}</b>` : `**${s}**`;
  const voted = rows.filter(r => r.total > 0);
  const lines = [b('🗳 Итоги голосования / Poll results'), ''];
  if (!voted.length) lines.push('Голосов нет / No votes this time');
  voted.forEach((r, i) => lines.push(`${MEDAL[i] ?? `${i + 1}.`} ${esc(r.label)} — ${r.total} (TG ${r.tg} · Discord ${r.dc})`));
  lines.push('', 'Спасибо всем! Новый опрос ниже 👇 / Thanks everyone! New poll below 👇');
  return lines.join('\n');
}
export function discordPollText(options: PollOption[], question = QUESTION): string {
  return [`**${question}**`, 'Голосуйте реакциями, можно несколько / Vote with reactions, multiple allowed', '',
    ...options.map((o, i) => `${KEYCAPS[i]} ${o.label}`)].join('\n');
}
export const ideaLabel = (text: string) => {
  const t = String(text).replace(/\s+/g, ' ').trim();
  return `💡 ${t.length > 90 ? t.slice(0, 89) + '…' : t}`;
};
/** Deterministic shuffle by week, so a retry and the admin preview give the same poll. */
function seeded(list: string[], seed: string) {
  let x = 0; for (const c of seed) x = (x * 31 + c.charCodeAt(0)) >>> 0;
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { x = (x * 1103515245 + 12345) >>> 0; const j = x % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
export function planNextOptions(input: { ideas: TopIdea[]; history: string[]; usedIdeas: number[]; pool?: string[]; season?: SeasonPlan; weekKey: string; maxIdeas: number; count?: number }): { options: PollOption[]; poolReset: boolean } {
  const count = Math.min(10, Math.max(2, input.count ?? 10));
  const seen = new Set(input.history.map(normTheme));
  const out: PollOption[] = [];
  const taken = new Set<string>();
  for (const idea of input.ideas) {
    if (out.length >= Math.min(input.maxIdeas, count)) break;
    if (input.usedIdeas.includes(idea.id)) continue;
    if (input.season && !ideaFits(input.season, idea.text)) continue; // off-season ideas wait for their season
    const label = ideaLabel(idea.text);
    const k = normTheme(label);
    if (!k || seen.has(k) || taken.has(k)) continue;
    out.push({ label, ideaId: idea.id }); taken.add(k);
  }
  if (input.season) return planSeasonal(input.season, input.weekKey, input.history, seen, out, taken, count);
  const pool = seeded(input.pool ?? THEME_POOL, input.weekKey);
  let fresh = pool.filter(t => !seen.has(normTheme(t)) && !taken.has(normTheme(t)));
  let poolReset = false;
  if (fresh.length < count - out.length) {
    // Pool exhausted: allow themes again, oldest first is not tracked, so only avoid the last 20 used.
    poolReset = true;
    const recent = new Set(input.history.slice(-20).map(normTheme));
    fresh = [...fresh, ...pool.filter(t => recent.has(normTheme(t)) === false && seen.has(normTheme(t)))];
  }
  for (const t of fresh) { if (out.length >= count) break; const k = normTheme(t); if (taken.has(k)) continue; out.push({ label: t }); taken.add(k); }
  return { options: out, poolReset };
}
/** Holiday groups first (each up to its max), the season pool fills the rest; unused themes first, then not-recent ones. */
function planSeasonal(plan: SeasonPlan, weekKey: string, history: string[], seen: Set<string>, out: PollOption[], taken: Set<string>, count: number) {
  let poolReset = false;
  const recent = new Set(history.slice(-20).map(normTheme));
  const add = (t: string) => { const k = normTheme(t); if (taken.has(k)) return false; out.push({ label: t }); taken.add(k); return true; };
  for (const g of plan.groups) {
    const pool = seeded(g.themes, `${weekKey}:${g.key}`);
    const limit = Math.min(count, out.length + g.max);
    for (const t of pool) { if (out.length >= limit) break; if (!seen.has(normTheme(t))) add(t); }
    if (out.length < limit) {
      for (const t of pool) { if (out.length >= limit) break; const k = normTheme(t); if (!recent.has(k) && add(t)) poolReset = true; }
    }
    if (out.length < limit) {
      for (const t of pool) { if (out.length >= limit) break; if (add(t)) poolReset = true; }
    }
  }
  return { options: out, poolReset };
}
export function ownerLeadersText(rows: TallyRow[], weekKey: string): string {
  const top = leaders(rows);
  if (!top.length) return `🗳 Опрос недели ${weekKey}: голосов нет, рисовать по итогам нечего.`;
  return [`🎨 <b>Опрос недели закрыт</b> (${h(weekKey)}). Лидеры — нужны арты:`, ...top.map((r, i) => `${MEDAL[i] ?? '•'} ${h(r.label)} — ${r.total} (TG ${r.tg} · DC ${r.dc})`)].join('\n');
}

// ---------- side effects (injectable for tests) ----------
export type DcResult = { status: number; body: any };
export type Ops = {
  tg: (method: string, body: Record<string, unknown>) => Promise<any>;
  discord: (method: string, path: string, body?: unknown) => Promise<DcResult>;
  sleep: (ms: number) => Promise<void>;
};
async function discordRest(method: string, path: string, body?: unknown): Promise<DcResult> {
  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) return { status: 0, body: { message: 'no DISCORD_BOT_TOKEN' } };
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetchWithTimeout(`https://discord.com/api/v10${path}`, {
      method, headers: { authorization: `Bot ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }, 20_000);
    const text = await r.text();
    let j: any = null; try { j = text ? JSON.parse(text) : null; } catch { j = { message: text.slice(0, 200) }; }
    if (r.status === 429) { await new Promise(res => setTimeout(res, Math.min(10_000, Math.ceil((Number(j?.retry_after) || 1) * 1000)))); continue; }
    return { status: r.status, body: j };
  }
  return { status: 429, body: { message: 'rate limited' } };
}
let ops: Ops = { tg, discord: discordRest, sleep: ms => new Promise(r => setTimeout(r, ms)) };
export function _setOps(o: Partial<Ops> | null) { ops = o ? { ...ops, ...o } : { tg, discord: discordRest, sleep: ms => new Promise(r => setTimeout(r, ms)) }; }

/** Discord reaction counts per keycap, bot's own reaction excluded. */
export async function discordCounts(dc: { channelId: string; messageId: string }, n: number): Promise<{ ok: true; counts: number[] } | { ok: false; error: string }> {
  const r = await ops.discord('GET', `/channels/${dc.channelId}/messages/${dc.messageId}`);
  if (r.status !== 200) return { ok: false, error: `discord ${r.status} ${r.body?.message || ''}`.trim() };
  const counts = KEYCAPS.slice(0, n).map(k => {
    const x = (r.body?.reactions || []).find((re: any) => re?.emoji?.name === k);
    return x ? Math.max(0, (Number(x.count) || 0) - (x.me ? 1 : 0)) : 0;
  });
  return { ok: true, counts };
}
/** Owner-supplied Telegram counts for a poll that was closed by hand ("5,5,3,..." in option order). */
export function manualTgCounts(raw: string | undefined, n: number): number[] | null {
  const parts = String(raw ?? '').split(/[,;\s]+/).filter(Boolean);
  if (parts.length !== n) return null;
  const v = parts.map(Number);
  return v.every(x => Number.isInteger(x) && x >= 0 && x <= 1_000_000) ? v : null;
}
const isNetwork = (j: any) => /^network error/i.test(String(j?.description || ''));

export function slotFor(now: number, cfg = weeklyPollConfig()) {
  const at = slotOnOrBefore(now, cfg.weekday, cfg.hour, cfg.minute);
  return { at, weekKey: weekKeyFrom(at), nextAt: at + WEEK_MS };
}
export function nextPollPlan(now = Date.now(), cfg = weeklyPollConfig()) {
  const weekKey = slotFor(now, cfg).weekKey;
  const run = weekRun(weekKey);
  const season = seasonPlan(slotFor(now, cfg).at);
  if (run?.next) return { options: run.next, poolReset: false, season, question: run.question ?? season.question };
  return { ...planNextOptions({ ideas: topIdeas({ limit: 25, days: cfg.ideaDays, now }), history: themeHistory(), usedIdeas: usedIdeaIds(), season, weekKey, maxIdeas: cfg.maxIdeas }), season, question: season.question };
}

export type RunResult =
  | { ok: true; status: 'done'; weekKey: string; results: TallyRow[]; next: PollOption[]; tgMessageId?: number; dcMessageId?: string; warnings: string[] }
  | { ok: false; status: 'skipped' | 'failed' | 'uncertain'; weekKey: string; reason: string };

let running = false;
/**
 * One weekly run. Scheduled: only when WEEKLY_POLL=1, inside 36 h after the slot, once per week.
 * Manual (admin): any time; still once per week unless `force` (a finished/uncertain week is run again).
 */
export async function runWeeklyPoll(opts: { now?: number; manual?: boolean; force?: boolean; tgCounts?: number[]; themes?: string[] } = {}): Promise<RunResult> {
  const now = opts.now ?? Date.now();
  const cfg = weeklyPollConfig();
  const slot = slotFor(now, cfg);
  let weekKey = slot.weekKey;
  if (!opts.manual) {
    if (!cfg.enabled) return { ok: false, status: 'skipped', weekKey, reason: 'WEEKLY_POLL выключен' };
    if (now - slot.at > CATCHUP_MS) return { ok: false, status: 'skipped', weekKey, reason: 'слот слишком старый' };
  }
  let run = weekRun(weekKey);
  if (run && (run.status === 'done' || run.status === 'uncertain')) {
    if (!opts.force) return { ok: false, status: 'skipped', weekKey, reason: run.status === 'done' ? 'на этой неделе уже проведено' : 'прошлый запуск неясен (uncertain), нужен force' };
    weekKey = `${slot.weekKey}#${now}`; // forced re-run: a fresh step log
    run = null;
  }
  if (!opts.manual && run?.status === 'failed' && Number(run.steps.attempts || 0) >= 3) return { ok: false, status: 'skipped', weekKey, reason: '3 неудачные попытки, нужен ручной запуск' };
  if (running) return { ok: false, status: 'skipped', weekKey, reason: 'уже выполняется' };
  running = true;
  const r: WeekRun = run ?? { weekKey, status: 'running', manual: !!opts.manual, steps: {}, updatedAt: now };
  r.status = 'running'; r.error = undefined;
  const warnings: string[] = [];
  r.steps.attempts = Number(r.steps.attempts || 0) + 1;
  const fail = (status: 'failed' | 'uncertain', reason: string): RunResult => {
    r.status = status; r.error = reason; saveRun(r);
    reportError('weekly-poll', `${weekKey} ${status === 'uncertain' ? 'неясно, ушло ли сообщение (повторять вручную)' : 'ошибка'}: ${reason}`).catch(() => {});
    return { ok: false, status, weekKey, reason };
  };
  try {
    const cur = currentPoll();
    const chat = cur.tg?.chat ?? cfg.tgChat ?? getChannel()?.id ?? BOOTSTRAP.tg!.chat;
    // 1. close + count
    if (!r.results) {
      let tgCounts: number[] | null = null;
      if (cur.tg) {
        const s = await ops.tg('stopPoll', { chat_id: cur.tg.chat, message_id: cur.tg.messageId });
        if (s?.ok) tgCounts = (s.result?.options || []).map((o: any) => Number(o.voter_count) || 0);
        else if (/already been closed|poll has already|poll can't be stopped|POLL_CANT_BE_STOPPED/i.test(String(s?.description || ''))) {
          const manual = opts.tgCounts?.length === cur.options.length ? opts.tgCounts : manualTgCounts(process.env.WEEKLY_POLL_TG_COUNTS, cur.options.length);
          if (manual) { tgCounts = manual; warnings.push(`TG-опрос уже был закрыт: голоса TG взяты из ${opts.tgCounts ? 'запроса админа (tgCounts)' : 'WEEKLY_POLL_TG_COUNTS'}`); }
          else return fail('failed', 'TG-опрос уже закрыт вручную: голоса TG не прочитать. Передайте tgCounts в POST (или WEEKLY_POLL_TG_COUNTS, через запятую, по порядку вариантов) и запустите снова');
        }
        else return fail('failed', `stopPoll: ${s?.description || 'error'}`);
      }
      let dcC: number[] | null = null;
      if (cur.dc) {
        const d = await discordCounts(cur.dc, cur.options.length);
        if (d.ok) dcC = d.counts; else warnings.push(`Discord-реакции не прочитаны: ${d.error}`);
      }
      r.results = tally(cur.options, tgCounts, dcC);
      r.steps.closed = true;
      saveRun(r);
    }
    // 2. next poll (fixed once, so retries post the same options)
    if (!r.next) {
      const season = seasonPlan(slot.at);
      r.next = opts.themes?.length
        ? opts.themes.map(label => ({ label }))
        : planNextOptions({ ideas: topIdeas({ limit: 25, days: cfg.ideaDays, now }), history: themeHistory(), usedIdeas: usedIdeaIds(), season, weekKey: slot.weekKey, maxIdeas: cfg.maxIdeas }).options;
      r.question = season.question;
      saveRun(r);
    }
    const results = r.results, next = r.next, question = r.question ?? QUESTION;
    // 3. results in Telegram
    if (!r.steps.tgResults) {
      const m = await ops.tg('sendMessage', { chat_id: chat, text: resultsText(results, true), parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
      if (!m?.ok) return fail(isNetwork(m) ? 'uncertain' : 'failed', `итоги в TG: ${m?.description || 'error'}`);
      r.steps.tgResults = m.result?.message_id ?? true; saveRun(r);
    }
    // 4. results in Discord
    const dcChannel = cur.dc?.channelId ?? cfg.dcChannelId;
    if (!r.steps.dcResults && process.env.DISCORD_BOT_TOKEN) {
      let d: DcResult;
      try { d = await ops.discord('POST', `/channels/${dcChannel}/messages`, { content: resultsText(results, false), allowed_mentions: { parse: [] } }); }
      catch (e) { return fail('uncertain', `итоги в Discord: ${errText(e)}`); }
      if (d.status !== 200) return fail('failed', `итоги в Discord: ${d.status} ${d.body?.message || ''}`);
      r.steps.dcResults = String(d.body?.id || true); saveRun(r);
    }
    // 5. new Telegram poll (+ pin, unpin the old one)
    if (!r.steps.tgPoll) {
      const p = await ops.tg('sendPoll', { chat_id: chat, question, options: next.map(o => ({ text: o.label.slice(0, 100) })), is_anonymous: true, allows_multiple_answers: true });
      if (!p?.ok) return fail(isNetwork(p) ? 'uncertain' : 'failed', `новый опрос в TG: ${p?.description || 'error'}`);
      r.steps.tgPoll = Number(p.result?.message_id); saveRun(r);
    }
    const tgMessageId = Number(r.steps.tgPoll);
    if (!r.steps.tgPin) {
      if (cur.tg) { const u = await ops.tg('unpinChatMessage', { chat_id: cur.tg.chat, message_id: cur.tg.messageId }); if (!u?.ok) warnings.push(`unpin: ${u?.description || 'error'}`); }
      const pin = await ops.tg('pinChatMessage', { chat_id: chat, message_id: tgMessageId, disable_notification: true });
      if (!pin?.ok) warnings.push(`закреп в TG: ${pin?.description || 'error'}`);
      r.steps.tgPin = true; saveRun(r);
    }
    // 6. Discord copy with reactions
    let dcMessageId: string | undefined = typeof r.steps.dcPoll === 'string' ? r.steps.dcPoll : undefined;
    if (!r.steps.dcPoll && process.env.DISCORD_BOT_TOKEN) {
      let d: DcResult;
      try { d = await ops.discord('POST', `/channels/${dcChannel}/messages`, { content: discordPollText(next, question), allowed_mentions: { parse: [] } }); }
      catch (e) { return fail('uncertain', `опрос в Discord: ${errText(e)}`); }
      if (d.status !== 200) return fail('failed', `опрос в Discord: ${d.status} ${d.body?.message || ''}`);
      dcMessageId = String(d.body?.id || ''); r.steps.dcPoll = dcMessageId; saveRun(r);
    }
    if (dcMessageId && !r.steps.dcReactions) {
      for (const k of KEYCAPS.slice(0, next.length)) {
        try { const x = await ops.discord('PUT', `/channels/${dcChannel}/messages/${dcMessageId}/reactions/${encodeURIComponent(k)}/@me`); if (x.status !== 204 && x.status !== 200) warnings.push(`реакция ${k}: ${x.status}`); }
        catch (e) { warnings.push(`реакция ${k}: ${errText(e)}`); }
        await ops.sleep(300);
      }
      // Old vote: mark closed (kept for history), pin the new one when the bot may.
      if (cur.dc) {
        const old = await ops.discord('GET', `/channels/${cur.dc.channelId}/messages/${cur.dc.messageId}`).catch(() => null);
        if (old?.status === 200 && !String(old.body?.content || '').includes('🔒')) {
          await ops.discord('PATCH', `/channels/${cur.dc.channelId}/messages/${cur.dc.messageId}`, { content: `🔒 **Голосование закрыто / Voting closed**\n${String(old.body.content).slice(0, 1800)}` }).catch(() => null);
        }
      }
      const pin = await ops.discord('PUT', `/channels/${dcChannel}/pins/${dcMessageId}`).catch(() => null);
      if (!pin || (pin.status !== 204 && pin.status !== 200)) warnings.push(`закреп в Discord: ${pin?.status ?? 'error'}`);
      r.steps.dcReactions = true; saveRun(r);
    }
    // 7. state: new current poll, history, used ideas
    if (!r.steps.state) {
      kvSet('wp.current', JSON.stringify({ weekKey: slot.weekKey, tg: { chat, messageId: tgMessageId }, dc: dcMessageId ? { channelId: dcChannel, messageId: dcMessageId } : null, options: next, createdAt: now } satisfies PollState));
      const hist = [...themeHistory(), ...next.map(o => normTheme(o.label))];
      kvSet('wp.history', JSON.stringify(hist.slice(-200)));
      kvSet('wp.used_ideas', JSON.stringify([...usedIdeaIds(), ...next.flatMap(o => o.ideaId ? [o.ideaId] : [])].slice(-500)));
      r.steps.state = true; saveRun(r);
    }
    // 8. owner: which leaders need arts
    if (!r.steps.owner) {
      const owner = ownerTelegramId();
      if (owner) {
        const text = ownerLeadersText(results, slot.weekKey) + (warnings.length ? `\n\n⚠️ ${h(warnings.join('; '))}` : '');
        const o = await ops.tg('sendMessage', { chat_id: owner, text, parse_mode: 'HTML' });
        if (!o?.ok) warnings.push(`владельцу: ${o?.description || 'error'}`);
      }
      r.steps.owner = true;
    }
    r.status = 'done'; saveRun(r);
    console.log(`[weekly-poll] ${weekKey} done (${next.length} options${warnings.length ? `; ${warnings.length} warnings` : ''})`);
    return { ok: true, status: 'done', weekKey, results, next, tgMessageId, dcMessageId, warnings };
  } catch (e) {
    return fail('failed', errText(e));
  } finally {
    running = false;
  }
}

export type PinResult =
  | { ok: true; channelId: string; messageId: string; weekKey: string }
  | { ok: false; status: number; error: string; channelId?: string; messageId?: string };
/**
 * Pin the Discord copy of the CURRENT weekly poll (wp.current.dc) with the bot's own token, inside the server.
 * `expectMessageId` (optional) must match the current copy, so a stale id never pins the wrong message.
 * Idempotent: Discord answers 204 for an already pinned message too. Nothing is posted or edited.
 */
export async function pinCurrentDiscordPoll(expectMessageId?: string): Promise<PinResult> {
  const cur = currentPoll();
  if (!cur.dc) return { ok: false, status: 404, error: 'У текущего опроса нет копии в Discord' };
  const { channelId, messageId } = cur.dc;
  if (expectMessageId !== undefined && String(expectMessageId) !== String(messageId)) {
    return { ok: false, status: 409, error: `messageId ${expectMessageId} — не текущий опрос (текущий ${messageId})`, channelId, messageId };
  }
  const r = await ops.discord('PUT', `/channels/${channelId}/pins/${messageId}`).catch(e => ({ status: 0, body: { message: errText(e) } }) as DcResult);
  if (r.status === 204 || r.status === 200) {
    console.log(`[weekly-poll] pinned Discord poll ${messageId} in ${channelId}`);
    return { ok: true, channelId, messageId, weekKey: cur.weekKey };
  }
  const hint = r.status === 403 ? ' (нет права «Закреплять сообщения» / Manage Messages в этом канале)' : r.status === 404 ? ' (сообщение или канал не найдены)' : '';
  return { ok: false, status: 502, error: `Discord ${r.status}: ${String(r.body?.message || 'error').slice(0, 200)}${hint}`, channelId, messageId };
}

/** Admin preview: live Discord counts, next poll options, schedule and this week's status. Sends nothing. */
export async function previewWeeklyPoll(now = Date.now()) {
  const cfg = weeklyPollConfig();
  const slot = slotFor(now, cfg);
  const cur = currentPoll();
  let dc: number[] | null = null; let dcError: string | null = null;
  if (cur.dc && process.env.DISCORD_BOT_TOKEN) { const d = await discordCounts(cur.dc, cur.options.length).catch(e => ({ ok: false as const, error: errText(e) })); if (d.ok) dc = d.counts; else dcError = d.error; }
  const plan = nextPollPlan(now, cfg);
  return {
    enabled: cfg.enabled,
    schedule: { weekday: cfg.weekday, hour: cfg.hour, minute: cfg.minute, lastSlot: fmtYekt(slot.at), nextSlot: fmtYekt(slot.at > now ? slot.at : slot.nextAt), tz: 'Asia/Yekaterinburg' },
    week: slot.weekKey, run: weekRun(slot.weekKey),
    current: { ...cur, bootstrap: cur === BOOTSTRAP || cur.weekKey === 'routine' },
    discordCounts: dc, discordError: dcError,
    standings: tally(cur.options, null, dc),
    next: plan.options, poolReset: plan.poolReset,
    question: plan.question,
    season: { key: plan.season.season, name: plan.season.seasonName, exclusive: plan.season.exclusive, holidays: plan.season.holidays, week: plan.season.week },
  };
}

// ---------- scheduler ----------
let timer: ReturnType<typeof setInterval> | null = null;
export function startWeeklyPollScheduler(everyMs = 5 * 60_000) {
  if (timer) return;
  const tick = () => { if (weeklyPollConfig().enabled) runWeeklyPoll().catch(e => console.error('[weekly-poll] tick failed', errText(e))); };
  timer = setInterval(tick, everyMs);
  timer.unref?.();
  setTimeout(tick, 20_000).unref?.();
  console.log(`[weekly-poll] scheduler ${weeklyPollConfig().enabled ? 'on' : 'off (WEEKLY_POLL=1 to enable)'}`);
}
export function stopWeeklyPollScheduler() { if (timer) clearInterval(timer); timer = null; }
onShutdown(async () => stopWeeklyPollScheduler(), 'weekly-poll');

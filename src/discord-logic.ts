/** Discord command logic as plain data (raw API payloads) - no discord.js import, so it is unit-testable. */
import { db, pollResults, castVote } from './db.ts';
import { pollText, statusText, tasksText, bar, OPT_ICONS } from './format.ts';
import { bilingual } from './i18n.ts';
import { weekStats, addIdea, getIdea, IDEA, type ArtInfo } from './features.ts';
import { isDiscordOwner } from './auth.ts';
import { listPolls, pollView, castPollVote, listPublicIdeas, voteIdea, listContests, contestView, submitEntry, castContestVote, discordCreatedMs, type PollView } from './votes.ts';
import { LEVEL_ROLES } from './discord-server.ts';
import { getProfile, weeklyTop, allTimeTop, linkDiscord, setXpOptOut, isXpOptedOut, bar10, discordKeyFor, type LevelUpEvent } from './community.ts';

const COLOR = 0x9333ea;
export const INVITE_PERMISSIONS = 1024 + 2048 + 16384 + 32768 + 65536 + 268435456; // View Channels, Send Messages, Embed Links, Attach Files, Read History, Manage Roles (level roles)
export const inviteUrl = (appId: string) => `https://discord.com/oauth2/authorize?client_id=${appId}&scope=bot%20applications.commands&permissions=${INVITE_PERMISSIONS}`;

export const COMMANDS = [
  { name: 'vote', description: 'Голосование за следующий арт Кванти' },
  { name: 'idea', description: 'Предложить идею арта', description_localizations: { 'en-US': 'Suggest an art idea', 'en-GB': 'Suggest an art idea' }, options: [{ type: 3, name: 'text', description: `Идея (до ${IDEA.max} символов)`, description_localizations: { 'en-US': `Idea (up to ${IDEA.max} characters)`, 'en-GB': `Idea (up to ${IDEA.max} characters)` }, required: true, max_length: IDEA.max }] },
  { name: 'stats', description: 'Статистика голосов за неделю' },
  { name: 'status', description: 'Статус ноутбука (только владелец)' },
  { name: 'tasks', description: 'Список задач (только владелец)' },
  { name: 'rank', description: 'Мой уровень, XP и достижения', description_localizations: { 'en-US': 'My level, XP and achievements', 'en-GB': 'My level, XP and achievements' }, options: [{ type: 6, name: 'user', description: 'Чей профиль (по умолчанию твой)', description_localizations: { 'en-US': 'Whose profile (yours by default)', 'en-GB': 'Whose profile (yours by default)' }, required: false }] },
  { name: 'top', description: 'Таблица лидеров', description_localizations: { 'en-US': 'Leaderboard', 'en-GB': 'Leaderboard' }, options: [{ type: 3, name: 'period', description: 'Неделя или всё время', description_localizations: { 'en-US': 'Week or all time', 'en-GB': 'Week or all time' }, required: false, choices: [{ name: 'неделя / week', value: 'week' }, { name: 'всё время / all time', value: 'all' }] }] },
  { name: 'link', description: 'Связать с Telegram (код из /link в @Quanty101bot)', options: [{ type: 3, name: 'code', description: '6-значный код', required: true, min_length: 6, max_length: 6 }] },
  { name: 'xp', description: 'Участвовать в XP', options: [{ type: 3, name: 'mode', description: 'on — включить, off — выключить', required: true, choices: [{ name: 'включить', value: 'on' }, { name: 'выключить', value: 'off' }] }] },
  { name: 'setlevelchannel', description: 'Канал для анонсов новых уровней (только владелец)', options: [{ type: 7, name: 'channel', description: 'Текстовый канал (по умолчанию — текущий)', channel_types: [0, 5], required: false }] },
  { name: 'setchannel', description: 'Куда кросспостить новые арты (только владелец)', options: [{ type: 7, name: 'channel', description: 'Текстовый канал (по умолчанию — текущий)', channel_types: [0, 5], required: false }] },
  { name: 'polls', description: 'Открытые опросы' },
  { name: 'poll', description: 'Открыть опрос по номеру', options: [{ type: 4, name: 'id', description: 'Номер опроса', required: true }] },
  { name: 'ideas', description: 'Голосовать за идеи' },
  { name: 'contest', description: 'Конкурсы' },
  { name: 'entry', description: 'Сдать работу на конкурс', options: [
    { type: 3, name: 'title', description: 'Название работы', required: true, max_length: 120 },
    { type: 3, name: 'text', description: 'Описание', required: false, max_length: 1000 },
    { type: 4, name: 'contest', description: 'Номер конкурса', required: false },
  ] },
];

const kvGet = (k: string): string | null => (db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as any)?.v ?? null;
const kvSet = (k: string, v: string) => { db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v); };
export const crosspostChannelId = () => kvGet('dc.channel');
export const levelChannelId = () => kvGet('dc.levelchannel');
export { kvGet, kvSet };
export const setInviteUrl = (u: string) => kvSet('dc.invite', u);
export const getInviteUrl = () => kvGet('dc.invite');

export function votePayload(note = '') {
  const { options, total } = pollResults();
  const max = Math.max(0, ...options.map(o => o.votes));
  const desc = options.map((o, i) => {
    const pct = total ? Math.round(o.votes / total * 100) : 0;
    return `${OPT_ICONS[i % OPT_ICONS.length]} **${o.title}**${max > 0 && o.votes === max ? ' 👑' : ''}\n\`${bar(pct)}\` **${pct}%** · ${o.votes}`;
  }).join('\n\n') || 'Вариантов пока нет.';
  const rows: any[] = [];
  const opts = options.slice(0, 25);
  for (let i = 0; i < opts.length; i += 5) {
    rows.push({ type: 1, components: opts.slice(i, i + 5).map((o, k) => {
      const pct = total ? Math.round(o.votes / total * 100) : 0;
      return { type: 2, style: 1, custom_id: `vote:${o.id}`, label: `${OPT_ICONS[(i + k) % OPT_ICONS.length]} ${o.title} · ${pct}%`.slice(0, 80) };
    }) });
  }
  return { content: note, embeds: [{
    title: bilingual('🗳 Какой арт Кванти будет следующим?', '🗳 Which Quanty art should be next?'),
    description: desc, color: COLOR,
    footer: { text: bilingual(`Всего голосов: ${total}`, `Total votes: ${total}`) },
  }], components: rows };
}

export function statsPayload() {
  const s = weekStats();
  const max = Math.max(1, ...s.days.map(d => d.votes));
  const chart = s.days.map(d => `${d.label} ${d.date} ${bar(Math.round(d.votes / max * 100))} ${d.votes}`).join('\n');
  return { embeds: [{
    title: bilingual('📊 Голоса за неделю', '📊 Votes this week'), color: COLOR,
    description: bilingual(
      `🗳 Всего: **${s.total}**\n👥 Участников: **${s.unique}**\n👑 Лидер: ${s.leader ? `**${s.leader.title}** — ${s.leader.votes} (${s.leader.pct}%)` : 'пока нет'}`,
      `🗳 Total: **${s.total}**\n👥 Voters: **${s.unique}**\n👑 Leader: ${s.leader ? `**${s.leader.title}** — ${s.leader.votes} (${s.leader.pct}%)` : 'none yet'}`,
    ) + `\n\n\`\`\`\n${chart}\n\`\`\``,
  }] };
}

export type Deps = { notifyIdea: (idea: any) => Promise<void> | void };
export type Cmd = { name: string; userId: string; userName: string; text?: string; channelId?: string; currentChannelId?: string; targetUserId?: string; targetName?: string; period?: string; code?: string; mode?: string; pollId?: number; contestId?: number; title?: string };
const NOT_OWNER = 'Не знаю такую команду. Есть: /vote, /idea, /stats, /rank, /top, /link, /xp, /polls, /poll, /ideas, /contest, /entry';
const clip = (s: string) => (s.length > 1900 ? s.slice(0, 1899) + '…' : s);

export async function handleCommand(c: Cmd, deps: Deps): Promise<any> {
  switch (c.name) {
    case 'vote': return votePayload();
    case 'stats': return statsPayload();
    case 'idea': {
      const r = addIdea('dc', `dc:${c.userId}`, c.userName, c.text || '');
      if (!r.ok) return { content: `⚠️ ${r.error}`, ephemeral: true };
      await deps.notifyIdea(getIdea(r.id));
      return { content: '💡 Спасибо за идею! Передал Кванти 💜', ephemeral: true };
    }
    case 'status': case 'tasks':
      if (!isDiscordOwner(c.userId)) return { content: NOT_OWNER, ephemeral: true };
      return { content: clip('```\n' + (c.name === 'status' ? statusText() : tasksText()) + '\n```') };
    case 'rank': return rankPayload(c.targetUserId || c.userId, c.targetName || c.userName);
    case 'top': return topPayload(c.period === 'all' ? 'all' : 'week');
    case 'link': {
      const r = linkDiscord(`dc:${c.userId}`, c.code || c.text || '');
      return { content: r.ok ? `🔗 Готово! Discord и Telegram связаны${r.mergedXp ? `, перенесено ${r.mergedXp} XP` : ''}. Уровень теперь общий.\n🔗 Done! Discord and Telegram are linked${r.mergedXp ? `, ${r.mergedXp} XP moved` : ''}. One shared level now.` : `⚠️ ${r.error}`, ephemeral: true };
    }
    case 'xp': {
      const off = c.mode === 'off';
      setXpOptOut(`dc:${c.userId}`, off);
      return { content: off ? '🚫 XP выключен: ты не получаешь XP и не попадаешь в топы. Вернуть: /xp on\n🚫 XP off: no XP and no leaderboards. Turn back on: /xp on' : '✅ XP снова включён. / XP is on again.', ephemeral: true };
    }
    case 'setlevelchannel': {
      if (!isDiscordOwner(c.userId)) return { content: NOT_OWNER, ephemeral: true };
      const id = c.channelId || c.currentChannelId;
      if (!id) return { content: 'Не удалось определить канал.', ephemeral: true };
      kvSet('dc.levelchannel', id);
      return { content: `✅ Анонсы новых уровней будут в <#${id}>`, ephemeral: true };
    }
    case 'setchannel': {
      if (!isDiscordOwner(c.userId)) return { content: NOT_OWNER, ephemeral: true };
      const id = c.channelId || c.currentChannelId;
      if (!id) return { content: 'Не удалось определить канал.', ephemeral: true };
      kvSet('dc.channel', id);
      return { content: `✅ Новые арты будут кросспоститься в <#${id}>`, ephemeral: true };
    }
    case 'polls': return pollsListPayload();
    case 'poll': return pollMessage(c.pollId || 0, `dc:${c.userId}`) || { content: 'Опрос не найден.', ephemeral: true };
    case 'ideas': return ideasPayload(`dc:${c.userId}`);
    case 'contest': return contestsPayload(`dc:${c.userId}`);
    case 'entry': {
      const open = listContests({}).filter((x: any) => x.phase === 'submit');
      const cid = c.contestId || (open.length === 1 ? open[0]?.id ?? 0 : 0);
      if (!cid) return { content: open.length ? 'Укажи номер конкурса: /entry contest:…' : 'Сейчас нет конкурса, который принимает работы.', ephemeral: true };
      const r = submitEntry(cid, `dc:${c.userId}`, c.userName, c.title || '', c.text || '');
      return { content: r.ok ? `🎨 Работа принята в конкурс #${cid}.` : `⚠️ ${r.error}`, ephemeral: true };
    }
    default: return { content: NOT_OWNER, ephemeral: true };
  }
}

const dcKey = (userId: string) => `dc:${userId}`;
const born = (userId: string) => discordCreatedMs(userId);

function pollControls(view: PollView) {
  if (view.status !== 'open') return [];
  const opts = view.options.slice(0, 25);
  if (view.multi || opts.length > 5) {
    return [{ type: 1, components: [{
      type: 3, custom_id: `p:sel:${view.id}`, placeholder: view.multi ? `Выбери до ${view.maxChoices}` : 'Выбери вариант',
      min_values: 1, max_values: Math.min(view.multi ? view.maxChoices : 1, opts.length),
      options: opts.map(o => ({ label: o.title.slice(0, 100), value: String(o.id), default: o.mine, description: o.authored && view.blockOwn ? 'свой вариант' : undefined })),
    }] }];
  }
  const rows: any[] = [];
  for (let i = 0; i < opts.length; i += 5) {
    rows.push({ type: 1, components: opts.slice(i, i + 5).map(o => ({
      type: 2, style: o.mine ? 3 : 2, custom_id: `p:opt:${view.id}:${o.id}`, label: o.title.slice(0, 80),
    })) });
  }
  return rows;
}
export function pollMessage(pollId: number, userKey?: string, note = '') {
  const view = pollView(pollId, { userKey });
  if (!view) return null;
  const counts = view.hidden
    ? view.options.map(o => `${o.mine ? '✅ ' : ''}**${mdEscape(o.title)}**`).join('\n')
    : view.options.map(o => `**${mdEscape(o.title)}** — ${o.votes}`).join('\n');
  const when = view.closesAt ? `\nЗакроется <t:${Math.floor(view.closesAt / 1000)}:R>` : '';
  const hidden = view.hidden ? '\nСчёт скрыт до закрытия.' : '';
  const state = view.status === 'closed' ? '\nОпрос закрыт. Итоги выше, в канал победитель не уходит.' : '';
  return {
    content: note,
    embeds: [{ title: `🗳 ${mdEscape(view.title)}`.slice(0, 250), description: `${view.description ? mdEscape(view.description) + '\n\n' : ''}${counts || 'Вариантов нет'}${when}${hidden}${state}`.slice(0, 4000), color: COLOR, footer: { text: view.hidden ? `опрос #${view.id}` : `опрос #${view.id} · голосов ${view.total}` } }],
    components: pollControls(view),
  };
}
function pollsListPayload() {
  const open = listPolls({}).filter(p => p.status === 'open').slice(0, 5);
  if (!open.length) return { content: 'Открытых опросов нет.', ephemeral: true };
  return {
    embeds: [{ title: '🗳 Опросы', description: open.map(p => `**#${p.id}** ${p.title}`).join('\n'), color: COLOR }],
    components: [{ type: 1, components: open.map(p => ({ type: 2, style: 1, custom_id: `p:open:${p.id}`, label: `#${p.id} ${p.title}`.slice(0, 80) })) }],
  };
}
function ideasPayload(userKey: string) {
  const ideas = listPublicIdeas({ userKey }).filter(i => i.status === 'accepted').slice(0, 25);
  if (!ideas.length) return { content: 'Идей в голосовании пока нет.', ephemeral: true };
  return {
    embeds: [{ title: '💡 Идеи', color: COLOR, description: ideas.slice(0, 10).map(i => `${i.mine ? '✅ ' : ''}**#${i.id}** ${mdEscape(i.text)} — ${i.votes}`).join('\n').slice(0, 4000) }],
    components: [{ type: 1, components: [{
      type: 3, custom_id: 'i:sel', placeholder: 'Проголосовать за идею', min_values: 1, max_values: 1,
      options: ideas.map(i => ({ label: i.text.slice(0, 100), value: String(i.id), description: i.own ? 'твоя идея' : `${i.votes} голосов` })),
    }] }],
  };
}
function contestsPayload(userKey: string) {
  const list = (listContests({ userKey }) as any[]).slice(0, 5);
  if (!list.length) return { content: 'Конкурсов сейчас нет.', ephemeral: true };
  const phaseRu: Record<string, string> = { draft: 'черновик', submit: 'приём работ', vote: 'голосование', results: 'итоги' };
  return {
    embeds: [{ title: '🏁 Конкурсы', color: COLOR, description: list.map(c => `**#${c.id}** ${c.title} — ${phaseRu[c.phase] || c.phase}${c.jury ? ' · жюри' : ''}${c.audience ? ' · аудитория' : ''}`).join('\n') }],
    components: [{ type: 1, components: list.map(c => ({ type: 2, style: 2, custom_id: `c:open:${c.id}`, label: `#${c.id} ${c.title}`.slice(0, 80) })) }],
  };
}
function contestMessage(id: number, userKey: string) {
  const c = contestView(id, { userKey }) as any;
  if (!c) return { content: 'Конкурс не найден.', ephemeral: true };
  const lines = c.entries.filter((e: any) => e.status === 'in').slice(0, 25).map((e: any) => `**#${e.id}** ${mdEscape(e.title)}${e.votesAudience != null ? ` — ${e.votesAudience}` : ''}${e.votesJury != null ? ` · жюри ${e.votesJury}` : ''}`);
  const voteRows = c.phase === 'vote' ? [{ type: 1, components: [{
    type: 3, custom_id: `c:sel:${c.id}`, placeholder: 'Голос за работу', min_values: 1, max_values: 1,
    options: c.entries.filter((e: any) => e.status === 'in' && !e.own).slice(0, 25).map((e: any) => ({ label: e.title.slice(0, 100), value: String(e.id) })),
  }] }].filter(r => r.components[0].options.length) : [];
  const result = c.phase === 'results' && c.result ? `\n\nИтоги показаны здесь. В канал победитель не публикуется.` : '';
  return { embeds: [{ title: `🏁 ${mdEscape(c.title)}`.slice(0, 250), color: COLOR, description: `${c.description ? mdEscape(c.description) + '\n\n' : ''}${lines.join('\n') || 'Работ пока нет'}${result}`.slice(0, 4000) }], components: voteRows };
}

/** Button press. Legacy `vote:<id>` updates the art poll. Multi-poll errors stay ephemeral. */
export function handleButton(customId: string, userId: string, userName: string) {
  const m = /^vote:(\d+)$/.exec(customId);
  if (m) {
    const ok = castVote(dcKey(userId), Number(m[1]), userName);
    return votePayload(ok ? '' : '(вариант не найден)');
  }
  const open = /^p:open:(\d+)$/.exec(customId);
  if (open) return pollMessage(Number(open[1]), dcKey(userId));
  const opt = /^p:opt:(\d+):(\d+)$/.exec(customId);
  if (opt) {
    const r = castPollVote(Number(opt[1]), dcKey(userId), userName, [Number(opt[2])], Date.now(), born(userId));
    if (!r.ok) return { ephemeral: true, content: `⚠️ ${r.error}` };
    return pollMessage(Number(opt[1]), dcKey(userId));
  }
  const copen = /^c:open:(\d+)$/.exec(customId);
  if (copen) return contestMessage(Number(copen[1]), dcKey(userId));
  return null;
}

/** String select: multi-poll ballot, idea like, contest vote. */
export function handleSelect(customId: string, values: string[], userId: string, userName: string) {
  const key = dcKey(userId);
  const poll = /^p:sel:(\d+)$/.exec(customId);
  if (poll) {
    const r = castPollVote(Number(poll[1]), key, userName, values.map(Number), Date.now(), born(userId));
    if (!r.ok) return { ephemeral: true, content: `⚠️ ${r.error}` };
    return pollMessage(Number(poll[1]), key);
  }
  if (customId === 'i:sel') {
    const r = voteIdea(Number(values[0]), key, userName, Date.now(), born(userId));
    if (!r.ok) return { ephemeral: true, content: `⚠️ ${r.error}` };
    return { ephemeral: true, content: r.on ? `💜 Голос за идею учтён (${r.votes})` : `Голос снят (${r.votes})` };
  }
  const contest = /^c:sel:(\d+)$/.exec(customId);
  if (contest) {
    const r = castContestVote(Number(contest[1]), key, userName, Number(values[0]), Date.now(), born(userId));
    if (!r.ok) return { ephemeral: true, content: `⚠️ ${r.error}` };
    return contestMessage(Number(contest[1]), key);
  }
  return null;
}

/** Cross-post payload for a published art. */
export function crosspostPayload(info: ArtInfo, hasImage: boolean) {
  return {
    embeds: [{ title: '🎨 Новый арт Кванти! / New Quanty art!', description: info.caption.slice(0, 1500) || undefined, url: info.url || undefined, color: COLOR, ...(hasImage ? { image: { url: 'attachment://art.jpg' } } : {}) }],
  };
}

// ---------- community (XP / levels) ----------
export function rankPayload(userId: string, name: string) {
  const p = getProfile(`dc:${userId}`);
  const got = p.achievements.filter(a => a.unlocked);
  const titleName = mdEscape(String(name || 'Участник').slice(0, 80));
  return { embeds: [{
    title: `🏆 ${titleName}`.slice(0, 250), color: COLOR,
    description: `**Уровень / Level ${p.level}** · ${p.xp} XP${tierName(p.level) ? ` · ${tierName(p.level)}` : ''}\n\`${bar10(p.pct)}\` ${p.xp - p.levelFrom}/${p.levelTo - p.levelFrom} до / to ${p.level + 1}\n🔥 За неделю / This week: **${p.weekXp}** XP` +
      (p.optedOut ? '\n🚫 XP выключен / XP off' : '') + (p.userKey.startsWith('dc:') ? '\n🔗 Telegram не связан / not linked: /link' : ''),
    fields: [{ name: `Достижения / Achievements ${got.length}/${p.achievements.length}`, value: got.length ? got.map(a => `${a.icon} ${a.title}`).join('\n').slice(0, 1000) : 'пока нет / none yet' }],
  }], ephemeral: true };
}
export function topPayload(period: 'week' | 'all') {
  const medal = (n: number) => ['🥇', '🥈', '🥉'][n - 1] || `${n}.`;
  const rows = period === 'all'
    ? allTimeTop(10).map(r => `${medal(r.place)} **${mdEscape(r.name)}** — ур./lvl ${r.level}, ${r.xp} XP`)
    : weeklyTop(10).map(r => `${medal(r.place)} **${mdEscape(r.name)}** — ${r.weekXp} XP`);
  return { embeds: [{ title: period === 'all' ? '🏛 Топ за всё время / All-time top' : '🔥 Топ недели / Top of the week', color: COLOR, description: rows.join('\n') || 'Пока пусто — голосуй и предлагай идеи!\nEmpty so far: vote and suggest ideas!' }] };
}
/** Discord user id for a canonical key (dc:<id> or a tg: key linked to Discord). */
export function discordIdFor(userKey: string): string | null {
  const k = userKey.startsWith('dc:') ? userKey : discordKeyFor(userKey);
  return k ? k.slice(3) : null;
}
/** Name of the highest level role reached (🦊 Лисёнок / Kit ...), or ''. */
export const tierName = (level: number) => [...LEVEL_ROLES].reverse().find(r => level >= (r.level || 0))?.name || '';
const tierLine = (level: number, prev: number) => {
  const t = tierName(level);
  return t && t !== tierName(prev) ? `\n🏅 Новая роль / New role: **${t}**` : '';
};
export const levelUpPayload = (e: LevelUpEvent, discordId: string) => ({
  content: `🎉 <@${discordId}> достиг **${e.level} уровня**! (${e.xp} XP)${tierLine(e.level, e.prevLevel)}\n🎉 <@${discordId}> reached **level ${e.level}**! (${e.xp} XP)`, allowed_mentions: { users: [discordId] },
});

/** Escape Discord markdown/mentions in user-provided names. */
export const mdEscape = (s: string) => String(s ?? '').replace(/([\\*_~`|>#\[\]()<@:-])/g, '\\$1');
/** XP from Discord activity only counts on the community server: DISCORD_GUILD_ID, or (if unset) the bot's primary guild. */
export function isCommunityGuild(guildId: string | null | undefined, primaryGuildId: string | null | undefined, configured = process.env.DISCORD_GUILD_ID || '') {
  if (!guildId) return false;
  const target = configured.trim() || primaryGuildId || '';
  return !!target && guildId === target;
}

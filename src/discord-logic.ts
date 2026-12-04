/** Discord command logic as plain data (raw API payloads) - no discord.js import, so it is unit-testable. */
import { db, pollResults, castVote } from './db.ts';
import { pollText, statusText, tasksText, bar, OPT_ICONS } from './format.ts';
import { bilingual, ruEn, slashed, cmdText, choiceName, errorBoth } from './i18n.ts';
import { weekStats, addIdea, getIdea, IDEA, type ArtInfo } from './features.ts';
import { isDiscordOwner } from './auth.ts';
import { listPolls, pollView, castPollVote, listPublicIdeas, voteIdea, listContests, contestView, submitEntry, castContestVote, discordCreatedMs, type PollView } from './votes.ts';
import { LEVEL_ROLES } from './discord-server.ts';
import { siteUrlAbs, crossLinks } from './site.ts';
import { getProfile, weeklyTop, allTimeTop, linkDiscord, setXpOptOut, isXpOptedOut, bar10, discordKeyFor, type LevelUpEvent } from './community.ts';

const COLOR = 0x9333ea;
export const INVITE_PERMISSIONS = 1024 + 2048 + 16384 + 32768 + 65536 + 268435456; // View Channels, Send Messages, Embed Links, Attach Files, Read History, Manage Roles (level roles)
export const inviteUrl = (appId: string) => `https://discord.com/oauth2/authorize?client_id=${appId}&scope=bot%20applications.commands&permissions=${INVITE_PERMISSIONS}`;

const T = cmdText;
export const COMMANDS = [
  { name: 'vote', ...T('Голосование за следующий арт Кванти', 'Vote for the next Quanty art') },
  { name: 'idea', ...T('Предложить идею арта', 'Suggest an art idea'), options: [{ type: 3, name: 'text', ...T(`Идея (до ${IDEA.max} символов)`, `Idea (up to ${IDEA.max} characters)`), required: true, max_length: IDEA.max }] },
  { name: 'stats', ...T('Статистика голосов за неделю', 'Votes this week') },
  { name: 'status', ...T('Статус ноутбука (только владелец)', 'Laptop status (owner only)') },
  { name: 'tasks', ...T('Список задач (только владелец)', 'Task list (owner only)') },
  { name: 'rank', ...T('Мой уровень, XP и достижения', 'My level, XP and achievements'), options: [{ type: 6, name: 'user', ...T('Чей профиль (по умолчанию твой)', 'Whose profile (yours by default)'), required: false }] },
  { name: 'top', ...T('Таблица лидеров', 'Leaderboard'), options: [{ type: 3, name: 'period', ...T('Неделя или всё время', 'Week or all time'), required: false, choices: [{ ...choiceName('неделя', 'week'), value: 'week' }, { ...choiceName('всё время', 'all time'), value: 'all' }] }] },
  { name: 'link', ...T('Связать с Telegram (код из /link в @Quanty101bot)', 'Link Telegram (code from /link in @Quanty101bot)'), options: [{ type: 3, name: 'code', ...T('6-значный код', '6-digit code'), required: true, min_length: 6, max_length: 6 }] },
  { name: 'xp', ...T('Участвовать в XP', 'Take part in XP'), options: [{ type: 3, name: 'mode', ...T('on — включить, off — выключить', 'on to enable, off to disable'), required: true, choices: [{ ...choiceName('включить', 'on'), value: 'on' }, { ...choiceName('выключить', 'off'), value: 'off' }] }] },
  { name: 'setlevelchannel', ...T('Канал для анонсов уровней (владелец)', 'Level-up channel (owner)'), options: [{ type: 7, name: 'channel', ...T('Текстовый канал (по умолчанию текущий)', 'Text channel (current by default)'), channel_types: [0, 5], required: false }] },
  { name: 'setchannel', ...T('Куда кросспостить новые арты (владелец)', 'Where new arts are cross-posted (owner)'), options: [{ type: 7, name: 'channel', ...T('Текстовый канал (по умолчанию текущий)', 'Text channel (current by default)'), channel_types: [0, 5], required: false }] },
  { name: 'polls', ...T('Открытые опросы', 'Open polls') },
  { name: 'poll', ...T('Открыть опрос по номеру', 'Open a poll by number'), options: [{ type: 4, name: 'id', ...T('Номер опроса', 'Poll number'), required: true }] },
  { name: 'ideas', ...T('Голосовать за идеи', 'Vote for ideas') },
  { name: 'contest', ...T('Конкурсы', 'Contests') },
  { name: 'entry', ...T('Сдать работу на конкурс', 'Submit a contest entry'), options: [
    { type: 3, name: 'title', ...T('Название работы', 'Entry title'), required: true, max_length: 120 },
    { type: 3, name: 'text', ...T('Описание', 'Description'), required: false, max_length: 1000 },
    { type: 4, name: 'contest', ...T('Номер конкурса', 'Contest number'), required: false },
  ] },
  { name: 'site', ...T('Сайт Кванти: арты по темам, «Обо мне», ссылки', 'Quanty website: art by theme, About, links') },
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
  }).join('\n\n') || ruEn('Вариантов пока нет.', 'No options yet.');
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
const NOT_OWNER = ruEn('Не знаю такую команду. Есть: /site, /vote, /idea, /stats, /rank, /top, /link, /xp, /polls, /poll, /ideas, /contest, /entry', 'Unknown command. Available: /site, /vote, /idea, /stats, /rank, /top, /link, /xp, /polls, /poll, /ideas, /contest, /entry');
const NO_CHANNEL = ruEn('Не удалось определить канал.', 'Could not detect the channel.');
const clip = (s: string) => (s.length > 1900 ? s.slice(0, 1899) + '…' : s);

/** /site: website + Telegram bot links (link buttons, no custom ids). */
export function sitePayload(env = process.env) {
  const site = siteUrlAbs(env); const l = crossLinks(env);
  const buttons = [
    ...(site ? [{ type: 2, style: 5, label: '🌐 Сайт / Website', url: site }] : []),
    { type: 2, style: 5, label: '🤖 Telegram-бот / Bot', url: l.bot },
  ];
  return {
    content: ruEn(`🌐 Сайт Кванти — арты по темам, «Обо мне» и все ссылки${site ? `: ${site}` : ' (скоро)'}`, `🌐 Quanty’s website — art by theme, About and all links${site ? `: ${site}` : ' (soon)'}`),
    components: [{ type: 1, components: buttons }],
  };
}

export async function handleCommand(c: Cmd, deps: Deps): Promise<any> {
  switch (c.name) {
    case 'site': return sitePayload();
    case 'vote': return votePayload();
    case 'stats': return statsPayload();
    case 'idea': {
      const r = addIdea('dc', `dc:${c.userId}`, c.userName, c.text || '');
      if (!r.ok) return { content: errorBoth(r.error), ephemeral: true };
      await deps.notifyIdea(getIdea(r.id));
      return { content: ruEn('💡 Спасибо за идею! Передал Кванти 💜', '💡 Thanks for the idea! Passed it to Quanty 💜'), ephemeral: true };
    }
    case 'status': case 'tasks':
      if (!isDiscordOwner(c.userId)) return { content: NOT_OWNER, ephemeral: true };
      return { content: clip('```\n' + (c.name === 'status' ? statusText() : tasksText()) + '\n```') };
    case 'rank': return rankPayload(c.targetUserId || c.userId, c.targetName || c.userName);
    case 'top': return topPayload(c.period === 'all' ? 'all' : 'week');
    case 'link': {
      const r = linkDiscord(`dc:${c.userId}`, c.code || c.text || '');
      return { content: r.ok ? `🔗 Готово! Discord и Telegram связаны${r.mergedXp ? `, перенесено ${r.mergedXp} XP` : ''}. Уровень теперь общий.\n🔗 Done! Discord and Telegram are linked${r.mergedXp ? `, ${r.mergedXp} XP moved` : ''}. One shared level now.` : errorBoth(r.error), ephemeral: true };
    }
    case 'xp': {
      const off = c.mode === 'off';
      setXpOptOut(`dc:${c.userId}`, off);
      return { content: off ? '🚫 XP выключен: ты не получаешь XP и не попадаешь в топы. Вернуть: /xp on\n🚫 XP off: no XP and no leaderboards. Turn back on: /xp on' : ruEn('✅ XP снова включён.', '✅ XP is on again.'), ephemeral: true };
    }
    case 'setlevelchannel': {
      if (!isDiscordOwner(c.userId)) return { content: NOT_OWNER, ephemeral: true };
      const id = c.channelId || c.currentChannelId;
      if (!id) return { content: NO_CHANNEL, ephemeral: true };
      kvSet('dc.levelchannel', id);
      return { content: ruEn(`✅ Анонсы новых уровней будут в <#${id}>`, `✅ Level-up announcements go to <#${id}>`), ephemeral: true };
    }
    case 'setchannel': {
      if (!isDiscordOwner(c.userId)) return { content: NOT_OWNER, ephemeral: true };
      const id = c.channelId || c.currentChannelId;
      if (!id) return { content: NO_CHANNEL, ephemeral: true };
      kvSet('dc.channel', id);
      return { content: ruEn(`✅ Новые арты будут кросспоститься в <#${id}>`, `✅ New arts will be cross-posted to <#${id}>`), ephemeral: true };
    }
    case 'polls': return pollsListPayload();
    case 'poll': return pollMessage(c.pollId || 0, `dc:${c.userId}`) || { content: ruEn('Опрос не найден.', 'Poll not found.'), ephemeral: true };
    case 'ideas': return ideasPayload(`dc:${c.userId}`);
    case 'contest': return contestsPayload(`dc:${c.userId}`);
    case 'entry': {
      const open = listContests({}).filter((x: any) => x.phase === 'submit');
      const cid = c.contestId || (open.length === 1 ? open[0]?.id ?? 0 : 0);
      if (!cid) return { content: open.length ? ruEn('Укажи номер конкурса: /entry contest:…', 'Specify the contest number: /entry contest:…') : ruEn('Сейчас нет конкурса, который принимает работы.', 'No contest is taking entries right now.'), ephemeral: true };
      const r = submitEntry(cid, `dc:${c.userId}`, c.userName, c.title || '', c.text || '');
      return { content: r.ok ? ruEn(`🎨 Работа принята в конкурс #${cid}.`, `🎨 Entry accepted into contest #${cid}.`) : errorBoth(r.error), ephemeral: true };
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
      type: 3, custom_id: `p:sel:${view.id}`, placeholder: view.multi ? slashed(`Выбери до ${view.maxChoices}`, `Pick up to ${view.maxChoices}`) : slashed('Выбери вариант', 'Pick an option'),
      min_values: 1, max_values: Math.min(view.multi ? view.maxChoices : 1, opts.length),
      options: opts.map(o => ({ label: o.title.slice(0, 100), value: String(o.id), default: o.mine, description: o.authored && view.blockOwn ? slashed('свой вариант', 'your option') : undefined })),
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
  const when = view.closesAt ? `\nЗакроется / Closes <t:${Math.floor(view.closesAt / 1000)}:R>` : '';
  const hidden = view.hidden ? '\nСчёт скрыт до закрытия. / Results are hidden until it closes.' : '';
  const state = view.status === 'closed' ? '\n' + ruEn('Опрос закрыт. Итоги выше, в канал победитель не уходит.', 'The poll is closed. Results are above; the winner is not posted to the channel.') : '';
  return {
    content: note,
    embeds: [{ title: `🗳 ${mdEscape(view.title)}`.slice(0, 250), description: `${view.description ? mdEscape(view.description) + '\n\n' : ''}${counts || slashed('Вариантов нет', 'No options')}${when}${hidden}${state}`.slice(0, 4000), color: COLOR, footer: { text: view.hidden ? `опрос / poll #${view.id}` : `опрос / poll #${view.id} · голосов / votes ${view.total}` } }],
    components: pollControls(view),
  };
}
function pollsListPayload() {
  const open = listPolls({}).filter(p => p.status === 'open').slice(0, 5);
  if (!open.length) return { content: ruEn('Открытых опросов нет.', 'No open polls.'), ephemeral: true };
  return {
    embeds: [{ title: '🗳 Опросы / Polls', description: open.map(p => `**#${p.id}** ${p.title}`).join('\n'), color: COLOR }],
    components: [{ type: 1, components: open.map(p => ({ type: 2, style: 1, custom_id: `p:open:${p.id}`, label: `#${p.id} ${p.title}`.slice(0, 80) })) }],
  };
}
function ideasPayload(userKey: string) {
  const ideas = listPublicIdeas({ userKey }).filter(i => i.status === 'accepted').slice(0, 25);
  if (!ideas.length) return { content: ruEn('Идей в голосовании пока нет.', 'No ideas in the vote yet.'), ephemeral: true };
  return {
    embeds: [{ title: '💡 Идеи / Ideas', color: COLOR, description: ideas.slice(0, 10).map(i => `${i.mine ? '✅ ' : ''}**#${i.id}** ${mdEscape(i.text)} — ${i.votes}`).join('\n').slice(0, 4000) }],
    components: [{ type: 1, components: [{
      type: 3, custom_id: 'i:sel', placeholder: slashed('Проголосовать за идею', 'Vote for an idea'), min_values: 1, max_values: 1,
      options: ideas.map(i => ({ label: i.text.slice(0, 100), value: String(i.id), description: i.own ? slashed('твоя идея', 'your idea') : `${i.votes} голосов / votes` })),
    }] }],
  };
}
function contestsPayload(userKey: string) {
  const list = (listContests({ userKey }) as any[]).slice(0, 5);
  if (!list.length) return { content: ruEn('Конкурсов сейчас нет.', 'No contests right now.'), ephemeral: true };
  const phaseRu: Record<string, string> = { draft: 'черновик / draft', submit: 'приём работ / submissions', vote: 'голосование / voting', results: 'итоги / results' };
  return {
    embeds: [{ title: '🏁 Конкурсы / Contests', color: COLOR, description: list.map(c => `**#${c.id}** ${c.title} — ${phaseRu[c.phase] || c.phase}${c.jury ? ' · жюри / jury' : ''}${c.audience ? ' · аудитория / audience' : ''}`).join('\n') }],
    components: [{ type: 1, components: list.map(c => ({ type: 2, style: 2, custom_id: `c:open:${c.id}`, label: `#${c.id} ${c.title}`.slice(0, 80) })) }],
  };
}
function contestMessage(id: number, userKey: string) {
  const c = contestView(id, { userKey }) as any;
  if (!c) return { content: ruEn('Конкурс не найден.', 'Contest not found.'), ephemeral: true };
  const lines = c.entries.filter((e: any) => e.status === 'in').slice(0, 25).map((e: any) => `**#${e.id}** ${mdEscape(e.title)}${e.votesAudience != null ? ` — ${e.votesAudience}` : ''}${e.votesJury != null ? ` · жюри / jury ${e.votesJury}` : ''}`);
  const voteRows = c.phase === 'vote' ? [{ type: 1, components: [{
    type: 3, custom_id: `c:sel:${c.id}`, placeholder: slashed('Голос за работу', 'Vote for an entry'), min_values: 1, max_values: 1,
    options: c.entries.filter((e: any) => e.status === 'in' && !e.own).slice(0, 25).map((e: any) => ({ label: e.title.slice(0, 100), value: String(e.id) })),
  }] }].filter(r => r.components[0].options.length) : [];
  const result = c.phase === 'results' && c.result ? '\n\n' + ruEn('Итоги показаны здесь. В канал победитель не публикуется.', 'Results are shown here. The winner is not posted to the channel.') : '';
  return { embeds: [{ title: `🏁 ${mdEscape(c.title)}`.slice(0, 250), color: COLOR, description: `${c.description ? mdEscape(c.description) + '\n\n' : ''}${lines.join('\n') || slashed('Работ пока нет', 'No entries yet')}${result}`.slice(0, 4000) }], components: voteRows };
}

/** Button press. Legacy `vote:<id>` updates the art poll. Multi-poll errors stay ephemeral. */
export function handleButton(customId: string, userId: string, userName: string) {
  const m = /^vote:(\d+)$/.exec(customId);
  if (m) {
    const ok = castVote(dcKey(userId), Number(m[1]), userName);
    return votePayload(ok ? '' : '(вариант не найден / option not found)');
  }
  const open = /^p:open:(\d+)$/.exec(customId);
  if (open) return pollMessage(Number(open[1]), dcKey(userId));
  const opt = /^p:opt:(\d+):(\d+)$/.exec(customId);
  if (opt) {
    const r = castPollVote(Number(opt[1]), dcKey(userId), userName, [Number(opt[2])], Date.now(), born(userId));
    if (!r.ok) return { ephemeral: true, content: errorBoth(r.error) };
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
    if (!r.ok) return { ephemeral: true, content: errorBoth(r.error) };
    return pollMessage(Number(poll[1]), key);
  }
  if (customId === 'i:sel') {
    const r = voteIdea(Number(values[0]), key, userName, Date.now(), born(userId));
    if (!r.ok) return { ephemeral: true, content: errorBoth(r.error) };
    return { ephemeral: true, content: r.on ? ruEn(`💜 Голос за идею учтён (${r.votes})`, `💜 Idea vote counted (${r.votes})`) : ruEn(`Голос снят (${r.votes})`, `Vote removed (${r.votes})`) };
  }
  const contest = /^c:sel:(\d+)$/.exec(customId);
  if (contest) {
    const r = castContestVote(Number(contest[1]), key, userName, Number(values[0]), Date.now(), born(userId));
    if (!r.ok) return { ephemeral: true, content: errorBoth(r.error) };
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
/** English names for community.ts achievements (Discord shows "рус / eng"). */
export const ACHIEVEMENT_EN: Record<string, string> = {
  first_like: 'First like', likes_given_10: '10 likes', likes_given_50: '50 likes', first_vote: 'First vote', votes_10: 'Voter',
  first_idea: 'Idea maker', idea_accepted: 'Co-author', published: 'Published', streak_3: '3-day streak', streak_7: '7-day streak',
  likes_10: 'Fan favourite', chatter_50: 'Soul of the server', art_fan: 'Art lover', linked: 'Everywhere at home', level_5: 'Level 5', level_10: 'Level 10',
};
export const achievementTitle = (a: { code?: string; title: string }) => (a.code && ACHIEVEMENT_EN[a.code] ? slashed(a.title, ACHIEVEMENT_EN[a.code]) : a.title);
export function rankPayload(userId: string, name: string) {
  const p = getProfile(`dc:${userId}`);
  const got = p.achievements.filter(a => a.unlocked);
  const titleName = mdEscape(String(name || 'Участник / Member').slice(0, 80));
  return { embeds: [{
    title: `🏆 ${titleName}`.slice(0, 250), color: COLOR,
    description: `**Уровень / Level ${p.level}** · ${p.xp} XP${tierName(p.level) ? ` · ${tierName(p.level)}` : ''}\n\`${bar10(p.pct)}\` ${p.xp - p.levelFrom}/${p.levelTo - p.levelFrom} до / to ${p.level + 1}\n🔥 За неделю / This week: **${p.weekXp}** XP` +
      (p.optedOut ? '\n🚫 XP выключен / XP off' : '') + (p.userKey.startsWith('dc:') ? '\n🔗 Telegram не связан / not linked: /link' : ''),
    fields: [{ name: `Достижения / Achievements ${got.length}/${p.achievements.length}`, value: got.length ? got.map(a => `${a.icon} ${achievementTitle(a)}`).join('\n').slice(0, 1000) : 'пока нет / none yet' }],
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

/** Discord command logic as plain data (raw API payloads) - no discord.js import, so it is unit-testable. */
import { db, pollResults, castVote } from './db.ts';
import { pollText, statusText, tasksText, bar, OPT_ICONS } from './format.ts';
import { bilingual } from './i18n.ts';
import { weekStats, addIdea, getIdea, IDEA, type ArtInfo } from './features.ts';
import { isDiscordOwner } from './auth.ts';
import { getProfile, weeklyTop, allTimeTop, linkDiscord, setXpOptOut, isXpOptedOut, bar10, discordKeyFor, type LevelUpEvent } from './community.ts';

const COLOR = 0x9333ea;
export const INVITE_PERMISSIONS = 1024 + 2048 + 16384 + 32768 + 65536 + 268435456; // View Channels, Send Messages, Embed Links, Attach Files, Read History, Manage Roles (level roles)
export const inviteUrl = (appId: string) => `https://discord.com/oauth2/authorize?client_id=${appId}&scope=bot%20applications.commands&permissions=${INVITE_PERMISSIONS}`;

export const COMMANDS = [
  { name: 'vote', description: 'Голосование за следующий арт Кванти' },
  { name: 'idea', description: 'Предложить идею арта', options: [{ type: 3, name: 'text', description: `Идея (до ${IDEA.max} символов)`, required: true, max_length: IDEA.max }] },
  { name: 'stats', description: 'Статистика голосов за неделю' },
  { name: 'status', description: 'Статус ноутбука (только владелец)' },
  { name: 'tasks', description: 'Список задач (только владелец)' },
  { name: 'rank', description: 'Мой уровень, XP и достижения', options: [{ type: 6, name: 'user', description: 'Чей профиль (по умолчанию твой)', required: false }] },
  { name: 'top', description: 'Таблица лидеров', options: [{ type: 3, name: 'period', description: 'Неделя или всё время', required: false, choices: [{ name: 'неделя', value: 'week' }, { name: 'всё время', value: 'all' }] }] },
  { name: 'link', description: 'Связать с Telegram (код из /link в @Quanty101bot)', options: [{ type: 3, name: 'code', description: '6-значный код', required: true, min_length: 6, max_length: 6 }] },
  { name: 'xp', description: 'Участвовать в XP', options: [{ type: 3, name: 'mode', description: 'on — включить, off — выключить', required: true, choices: [{ name: 'включить', value: 'on' }, { name: 'выключить', value: 'off' }] }] },
  { name: 'setlevelchannel', description: 'Канал для анонсов новых уровней (только владелец)', options: [{ type: 7, name: 'channel', description: 'Текстовый канал (по умолчанию — текущий)', channel_types: [0, 5], required: false }] },
  { name: 'setchannel', description: 'Куда кросспостить новые арты (только владелец)', options: [{ type: 7, name: 'channel', description: 'Текстовый канал (по умолчанию — текущий)', channel_types: [0, 5], required: false }] },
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
export type Cmd = { name: string; userId: string; userName: string; text?: string; channelId?: string; currentChannelId?: string; targetUserId?: string; targetName?: string; period?: string; code?: string; mode?: string };
const NOT_OWNER = 'Не знаю такую команду. Есть: /vote, /idea, /stats, /rank, /top, /link, /xp';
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
      return { content: r.ok ? `🔗 Готово! Discord и Telegram связаны${r.mergedXp ? `, перенесено ${r.mergedXp} XP` : ''}. Уровень теперь общий.` : `⚠️ ${r.error}`, ephemeral: true };
    }
    case 'xp': {
      const off = c.mode === 'off';
      setXpOptOut(`dc:${c.userId}`, off);
      return { content: off ? '🚫 XP выключен: ты не получаешь XP и не попадаешь в топы. Вернуть: /xp on' : '✅ XP снова включён.', ephemeral: true };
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
    default: return { content: NOT_OWNER, ephemeral: true };
  }
}

/** Button press `vote:<id>` -> data for interaction.update. */
export function handleButton(customId: string, userId: string, userName: string) {
  const m = /^vote:(\d+)$/.exec(customId);
  if (!m) return null;
  const ok = castVote(`dc:${userId}`, Number(m[1]), userName);
  return votePayload(ok ? '' : '(вариант не найден)');
}

/** Cross-post payload for a published art. */
export function crosspostPayload(info: ArtInfo, hasImage: boolean) {
  return {
    embeds: [{ title: '🎨 Новый арт Кванти!', description: info.caption.slice(0, 1500) || undefined, url: info.url || undefined, color: COLOR, ...(hasImage ? { image: { url: 'attachment://art.jpg' } } : {}) }],
  };
}

// ---------- community (XP / levels) ----------
export function rankPayload(userId: string, name: string) {
  const p = getProfile(`dc:${userId}`);
  const got = p.achievements.filter(a => a.unlocked);
  return { embeds: [{
    title: `🏆 ${name}`.slice(0, 250), color: COLOR,
    description: `**Уровень ${p.level}** · ${p.xp} XP\n\`${bar10(p.pct)}\` ${p.xp - p.levelFrom}/${p.levelTo - p.levelFrom} до ${p.level + 1}\n🔥 За неделю: **${p.weekXp}** XP` +
      (p.optedOut ? '\n🚫 XP выключен' : '') + (p.userKey.startsWith('dc:') ? '\n🔗 Telegram не связан: /link' : ''),
    fields: [{ name: `Достижения ${got.length}/${p.achievements.length}`, value: got.length ? got.map(a => `${a.icon} ${a.title}`).join('\n').slice(0, 1000) : 'пока нет' }],
  }], ephemeral: true };
}
export function topPayload(period: 'week' | 'all') {
  const medal = (n: number) => ['🥇', '🥈', '🥉'][n - 1] || `${n}.`;
  const rows = period === 'all'
    ? allTimeTop(10).map(r => `${medal(r.place)} **${mdEscape(r.name)}** — ур. ${r.level}, ${r.xp} XP`)
    : weeklyTop(10).map(r => `${medal(r.place)} **${mdEscape(r.name)}** — ${r.weekXp} XP`);
  return { embeds: [{ title: period === 'all' ? '🏛 Топ за всё время' : '🔥 Топ недели', color: COLOR, description: rows.join('\n') || 'Пока пусто — голосуй и предлагай идеи!' }] };
}
/** Discord user id for a canonical key (dc:<id> or a tg: key linked to Discord). */
export function discordIdFor(userKey: string): string | null {
  const k = userKey.startsWith('dc:') ? userKey : discordKeyFor(userKey);
  return k ? k.slice(3) : null;
}
export const levelUpPayload = (e: LevelUpEvent, discordId: string) => ({
  content: `🎉 <@${discordId}> достиг **${e.level} уровня**! (${e.xp} XP)`, allowed_mentions: { users: [discordId] },
});

/** Escape Discord markdown/mentions in user-provided names. */
export const mdEscape = (s: string) => String(s ?? '').replace(/([\\*_~`|>#\[\]()<@:-])/g, '\\$1');
/** XP from Discord activity only counts on the community server: DISCORD_GUILD_ID, or (if unset) the bot's primary guild. */
export function isCommunityGuild(guildId: string | null | undefined, primaryGuildId: string | null | undefined, configured = process.env.DISCORD_GUILD_ID || '') {
  if (!guildId) return false;
  const target = configured.trim() || primaryGuildId || '';
  return !!target && guildId === target;
}

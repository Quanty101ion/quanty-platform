/** Discord command logic as plain data (raw API payloads) - no discord.js import, so it is unit-testable. */
import { db, pollResults, castVote } from './db.ts';
import { pollText, statusText, tasksText, bar, OPT_ICONS } from './format.ts';
import { weekStats, addIdea, getIdea, IDEA, type ArtInfo } from './features.ts';
import { isDiscordOwner } from './auth.ts';

const COLOR = 0x9333ea;
export const INVITE_PERMISSIONS = 1024 + 2048 + 16384 + 32768 + 65536; // View Channels, Send Messages, Embed Links, Attach Files, Read History
export const inviteUrl = (appId: string) => `https://discord.com/oauth2/authorize?client_id=${appId}&scope=bot%20applications.commands&permissions=${INVITE_PERMISSIONS}`;

export const COMMANDS = [
  { name: 'vote', description: 'Голосование за следующий арт Кванти' },
  { name: 'idea', description: 'Предложить идею арта', options: [{ type: 3, name: 'text', description: `Идея (до ${IDEA.max} символов)`, required: true, max_length: IDEA.max }] },
  { name: 'stats', description: 'Статистика голосов за неделю' },
  { name: 'status', description: 'Статус ноутбука (только владелец)' },
  { name: 'tasks', description: 'Список задач (только владелец)' },
  { name: 'setchannel', description: 'Куда кросспостить новые арты (только владелец)', options: [{ type: 7, name: 'channel', description: 'Текстовый канал (по умолчанию — текущий)', channel_types: [0, 5], required: false }] },
];

const kvGet = (k: string): string | null => (db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as any)?.v ?? null;
const kvSet = (k: string, v: string) => { db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v); };
export const crosspostChannelId = () => kvGet('dc.channel');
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
  return { content: note, embeds: [{ title: '🗳 Какой арт Кванти будет следующим?', description: desc, color: COLOR, footer: { text: `Всего голосов: ${total}` } }], components: rows };
}

export function statsPayload() {
  const s = weekStats();
  const max = Math.max(1, ...s.days.map(d => d.votes));
  const chart = s.days.map(d => `${d.label} ${d.date} ${bar(Math.round(d.votes / max * 100))} ${d.votes}`).join('\n');
  return { embeds: [{
    title: '📊 Голоса за неделю', color: COLOR,
    description: `🗳 Всего: **${s.total}**\n👥 Участников: **${s.unique}**\n👑 Лидер: ${s.leader ? `**${s.leader.title}** — ${s.leader.votes} (${s.leader.pct}%)` : 'пока нет'}\n\n\`\`\`\n${chart}\n\`\`\``,
  }] };
}

export type Deps = { notifyIdea: (idea: any) => Promise<void> | void };
export type Cmd = { name: string; userId: string; userName: string; text?: string; channelId?: string; currentChannelId?: string };
const NOT_OWNER = 'Не знаю такую команду. Есть: /vote, /idea, /stats';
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

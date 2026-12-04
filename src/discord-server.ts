/**
 * Discord server features as plain data: roles, channel lookup, rules/18+ gate, welcome texts,
 * channel permission plans and the "art of the week" pick. No discord.js and no database import,
 * so it is unit-testable and scripts/discord-setup.ts can use it without opening the SQLite file.
 * Every public text is bilingual (RU / EN).
 */
import { bilingual } from './i18n.ts';
import { siteUrlAbs } from './site.ts';

export const COLOR = 0x9333ea;

// ---------- permissions (Discord bit flags) ----------
export const PERM = {
  CREATE_INVITE: 1n << 0n,
  ADD_REACTIONS: 1n << 6n,
  VIEW: 1n << 10n,
  SEND: 1n << 11n,
  MANAGE_MESSAGES: 1n << 13n,
  EMBED: 1n << 14n,
  ATTACH: 1n << 15n,
  HISTORY: 1n << 16n,
  CONNECT: 1n << 20n,
  SPEAK: 1n << 21n,
  CREATE_PUBLIC_THREADS: 1n << 35n,
  CREATE_PRIVATE_THREADS: 1n << 36n,
  SEND_IN_THREADS: 1n << 38n,
} as const;
/** What the bot needs in every channel it keeps working in after @everyone loses View Channel. */
export const BOT_CHANNEL_ALLOW = PERM.VIEW | PERM.SEND | PERM.EMBED | PERM.ATTACH | PERM.HISTORY | PERM.ADD_REACTIONS | PERM.MANAGE_MESSAGES;

// ---------- roles ----------
export type RoleSpec = { key: string; name: string; color: number; hoist: boolean; level?: number };
export const MEMBER_ROLE: RoleSpec = { key: 'member', name: '✅ Участник / Member', color: 0x22c55e, hoist: false };
export const ADULT_ROLE: RoleSpec = { key: 'adult', name: '🔞 18+', color: 0xef4444, hoist: false };
/** Level tiers. Only the highest reached tier is kept on a member (community.rolePlan). */
export const LEVEL_ROLES: RoleSpec[] = [
  { key: 'lvl2', level: 2, name: '🦊 Лисёнок / Kit', color: 0xf97316, hoist: true },
  { key: 'lvl5', level: 5, name: '✨ Фан / Fan', color: 0x38bdf8, hoist: true },
  { key: 'lvl10', level: 10, name: '💜 Старожил / Regular', color: 0xa855f7, hoist: true },
  { key: 'lvl15', level: 15, name: '👑 Легенда / Legend', color: 0xeab308, hoist: true },
];
export const ALL_ROLES: RoleSpec[] = [MEMBER_ROLE, ADULT_ROLE, ...LEVEL_ROLES];

/** Which roles already exist (exact name match) and which must be created. Never renames or deletes. */
export function planRoles(existing: { id: string; name: string }[], specs: RoleSpec[] = ALL_ROLES) {
  const found: Record<string, string> = {};
  const create: RoleSpec[] = [];
  for (const s of specs) {
    const r = existing.find(x => x.name === s.name);
    if (r) found[s.key] = String(r.id);
    else create.push(s);
  }
  return { found, create };
}
/** Body for POST /guilds/:id/roles. permissions "0": the role itself grants nothing, channel overwrites do. */
export const roleCreateBody = (s: RoleSpec) => ({ name: s.name, color: s.color, hoist: s.hoist, mentionable: false, permissions: '0' });
/** Level tiers from role ids by key: [{level, roleId}] sorted by level. */
export function levelTiersFrom(found: Record<string, string>) {
  return LEVEL_ROLES.filter(s => found[s.key]).map(s => ({ level: s.level!, roleId: found[s.key] }));
}
export const tiersToEnv = (t: { level: number; roleId: string }[]) => t.map(x => `${x.level}:${x.roleId}`).join(',');

// ---------- channels ----------
export const CHANNEL_KEYS = ['art', 'announce', 'ideas', 'rules', 'general'] as const;
export type ChannelKey = typeof CHANNEL_KEYS[number];
export type ChannelMap = Partial<Record<ChannelKey, string>>;
const CHANNEL_NAMES: Record<ChannelKey, string[]> = {
  art: ['арты', 'arts', 'art'],
  announce: ['объявления', 'announcements', 'news'],
  ideas: ['идеи-артов', 'art-ideas', 'ideas'],
  rules: ['правила', 'rules'],
  general: ['основной', 'general', 'чат', 'chat'],
};
const CHANNEL_ENV: Record<ChannelKey, string> = {
  art: 'DISCORD_ART_CHANNEL_ID', announce: 'DISCORD_ANNOUNCE_CHANNEL_ID', ideas: 'DISCORD_IDEAS_CHANNEL_ID',
  rules: 'DISCORD_RULES_CHANNEL_ID', general: 'DISCORD_GENERAL_CHANNEL_ID',
};
/** Channel name without emoji/decoration: "🎨арты" -> "арты". */
export const normName = (s: string) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}-]+/gu, '').replace(/^-+|-+$/g, '');
/** Separators between the Russian and the English half of a bilingual name: "🎨арты・arts", "📢 ИНФО · INFO", "a / b". */
const NAME_SEP = /[・·•|/]+/u;
/** Every way a channel name can match: the whole name and each language half. "🎨арты・arts" -> ["артыarts", "арты", "arts"]. */
export const nameParts = (s: string) => {
  const parts = String(s || '').split(NAME_SEP).map(normName).filter(Boolean);
  return [...new Set([normName(s), ...(parts.length > 1 ? parts : [])])];
};
const TEXT_TYPES = new Set([0, 5]);
/** Server channels by role: env override (DISCORD_*_CHANNEL_ID), otherwise the text channel with the known name. */
export function resolveChannels(channels: { id: string; name: string; type: number }[], env: Record<string, string | undefined> = process.env): ChannelMap {
  const out: ChannelMap = {};
  for (const key of CHANNEL_KEYS) {
    const forced = String(env[CHANNEL_ENV[key]] || '').trim();
    if (/^\d{5,25}$/.test(forced)) { out[key] = forced; continue; }
    for (const name of CHANNEL_NAMES[key]) {
      const hit = channels.find(c => TEXT_TYPES.has(Number(c.type)) && nameParts(c.name).includes(name));
      if (hit) { out[key] = String(hit.id); break; }
    }
  }
  return out;
}

/**
 * Where published arts are cross-posted. Priority: DISCORD_ART_CHANNEL_ID (explicit env), then the /setchannel
 * choice, then the resolved #арты channel. A /setchannel that points at the general chat is ignored when a
 * real art channel exists: arts must never land in #основной by accident.
 */
export function pickArtChannel(saved: string | null | undefined, map: ChannelMap, env: Record<string, string | undefined> = process.env): string | null {
  const forced = String(env.DISCORD_ART_CHANNEL_ID || '').trim();
  if (/^\d{5,25}$/.test(forced)) return forced;
  const s = String(saved || '').trim();
  if (s && !(map.art && map.general && s === map.general)) return s;
  return map.art || s || null;
}

// ---------- rules / 18+ gate ----------
export const GATE = { rules: 'gate:rules', age: 'gate:age', ageYes: 'gate:age:yes', ageNo: 'gate:age:no' } as const;
export const isGateButton = (customId: string) => String(customId || '').startsWith('gate:');

export function rulesGateMessage() {
  return {
    embeds: [{
      title: '✅ Принять правила / Accept rules', color: COLOR,
      description: bilingual(
        'Прочитай правила выше и нажми кнопку — откроются все каналы сервера и ты получишь роль **Участник**.',
        'Read the rules above and press the button: all server channels unlock and you get the **Member** role.',
      ),
    }],
    components: [{ type: 1, components: [{ type: 2, style: 3, custom_id: GATE.rules, label: '✅ Принять правила / Accept rules' }] }],
  };
}
export function ageGateMessage() {
  return {
    embeds: [{
      title: '🔞 Раздел 18+ / 18+ section', color: 0xef4444,
      description: bilingual(
        'Раздел 18+ виден только тем, кто подтвердил возраст. Нажимая кнопку, ты подтверждаешь, что тебе уже исполнилось 18 лет.',
        'The 18+ section is visible only to members who confirmed their age. By pressing the button you confirm that you are 18 or older.',
      ),
    }],
    components: [{ type: 1, components: [{ type: 2, style: 4, custom_id: GATE.age, label: 'Мне есть 18 / I am 18+' }] }],
  };
}

export type GateState = { memberRoleId: string | null; adultRoleId: string | null; hasMember: boolean; hasAdult: boolean };
/** What a gate button does. `mode: 'reply'` = new ephemeral message, `'update'` = edit the ephemeral confirm message. */
export type GateAction = { addRole: string | null; mode: 'reply' | 'update'; content: string; components?: any[]; announce?: boolean };
export function gateAction(customId: string, s: GateState): GateAction | null {
  const notReady = { addRole: null, mode: 'reply' as const, content: '⚠️ Роль ещё не настроена, напиши владельцу сервера. / The role is not set up yet, please tell the server owner.' };
  if (customId === GATE.rules) {
    if (!s.memberRoleId) return notReady;
    if (s.hasMember) return { addRole: null, mode: 'reply', content: '✅ Правила уже приняты, все каналы открыты. / Rules already accepted, all channels are open.' };
    return { addRole: s.memberRoleId, mode: 'reply', announce: true, content: '🎉 Добро пожаловать! Правила приняты, каналы открыты. / Welcome! Rules accepted, channels unlocked.' };
  }
  if (customId === GATE.age) {
    if (!s.adultRoleId) return notReady;
    if (s.memberRoleId && !s.hasMember) return { addRole: null, mode: 'reply', content: '⚠️ Сначала прими правила кнопкой выше. / Please accept the rules first (button above).' };
    if (s.hasAdult) return { addRole: null, mode: 'reply', content: '🔞 Возраст уже подтверждён, раздел 18+ открыт. / Age already confirmed, the 18+ section is open.' };
    return {
      addRole: null, mode: 'reply',
      content: '❓ Тебе точно исполнилось 18 лет? Ложное подтверждение нарушает правила сервера.\nAre you really 18 or older? A false confirmation breaks the server rules.',
      components: [{ type: 1, components: [
        { type: 2, style: 4, custom_id: GATE.ageYes, label: 'Да, мне 18+ / Yes, I am 18+' },
        { type: 2, style: 2, custom_id: GATE.ageNo, label: 'Нет / No' },
      ] }],
    };
  }
  if (customId === GATE.ageYes) {
    if (!s.adultRoleId) return { ...notReady, mode: 'update', components: [] };
    if (s.memberRoleId && !s.hasMember) return { addRole: null, mode: 'update', components: [], content: '⚠️ Сначала прими правила. / Please accept the rules first.' };
    if (s.hasAdult) return { addRole: null, mode: 'update', components: [], content: '🔞 Возраст уже подтверждён. / Age already confirmed.' };
    return { addRole: s.adultRoleId, mode: 'update', components: [], content: '🔞 Готово, раздел 18+ открыт. / Done, the 18+ section is open.' };
  }
  if (customId === GATE.ageNo) return { addRole: null, mode: 'update', components: [], content: '👌 Хорошо, раздел 18+ останется скрытым. / OK, the 18+ section stays hidden.' };
  return null;
}

// ---------- welcome ----------
export function welcomeDm(name: string, rulesChannelId?: string) {
  const where = rulesChannelId ? `<#${rulesChannelId}>` : '#📜правила・rules';
  return {
    content: [
      `👋 Привет, ${name}! Добро пожаловать на сервер **Quanty family** 💜`,
      `Загляни в ${where} и нажми «✅ Принять правила» — откроются арты, голосования и чат.`,
      '',
      `👋 Hi, ${name}! Welcome to **Quanty family** 💜`,
      `Open ${where} and press "✅ Accept rules" to unlock arts, polls and chat.`,
      ...(siteUrlAbs() ? ['', `🌐 Сайт / Website: ${siteUrlAbs()} · /site`] : []),
    ].join('\n'),
  };
}
export const welcomePublic = (userId: string) => ({
  content: `👋 Встречайте <@${userId}>! Правила приняты — добро пожаловать 💜\n👋 Say hi to <@${userId}>! Rules accepted, welcome 💜`,
  allowed_mentions: { users: [userId] },
});

// ---------- channel permission plans (used by scripts/discord-setup.ts after deploy) ----------
export type Overwrite = { id: string; type: number; allow: string; deny: string };
export type Chan = { id: string; name: string; type: number; parent_id?: string | null; position?: number; nsfw?: boolean; permission_overwrites?: Overwrite[] };

const big = (s: string | undefined) => { try { return BigInt(s || '0'); } catch { return 0n; } };
const sameOverwrites = (a: Overwrite[], b: Overwrite[]) => {
  const key = (o: Overwrite) => `${o.id}:${o.type}:${big(o.allow)}:${big(o.deny)}`;
  return a.map(key).sort().join('|') === b.map(key).sort().join('|');
};
function upsert(list: Overwrite[], o: Overwrite) {
  const i = list.findIndex(x => x.id === o.id);
  if (i >= 0) list[i] = o; else list.push(o);
}
/**
 * Hidden until a role: @everyone loses View Channel, `roleId` gets what @everyone was allowed plus View,
 * the bot (member overwrite) keeps what it needs. Other overwrites are kept as they are. Idempotent.
 */
export function gatedOverwrites(current: Overwrite[] = [], guildId: string, roleId: string, botUserId: string, extraRoleAllow = 0n): Overwrite[] {
  const out = current.map(o => ({ id: String(o.id), type: Number(o.type), allow: String(o.allow), deny: String(o.deny) }));
  const ev = out.find(o => o.id === guildId);
  const evAllow = big(ev?.allow), evDeny = big(ev?.deny);
  // @everyone's allows move to the role; @everyone keeps its denies plus View Channel.
  upsert(out, { id: guildId, type: 0, allow: '0', deny: String(evDeny | PERM.VIEW) });
  const role = out.find(o => o.id === roleId);
  const roleAllow = (big(role?.allow) | evAllow | PERM.VIEW | extraRoleAllow);
  upsert(out, { id: roleId, type: 0, allow: String(roleAllow), deny: String((big(role?.deny) | evDeny) & ~roleAllow) });
  const bot = out.find(o => o.id === botUserId);
  upsert(out, { id: botUserId, type: 1, allow: String(big(bot?.allow) | BOT_CHANNEL_ALLOW), deny: String(big(bot?.deny) & ~BOT_CHANNEL_ALLOW) });
  return out;
}
export const isInfoCategory = (c: Chan) => Number(c.type) === 4 && /инфо|info/.test(normName(c.name));
export const isAdultCategory = (c: Chan) => Number(c.type) === 4 && /18/.test(c.name);

export type GateChange = { id: string; name: string; type: number; before: Overwrite[]; after: Overwrite[] };
/**
 * "Before accepting the rules only ИНФО is visible": every category and channel outside the ИНФО category
 * (and outside the 18+ category, which has its own gate) becomes visible to the Member role only.
 */
export function planGate(channels: Chan[], guildId: string, memberRoleId: string, botUserId: string): GateChange[] {
  const byId = new Map(channels.map(c => [String(c.id), c]));
  const skipCat = (c: Chan) => isInfoCategory(c) || isAdultCategory(c);
  const changes: GateChange[] = [];
  for (const c of channels) {
    const parent = c.parent_id ? byId.get(String(c.parent_id)) : undefined;
    if (skipCat(c) || (parent && skipCat(parent))) continue;
    const before = (c.permission_overwrites || []).map(o => ({ ...o }));
    const after = gatedOverwrites(before, guildId, memberRoleId, botUserId);
    if (!sameOverwrites(before, after)) changes.push({ id: String(c.id), name: c.name, type: Number(c.type), before, after });
  }
  return changes;
}

export const ADULT_CATEGORY = '🔞 18+';
export const ADULT_CHANNELS = [
  { name: '🔞арты-18・arts-18', key: 'арты-18', topic: 'Арты 18+ (только чтение и реакции) / 18+ arts (read and react only)', readOnly: true },
  { name: '🔞чат-18・chat-18', key: 'чат-18', topic: 'Чат 18+ / 18+ chat', readOnly: false },
];
/** The existing 18+ channel for a spec, under its old ("🔞арты-18") or bilingual name. */
export const findAdultChannel = (channels: Chan[], categoryId: string, spec: { key: string }) =>
  channels.find(c => String(c.parent_id) === String(categoryId) && nameParts(c.name).includes(spec.key));

// ---------- bilingual names ----------
/**
 * Category and channel names in the "emoji рус · eng" format. Text channels use "・" and no spaces
 * (Discord lowercases them anyway). Matching is by the Russian part without emoji, so the plan works on
 * the old names ("🎨арты") and is a no-op once a channel already has its bilingual name.
 */
export const BILINGUAL_NAMES: { type: 'category' | 'text' | 'voice'; ru: string; name: string }[] = [
  { type: 'category', ru: 'инфо', name: '📢 ИНФО · INFO' },
  { type: 'category', ru: 'арты', name: '🎨 АРТЫ · ARTS' },
  { type: 'category', ru: 'общение', name: '💬 ОБЩЕНИЕ · CHAT' },
  { type: 'category', ru: 'текстовыеканалы', name: '💭 Текстовые каналы · Text channels' },
  { type: 'category', ru: 'голосовыеканалы', name: '🔊 Голосовые каналы · Voice channels' },
  { type: 'text', ru: 'объявления', name: '📢объявления・announcements' },
  { type: 'text', ru: 'правила', name: '📜правила・rules' },
  { type: 'text', ru: 'арты', name: '🎨арты・arts' },
  { type: 'text', ru: 'голосования', name: '🗳голосования・polls' },
  { type: 'text', ru: 'обсуждение-артов', name: '💬обсуждение-артов・art-talk' },
  { type: 'text', ru: 'идеи-артов', name: '💡идеи-артов・art-ideas' },
  { type: 'text', ru: 'основной', name: '💬основной・general' },
  { type: 'text', ru: 'игры', name: '🎮игры・games' },
  { type: 'text', ru: 'мемы-и-фото', name: '📸мемы-и-фото・memes-and-photos' },
  { type: 'text', ru: 'арты-18', name: '🔞арты-18・arts-18' },
  { type: 'text', ru: 'чат-18', name: '🔞чат-18・chat-18' },
  { type: 'voice', ru: 'основной', name: '🔊 Основной · General' },
];
const KIND: Record<number, 'category' | 'text' | 'voice'> = { 0: 'text', 5: 'text', 2: 'voice', 13: 'voice', 4: 'category' };
export type RenameChange = { id: string; type: number; before: string; after: string };
/** Which channels to rename to their bilingual name. Unknown channels and already renamed ones are left alone. */
export function planRenames(channels: Chan[]): RenameChange[] {
  const out: RenameChange[] = [];
  for (const c of channels) {
    const kind = KIND[Number(c.type)];
    if (!kind) continue;
    const ru = String(c.name || '').split(NAME_SEP).map(normName).filter(Boolean)[0] || '';
    const spec = BILINGUAL_NAMES.find(b => b.type === kind && b.ru === ru);
    if (spec && spec.name !== c.name) out.push({ id: String(c.id), type: Number(c.type), before: c.name, after: spec.name });
  }
  return out;
}
/** Overwrites for the 18+ category and its channels: hidden from @everyone, open to the 18+ role, the bot keeps access. */
export function adultOverwrites(guildId: string, adultRoleId: string, botUserId: string, readOnly: boolean): Overwrite[] {
  const read = PERM.VIEW | PERM.HISTORY | PERM.ADD_REACTIONS;
  const write = read | PERM.SEND | PERM.EMBED | PERM.ATTACH | PERM.SEND_IN_THREADS;
  const allow = readOnly ? read : write;
  const deny = readOnly ? PERM.SEND | PERM.SEND_IN_THREADS | PERM.CREATE_PUBLIC_THREADS | PERM.CREATE_PRIVATE_THREADS : 0n;
  return [
    { id: guildId, type: 0, allow: '0', deny: String(PERM.VIEW) },
    { id: adultRoleId, type: 0, allow: String(allow), deny: String(deny) },
    { id: botUserId, type: 1, allow: String(BOT_CHANNEL_ALLOW), deny: '0' },
  ];
}

// ---------- art of the week ----------
export type DcArtCandidate = { messageId: string; channelId: string; reactions: number; postedAt: number; imageUrl?: string; caption?: string };
export type GalleryScore = { galleryId: number; likes: number; discordMessageId?: string; title?: string; url?: string; fileId?: string };
export type ArtWinner = {
  score: number; discordReactions: number; galleryLikes: number;
  messageId: string | null; channelId: string | null; galleryId: number | null;
  imageUrl?: string; caption?: string; title?: string; url?: string; fileId?: string;
};
/**
 * One shared ballot: Discord reactions in the art channel plus gallery likes (Mini App) for the same art
 * (gallery_arts -> published_arts.discord_message_id). A gallery-only art competes with its likes.
 * Ties: earlier Discord post, then lower gallery id. Nothing with a score of 0 wins.
 */
export function pickArtOfWeek(dc: DcArtCandidate[], gallery: GalleryScore[]): ArtWinner | null {
  const byMsg = new Map<string, GalleryScore>();
  for (const g of gallery) if (g.discordMessageId) byMsg.set(String(g.discordMessageId), g);
  const used = new Set<number>();
  const rows: (ArtWinner & { order: number })[] = [];
  for (const c of dc) {
    const g = byMsg.get(String(c.messageId));
    if (g) used.add(g.galleryId);
    const likes = g?.likes ?? 0;
    rows.push({
      score: Math.max(0, c.reactions) + likes, discordReactions: Math.max(0, c.reactions), galleryLikes: likes,
      messageId: c.messageId, channelId: c.channelId, galleryId: g?.galleryId ?? null,
      imageUrl: c.imageUrl, caption: c.caption, title: g?.title, url: g?.url, fileId: g?.fileId, order: c.postedAt,
    });
  }
  for (const g of gallery) {
    if (used.has(g.galleryId)) continue;
    rows.push({
      score: g.likes, discordReactions: 0, galleryLikes: g.likes, messageId: null, channelId: null, galleryId: g.galleryId,
      title: g.title, url: g.url, fileId: g.fileId, order: Number.MAX_SAFE_INTEGER - 1e9 + g.galleryId,
    });
  }
  rows.sort((a, b) => b.score - a.score || a.order - b.order);
  const top = rows[0];
  if (!top || top.score <= 0) return null;
  const { order: _o, ...w } = top;
  return w;
}
export function artOfWeekPayload(w: ArtWinner, weekKey: string, guildId: string | null, hasImage: boolean) {
  const [y, mo, d] = weekKey.split('-');
  const jump = w.messageId && w.channelId && guildId ? `https://discord.com/channels/${guildId}/${w.channelId}/${w.messageId}` : '';
  const caption = String(w.caption || w.title || '').trim().slice(0, 300);
  const score = `❤️ ${w.score} (Discord: ${w.discordReactions}, галерея / gallery: ${w.galleryLikes})`;
  return {
    embeds: [{
      title: `🏆 Арт недели / Art of the week · ${d}.${mo}.${y}`, color: 0xeab308,
      description: [caption, bilingual(
        `Больше всего реакций и лайков за неделю.${jump ? `\n[Открыть пост](${jump})` : ''}`,
        `Most reactions and likes this week.${jump ? `\n[Open the post](${jump})` : ''}`,
      ), score].filter(Boolean).join('\n\n').slice(0, 4000),
      ...(w.url && /^https:\/\//.test(w.url) ? { url: w.url } : {}),
      ...(hasImage ? { image: { url: 'attachment://art-of-week.jpg' } } : {}),
    }],
  };
}

// ---------- ideas ----------
export const IDEA_LIKE = '👍';
export const ideaPostPayload = (id: number, name: string, text: string) => ({
  embeds: [{
    title: `💡 Идея #${id} / Idea #${id}`, color: COLOR,
    description: `${text.slice(0, 1500)}\n\n👤 ${name.slice(0, 80)}\n${IDEA_LIKE} — голосуй реакцией / vote with a reaction`,
  }],
});
export const ideaThanks = '💡 Идея сохранена! Ставьте 👍 — лучшие идеи попадут в следующее голосование.\n💡 Idea saved! React with 👍: the best ideas go into the next poll.';

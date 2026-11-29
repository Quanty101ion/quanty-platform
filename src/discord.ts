import { COMMANDS, handleCommand, handleButton, handleSelect, crosspostPayload, crosspostChannelId, inviteUrl, setInviteUrl, levelChannelId, levelUpPayload, discordIdFor, kvGet, kvSet, isCommunityGuild } from './discord-logic.ts';
import { awardXp, onLevelUp, rolePlan, lastWeekChampion, weekStart, rememberDiscordArt, isDiscordArt } from './community.ts';
import { onArtPublished } from './features.ts';
import { notifyOwnerIdea } from './telegram.ts';
import { tg, TOKEN as TG_TOKEN, uploadTimeoutMs } from './tgapi.ts';
import { setDiscordSender } from './publish.ts';
import { setDiscordEngagement } from './artmeta.ts';
import { isShuttingDown, reportError, setDiscordStatus } from './monitor.ts';
import { checkBot } from './ratelimit.ts';
import { errText, fetchWithTimeout, logError, retryConnect } from './net.ts';
import { onShutdown } from './shutdown.ts';

const TOO_FAST = 'Слишком часто. Подожди немного.';
let discordClient: { destroy: () => Promise<void> | void } | null = null;
let championTimer: ReturnType<typeof setInterval> | null = null;
let discordStopped = false;

/** Tests: a fake gateway client, so shutdown can be asserted without logging in. */
export function _setDiscordClient(c: { destroy: () => Promise<void> | void } | null) { discordClient = c; }

/** Stop the gateway client and its timers. Safe to call before/while startDiscord() runs. */
export async function stopDiscord() {
  discordStopped = true;
  if (championTimer) { clearInterval(championTimer); championTimer = null; }
  const c = discordClient;
  discordClient = null;
  if (!c) return;
  try { await c.destroy(); } catch (e) { logError('discord', e); }
}
onShutdown(stopDiscord, 'discord');

export const discordEnabled = () => !!process.env.DISCORD_BOT_TOKEN;

/** Optional Discord bot. Starts only when DISCORD_BOT_TOKEN is set. Logic lives in discord-logic.ts. */
export async function startDiscord() {
  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) { setDiscordStatus('disabled'); console.log('[discord] disabled (no DISCORD_BOT_TOKEN)'); return; }
  setDiscordStatus('starting');
  try {
  const d = await import('discord.js');
  if (discordStopped) return;
  const { Client, GatewayIntentBits, REST, Routes } = d as any;
  const { Partials } = d as any;
  // One REST timeout for all calls; art cross-posts upload files up to 10 MB, so use the upload timeout (~60 s).
  const timeout = uploadTimeoutMs();
  // discord.js REST retries timeouts and 5xx on its own, including message sends: a timed-out
  // post may already be in the channel. No hidden retries here; callers decide.
  const retries = 0;
  // GuildMessages: count activity for XP (message content is NOT read, no privileged intent needed). Reactions: XP for reactions on art posts.
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.GuildMessageReactions],
    partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User],
    rest: { timeout, retries },
  });
  discordClient = client;
  const rest = new REST({ version: '10', timeout, retries }).setToken(token);

  const registerFor = async (guildId: string) => {
    console.log(`[discord] guild: "${client.guilds.cache.get(guildId)?.name}" (${guildId})`);
    try { await rest.put(Routes.applicationGuildCommands(client.user.id, guildId), { body: COMMANDS }); console.log(`[discord] commands registered in guild ${guildId}`); }
    catch (e) {
      logError('discord', e);
      reportError('discord', `команды не зарегистрированы: ${errText(e)}`).catch(() => {});
    }
  };
  client.on('error', (e: any) => {
    const message = errText(e);
    setDiscordStatus('error', message);
    reportError('discord', message).catch(() => {});
  });
  client.on('shardDisconnect', () => {
    if (isShuttingDown()) return;
    setDiscordStatus('disconnected');
    reportError('discord', 'соединение с Discord разорвано').catch(() => {});
  });
  client.once('clientReady', async () => {
    setDiscordStatus('ready');
    const link = inviteUrl(client.user.id);
    setInviteUrl(link);
    console.log(`[discord] logged in as ${client.user.tag}; invite: ${link}`);
    console.log(`[discord] guilds: ${client.guilds.cache.size}${client.guilds.cache.size ? '' : ' (bot is not on any server yet - use the invite link)'}`);
    for (const g of client.guilds.cache.values()) await registerFor(g.id);
    rotateChampion().catch(e => console.error('[discord] champion rotation failed', e?.message));
    if (championTimer) clearInterval(championTimer);
    championTimer = setInterval(() => rotateChampion().catch(e => console.error('[discord] champion rotation failed', e?.message)), 60 * 60_000);
    championTimer.unref?.();
  });

  // ---------- community: XP, level roles, champion ----------
  const guild = async () => {
    const id = process.env.DISCORD_GUILD_ID;
    return id ? client.guilds.cache.get(id) ?? await client.guilds.fetch(id).catch(() => null) : client.guilds.cache.first() ?? null;
  };
  const syncLevelRoles = async (discordId: string, level: number) => {
    const g = await guild(); if (!g) return;
    const m = await g.members.fetch(discordId).catch(() => null); if (!m) return;
    const plan = rolePlan(level, [...m.roles.cache.keys()]);
    for (const r of plan.remove) await m.roles.remove(r, 'Quanty: уровень').catch((e: any) => console.error('[discord] role remove failed', e?.message));
    for (const r of plan.add) await m.roles.add(r, 'Quanty: уровень').catch((e: any) => console.error('[discord] role add failed', e?.message));
  };
  onLevelUp(async e => {
    const discordId = discordIdFor(e.userKey);
    if (!discordId || !client.isReady?.()) return;
    await syncLevelRoles(discordId, e.level);
    const chId = levelChannelId();
    if (chId && e.level > e.prevLevel) {
      const ch = await client.channels.fetch(chId).catch(() => null);
      if (ch?.isTextBased?.()) await ch.send(levelUpPayload(e, discordId)).catch((er: any) => console.error('[discord] level announce failed', er?.message));
    }
  });
  /** Rotating "champion of the week" role: on a new week the role moves to last week's #1 (if they have Discord). */
  async function rotateChampion() {
    const roleId = process.env.DISCORD_CHAMPION_ROLE_ID;
    if (!roleId) return;
    const week = String(weekStart());
    if (kvGet('dc.champion.week') === week) return;
    const g = await guild(); if (!g) return;
    const prev = kvGet('dc.champion.user');
    if (prev) { const m = await g.members.fetch(prev).catch(() => null); if (m) await m.roles.remove(roleId, 'Quanty: чемпион недели сменился').catch(() => {}); }
    const champ = lastWeekChampion();
    const discordId = champ ? discordIdFor(champ.userKey) : null;
    kvSet('dc.champion.user', '');
    if (discordId) {
      const m = await g.members.fetch(discordId).catch(() => null);
      if (m) { await m.roles.add(roleId, 'Quanty: чемпион недели'); kvSet('dc.champion.user', discordId); }
      const chId = levelChannelId();
      const ch = chId ? await client.channels.fetch(chId).catch(() => null) : null;
      if (m && ch?.isTextBased?.()) await ch.send({ content: `👑 Чемпион прошлой недели — <@${discordId}> (${champ!.weekXp} XP)!`, allowed_mentions: { users: [discordId] } }).catch(() => {});
    }
    kvSet('dc.champion.week', week);
    console.log(`[discord] champion rotated${discordId ? '' : ' (no Discord champion this week)'}`);
  }

  client.on('messageCreate', (m: any) => {
    if (!isCommunityGuild(m.guildId, client.guilds.cache.first()?.id) || m.author?.bot || m.system || m.webhookId) return; // other servers never give XP
    awardXp(`dc:${m.author.id}`, 'discord_message', { name: m.member?.displayName || m.author.globalName || m.author.username });
  });
  client.on('messageReactionAdd', (r: any, u: any) => {
    if (u?.bot || !isCommunityGuild(r?.message?.guildId, client.guilds.cache.first()?.id) || !isDiscordArt(r.message.id)) return;
    awardXp(`dc:${u.id}`, 'art_reaction', { eventKey: `dc:${r.message.id}`, name: u.globalName || u.username });
  });
  client.on('guildCreate', (g: any) => registerFor(g.id));

  const limited = async (i: any, fingerprint: string) => {
    const decision = checkBot('dc', String(i.user.id), String(i.channelId || i.user.id), fingerprint);
    if (decision.ok) return false;
    if (decision.notify) await i.reply({ content: TOO_FAST, flags: 64 });
    else if (i.isButton() || i.isStringSelectMenu?.()) await i.deferUpdate();
    else await i.reply({ content: '⏳', flags: 64 });
    return true;
  };
  client.on('interactionCreate', async (i: any) => {
    try {
      if (i.isChatInputCommand()) {
        const text = i.options.getString?.('text') ?? '';
        if (await limited(i, `${i.commandName}:${text}`)) return;
        const payload = await handleCommand({
          name: i.commandName, userId: i.user.id, userName: i.user.globalName || i.user.username,
          text: i.options.getString?.('text') ?? undefined, channelId: i.options.getChannel?.('channel')?.id, currentChannelId: i.channelId,
          targetUserId: i.options.getUser?.('user')?.id, targetName: i.options.getUser?.('user') ? (i.options.getUser('user').globalName || i.options.getUser('user').username) : undefined,
          period: i.options.getString?.('period') ?? undefined, code: i.options.getString?.('code') ?? undefined, mode: i.options.getString?.('mode') ?? undefined,
          pollId: i.options.getInteger?.('id') ?? undefined, contestId: i.options.getInteger?.('contest') ?? undefined, title: i.options.getString?.('title') ?? undefined,
        }, { notifyIdea: notifyOwnerIdea });
        const { ephemeral, ...rest2 } = payload;
        await i.reply({ ...rest2, ...(ephemeral ? { flags: 64 } : {}) });
      } else if (i.isButton() || i.isStringSelectMenu?.()) {
        if (!isCommunityGuild(i.guildId, client.guilds.cache.first()?.id)) {
          await i.reply({ content: 'Голосование в Discord доступно на сервере Кванти.', flags: 64 }).catch(() => {});
          return;
        }
        if (await limited(i, `${String(i.customId || '')}${i.values?.length ? ':' + i.values.join(',') : ''}`)) return;
        const name = i.user.globalName || i.user.username;
        const payload = i.isButton() ? handleButton(i.customId, i.user.id, name) : handleSelect(i.customId, i.values || [], i.user.id, name);
        if (!payload) return;
        if ('ephemeral' in payload && payload.ephemeral) await i.reply({ content: payload.content, flags: 64 });
        else await i.update(payload);
      }
    } catch (e) { logError('discord', e); }
  });

  // cross-post published arts to the channel chosen with /setchannel
  onArtPublished(async info => {
    if (info.kind !== 'art') return;
    const channelId = crosspostChannelId();
    if (!channelId) return;
    let bytes: Uint8Array | undefined = info.bytes;
    if (!bytes && info.fileId && TG_TOKEN) {
      try {
        const f = await tg('getFile', { file_id: info.fileId });
        if (f.ok) {
          const r = await retryConnect(() => fetchWithTimeout(`https://api.telegram.org/file/bot${TG_TOKEN}/${f.result.file_path}`, {}, uploadTimeoutMs()));
          if (r.ok) bytes = new Uint8Array(await r.arrayBuffer());
        }
      } catch (e) { logError('discord', e); }
    }
    const ch = await client.channels.fetch(channelId);
    if (!ch?.isTextBased?.()) return;
    const sent = await ch.send({ ...crosspostPayload(info, !!bytes), ...(bytes ? { files: [{ attachment: Buffer.from(bytes), name: 'art.jpg' }] } : {}) });
    if (sent?.id) rememberDiscordArt(sent.id);
  });

  // plain art cross-post (used by POST /api/publish-art): the same file, no text
  setDiscordSender(async (bytes, filename) => {
    const channelId = crosspostChannelId();
    if (!channelId) return { status: 'skipped', reason: 'канал для кросспоста не выбран (/setchannel)' };
    if (!client.isReady?.()) throw new Error('Discord ещё не подключился');
    const ch = await client.channels.fetch(channelId);
    if (!ch?.isTextBased?.()) throw new Error('выбранный канал не текстовый или недоступен');
    const sent = await ch.send({ files: [{ attachment: Buffer.from(bytes), name: filename }] });
    if (sent?.id) rememberDiscordArt(sent.id);
    return { status: 'sent', messageId: sent?.id ? String(sent.id) : '' };
  });

  setDiscordEngagement(async (messageId: string) => {
    if (!client.isReady?.()) return null;
    const channelId = crosspostChannelId();
    if (!channelId) return null;
    const ch = await client.channels.fetch(channelId);
    if (!ch?.isTextBased?.() || !ch.messages?.fetch) return null;
    const msg = await ch.messages.fetch(messageId);
    let reactions = 0;
    const cache = msg?.reactions?.cache;
    if (cache) for (const r of cache.values()) reactions += Number(r.count) || 0;
    return { reactions };
  });

  await client.login(token);
  } catch (e: any) {
    const message = errText(e);
    setDiscordStatus('error', message);
    console.error(`[discord] start error: ${message}`);
    await reportError('discord', `не удалось запустить: ${message}`).catch(() => {});
  }
}

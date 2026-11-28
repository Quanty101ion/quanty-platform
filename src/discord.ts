import { COMMANDS, handleCommand, handleButton, crosspostPayload, crosspostChannelId, inviteUrl, setInviteUrl } from './discord-logic.ts';
import { onArtPublished } from './features.ts';
import { notifyOwnerIdea } from './telegram.ts';
import { tg, TOKEN as TG_TOKEN } from './tgapi.ts';
import { setDiscordSender } from './publish.ts';
import { isShuttingDown, reportError, setDiscordStatus } from './monitor.ts';

export const discordEnabled = () => !!process.env.DISCORD_BOT_TOKEN;

/** Optional Discord bot. Starts only when DISCORD_BOT_TOKEN is set. Logic lives in discord-logic.ts. */
export async function startDiscord() {
  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) { setDiscordStatus('disabled'); console.log('[discord] disabled (no DISCORD_BOT_TOKEN)'); return; }
  setDiscordStatus('starting');
  try {
  const d = await import('discord.js');
  const { Client, GatewayIntentBits, REST, Routes } = d as any;
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  const rest = new REST({ version: '10' }).setToken(token);

  const registerFor = async (guildId: string) => {
    console.log(`[discord] guild: "${client.guilds.cache.get(guildId)?.name}" (${guildId})`);
    try { await rest.put(Routes.applicationGuildCommands(client.user.id, guildId), { body: COMMANDS }); console.log(`[discord] commands registered in guild ${guildId}`); }
    catch (e: any) {
      console.error(`[discord] command registration failed in ${guildId}: ${e?.message}`);
      reportError('discord', `команды не зарегистрированы: ${e?.message || e}`).catch(() => {});
    }
  };
  client.on('error', (e: any) => {
    const message = String(e?.message || e);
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
  });
  client.on('guildCreate', (g: any) => registerFor(g.id));

  client.on('interactionCreate', async (i: any) => {
    try {
      if (i.isChatInputCommand()) {
        const payload = await handleCommand({
          name: i.commandName, userId: i.user.id, userName: i.user.globalName || i.user.username,
          text: i.options.getString?.('text') ?? undefined, channelId: i.options.getChannel?.('channel')?.id, currentChannelId: i.channelId,
        }, { notifyIdea: notifyOwnerIdea });
        const { ephemeral, ...rest2 } = payload;
        await i.reply({ ...rest2, ...(ephemeral ? { flags: 64 } : {}) });
      } else if (i.isButton()) {
        const payload = handleButton(i.customId, i.user.id, i.user.globalName || i.user.username);
        if (payload) await i.update(payload);
      }
    } catch (e) { console.error('[discord] interaction error', e); }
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
        if (f.ok) { const r = await fetch(`https://api.telegram.org/file/bot${TG_TOKEN}/${f.result.file_path}`); if (r.ok) bytes = new Uint8Array(await r.arrayBuffer()); }
      } catch (e) { console.error('[discord] image download failed'); }
    }
    const ch = await client.channels.fetch(channelId);
    if (!ch?.isTextBased?.()) return;
    await ch.send({ ...crosspostPayload(info, !!bytes), ...(bytes ? { files: [{ attachment: Buffer.from(bytes), name: 'art.jpg' }] } : {}) });
  });

  // plain art cross-post (used by POST /api/publish-art): the same file, no text
  setDiscordSender(async (bytes, filename) => {
    const channelId = crosspostChannelId();
    if (!channelId) return { status: 'skipped', reason: 'канал для кросспоста не выбран (/setchannel)' };
    if (!client.isReady?.()) throw new Error('Discord ещё не подключился');
    const ch = await client.channels.fetch(channelId);
    if (!ch?.isTextBased?.()) throw new Error('выбранный канал не текстовый или недоступен');
    await ch.send({ files: [{ attachment: Buffer.from(bytes), name: filename }] });
    return { status: 'sent' };
  });

  await client.login(token);
  } catch (e: any) {
    const message = String(e?.message || e);
    setDiscordStatus('error', message);
    console.error('[discord] start error', e);
    await reportError('discord', `не удалось запустить: ${message}`).catch(() => {});
  }
}

import { COMMANDS, handleCommand, handleButton, crosspostPayload, crosspostChannelId, inviteUrl, setInviteUrl } from './discord-logic.ts';
import { onArtPublished } from './features.ts';
import { notifyOwnerIdea } from './telegram.ts';
import { tg, TOKEN as TG_TOKEN } from './tgapi.ts';
import { setDiscordSender } from './publish.ts';
import { checkBot } from './ratelimit.ts';
import { fetchWithTimeout, logError, netAttempts, netTimeoutMs, retryConnect } from './net.ts';

const TOO_FAST = 'Слишком часто. Подожди немного.';
let discordClient: { destroy: () => Promise<void> | void } | null = null;

export async function stopDiscord() {
  const c = discordClient;
  discordClient = null;
  if (!c) return;
  try { await c.destroy(); } catch (e) { logError('discord', e); }
}

export const discordEnabled = () => !!process.env.DISCORD_BOT_TOKEN;

/** Optional Discord bot. Starts only when DISCORD_BOT_TOKEN is set. Logic lives in discord-logic.ts. */
export async function startDiscord() {
  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) { console.log('[discord] disabled (no DISCORD_BOT_TOKEN)'); return; }
  const d = await import('discord.js');
  const { Client, GatewayIntentBits, REST, Routes } = d as any;
  const timeout = netTimeoutMs();
  const retries = Math.max(0, netAttempts() - 1);
  const client = new Client({ intents: [GatewayIntentBits.Guilds], rest: { timeout, retries } });
  discordClient = client;
  const rest = new REST({ version: '10', timeout, retries }).setToken(token);

  const registerFor = async (guildId: string) => {
    console.log(`[discord] guild: "${client.guilds.cache.get(guildId)?.name}" (${guildId})`);
    try { await rest.put(Routes.applicationGuildCommands(client.user.id, guildId), { body: COMMANDS }); console.log(`[discord] commands registered in guild ${guildId}`); }
    catch (e) { logError('discord', e); }
  };
  client.once('clientReady', async () => {
    const link = inviteUrl(client.user.id);
    setInviteUrl(link);
    console.log(`[discord] logged in as ${client.user.tag}; invite: ${link}`);
    console.log(`[discord] guilds: ${client.guilds.cache.size}${client.guilds.cache.size ? '' : ' (bot is not on any server yet - use the invite link)'}`);
    for (const g of client.guilds.cache.values()) await registerFor(g.id);
  });
  client.on('guildCreate', (g: any) => registerFor(g.id));

  const limited = async (i: any, fingerprint: string) => {
    const decision = checkBot('dc', String(i.user.id), String(i.channelId || i.user.id), fingerprint);
    if (decision.ok) return false;
    if (decision.notify) await i.reply({ content: TOO_FAST, flags: 64 });
    else if (i.isButton()) await i.deferUpdate();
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
        }, { notifyIdea: notifyOwnerIdea });
        const { ephemeral, ...rest2 } = payload;
        await i.reply({ ...rest2, ...(ephemeral ? { flags: 64 } : {}) });
      } else if (i.isButton()) {
        if (await limited(i, String(i.customId || ''))) return;
        const payload = handleButton(i.customId, i.user.id, i.user.globalName || i.user.username);
        if (payload) await i.update(payload);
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
          const r = await retryConnect(() => fetchWithTimeout(`https://api.telegram.org/file/bot${TG_TOKEN}/${f.result.file_path}`));
          if (r.ok) bytes = new Uint8Array(await r.arrayBuffer());
        }
      } catch (e) { logError('discord', e); }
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
}

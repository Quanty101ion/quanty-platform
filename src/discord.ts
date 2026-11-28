import { castVote, pollResults } from './db.ts';
import { pollText, statusText, tasksText } from './format.ts';
import { isDiscordOwner } from './auth.ts';

/** Optional Discord bot. Starts only when DISCORD_BOT_TOKEN is set. */
export async function startDiscord() {
  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) { console.log('[discord] disabled (no DISCORD_BOT_TOKEN)'); return; }
  const d = await import('discord.js');
  const { Client, GatewayIntentBits, SlashCommandBuilder, REST, Routes, ActionRowBuilder, ButtonBuilder, ButtonStyle } = d as any;
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  const commands = [
    new SlashCommandBuilder().setName('vote').setDescription('Голосование за следующий арт Кванти'),
    new SlashCommandBuilder().setName('status').setDescription('Статус ноутбука'),
    new SlashCommandBuilder().setName('tasks').setDescription('Список задач'),
  ].map((c: any) => c.toJSON());

  const buttons = () => {
    const rows: any[] = [];
    const opts = pollResults().options.slice(0, 25);
    for (let i = 0; i < opts.length; i += 5) {
      rows.push(new ActionRowBuilder().addComponents(...opts.slice(i, i + 5).map(o =>
        new ButtonBuilder().setCustomId(`vote:${o.id}`).setLabel(o.title.slice(0, 80)).setStyle(ButtonStyle.Primary))));
    }
    return rows;
  };

  client.once('ready', async () => {
    console.log(`[discord] logged in as ${client.user.tag}`);
    await new REST({ version: '10' }).setToken(token).put(Routes.applicationCommands(client.user.id), { body: commands });
  });
  client.on('interactionCreate', async (i: any) => {
    try {
      if (i.isChatInputCommand()) {
        if (i.commandName === 'vote') await i.reply({ content: pollText(), components: buttons() });
        else if (i.commandName === 'status' || i.commandName === 'tasks') {
          if (!isDiscordOwner(i.user.id)) {
            await i.reply({ content: 'Не знаю такую команду. Есть: /vote', ephemeral: true });
            return;
          }
          await i.reply(i.commandName === 'status' ? statusText() : tasksText());
        }
      } else if (i.isButton() && i.customId.startsWith('vote:')) {
        const ok = castVote(`dc:${i.user.id}`, Number(i.customId.slice(5)), i.user.username);
        await i.update({ content: pollText() + (ok ? '' : '\n\n(вариант не найден)'), components: buttons() });
      }
    } catch (e) { console.error('[discord] interaction error', e); }
  });
  await client.login(token);
}

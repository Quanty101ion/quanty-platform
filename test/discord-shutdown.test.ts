import { test } from 'node:test';
import assert from 'node:assert';

process.env.DATA_DIR = '/tmp/quanty-test-dc-stop-' + process.pid;
process.env.DISCORD_BOT_TOKEN = '';
process.env.MONITOR_ALERTS = '0';
process.env.BACKUP_ENABLED = '0';
process.env.TELEGRAM_BOT_TOKEN = '';

const discord = await import('../src/discord.ts');
const { shutdownHookNames } = await import('../src/shutdown.ts');

test('SIGTERM drain destroys the Discord client once and clears it', async () => {
  assert.ok(shutdownHookNames().includes('discord'));
  let destroyed = 0;
  discord._setDiscordClient({ destroy: async () => { destroyed++; } });
  await discord.stopDiscord();
  assert.strictEqual(destroyed, 1);
  await discord.stopDiscord();
  assert.strictEqual(destroyed, 1);
});

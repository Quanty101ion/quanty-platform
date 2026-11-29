// One-off Telegram setup (setWebhook, setMyCommands, setChatMenuButton) for when the
// bot token is NOT stored in Railway. Run where TELEGRAM_BOT_TOKEN is in the environment:
//   PUBLIC_URL=https://<domain> TELEGRAM_WEBHOOK_SECRET=<secret> node scripts/telegram-setup.mjs
// The token is never printed.
const token = process.env.TELEGRAM_BOT_TOKEN;
const url = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
if (!token || !url || !secret) { console.error('Need TELEGRAM_BOT_TOKEN, PUBLIC_URL, TELEGRAM_WEBHOOK_SECRET'); process.exit(1); }
const call = async (method, body = {}) => {
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  console.log(method, j.ok ? 'OK' : `FAIL: ${j.description}`);
  return j;
};
const publicCommands = [
  { command: 'start', description: 'Открыть Mini App' },
  { command: 'vote', description: 'Голосовать за следующий арт' },
  { command: 'idea', description: 'Предложить идею арта' },
  { command: 'subscribe', description: 'Уведомлять о новых артах' },
  { command: 'unsubscribe', description: 'Отключить уведомления' },
];
const ownerCommands = [
  ...publicCommands,
  { command: 'status', description: 'Статус ноутбука' },
  { command: 'tasks', description: 'Список задач' },
  { command: 'orders', description: 'Заказы арта' },
  { command: 'weektop', description: 'Топ артов недели: предпросмотр, /weektop now — опубликовать' },
  { command: 'stats', description: 'Статистика голосов за неделю' },
  { command: 'channel', description: 'Канал: статус подключения' },
  { command: 'postvote', description: 'Опубликовать голосование в канале' },
  { command: 'pin', description: 'Закрепить пост «Открыть Quanty»' },
  { command: 'queue', description: 'Очередь публикаций в канал' },
  { command: 'cancel', description: 'Отменить пост из очереди: /cancel номер' },
  { command: 'linkchannel', description: 'Привязать канал: /linkchannel @username' },
];
const ownerId = Number(process.env.OWNER_TELEGRAM_ID || 0);
await call('setWebhook', { url: `${url}/tg/webhook`, secret_token: secret, allowed_updates: ['message', 'callback_query', 'channel_post', 'my_chat_member', 'message_reaction', 'message_reaction_count'] });
await call('setMyCommands', { commands: publicCommands });
await call('setMyCommands', { commands: publicCommands, language_code: 'ru' });
if (ownerId) {
  await call('setMyCommands', { commands: ownerCommands, scope: { type: 'chat', chat_id: ownerId } });
  await call('setMyCommands', { commands: ownerCommands, language_code: 'ru', scope: { type: 'chat', chat_id: ownerId } });
}
await call('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Кванти', web_app: { url: `${url}/app` } } });
const info = await call('getWebhookInfo');
const { url: whUrl, pending_update_count, last_error_message, last_error_date } = info.result || {};
console.log(JSON.stringify({ url: whUrl, pending_update_count, last_error_message, last_error_date }));

import { createHmac, timingSafeEqual } from 'node:crypto';
import { pollResults, castVote } from './db.ts';
import { pollText, statusText, tasksText } from './format.ts';

const TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
export const tgEnabled = !!TOKEN;

export async function tg(method: string, body: Record<string, unknown> = {}) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const j: any = await r.json().catch(() => ({ ok: false }));
  if (!j.ok) console.error(`[tg] ${method} failed: ${j.description || r.status}`);
  return j;
}

/** Validate Telegram WebApp initData (HMAC-SHA256, key = HMAC("WebAppData", bot_token)). */
export function verifyInitData(initData: string, maxAgeSec = 86400): { id: number; name: string } | null {
  if (!TOKEN || !initData) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const dataCheck = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  const calc = createHmac('sha256', secret).update(dataCheck).digest('hex');
  if (calc.length !== hash.length || !timingSafeEqual(Buffer.from(calc), Buffer.from(hash))) return null;
  const authDate = Number(params.get('auth_date') || 0);
  if (!authDate || Date.now() / 1000 - authDate > maxAgeSec) return null;
  try {
    const u = JSON.parse(params.get('user') || 'null');
    if (!u?.id) return null;
    return { id: u.id, name: [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || String(u.id) };
  } catch { return null; }
}

function voteKeyboard() {
  return { inline_keyboard: pollResults().options.map(o => [{ text: `${o.title} (${o.votes})`, callback_data: `vote:${o.id}` }]) };
}

export async function handleUpdate(u: any, publicUrl: string) {
  if (u.message?.text) {
    const chatId = u.message.chat.id;
    const cmd = u.message.text.split(/[\s@]/)[0].toLowerCase();
    const appUrl = `${publicUrl}/app`;
    console.log(`[tg] command ${cmd} from chat ${chatId}`);
    if (cmd === '/start') {
      await tg('sendMessage', {
        chat_id: chatId,
        text: 'Привет! Я бот Кванти 🦊\n\nЗдесь можно проголосовать за следующий арт, посмотреть статус ноутбука и задачи.\n\nКоманды: /vote, /status, /tasks',
        reply_markup: { inline_keyboard: [[{ text: '🚀 Открыть Mini App', web_app: { url: appUrl } }]] },
      });
    } else if (cmd === '/vote') {
      await tg('sendMessage', { chat_id: chatId, text: pollText() + '\n\nВыбери вариант:', reply_markup: voteKeyboard() });
    } else if (cmd === '/status') {
      await tg('sendMessage', { chat_id: chatId, text: statusText() });
    } else if (cmd === '/tasks') {
      await tg('sendMessage', { chat_id: chatId, text: tasksText() });
    } else if (cmd.startsWith('/')) {
      await tg('sendMessage', { chat_id: chatId, text: 'Не знаю такую команду. Есть: /start, /vote, /status, /tasks' });
    }
  } else if (u.callback_query) {
    const q = u.callback_query;
    const m = /^vote:(\d+)$/.exec(q.data || '');
    if (m) {
      const name = [q.from.first_name, q.from.last_name].filter(Boolean).join(' ');
      const ok = castVote(`tg:${q.from.id}`, Number(m[1]), name);
      await tg('answerCallbackQuery', { callback_query_id: q.id, text: ok ? 'Голос учтён ✅' : 'Вариант не найден' });
      if (ok && q.message) {
        await tg('editMessageText', { chat_id: q.message.chat.id, message_id: q.message.message_id, text: pollText() + '\n\nВыбери вариант:', reply_markup: voteKeyboard() });
      }
    }
  }
}

export async function setupTelegram(publicUrl: string, webhookSecret: string) {
  if (!tgEnabled || !publicUrl) { console.log('[tg] disabled (no token or public URL)'); return; }
  await tg('setWebhook', { url: `${publicUrl}/tg/webhook`, secret_token: webhookSecret, allowed_updates: ['message', 'callback_query'], drop_pending_updates: false });
  await tg('setMyCommands', { commands: [
    { command: 'start', description: 'Открыть Mini App' },
    { command: 'vote', description: 'Голосовать за следующий арт' },
    { command: 'status', description: 'Статус ноутбука' },
    { command: 'tasks', description: 'Список задач' },
  ], language_code: 'ru' });
  await tg('setMyCommands', { commands: [
    { command: 'start', description: 'Открыть Mini App' },
    { command: 'vote', description: 'Голосовать за следующий арт' },
    { command: 'status', description: 'Статус ноутбука' },
    { command: 'tasks', description: 'Список задач' },
  ] });
  await tg('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Кванти', web_app: { url: `${publicUrl}/app` } } });
  console.log('[tg] webhook, commands and menu button configured');
}

import { createHmac, createPublicKey, timingSafeEqual, verify } from 'node:crypto';
import { pollResults, castVote } from './db.ts';
import { pollHtml, statusHtml, tasksHtml, OPT_ICONS, h } from './format.ts';
import { isTelegramOwner, ownerTelegramId } from './auth.ts';

const TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
/** Bot id is public (the part of the token before ':'). Enough for Ed25519 initData checks and webhook replies. */
const BOT_ID = process.env.TELEGRAM_BOT_ID || TOKEN.split(':')[0] || '';
/** full: token available (HMAC + direct API calls); reply-only: answers via webhook response, Ed25519 initData. */
export const tgMode = TOKEN ? 'full' : BOT_ID ? 'webhook-reply' : 'off';
export const tgEnabled = tgMode !== 'off';
const TG_PUBKEY_HEX = process.env.TELEGRAM_PUBKEY_HEX || (process.env.TELEGRAM_TEST_ENV ? '40055058a4ee38156a06562e52eece92a771bcd8346a8c4615cb7376eddf72ec' : 'e7bf03a2fa4602af4580703d88dda5bb59f32ed8b02a56c187fe7d34caed242d');
const TG_PUBKEY = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(TG_PUBKEY_HEX, 'hex')]), format: 'der', type: 'spki' });

export async function tg(method: string, body: Record<string, unknown> = {}) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const j: any = await r.json().catch(() => ({ ok: false }));
  if (!j.ok) console.error(`[tg] ${method} failed: ${j.description || r.status}`);
  return j;
}

/**
 * Validate Telegram WebApp initData.
 * With the bot token: HMAC-SHA256 (key = HMAC("WebAppData", bot_token)) over the data-check-string.
 * Without it: Ed25519 `signature` with Telegram's public key over "<bot_id>:WebAppData\n" + data-check-string.
 */
export function verifyInitData(initData: string, maxAgeSec = 86400): { id: number; name: string } | null {
  if (!initData || !BOT_ID) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  const signature = params.get('signature');
  let valid = false;
  if (TOKEN && hash) {
    const p2 = new URLSearchParams(params); p2.delete('hash');
    const dc = [...p2.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
    const secret = createHmac('sha256', 'WebAppData').update(TOKEN).digest();
    const calc = createHmac('sha256', secret).update(dc).digest('hex');
    valid = calc.length === hash.length && timingSafeEqual(Buffer.from(calc), Buffer.from(hash));
  }
  if (!valid && signature) {
    const p2 = new URLSearchParams(params); p2.delete('hash'); p2.delete('signature');
    const dc = `${BOT_ID}:WebAppData\n` + [...p2.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
    try { valid = verify(null, Buffer.from(dc), TG_PUBKEY, Buffer.from(signature, 'base64url')); } catch { valid = false; }
  }
  if (!valid) return null;
  const authDate = Number(params.get('auth_date') || 0);
  if (!authDate || Date.now() / 1000 - authDate > maxAgeSec) return null;
  try {
    const u = JSON.parse(params.get('user') || 'null');
    if (!u?.id) return null;
    return { id: u.id, name: [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || String(u.id) };
  } catch { return null; }
}

function voteKeyboard(myVote: number | null = null) {
  const { options, total } = pollResults();
  return { inline_keyboard: options.map((o, i) => {
    const pct = total ? Math.round((o.votes / total) * 100) : 0;
    return [{ text: `${myVote === o.id ? '✅' : OPT_ICONS[i % OPT_ICONS.length]} ${o.title} · ${pct}% (${o.votes})`, callback_data: `vote:${o.id}` }];
  }) };
}
const miniAppButton = (publicUrl: string, text = '🚀 Открыть Mini App') => [{ text, web_app: { url: `${publicUrl}/app` } }];

type Call = { method: string } & Record<string, unknown>;

/** Build the bot's answers for an update. The first call can be returned in the webhook HTTP response. */
export const PUBLIC_COMMANDS = [
  { command: 'start', description: 'Открыть Mini App' },
  { command: 'vote', description: 'Голосовать за следующий арт' },
];
export const OWNER_COMMANDS = [
  ...PUBLIC_COMMANDS,
  { command: 'status', description: 'Статус ноутбука' },
  { command: 'tasks', description: 'Список задач' },
];
const UNKNOWN_PUBLIC = 'Не знаю такую команду. Есть: /start, /vote';
const UNKNOWN_OWNER = 'Не знаю такую команду. Есть: /start, /vote, /status, /tasks';

export function buildReplies(u: any, publicUrl: string): Call[] {
  if (u.message?.text) {
    const chat_id = u.message.chat.id;
    const fromId = u.message.from?.id ?? chat_id;
    const owner = isTelegramOwner(fromId);
    const cmd = u.message.text.split(/[\s@]/)[0].toLowerCase();
    console.log(`[tg] command ${cmd} from user ${fromId} chat ${chat_id}${owner ? ' (owner)' : ''}`);
    const html = (text: string, reply_markup?: unknown): Call => ({ method: 'sendMessage', chat_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...(reply_markup ? { reply_markup } : {}) });
    if (cmd === '/start') {
      const name = h(u.message.from?.first_name || 'друг');
      const caption = owner
        ? `✨ <b>Привет, ${name}!</b>\nЯ бот <b>Кванти</b> 🦊💜\n\n🗳 /vote — голосуем за следующий арт\n💻 /status — статус ноутбука\n📋 /tasks — задачи\n\n<i>Всё это есть и в Mini App 👇</i>`
        : `✨ <b>Привет, ${name}!</b>\nЯ бот <b>Кванти</b> 🦊💜\n\n🗳 /vote — выбрать, какой арт Кванти будет следующим\n\n<i>Или открой Mini App 👇</i>`;
      return [{ method: 'sendPhoto', chat_id, photo: `${publicUrl}/static/quanty.jpg`, caption, parse_mode: 'HTML', reply_markup: { inline_keyboard: [miniAppButton(publicUrl), [{ text: '🗳 Голосовать', callback_data: 'open:vote' }]] } }];
    }
    if (cmd === '/vote') return [html(pollHtml() + '\n\n👇 <b>Нажми на вариант</b>', voteKeyboard(null))];
    if (cmd === '/status') return owner ? [html(statusHtml(), { inline_keyboard: [[{ text: '🔄 Обновить', callback_data: 'refresh:status' }]] })] : [html(`🤔 ${UNKNOWN_PUBLIC}`)];
    if (cmd === '/tasks') return owner ? [html(tasksHtml(), { inline_keyboard: [[{ text: '🔄 Обновить', callback_data: 'refresh:tasks' }]] })] : [html(`🤔 ${UNKNOWN_PUBLIC}`)];
    if (cmd.startsWith('/')) return [html(`🤔 ${owner ? UNKNOWN_OWNER : UNKNOWN_PUBLIC}`)];
  } else if (u.callback_query) {
    const q = u.callback_query;
    const chat_id = q.message?.chat?.id; const message_id = q.message?.message_id;
    const owner = isTelegramOwner(q.from?.id);
    const edit = (text: string, reply_markup: unknown): Call => ({ method: 'editMessageText', chat_id, message_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup });
    const m = /^vote:(\d+)$/.exec(q.data || '');
    if (m) {
      const name = [q.from.first_name, q.from.last_name].filter(Boolean).join(' ');
      const ok = castVote(`tg:${q.from.id}`, Number(m[1]), name);
      console.log(`[tg] vote ${m[1]} by user ${q.from.id}: ${ok}`);
      const title = pollResults().options.find(o => o.id === Number(m[1]))?.title || '';
      const calls: Call[] = [{ method: 'answerCallbackQuery', callback_query_id: q.id, text: ok ? `Голос за «${title}» учтён ✅` : 'Вариант не найден' }];
      if (ok && q.message) calls.push(edit(pollHtml() + '\n\n💜 <b>Спасибо за голос!</b> Можно передумать — нажми на другой вариант.', voteKeyboard(Number(m[1]))));
      return calls;
    }
    if (q.data === 'open:vote' && chat_id) return [{ method: 'answerCallbackQuery', callback_query_id: q.id }, { method: 'sendMessage', chat_id, text: pollHtml() + '\n\n👇 <b>Нажми на вариант</b>', parse_mode: 'HTML', reply_markup: voteKeyboard(null) }];
    if ((q.data === 'refresh:status' || q.data === 'refresh:tasks') && chat_id) {
      if (!owner) return [{ method: 'answerCallbackQuery', callback_query_id: q.id }];
      const isStatus = q.data === 'refresh:status';
      return [{ method: 'answerCallbackQuery', callback_query_id: q.id, text: 'Обновлено 🔄' }, edit(isStatus ? statusHtml() : tasksHtml(), { inline_keyboard: [[{ text: '🔄 Обновить', callback_data: q.data }]] })];
    }
    return [{ method: 'answerCallbackQuery', callback_query_id: q.id }];
  }
  return [];
}

/** Handle an update; returns the body for the webhook HTTP response (a Bot API call when the token is not configured). */
export async function handleUpdate(u: any, publicUrl: string): Promise<Call | null> {
  const calls = buildReplies(u, publicUrl);
  if (!calls.length) return null;
  if (!TOKEN) return calls[0];
  for (const { method, ...body } of calls) await tg(method, body);
  return null;
}

export async function setupTelegram(publicUrl: string, webhookSecret: string) {
  console.log(`[tg] mode: ${tgMode}`);
  if (!TOKEN || !publicUrl) { console.log('[tg] auto-setup skipped (needs TELEGRAM_BOT_TOKEN and public URL); run scripts/telegram-setup.mjs'); return; }
  await tg('setWebhook', { url: `${publicUrl}/tg/webhook`, secret_token: webhookSecret, allowed_updates: ['message', 'callback_query'], drop_pending_updates: false });
  await tg('setMyCommands', { commands: PUBLIC_COMMANDS });
  await tg('setMyCommands', { commands: PUBLIC_COMMANDS, language_code: 'ru' });
  const ownerId = ownerTelegramId();
  if (ownerId) {
    await tg('setMyCommands', { commands: OWNER_COMMANDS, scope: { type: 'chat', chat_id: ownerId } });
    await tg('setMyCommands', { commands: OWNER_COMMANDS, language_code: 'ru', scope: { type: 'chat', chat_id: ownerId } });
    console.log(`[tg] owner commands scoped to chat ${ownerId}`);
  } else {
    console.warn('[tg] OWNER_TELEGRAM_ID not set: /status and /tasks hidden for everyone');
  }
  await tg('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Кванти', web_app: { url: `${publicUrl}/app` } } });
  console.log('[tg] webhook, commands and menu button configured');
}

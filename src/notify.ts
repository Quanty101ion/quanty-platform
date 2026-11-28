/** Telegram notifications to opted-in subscribers when a new art is published or a new vote opens. */
import { broadcast, onArtPublished, type ArtInfo } from './features.ts';
import { h } from './format.ts';
import { publicUrl, BOT_USERNAME } from './brand.ts';

const FOOT = '\n\n<i>Отключить уведомления: /unsubscribe</i>';

export function buildAnnouncement(info: ArtInfo, userId: number): { method: string; body: Record<string, unknown> } {
  const app = publicUrl() ? `${publicUrl()}/app` : '';
  const buttons: any[][] = [];
  if (app) buttons.push([{ text: '🚀 Открыть Mini App', web_app: { url: app }, style: 'primary' }]);
  else buttons.push([{ text: '🚀 Открыть бота', url: `https://t.me/${BOT_USERNAME}` }]);
  if (info.url) buttons.push([{ text: '📣 Пост в канале', url: info.url }]);
  const reply_markup = { inline_keyboard: buttons };
  if (info.kind === 'vote') {
    return { method: 'sendMessage', body: { chat_id: userId, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup,
      text: '🗳 <b>Новое голосование за следующий арт Кванти!</b>\nЗаходи и выбирай свой вариант 👇' + FOOT } };
  }
  const cap = info.caption.trim();
  const head = '🎨 <b>Новый арт Кванти!</b>' + (cap ? `\n\n${h(cap.length > 800 ? cap.slice(0, 799) + '…' : cap)}` : '') + FOOT;
  if (info.fileId) return { method: 'sendPhoto', body: { chat_id: userId, photo: info.fileId, caption: head, parse_mode: 'HTML', reply_markup } };
  return { method: 'sendMessage', body: { chat_id: userId, text: head, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup } };
}

onArtPublished(async info => { await broadcast(uid => buildAnnouncement(info, uid)); });

/** Bot profile text. Applied on every start via setMyName / setMyDescription / setMyShortDescription. */
export const BOT_NAME = 'Quanty';
export const BOT_USERNAME = process.env.BOT_USERNAME || 'Quanty101bot';
export const DESCRIPTION_RU =
  'Привет! Я Кванти 🦊💜 — лисёнок-художник и хранитель артов.\n\n' +
  '🗳 Голосуй за следующий арт\n' +
  '🎨 Следи за новыми работами\n' +
  '📱 Красивый Mini App с результатами в один тап\n\n' +
  'Жми «Начать» — и погнали! ✨';
export const DESCRIPTION_DEFAULT =
  'Hi! I\'m Quanty 🦊💜 — vote for the next art, follow new works and open the Mini App.\n\nTap “Start” ✨';
export const SHORT_RU = 'Кванти 🦊 Голосуй за следующий арт и смотри новинки в Mini App 💜';
export const SHORT_DEFAULT = 'Quanty 🦊 Vote for the next art in the Mini App 💜';
/** Telegram message effect ids (client-side catalogue, private chats only). */
export const EFFECT_CONFETTI = '5046509860389126442';
export const publicUrl = () => (process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '')).replace(/\/$/, '');

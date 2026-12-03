/**
 * Shared bilingual chat rules (RU first, then EN), used by the pinned /rules post and the welcome message.
 * Optional points appear only when the matching flag is on: CHAT_BADWORDS always when on;
 * CHAT_STOPWORDS only when the owner's list is not empty.
 */
import { db } from './db.ts';

db.exec(`CREATE TABLE IF NOT EXISTS stopwords (
  id INTEGER PRIMARY KEY AUTOINCREMENT, word TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL
)`);

export type Rule = { ru: string; en: string };

const flag = (name: string) => /^(1|true|yes|on)$/i.test(String(process.env[name] ?? '').trim());
const newcomerHours = () => {
  const hrs = Number(process.env.CHAT_NEWCOMER_HOURS);
  return Number.isFinite(hrs) && hrs >= 0 && hrs <= 720 ? hrs : 24;
};
const stopwordCount = () => {
  try { return Number((db.prepare('SELECT COUNT(*) c FROM stopwords').get() as any)?.c ?? 0); }
  catch { return 0; }
};

/** The numbered rules, in the order they appear in the post and the welcome. */
export function chatRuleItems(): Rule[] {
  const hrs = newcomerHours();
  const out: Rule[] = [
    { ru: 'Уважай людей: без оскорблений и травли.', en: 'Be kind: no insults or harassment.' },
  ];
  if (flag('CHAT_BADWORDS')) {
    out.push({
      ru: 'Мат и 18+ слова запрещены: сообщение удаляется, бан на 14 дней.',
      en: 'No profanity or 18+ words: the message is deleted and you get a 14-day ban.',
    });
  }
  out.push(
    { ru: 'Без спама, рекламы и мошенничества.', en: 'No spam, ads or scams.' },
    { ru: `Ссылки от новичков первые ${hrs} ч удаляются автоматически.`, en: `Links from newcomers are removed automatically during the first ${hrs} h.` },
  );
  if (flag('CHAT_STOPWORDS') && stopwordCount() > 0) {
    out.push({
      ru: 'Запрещённые слова: предупреждение, затем мут 10 мин, затем 1 ч.',
      en: 'Banned words: a warning, then a 10-minute mute, then 1 hour.',
    });
  }
  out.push({ ru: 'Спорные вопросы решают админы.', en: 'Admins have the final word.' });
  return out;
}

export const formatRuleList = (lang: 'ru' | 'en', items = chatRuleItems()) =>
  items.map((r, i) => `${i + 1}. ${r[lang]}`).join('\n');

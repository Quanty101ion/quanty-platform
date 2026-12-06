/**
 * New Year helpers, all by the Yekaterinburg calendar (UTC+5, no DST): countdown, the /newyear text,
 * the daily fox fortune (/fortune). Pure functions plus template phrases, no network and no storage.
 */
import { createHash } from 'node:crypto';
import { h } from './format.ts';

const EKB_OFFSET_MS = 5 * 3_600_000;
const DAY = 86_400_000;

export type NewYearInfo =
  | { phase: 'countdown'; year: number; ms: number; days: number; hours: number; minutes: number; today: boolean }
  | { phase: 'celebration'; year: number; daysSince: number }
  | { phase: 'off' };

/** Ekb calendar fields of a moment. */
const ekb = (now: number) => { const d = new Date(now + EKB_OFFSET_MS); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() }; };
/** The moment Jan 1 of `year` starts in Ekb. */
export const newYearMoment = (year: number) => Date.UTC(year, 0, 1) - EKB_OFFSET_MS;

/**
 * Countdown from Dec 1 to Jan 1 (Ekb), "celebration" Jan 1–15 (same season boundary as poll-seasons.ts),
 * otherwise `off`. On Dec 31 `today` is true.
 */
export function newYearInfo(now = Date.now()): NewYearInfo {
  const { y, m, d } = ekb(now);
  if (m === 12) {
    const ms = newYearMoment(y + 1) - now;
    return { phase: 'countdown', year: y + 1, ms, days: Math.floor(ms / DAY), hours: Math.floor(ms % DAY / 3_600_000), minutes: Math.floor(ms % 3_600_000 / 60_000), today: d === 31 };
  }
  if (m === 1 && d <= 15) return { phase: 'celebration', year: y, daysSince: d - 1 };
  return { phase: 'off' };
}

/** Russian plural: 1 день, 2 дня, 5 дней. */
export function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

/** Text for /newyear (Telegram HTML, Russian then English). */
export function newYearHtml(now = Date.now()): string {
  const i = newYearInfo(now);
  if (i.phase === 'countdown') {
    const left = i.days > 0
      ? `${i.days} ${plural(i.days, 'день', 'дня', 'дней')} ${i.hours} ч`
      : `${i.hours} ч ${i.minutes} мин`;
    const leftEn = i.days > 0 ? `${i.days} day${i.days === 1 ? '' : 's'} ${i.hours} h` : `${i.hours} h ${i.minutes} min`;
    return `🎄 <b>До Нового ${i.year} года: ${left}</b>\n<i>по времени Екатеринбурга</i>\n\n🇬🇧 New Year ${i.year} in <b>${leftEn}</b> (Yekaterinburg time)\n\n🎁 Предсказание лиса на год: /fortune\n🗳 Голосуем за новогодний арт: /vote`;
  }
  if (i.phase === 'celebration') {
    return `🎉 <b>С Новым ${i.year} годом!</b> Пусть будет много артов и мало багов.\n\n🇬🇧 Happy New Year ${i.year}! More art, fewer bugs.\n\n🎁 Предсказание лиса: /fortune`;
  }
  return '🌿 Сейчас не новогодний сезон: отсчёт стартует 1 декабря.\n🇬🇧 Not New Year season now: the countdown starts on Dec 1.';
}

/** Short countdown label for the Mini App / site. Mirrors the client script in public/season.js. */
export function newYearLabel(now = Date.now(), lang: 'ru' | 'en' = 'ru'): string | null {
  const i = newYearInfo(now);
  if (i.phase === 'countdown') {
    if (lang === 'en') return i.days > 0 ? `${i.days} d to New Year` : `${i.hours} h to New Year`;
    return i.days > 0 ? `${i.days} ${plural(i.days, 'день', 'дня', 'дней')} до Нового года` : `${i.hours} ч до Нового года`;
  }
  if (i.phase === 'celebration') return lang === 'en' ? 'Happy New Year!' : 'С Новым годом!';
  return null;
}

const FORTUNES: readonly { ru: string; en: string }[] = [
  { ru: 'В новом году ты найдёшь идеальный арт с первой попытки.', en: 'This year you will get the perfect art on the first try.' },
  { ru: 'Мандарин, который ты откроешь, окажется самым сладким.', en: 'The tangerine you open will be the sweetest one.' },
  { ru: 'Скоро тебе улыбнётся удача, а хвост лиса подскажет когда.', en: 'Luck is about to smile at you, and the fox tail will tell when.' },
  { ru: 'Твоя идея попадёт в голосование и соберёт все лайки.', en: 'Your idea will reach the poll and collect every like.' },
  { ru: 'В январе тебя ждёт тихий уютный вечер и новый арт.', en: 'January brings a quiet cozy evening and a new art.' },
  { ru: 'Баги обойдут тебя стороной, а дедлайны сдвинутся.', en: 'Bugs will walk around you and deadlines will move.' },
  { ru: 'Кто-то давно хочет написать тебе. Напиши первым.', en: 'Someone has wanted to message you for a while. Write first.' },
  { ru: 'Этот год будет фиолетовым: больше света и больше пикселей.', en: 'This year will be purple: more light and more pixels.' },
  { ru: 'Ёлка не упадёт, кот не залезет, гирлянда не перегорит.', en: 'The tree will not fall, the cat will not climb, the garland will not die.' },
  { ru: 'Тебя ждёт маленькая победа в самый неожиданный день.', en: 'A small victory waits for you on the most unexpected day.' },
  { ru: 'Лис советует: отдохни, а потом сделай то, что откладывал.', en: 'The fox advises: rest first, then do the thing you postponed.' },
  { ru: 'Новогодняя ночь принесёт идею, которую стоит записать.', en: 'The New Year night will bring an idea worth writing down.' },
];
export const FORTUNE_COUNT = FORTUNES.length;

/** Day number in Ekb, so a fortune holds for the whole local day. */
export const ekbDayNumber = (now = Date.now()) => Math.floor((now + EKB_OFFSET_MS) / DAY);

/** Same user, same day → same fortune (spamming the command does not reroll). */
export function fortuneIndex(userId: number | string, now = Date.now()): number {
  const hash = createHash('sha1').update(`${userId}:${ekbDayNumber(now)}`).digest();
  return hash.readUInt32BE(0) % FORTUNES.length;
}
export function fortuneHtml(userId: number | string, name: string | undefined, now = Date.now()): string {
  const f = FORTUNES[fortuneIndex(userId, now)];
  const who = name ? `, ${h(name)}` : '';
  return `🔮 <b>Предсказание лиса${who}</b>\n${f.ru}\n\n🇬🇧 ${f.en}\n\n<i>Новое предсказание завтра / A new one tomorrow</i>`;
}

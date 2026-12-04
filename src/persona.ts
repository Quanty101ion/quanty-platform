/**
 * Voice of the bot: Кванти, a sly fox. Template phrases only (no LLM, no paid services).
 * Every helper returns Telegram HTML; user-provided names are escaped here.
 * Time of day is Asia/Yekaterinburg (UTC+5, no DST). Season follows poll-seasons.ts (Dec 1 – Jan 15 = New Year).
 */
import { h } from './format.ts';
import { seasonOf, type SeasonKey } from './poll-seasons.ts';
import { themedNote } from './season-theme.ts';

const EKB_OFFSET_MS = 5 * 3_600_000;
let rng: () => number = Math.random;
/** Tests: deterministic picks. */
export const _setPersonaRng = (f: () => number) => { rng = f; };
export const pick = <T>(arr: readonly T[]): T => arr[Math.min(arr.length - 1, Math.floor(rng() * arr.length))];

export type DayPart = 'night' | 'morning' | 'day' | 'evening';
export const ekbHour = (now = Date.now()) => new Date(now + EKB_OFFSET_MS).getUTCHours();
export function dayPart(now = Date.now()): DayPart {
  const hr = ekbHour(now);
  if (hr < 5) return 'night';
  if (hr < 12) return 'morning';
  if (hr < 18) return 'day';
  return 'evening';
}
export const seasonNow = (now = Date.now()): SeasonKey => seasonOf(now + EKB_OFFSET_MS);

const HELLO: Record<DayPart, readonly string[]> = {
  morning: ['Доброе утро', 'Утречко доброе', 'С добрым утром'],
  day: ['Привет', 'Добрый день', 'Хей'],
  evening: ['Добрый вечер', 'Вечер добрый', 'Привет-привет'],
  night: ['Доброй ночи', 'Ночной привет', 'Не спится?'],
};
const SEASON_NOTE: Record<SeasonKey, readonly string[]> = {
  newyear: ['🎄 Скоро Новый год, мандарины уже на подходе', '❄️ В норке пахнет ёлкой и мандаринами', '🎁 Новогодний режим включён'],
  winter: ['❄️ Зима, хвост греет лучше шарфа', '☃️ Снежно, уютно, самое время для артов'],
  spring: ['🌸 Весна, лис линяет и радуется', '🌷 Весной даже пиксели цветут'],
  summer: ['☀️ Лето, хвост на солнышке', '🌊 Лето, пахнет морем и красками'],
  autumn: ['🍂 Осень, листья шуршат под лапами', '🎃 Осенний лис в деле'],
};

/** How the bot addresses the owner: OWNER_NAME, default «Кванти». */
export const ownerName = () => (process.env.OWNER_NAME || '').trim() || 'Кванти';
/** Greeting line with the user's name. The owner is greeted the same friendly-neutral way, by name (Кванти). */
export function greet(name: string | undefined, owner: boolean, now = Date.now()): string {
  return `${pick(HELLO[dayPart(now)])}, ${h(owner ? ownerName() : name || 'друг')}! 🦊`;
}
/** Seasonal line. With SEASON_THEME / the admin switch on, it follows the themed calendar (adds Halloween and Valentine) and is bilingual. */
export const seasonNote = (now = Date.now()) => themedNote(now, pick) ?? pick(SEASON_NOTE[seasonNow(now)]);

export const IDEA_THANKS = ['💡 <b>Спасибо за идею!</b> Уже несу её Кванти в зубах 🦊', '💡 <b>Спасибо за идею!</b> Хитрая, мне нравится 😏', '💡 <b>Спасибо за идею!</b> Кванти посмотрит и решит 💜'];
export const IDEA_THANKS_OWNER = ['💡 <b>Идея записана.</b> Она в списке на рассмотрение.', '💡 <b>Готово, Кванти.</b> Идея в списке.'];
export const VOTE_THANKS = ['💜 <b>Спасибо за голос!</b> Можно передумать: нажми на другой вариант.', '🦊 <b>Голос в норке!</b> Передумаешь, жми другой вариант.', '✨ <b>Учёл!</b> Если что, голос можно поменять.'];
export const VOTE_THANKS_OWNER = ['✅ <b>Голос учтён.</b> Можно поменять: нажми другой вариант.', '🦊 <b>Учёл, Кванти.</b> Если что, голос можно поменять.'];

export function unknownCommandIntro(owner: boolean): string {
  return owner
    ? pick(['🤔 Кванти, такой команды я не знаю.', '🦊 Хм, такую команду я пока не умею.', '🤔 Не понял команду.'])
    : pick(['🤔 Не знаю такую команду.', '🦊 Хм, такому я не обучен.', '🤔 Эту команду я не знаю.']);
}

/** Non-owner tries a moderation command. */
export const notOwnerModeration = () => pick([
  '🦊 Модерация доступна только Кванти.',
  '😏 Хитро, но нет. Модерация только у владельца.',
  '🔒 Эта кнопка только для Кванти.',
]);

type Topic = { re: RegExp; any: readonly string[]; owner?: readonly string[] };
const TOPICS: Topic[] = [
  { re: /(спок(ойной|и)|сладких снов|good ?night|иду спать)/i,
    any: ['Спокойной ночи! Пусть приснится что-то пушистое 🌙', 'Сладких снов 🦊 Я посторожу'],
    owner: ['Спокойной ночи, Кванти 🌙 Я присмотрю за каналом', 'Спокойной ночи! Утром будут новые голоса 🌙'] },
  { re: /(доброе утро|с добрым утром|good ?morning)/i,
    any: ['И тебе доброе! ☀️', 'Утро! Голосование уже ждёт: /vote'],
    owner: ['Доброе утро, Кванти! ☀️ Свежие цифры в /stats', 'Утро! Голоса и задачи на месте: /stats, /tasks'] },
  { re: /(спасиб|благодар|thanks|thank you|сенкс)/i,
    any: ['Всегда пожалуйста 🦊', 'Обращайся, я тут 💜', 'Хе-хе, мне приятно'],
    owner: ['Пожалуйста, Кванти 🦊', 'Обращайся 👍'] },
  { re: /(как дела|как ты|чё как|что как|how are you)/i,
    any: ['Хвост пушистый, настроение хитрое. А у тебя?', 'Отлично! Считаю голоса и ем мандарины 🍊'],
    owner: ['Всё работает: голоса считаю, ноутбук смотрю. Подробности: /status', 'Нормально, Кванти. Сервис в порядке, статус: /status'] },
  { re: /(люблю|обожаю|ты лучший|ты милый|ты классный|love you)/i,
    any: ['Ой, смущаюсь 🦊💜', 'Взаимно! Только никому не говори'],
    owner: ['Спасибо, приятно 🦊', 'Спасибо! Стараюсь 🦊'] },
  { re: /(кто ты|ты кто|что ты умеешь|что умеешь|помощь|help)/i,
    any: ['Я Кванти, хитрый лис-бот 🦊 Голосования: /vote, идеи: /idea, всё остальное в Mini App: /start'],
    owner: ['Я Кванти, лис-бот 🦊 Для тебя: /status, /tasks, /stats, модерация: /ban, /mute, /bans'] },
  { re: /^(привет|здравствуй|хай|хей|ку|салют|hello|hi|hey|йо)(?=$|[\s,!.?)])/i, any: [] },
];
const FALLBACK = ['Я лис простой: голосую /vote, идеи ловлю /idea 🦊', 'Хм, интересно. Если это идея арта, отправь через /idea 💡', 'Записал бы, да лапки 🦊 Попробуй /vote или /idea'];
const FALLBACK_OWNER = ['Понял, Кванти 🦊', 'Принято. Если нужно, статус: /status', 'Хм, интересно. Команды: /status, /tasks, /stats 🦊'];

/** Free-text reply in a private chat. Greetings get the time-of-day greeting; sometimes a seasonal touch is appended. */
export function smallTalk(text: string, name: string | undefined, owner: boolean, now = Date.now()): string {
  const t = String(text || '').trim();
  const topic = TOPICS.find(x => x.re.test(t));
  let out: string;
  if (topic && topic.any.length === 0) out = greet(name, owner, now);
  else if (topic) out = owner && topic.owner ? pick(topic.owner) : pick(topic.any);
  else out = owner ? pick(FALLBACK_OWNER) : pick(FALLBACK);
  if (rng() < 0.35) out += `\n${seasonNote(now)}`;
  return out;
}

/** Short intro line for /start. */
export function startIntro(name: string | undefined, owner: boolean, now = Date.now()): string {
  const head = owner ? greet(name, true, now) : greet(name, false, now);
  const who = owner ? pick(['Бот <b>Кванти</b> на связи, всё работает 🦊', 'Лис-бот на посту, всё в порядке 🦊']) : 'Я бот <b>Кванти</b>, хитрый лис 💜';
  return `✨ <b>${head}</b>\n${who}\n${seasonNote(now)}`;
}
/** English greeting line for the bilingual /start caption. */
export function startIntroEn(name: string | undefined, owner: boolean): string {
  const who = h(owner ? ownerName() : name || 'friend');
  return `✨ Hi, ${who}! I'm the <b>Quanty</b> bot 💜`;
}
/** DM-subscription lines included in private /start replies (RU + EN). */
export function startSubscribeNote(payload = ''): string {
  if (payload === 'channel') {
    return '🔔 <b>Готово!</b> Буду писать в личку про новые арты, голосования и важные новости чата.\nЕсли тебя забанят по ошибке — смогу сообщить о разбане и позвать обратно.\nОтключить: /unsubscribe\n\n🔔 <b>You\'re subscribed!</b> I\'ll DM you about new arts, polls and important chat news.\nIf you get banned by mistake, I can tell you about the unban and invite you back.\nTurn off: /unsubscribe';
  }
  return '🔔 Подписка на личку включена: новые арты, голосования и важные новости чата. Если забанят по ошибке — смогу позвать обратно. Отключить: /unsubscribe\n🔔 You\'re subscribed to DMs about new arts, polls and important chat news. If you get banned by mistake, I can invite you back. Turn off: /unsubscribe';
}

/**
 * Voice of the bot: Кванти, a sly fox. Template phrases only (no LLM, no paid services).
 * Every helper returns Telegram HTML; user-provided names are escaped here.
 * Time of day is Asia/Yekaterinburg (UTC+5, no DST). Season follows poll-seasons.ts (Dec 1 – Jan 15 = New Year).
 */
import { h } from './format.ts';
import { seasonOf, type SeasonKey } from './poll-seasons.ts';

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
const OWNER_HELLO: Record<DayPart, readonly string[]> = {
  morning: ['Доброе утро, хозяин', 'Утро, создатель! Хвост уже распушил', 'С добрым утром, хозяин. Кофе себе, арт мне?'],
  day: ['Привет, хозяин', 'О, создатель пришёл', 'Хозяин! Я как раз тебя ждал'],
  evening: ['Добрый вечер, хозяин', 'Вечер, создатель. Порисуем?', 'Хозяин вернулся, ура'],
  night: ['Хозяин, уже ночь, а ты не спишь', 'Ночной дозор, создатель? Я с тобой', 'Тсс, хозяин, все спят, только мы с тобой'],
};
const SEASON_NOTE: Record<SeasonKey, readonly string[]> = {
  newyear: ['🎄 Скоро Новый год, мандарины уже на подходе', '❄️ В норке пахнет ёлкой и мандаринами', '🎁 Новогодний режим включён'],
  winter: ['❄️ Зима, хвост греет лучше шарфа', '☃️ Снежно, уютно, самое время для артов'],
  spring: ['🌸 Весна, лис линяет и радуется', '🌷 Весной даже пиксели цветут'],
  summer: ['☀️ Лето, хвост на солнышке', '🌊 Лето, пахнет морем и красками'],
  autumn: ['🍂 Осень, листья шуршат под лапами', '🎃 Осенний лис в деле'],
};

/** Greeting line with the user's name. The owner gets a warm "хозяин/создатель" variant. */
export function greet(name: string | undefined, owner: boolean, now = Date.now()): string {
  const part = dayPart(now);
  if (owner) return `${pick(OWNER_HELLO[part])} 🦊💜`;
  return `${pick(HELLO[part])}, ${h(name || 'друг')}! 🦊`;
}
export const seasonNote = (now = Date.now()) => pick(SEASON_NOTE[seasonNow(now)]);

export const IDEA_THANKS = ['💡 <b>Спасибо за идею!</b> Уже несу её Кванти в зубах 🦊', '💡 <b>Спасибо за идею!</b> Хитрая, мне нравится 😏', '💡 <b>Спасибо за идею!</b> Кванти посмотрит и решит 💜'];
export const IDEA_THANKS_OWNER = ['💡 <b>Спасибо за идею, хозяин!</b> Себе же и отправил 😏', '💡 <b>Спасибо за идею, создатель!</b> Она в списке 💜'];
export const VOTE_THANKS = ['💜 <b>Спасибо за голос!</b> Можно передумать: нажми на другой вариант.', '🦊 <b>Голос в норке!</b> Передумаешь, жми другой вариант.', '✨ <b>Учёл!</b> Если что, голос можно поменять.'];
export const VOTE_THANKS_OWNER = ['💜 <b>Голос хозяина учтён!</b> Можно поменять: нажми другой вариант.', '🦊 <b>Создатель проголосовал.</b> Остальным придётся постараться.'];

export function unknownCommandIntro(owner: boolean): string {
  return owner
    ? pick(['🤔 Хозяин, такой команды я не знаю.', '🦊 Хм, создатель, это что-то новенькое. Не умею.', '🤔 Не понял, хозяин.'])
    : pick(['🤔 Не знаю такую команду.', '🦊 Хм, такому я не обучен.', '🤔 Эту команду я не знаю.']);
}

/** Non-owner tries a moderation command. */
export const notOwnerModeration = () => pick([
  '🦊 Банхаммер только у хозяина. Даже не проси.',
  '😏 Хитро, но нет. Модерация только у создателя.',
  '🔒 Эта кнопка только для Кванти.',
]);

type Topic = { re: RegExp; any: readonly string[]; owner?: readonly string[] };
const TOPICS: Topic[] = [
  { re: /(спок(ойной|и)|сладких снов|good ?night|иду спать)/i,
    any: ['Спокойной ночи! Пусть приснится что-то пушистое 🌙', 'Сладких снов 🦊 Я посторожу'],
    owner: ['Спокойной ночи, хозяин 🌙 Я присмотрю за каналом', 'Спи, создатель. Утром будут новые голоса 💜'] },
  { re: /(доброе утро|с добрым утром|good ?morning)/i,
    any: ['И тебе доброе! ☀️', 'Утро! Голосование уже ждёт: /vote'],
    owner: ['Доброе, хозяин! ☀️ Глянь /stats, там новенькое', 'Утро, создатель! Кофе и арты, всё по плану'] },
  { re: /(спасиб|благодар|thanks|thank you|сенкс)/i,
    any: ['Всегда пожалуйста 🦊', 'Обращайся, я тут 💜', 'Хе-хе, мне приятно'],
    owner: ['Для тебя всё, хозяин 💜', 'Служу создателю 🦊'] },
  { re: /(как дела|как ты|чё как|что как|how are you)/i,
    any: ['Хвост пушистый, настроение хитрое. А у тебя?', 'Отлично! Считаю голоса и ем мандарины 🍊'],
    owner: ['Пока ты рядом, хозяин, всё отлично 💜', 'Работаю, создатель. Ноутбук смотрю, голоса считаю: /status'] },
  { re: /(люблю|обожаю|ты лучший|ты милый|ты классный|love you)/i,
    any: ['Ой, смущаюсь 🦊💜', 'Взаимно! Только никому не говори'],
    owner: ['И я тебя, хозяин 💜 Ты меня нарисовал, между прочим', 'Создатель, я сейчас хвостом завиляю 🦊'] },
  { re: /(кто ты|ты кто|что ты умеешь|что умеешь|помощь|help)/i,
    any: ['Я Кванти, хитрый лис-бот 🦊 Голосования: /vote, идеи: /idea, всё остальное в Mini App: /start'],
    owner: ['Твой лис, хозяин 🦊 Всё как обычно: /status, /tasks, /stats, а для порядка /ban, /mute, /bans'] },
  { re: /^(привет|здравствуй|хай|хей|ку|салют|hello|hi|hey|йо)(?=$|[\s,!.?)])/i, any: [] },
];
const FALLBACK = ['Я лис простой: голосую /vote, идеи ловлю /idea 🦊', 'Хм, интересно. Если это идея арта, отправь через /idea 💡', 'Записал бы, да лапки 🦊 Попробуй /vote или /idea'];
const FALLBACK_OWNER = ['Слушаю, хозяин 🦊', 'Понял тебя, создатель. Если надо, я на /status', 'Как скажешь, хозяин 💜'];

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
  const who = owner ? pick(['Я твой лис-бот <b>Кванти</b>, всё под контролем 💜', 'Твой хитрый лис на посту 🦊']) : 'Я бот <b>Кванти</b>, хитрый лис 💜';
  return `✨ <b>${head}</b>\n${who}\n${seasonNote(now)}`;
}

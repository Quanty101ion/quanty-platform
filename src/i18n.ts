/** Format a public bot post with a Russian block, then an English block. */
export function bilingual(ru: string, en: string): string {
  return `🇷🇺 RU\n${ru}\n\n🇬🇧 EN\n${en}`;
}

/** Short bilingual text: Russian line, then English line. */
export const ruEn = (ru: string, en: string) => `${ru}\n${en}`;
/** Very short bilingual label: "рус / eng". */
export const slashed = (ru: string, en: string) => `${ru} / ${en}`;

/**
 * Discord slash command / option text: the default is "рус / eng" (seen by every client locale),
 * `ru` gets the Russian line and English locales the English line. Discord caps descriptions at 100.
 */
export function cmdText(ru: string, en: string) {
  const both = slashed(ru, en);
  return {
    description: both.length <= 100 ? both : ru.slice(0, 100),
    description_localizations: { ru: ru.slice(0, 100), 'en-US': en.slice(0, 100), 'en-GB': en.slice(0, 100) },
  };
}
/** Choice label for a slash command option: "рус / eng" plus per-locale names. */
export function choiceName(ru: string, en: string) {
  return { name: slashed(ru, en).slice(0, 100), name_localizations: { ru, 'en-US': en, 'en-GB': en } };
}

/**
 * English for the Russian error texts shared with Telegram and the Mini App (features.ts, votes.ts,
 * community.ts). Those modules stay Russian; Discord shows "рус\nEN". Unknown text returns ''.
 */
const ERR_EN: [RegExp, (m: RegExpExecArray) => string][] = [
  [/^Слишком коротко — опиши идею хотя бы в (\d+) символа\.$/, m => `Too short: describe the idea in at least ${m[1]} characters.`],
  [/^Слишком длинно: максимум (\d+) символов \(сейчас (\d+)\)\.$/, m => `Too long: ${m[1]} characters max (now ${m[2]}).`],
  [/^Лимит: (\d+) идеи в сутки\. Приходи завтра 💜$/, m => `Limit: ${m[1]} ideas per day. Come back tomorrow 💜`],
  [/^Лимит: (\d+) идей в неделю\.$/, m => `Limit: ${m[1]} ideas per week.`],
  [/^Такая идея от тебя уже есть 🙂$/, () => 'You already suggested this idea 🙂'],
  [/^Некорректный аккаунт Discord\.$/, () => 'Invalid Discord account.'],
  [/^Слишком много неверных кодов\./, () => 'Too many wrong codes. Try again in 10 minutes with a new code from Telegram: /link'],
  [/^Код не найден или истёк\./, () => 'Code not found or expired. Get a new one in Telegram: /link'],
  [/^Этот Discord уже связан с Telegram\.$/, () => 'This Discord is already linked to Telegram.'],
  [/^Этот Telegram уже связан с другим Discord\.$/, () => 'This Telegram is already linked to another Discord.'],
  [/^Не получилось связать аккаунты/, () => 'Could not link the accounts, please try again.'],
  [/^Голосовать можно с аккаунтов старше (\d+(?:\.\d+)?) ч\. Подожди ещё около (\d+) ч\.$/, m => `Voting needs an account older than ${m[1]} h. Please wait about ${m[2]} h more.`],
  [/^Выбери вариант$/, () => 'Pick an option'],
  [/^Опрос не найден$/, () => 'Poll not found'],
  [/^Опрос (уже )?закрыт$/, () => 'The poll is closed'],
  [/^Вариант не из этого опроса$/, () => 'This option is not from this poll'],
  [/^В этом опросе можно выбрать один вариант$/, () => 'Only one option can be picked in this poll'],
  [/^Можно выбрать не больше (\d+)$/, m => `You can pick up to ${m[1]}`],
  [/^Нельзя голосовать за свой вариант$/, () => 'You cannot vote for your own option'],
  [/^Идея не найдена$/, () => 'Idea not found'],
  [/^Голосование за идею закрыто$/, () => 'Voting for this idea is closed'],
  [/^Идея ещё не в голосовании$/, () => 'This idea is not in the vote yet'],
  [/^Нельзя голосовать за свою идею$/, () => 'You cannot vote for your own idea'],
  [/^Голосование за эту идею не открыто$/, () => 'Voting for this idea is not open'],
  [/^Конкурс не найден$/, () => 'Contest not found'],
  [/^Приём работ сейчас закрыт$/, () => 'Submissions are closed now'],
  [/^Приём работ закончился$/, () => 'Submissions have ended'],
  [/^Название работы: от 3 до 120 символов$/, () => 'Entry title: 3 to 120 characters'],
  [/^Описание длиннее 1000 символов$/, () => 'Description is longer than 1000 characters'],
  [/^Не больше 3 работ на человека$/, () => 'No more than 3 entries per person'],
  [/^Работа не найдена$/, () => 'Entry not found'],
  [/^Голосование ещё не идёт или уже закончилось$/, () => 'Voting has not started yet or is over'],
  [/^Голосование закончилось$/, () => 'Voting is over'],
  [/^Нельзя голосовать за свою работу$/, () => 'You cannot vote for your own entry'],
  [/^Голосует только жюри$/, () => 'Only the jury votes'],
  [/^Голосование аудитории выключено$/, () => 'Audience voting is off'],
];
export function errorEn(ru: string): string {
  const s = String(ru ?? '').trim();
  for (const [re, f] of ERR_EN) { const m = re.exec(s); if (m) return f(m); }
  return '';
}
/** "⚠️ рус\n⚠️ eng" for a Discord reply; just the Russian line when there is no translation. */
export function errorBoth(ru: string): string {
  const en = errorEn(ru);
  return en ? `⚠️ ${ru}\n⚠️ ${en}` : `⚠️ ${ru}`;
}

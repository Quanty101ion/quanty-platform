/**
 * Seasonal + holiday themes for the weekly art poll.
 *
 * The poll week is the 7 days from the poll slot (Asia/Yekaterinburg dates). The season is taken from the middle
 * of that week (Thursday):
 *   • 1 Dec – 15 Jan  → «newyear»: ONLY New Year / Christmas themes (no other groups, ideas must be festive too)
 *   • 16 Jan – Feb    → winter themes
 *   • Mar – May       → spring, Jun – Aug → summer, Sep – Nov → autumn
 * Holidays whose window touches the poll week add their own themes on top (up to `max`, `peakMax` if the week
 * contains the holiday day itself): Valentine's Day, Maslenitsa, April Fools, Cosmonautics Day, Easter
 * (Western and Orthodox), Ivan Kupala, back to school, Halloween. The rest of the poll is the season's pool.
 * /idea suggestions are only offered when they match the season or an active holiday, so a «beach» idea
 * waits for summer instead of landing in a New Year poll.
 */
import { TZ_OFFSET_MS } from './weektop.ts';

const DAY = 86_400_000;
export type SeasonKey = 'newyear' | 'winter' | 'spring' | 'summer' | 'autumn';
export type ThemeGroup = { key: string; name: string; themes: string[]; max: number; ideaRe: RegExp };
export type SeasonPlan = {
  season: SeasonKey; seasonName: string; exclusive: boolean;
  holidays: string[]; groups: ThemeGroup[]; question: string;
  week: { from: string; to: string };
};

// ---------- pools (bilingual RU / EN + emoji, ≤ 100 chars: Telegram poll option limit) ----------
export const NEWYEAR_THEMES = [
  'Наряжаем ёлку / Decorating the tree 🎄', 'Свитер с оленями / Ugly Christmas sweater 🦌', 'Помощник Санты / Santa\'s little helper 🎅',
  'Снегурочка / Snow Maiden ❄️', 'Распаковка подарков / Unwrapping gifts 🎁', 'Бой курантов / Midnight countdown 🥂',
  'Мандарины и гирлянды / Tangerines & fairy lights 🍊', 'Рождественская ярмарка / Christmas market 🎡', 'Пряничный домик / Gingerbread house 🍪',
  'Под омелой / Under the mistletoe 🌿', 'Новогодняя пижама / Christmas pajamas 🧦', 'Олень Санты / Reindeer costume 🦌',
  'Новогодний фейерверк / New Year fireworks 🎆', 'Письмо Деду Морозу / Letter to Santa ✉️', 'Рождественский ангел / Christmas angel 👼',
  'Эльф Санты / Santa\'s elf 🧝', 'Новогодний стол / New Year feast 🥗', 'Сочельник у камина / Christmas Eve by the fireplace 🔥',
  'Щелкунчик / The Nutcracker 🪆', 'Снежный шар / Snow globe 🔮', 'Новогодний маскарад / New Year masquerade 🎭',
  'Бенгальские огни / Sparklers ✨', 'Сани Санты / Santa\'s sleigh ride 🛷', 'Колокольчики / Jingle bells 🔔',
  'Утро 1 января / New Year\'s morning 😴', 'Рождественский венок / Christmas wreath 💚', 'В гирлянде / Wrapped in fairy lights 💡',
  'Колядки / Christmas carols 🎶', 'Носок для подарков / Christmas stocking 🧦', 'Ёлочная игрушка / Living Christmas ornament 🎀',
];
export const WINTER_THEMES = [
  'Зимняя прогулка / Winter walk ❄️', 'Горячий шоколад и плед / Cocoa & blanket 🍫', 'Лыжи и сноуборд / Ski & snowboard 🏂', 'Каток / Ice rink ⛸️',
  'Снеговик / Building a snowman ⛄', 'Снежки / Snowball fight ❄️', 'Ватрушка с горки / Snow tubing 🛷', 'Зимний лес / Winter forest 🌲',
  'Вязаный свитер / Knitted sweater 🧶', 'Варежки и шарф / Mittens & scarf 🧣', 'Северное сияние / Northern lights 🌌', 'Банька и сугроб / Sauna & snow jump ♨️',
  'Ледяной замок / Ice castle 🏰', 'Окно в морозных узорах / Frosty window 🪟', 'Чай у окна в метель / Tea during a blizzard 🍵', 'Зимняя рыбалка / Ice fishing 🎣',
  'Снежная королева / Snow Queen 👑', 'Лыжный домик / Ski chalet 🏔️', 'Хаски-упряжка / Husky sled 🐺', 'Уютный плед и книга / Blanket & a book 📖',
];
export const SPRING_THEMES = [
  'Сакура / Cherry blossoms 🌸', 'Весенний дождь и зонт / Spring rain & umbrella ☔', 'Пикник на траве / Picnic on the grass 🧺', 'Ручьи и кораблики / Paper boats in streams ⛵',
  'Тюльпаны / Tulips 🌷', 'Венок из одуванчиков / Dandelion crown 🌼', 'Велопрогулка / Bike ride 🚲', 'Воздушный змей / Flying a kite 🪁',
  'Садовник / Gardener 🌱', 'Бабочки / Butterflies 🦋', 'Весенняя уборка / Spring cleaning 🧹', 'Пастельная мода / Pastel fashion 🎀',
  'Цветочный магазин / Flower shop 💐', 'Скворечник / Birdhouse 🐦', 'Радуга после дождя / Rainbow after rain 🌈', 'Лесная фея / Forest fairy 🧚',
  'Выпускной / Graduation 🎓', 'Ботанический сад / Botanical garden 🌿', 'Веранда кафе / Café terrace ☕', 'Роллер-скейты / Roller skates 🛼',
];
export const SUMMER_THEMES = [
  'Пляж и закат / Beach sunset 🌅', 'Аквапарк / Water park 💦', 'Летний фестиваль / Summer festival 🎆', 'Кемпинг у костра / Campfire camping 🏕️',
  'Морской круиз / Sea cruise 🛳️', 'Подводное царство / Underwater kingdom 🐠', 'Мороженое / Ice cream 🍦', 'Арбуз на даче / Watermelon at the dacha 🍉',
  'Сёрфинг / Surfing 🏄', 'Бассейн / Pool party 🏊', 'Подсолнухи / Sunflower field 🌻', 'Летняя гроза / Summer thunderstorm ⛈️',
  'Юката и фейерверки / Yukata & fireworks 🎇', 'Рыбалка на озере / Lake fishing 🎣', 'Гамак / Hammock nap 😴', 'Светлячки / Fireflies ✨',
  'Лимонадный киоск / Lemonade stand 🍋', 'Скейтпарк / Skate park 🛹', 'Роуд-трип / Road trip 🚐', 'Тропический остров / Tropical island 🏝️',
];
export const AUTUMN_THEMES = [
  'Осенний парк / Autumn park 🍂', 'Дождливый вечер / Rainy evening 🌧️', 'Тыквенный латте / Pumpkin spice latte ☕', 'Листопад / Falling leaves 🍁',
  'Сбор урожая / Harvest 🌾', 'Грибы в лесу / Mushroom hunting 🍄', 'Вязаный кардиган / Knitted cardigan 🧶', 'Библиотека / Library 📖',
  'Яблочный пирог / Apple pie 🥧', 'Туманное утро / Foggy morning 🌫️', 'Резиновые сапоги и лужи / Rain boots & puddles 🥾', 'Кофейня-бариста / Barista café ☕',
  'Камин и чай / Fireplace & tea 🔥', 'Перелётные птицы / Migrating birds 🪶', 'Ночь со свечами / Candlelit night 🕯️', 'Осенняя ярмарка / Autumn fair 🎪',
  'Шарф и пальто / Scarf & coat 🧣', 'Стимпанк / Steampunk ⚙️', 'Детектив / Detective 🔍', 'Готика / Goth style 🖤',
];

const VALENTINE = ['Валентинка / Valentine card 💌', 'Свидание в кафе / Café date ☕', 'Шоколад в коробке-сердце / Heart box of chocolates 🍫', 'Купидон / Cupid 💘', 'Букет роз / Bouquet of roses 🌹', 'Розовые сердечки / Pink hearts 💕', 'Ужин при свечах / Candlelit dinner 🕯️'];
const MASLENITSA = ['Масленица и блины / Maslenitsa pancakes 🥞', 'Чучело Масленицы / Maslenitsa bonfire 🔥', 'Катание на тройке / Troika ride 🐎'];
const APRIL_FOOLS = ['Шутник 1 апреля / April Fools prankster 🤡', 'Торт в лицо / Pie in the face 🥧', 'Клоун-жонглёр / Juggling clown 🎪'];
const COSMONAUTICS = ['Космонавт / Astronaut 🚀', 'Лис на Луне / Fox on the Moon 🌕', 'Ракета и звёзды / Rocket & stars 🌠'];
const EASTER = ['Пасхальный кролик / Easter bunny 🐰', 'Крашеные яйца / Painting eggs 🥚', 'Охота за яйцами / Egg hunt 🧺', 'Кулич и цветы / Easter cake & flowers 🌷', 'Пасхальная корзинка / Easter basket 🧺'];
const KUPALA = ['Ночь Ивана Купалы / Kupala night 🔥', 'Венок на воде / Flower wreath on water 💐', 'Цветок папоротника / Fern flower ✨'];
const BACK_TO_SCHOOL = ['Школьная форма / School uniform 📚', 'Первое сентября / First day of school 🎒', 'Отличник у доски / Top student at the board ✏️', 'Студент в общежитии / Dorm life 🛏️'];
const HALLOWEEN = [
  'Хэллоуин-костюм / Halloween costume 🎃', 'Вампир / Vampire 🦇', 'Ведьмочка / Little witch 🧙', 'Тыквенный фонарь / Jack-o\'-lantern 🎃',
  'Призрак в простыне / Bedsheet ghost 👻', 'Кошелёк или жизнь / Trick or treat 🍬', 'Оборотень / Werewolf 🐺', 'Мумия / Mummy 🧻',
  'Дом с привидениями / Haunted house 🏚️', 'Скелет-костюм / Skeleton costume 💀', 'Зомби-вечеринка / Zombie party 🧟', 'Демон / Little demon 😈',
];

const RE = {
  newyear: /нов(ый|ого|огод)|рожд|ёлк|елк|сант|дед[ау]? мороз|снегур|подар|гирлянд|курант|омел|мандарин|пряни|сочельн|олен|колядк|christmas|xmas|new ?year|santa|gift|present|mistletoe|gingerbread|reindeer|sleigh|ornament|noel|yule|🎄|🎅|🎁/i,
  winter: /зим|снег|снеж|лыж|сноуборд|каток|коньк|мороз|сугроб|метел|вьюг|лёд|лед[яо]|плед|варежк|шарф|свитер|какао|горяч|winter|snow|ski|skat|ice|frost|blizzard|mitten|scarf|sweater|cocoa|blanket|❄|⛄/i,
  spring: /весн|весен|цвет|сакур|тюльпан|дожд|зонт|радуг|бабоч|пикник|сад|одуван|ручей|ручьи|spring|blossom|flower|sakura|tulip|rain|umbrella|rainbow|butterfl|picnic|garden|🌸|🌷/i,
  summer: /лет[оне]|летн|пляж|мор[еяю]|аква|бассейн|купа|сёрф|серф|солнц|остров|мороженое|арбуз|кемпинг|костер|костёр|summer|beach|sea|ocean|pool|swim|surf|sun|island|ice cream|watermelon|camp|🌅|🏖/i,
  autumn: /осен|осён|листопад|лист[ья]|тыкв|урожа|гриб|дожд|туман|плащ|кардиган|autumn|fall|leaves|pumpkin|harvest|mushroom|rain|fog|cardigan|🍂|🍁/i,
  valentine: /валентин|любов|сердеч|сердц|свидани|поцел|роз[аы]|купидон|valentine|love|heart|date|kiss|rose|cupid|💘|💕|❤/i,
  maslenitsa: /маслениц|блин|тройк|maslenitsa|pancake|troika|🥞/i,
  aprilfools: /1 апрел|первоапрел|шут|розыгр|клоун|april fool|prank|clown|🤡/i,
  cosmonautics: /космо|ракет|луна|звёзд|звезд|space|astronaut|rocket|moon|star|🚀/i,
  easter: /пасх|кролик|зайч|яйц|кулич|easter|bunny|egg|🐰|🥚/i,
  kupala: /купал|папорот|венок|kupala|fern|wreath/i,
  backtoschool: /школ|1 сентябр|первое сентябр|учени|студент|урок|рюкзак|school|student|uniform|classroom|backpack|🎒|📚/i,
  halloween: /хэллоуин|хеллоуин|тыкв|вампир|ведьм|призрак|привиден|скелет|зомби|оборот|мумия|демон|halloween|pumpkin|vampire|witch|ghost|skeleton|zombie|werewolf|mummy|demon|spooky|trick or treat|🎃|👻|🦇/i,
};

// ---------- calendar (dates are "day numbers": UTC-midnight ms of an Ekb calendar day) ----------
const dayNum = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d); // m: 1..12
const ymd = (n: number) => new Date(n).toISOString().slice(0, 10);
/** Western (Gregorian) Easter Sunday. */
export function westernEaster(y: number): number {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return dayNum(y, month, day);
}
/** Orthodox Easter Sunday (Julian computus, shown in the Gregorian calendar: +13 days for 1900–2099). */
export function orthodoxEaster(y: number): number {
  const a = y % 4, b = y % 7, c = y % 19, d = (19 * c + 15) % 30, e = (2 * a + 4 * b - d + 34) % 7;
  const month = Math.floor((d + e + 114) / 31), day = ((d + e + 114) % 31) + 1;
  return dayNum(y, month, day) + 13 * DAY;
}

type Holiday = { key: keyof typeof RE; name: string; themes: string[]; max: number; peakMax?: number; window: (y: number) => { from: number; to: number; peak?: number[] } };
export const HOLIDAYS: Holiday[] = [
  { key: 'valentine', name: 'День святого Валентина', themes: VALENTINE, max: 4, peakMax: 6, window: y => ({ from: dayNum(y, 2, 1), to: dayNum(y, 2, 14), peak: [dayNum(y, 2, 14)] }) },
  { key: 'maslenitsa', name: 'Масленица', themes: MASLENITSA, max: 2, window: y => { const oe = orthodoxEaster(y); return { from: oe - 55 * DAY, to: oe - 49 * DAY }; } },
  { key: 'aprilfools', name: '1 апреля', themes: APRIL_FOOLS, max: 2, window: y => ({ from: dayNum(y, 3, 28), to: dayNum(y, 4, 1) }) },
  { key: 'cosmonautics', name: 'День космонавтики', themes: COSMONAUTICS, max: 2, window: y => ({ from: dayNum(y, 4, 6), to: dayNum(y, 4, 12) }) },
  { key: 'easter', name: 'Пасха', themes: EASTER, max: 4, window: y => { const w = westernEaster(y), o = orthodoxEaster(y); return { from: Math.min(w, o) - 7 * DAY, to: Math.max(w, o), peak: [w, o] }; } },
  { key: 'kupala', name: 'Иван Купала', themes: KUPALA, max: 2, window: y => ({ from: dayNum(y, 7, 1), to: dayNum(y, 7, 7) }) },
  { key: 'backtoschool', name: '1 сентября', themes: BACK_TO_SCHOOL, max: 3, window: y => ({ from: dayNum(y, 8, 25), to: dayNum(y, 9, 1) }) },
  { key: 'halloween', name: 'Хэллоуин', themes: HALLOWEEN, max: 5, peakMax: 7, window: y => ({ from: dayNum(y, 10, 1), to: dayNum(y, 10, 31), peak: [dayNum(y, 10, 31)] }) },
];

const SEASONS: Record<SeasonKey, { name: string; themes: string[]; question: string }> = {
  newyear: { name: 'Новый год и Рождество', themes: NEWYEAR_THEMES, question: '🎄 Какие новогодние фурри-фембой арты делаем? / Which New Year & Christmas furry femboy arts next?' },
  winter: { name: 'Зима', themes: WINTER_THEMES, question: '❄️ Какие зимние фурри-фембой арты делаем? / Which winter furry femboy arts next?' },
  spring: { name: 'Весна', themes: SPRING_THEMES, question: '🌸 Какие весенние фурри-фембой арты делаем? / Which spring furry femboy arts next?' },
  summer: { name: 'Лето', themes: SUMMER_THEMES, question: '☀️ Какие летние фурри-фембой арты делаем? / Which summer furry femboy arts next?' },
  autumn: { name: 'Осень', themes: AUTUMN_THEMES, question: '🍂 Какие осенние фурри-фембой арты делаем? / Which autumn furry femboy arts next?' },
};
export const HALLOWEEN_QUESTION = '🎃 Какие хэллоуин и осенние фурри-фембой арты делаем? / Which Halloween & autumn furry femboy arts next?';

export function seasonOf(day: number): SeasonKey {
  const d = new Date(day), m = d.getUTCMonth() + 1, dd = d.getUTCDate();
  if (m === 12 || (m === 1 && dd <= 15)) return 'newyear';
  if (m <= 2) return 'winter';
  if (m <= 5) return 'spring';
  if (m <= 8) return 'summer';
  return 'autumn';
}

/** Theme plan for the poll week that starts at `slotAt` (epoch ms of the poll slot). */
export function seasonPlan(slotAt: number): SeasonPlan {
  const start = Math.floor((slotAt + TZ_OFFSET_MS) / DAY) * DAY;
  const end = start + 6 * DAY;
  const season = seasonOf(start + 3 * DAY);
  const s = SEASONS[season];
  const groups: ThemeGroup[] = [];
  const holidays: string[] = [];
  if (season !== 'newyear') {
    const y = new Date(start).getUTCFullYear();
    for (const hd of HOLIDAYS) {
      for (const yy of [y - 1, y, y + 1]) {
        const w = hd.window(yy);
        if (w.to < start || w.from > end) continue;
        const peak = (w.peak ?? []).some(p => p >= start && p <= end);
        groups.push({ key: hd.key, name: hd.name, themes: hd.themes, max: peak && hd.peakMax ? hd.peakMax : hd.max, ideaRe: RE[hd.key] });
        holidays.push(hd.name);
        break;
      }
    }
  }
  groups.push({ key: season, name: s.name, themes: s.themes, max: 10, ideaRe: RE[season] });
  return {
    season, seasonName: s.name, exclusive: season === 'newyear', holidays, groups,
    question: holidays.includes('Хэллоуин') ? HALLOWEEN_QUESTION : s.question,
    week: { from: ymd(start), to: ymd(end) },
  };
}
/** True when a /idea text fits the season or one of the active holidays. */
export const ideaFits = (plan: SeasonPlan, text: string) => plan.groups.some(g => g.ideaRe.test(text));

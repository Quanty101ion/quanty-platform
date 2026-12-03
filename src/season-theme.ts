/**
 * Seasonal look of the Mini App and the bot's seasonal lines, by the Yekaterinburg calendar.
 *
 * Calendar (inclusive, Asia/Yekaterinburg): Valentine 8-15 Feb, Halloween 24 Oct - 2 Nov, New Year 1 Dec - 15 Jan
 * (same boundary as poll-seasons.ts), then winter 16 Jan - Feb, spring Mar-May, summer Jun-Aug, autumn Sep-Nov.
 * Holidays win over the plain season.
 *
 * Mode (owner can change it in the admin tab, stored in kv `season.mode`, else env SEASON_THEME, else `off`):
 * `off` (default, nothing changes for anyone) | `auto` (calendar) | a fixed theme key (manual override).
 * GET /api/season is public and returns only the effective theme, so the Mini App can decorate itself.
 */
import { db } from './db.ts';
import { seasonOf } from './poll-seasons.ts';

export const THEME_KEYS = ['winter', 'newyear', 'spring', 'summer', 'autumn', 'halloween', 'valentine'] as const;
export type ThemeKey = typeof THEME_KEYS[number];
export type Mode = 'off' | 'auto' | ThemeKey;
export const MODES: Mode[] = ['off', 'auto', ...THEME_KEYS];

export const THEME_NAMES: Record<ThemeKey, { ru: string; en: string }> = {
  winter: { ru: 'Зима', en: 'Winter' }, newyear: { ru: 'Новый год', en: 'New Year' }, spring: { ru: 'Весна', en: 'Spring' },
  summer: { ru: 'Лето', en: 'Summer' }, autumn: { ru: 'Осень', en: 'Autumn' }, halloween: { ru: 'Хэллоуин', en: 'Halloween' },
  valentine: { ru: 'День святого Валентина', en: "Valentine's Day" },
};
/** Bot lines, Russian then English. */
export const THEME_NOTES: Record<ThemeKey, { ru: string[]; en: string[] }> = {
  winter: { ru: ['❄️ Зима, хвост греет лучше шарфа', '☃️ Снежно и уютно'], en: ['Winter: my tail beats any scarf', 'Snowy and cozy'] },
  newyear: { ru: ['🎄 В норке пахнет ёлкой и мандаринами', '🎁 Новогодний режим включён'], en: ['The den smells of pine and tangerines', 'New Year mode is on'] },
  spring: { ru: ['🌸 Весна, лис линяет и радуется', '🌷 Весной даже пиксели цветут'], en: ['Spring: the fox is shedding and happy', 'Even pixels bloom in spring'] },
  summer: { ru: ['☀️ Лето, хвост на солнышке', '🌊 Пахнет морем и красками'], en: ['Summer: tail in the sun', 'Smells like sea and paint'] },
  autumn: { ru: ['🍂 Осень, листья шуршат под лапами', '🍁 Осенний лис в деле'], en: ['Autumn: leaves rustle under my paws', 'The autumn fox is on duty'] },
  halloween: { ru: ['🎃 Хэллоуин: лис в костюме, конфеты или арт!', '🦇 Сегодня можно немного пугать'], en: ['Halloween: the fox is in costume, treat or art!', 'A little spookiness is allowed today'] },
  valentine: { ru: ['💜 День святого Валентина: арт тоже можно подарить', '💌 Лис разносит валентинки'], en: ["Valentine's Day: art makes a gift too", 'The fox is delivering valentines'] },
};

const EKB_OFFSET_MS = 5 * 3_600_000;
const DAY = 86_400_000;

/** Theme for a moment by the calendar alone (ignores mode). */
export function themeByCalendar(now = Date.now()): ThemeKey {
  const d = new Date(now + EKB_OFFSET_MS), m = d.getUTCMonth() + 1, dd = d.getUTCDate();
  if (m === 2 && dd >= 8 && dd <= 15) return 'valentine';
  if ((m === 10 && dd >= 24) || (m === 11 && dd <= 2)) return 'halloween';
  return seasonOf(now + EKB_OFFSET_MS) as ThemeKey;
}

/** First moment (start of an Ekb day) after `now` where the calendar theme differs, or null. */
export function nextCalendarChange(now = Date.now()): { theme: ThemeKey; at: number } | null {
  const cur = themeByCalendar(now);
  const dayStart = Math.floor((now + EKB_OFFSET_MS) / DAY) * DAY - EKB_OFFSET_MS;
  for (let i = 1; i <= 400; i++) {
    const at = dayStart + i * DAY;
    const t = themeByCalendar(at);
    if (t !== cur) return { theme: t, at };
  }
  return null;
}

const isMode = (v: unknown): v is Mode => typeof v === 'string' && (MODES as string[]).includes(v);
const KEY = 'season.mode';

export function getMode(env: NodeJS.ProcessEnv = process.env): Mode {
  try {
    const r = db.prepare('SELECT v FROM kv WHERE k = ?').get(KEY) as { v: string } | undefined;
    if (r && isMode(r.v)) return r.v;
  } catch { /* db not ready */ }
  const e = String(env.SEASON_THEME ?? '').trim().toLowerCase();
  return isMode(e) ? e : e === '1' || e === 'true' || e === 'on' ? 'auto' : 'off';
}
export function setMode(mode: unknown): { ok: true; mode: Mode } | { ok: false; error: string } {
  if (!isMode(mode)) return { ok: false, error: `mode: ${MODES.join(', ')}` };
  db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(KEY, mode);
  return { ok: true, mode };
}

/** Effective theme right now: null when the mode is `off`. */
export function effectiveTheme(now = Date.now(), env: NodeJS.ProcessEnv = process.env): ThemeKey | null {
  const mode = getMode(env);
  if (mode === 'off') return null;
  return mode === 'auto' ? themeByCalendar(now) : mode;
}

export function publicSeason(now = Date.now(), env: NodeJS.ProcessEnv = process.env) {
  const theme = effectiveTheme(now, env);
  return theme ? { theme, name: THEME_NAMES[theme] } : { theme: null, name: null };
}
export function adminSeason(now = Date.now(), env: NodeJS.ProcessEnv = process.env) {
  const mode = getMode(env);
  const cal = themeByCalendar(now);
  const next = nextCalendarChange(now);
  return {
    mode, modes: MODES, themes: THEME_KEYS.map(k => ({ key: k, name: THEME_NAMES[k] })),
    effective: effectiveTheme(now, env), calendar: cal, calendarName: THEME_NAMES[cal],
    next: next ? { theme: next.theme, name: THEME_NAMES[next.theme], at: new Date(next.at).toISOString() } : null,
  };
}

/** One bilingual bot line for the active theme (Russian, then English), or null when the mode is off. */
export function themedNote(now = Date.now(), pick: <T>(a: readonly T[]) => T, env: NodeJS.ProcessEnv = process.env): string | null {
  const theme = effectiveTheme(now, env);
  if (!theme) return null;
  const n = THEME_NOTES[theme];
  const i = Math.min(n.ru.length - 1, Math.max(0, n.ru.indexOf(pick(n.ru))));
  return `${n.ru[i]}\n🇬🇧 ${n.en[Math.min(i, n.en.length - 1)]}`;
}

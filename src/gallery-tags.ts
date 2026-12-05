/**
 * Gallery tag groups (species / season / theme), search and per-user favorites.
 *
 * Tags stay free-form strings in gallery_arts.tags (an English slug, lowercase). This module only classifies them:
 * known species and seasons have RU and EN labels, everything else is a "theme" and is shown as written.
 * Search also understands the labels, so "лиса" finds arts tagged `fox`. Favorites are one row per user and art.
 * DDL is kept here (CREATE IF NOT EXISTS) so this feature adds no migration number.
 */
import { db } from './db.ts';

db.exec(`CREATE TABLE IF NOT EXISTS gallery_favorites (
  art_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (art_id, user_id)
);
CREATE INDEX IF NOT EXISTS gallery_favorites_user ON gallery_favorites (user_id, created_at DESC)`);

export type TagGroup = 'species' | 'season' | 'theme';
export const TAG_GROUPS: TagGroup[] = ['species', 'season', 'theme'];
export type Label = { ru: string; en: string };

export const SPECIES: Record<string, Label> = {
  fox: { ru: 'лиса', en: 'fox' }, wolf: { ru: 'волк', en: 'wolf' }, hyena: { ru: 'гиена', en: 'hyena' },
  lynx: { ru: 'рысь', en: 'lynx' }, raccoon: { ru: 'енот', en: 'raccoon' }, redpanda: { ru: 'красная панда', en: 'red panda' },
  tiger: { ru: 'тигр', en: 'tiger' }, snowleopard: { ru: 'снежный барс', en: 'snow leopard' }, hare: { ru: 'заяц', en: 'hare' },
  jackal: { ru: 'шакал', en: 'jackal' }, marten: { ru: 'куница', en: 'marten' }, cat: { ru: 'кот', en: 'cat' },
  dog: { ru: 'собака', en: 'dog' }, dragon: { ru: 'дракон', en: 'dragon' }, deer: { ru: 'олень', en: 'deer' },
  bear: { ru: 'медведь', en: 'bear' }, bunny: { ru: 'кролик', en: 'bunny' }, otter: { ru: 'выдра', en: 'otter' },
  husky: { ru: 'хаски', en: 'husky' }, shark: { ru: 'акула', en: 'shark' }, human: { ru: 'человек', en: 'human' },
};
export const SEASONS: Record<string, Label> = {
  winter: { ru: 'зима', en: 'winter' }, newyear: { ru: 'новый год', en: 'new year' }, spring: { ru: 'весна', en: 'spring' },
  summer: { ru: 'лето', en: 'summer' }, autumn: { ru: 'осень', en: 'autumn' }, halloween: { ru: 'хэллоуин', en: 'halloween' },
  valentine: { ru: 'день святого валентина', en: "valentine's day" },
};
/** Holidays are shown in their own filter row on the site, apart from the four seasons. */
export const HOLIDAYS = ['newyear', 'halloween', 'valentine'];
export const THEMES: Record<string, Label> = {
  selfie: { ru: 'селфи', en: 'selfie' }, bath: { ru: 'ванна', en: 'bath' }, garland: { ru: 'гирлянды', en: 'garlands' },
  snow: { ru: 'снег', en: 'snow' }, cozy: { ru: 'уют', en: 'cozy' }, portrait: { ru: 'портрет', en: 'portrait' },
  space: { ru: 'космос', en: 'space' }, neon: { ru: 'неон', en: 'neon' }, nature: { ru: 'природа', en: 'nature' },
  sweater: { ru: 'свитер', en: 'sweater' }, chibi: { ru: 'чиби', en: 'chibi' }, fembov: { ru: 'фембой', en: 'femboy' }, femboy: { ru: 'фембой', en: 'femboy' },
};

export function tagGroup(tag: string): TagGroup {
  if (Object.prototype.hasOwnProperty.call(SPECIES, tag)) return 'species';
  if (Object.prototype.hasOwnProperty.call(SEASONS, tag)) return 'season';
  return 'theme';
}
export function tagLabel(tag: string): Label {
  const hit = (SPECIES as any)[tag] ?? (SEASONS as any)[tag] ?? (THEMES as any)[tag];
  return Object.prototype.hasOwnProperty.call(SPECIES, tag) || Object.prototype.hasOwnProperty.call(SEASONS, tag) || Object.prototype.hasOwnProperty.call(THEMES, tag)
    ? hit as Label : { ru: tag, en: tag };
}
export const tagsOfGroup = (g: TagGroup): string[] => g === 'species' ? Object.keys(SPECIES) : g === 'season' ? Object.keys(SEASONS) : Object.keys(THEMES);
export const isGroup = (v: unknown): v is TagGroup => typeof v === 'string' && (TAG_GROUPS as string[]).includes(v);

/** Escapes % _ \ for LIKE ... ESCAPE '\'. */
export const likeEscape = (s: string) => s.replace(/[\\%_]/g, c => '\\' + c);

export const SEARCH_MAX = 40;
/** Trimmed, lowercased, whitespace collapsed, cut to SEARCH_MAX. Empty means "no search". */
export function normalizeQuery(raw: unknown): string {
  return String(raw ?? '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, SEARCH_MAX);
}
/** Known tags whose RU or EN label contains the query ("лис" → fox). */
export function tagsMatching(q: string): string[] {
  if (!q) return [];
  const all = { ...THEMES, ...SPECIES, ...SEASONS };
  return Object.keys(all).filter(t => t.includes(q) || all[t].ru.includes(q) || all[t].en.includes(q));
}

// ---------- favorites ----------
export function setFavorite(artId: number, userId: number, on: boolean, now = Date.now()): boolean {
  if (on) db.prepare('INSERT OR IGNORE INTO gallery_favorites (art_id, user_id, created_at) VALUES (?, ?, ?)').run(artId, userId, now);
  else db.prepare('DELETE FROM gallery_favorites WHERE art_id = ? AND user_id = ?').run(artId, userId);
  return on;
}
export function favoritesAmong(ids: number[], userId: number | null): Set<number> {
  if (userId == null || !ids.length) return new Set();
  const rows = db.prepare(`SELECT art_id FROM gallery_favorites WHERE user_id = ? AND art_id IN (${ids.map(() => '?').join(',')})`).all(userId, ...ids) as any[];
  return new Set(rows.map(r => Number(r.art_id)));
}
export function favoriteCount(userId: number): number {
  return Number((db.prepare('SELECT COUNT(*) c FROM gallery_favorites WHERE user_id = ?').get(userId) as any).c);
}

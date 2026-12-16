/**
 * Website personal cabinet (Telegram Login session, src/site.ts): the bot's level/XP/achievements for `tg:<id>`
 * (same profile as the Mini App and the bot, src/community.ts) and the user's favorite arts (gallery_favorites,
 * shared with the Mini App). Only arts that are public on the site are listed or can be added from the site.
 */
import { getProfile, ACHIEVEMENTS } from './community.ts';
import { setFavorite, favoriteCount, tagLabel } from './gallery-tags.ts';
import { db } from './db.ts';
import { publicArts, isPublicArt, type PortfolioArt } from './portfolio.ts';
import { listMyOrders, toPublic, type OrderPublic } from './orders.ts';

/** The user's own art orders (newest first), the same list the Mini App shows. Empty when orders are not set up. */
export function myOrders(userId: number, limit = 20): OrderPublic[] {
  try { return listMyOrders(userId, limit).map(toPublic); } catch { return []; }
}

/** English titles for the achievements (community.ts keeps the Russian ones). */
const ACH_EN: Record<string, { title: string; desc: string }> = {
  first_like: { title: 'First like', desc: 'Give your first like' }, likes_given_10: { title: '10 likes', desc: 'Give 10 likes' },
  likes_given_50: { title: '50 likes', desc: 'Give 50 likes' }, first_vote: { title: 'First vote', desc: 'Vote for the first time' },
  votes_10: { title: 'Voter', desc: '10 votes' }, first_idea: { title: 'Idea maker', desc: 'Suggest your first idea' },
  idea_accepted: { title: 'Co-author', desc: 'Your idea made it into a poll' }, published: { title: 'Published', desc: 'Become the author of a gallery art' },
  streak_3: { title: '3-day streak', desc: 'Be active 3 days in a row' }, streak_7: { title: '7-day streak', desc: 'Be active 7 days in a row' },
  likes_10: { title: 'Favourite', desc: 'Get 10 likes' }, chatter_50: { title: 'Soul of the server', desc: '50 activities on Discord' },
  art_fan: { title: 'Connoisseur', desc: '10 reactions to arts' }, linked: { title: 'At home everywhere', desc: 'Link Telegram and Discord' },
  level_5: { title: 'Level 5', desc: 'Reach level 5' }, level_10: { title: 'Level 10', desc: 'Reach level 10' },
};
export const FAVORITES_MAX = 120;

/** Favorite art ids of a Telegram user, newest first. */
function favoriteIds(userId: number): number[] {
  return (db.prepare('SELECT art_id FROM gallery_favorites WHERE user_id = ? ORDER BY created_at DESC, art_id DESC').all(userId) as any[]).map(r => Number(r.art_id));
}

/** Cabinet data for a logged-in Telegram user. Favorites = only arts that are public on the site right now. */
export function siteCabinet(user: { id: number; name: string }, env = process.env) {
  const p = getProfile(`tg:${user.id}`);
  const pub = new Map<number, PortfolioArt>(publicArts(env).map(a => [a.id, a]));
  const favs = favoriteIds(user.id).filter(id => pub.has(id));
  return {
    profile: {
      name: p.name || user.name, level: p.level, xp: p.xp, levelFrom: p.levelFrom, levelTo: p.levelTo, pct: p.pct,
      weekXp: p.weekXp, streak: p.streak, linkedDiscord: p.linkedDiscord, optedOut: p.optedOut,
      achievements: p.achievements.map(a => ({ code: a.code, icon: a.icon, unlocked: a.unlocked, at: a.at,
        ru: { title: a.title, desc: a.desc }, en: ACH_EN[a.code] || { title: a.title, desc: a.desc } })),
      achievementsTotal: ACHIEVEMENTS.length,
    },
    favoriteIds: favs,
    favorites: favs.slice(0, FAVORITES_MAX).map(id => { const a = pub.get(id)!; return { ...a, labels: a.tags.map(t => tagLabel(t.toLowerCase())) }; }),
    favoriteCount: favs.length,
    orders: myOrders(user.id),
  };
}

/** Add/remove a favorite from the site. Only public arts. */
export function setSiteFavorite(userId: number, artId: unknown, on: unknown, env = process.env): { ok: true; favorite: boolean; count: number } | { ok: false; status: number; error: string } {
  const id = Number(artId);
  if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, status: 400, error: 'Нужен id арта / Art id required' };
  if (typeof on !== 'boolean') return { ok: false, status: 400, error: 'on: true|false' };
  if (on && !isPublicArt(id, env)) return { ok: false, status: 404, error: 'Арт не найден / Art not found' };
  if (on && favoriteCount(userId) >= 2000) return { ok: false, status: 429, error: 'Слишком много избранного / Too many favorites' };
  const favorite = setFavorite(id, userId, on);
  return { ok: true, favorite, count: favoriteCount(userId) };
}

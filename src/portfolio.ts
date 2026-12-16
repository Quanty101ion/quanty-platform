/**
 * Public portfolio site (/portfolio): approved arts + social links, RU/EN, no 18+.
 *
 * Safe by default: only arts the owner put into the portfolio (PORTFOLIO_MODE=curated, default). With
 * PORTFOLIO_MODE=all every visible gallery art is shown. In both modes an art is never public when it is
 * hidden in the gallery or carries an adult tag (ADULT_TAGS + PORTFOLIO_BLOCK_TAGS); the owner cannot override that.
 */
import { db } from './db.ts';
import { getChannel } from './channel.ts';
import { crossLinks } from './site.ts';
import { RU_CHAT_INVITE, EN_CHAT_INVITE } from './community-chats.ts';
import { SEASONS, HOLIDAYS, tagGroup, tagLabel, normalizeQuery, tagsMatching, type Label } from './gallery-tags.ts';

db.exec(`CREATE TABLE IF NOT EXISTS portfolio_arts (
  art_id INTEGER PRIMARY KEY,
  added_at INTEGER NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
)`);

/** Tags that keep an art off the public page. Compared lower-case. */
export const ADULT_TAGS = ['nsfw', '18', '18plus', '18plus_', 'r18', 'r-18', 'adult', 'lewd', 'spicy', 'nude', 'nudity', 'explicit', 'hentai', 'ecchi', 'erotic', 'эротика', 'хентай', 'откровенное', 'пикантное', '18плюс'];
export const PORTFOLIO_PAGE = 24;

export function portfolioMode(env = process.env): 'curated' | 'all' {
  return String(env.PORTFOLIO_MODE || '').trim().toLowerCase() === 'all' ? 'all' : 'curated';
}
export function blockedTags(env = process.env): Set<string> {
  const extra = String(env.PORTFOLIO_BLOCK_TAGS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  return new Set([...ADULT_TAGS, ...extra]);
}
const parseTags = (raw: unknown): string[] => {
  try { const t = JSON.parse(String(raw || '[]')); return Array.isArray(t) ? t.map(x => String(x)) : []; } catch { return []; }
};
/** Parts that block a tag wherever they appear (pool_18plus, nsfw-art…). Over-blocking is the safe side. */
const ADULT_PARTS = ['nsfw', '18plus', '18+', 'r18', 'r-18', 'hentai', 'lewd', 'spicy', 'nude', 'explicit', 'ecchi', 'эрот', 'хентай', '18плюс'];
export function isAdult(tags: string[], blocked = blockedTags()): boolean {
  return tags.some(raw => {
    const t = raw.toLowerCase();
    return blocked.has(t) || ADULT_PARTS.some(p => t.includes(p)) || /(^|[_-])18([_-]|$)/.test(t);
  });
}

export type Links = { telegram: string; discord: string; x: string; instagram: string; vk: string; vkName: string; miniApp: string; bot: string; site: string; chatRu: string; chatEn: string };
/** Social links. Overridable by env; defaults are Quanty's public profiles. */
export function portfolioLinks(env = process.env): Links {
  const ch = getChannel();
  const bot = String(env.BOT_USERNAME || 'Quanty101bot').replace(/^@/, '');
  const tg = String(env.PORTFOLIO_TELEGRAM_URL || '').trim() || (ch?.username ? `https://t.me/${ch.username}` : `https://t.me/${bot}`);
  return {
    telegram: tg,
    discord: String(env.PORTFOLIO_DISCORD_URL || env.DISCORD_INVITE || '').trim() || 'https://discord.gg/RuEzVfbWYt',
    x: String(env.PORTFOLIO_X_URL || '').trim() || 'https://x.com/Quanty_101_ion',
    instagram: String(env.PORTFOLIO_INSTAGRAM_URL || '').trim() || 'https://www.instagram.com/quanty_101_ion/',
    vk: String(env.PORTFOLIO_VK_URL || '').trim() || 'https://vk.ru/quanty__family',
    vkName: 'Quanty family',
    miniApp: crossLinks(env).miniApp,
    bot: `https://t.me/${bot}`,
    site: crossLinks(env).site,
    // entry buttons into the two community chats (Russian-speaking and English-speaking)
    chatRu: String(env.PORTFOLIO_CHAT_RU_URL || '').trim() || RU_CHAT_INVITE,
    chatEn: String(env.PORTFOLIO_CHAT_EN_URL || '').trim() || EN_CHAT_INVITE,
  };
}

export type PortfolioArt = { id: number; title: string | null; tags: string[]; createdAt: string; thumb: string; image: string; postUrl: string };

type Row = { id: number; title: string; tags: string; created_at: number; url: string; in_portfolio: number; position: number | null; hidden: number; file_id: string };
function rows(): Row[] {
  return db.prepare(`
    SELECT g.id, g.title, g.tags, g.created_at, g.url, g.hidden, g.file_id,
      (p.art_id IS NOT NULL) AS in_portfolio, p.position
    FROM gallery_arts g LEFT JOIN portfolio_arts p ON p.art_id = g.id
    ORDER BY g.created_at DESC, g.id DESC`).all() as Row[];
}

/** What the public page may show, newest first (curated: the owner's order, then newest). */
export function publicArts(env = process.env): PortfolioArt[] {
  const blocked = blockedTags(env);
  const mode = portfolioMode(env);
  const list = rows().filter(r => !r.hidden && r.file_id && !isAdult(parseTags(r.tags), blocked) && (mode === 'all' || Number(r.in_portfolio) === 1));
  if (mode === 'curated') list.sort((a, b) => (Number(b.position) || 0) - (Number(a.position) || 0) || Number(b.created_at) - Number(a.created_at));
  return list.map(r => ({
    id: Number(r.id),
    title: String(r.title || '') || null,
    tags: parseTags(r.tags).filter(t => !blocked.has(t.toLowerCase())),
    createdAt: new Date(Number(r.created_at)).toISOString(),
    thumb: `/api/portfolio/${r.id}/thumb`,
    image: `/api/portfolio/${r.id}/image`,
    postUrl: String(r.url || ''),
  }));
}

/** Themes = tags of the public arts, most used first (max 16). */
export function portfolioThemes(env = process.env): { tag: string; count: number }[] {
  const n = new Map<string, number>();
  for (const a of publicArts(env)) for (const t of a.tags) { const k = t.toLowerCase(); n.set(k, (n.get(k) || 0) + 1); }
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 16).map(([tag, count]) => ({ tag, count }));
}
export type FilterChip = { tag: string; count: number; label: Label };
/**
 * Filter chips for the site: `season` (winter, newyear, … from gallery-tags.ts) and `theme` (species + free themes),
 * each with RU/EN labels, most used first. Counted over every public art (not the current filter).
 */
export function portfolioFilters(env = process.env): { season: FilterChip[]; holiday: FilterChip[]; theme: FilterChip[] } {
  const n = new Map<string, number>();
  for (const a of publicArts(env)) for (const t of new Set(a.tags.map(x => x.toLowerCase()))) n.set(t, (n.get(t) || 0) + 1);
  const sorted = [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const order = Object.keys(SEASONS);
  const chip = ([tag, count]: [string, number]): FilterChip => ({ tag, count, label: tagLabel(tag) });
  const seasonal = (t: string) => tagGroup(t) === 'season';
  const calendar = (a: [string, number], b: [string, number]) => order.indexOf(a[0]) - order.indexOf(b[0]);
  const PINNED = ['femboy'];
  const themes = sorted.filter(([t]) => !seasonal(t));
  return {
    // Seasons in calendar order, holidays (new year, halloween, valentine) in their own row, themes by use with femboy first.
    season: sorted.filter(([t]) => seasonal(t) && !HOLIDAYS.includes(t)).sort(calendar).map(chip),
    holiday: sorted.filter(([t]) => HOLIDAYS.includes(t)).sort(calendar).map(chip),
    theme: [...themes.filter(([t]) => PINNED.includes(t)).sort((a, b) => PINNED.indexOf(a[0]) - PINNED.indexOf(b[0])), ...themes.filter(([t]) => !PINNED.includes(t))].slice(0, 24).map(chip),
  };
}
const cleanTag = (v: unknown) => String(v || '').trim().toLowerCase().replace(/^#/, '').slice(0, 32);
/** Does the art match a search text: title, a tag, or a tag label in RU/EN ("лис" finds `fox`). */
function matchesQuery(a: PortfolioArt, q: string, hit: string[]): boolean {
  return (a.title || '').toLowerCase().includes(q) || a.tags.some(x => { const l = x.toLowerCase(); return l.includes(q) || hit.includes(l); });
}
/** One page of public arts. `tag`, `season` and the search text `q` are AND-ed (all optional). */
export function portfolioPage(page: number, env = process.env, tag = '', season = '', query = '') {
  const t = cleanTag(tag), s = cleanTag(season), q = normalizeQuery(query), hit = tagsMatching(q);
  const has = (a: PortfolioArt, x: string) => a.tags.some(y => y.toLowerCase() === x);
  const all = publicArts(env).filter(a => (!t || has(a, t)) && (!s || has(a, s)) && (!q || matchesQuery(a, q, hit)));
  const p = Number.isInteger(page) && page >= 1 ? page : 1;
  const start = (p - 1) * PORTFOLIO_PAGE;
  const arts = all.slice(start, start + PORTFOLIO_PAGE).map(a => ({ ...a, labels: a.tags.map(x => tagLabel(x.toLowerCase())) }));
  return { arts, page: p, pageSize: PORTFOLIO_PAGE, total: all.length, hasMore: start + PORTFOLIO_PAGE < all.length, links: portfolioLinks(env), tag: t, season: s, q, themes: portfolioThemes(env), filters: portfolioFilters(env) };
}

/** True when this art id is on the public page right now (image proxy checks this). */
export function isPublicArt(id: number, env = process.env): boolean {
  return publicArts(env).some(a => a.id === id);
}

/** Owner view: every gallery art with its portfolio state and why it may be blocked. */
export function adminList(env = process.env) {
  const blocked = blockedTags(env);
  return {
    mode: portfolioMode(env),
    arts: rows().map(r => {
      const tags = parseTags(r.tags);
      const adult = isAdult(tags, blocked);
      return {
        id: Number(r.id), title: String(r.title || '') || null, tags, createdAt: new Date(Number(r.created_at)).toISOString(),
        thumb: `/api/gallery/${r.id}/thumb`, inPortfolio: Number(r.in_portfolio) === 1, hidden: !!r.hidden, adult,
        public: !r.hidden && !!r.file_id && !adult && (portfolioMode(env) === 'all' || Number(r.in_portfolio) === 1),
      };
    }),
  };
}

export function setInPortfolio(ids: number[], on: boolean, now = Date.now()): { ok: true; changed: number } | { ok: false; status: number; error: string } {
  const clean = [...new Set(ids.map(Number))].filter(n => Number.isInteger(n) && n > 0);
  if (!clean.length) return { ok: false, status: 400, error: 'Нужен id арта' };
  if (clean.length > 200) return { ok: false, status: 400, error: 'Не больше 200 за раз' };
  let changed = 0;
  for (const id of clean) {
    if (on) {
      if (!db.prepare('SELECT 1 FROM gallery_arts WHERE id = ?').get(id)) continue;
      changed += Number(db.prepare('INSERT OR IGNORE INTO portfolio_arts (art_id, added_at, position) VALUES (?, ?, 0)').run(id, now).changes);
    } else {
      changed += Number(db.prepare('DELETE FROM portfolio_arts WHERE art_id = ?').run(id).changes);
    }
  }
  return { ok: true, changed };
}

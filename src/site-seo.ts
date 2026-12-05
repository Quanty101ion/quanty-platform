/**
 * Server-rendered <head> of the website (public/portfolio.html between <!--seo--> and <!--/seo-->):
 * title, description, canonical, Open Graph + Twitter card (Telegram and VK link previews read og:*), JSON-LD,
 * per page and language (?lang=en), and per art for shared links (/gallery?art=<id>, only public arts).
 * Static assets in the page get ?v=<content hash>, so they can be cached for a year (immutable).
 * Also robots.txt and sitemap.xml for the site's own domain.
 */
import { createHash } from 'node:crypto';
import { publicFile } from './http-util.ts';
import { siteUrl, siteUrlAbs, publicBase } from './site.ts';
import { publicArts, portfolioLinks } from './portfolio.ts';
import { siteTexts, translateHtml } from './site-i18n.ts';

export type SiteRoute = 'home' | 'gallery' | 'about' | 'cabinet';
export type Lang = 'ru' | 'en';
export const OG_IMAGE = '/static/og-image.jpg'; // 1200×630
const VERSIONED = ['style.css', 'portfolio.css', 'portfolio.js', 'site-i18n.js', 'theme.js', 'icons.js', 'season.js', 'chibi.js', 'chibi.css', 'kvanti-hero.webp', 'kvanti-hero.jpg'];
const PATHS: Record<SiteRoute, string> = { home: '/', gallery: '/gallery', about: '/about', cabinet: '/cabinet' };

const META: Record<SiteRoute, Record<Lang, { title: string; desc: string }>> = {
  home: {
    ru: { title: 'Кванти — портфолио артов', desc: 'Фурри-арты Кванти: галерея по сезонам и темам, досье, новости канала и вход через Telegram. Голосуй за следующий арт в боте.' },
    en: { title: 'Quanty — art portfolio', desc: "Quanty's furry art: a gallery by season and theme, the character dossier, channel news and Telegram login. Vote for the next art in the bot." },
  },
  gallery: {
    ru: { title: 'Галерея артов — Кванти', desc: 'Все арты Кванти: фильтры по сезонам и темам, просмотр на весь экран.' },
    en: { title: 'Art gallery — Quanty', desc: "All of Quanty's art: filter by season and theme, fullscreen viewer." },
  },
  about: {
    ru: { title: 'Обо мне — Кванти', desc: 'Досье Кванти: стройный антро-лис, 170 см, белый мех, чёрные волосы с чёлкой, фиолетовые глаза. Соцсети: Telegram, Discord, VK, Instagram.' },
    en: { title: 'About — Quanty', desc: 'Quanty dossier: slim anthro fox, 170 cm, white fur, black hair with a bang, purple eyes. Socials: Telegram, Discord, VK, Instagram.' },
  },
  cabinet: {
    ru: { title: 'Кабинет — Кванти', desc: 'Личный кабинет: уровень, XP и избранные арты.' },
    en: { title: 'Cabinet — Quanty', desc: 'Your cabinet: level, XP and favorite arts.' },
  },
};

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
/** Absolute site root (no trailing slash): SITE_URL, else PUBLIC_URL/portfolio, else the request host. */
export function siteRoot(host: string | undefined, env = process.env): string {
  const abs = siteUrlAbs(env);
  if (abs) return abs;
  const pb = publicBase(env);
  if (pb) return `${pb}/portfolio`;
  const h = String(host || '').toLowerCase().replace(/[^a-z0-9.:-]/g, '');
  return h ? `https://${h}/portfolio` : siteUrl(env);
}
const pageUrl = (root: string, route: SiteRoute) => route === 'home' ? `${root}/` : `${root}${PATHS[route]}`;

let versions: Map<string, string> | null = null;
async function assetVersions(): Promise<Map<string, string>> {
  if (versions) return versions;
  const m = new Map<string, string>();
  for (const f of VERSIONED) {
    try { m.set(f, createHash('sha1').update(await publicFile(f)).digest('hex').slice(0, 10)); } catch { /* missing file: no version */ }
  }
  return (versions = m);
}

export type SeoInput = { route: SiteRoute; lang: Lang; artId?: number; host?: string };
/** The <head> tags for a page. */
export function seoTags(i: SeoInput, env = process.env): string {
  const root = siteRoot(i.host, env);
  const origin = root.replace(/^(https?:\/\/[^/]+).*$/, '$1');
  const m = META[i.route][i.lang];
  let title = m.title, desc = m.desc, url = pageUrl(root, i.route), image = origin + OG_IMAGE, imgW = 1200, imgH = 630, type = 'website';
  const art = i.artId ? publicArts(env).find(a => a.id === i.artId) : undefined;
  if (art) {
    title = `${art.title || (i.lang === 'en' ? `Art #${art.id}` : `Арт #${art.id}`)} — ${i.lang === 'en' ? 'Quanty' : 'Кванти'}`;
    desc = (art.tags.length ? art.tags.map(t => '#' + t).join(' ') + ' · ' : '') + m.desc;
    url = `${pageUrl(root, 'gallery')}?art=${art.id}`;
    image = origin + art.thumb; imgW = 0; imgH = 0; type = 'article';
  }
  const ruUrl = url, enUrl = url + (url.includes('?') ? '&' : '?') + 'lang=en';
  if (i.lang === 'en') url = enUrl;
  const links = portfolioLinks(env);
  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'WebSite', name: 'Quanty family', alternateName: ['Кванти', 'Quanty'], url: pageUrl(root, 'home'), inLanguage: ['ru', 'en'] },
      { '@type': 'Person', name: 'Quanty', alternateName: 'Кванти', url: pageUrl(root, 'home'), image: origin + OG_IMAGE,
        sameAs: [links.telegram, links.discord, links.vk, links.instagram, links.x].filter(u => /^https:\/\//.test(u)) },
    ],
  };
  const tags = [
    `<title>${esc(title)}</title>`,
    `<meta name="description" content="${esc(desc)}">`,
    `<link rel="canonical" href="${esc(url)}">`,
    ...(i.route === 'cabinet' ? [] : [
      `<link rel="alternate" hreflang="ru" href="${esc(ruUrl)}">`,
      `<link rel="alternate" hreflang="en" href="${esc(enUrl)}">`,
      `<link rel="alternate" hreflang="x-default" href="${esc(ruUrl)}">`,
    ]),
    i.route === 'cabinet' ? '<meta name="robots" content="noindex">' : '<meta name="robots" content="index,follow,max-image-preview:large">',
    `<meta property="og:type" content="${type}">`,
    '<meta property="og:site_name" content="Quanty family">',
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(desc)}">`,
    `<meta property="og:url" content="${esc(url)}">`,
    `<meta property="og:image" content="${esc(image)}">`,
    `<meta property="og:image:secure_url" content="${esc(image)}">`,
    ...(imgW ? [`<meta property="og:image:width" content="${imgW}">`, `<meta property="og:image:height" content="${imgH}">`, '<meta property="og:image:type" content="image/jpeg">'] : []),
    `<meta property="og:image:alt" content="${esc(i.lang === 'en' ? 'Quanty, a slim anthro fox with white fur and purple eyes' : 'Кванти, стройный антро-лис с белым мехом и фиолетовыми глазами')}">`,
    `<meta property="og:locale" content="${i.lang === 'en' ? 'en_US' : 'ru_RU'}">`,
    `<meta property="og:locale:alternate" content="${i.lang === 'en' ? 'ru_RU' : 'en_US'}">`,
    '<meta name="twitter:card" content="summary_large_image">',
    '<meta name="twitter:site" content="@Quanty_101_ion">',
    `<meta name="twitter:title" content="${esc(title)}">`,
    `<meta name="twitter:description" content="${esc(desc)}">`,
    `<meta name="twitter:image" content="${esc(image)}">`,
    `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`,
  ];
  return tags.join('\n');
}

/** portfolio.html with the head for this page and versioned asset URLs. */
export async function renderSitePage(i: SeoInput, env = process.env): Promise<string> {
  const html = (await publicFile('portfolio.html')).toString('utf8');
  const v = await assetVersions();
  let out = html.replace(/<!--seo-->[\s\S]*?<!--\/seo-->/, seoTags(i, env));
  if (i.lang === 'en') out = translateHtml(out.replace('<html lang="ru"', '<html lang="en"'), await siteTexts('en'));
  for (const [f, h] of v) out = out.split(`"/static/${f}"`).join(`"/static/${f}?v=${h}"`);
  return out;
}

/** Route from a site path ("/gallery", "/portfolio/about", "/"). */
export function routeOf(path: string): SiteRoute {
  const p = path.replace(/^\/portfolio/, '').replace(/\/+$/, '') || '/';
  return (Object.keys(PATHS) as SiteRoute[]).find(k => PATHS[k] === p) || 'home';
}

export function robotsTxt(host: string | undefined, env = process.env): string {
  return `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /cabinet\nAllow: /api/portfolio/\n\nSitemap: ${siteRoot(host, env)}/sitemap.xml\n`;
}
export function sitemapXml(host: string | undefined, env = process.env, now = Date.now()): string {
  const root = siteRoot(host, env);
  const arts = publicArts(env);
  const last = new Date(arts.length ? Math.max(...arts.map(a => Date.parse(a.createdAt))) : now).toISOString().slice(0, 10);
  const urls: { loc: string; lastmod: string; prio: string }[] = [
    { loc: pageUrl(root, 'home'), lastmod: last, prio: '1.0' },
    { loc: pageUrl(root, 'gallery'), lastmod: last, prio: '0.9' },
    { loc: pageUrl(root, 'about'), lastmod: last, prio: '0.6' },
    ...arts.slice(0, 500).map(a => ({ loc: `${pageUrl(root, 'gallery')}?art=${a.id}`, lastmod: a.createdAt.slice(0, 10), prio: '0.5' })),
  ];
  const alt = (loc: string) => `<xhtml:link rel="alternate" hreflang="ru" href="${esc(loc)}"/><xhtml:link rel="alternate" hreflang="en" href="${esc(loc + (loc.includes('?') ? '&' : '?') + 'lang=en')}"/>`;
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n' +
    urls.map(u => `<url><loc>${esc(u.loc)}</loc><lastmod>${u.lastmod}</lastmod><priority>${u.prio}</priority>${alt(u.loc)}</url>`).join('\n') + '\n</urlset>\n';
}

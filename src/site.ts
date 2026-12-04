/**
 * Public website (portfolio) helpers: base URL, cross-links, Telegram Login and the owner's site session.
 *
 * - SITE_URL (e.g. https://quantyfamily.com) is the canonical site address; default PUBLIC_URL + /portfolio.
 *   When the request Host is SITE_URL's host, "/" serves the site too (custom domain ready).
 * - Telegram Login Widget: the browser posts the widget fields to POST /api/site/login; the hash is checked on the
 *   server (HMAC-SHA256 with SHA256(bot token), auth_date not older than SITE_LOGIN_MAX_AGE_SEC, default 1 day).
 *   The bot token never leaves the server. The session is an HttpOnly, Secure, SameSite=Lax cookie signed with
 *   SITE_SESSION_SECRET (or a key derived from the bot token), valid SITE_SESSION_DAYS (7).
 * - Admin = the Telegram id OWNER_TELEGRAM_ID (6346641244) only; everyone else is view-only.
 * - Writes need the session cookie AND the header x-site-csrf: 1 (a cross-site form cannot set it).
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { db } from './db.ts';
import { TOKEN } from './tgapi.ts';
import { isTelegramOwner } from './auth.ts';

const clean = (s: unknown) => String(s ?? '').trim().replace(/\/+$/, '');
export function publicBase(env = process.env): string {
  return clean(env.PUBLIC_URL) || (env.RAILWAY_PUBLIC_DOMAIN ? `https://${clean(env.RAILWAY_PUBLIC_DOMAIN)}` : '');
}
/** Canonical site URL (no trailing slash). */
export function siteUrl(env = process.env): string {
  const s = clean(env.SITE_URL);
  if (/^https?:\/\/[^\s/]+/i.test(s)) return s;
  const base = publicBase(env);
  return base ? `${base}/portfolio` : '/portfolio';
}
/** Absolute site URL or '' (link buttons in Discord/Telegram need https://…). */
export function siteUrlAbs(env = process.env): string { const u = siteUrl(env); return /^https?:\/\//i.test(u) ? u : ''; }
/** Host of SITE_URL when it is its own domain (then "/" is the site). */
export function siteHost(env = process.env): string | null {
  const s = clean(env.SITE_URL);
  try { const u = new URL(s); return u.pathname === '/' || u.pathname === '' ? u.host.toLowerCase() : null; } catch { return null; }
}
/** True when the request Host is SITE_URL's own domain or its www/no-www pair (port ignored). */
export function isSiteHost(hostHeader: unknown, env = process.env): boolean {
  const site = siteHost(env);
  if (!site) return false;
  const bare = (h: string) => h.toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '').replace(/^www\./, '');
  const h = bare(String(hostHeader || ''));
  return !!h && h === bare(site);
}
export const botUsername = (env = process.env) => String(env.BOT_USERNAME || 'Quanty101bot').replace(/^@/, '');
export function crossLinks(env = process.env) {
  const bot = botUsername(env);
  return {
    site: siteUrl(env),
    bot: `https://t.me/${bot}`,
    // Opens the bot's Main Mini App (BotFather → Bot Settings → Configure Mini App). MINIAPP_URL overrides.
    miniApp: clean(env.MINIAPP_URL) || `https://t.me/${bot}?startapp`,
    discord: clean(env.PORTFOLIO_DISCORD_URL) || clean(env.DISCORD_INVITE) || 'https://discord.gg/RuEzVfbWYt',
  };
}

// ---------- Telegram Login ----------
export type LoginUser = { id: number; name: string; username: string; photoUrl: string };
const FIELDS = ['id', 'first_name', 'last_name', 'username', 'photo_url', 'auth_date'];
/** Verifies Telegram Login Widget data. Returns the user or null. */
export function verifyTelegramLogin(data: any, token = TOKEN, now = Date.now(), maxAgeSec = Number(process.env.SITE_LOGIN_MAX_AGE_SEC) || 86_400): LoginUser | null {
  if (!token || !data || typeof data !== 'object') return null;
  const hash = String(data.hash || '');
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  const pairs: string[] = [];
  for (const k of Object.keys(data).sort()) {
    if (k === 'hash' || !FIELDS.includes(k)) continue;
    const v = data[k];
    if (v == null || typeof v === 'object') continue;
    pairs.push(`${k}=${v}`);
  }
  const secret = createHash('sha256').update(token).digest();
  const calc = createHmac('sha256', secret).update(pairs.join('\n')).digest('hex');
  if (!timingSafeEqual(Buffer.from(calc), Buffer.from(hash))) return null;
  const authDate = Number(data.auth_date);
  if (!Number.isFinite(authDate) || now / 1000 - authDate > maxAgeSec || authDate - now / 1000 > 300) return null;
  const id = Number(data.id);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const name = [data.first_name, data.last_name].filter(Boolean).map(String).join(' ').slice(0, 80) || String(data.username || id);
  return { id, name, username: String(data.username || '').slice(0, 40), photoUrl: /^https:\/\/t\.me\//.test(String(data.photo_url || '')) ? String(data.photo_url) : '' };
}

// ---------- session cookie ----------
export const SESSION_COOKIE = 'qsite';
const sessionKey = () => createHmac('sha256', String(process.env.SITE_SESSION_SECRET || TOKEN || '')).update('quanty-site-session-v1').digest();
const b64 = (s: string) => Buffer.from(s).toString('base64url');
export function signSession(u: { id: number; name: string }, now = Date.now()): string {
  const days = Math.min(30, Math.max(1, Number(process.env.SITE_SESSION_DAYS) || 7));
  const body = b64(JSON.stringify({ i: u.id, n: u.name.slice(0, 80), e: now + days * 86_400_000 }));
  return `${body}.${createHmac('sha256', sessionKey()).update(body).digest('base64url')}`;
}
export function readSession(cookieHeader: string | undefined, now = Date.now()): { id: number; name: string; admin: boolean } | null {
  if (!TOKEN && !process.env.SITE_SESSION_SECRET) return null;
  const m = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+)`).exec(String(cookieHeader || ''));
  if (!m) return null;
  const [body, sig] = m[1].split('.');
  const want = createHmac('sha256', sessionKey()).update(body).digest('base64url');
  if (want.length !== sig.length || !timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return null;
  try {
    const j = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!Number.isSafeInteger(j.i) || !(Number(j.e) > now)) return null;
    return { id: j.i, name: String(j.n || ''), admin: isTelegramOwner(j.i) };
  } catch { return null; }
}
export const sessionCookie = (value: string, maxAgeSec: number) =>
  `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`;

// ---------- Кванти's canon dossier (About page) ----------
export type DossierRow = { key: string; ru: string; en: string; valueRu: string; valueEn: string; swatch?: string };
/** Canon look of Кванти, shown on the About page (RU/EN). Swatch = colour chip next to the value. */
export const DOSSIER: DossierRow[] = [
  { key: 'name', ru: 'Имя', en: 'Name', valueRu: 'Кванти', valueEn: 'Quanty' },
  { key: 'species', ru: 'Вид', en: 'Species', valueRu: 'антропоморфный лис, взрослый', valueEn: 'anthro fox, adult' },
  { key: 'height', ru: 'Рост', en: 'Height', valueRu: '170 см', valueEn: '170 cm (5′7″)' },
  { key: 'build', ru: 'Телосложение', en: 'Build', valueRu: 'стройное', valueEn: 'slim' },
  { key: 'fur', ru: 'Мех', en: 'Fur', valueRu: 'в основном белый', valueEn: 'mostly white', swatch: '#f4f1fb' },
  { key: 'hair', ru: 'Волосы', en: 'Hair', valueRu: 'чёрные, с чёлкой', valueEn: 'black, with a bang', swatch: '#121016' },
  { key: 'eyes', ru: 'Глаза', en: 'Eyes', valueRu: 'фиолетовые', valueEn: 'purple', swatch: '#8b5cf6' },
  { key: 'tail', ru: 'Хвост', en: 'Tail', valueRu: 'чёрный с белым кончиком', valueEn: 'black with a white tip', swatch: '#121016' },
  { key: 'outfit', ru: 'Одежда', en: 'Outfit', valueRu: 'чёрное расстёгнутое худи, белая футболка', valueEn: 'open black hoodie, white tee' },
  { key: 'accessory', ru: 'Аксессуар', en: 'Accessory', valueRu: 'фиолетовый кристалл-кулон', valueEn: 'purple crystal pendant', swatch: '#a855f7' },
];

// ---------- About page ----------
export const ABOUT_MAX = 4000;
const DEFAULT_ABOUT = {
  ru: 'Привет! Я Кванти — рисую фурри-арты, веду Telegram-канал и Discord-сервер Quanty family. Здесь собраны мои работы по темам. Голосуй за следующий арт в боте и заходи в сообщество 💜',
  en: "Hi! I'm Quanty — I draw furry art and run the Quanty family Telegram channel and Discord server. Here are my works by theme. Vote for the next art in the bot and join the community 💜",
};
export function getAbout(): { ru: string; en: string } {
  try {
    const raw = (db.prepare('SELECT v FROM kv WHERE k = ?').get('site.about') as any)?.v;
    const j = raw ? JSON.parse(raw) : null;
    return { ru: String(j?.ru || DEFAULT_ABOUT.ru), en: String(j?.en || DEFAULT_ABOUT.en) };
  } catch { return { ...DEFAULT_ABOUT }; }
}
export function setAbout(body: any): { ok: true; about: { ru: string; en: string } } | { ok: false; error: string } {
  const ru = String(body?.ru ?? '').trim(), en = String(body?.en ?? '').trim();
  if (!ru && !en) return { ok: false, error: 'Пустой текст / Empty text' };
  if (ru.length > ABOUT_MAX || en.length > ABOUT_MAX) return { ok: false, error: `До ${ABOUT_MAX} символов / Up to ${ABOUT_MAX} characters` };
  const cur = getAbout();
  const next = { ru: ru || cur.ru, en: en || cur.en };
  db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run('site.about', JSON.stringify(next));
  return { ok: true, about: next };
}

/**
 * Channel news for the website. The bot already receives channel_post / edited_channel_post updates
 * (ALLOWED_UPDATES); posts from the linked channel (getChannel(), set by /setchannel or forwarding a post) are kept
 * here: text or caption (up to NEWS_TEXT_MAX chars), date, link, whether it had media. The Bot API has no history,
 * so the list starts with the first post after this is deployed. Adult hashtags (portfolio.ts isAdult) keep a post
 * off the site; the owner can hide any post in the site admin. Last NEWS_KEEP posts are stored.
 */
import { db } from './db.ts';
import { isAdult } from './portfolio.ts';

db.exec(`CREATE TABLE IF NOT EXISTS site_news (
  chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  date INTEGER NOT NULL,
  text TEXT NOT NULL,
  media INTEGER NOT NULL DEFAULT 0,
  url TEXT NOT NULL DEFAULT '',
  hidden INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, message_id)
);
CREATE INDEX IF NOT EXISTS site_news_date ON site_news (date DESC)`);

export const NEWS_TEXT_MAX = 700;
export const NEWS_KEEP = 100;
export const NEWS_PUBLIC = 6;
export type NewsItem = { id: string; date: string; text: string; url: string; media: boolean; hidden?: boolean };

const hashtags = (text: string) => [...text.matchAll(/#([\p{L}\p{N}_+-]{1,40})/gu)].map(m => m[1].toLowerCase());
/** Plain text of a post, collapsed blank lines, cut at a word boundary. */
export function newsText(raw: unknown): string {
  let t = String(raw ?? '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
  if (t.length > NEWS_TEXT_MAX) { t = t.slice(0, NEWS_TEXT_MAX); const sp = t.lastIndexOf(' '); t = (sp > NEWS_TEXT_MAX * 0.7 ? t.slice(0, sp) : t).trimEnd() + '…'; }
  return t;
}
const postLink = (chat: any, id: number) => chat?.username ? `https://t.me/${String(chat.username).replace(/[^\w]/g, '')}/${id}` : `https://t.me/c/${String(chat?.id ?? '').replace(/^-100/, '')}/${id}`;

/** Store a channel post if it is from the linked channel. Returns true when stored or updated. */
export function noteSiteNews(post: any, channelId: number | null | undefined, now = Date.now()): boolean {
  try {
    if (!post || !post.chat || channelId == null || Number(post.chat.id) !== Number(channelId)) return false;
    const id = Number(post.message_id);
    if (!Number.isSafeInteger(id) || id <= 0) return false;
    const text = newsText(post.text ?? post.caption ?? '');
    const media = !!(post.photo || post.video || post.animation || post.document);
    if (!text && !media) return false;
    if (isAdult(hashtags(text))) { db.prepare('DELETE FROM site_news WHERE chat_id = ? AND message_id = ?').run(Number(channelId), id); return false; }
    const date = Number(post.date) > 0 ? Number(post.date) * 1000 : now;
    db.prepare(`INSERT INTO site_news (chat_id, message_id, date, text, media, url, hidden, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)
      ON CONFLICT(chat_id, message_id) DO UPDATE SET text = excluded.text, media = excluded.media, url = excluded.url, updated_at = excluded.updated_at`)
      .run(Number(channelId), id, date, text, media ? 1 : 0, postLink(post.chat, id), now);
    db.prepare(`DELETE FROM site_news WHERE rowid NOT IN (SELECT rowid FROM site_news ORDER BY date DESC, message_id DESC LIMIT ?)`).run(NEWS_KEEP);
    return true;
  } catch (e: any) { console.error('[site-news]', e?.message); return false; }
}

const row2item = (r: any, admin = false): NewsItem => ({
  id: `${r.chat_id}:${r.message_id}`, date: new Date(Number(r.date)).toISOString(), text: String(r.text), url: String(r.url), media: !!r.media,
  ...(admin ? { hidden: !!r.hidden } : {}),
});
/** Latest visible posts (public). Text-less media posts are skipped on the site. */
export function latestNews(limit = NEWS_PUBLIC): NewsItem[] {
  const n = Math.max(1, Math.min(20, Math.floor(limit) || NEWS_PUBLIC));
  return (db.prepare(`SELECT * FROM site_news WHERE hidden = 0 AND text != '' ORDER BY date DESC, message_id DESC LIMIT ?`).all(n) as any[]).map(r => row2item(r));
}
export function adminNews(limit = 30): NewsItem[] {
  return (db.prepare('SELECT * FROM site_news ORDER BY date DESC, message_id DESC LIMIT ?').all(limit) as any[]).map(r => row2item(r, true));
}
export function setNewsHidden(id: unknown, hidden: unknown): { ok: true } | { ok: false; status: number; error: string } {
  const m = /^(-?\d+):(\d+)$/.exec(String(id ?? ''));
  if (!m || typeof hidden !== 'boolean') return { ok: false, status: 400, error: 'id "chat:message" и hidden: true|false' };
  const r = db.prepare('UPDATE site_news SET hidden = ? WHERE chat_id = ? AND message_id = ?').run(hidden ? 1 : 0, Number(m[1]), Number(m[2]));
  return r.changes ? { ok: true } : { ok: false, status: 404, error: 'not found' };
}

/**
 * Weekly gallery top. Once a week (Sunday 20:00 Asia/Yekaterinburg by default) the
 * top N visible arts by likes over the previous 7 days are posted to the linked
 * Telegram channel. The same week is never posted twice: the row in gallery_week_tops
 * (schema_migrations v6) is the claim. A linked Telegram and Discord account is one
 * person, the same shared ballot as polls (resolveKey / account_links).
 *
 * X is optional. With X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN and X_ACCESS_TOKEN_SECRET
 * the digest is also posted as a tweet. Otherwise the step logs and does nothing.
 * Credential values are never written to the log.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { db } from './db.ts';
import { migrate } from './migrate.ts';
import { resolveKey } from './community.ts';
import { callApi, getChannel, miniAppLink, postUrl, savePost } from './channel.ts';
import { h } from './format.ts';
import { bilingual } from './i18n.ts';
import { errText, logError, redact } from './net.ts';
import { onShutdown, shutdownStarted } from './shutdown.ts';

const DAY = 86_400_000;
export const TZ_NAME = 'Asia/Yekaterinburg';
export const TZ_OFFSET_MS = 5 * 3_600_000;
export const WEEK_MS = 7 * DAY;
/** A claim older than this was interrupted mid-send. It is not retried (the post may already be in the channel). */
export const PENDING_MS = 10 * 60_000;
const X_TWEETS = 'https://api.x.com/2/tweets';
const WD_NAME = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const WD_RU = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

const WEEKDAY: Record<string, number> = {
  sun: 0, sunday: 0, '0': 0, вс: 0, воскресенье: 0,
  mon: 1, monday: 1, '1': 1, пн: 1, понедельник: 1,
  tue: 2, tuesday: 2, '2': 2, вт: 2, вторник: 2,
  wed: 3, wednesday: 3, '3': 3, ср: 3, среда: 3,
  thu: 4, thursday: 4, '4': 4, чт: 4, четверг: 4,
  fri: 5, friday: 5, '5': 5, пт: 5, пятница: 5,
  sat: 6, saturday: 6, '6': 6, сб: 6, суббота: 6,
};

export type WeekTopConfig = {
  weekday: number;
  hour: number;
  minute: number;
  n: number;
  enabled: boolean;
  /** The AT string was non-empty and not understood; Sunday 20:00 is used. */
  scheduleFallback: boolean;
};

export type Slot = { weekKey: string; at: number; start: number; end: number };

export type RankedArt = {
  id: number;
  title: string;
  fileId: string;
  url: string;
  likes: number;
  place: number;
  firstLikeAt: number;
};

export type WeekTopView = {
  week: string;
  from: string;
  to: string;
  tz: string;
  posted: boolean;
  arts: { id: number; likes: number; place: number }[];
};

export type WeekTopResult =
  | { ok: true; status: 'posted'; weekKey: string; url: string; x: 'posted' | 'skipped' | 'failed' }
  | { ok: true; status: 'empty' | 'quiet' | 'already'; weekKey: string; url: string; state: string }
  | { ok: false; status: 'failed' | 'no-channel' | 'busy' | 'uncertain'; weekKey: string; error: string };

type Row = {
  week_key: string;
  status: string;
  arts_json: string;
  tg_url: string;
  x_status: string;
  error: string;
  created_at: number;
};

type TgApi = (method: string, body?: Record<string, unknown>) => Promise<any>;
let apiOverride: TgApi | null = null;
/** Tests stub the Bot API. Production uses the channel module's callApi. */
export const _setApi = (f: TgApi | null) => { apiOverride = f; };

type XResult = { ok: true } | { ok: false; status: number };
let xPoster: ((text: string) => Promise<XResult>) | null = null;
/** Tests stub the X request. Null uses the real POST when credentials are set. */
export const _setXPoster = (f: ((text: string) => Promise<XResult>) | null) => { xPoster = f; };

let nowFn = () => Date.now();
/** Tests pin the clock used by the scheduler and the owner command. */
export const _setNow = (f: () => number) => { nowFn = f; };

const pad = (n: number) => String(n).padStart(2, '0');
const note = (msg: string) => { console.log(redact(`[weektop] ${msg}`)); };

function ready() { migrate(); }

export function localParts(ms: number) {
  const d = new Date(ms + TZ_OFFSET_MS);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), hh: d.getUTCHours(), mi: d.getUTCMinutes(), wd: d.getUTCDay() };
}
export function atLocal(y: number, mo: number, d: number, hh: number, mi: number) {
  return Date.UTC(y, mo, d, hh, mi) - TZ_OFFSET_MS;
}
export function weekKeyFrom(ms: number): string {
  const p = localParts(ms);
  return `${p.y}-${pad(p.mo + 1)}-${pad(p.d)}`;
}
export function fmtYekt(ms: number): string {
  const p = localParts(ms);
  return `${pad(p.d)}.${pad(p.mo + 1)}.${p.y} ${pad(p.hh)}:${pad(p.mi)}`;
}

/** `sun 20:00` (also `0 20:00`, `sunday 20:00`, `вс 20:00`). Empty means Sunday 20:00. */
export function parseWeekTopAt(raw: string | undefined): { weekday: number; hour: number; minute: number; fallback: boolean } {
  const fallback = { weekday: 0, hour: 20, minute: 0, fallback: true };
  const s = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s) return { weekday: 0, hour: 20, minute: 0, fallback: false };
  const m = /^(?:([a-zа-яё]+|\d)\s+)?(\d{1,2}):(\d{2})$/.exec(s);
  if (!m) return fallback;
  const hh = Number(m[2]);
  const mi = Number(m[3]);
  if (hh > 23 || mi > 59) return fallback;
  if (!m[1]) return { weekday: 0, hour: hh, minute: mi, fallback: false };
  const wd = WEEKDAY[m[1]];
  if (wd == null) return fallback;
  return { weekday: wd, hour: hh, minute: mi, fallback: false };
}

export function parseWeekTopN(raw: string | undefined): number {
  if (raw == null || String(raw).trim() === '') return 5;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 10) return 5;
  return n;
}

const OFF = new Set(['0', 'false', 'no', 'off']);
export function weekTopConfig(env: NodeJS.ProcessEnv = process.env): WeekTopConfig {
  const at = parseWeekTopAt(env.GALLERY_WEEK_TOP_AT);
  return {
    weekday: at.weekday,
    hour: at.hour,
    minute: at.minute,
    n: parseWeekTopN(env.GALLERY_WEEK_TOP_N),
    enabled: !OFF.has(String(env.GALLERY_WEEK_TOP ?? '').trim().toLowerCase()),
    scheduleFallback: at.fallback,
  };
}

/** Latest configured instant that is <= now. */
export function slotOnOrBefore(now: number, weekday: number, hour: number, minute: number): number {
  const p = localParts(now);
  const delta = (p.wd - weekday + 7) % 7;
  let ts = atLocal(p.y, p.mo, p.d - delta, hour, minute);
  if (ts > now) ts = atLocal(p.y, p.mo, p.d - delta - 7, hour, minute);
  return ts;
}

export function scheduledSlot(now: number, cfg = weekTopConfig()): Slot {
  const at = slotOnOrBefore(now, cfg.weekday, cfg.hour, cfg.minute);
  return { weekKey: weekKeyFrom(at), at, start: at - WEEK_MS, end: at };
}

export function nextSlotAt(now: number, cfg = weekTopConfig()): number {
  const prev = slotOnOrBefore(now, cfg.weekday, cfg.hour, cfg.minute);
  const p = localParts(prev);
  return atLocal(p.y, p.mo, p.d + 7, cfg.hour, cfg.minute);
}

/** The week in progress: from the last slot until now. Its key is the upcoming slot's date. */
export function openSlot(now: number, cfg = weekTopConfig()): Slot {
  const prev = scheduledSlot(now, cfg);
  const at = nextSlotAt(now, cfg);
  return { weekKey: weekKeyFrom(at), at, start: prev.at, end: now };
}

function likerKey(userId: number, userKey: string): string {
  const k = String(userKey || '').trim();
  if (/^(tg|dc):\d{1,25}$/.test(k)) return resolveKey(k);
  return resolveKey(`tg:${userId}`);
}

/**
 * Visible arts ranked by distinct people who liked them in [start, end).
 * A linked Discord account and its Telegram account count once.
 */
export function rankGalleryWeek(start: number, end: number, limit: number): RankedArt[] {
  ready();
  if (!(end > start) || limit < 1) return [];
  const rows = db.prepare(`
    SELECT g.id, g.title, g.file_id, g.url, l.user_id, COALESCE(l.user_key, '') AS user_key, l.created_at
    FROM gallery_likes l
    JOIN gallery_arts g ON g.id = l.art_id
    WHERE l.created_at >= ? AND l.created_at < ?
      AND g.hidden = 0 AND g.file_id != ''
  `).all(start, end) as { id: number; title: string; file_id: string; url: string; user_id: number; user_key: string; created_at: number }[];
  const byArt = new Map<number, { title: string; fileId: string; url: string; people: Map<string, number> }>();
  for (const r of rows) {
    let art = byArt.get(r.id);
    if (!art) {
      art = { title: String(r.title || ''), fileId: String(r.file_id || ''), url: String(r.url || ''), people: new Map() };
      byArt.set(r.id, art);
    }
    const key = likerKey(Number(r.user_id), String(r.user_key || ''));
    const at = Number(r.created_at);
    const prev = art.people.get(key);
    if (prev == null || at < prev) art.people.set(key, at);
  }
  const ranked = [...byArt.entries()].map(([id, art]) => {
    let first = Number.POSITIVE_INFINITY;
    for (const t of art.people.values()) if (t < first) first = t;
    return {
      id,
      title: art.title,
      fileId: art.fileId,
      url: art.url,
      likes: art.people.size,
      place: 0,
      firstLikeAt: first,
    };
  }).filter(a => a.likes > 0);
  ranked.sort((a, b) => b.likes - a.likes || a.firstLikeAt - b.firstLikeAt || a.id - b.id);
  return ranked.slice(0, limit).map((a, i) => ({ ...a, place: i + 1 }));
}

function readRow(weekKey: string): Row | null {
  ready();
  const r = db.prepare(`SELECT week_key, status, arts_json, tg_url, x_status, error, created_at FROM gallery_week_tops WHERE week_key = ?`).get(weekKey) as Row | undefined;
  return r ?? null;
}

function writeStatus(weekKey: string, status: string, extra: { url?: string; x?: string; error?: string; postedAt?: number | null; arts?: RankedArt[] } = {}) {
  const sets = ['status = ?'];
  const args: (string | number | null)[] = [status];
  if (extra.url != null) { sets.push('tg_url = ?'); args.push(extra.url); }
  if (extra.x != null) { sets.push('x_status = ?'); args.push(extra.x); }
  if (extra.error != null) { sets.push('error = ?'); args.push(extra.error.slice(0, 300)); }
  if (extra.postedAt != null) { sets.push('posted_at = ?'); args.push(extra.postedAt); }
  if (extra.arts) { sets.push('arts_json = ?'); args.push(JSON.stringify(extra.arts)); }
  args.push(weekKey);
  db.prepare(`UPDATE gallery_week_tops SET ${sets.join(', ')} WHERE week_key = ?`).run(...args);
}

function parseArts(json: string): RankedArt[] {
  try {
    const j = JSON.parse(json || '[]');
    if (!Array.isArray(j)) return [];
    return j.map((a: any) => ({
      id: Number(a.id),
      title: String(a.title || ''),
      fileId: String(a.fileId || ''),
      url: String(a.url || ''),
      likes: Number(a.likes) || 0,
      place: Number(a.place) || 0,
      firstLikeAt: Number(a.firstLikeAt) || 0,
    })).filter(a => a.id > 0);
  } catch { return []; }
}

const linkHtml = (url: string, label: string) => {
  const href = url.replace(/["<>\s]/g, '');
  return href.startsWith('https://') ? `<a href="${href}">${h(label)}</a>` : h(label);
};

/** Channel caption, RU then EN. Kept within Telegram's 1024-character photo caption. */
export function weekTopCaption(arts: RankedArt[], weekKey: string): string {
  const [y, mo, d] = weekKey.split('-');
  const date = `${d}.${mo}.${y}`;
  const lines = arts.map(a => {
    const title = (a.title || 'Art').slice(0, 80);
    return `${a.place}. ${linkHtml(a.url, title)} — ${a.likes}`;
  }).join('\n');
  const full = bilingual(`🏆 <b>Топ недели</b> · ${date}\n\n${lines}`, `🏆 <b>Top of the week</b> · ${date}\n\n${lines}`);
  if (full.length <= 1024) return full;
  const ru = bilingual(`🏆 <b>Топ недели</b> · ${date}\n\n${lines}`, `🏆 <b>Top of the week</b> · ${date}`);
  return ru.length <= 1024 ? ru : ru.slice(0, 1023) + '…';
}

/** Plain-text tweet, at most 280 characters. No HTML, no credentials. */
export function weekTopXText(arts: { place: number; title: string; likes: number }[], weekKey: string): string {
  const [y, mo, d] = weekKey.split('-');
  const lines = [`Топ недели / Top of the week · ${d}.${mo}.${y}`];
  for (const a of arts) {
    const name = (a.title || 'Art').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Art';
    lines.push(`${a.place}. ${name} — ${a.likes}`);
  }
  const text = lines.join('\n');
  return text.length <= 280 ? text : text.slice(0, 279) + '…';
}

export function rfc3986(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** OAuth 1.0a HMAC-SHA1 signature (base64), the value that goes into oauth_signature. */
export function oauth1Signature(opts: {
  method: string;
  url: string;
  extra?: Record<string, string>;
  consumerKey: string;
  consumerSecret: string;
  token: string;
  tokenSecret: string;
  nonce: string;
  timestamp: string;
}): string {
  const oauth: Record<string, string> = {
    oauth_consumer_key: opts.consumerKey,
    oauth_nonce: opts.nonce,
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: opts.timestamp,
    oauth_token: opts.token,
    oauth_version: '1.0',
  };
  const all: Record<string, string> = { ...(opts.extra || {}), ...oauth };
  const param = Object.keys(all).sort().map(k => `${rfc3986(k)}=${rfc3986(all[k])}`).join('&');
  const base = `${opts.method.toUpperCase()}&${rfc3986(opts.url)}&${rfc3986(param)}`;
  const key = `${rfc3986(opts.consumerSecret)}&${rfc3986(opts.tokenSecret)}`;
  return createHmac('sha1', key).update(base).digest('base64');
}

export function oauth1Header(opts: Parameters<typeof oauth1Signature>[0]): string {
  const sig = oauth1Signature(opts);
  const oauth: Record<string, string> = {
    oauth_consumer_key: opts.consumerKey,
    oauth_nonce: opts.nonce,
    oauth_signature: sig,
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: opts.timestamp,
    oauth_token: opts.token,
    oauth_version: '1.0',
  };
  const header = Object.keys(oauth).sort().map(k => `${rfc3986(k)}="${rfc3986(oauth[k])}"`).join(', ');
  return `OAuth ${header}`;
}

type XCreds = { key: string; secret: string; token: string; tokenSecret: string };
export function xConfig(env: NodeJS.ProcessEnv = process.env): XCreds | null {
  const key = String(env.X_API_KEY || '').trim();
  const secret = String(env.X_API_SECRET || '').trim();
  const token = String(env.X_ACCESS_TOKEN || '').trim();
  const tokenSecret = String(env.X_ACCESS_TOKEN_SECRET || env.X_ACCESS_SECRET || '').trim(); // X_ACCESS_SECRET: alias
  if (!key || !secret || !token || !tokenSecret) return null;
  return { key, secret, token, tokenSecret };
}

async function postX(text: string): Promise<'posted' | 'skipped' | 'failed'> {
  const creds = xConfig();
  if (!creds) {
    note('X post skipped: X API credentials are not set');
    return 'skipped';
  }
  try {
    const run = xPoster ?? (async (body: string): Promise<XResult> => {
      const res = await fetch(X_TWEETS, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
        headers: {
          authorization: oauth1Header({
            method: 'POST',
            url: X_TWEETS,
            consumerKey: creds.key,
            consumerSecret: creds.secret,
            token: creds.token,
            tokenSecret: creds.tokenSecret,
            nonce: randomBytes(16).toString('hex'),
            timestamp: String(Math.floor(Date.now() / 1000)),
          }),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ text: body }),
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return { ok: false, status: res.status };
      }
      await res.body?.cancel().catch(() => {});
      return { ok: true };
    });
    const r = await run(text);
    if (r.ok) {
      note('X post sent');
      return 'posted';
    }
    note(`X post failed: HTTP ${r.status}`);
    return 'failed';
  } catch (e) {
    note(`X post failed: ${errText(e)}`);
    return 'failed';
  }
}

async function postToChannel(arts: RankedArt[], weekKey: string): Promise<{ ok: true; messageId: number; url: string } | { ok: false; network: boolean; error: string }> {
  const ch = getChannel();
  if (!ch?.canPost) return { ok: false, network: false, error: 'Канал не подключён или нет права публикации' };
  const api: TgApi = apiOverride ?? callApi;
  const caption = weekTopCaption(arts, weekKey);
  const button = { inline_keyboard: [[{ text: '🚀 Открыть Mini App', url: miniAppLink() }]] };
  let r: any;
  if (arts.length >= 2) {
    const media = arts.map((a, i) => ({
      type: 'photo',
      media: a.fileId,
      ...(i === 0 ? { caption, parse_mode: 'HTML' } : {}),
    }));
    r = await api('sendMediaGroup', { chat_id: ch.id, media });
  } else {
    r = await api('sendPhoto', {
      chat_id: ch.id,
      photo: arts[0].fileId,
      caption,
      parse_mode: 'HTML',
      reply_markup: button,
    });
  }
  if (!r || r.ok !== true) {
    const error = String(r?.description || 'send failed').slice(0, 300);
    return { ok: false, network: /network error/i.test(error), error };
  }
  const messageId = Number(Array.isArray(r.result) ? r.result[0]?.message_id : r.result?.message_id);
  if (!messageId) return { ok: false, network: true, error: 'Telegram не вернул id сообщения' };
  savePost(ch.id, messageId, 'weektop');
  return { ok: true, messageId, url: postUrl(ch, messageId) };
}

const TERMINAL = new Set(['posted', 'empty', 'uncertain']);

/**
 * Post `slot` once. `terminalIfEmpty` records a quiet week so the scheduler does not
 * ask again; a manual look at the week in progress leaves the slot open.
 */
export async function publishWeekTop(slot: Slot, opts: { terminalIfEmpty: boolean; now?: number }): Promise<WeekTopResult> {
  if (shutdownStarted()) return { ok: false, status: 'busy', weekKey: slot.weekKey, error: 'Сервис останавливается' };
  const now = opts.now ?? nowFn();
  const cfg = weekTopConfig();
  const existing = readRow(slot.weekKey);
  if (existing && TERMINAL.has(existing.status)) {
    return { ok: true, status: 'already', weekKey: slot.weekKey, url: existing.tg_url || '', state: existing.status };
  }
  if (existing?.status === 'publishing') {
    if (now - existing.created_at < PENDING_MS) return { ok: false, status: 'busy', weekKey: slot.weekKey, error: 'Публикация этой недели уже идёт' };
    writeStatus(slot.weekKey, 'uncertain', { error: 'прервано при публикации — проверь канал' });
    note(`week ${slot.weekKey} left uncertain after an interrupted publish`);
    return { ok: false, status: 'uncertain', weekKey: slot.weekKey, error: 'Публикация прервалась. Проверь канал — пост мог уже выйти. Автоповтора нет.' };
  }
  const arts = rankGalleryWeek(slot.start, slot.end, cfg.n);
  if (!arts.length) {
    if (!opts.terminalIfEmpty) return { ok: true, status: 'quiet', weekKey: slot.weekKey, url: '', state: 'quiet' };
    if (!existing) {
      db.prepare(`INSERT INTO gallery_week_tops (week_key, period_start, period_end, n, arts_json, status, tg_url, x_status, error, created_at, posted_at)
        VALUES (?, ?, ?, ?, '[]', 'empty', '', '', '', ?, ?)`).run(slot.weekKey, slot.start, slot.end, cfg.n, now, now);
    } else writeStatus(slot.weekKey, 'empty', { postedAt: now, arts: [] });
    note(`week ${slot.weekKey}: no likes, channel post skipped`);
    return { ok: true, status: 'empty', weekKey: slot.weekKey, url: '', state: 'empty' };
  }
  const ch = getChannel();
  if (!ch?.canPost) return { ok: false, status: 'no-channel', weekKey: slot.weekKey, error: 'Канал не подключён или нет права публикации' };
  const json = JSON.stringify(arts);
  if (!existing) {
    try {
      db.prepare(`INSERT INTO gallery_week_tops (week_key, period_start, period_end, n, arts_json, status, tg_url, x_status, error, created_at)
        VALUES (?, ?, ?, ?, ?, 'publishing', '', '', '', ?)`).run(slot.weekKey, slot.start, slot.end, cfg.n, json, now);
    } catch {
      const row = readRow(slot.weekKey);
      if (row && TERMINAL.has(row.status)) return { ok: true, status: 'already', weekKey: slot.weekKey, url: row.tg_url || '', state: row.status };
      return { ok: false, status: 'busy', weekKey: slot.weekKey, error: 'Публикация этой недели уже идёт' };
    }
  } else {
    db.prepare(`UPDATE gallery_week_tops SET status = 'publishing', arts_json = ?, period_start = ?, period_end = ?, n = ?, error = '', created_at = ? WHERE week_key = ? AND status = 'failed'`)
      .run(json, slot.start, slot.end, cfg.n, now, slot.weekKey);
    const again = readRow(slot.weekKey);
    if (again?.status !== 'publishing') return { ok: false, status: 'busy', weekKey: slot.weekKey, error: 'Публикация этой недели уже идёт' };
  }
  let sent: { ok: true; messageId: number; url: string } | { ok: false; network: boolean; error: string };
  try {
    sent = await postToChannel(arts, slot.weekKey);
  } catch (e) {
    writeStatus(slot.weekKey, 'uncertain', { error: errText(e) });
    logError('weektop', e);
    return { ok: false, status: 'uncertain', weekKey: slot.weekKey, error: 'Неясно, ушёл ли пост. Проверь канал. Автоповтора нет.' };
  }
  if (!sent.ok) {
    const status = sent.network ? 'uncertain' : 'failed';
    writeStatus(slot.weekKey, status, { error: sent.error });
    note(`week ${slot.weekKey} ${status}: ${sent.error}`);
    return status === 'uncertain'
      ? { ok: false, status, weekKey: slot.weekKey, error: 'Сеть оборвалась после отправки. Проверь канал. Автоповтора нет.' }
      : { ok: false, status, weekKey: slot.weekKey, error: sent.error };
  }
  const x = await postX(weekTopXText(arts, slot.weekKey));
  writeStatus(slot.weekKey, 'posted', { url: sent.url, x, error: '', postedAt: now });
  note(`week ${slot.weekKey} posted ${sent.url}`);
  return { ok: true, status: 'posted', weekKey: slot.weekKey, url: sent.url, x };
}

export function manualTarget(now: number, cfg = weekTopConfig()): { slot: Slot; early: boolean; terminalIfEmpty: boolean } {
  const closed = scheduledSlot(now, cfg);
  const st = readRow(closed.weekKey)?.status || '';
  if (!st || st === 'failed' || st === 'publishing') return { slot: closed, early: false, terminalIfEmpty: true };
  return { slot: openSlot(now, cfg), early: true, terminalIfEmpty: false };
}

export async function publishManual(now = nowFn()): Promise<WeekTopResult> {
  const t = manualTarget(now);
  return publishWeekTop(t.slot, { terminalIfEmpty: t.terminalIfEmpty, now });
}

function xWord(x: string): string {
  if (x === 'posted') return 'отправлен';
  if (x === 'failed') return 'не отправился';
  if (x === 'skipped') return 'пропущен, ключи X API не заданы';
  return '—';
}

export function weekTopResultHtml(r: WeekTopResult): string {
  if (r.ok && r.status === 'posted') return `✅ <b>Топ недели</b> ${h(r.weekKey)} опубликован${r.url ? `: ${h(r.url)}` : ''}\nX: ${h(xWord(r.x))}`;
  if (r.ok && r.status === 'empty') return `📭 Неделя ${h(r.weekKey)}: лайков не было. В канал ничего не отправлял, неделя закрыта.`;
  if (r.ok && r.status === 'quiet') return `📭 За это окно лайков нет. Слот не закрыт — воскресный пост ещё может выйти.`;
  if (r.ok && r.status === 'already') {
    if (r.state === 'posted' && r.url) return `✅ Неделя ${h(r.weekKey)} уже опубликована: ${h(r.url)}`;
    if (r.state === 'posted') return `✅ Неделя ${h(r.weekKey)} уже опубликована.`;
    if (r.state === 'empty') return `📭 Неделя ${h(r.weekKey)} уже закрыта без поста: лайков не было.`;
    return `⚠️ Неделя ${h(r.weekKey)} уже уходила в публикацию, ответ не получен. Проверь канал — автоповтора нет, чтобы не было дубля.`;
  }
  if (!r.ok && r.status === 'no-channel') return `⚠️ ${h(r.error)}. Слот не сожжён: отправлю, когда канал будет готов. Привязка: /linkchannel`;
  if (!r.ok && r.status === 'busy') return `⏳ ${h(r.error)}`;
  if (!r.ok && r.status === 'uncertain') return `⚠️ ${h(r.error)}`;
  if (!r.ok) return `❌ Пост не ушёл: ${h(r.error)}. Повторю сам.`;
  return `🏆 Неделя ${h(r.weekKey)}`;
}

export function weekTopPreviewHtml(now = nowFn()): string {
  const cfg = weekTopConfig();
  const target = manualTarget(now, cfg);
  const closed = scheduledSlot(now, cfg);
  const closedRow = readRow(closed.weekKey);
  const showEarlyLive = target.early;
  const slot = showEarlyLive ? target.slot : closed;
  const ranked = rankGalleryWeek(slot.start, slot.end, cfg.n);
  const when = `${WD_RU[cfg.weekday]} ${pad(cfg.hour)}:${pad(cfg.minute)} ${TZ_NAME}`;
  const lines = ranked.map(a => `${a.place}. ${h(a.title || 'без названия')} — ${a.likes}`);
  let head = `🏆 <b>Топ недели</b> · предпросмотр\nСлот: ${h(when)}, топ-${cfg.n}`;
  if (cfg.scheduleFallback) head += `\n⚠️ GALLERY_WEEK_TOP_AT не разобран, взято вс 20:00`;
  if (!cfg.enabled) head += `\nПланировщик выключен (GALLERY_WEEK_TOP=0). Ручной запуск работает.`;
  if (closedRow?.status === 'posted') head += `\nПоследний пост: ${h(closed.weekKey)}${closedRow.tg_url ? ` · ${h(closedRow.tg_url)}` : ''}`;
  else if (closedRow?.status === 'uncertain') head += `\n⚠️ ${h(closed.weekKey)}: публикация прервалась, проверь канал.`;
  if (showEarlyLive) head += `\nСлот ещё не наступил. Это текущая неделя (${h(fmtYekt(slot.start))} — ${h(fmtYekt(slot.end))}).\n/weektop now опубликует её заранее, и пост в слот уже не выйдет.`;
  else head += `\nОкно: ${h(fmtYekt(slot.start))} — ${h(fmtYekt(slot.end))}`;
  const body = lines.length ? lines.join('\n') : 'Пока пусто.';
  return `${head}\n\n${body}\n\nОпубликовать: /weektop now`;
}

export async function ownerWeekTop(text: string, now = nowFn()): Promise<string> {
  const arg = String(text || '').trim().split(/\s+/)[1]?.toLowerCase() || '';
  if (arg === 'now' || arg === 'post') return weekTopResultHtml(await publishManual(now));
  return weekTopPreviewHtml(now);
}

/** What the Mini App shows: the week in progress, or the last posted digest when the new week has no likes yet. */
export function weekTopView(now = nowFn()): WeekTopView {
  const cfg = weekTopConfig();
  const closed = scheduledSlot(now, cfg);
  const open = openSlot(now, cfg);
  const live = open.end > open.start ? rankGalleryWeek(open.start, open.end, cfg.n) : [];
  const toView = (week: string, start: number, end: number, posted: boolean, arts: { id: number; likes: number; place: number }[]): WeekTopView => ({
    week, from: new Date(start).toISOString(), to: new Date(end).toISOString(), tz: TZ_NAME, posted, arts,
  });
  if (live.length) return toView(open.weekKey, open.start, open.end, false, live);
  const row = readRow(closed.weekKey);
  if (row && (row.status === 'posted' || row.status === 'empty')) {
    return toView(closed.weekKey, closed.start, closed.end, row.status === 'posted', parseArts(row.arts_json));
  }
  return toView(closed.weekKey, closed.start, closed.end, false, rankGalleryWeek(closed.start, closed.end, cfg.n));
}

/** One scheduler step. Returns how long to wait before the next one. Never throws. */
export async function weekTopTick(now = nowFn()): Promise<number> {
  if (shutdownStarted()) return 60_000;
  const cfg = weekTopConfig();
  if (!cfg.enabled) return Math.max(60_000, nextSlotAt(now, cfg) - now);
  try {
    const closed = scheduledSlot(now, cfg);
    const row = readRow(closed.weekKey);
    const st = row?.status || '';
    const fresh = st === 'publishing' && !!row && now - row.created_at < PENDING_MS;
    if (!st || st === 'failed' || (st === 'publishing' && !fresh)) {
      const r = await publishWeekTop(closed, { terminalIfEmpty: true, now });
      if (!r.ok && r.status === 'busy') return 30_000;
      if (!r.ok && (r.status === 'failed' || r.status === 'no-channel')) return 5 * 60_000;
    }
  } catch (e) {
    logError('weektop', e);
    return 5 * 60_000;
  }
  return Math.max(30_000, nextSlotAt(now, cfg) - now);
}

let timer: ReturnType<typeof setTimeout> | null = null;
let generation = 0;
export const weekTopSchedulerRunning = () => timer != null;

export function stopWeekTopScheduler() {
  generation++;
  if (timer) clearTimeout(timer);
  timer = null;
}

/** Weekly digest. A missed slot is taken on the next tick, then the clock waits until the next week. */
export function startWeekTopScheduler(bootDelayMs = 8_000) {
  if (timer || shutdownStarted()) return;
  const cfg = weekTopConfig();
  if (!cfg.enabled) {
    note('scheduler off (GALLERY_WEEK_TOP=0)');
    return;
  }
  const gen = ++generation;
  note(`${WD_NAME[cfg.weekday]} ${pad(cfg.hour)}:${pad(cfg.minute)} ${TZ_NAME}, top ${cfg.n}, x ${xConfig() ? 'on' : 'off'}`);
  const arm = (delay: number) => {
    const t = setTimeout(() => {
      let wait = 5 * 60_000;
      weekTopTick().then(w => { wait = w; }, () => {}).finally(() => {
        if (gen !== generation || timer !== t) return;
        arm(Math.max(1_000, wait));
      });
    }, delay);
    t.unref?.();
    timer = t;
  };
  arm(bootDelayMs);
}

onShutdown(stopWeekTopScheduler, 'weektop');

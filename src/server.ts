import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { importChannelArts, storedChannelCandidates } from './gallery-channel-import.ts';
import { recordRequest, cacheGet, cachePut, cacheInvalidate } from './perf.ts';
import { open as openFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { json, readBody, sendFile, sendBytes } from './http-util.ts';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as store from './db.ts';
import { tgMode, verifyInitData, handleUpdate, setupTelegram, preparePollShare, notifyOwnerIdea, notifyOwnerOrder, resolveIdea, resolveOrder, tg, warnMissingBotToken, deliverClose } from './telegram.ts';
import { weekStats, isSubscribed, subscribe, unsubscribe, subscriberCount, addIdea, getIdea, listIdeas, setIdeaHidden } from './features.ts';
import { getInviteUrl, crosspostChannelId } from './discord-logic.ts';
import { getChannel, publishVotePost, publishPinPost, publishNativePoll, scheduleChannelRefresh, startChannelScheduler, runScheduleNow, logChannelStatus } from './channel.ts';
import * as sched from './schedule.ts';
import { publishPlainArt, publishStoredArtToX, isPublishAuth, MAX_BYTES } from './publish.ts';
import { startDiscord, discordAdmin, discordEnabled, discordPrivilegedIntents } from './discord.ts';
import { previewWeeklyPoll, runWeeklyPoll, startWeeklyPollScheduler, manualTgCounts, normTheme, pinCurrentDiscordPoll } from './weekly-poll.ts';
import { topIdeas } from './discord-community.ts';
import { onShutdown, runShutdownHooks } from './shutdown.ts';
import { isTelegramOwner, secretEquals } from './auth.ts';
import { xReady, xAuthMode, oauth2StartUrl, oauth2Callback, oauth2Disconnect } from './xauth.ts';
import { xArtAutopostEnabled } from './xpost.ts';
import { vkConnectHtml, vkCallbackHtml, vkDisconnect, vkExchange, vkReady, vkStart, vkStatus } from './vkauth.ts';
import { pauseVkBackfill, previewVkBackfill, startVkBackfill, startVkBackfillScheduler } from './vk-backfill.ts';
import { directVkStatus, publishDirectVk } from './vk-direct.ts';
import { isBlockedTelegram } from './moderation.ts';
import { clientIp, errText, fetchPublicHttps, logError, readEnvInt, readLimited as readLimitedOrThrow } from './net.ts';
import { checkHttp } from './ratelimit.ts';
import { readLimited } from './limit-body.ts';
import { addToInbox, approveInbox, cancelInbox, inboxImage, listInbox, rejectInbox, scheduleInbox, startArtScheduler } from './artqueue.ts';
import { publishStats, setArtXUrl } from './artmeta.ts';
import * as backups from './backup.ts';
import { artBackupStatus, autoEnabled as artBackupAuto, runArtBackup } from './art-backup.ts';
import { archiveMissing } from './art-archive.ts';
import { metrics, noteTelegramActivity, reportError, setFatalDrain, startMonitor } from './monitor.ts';
import { desktopMonitor } from './desktop-monitor.ts';
import { handleGallery, parsePublishMeta, normalizeTags, normalizeXUrl, normalizeAuthorKey, startArtOfDayScheduler, listLikedByUser } from './gallery.ts';
import { startWeekTopScheduler } from './weektop.ts';
import { startDigestScheduler } from './owner-digest.ts';
import { startCommunity, syncSanctionToChats } from './community-chats.ts';
import { startExtras } from './community-extras.ts';
import { statsOverview, startStatsSnapshots } from './owner-stats.ts';
import { getProfile, weeklyTop, allTimeTop, createLinkCode, setXpOptOut, setProfileTheme, XP_RULES } from './community.ts';
import * as votes from './votes.ts';
import { portfolioPage, isPublicArt, adminList as portfolioAdminList, setInPortfolio, portfolioLinks } from './portfolio.ts';
import { verifyTelegramLogin, readSession, signSession, sessionCookie, getAbout, setAbout, isSiteHost, botUsername, crossLinks, siteUrl, DOSSIER } from './site.ts';
import { handleAdminMod } from './admin-mod.ts';
import { siteCabinet, setSiteFavorite } from './site-cabinet.ts';
import { renderSitePage, routeOf, robotsTxt, sitemapXml, type Lang } from './site-seo.ts';
import { sendSiteImage, thumbWidth } from './site-images.ts';
import { latestNews, adminNews, setNewsHidden } from './site-news.ts';
import { handleCrops } from './crops.ts';
import { adminSeason, publicSeason, setMode } from './season-theme.ts';
import { applySecurityHeaders, parseRequestUrl, logEnvAudit } from './ops.ts';
import { createOrder, listMyOrders, listOrders, ordersAccepting, ordersIntakeStatus, setOrdersAccepting, ORDERS_CLOSED_TEXT, toAdmin, toPublic, type OrderAction } from './orders.ts';

const PORT = Number(process.env.PORT || 8080);
const PUBLIC_URL = (process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '')).replace(/\/$/, '');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const LAPTOP_KEY = process.env.LAPTOP_KEY || '';
const WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET || '';

/** Site routes (on SITE_URL's host at the root, elsewhere under /portfolio). The page picks the view from the path. */
const SITE_PAGES = new Set(['/', '/gallery', '/about', '/cabinet']);
/** The website page with its server-rendered <head> (SEO / link previews) and versioned assets. */
async function sendSitePage(req: IncomingMessage, res: ServerResponse, path: string, url: URL) {
  const lang: Lang = url.searchParams.get('lang') === 'en' ? 'en' : 'ru';
  const route = routeOf(path);
  const art = route === 'gallery' ? Number(url.searchParams.get('art')) || undefined : undefined;
  try {
    const html = await renderSitePage({ route, lang, artId: art, host: String(req.headers.host || '') });
    return sendBytes(req, res, Buffer.from(html), 'text/html; charset=utf-8', 'no-cache');
  } catch (e) { logError('site', e); return sendFile(res, 'portfolio.html', { req }); }
}
const isAdmin = (req: IncomingMessage) => secretEquals((req.headers.authorization || '').replace(/^Bearer\s+/i, ''), ADMIN_TOKEN);
function telegramUser(req: IncomingMessage) {
  return verifyInitData(String(req.headers['x-telegram-init-data'] || ''));
}
function flushCloses() {
  try { for (const e of votes.sweep()) deliverClose(e); } catch (e: any) { console.error('[votes] sweep', e?.message); }
}
function actor(req: IncomingMessage) {
  const user = telegramUser(req);
  if (user) votes.noteAccount(`tg:${user.id}`);
  return { userKey: user ? `tg:${user.id}` : undefined, name: user?.name || '', reveal: canAccessOwnerData(req) };
}
/** Owner via verified Mini App initData, or dashboard admin via ADMIN_TOKEN. */
function canAccessOwnerData(req: IncomingMessage) {
  if (isAdmin(req)) return true;
  const user = telegramUser(req);
  return !!(user && isTelegramOwner(user.id));
}

const textField = (fd: FormData, key: string) => { const v = fd.get(key); return typeof v === 'string' ? v : undefined; };

type PublishImage = { bytes: Uint8Array; tags: string[]; xUrl: string; authorKey?: string; x?: boolean; caption?: string };
/** "1/true/yes/on" → true, "0/false/no/off" → false, anything else → undefined. */
const flagParam = (v: unknown): boolean | undefined => v === true || v === false ? v : /^(1|true|yes|on)$/i.test(String(v ?? '')) ? true : /^(0|false|no|off)$/i.test(String(v ?? '')) ? false : undefined;
/** Image from multipart (field "image"), JSON {url} or JSON {image: base64}. Optional gallery meta: tags, x_url, author. */
async function readPublishImage(req: IncomingMessage): Promise<PublishImage | { status: number; error: string }> {
  const ct = String(req.headers['content-type'] || '');
  const declared = Number(req.headers['content-length'] || 0);
  const cap = MAX_BYTES + 1024 * 1024;
  if (Number.isFinite(declared) && declared > cap) return { status: 413, error: 'Файл слишком большой' };
  let bytes: Uint8Array | undefined;
  let meta: any = {};
  if (ct.startsWith('multipart/form-data')) {
    const raw = await readLimited(req, cap);
    if ('status' in raw) return raw;
    const fd = await new Request('http://x/', { method: 'POST', headers: { 'content-type': ct }, body: new Uint8Array(raw.buf) }).formData();
    const f = fd.get('image');
    if (!(f instanceof Blob)) return { status: 400, error: 'Нужно поле image (файл)' };
    bytes = new Uint8Array(await f.arrayBuffer());
    if (bytes.length > MAX_BYTES) return { status: 413, error: 'Файл больше 10 МБ' };
    meta = { tags: textField(fd, 'tags'), x_url: textField(fd, 'x_url') ?? textField(fd, 'xUrl'), author: textField(fd, 'author') ?? textField(fd, 'authorKey'), x: textField(fd, 'x'), caption: textField(fd, 'caption') };
  } else {
    const raw = await readLimited(req, 16 * 1024 * 1024);
    if ('status' in raw) return raw;
    let body: any = {};
    if (raw.buf.length) {
      try { body = JSON.parse(raw.buf.toString('utf8')); }
      catch { return { status: 400, error: 'bad request' }; }
    }
    meta = body;
    if (body.image) {
      bytes = new Uint8Array(Buffer.from(String(body.image).replace(/^data:image\/[\w+.-]+;base64,/, ''), 'base64'));
      if (bytes.length > MAX_BYTES) return { status: 413, error: 'Файл больше 10 МБ' };
    } else if (body.url) {
      let u: URL; try { u = new URL(String(body.url)); } catch { return { status: 400, error: 'Некорректный url' }; }
      const got = await fetchPublicHttps(u, MAX_BYTES);
      if (!got.ok) return { status: got.status, error: got.error };
      bytes = got.bytes;
    }
  }
  if (!bytes) return { status: 400, error: 'Передай multipart-поле image, либо JSON {url} / {image: base64}' };
  const parsed = parsePublishMeta(meta);
  if (!parsed.ok) return { status: 400, error: parsed.error };
  const x = flagParam(meta.x);
  const caption = meta.caption == null ? undefined : String(meta.caption);
  return { bytes, tags: parsed.tags, xUrl: parsed.xUrl, authorKey: parsed.authorKey, ...(x !== undefined ? { x } : {}), ...(caption !== undefined ? { caption } : {}) };
}

let draining = false;
let inflight = 0;
export function isDraining() { return draining; }
const MAX_INBOX_FILES = 8;
function imageFromBase64(raw: unknown): Uint8Array | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const bytes = new Uint8Array(Buffer.from(s.replace(/^data:image\/[\w+.-]+;base64,/, ''), 'base64'));
  return bytes.length ? bytes : null;
}
/** One or more images for the approval inbox: multipart field "image" (repeatable) or JSON {image|images, note}. */
async function readInboxUploads(req: IncomingMessage): Promise<{ files: { bytes: Uint8Array; filename: string }[]; note: string } | { status: number; error: string }> {
  const ct = String(req.headers['content-type'] || '');
  const limit = MAX_INBOX_FILES * (MAX_BYTES + 256 * 1024);
  const raw = await readLimited(req, limit);
  if ('status' in raw) return raw;
  if (ct.startsWith('multipart/form-data')) {
    const fd = await new Request('http://x/', { method: 'POST', headers: { 'content-type': ct }, body: new Uint8Array(raw.buf) }).formData();
    const files: { bytes: Uint8Array; filename: string }[] = [];
    for (const part of fd.getAll('image')) {
      if (!(part instanceof Blob)) continue;
      files.push({ bytes: new Uint8Array(await part.arrayBuffer()), filename: part instanceof File ? part.name : '' });
      if (files.length > MAX_INBOX_FILES) return { status: 400, error: `Не больше ${MAX_INBOX_FILES} файлов за раз` };
    }
    const notePart = fd.get('note');
    return { files, note: typeof notePart === 'string' ? notePart : '' };
  }
  let body: any = {};
  if (raw.buf.length) {
    try { body = JSON.parse(raw.buf.toString('utf8')); }
    catch { return { status: 400, error: 'bad request' }; }
  }
  const raws = body.images != null ? (Array.isArray(body.images) ? body.images : null) : body.image != null ? [body.image] : [];
  if (!raws) return { status: 400, error: 'images должен быть массивом' };
  if (raws.length > MAX_INBOX_FILES) return { status: 400, error: `Не больше ${MAX_INBOX_FILES} файлов за раз` };
  const files = raws.map((raw: unknown, i: number) => ({ bytes: imageFromBase64(raw) || new Uint8Array(), filename: `image-${i + 1}` })).filter((f: { bytes: Uint8Array }) => f.bytes.length);
  return { files, note: String(body.note || '') };
}

/**
 * Stream a backup file. The file is opened before any header is written, so a missing or
 * unreadable file is a JSON 404/500. A read error after the headers destroys the response.
 * pipeline() closes the file handle when the client hangs up. Never throws.
 */
async function sendBackupFile(res: ServerResponse, info: { name: string; path: string }) {
  let fh: Awaited<ReturnType<typeof openFile>>;
  try { fh = await openFile(info.path, 'r'); }
  catch (e: any) {
    if (e?.code === 'ENOENT') return json(res, 404, { error: 'Бэкап не найден' });
    logError('backup', `download ${info.name}: ${errText(e)}`);
    return json(res, 500, { error: 'Не удалось прочитать бэкап' });
  }
  try {
    const st = await fh.stat();
    res.writeHead(200, {
      'content-type': 'application/vnd.sqlite3',
      'content-length': st.size,
      'content-disposition': `attachment; filename="${info.name}"`,
      'cache-control': 'no-store',
    });
    await pipeline(fh.createReadStream({ autoClose: true }), res);
  } catch (e) {
    if (!res.headersSent) json(res, 500, { error: 'Не удалось прочитать бэкап' });
    else res.destroy();
    if ((e as any)?.code !== 'ERR_STREAM_PREMATURE_CLOSE') logError('backup', `download ${info.name}: ${errText(e)}`);
  } finally {
    await fh.close().catch(() => {});
  }
}

const BOOTED_AT = Date.now();
/** Public, harmless numbers for uptime monitors: process uptime and the short commit (database state stays on /healthz). */
function healthExtras() {
  return {
    uptimeSec: Math.round((Date.now() - BOOTED_AT) / 1000),
    commit: String(process.env.RAILWAY_GIT_COMMIT_SHA || process.env.DEPLOY_REV || '').slice(0, 7) || null,
  };
}
/** One log line for a 5xx or a slow request (path only, no query string, no ids of people). */
const SLOW_LOG_MS = readEnvInt('SLOW_REQUEST_LOG_MS', 3000, 200, 120_000);
function logRequestOutlier(m: string, p: string, ms: number, status: number) {
  if (status >= 500) console.warn(`[http] ${status} ${m} ${p.slice(0, 80)} ${Math.round(ms)} ms`);
  else if (ms >= SLOW_LOG_MS) console.warn(`[http] slow ${m} ${p.slice(0, 80)} ${Math.round(ms)} ms (${status})`);
}

export const server = createServer(async (req, res) => {
  applySecurityHeaders(req, res);
  const url = parseRequestUrl(req.url);
  if (!url) return json(res, 400, { error: 'bad request' });
  const p = url.pathname; const m = req.method || 'GET';
  const t0 = performance.now();
  res.once('finish', () => {
    const ms = performance.now() - t0;
    recordRequest(m, p, ms, res.statusCode);
    logRequestOutlier(m, p, ms, res.statusCode);
  });
  if (draining) {
    const headers = { connection: 'close' };
    if (m === 'GET' && p === '/healthz') return json(res, 503, { ok: false, status: 'not-ready' }, headers);
    return json(res, 503, { error: 'shutting down' }, headers);
  }
  // Counted for the whole handler run (including awaited Bot API / Discord calls), not until
  // the socket closes: a client that hangs up early must not let the drain stop mid-work.
  inflight++;
  try {
    if ((m === 'GET' || m === 'HEAD') && p === '/healthz') {
      const ok = store.dbHealthy();
      return json(res, ok ? 200 : 503, ok ? { ok: true } : { ok: false, status: 'db' });
    }
    if ((m === 'GET' || m === 'HEAD') && p === '/api/health') return json(res, 200, { ok: true, telegram: tgMode, discord: !!process.env.DISCORD_BOT_TOKEN, x: xReady(), vk: vkReady(), time: new Date().toISOString(), ...healthExtras() });
    if ((m === 'GET' || m === 'HEAD') && p === '/vk/connect') {
      return sendBytes(req, res, Buffer.from(vkConnectHtml()), 'text/html; charset=utf-8', 'no-store');
    }
    if ((m === 'GET' || m === 'HEAD') && p === '/vk/callback') {
      const err = String(url.searchParams.get('error') || '');
      const code = String(url.searchParams.get('code') || '');
      const deviceId = String(url.searchParams.get('device_id') || '');
      const state = String(url.searchParams.get('state') || '');
      let payload: any = null;
      const rawPayload = url.searchParams.get('payload');
      if (rawPayload) { try { payload = JSON.parse(rawPayload); } catch { payload = null; } }
      const c = code || String(payload?.code || '');
      const d = deviceId || String(payload?.device_id || '');
      const s = state || String(payload?.state || '');
      if (err) {
        const html = vkCallbackHtml(false, `VK не подключён: ${String(url.searchParams.get('error_description') || err).slice(0, 180)}`);
        return sendBytes(req, res, Buffer.from(html), 'text/html; charset=utf-8', 'no-store');
      }
      if (!c) {
        const html = vkCallbackHtml(true, 'VK callback готов. Открой /vk/connect и войди через VK ID.', 'VK callback');
        return sendBytes(req, res, Buffer.from(html), 'text/html; charset=utf-8', 'no-store');
      }
      const r = await vkExchange(c, d, s);
      const html = vkCallbackHtml(r.ok, r.ok ? 'VK подключён. Можно закрыть вкладку.' : `VK не подключён: ${r.error}`);
      return sendBytes(req, res, Buffer.from(html), 'text/html; charset=utf-8', 'no-store');
    }
    if (m === 'GET' && p === '/x/oauth2/callback') {
      const r = await oauth2Callback(String(url.searchParams.get('code') || ''), String(url.searchParams.get('state') || ''));
      res.writeHead(r.ok ? 200 : 400, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(r.ok ? 'X подключён ✅ Можно закрыть вкладку.' : `X не подключён: ${r.error}`);
    }
    if (m === 'GET' && p === '/api/season') return json(res, 200, publicSeason(), { 'cache-control': 'public, max-age=300' });
    if (m === 'GET' && p === '/api/links') return json(res, 200, { x: 'https://x.com/Quanty_101_ion', discord: (process.env.DISCORD_INVITE || '').trim(), site: siteUrl() });
    // Gallery image/thumb have their own limiter (gallery.ts): a feed of 20 thumbnails would trip the generic burst.
    if (p.startsWith('/api/') && !/^\/api\/(gallery|portfolio)\/\d+\/(image|thumb)$/.test(p)) {
      const user = telegramUser(req);
      const decision = checkHttp(clientIp(req.headers, req.socket.remoteAddress), user ? `tg:${user.id}` : null);
      if (!decision.ok) return json(res, 429, { error: 'Слишком часто. Подожди немного.' }, { 'retry-after': String(decision.retryAfterSec) });
    }
    // SITE_URL on its own domain (e.g. quantyfamily.com): "/", "/gallery" and "/about" are the public site there.
    if ((m === 'GET' || m === 'HEAD') && SITE_PAGES.has(p) && isSiteHost(req.headers.host)) return sendSitePage(req, res, p, url);
    if (m === 'GET' && p === '/robots.txt' && isSiteHost(req.headers.host)) return sendBytes(req, res, Buffer.from(robotsTxt(req.headers.host)), 'text/plain; charset=utf-8', 'public, max-age=3600');
    if (m === 'GET' && (p === '/sitemap.xml' || p === '/portfolio/sitemap.xml')) return sendBytes(req, res, Buffer.from(sitemapXml(req.headers.host)), 'application/xml; charset=utf-8', 'public, max-age=3600');
    if (m === 'GET' && (p === '/' || p === '/dashboard')) return sendFile(res, 'index.html');
    if (m === 'GET' && p === '/app') return sendFile(res, 'app.html');
    if ((m === 'GET' || m === 'HEAD') && (p === '/portfolio' || p === '/portfolio/' || (p.startsWith('/portfolio/') && SITE_PAGES.has(p.slice(10))))) return sendSitePage(req, res, p, url);
    if (m === 'GET' && p === '/favicon.ico') return sendFile(res, 'favicon.ico');
    if ((m === 'GET' || m === 'HEAD') && /^\/static\/[\w.-]+$/.test(p)) return sendFile(res, p.slice(8), { req, immutable: url.searchParams.has('v') });

    if (m === 'POST' && p === '/tg/webhook') {
      if (!secretEquals(String(req.headers['x-telegram-bot-api-secret-token'] || ''), WEBHOOK_SECRET)) return json(res, 401, { error: 'bad secret' });
      noteTelegramActivity();
      const update = await readBody(req);
      const reply = await handleUpdate(update, PUBLIC_URL).catch(e => {
        logError('tg', e);
        reportError('telegram', `update: ${errText(e)}`).catch(() => {});
        return null;
      });
      return json(res, 200, reply || { ok: true });
    }

    if (m === 'POST' && p === '/api/publish-art') {
      if (!isPublishAuth(req.headers.authorization)) return json(res, 401, { error: 'unauthorized' });
      if (tgMode !== 'full') return json(res, 503, { error: 'Нужен TELEGRAM_BOT_TOKEN' });
      const got = await readPublishImage(req);
      if ('error' in got) return json(res, got.status, { error: got.error });
      let { tags, xUrl, authorKey } = got;
      if (!tags.length && url.searchParams.get('tags')) {
        const t = normalizeTags(url.searchParams.get('tags'));
        if (!t.ok) return json(res, 400, { error: t.error });
        tags = t.tags;
      }
      if (!xUrl && url.searchParams.get('x_url')) {
        const x = normalizeXUrl(url.searchParams.get('x_url'));
        if (!x.ok) return json(res, 400, { error: x.error });
        xUrl = x.xUrl;
      }
      if (!authorKey && url.searchParams.get('author')) {
        authorKey = normalizeAuthorKey(url.searchParams.get('author'));
        if (!authorKey) return json(res, 400, { error: 'Некорректный author' });
      }
      // author decides who gets like_received XP: only ADMIN_TOKEN may set it, PUBLISH_KEY may not.
      if (authorKey && !isAdmin(req)) return json(res, 403, { error: 'author можно задать только с ADMIN_TOKEN' });
      const xFlag = got.x ?? flagParam(url.searchParams.get('x'));
      const caption = got.caption ?? (url.searchParams.has('caption') ? String(url.searchParams.get('caption')) : undefined);
      if (caption !== undefined && caption.trim().length > 280) return json(res, 400, { error: 'caption: до 280 символов (лимит X)' });
      const r = await publishPlainArt(got.bytes, { force: url.searchParams.get('force') === '1', notify: url.searchParams.get('notify') === '1', tags, xUrl, authorKey,
        ...(xFlag !== undefined ? { x: xFlag } : {}), ...(caption !== undefined ? { caption } : {}) });
      return r.ok ? json(res, 200, r) : json(res, r.status, { error: r.error });
    }
    const xm = /^\/api\/publish-art\/(\d+)\/x-url$/.exec(p);
    if (m === 'POST' && xm) {
      if (!isPublishAuth(req.headers.authorization) && !canAccessOwnerData(req)) return json(res, 401, { error: 'unauthorized' });
      const body = await readBody(req);
      if (body.url == null && body.x_url == null) return json(res, 400, { error: 'Передай url' });
      const r = setArtXUrl(Number(xm[1]), body.url ?? body.x_url);
      return r.ok ? json(res, 200, r) : json(res, r.status, { error: r.error });
    }

    // initData is verified inside gallery, and only on routes that need the user (not on image/thumb).
    let galleryBody: unknown;
    if ((m === 'POST' || m === 'PUT') && /^\/api\/gallery\/\d+\/(reactions|comments|tags)$/.test(p)) {
      try {
        galleryBody = await readBody(req, 8 * 1024);
      } catch (e: any) {
        const status = e?.statusCode === 413 ? 413 : 400;
        return json(res, status, { error: status === 413 ? 'Слишком большой запрос' : 'Некорректный JSON' });
      }
      if (galleryBody == null || typeof galleryBody !== 'object' || Array.isArray(galleryBody)) {
        return json(res, 400, { error: 'Некорректный JSON' });
      }
    }
    // Anonymous public gallery lists are cached for PUBLIC_CACHE_SECONDS (15 s); any write to /api/gallery clears them.
    const initData = String(req.headers['x-telegram-init-data'] || '');
    const cacheable = m === 'GET' && !initData && /^\/api\/gallery(\/(tags|week-top))?$/.test(p) && !isAdmin(req);
    if (m !== 'GET' && /^\/api\/(gallery|admin|publish)/.test(p)) cacheInvalidate('/api/gallery');
    if (cacheable) {
      const hit = cacheGet(p + url.search);
      if (hit) return json(res, hit.status, hit.body, { ...(hit.headers || {}), 'x-cache': 'hit' });
    }
    const gal = await handleGallery(m, url, { initData, admin: isAdmin(req), client: clientIp(req.headers, req.socket.remoteAddress), body: galleryBody });
    if (gal) {
      if (gal.file) { res.writeHead(gal.status, { ...gal.file.headers, ...gal.headers }); res.end(gal.file.bytes); return; }
      if (cacheable && gal.status === 200) cachePut(p + url.search, { status: 200, body: gal.body, headers: gal.headers });
      return json(res, gal.status, gal.body, gal.headers);
    }

    // Public portfolio: only arts the owner approved for it, never hidden or adult-tagged (src/portfolio.ts).
    if (m === 'GET' && p === '/api/portfolio') return json(res, 200, portfolioPage(Number(url.searchParams.get('page') || 1), process.env, String(url.searchParams.get('tag') || ''), String(url.searchParams.get('season') || ''), String(url.searchParams.get('q') || '')), { 'cache-control': 'public, max-age=60' });
    // Website: links, About, Telegram Login session; admin (owner id only) edits the portfolio and About.
    if (p === '/api/site' || p.startsWith('/api/site/')) {
      const me = readSession(req.headers.cookie);
      if (m === 'GET' && p === '/api/site') return json(res, 200, { links: { ...portfolioLinks(), ...crossLinks() }, about: getAbout(), dossier: DOSSIER, me, bot: botUsername(), login: !!process.env.TELEGRAM_BOT_TOKEN });
      if (m !== 'POST' && m !== 'GET') return json(res, 405, { error: 'method not allowed' });
      if (m === 'POST' && req.headers['x-site-csrf'] !== '1') return json(res, 403, { error: 'csrf' });
      if (m === 'POST' && p === '/api/site/login') {
        const u = verifyTelegramLogin(await readBody(req, 4 * 1024).catch(() => ({})));
        if (!u) return json(res, 401, { error: 'Вход не подтверждён / Login not verified' });
        const days = Math.min(30, Math.max(1, Number(process.env.SITE_SESSION_DAYS) || 7));
        return json(res, 200, { me: { id: u.id, name: u.name, admin: isTelegramOwner(u.id) } }, { 'set-cookie': sessionCookie(signSession(u), days * 86_400) });
      }
      if (m === 'POST' && p === '/api/site/logout') return json(res, 200, { ok: true }, { 'set-cookie': sessionCookie('', 0) });
      // Latest posts of the linked Telegram channel (src/site-news.ts), public.
      if (m === 'GET' && p === '/api/site/news') return json(res, 200, { items: latestNews(Number(url.searchParams.get('limit')) || undefined) }, { 'cache-control': 'public, max-age=60' });
      // Personal cabinet (any logged-in Telegram user): level/XP from the bot, favorite arts shared with the Mini App.
      if (m === 'GET' && p === '/api/site/me') return me ? json(res, 200, { me, ...siteCabinet(me) }) : json(res, 401, { error: 'login' });
      if (m === 'POST' && p === '/api/site/favorite') {
        if (!me) return json(res, 401, { error: 'login' });
        if (isBlockedTelegram(me.id)) return json(res, 403, { error: 'forbidden' });
        const body = await readBody(req, 1024).catch(() => ({}));
        const r = setSiteFavorite(me.id, body?.id, body?.on);
        return r.ok ? json(res, 200, r) : json(res, r.status, { error: r.error });
      }
      if (p.startsWith('/api/site/admin/')) {
        if (!me?.admin) return json(res, 403, { error: 'forbidden' });
        if (m === 'GET' && p === '/api/site/admin/arts') return json(res, 200, portfolioAdminList());
        if (m === 'POST' && p === '/api/site/admin/portfolio') {
          const body = await readBody(req, 8 * 1024).catch(() => ({}));
          if (typeof body?.on !== 'boolean') return json(res, 400, { error: 'on: true|false' });
          const r = setInPortfolio(Array.isArray(body?.ids) ? body.ids : [body?.id], body.on);
          return r.ok ? json(res, 200, r) : json(res, r.status, { error: r.error });
        }
        if (m === 'GET' && p === '/api/site/admin/news') return json(res, 200, { items: adminNews() });
        if (m === 'POST' && p === '/api/site/admin/news') {
          const body = await readBody(req, 1024).catch(() => ({}));
          const r = setNewsHidden(body?.id, body?.hidden);
          return r.ok ? json(res, 200, r) : json(res, r.status, { error: r.error });
        }
        if (m === 'POST' && p === '/api/site/admin/about') {
          const r = setAbout(await readBody(req, 24 * 1024).catch(() => ({})));
          return r.ok ? json(res, 200, r) : json(res, 400, { error: r.error });
        }
      }
      return json(res, 404, { error: 'not found' });
    }
    const pfImg = /^\/api\/portfolio\/(\d+)\/(image|thumb)$/.exec(p);
    if (m === 'GET' && pfImg) {
      if (!isPublicArt(Number(pfImg[1]))) return json(res, 404, { error: 'not found' });
      // WebP for browsers that accept it, in-memory cache, ETag/304 (src/site-images.ts).
      const r = await sendSiteImage(req, res, Number(pfImg[1]), pfImg[2] as 'image' | 'thumb', async () => {
        const gal = await handleGallery('GET', new URL(`/api/gallery/${pfImg[1]}/${pfImg[2]}`, 'http://x'), { client: clientIp(req.headers, req.socket.remoteAddress) });
        return gal?.file ? { status: 200, bytes: gal.file.bytes, type: gal.file.headers['content-type'] } : { status: gal?.status || 404, body: gal?.body, headers: gal?.headers };
      }, thumbWidth(url.searchParams.get('w')));
      if (!r.ok) return json(res, r.status || 404, r.body || { error: 'not found' }, r.headers);
      return;
    }
    if (m === 'GET' && p === '/api/me') {
      const user = telegramUser(req);
      if (user) votes.noteAccount(`tg:${user.id}`);
      return json(res, 200, { owner: !!(user && isTelegramOwner(user.id)), user: user ? { id: user.id, name: user.name } : null });
    }
    if (m === 'GET' && p === '/api/poll') {
      const user = telegramUser(req);
      if (user) votes.noteAccount(`tg:${user.id}`);
      return json(res, 200, { ...store.pollResults(), myVote: user ? store.myVote(`tg:${user.id}`) : null, isOwner: !!(user && isTelegramOwner(user.id)) });
    }
    if (m === 'POST' && p === '/api/vote') {
      const user = telegramUser(req);
      if (!user) return json(res, 401, { error: 'Голосовать можно только из Telegram Mini App' });
      if (isBlockedTelegram(user.id)) return json(res, 403, { error: 'Голосование недоступно' });
      const body = await readBody(req);
      const optionId = Number(body.optionId);
      if (!Number.isInteger(optionId) || optionId <= 0 || !store.castVote(`tg:${user.id}`, optionId, user.name)) return json(res, 404, { error: 'Вариант не найден' });
      scheduleChannelRefresh();
      return json(res, 200, { ...store.pollResults(), myVote: optionId, isOwner: isTelegramOwner(user.id) });
    }
    if (m === 'GET' && p === '/api/stats') return json(res, 200, weekStats());
    if (m === 'GET' && p === '/api/polls') return json(res, 200, { polls: votes.listPolls(actor(req)) });
    let vm = /^\/api\/polls\/(\d+)$/.exec(p);
    if (m === 'GET' && vm) {
      const poll = votes.pollView(Number(vm[1]), actor(req));
      return poll ? json(res, 200, poll) : json(res, 404, { error: 'Опрос не найден' });
    }
    vm = /^\/api\/polls\/(\d+)\/vote$/.exec(p);
    if (m === 'POST' && vm) {
      const a = actor(req);
      if (!a.userKey) return json(res, 401, { error: 'Голосовать можно только из Telegram Mini App' });
      const body = await readBody(req);
      const ids = Array.isArray(body.optionIds) ? body.optionIds : [body.optionId];
      const r = votes.castPollVote(Number(vm[1]), a.userKey, a.name, ids.map(Number));
      if (!r.ok) return json(res, r.status, { error: r.error });
      return json(res, 200, votes.pollView(Number(vm[1]), a));
    }
    vm = /^\/api\/polls\/(\d+)\/options$/.exec(p);
    if (m === 'POST' && vm) {
      const a = actor(req);
      if (!a.userKey) return json(res, 401, { error: 'Только из Telegram Mini App' });
      const { title } = await readBody(req);
      const r = votes.addPollOption(Number(vm[1]), a.userKey, a.name, String(title || ''));
      if (!r.ok) return json(res, r.status, { error: r.error });
      return json(res, 200, votes.pollView(Number(vm[1]), a));
    }
    // Best art ideas for the weekly poll routine: 👍 in Discord #идеи-артов + Mini App idea likes. PUBLISH_KEY or ADMIN_TOKEN.
    if (m === 'GET' && p === '/api/ideas/top') {
      if (!isPublishAuth(req.headers.authorization)) return json(res, 401, { error: 'unauthorized' });
      const num = (k: string) => { const v = url.searchParams.get(k); return v == null || v === '' ? undefined : Number(v); };
      return json(res, 200, { ideas: topIdeas({ limit: num('limit'), days: num('days') }) });
    }
    if (m === 'GET' && p === '/api/ideas') return json(res, 200, { ideas: votes.listPublicIdeas(actor(req)) });
    let iv = /^\/api\/ideas\/(\d+)\/vote$/.exec(p);
    if (m === 'POST' && iv) {
      const a = actor(req);
      if (!a.userKey) return json(res, 401, { error: 'Только из Telegram Mini App' });
      const r = votes.voteIdea(Number(iv[1]), a.userKey, a.name);
      if (!r.ok) return json(res, r.status, { error: r.error });
      return json(res, 200, r);
    }
    if (m === 'GET' && p === '/api/contests') return json(res, 200, { contests: votes.listContests(actor(req)) });
    let cv = /^\/api\/contests\/(\d+)$/.exec(p);
    if (m === 'GET' && cv) {
      const c = votes.contestView(Number(cv[1]), actor(req));
      return c ? json(res, 200, c) : json(res, 404, { error: 'Конкурс не найден' });
    }
    cv = /^\/api\/contests\/(\d+)\/entries$/.exec(p);
    if (m === 'POST' && cv) {
      const a = actor(req);
      if (!a.userKey) return json(res, 401, { error: 'Только из Telegram Mini App' });
      const body = await readBody(req);
      const r = votes.submitEntry(Number(cv[1]), a.userKey, a.name, String(body.title || ''), String(body.body || body.text || ''));
      if (!r.ok) return json(res, r.status, { error: r.error });
      return json(res, 200, r);
    }
    cv = /^\/api\/contests\/(\d+)\/vote$/.exec(p);
    if (m === 'POST' && cv) {
      const a = actor(req);
      if (!a.userKey) return json(res, 401, { error: 'Только из Telegram Mini App' });
      const { entryId } = await readBody(req);
      const r = votes.castContestVote(Number(cv[1]), a.userKey, a.name, Number(entryId));
      if (!r.ok) return json(res, r.status, { error: r.error });
      return json(res, 200, { ...r, contest: votes.contestView(Number(cv[1]), a) });
    }
    // ---------- community ----------
    if (m === 'GET' && p === '/api/top') {
      const period = url.searchParams.get('period') === 'all' ? 'all' : 'week';
      const strip = ({ userKey, ...r }: any) => r; // never expose user ids publicly
      return json(res, 200, { period, top: (period === 'all' ? allTimeTop(10) : weeklyTop(10)).map(strip) });
    }
    if (p === '/api/profile' || p === '/api/profile/likes' || p === '/api/profile/settings' || p === '/api/link-code' || p === '/api/xp-optout') {
      const user = telegramUser(req);
      if (!user) return json(res, 401, { error: 'Только из Telegram Mini App' });
      const key = `tg:${user.id}`;
      if (m === 'GET' && p === '/api/profile/likes') {
        const pageRaw = url.searchParams.get('page');
        let page = 1;
        if (pageRaw != null && pageRaw !== '') {
          if (!/^[1-9]\d*$/.test(pageRaw) || Number(pageRaw) > 100000) return json(res, 400, { error: 'Некорректная страница' });
          page = Number(pageRaw);
        }
        return json(res, 200, listLikedByUser(user.id, page));
      }
      if (m === 'GET' && p === '/api/profile') {
        const { userKey, ...prof } = getProfile(key);
        return json(res, 200, {
          ...prof,
          name: user.name || prof.name,
          photoUrl: user.photoUrl ?? null,
          settings: { theme: prof.theme },
          rules: Object.fromEntries(Object.entries(XP_RULES).map(([k, r]) => [k, { xp: r.xp, title: r.title }])),
        });
      }
      if (p === '/api/profile/settings') {
        if (m !== 'POST') return json(res, 405, { error: 'method not allowed' });
        const body = await readBody(req);
        const saved = setProfileTheme(key, body?.theme);
        if (!saved) return json(res, 400, { error: 'Некорректная тема' });
        return json(res, 200, { theme: saved, settings: { theme: saved } });
      }
      if (m === 'POST' && p === '/api/link-code') return json(res, 200, { code: createLinkCode(key), ttlSec: 600 });
      if (m === 'POST' && p === '/api/xp-optout') {
        const { off } = await readBody(req);
        if (typeof off !== 'boolean') return json(res, 400, { error: 'off должен быть true или false' });
        setXpOptOut(key, off === true);
        return json(res, 200, { optedOut: off === true });
      }
      return json(res, 405, { error: 'method not allowed' });
    }
    if (p === '/api/subscription') {
      const user = telegramUser(req);
      if (!user) return json(res, 401, { error: 'Только из Telegram Mini App' });
      if (m === 'GET') return json(res, 200, { subscribed: isSubscribed(user.id) });
      if (m === 'POST') {
        const { on } = await readBody(req);
        if (tgMode !== 'full') return json(res, 503, { error: 'Уведомления пока недоступны' });
        if (!on) { unsubscribe(user.id); return json(res, 200, { subscribed: false }); }
        subscribe(user.id, { name: user.name, source: 'miniapp' });
        const r = await tg('sendMessage', { chat_id: user.id, parse_mode: 'HTML', text: '🔔 <b>Уведомления включены.</b> Напишу, когда выйдет новый арт или откроется голосование.\nОтключить: /unsubscribe' });
        if (!r.ok) {
          unsubscribe(user.id);
          const blocked = r.error_code === 403 || /blocked/i.test(String(r.description || ''));
          return json(res, 409, { error: blocked ? 'Бот заблокирован — подписка снята. / The bot is blocked, so the subscription was removed.' : 'Сначала нажми «Start» в чате с ботом, потом включи уведомления' });
        }
        return json(res, 200, { subscribed: true });
      }
    }
    // Public: whether new art orders are accepted (Mini App shows the closed notice from this).
    if (m === 'GET' && p === '/api/orders/status') { res.setHeader('cache-control', 'no-store'); return json(res, 200, ordersIntakeStatus()); }
    if (p === '/api/orders') {
      const user = telegramUser(req);
      if (!user) return json(res, 401, { error: 'Заказ можно оформить только из Telegram Mini App' });
      if (m === 'GET') return json(res, 200, { orders: listMyOrders(user.id).map(toPublic), accepting: ordersAccepting() });
      if (m === 'POST') {
        if (!ordersAccepting()) return json(res, 403, { error: ORDERS_CLOSED_TEXT, accepting: false });
        const body = await readBody(req);
        const kind = typeof body.kind === 'string' ? body.kind : typeof body.type === 'string' ? body.type : '';
        const refUrl = body.refUrl ?? body.ref_url ?? body.reference ?? '';
        const created = createOrder({ userId: user.id, userName: user.name, kind, description: body.description ?? body.text, refUrl });
        if (!created.ok) return json(res, created.status, { error: created.error });
        notifyOwnerOrder(created.order).catch(e => logError('order', e));
        return json(res, 200, { ok: true, order: toPublic(created.order) });
      }
      return json(res, 405, { error: 'method not allowed' });
    }
    if (m === 'POST' && p === '/api/idea') {
      const user = telegramUser(req);
      if (!user) return json(res, 401, { error: 'Идею можно отправить только из Telegram Mini App' });
      const { text } = await readBody(req);
      if (typeof text !== 'string') return json(res, 400, { error: 'Нужен текст идеи' });
      const r = addIdea('tg', `tg:${user.id}`, user.name, text);
      if (!r.ok) return json(res, 429, { error: r.error });
      notifyOwnerIdea(getIdea(r.id)).catch(e => logError('idea', e));
      return json(res, 200, { ok: true });
    }
    if (m === 'POST' && p === '/api/share') {
      const user = telegramUser(req);
      if (!user) return json(res, 401, { error: 'Только из Telegram Mini App' });
      const id = await preparePollShare(user.id, PUBLIC_URL);
      return id ? json(res, 200, { id }) : json(res, 503, { error: 'Не получилось подготовить сообщение' });
    }
    if (m === 'GET' && p === '/api/status') {
      if (!canAccessOwnerData(req)) return json(res, 403, { error: 'forbidden' });
      return json(res, 200, { ...store.laptopStatus(), offlineAfterSec: store.OFFLINE_AFTER_MS / 1000 });
    }
    if (m === 'GET' && p === '/api/tasks') {
      if (!canAccessOwnerData(req)) return json(res, 403, { error: 'forbidden' });
      return json(res, 200, { tasks: store.listTasks() });
    }

    if (m === 'POST' && p === '/api/heartbeat') {
      if (!secretEquals(String(req.headers['x-laptop-key'] || ''), LAPTOP_KEY)) return json(res, 401, { error: 'bad key' });
      store.saveHeartbeat(await readBody(req));
      return json(res, 200, { ok: true });
    }

    if (p === '/api/desktop/metrics') {
      const reply = desktopMonitor(m, url, req.headersDistinct.authorization, metrics, process.env);
      return json(res, reply.code, reply.body, reply.code === 405 ? { allow: 'GET' } : {});
    }

    if (p.startsWith('/api/admin/')) {
      if (m === 'GET' && p === '/api/admin/check') {
        if (isAdmin(req)) return json(res, 200, { ok: true });
        return json(res, 401, { error: 'Нужен ADMIN_TOKEN' });
      }
      // Owner-only (initData + numeric id), not ADMIN_TOKEN: moderation and summary for the Mini App admin tab.
      if (/^\/api\/admin\/(mod|summary|chatstats)(\/|$)/.test(p)) {
        const modReply = handleAdminMod(m, p, telegramUser(req), m === 'POST' ? await readBody(req, 16 * 1024).catch(() => ({})) : {});
        if (modReply) {
          const b = modReply.body as any;
          if (modReply.status === 200 && b?.ok && Number.isFinite(Number(b.userId))) {
            if (p === '/api/admin/mod/ban') void syncSanctionToChats('ban', Number(b.userId), b.until ?? null);
            else if (p === '/api/admin/mod/unban') void syncSanctionToChats('unban', Number(b.userId), null);
          }
          return json(res, modReply.status, modReply.body);
        }
      }
      if (!canAccessOwnerData(req)) return json(res, 403, { error: 'forbidden' });
      if (/^\/api\/admin\/arts\/\d+\/(crops|crop|focus)(\/send)?$/.test(p)) {
        const c = await handleCrops(m, p, url.searchParams, m === 'POST' ? await readBody(req, 16 * 1024).catch(() => ({})) : {});
        if (c) {
          if (c.file) { res.writeHead(c.status, { 'content-type': 'image/jpeg', 'content-disposition': `attachment; filename="${c.file.filename}"`, 'cache-control': 'private, no-store' }); res.end(c.file.bytes); return; }
          return json(res, c.status, c.body);
        }
      }
      if (p === '/api/admin/season') {
        if (m === 'GET') return json(res, 200, adminSeason());
        if (m === 'POST') {
          const r = setMode((await readBody(req, 4 * 1024).catch(() => ({})))?.mode);
          return r.ok ? json(res, 200, adminSeason()) : json(res, 400, { error: r.error });
        }
        return json(res, 405, { error: 'method not allowed' });
      }
      if (m === 'GET' && p === '/api/admin/metrics') return json(res, 200, metrics());
      if (m === 'GET' && p === '/api/admin/backups') return json(res, 200, backups.listBackups());
      if (m === 'POST' && p === '/api/admin/backups') {
        const r = await backups.createBackupNow(Date.now(), 'manual');
        return r.ok ? json(res, 200, r) : json(res, r.status, { error: r.error });
      }
      if (m === 'GET' && p === '/api/admin/art-backup') return json(res, 200, artBackupStatus());
      if (m === 'POST' && p === '/api/admin/art-backup') {
        // ?archive=0 skips filling the on-volume archive of older arts before the copy
        const archived = url.searchParams.get('archive') === '0' ? null : await archiveMissing().catch(e => { logError('art-archive', e); return null; });
        const r = await runArtBackup({ verify: url.searchParams.get('verify') !== '0' });
        return r.ok ? json(res, 200, { ...r, ...(archived ? { archived } : {}) }) : json(res, r.status, { error: r.error });
      }
      const bfile = /^\/api\/admin\/backups\/([^/]+)$/.exec(p);
      if (m === 'GET' && bfile) {
        const info = backups.openBackup(bfile[1]);
        if (!info) return json(res, 404, { error: 'Бэкап не найден' });
        return sendBackupFile(res, info);
      }
      if (m === 'POST' && p === '/api/admin/options') {
        const { title, description } = await readBody(req);
        if (!title || typeof title !== 'string') return json(res, 400, { error: 'title обязателен' });
        const id = store.addOption(title.slice(0, 120), String(description || '').slice(0, 300));
        scheduleChannelRefresh();
        return json(res, 200, { id });
      }
      let mm = /^\/api\/admin\/options\/(\d+)$/.exec(p);
      if (m === 'DELETE' && mm) { store.removeOption(Number(mm[1])); scheduleChannelRefresh(); return json(res, 200, { ok: true }); }
      if (m === 'POST' && p === '/api/admin/votes/reset') { store.resetVotes(); scheduleChannelRefresh(); return json(res, 200, { ok: true }); }
      if (m === 'GET' && p === '/api/admin/ideas') return json(res, 200, { ideas: votes.enrichIdeas(listIdeas()), subscribers: subscriberCount() });
      // ---- Discord panel: status, art of the week, weekly poll, idea moderation, XP top ----
      if (m === 'GET' && p === '/api/admin/discord/status') {
        const mt = metrics() as any;
        const a = discordAdmin();
        let live: any = null, error: string | null = null;
        if (a) { try { live = await a.status(); } catch (e) { error = errText(e); } }
        return json(res, 200, { enabled: discordEnabled(), state: mt.discord ?? null, privilegedIntents: discordPrivilegedIntents(), connected: !!a, live, error });
      }
      if (p === '/api/admin/discord/art-of-week' && (m === 'GET' || m === 'POST')) {
        const a = discordAdmin();
        if (!a) return json(res, 503, { error: 'Discord-бот не подключён' });
        try {
          if (m === 'GET') return json(res, 200, await a.artPreview());
          const body = await readBody(req);
          if (body.confirm !== true) return json(res, 400, { error: 'Нужно подтверждение (confirm: true)' });
          return json(res, 200, await a.artRun(body.force === true));
        } catch (e) { return json(res, 502, { error: errText(e) }); }
      }
      if (m === 'GET' && p === '/api/admin/discord/weekly-poll') {
        try { return json(res, 200, await previewWeeklyPoll()); } catch (e) { return json(res, 500, { error: errText(e) }); }
      }
      if (m === 'POST' && p === '/api/admin/discord/weekly-poll') {
        const body = await readBody(req);
        if (body.confirm !== true) return json(res, 400, { error: 'Нужно подтверждение (confirm: true)' });
        // Optional: tgCounts — Telegram votes of a poll closed by hand ("3,1,0,…" or [3,1,0,…] in option order);
        // themes — exact 2–10 options for the new poll (≤ 100 chars each), instead of the seasonal plan.
        let tgCounts: number[] | undefined;
        if (body.tgCounts !== undefined) {
          const raw = Array.isArray(body.tgCounts) ? body.tgCounts.join(',') : String(body.tgCounts);
          const v = manualTgCounts(raw, raw.split(/[,;\s]+/).filter(Boolean).length);
          if (!v) return json(res, 400, { error: 'tgCounts: целые числа ≥ 0 через запятую, по порядку вариантов' });
          tgCounts = v;
        }
        let themes: string[] | undefined;
        if (body.themes !== undefined) {
          const t = Array.isArray(body.themes) ? body.themes.map((x: unknown) => String(x ?? '').replace(/\s+/g, ' ').trim()) : [];
          if (t.length < 2 || t.length > 10 || t.some((x: string) => !x || x.length > 100) || new Set(t.map(normTheme)).size !== t.length) {
            return json(res, 400, { error: 'themes: 2–10 разных вариантов, каждый до 100 символов' });
          }
          themes = t;
        }
        const r = await runWeeklyPoll({ manual: true, force: body.force === true, tgCounts, themes });
        return json(res, r.ok ? 200 : r.status === 'skipped' ? 409 : 502, r);
      }
      const xa = /^\/api\/admin\/arts\/(\d+)\/x$/.exec(p);
      if (m === 'POST' && xa) {
        const body = await readBody(req);
        if (body.confirm !== true) return json(res, 400, { error: 'Нужно подтверждение (confirm: true)' });
        if (body.caption != null && (typeof body.caption !== 'string' || body.caption.trim().length > 280)) return json(res, 400, { error: 'caption: строка до 280 символов' });
        const r = await publishStoredArtToX(Number(xa[1]), { ...(body.caption != null ? { caption: body.caption } : {}), force: body.force === true });
        return json(res, r.ok ? 200 : r.status, r);
      }
      if (m === 'GET' && p === '/api/admin/x') return json(res, 200, { ready: xReady(), mode: xAuthMode(), autopost: xArtAutopostEnabled() });
      if (m === 'GET' && p === '/api/admin/vk') return json(res, 200, vkStatus());
      if (m === 'GET' && p === '/api/admin/vk/start') {
        const r = vkStart();
        return r.ok ? json(res, 200, r) : json(res, 503, { error: r.error });
      }
      if (m === 'POST' && p === '/api/admin/vk/exchange') {
        const body = await readBody(req, 8 * 1024).catch(() => ({}));
        const r = await vkExchange(String(body.code || ''), String(body.device_id || body.deviceId || ''), String(body.state || ''));
        return r.ok ? json(res, 200, { ok: true, ...vkStatus() }) : json(res, 400, { error: r.error });
      }
      if (m === 'POST' && p === '/api/admin/vk/disconnect') { vkDisconnect(); return json(res, 200, { ok: true }); }
      if (m === 'GET' && p === '/api/admin/vk/backfill') return json(res, 200, await previewVkBackfill({ resolveChannel: url.searchParams.get('resolve') !== '0' }));
      if (m === 'POST' && p === '/api/admin/vk/backfill/start') {
        const body = await readBody(req, 4 * 1024).catch(() => ({}));
        if (body.confirm !== true) return json(res, 400, { error: 'Нужно подтверждение (confirm: true)' });
        const r = await startVkBackfill();
        return r.ok ? json(res, 200, r) : json(res, r.status, { error: r.error });
      }
      if (m === 'POST' && p === '/api/admin/vk/backfill/pause') return json(res, 200, pauseVkBackfill());
      if (p === '/api/admin/vk/direct') {
        if (m === 'GET') {
          const from = Number(url.searchParams.get('from')), to = Number(url.searchParams.get('to'));
          if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < from || to - from > 100) return json(res, 400, { error: 'Некорректный диапазон' });
          return json(res, 200, { items: directVkStatus(from, to) });
        }
        if (m === 'POST') {
          if (url.searchParams.get('confirm') !== 'true') return json(res, 400, { error: 'Нужно подтверждение (confirm=true)' });
          const raw = await readLimited(req, 12 * 1024 * 1024);
          if ('error' in raw) return json(res, raw.status, { error: raw.error });
          const encoded = req.headers['x-vk-caption'];
          let caption: string | undefined;
          try {
            if (encoded !== undefined) {
              if (typeof encoded !== 'string') throw new Error('caption');
              caption = decodeURIComponent(encoded);
            }
          } catch { return json(res, 400, { error: 'Некорректная подпись' }); }
          const result = await publishDirectVk(Number(url.searchParams.get('tg')), raw.buf, caption);
          return json(res, result.code, result.body);
        }
      }
      if (m === 'GET' && p === '/api/admin/x/oauth2/start') {
        const base = (process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '')).replace(/\/$/, '');
        if (!base) return json(res, 503, { error: 'Нужен PUBLIC_URL' });
        const r = oauth2StartUrl(`${base}/x/oauth2/callback`);
        return r.ok ? json(res, 200, { url: r.url, redirectUri: `${base}/x/oauth2/callback` }) : json(res, 400, { error: r.error });
      }
      if (m === 'POST' && p === '/api/admin/x/oauth2/disconnect') { oauth2Disconnect(); return json(res, 200, { ok: true }); }
      if (m === 'POST' && p === '/api/admin/discord/pin-current-poll') {
        const body = await readBody(req);
        if (body.confirm !== true) return json(res, 400, { error: 'Нужно подтверждение (confirm: true)' });
        if (body.messageId !== undefined && !/^\d{1,25}$/.test(String(body.messageId))) return json(res, 400, { error: 'messageId: числовой id сообщения Discord' });
        const r = await pinCurrentDiscordPoll(body.messageId === undefined ? undefined : String(body.messageId));
        return json(res, r.ok ? 200 : r.status, r);
      }
      if (m === 'GET' && p === '/api/admin/discord/xp-top') {
        const n = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 15));
        return json(res, 200, { week: weeklyTop(n), all: allTimeTop(n) });
      }
      let hid = /^\/api\/admin\/ideas\/(\d+)\/(hide|restore)$/.exec(p);
      if (m === 'POST' && hid) {
        if (!setIdeaHidden(Number(hid[1]), hid[2] === 'hide')) return json(res, 404, { error: 'Идея не найдена' });
        return json(res, 200, { ok: true, hidden: hid[2] === 'hide' });
      }
      if (m === 'GET' && p === '/api/admin/orders') return json(res, 200, { orders: listOrders().map(toAdmin) });
      // Intake switch (owner via Mini App initData, or dashboard ADMIN_TOKEN; guarded by canAccessOwnerData above).
      if (p === '/api/admin/orders/intake') {
        if (m === 'GET') return json(res, 200, ordersIntakeStatus());
        if (m === 'POST') {
          const body = await readBody(req, 4 * 1024).catch(() => ({}));
          const v = body?.accepting;
          if (typeof v !== 'boolean') return json(res, 400, { error: 'accepting: true | false' });
          setOrdersAccepting(v);
          console.log('[orders] intake ' + (v ? 'opened' : 'closed'));
          return json(res, 200, ordersIntakeStatus());
        }
        return json(res, 405, { error: 'method not allowed' });
      }
      let ord = /^\/api\/admin\/orders\/(\d+)\/(accept|reject|done)$/.exec(p);
      if (m === 'POST' && ord) {
        const r = resolveOrder(Number(ord[1]), ord[2] as OrderAction);
        if (!r) return json(res, 404, { error: 'Заказ не найден или уже обработан' });
        if (r.notify && tgMode === 'full') { const { method, optional, ...body } = r.notify; tg(method, body).catch(() => {}); }
        return json(res, 200, { ok: true, order: toAdmin(r.order) });
      }
      let im = /^\/api\/admin\/ideas\/(\d+)\/(accept|reject)$/.exec(p);
      if (m === 'POST' && im) {
        const r = resolveIdea(Number(im[1]), im[2] === 'accept');
        if (!r) return json(res, 404, { error: 'Идея не найдена или уже обработана' });
        if (r.notify && tgMode === 'full') { const { method, optional, ...body } = r.notify; tg(method, body).catch(() => {}); }
        return json(res, 200, { ok: true });
      }
      im = /^\/api\/admin\/ideas\/(\d+)\/close$/.exec(p);
      if (m === 'POST' && im) {
        const r = votes.closeIdeaVoting(Number(im[1]));
        if (!r.ok) return json(res, r.status, { error: r.error });
        deliverClose({ html: r.html });
        return json(res, 200, { ok: true });
      }
      if (m === 'POST' && p === '/api/admin/polls') {
        const body = await readBody(req);
        const closesAt = votes.parseClosesAt(body.closesAt);
        if (closesAt === undefined) return json(res, 400, { error: 'Некорректное время закрытия' });
        const options = Array.isArray(body.options) ? body.options : String(body.optionsText || '').split(/\n+/);
        const r = votes.createPoll({
          title: body.title, description: body.description, options,
          multi: !!body.multi, maxChoices: body.maxChoices == null ? undefined : Number(body.maxChoices),
          closesAt, hideResults: !!body.hideResults, blockOwn: body.blockOwn !== false, suggestions: !!body.suggestions,
        });
        if (!r.ok) return json(res, r.status, { error: r.error });
        return json(res, 200, { id: r.id });
      }
      let pm = /^\/api\/admin\/polls\/(\d+)\/close$/.exec(p);
      if (m === 'POST' && pm) {
        const e = votes.closePoll(Number(pm[1]));
        if (!e) return json(res, 404, { error: 'Опрос не найден или уже закрыт' });
        deliverClose(e);
        return json(res, 200, { ok: true });
      }
      pm = /^\/api\/admin\/polls\/(\d+)\/channel$/.exec(p);
      if (m === 'POST' && pm) {
        if (tgMode !== 'full') return json(res, 503, { error: 'Нужен TELEGRAM_BOT_TOKEN' });
        const r = await publishNativePoll(Number(pm[1]));
        return r.ok ? json(res, 200, r) : json(res, 400, { error: r.error });
      }
      if (m === 'POST' && p === '/api/admin/contests') {
        const body = await readBody(req);
        const submitClosesAt = votes.parseClosesAt(body.submitClosesAt);
        const voteClosesAt = votes.parseClosesAt(body.voteClosesAt);
        if (submitClosesAt === undefined || voteClosesAt === undefined) return json(res, 400, { error: 'Некорректное время' });
        const r = votes.createContest({
          title: body.title, description: body.description, jury: !!body.jury, audience: body.audience !== false,
          submitClosesAt, voteClosesAt,
        });
        if (!r.ok) return json(res, r.status, { error: r.error });
        return json(res, 200, { id: r.id });
      }
      let cm = /^\/api\/admin\/contests\/(\d+)\/phase$/.exec(p);
      if (m === 'POST' && cm) {
        const { phase } = await readBody(req);
        const r = votes.advanceContest(Number(cm[1]), phase);
        if (!r.ok) return json(res, r.status, { error: r.error });
        if (r.effect) deliverClose(r.effect);
        return json(res, 200, { ok: true });
      }
      cm = /^\/api\/admin\/contests\/(\d+)\/jury$/.exec(p);
      if (m === 'POST' && cm) {
        const { userKey, on } = await readBody(req);
        const r = votes.setContestJury(Number(cm[1]), String(userKey || ''), on !== false);
        if (!r.ok) return json(res, r.status, { error: r.error });
        return json(res, 200, { ok: true });
      }
      cm = /^\/api\/admin\/contests\/(\d+)\/entries\/(\d+)\/reject$/.exec(p);
      if (m === 'POST' && cm) {
        const r = votes.rejectEntry(Number(cm[1]), Number(cm[2]));
        if (!r.ok) return json(res, r.status, { error: r.error });
        return json(res, 200, { ok: true });
      }
      if (m === 'GET' && p === '/api/admin/stats-overview') {
        return json(res, 200, await statsOverview({ days: Number(url.searchParams.get('days') || 30), refresh: url.searchParams.get('refresh') === '1' }));
      }
      if (m === 'GET' && p === '/api/admin/discord') return json(res, 200, { enabled: !!process.env.DISCORD_BOT_TOKEN, invite: getInviteUrl(), crosspostChannelSet: !!crosspostChannelId() });
      if (m === 'GET' && p === '/api/admin/channel') {
        const ch = getChannel();
        return json(res, 200, { telegram: tgMode, connected: !!ch, title: ch?.title || '', username: ch?.username || '', canPost: !!ch?.canPost, canEdit: !!ch?.canEdit, discussion: !!ch?.discussionId });
      }
      if (m === 'POST' && (p === '/api/admin/channel/vote' || p === '/api/admin/channel/pin')) {
        if (tgMode !== 'full') return json(res, 503, { error: 'Нужен TELEGRAM_BOT_TOKEN в Railway' });
        const r = p.endsWith('/vote') ? await publishVotePost() : await publishPinPost();
        return r.ok ? json(res, 200, r) : json(res, 400, { error: r.error });
      }
      if (m === 'GET' && p === '/api/admin/schedule') {
        const q = sched.listQueue(); const ch = getChannel();
        const fmt = (r: any) => ({ id: r.id, caption: r.caption, status: r.status, when: r.run_at ? sched.fmtLocal(r.run_at) : '', error: r.error, source: r.source });
        return json(res, 200, { tz: sched.TZ_NAME, channelReady: !!(ch && ch.canPost), pending: q.pending.map(fmt), waiting: q.waiting, recent: q.recent.map(fmt) });
      }
      if (m === 'POST' && p === '/api/admin/schedule') {
        const body = await readBody(req, 12 * 1024 * 1024);
        const b64 = String(body.image || '').replace(/^data:image\/\w+;base64,/, '');
        const buf = Buffer.from(b64, 'base64');
        const okMagic = (buf[0] === 0xff && buf[1] === 0xd8) || (buf[0] === 0x89 && buf[1] === 0x50);
        if (!buf.length || buf.length > 8 * 1024 * 1024 || !okMagic) return json(res, 400, { error: 'Нужна картинка JPEG/PNG до 8 МБ' });
        const caption = String(body.caption || '');
        if (caption.length > 1024) return json(res, 400, { error: 'Подпись длиннее 1024 символов' });
        const now = Date.now();
        const when = body.when === 'now' ? now : sched.parseLocalInput(body.when);
        if (when == null || (body.when !== 'now' && when <= now)) return json(res, 400, { error: `Время должно быть в будущем (${sched.TZ_NAME})` });
        const id = sched.addScheduledFromAdmin(buf, caption, when);
        if (when <= now && tgMode === 'full') runScheduleNow().catch(e => logError('schedule', e));
        return json(res, 200, { id });
      }
      mm = /^\/api\/admin\/schedule\/(\d+)$/.exec(p);
      if (m === 'DELETE' && mm) return sched.cancelScheduled(Number(mm[1])) ? json(res, 200, { ok: true }) : json(res, 404, { error: 'Нельзя отменить: уже отправлен или не найден' });
      if (m === 'GET' && p === '/api/admin/inbox') return json(res, 200, listInbox());
      if (m === 'POST' && p === '/api/admin/inbox') {
        const got = await readInboxUploads(req);
        if ('error' in got) return json(res, got.status, { error: got.error });
        if (!got.files.length) return json(res, 400, { error: 'Нужна картинка JPEG, PNG или WEBP' });
        const added: { id: number }[] = [];
        const errors: { filename: string; error: string }[] = [];
        for (const f of got.files) {
          const r = addToInbox(f.bytes, { note: got.note, filename: f.filename });
          if (r.ok) added.push({ id: r.id });
          else errors.push({ filename: f.filename, error: r.error });
        }
        if (!added.length) return json(res, 400, { error: errors[0]?.error || 'Не удалось добавить', errors });
        return json(res, 200, { ok: true, added, errors });
      }
      const inboxImg = /^\/api\/admin\/inbox\/(\d+)\/image$/.exec(p);
      if (m === 'GET' && inboxImg) {
        const img = inboxImage(Number(inboxImg[1]));
        if (!img) return json(res, 404, { error: 'Превью нет' });
        res.writeHead(200, { 'content-type': img.mime, 'cache-control': 'private, max-age=300', 'x-content-type-options': 'nosniff' });
        res.end(img.bytes);
        return;
      }
      let am = /^\/api\/admin\/inbox\/(\d+)\/(approve|reject|schedule|cancel)$/.exec(p);
      if (am && (m === 'POST' || (m === 'DELETE' && am[2] === 'cancel'))) {
        const id = Number(am[1]);
        if (am[2] === 'reject') {
          const r = rejectInbox(id);
          return r.ok ? json(res, 200, r) : json(res, r.status, { error: r.error });
        }
        if (am[2] === 'cancel') {
          const r = cancelInbox(id);
          return r.ok ? json(res, 200, r) : json(res, r.status, { error: r.error });
        }
        if (am[2] === 'schedule') {
          const body = await readBody(req);
          if (typeof body.when !== 'string') return json(res, 400, { error: `Время в формате ГГГГ-ММ-ДДTчч:мм (${sched.TZ_NAME}, UTC+5)` });
          const r = scheduleInbox(id, body.when);
          return r.ok ? json(res, 200, r) : json(res, r.status, { error: r.error });
        }
        const r = await approveInbox(id, { force: url.searchParams.get('force') === '1' });
        return r.ok ? json(res, 200, { ok: true, id: r.id, publishedId: r.publishedId }) : json(res, r.status, { error: r.error });
      }
      // Import already published channel arts into the gallery (database only, nothing is posted). dryRun defaults to true.
      if (p === '/api/admin/gallery/import-channel') {
        if (m === 'GET') return json(res, 200, { stored: storedChannelCandidates() });
        if (m === 'POST') {
          const body = await readBody(req, 64 * 1024 * 1024).catch(() => null);
          if (!body) return json(res, 400, { error: 'bad request' });
          const r = importChannelArts(body);
          return r.ok ? json(res, 200, r.report) : json(res, r.status, { error: r.error });
        }
      }
      if (m === 'GET' && p === '/api/admin/portfolio') return json(res, 200, portfolioAdminList());
      if (m === 'POST' && p === '/api/admin/portfolio') {
        const body = await readBody(req);
        const ids = Array.isArray(body?.ids) ? body.ids : body?.id != null ? [body.id] : [];
        if (typeof body?.on !== 'boolean') return json(res, 400, { error: 'on должен быть true или false' });
        const r = setInPortfolio(ids, body.on);
        return r.ok ? json(res, 200, r) : json(res, r.status, { error: r.error });
      }
      if (m === 'GET' && p === '/api/admin/publish-stats') {
        const days = Number(url.searchParams.get('days') || 14);
        return json(res, 200, await publishStats({ days, live: url.searchParams.get('live') === '1' }));
      }
      if (m === 'POST' && p === '/api/admin/tasks') {
        const { title, status } = await readBody(req);
        if (!title || typeof title !== 'string') return json(res, 400, { error: 'title обязателен' });
        return json(res, 200, { id: store.addTask(title.slice(0, 200), store.TASK_STATUSES.includes(status) ? status : 'todo') });
      }
      mm = /^\/api\/admin\/tasks\/(\d+)$/.exec(p);
      if (m === 'PATCH' && mm) {
        const { title, status } = await readBody(req);
        store.updateTask(Number(mm[1]), { title: typeof title === 'string' ? title.slice(0, 200) : undefined, status: store.TASK_STATUSES.includes(status) ? status : undefined });
        return json(res, 200, { ok: true });
      }
      if (m === 'DELETE' && mm) { store.deleteTask(Number(mm[1])); return json(res, 200, { ok: true }); }
    }
    json(res, 404, { error: 'not found' });
  } catch (e: any) {
    const code = Number(e?.statusCode) || 400;
    if (!e?.statusCode) logError('http', e?.message || e);
    if (!res.headersSent) json(res, code, { error: code === 413 ? 'Файл слишком большой' : 'bad request' });
  } finally {
    inflight--;
  }
});

backups.setBackupFailureHook(message => { reportError('backup', message).catch(() => {}); });

let drainPromise: Promise<void> | null = null;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/** Register a stop function that runs at the very start of the drain (Discord, queue timers, …). */
export { onShutdown };
export const inflightCount = () => inflight;

/**
 * Stop new work, stop background producers (onShutdown hooks: Discord client, publish-queue and
 * channel timers), wait for requests already inside the handler, then close the server and the DB.
 * Idempotent: a second call (or a repeated signal) returns the same promise.
 */
export function gracefulShutdown(opts: { exit?: boolean; signal?: string } = {}): Promise<void> {
  if (drainPromise) return drainPromise;
  const exit = opts.exit !== false;
  draining = true;
  const drainMs = readEnvInt('SHUTDOWN_DRAIN_MS', 12_000, 0, 120_000);
  const deadline = Date.now() + drainMs;
  console.log(`[http] ${opts.signal || 'shutdown'}: draining (active ${inflight})`);
  drainPromise = (async () => {
    await runShutdownHooks(Math.min(3_000, Math.max(100, drainMs)));
    while (inflight > 0 && Date.now() < deadline) await sleep(50);
    if (inflight > 0) console.warn(`[http] drain timeout: ${inflight} request(s) still active`);
    await sleep(20);
    await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections?.();
      setTimeout(resolve, 500).unref?.();
    });
    try { store.closeDb(); } catch (e) { logError('db', e); }
    console.log('[http] shutdown complete');
    if (exit) process.exit(0);
  })();
  return drainPromise;
}

/** SIGTERM/SIGINT: the first one starts the drain; repeats while draining are logged and ignored. */
export function handleSignal(signal: string, opts: { exit?: boolean } = {}): Promise<void> {
  if (drainPromise) {
    console.log(`[http] ${signal} ignored: drain already in progress`);
    return drainPromise;
  }
  return gracefulShutdown({ ...opts, signal });
}

let signalsInstalled = false;
export function installSignalHandlers() {
  if (signalsInstalled) return;
  signalsInstalled = true;
  process.on('SIGTERM', () => { void handleSignal('SIGTERM'); });
  process.on('SIGINT', () => { void handleSignal('SIGINT'); });
}

// PR #8: closes due polls/contests every 8 s; stopped at the start of the drain.
let votesSweepTimer: ReturnType<typeof setInterval> | null = null;
function startVotesSweep() {
  if (votesSweepTimer) return;
  votesSweepTimer = setInterval(flushCloses, 8_000);
  votesSweepTimer.unref?.();
}
export function stopVotesSweep() {
  if (votesSweepTimer) { clearInterval(votesSweepTimer); votesSweepTimer = null; }
}
onShutdown(stopVotesSweep, 'votes');

export function start() {
  if (server.listening) return;
  server.listen(PORT, () => {
    const addr = server.address();
    console.log(`[http] listening on ${typeof addr === 'object' && addr ? addr.port : PORT}, public url: ${PUBLIC_URL || '(none)'}`);
    warnMissingBotToken();
    logEnvAudit();
    if (!ADMIN_TOKEN) console.warn('[http] ADMIN_TOKEN not set: admin API disabled');
    if (!WEBHOOK_SECRET) console.warn('[http] TELEGRAM_WEBHOOK_SECRET not set: Telegram webhook rejects all updates');
    if (!LAPTOP_KEY) console.warn('[http] LAPTOP_KEY not set: heartbeat API disabled');
    if (!process.env.PUBLISH_KEY) console.warn('[http] PUBLISH_KEY not set: POST /api/publish-art accepts only ADMIN_TOKEN');
    startArtScheduler();
    startVkBackfillScheduler();
    startArtOfDayScheduler();
    startWeekTopScheduler();
    startDigestScheduler();
    setTimeout(() => { startCommunity().catch(() => {}); }, 5000).unref?.();
    startExtras();
    startWeeklyPollScheduler();
    startStatsSnapshots();
    setupTelegram(PUBLIC_URL, WEBHOOK_SECRET).catch(e => {
      logError('tg', e);
      reportError('telegram', `setup: ${errText(e)}`).catch(() => {});
    });
    logChannelStatus();
    if (tgMode === 'full') startChannelScheduler();
    startDiscord().catch(e => logError('discord', e));
    startVotesSweep();
    setFatalDrain(() => gracefulShutdown({ exit: false, signal: 'crash' }));
    startMonitor();
    backups.setAfterDailyBackupHook(() => {
      if (!artBackupAuto()) return;
      // first fill the on-volume archive for older arts (original + watermarked + 4:5), then copy everything to the bucket
      archiveMissing().catch(e => { logError('art-archive', e); return null; }).then(a => {
        if (a && (a.done || a.failed)) console.log(`[art-archive] archived ${a.done}, failed ${a.failed}, left ${a.left}`);
        return runArtBackup({ verify: true });
      }).then(r => {
        if (!r.ok) { if (r.status !== 503 && r.status !== 409) reportError('backup', `арты: ${r.error}`).catch(() => {}); return; }
        if (r.failed) reportError('backup', `арты: не сохранено ${r.failed} из ${r.total}`).catch(() => {});
      }, e => logError('art-backup', e));
    });
    backups.startBackupScheduler();
  });
  installSignalHandlers();
}

const entry = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '';
if (entry === import.meta.url) start();

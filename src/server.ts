import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as store from './db.ts';
import { tgMode, verifyInitData, handleUpdate, setupTelegram, preparePollShare } from './telegram.ts';
import { getChannel, publishVotePost, publishPinPost, scheduleChannelRefresh } from './channel.ts';
import { startDiscord } from './discord.ts';
import { isTelegramOwner } from './auth.ts';

const PORT = Number(process.env.PORT || 8080);
const PUBLIC_URL = (process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '')).replace(/\/$/, '');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const LAPTOP_KEY = process.env.LAPTOP_KEY || '';
const WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET || '';
const PUB = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

function safeEq(a: string, b: string) {
  if (!a || !b) return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
function json(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
async function readBody(req: IncomingMessage, limit = 256 * 1024): Promise<any> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw new Error('too large'); chunks.push(c as Buffer); }
  const s = Buffer.concat(chunks).toString('utf8');
  return s ? JSON.parse(s) : {};
}
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
async function sendFile(res: ServerResponse, name: string) {
  try {
    const data = await readFile(join(PUB, name));
    const ext = name.slice(name.lastIndexOf('.'));
    res.writeHead(200, { 'content-type': TYPES[ext] || 'application/octet-stream', 'cache-control': ext === '.jpg' || ext === '.png' ? 'public, max-age=3600' : 'no-cache' });
    res.end(data);
  } catch { json(res, 404, { error: 'not found' }); }
}
const isAdmin = (req: IncomingMessage) => safeEq((req.headers.authorization || '').replace(/^Bearer\s+/i, ''), ADMIN_TOKEN);
function telegramUser(req: IncomingMessage) {
  return verifyInitData(String(req.headers['x-telegram-init-data'] || ''));
}
/** Owner via verified Mini App initData, or dashboard admin via ADMIN_TOKEN. */
function canAccessOwnerData(req: IncomingMessage) {
  if (isAdmin(req)) return true;
  const user = telegramUser(req);
  return !!(user && isTelegramOwner(user.id));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://x');
  const p = url.pathname; const m = req.method || 'GET';
  try {
    if (m === 'GET' && p === '/api/health') return json(res, 200, { ok: true, telegram: tgMode, discord: !!process.env.DISCORD_BOT_TOKEN, time: new Date().toISOString() });
    if (m === 'GET' && (p === '/' || p === '/dashboard')) return sendFile(res, 'index.html');
    if (m === 'GET' && p === '/app') return sendFile(res, 'app.html');
    if (m === 'GET' && p === '/favicon.ico') return sendFile(res, 'quanty-sm.jpg');
    if (m === 'GET' && /^\/static\/[\w.-]+$/.test(p)) return sendFile(res, p.slice(8));

    if (m === 'POST' && p === '/tg/webhook') {
      if (!safeEq(String(req.headers['x-telegram-bot-api-secret-token'] || ''), WEBHOOK_SECRET)) return json(res, 401, { error: 'bad secret' });
      const update = await readBody(req);
      const reply = await handleUpdate(update, PUBLIC_URL).catch(e => { console.error('[tg] update error', e); return null; });
      return json(res, 200, reply || { ok: true });
    }

    if (m === 'GET' && p === '/api/me') {
      const user = telegramUser(req);
      return json(res, 200, { owner: !!(user && isTelegramOwner(user.id)), user: user ? { id: user.id, name: user.name } : null });
    }
    if (m === 'GET' && p === '/api/poll') {
      const user = telegramUser(req);
      return json(res, 200, { ...store.pollResults(), myVote: user ? store.myVote(`tg:${user.id}`) : null, isOwner: !!(user && isTelegramOwner(user.id)) });
    }
    if (m === 'POST' && p === '/api/vote') {
      const user = telegramUser(req);
      if (!user) return json(res, 401, { error: 'Голосовать можно только из Telegram Mini App' });
      const { optionId } = await readBody(req);
      if (!store.castVote(`tg:${user.id}`, Number(optionId), user.name)) return json(res, 404, { error: 'Вариант не найден' });
      scheduleChannelRefresh();
      return json(res, 200, { ...store.pollResults(), myVote: Number(optionId), isOwner: isTelegramOwner(user.id) });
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
      if (!safeEq(String(req.headers['x-laptop-key'] || ''), LAPTOP_KEY)) return json(res, 401, { error: 'bad key' });
      store.saveHeartbeat(await readBody(req));
      return json(res, 200, { ok: true });
    }

    if (p.startsWith('/api/admin/')) {
      if (m === 'GET' && p === '/api/admin/check') {
        if (isAdmin(req)) return json(res, 200, { ok: true });
        return json(res, 401, { error: 'Нужен ADMIN_TOKEN' });
      }
      if (!canAccessOwnerData(req)) return json(res, 403, { error: 'forbidden' });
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
      if (m === 'GET' && p === '/api/admin/channel') {
        const ch = getChannel();
        return json(res, 200, { telegram: tgMode, connected: !!ch, title: ch?.title || '', username: ch?.username || '', canPost: !!ch?.canPost, canEdit: !!ch?.canEdit, discussion: !!ch?.discussionId });
      }
      if (m === 'POST' && (p === '/api/admin/channel/vote' || p === '/api/admin/channel/pin')) {
        if (tgMode !== 'full') return json(res, 503, { error: 'Нужен TELEGRAM_BOT_TOKEN в Railway' });
        const r = p.endsWith('/vote') ? await publishVotePost() : await publishPinPost();
        return r.ok ? json(res, 200, r) : json(res, 400, { error: r.error });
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
    console.error('[http] error', e?.message);
    if (!res.headersSent) json(res, 400, { error: 'bad request' });
  }
});

server.listen(PORT, () => {
  console.log(`[http] listening on ${PORT}, public url: ${PUBLIC_URL || '(none)'}`);
  if (!ADMIN_TOKEN) console.warn('[http] ADMIN_TOKEN not set: admin API disabled');
  if (!WEBHOOK_SECRET) console.warn('[http] TELEGRAM_WEBHOOK_SECRET not set: Telegram webhook rejects all updates');
  if (!LAPTOP_KEY) console.warn('[http] LAPTOP_KEY not set: heartbeat API disabled');
  setupTelegram(PUBLIC_URL, WEBHOOK_SECRET).catch(e => console.error('[tg] setup error', e));
  startDiscord().catch(e => console.error('[discord] start error', e));
});

/**
 * Scheduled publishing of finished arts to the channel: queue of photo + caption + Mini App button.
 * Times are Asia/Yekaterinburg (UTC+5, no DST). The owner sends a photo to the bot, picks "now"/a time,
 * can list/cancel the queue, and can also manage it from the admin panel. Publishing is owner-initiated only.
 */
import { db } from './db.ts';
import { h } from './format.ts';
import { reportError } from './monitor.ts';
import { logError } from './net.ts';

export const TZ_NAME = 'Asia/Yekaterinburg';
const TZ_OFFSET_MS = 5 * 3_600_000;

db.exec(`
CREATE TABLE IF NOT EXISTS scheduled_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  photo_file_id TEXT,
  photo_blob BLOB,
  caption TEXT NOT NULL DEFAULT '',
  caption_entities TEXT,
  run_at INTEGER,
  status TEXT NOT NULL,            -- draft | pending | sending | sent | failed | cancelled
  error TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_try INTEGER NOT NULL DEFAULT 0,   -- retry time for pending; start time for sending
  prompt_msg_id INTEGER,
  sent_message_id INTEGER,
  notified INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'dm',
  created_at INTEGER NOT NULL
);`);

export type Ctx = {
  api: (method: string, body?: Record<string, unknown>) => Promise<any>;
  getChannel: () => { id: number; title: string; username: string; canPost: boolean } | null;
  miniAppLink: () => string;
  postUrl: (ch: any, messageId: number) => string;
  savePost: (chat_id: number, message_id: number, kind: string) => void;
  ownerId: () => number | null;
  onPublished?: (info: { kind: 'art'; caption: string; fileId?: string; bytes?: Uint8Array; url: string }) => void;
};

// ---------- time ----------
const pad = (n: number) => String(n).padStart(2, '0');
export function fmtLocal(ms: number): string {
  const d = new Date(ms + TZ_OFFSET_MS);
  return `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
const fromLocal = (y: number, mo: number, d: number, hh: number, mi: number) => Date.UTC(y, mo, d, hh, mi) - TZ_OFFSET_MS;
const lp = (ms: number) => { const d = new Date(ms + TZ_OFFSET_MS); return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate() }; };
const validHM = (hh: number, mi: number) => hh >= 0 && hh <= 23 && mi >= 0 && mi <= 59;

/** Parse a human time (Asia/Yekaterinburg). Returns UTC ms or null. Always in the future (or "now"). */
export function parseWhen(text: string, now: number): number | null {
  const t = text.trim().toLowerCase().replace(/\s+/g, ' ').replace(/^в /, '');
  if (!t) return null;
  if (t === 'сейчас' || t === 'now') return now;
  let m = /^(?:через|\+)\s*(\d+)\s*(мин[а-я]*|м|m|min|час[а-я]*|ч|h|дн[а-я]*|день|д|d)?$/.exec(t);
  if (m) {
    const n = Number(m[1]); const u = m[2] || 'м';
    const mult = /^(час|ч|h)/.test(u) ? 3_600_000 : /^(дн|день|д$|d)/.test(u) ? 86_400_000 : 60_000;
    return n > 0 && n <= 365 * 24 * 60 ? now + n * mult : null;
  }
  const base = lp(now);
  m = /^(?:(сегодня|завтра|послезавтра)\s+)?(?:в\s+)?(\d{1,2}):(\d{2})$/.exec(t);
  if (m) {
    const hh = Number(m[2]), mi = Number(m[3]); if (!validHM(hh, mi)) return null;
    const add = m[1] === 'завтра' ? 1 : m[1] === 'послезавтра' ? 2 : 0;
    let ts = fromLocal(base.y, base.mo, base.d + add, hh, mi);
    if (ts <= now && !m[1]) ts = fromLocal(base.y, base.mo, base.d + 1, hh, mi);
    return ts > now ? ts : null;
  }
  m = /^(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?\s+(?:в\s+)?(\d{1,2}):(\d{2})$/.exec(t);
  if (m) {
    const [d, mo, hh, mi] = [Number(m[1]), Number(m[2]) - 1, Number(m[4]), Number(m[5])];
    if (!validHM(hh, mi) || mo < 0 || mo > 11 || d < 1 || d > 31) return null;
    let y = m[3] ? Number(m[3]) : base.y;
    let ts = fromLocal(y, mo, d, hh, mi);
    if (!m[3] && ts <= now) ts = fromLocal(y + 1, mo, d, hh, mi);
    if (new Date(ts + TZ_OFFSET_MS).getUTCDate() !== d) return null; // 31.02 etc.
    return ts > now ? ts : null;
  }
  m = /^(\d{4})-(\d{2})-(\d{2})[ t](\d{1,2}):(\d{2})$/.exec(t);
  if (m) {
    const [y, mo, d, hh, mi] = [Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])];
    if (!validHM(hh, mi)) return null;
    const ts = fromLocal(y, mo, d, hh, mi);
    if (new Date(ts + TZ_OFFSET_MS).getUTCDate() !== d) return null;
    return ts > now ? ts : null;
  }
  return null;
}
/** Button presets: now | +N (minutes) | tN (today at N:00, else tomorrow) | mN (tomorrow N:00). */
export function presetTime(code: string, now: number): number | null {
  if (code === 'now') return now;
  let m = /^\+(\d+)$/.exec(code); if (m) return now + Number(m[1]) * 60_000;
  const b = lp(now);
  m = /^t(\d+)$/.exec(code); if (m) { let ts = fromLocal(b.y, b.mo, b.d, Number(m[1]), 0); if (ts <= now) ts += 86_400_000; return ts; }
  m = /^m(\d+)$/.exec(code); if (m) return fromLocal(b.y, b.mo, b.d + 1, Number(m[1]), 0);
  return null;
}

// ---------- queue storage ----------
export type Row = { id: number; caption: string; run_at: number | null; status: string; error: string; sent_message_id: number | null; source: string };
const snippet = (s: string, n = 40) => { const x = s.replace(/\s+/g, ' ').trim(); return x ? (x.length > n ? x.slice(0, n - 1) + '…' : x) : '(без подписи)'; };

export function listQueue(): { pending: Row[]; waiting: number; recent: Row[] } {
  const cols = 'id, caption, run_at, status, error, sent_message_id, source';
  return {
    pending: db.prepare(`SELECT ${cols} FROM scheduled_posts WHERE status IN ('pending','sending') ORDER BY run_at, id`).all() as any,
    waiting: Number((db.prepare(`SELECT COUNT(*) c FROM scheduled_posts WHERE status = 'draft'`).get() as any).c),
    recent: db.prepare(`SELECT ${cols} FROM scheduled_posts WHERE status IN ('sent','failed') ORDER BY id DESC LIMIT 5`).all() as any,
  };
}
export function cancelScheduled(id: number): boolean {
  return db.prepare(`UPDATE scheduled_posts SET status = 'cancelled' WHERE id = ? AND status IN ('draft','pending')`).run(id).changes > 0;
}
const getRow = (id: number) => db.prepare('SELECT * FROM scheduled_posts WHERE id = ?').get(id) as any;
const setPending = (id: number, runAt: number) =>
  db.prepare(`UPDATE scheduled_posts SET status = 'pending', run_at = ?, next_try = 0, attempts = 0, error = '', notified = 0 WHERE id = ? AND status IN ('draft','pending')`).run(runAt, id).changes > 0;

/** Admin-panel entry: photo comes as bytes, time as ms (UTC). */
export function addScheduledFromAdmin(photo: Buffer, caption: string, runAt: number): number {
  return Number(db.prepare(`INSERT INTO scheduled_posts (photo_blob, caption, run_at, status, source, created_at) VALUES (?, ?, ?, 'pending', 'admin', ?)`)
    .run(photo, caption.slice(0, 1024), runAt, Date.now()).lastInsertRowid);
}
/** "2026-11-29T20:30" from <input type=datetime-local>, interpreted as Asia/Yekaterinburg. Overflow (31.02, 24:00) is rejected. */
export function parseLocalInput(s: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]), hh = Number(m[4]), mi = Number(m[5]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || !validHM(hh, mi)) return null;
  const ts = fromLocal(y, mo - 1, d, hh, mi);
  const back = new Date(ts + TZ_OFFSET_MS);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || back.getUTCHours() !== hh || back.getUTCMinutes() !== mi) return null;
  return ts;
}

// ---------- publishing ----------
let ticking = false;
export async function runDue(ctx: Ctx, now = Date.now()): Promise<number> {
  if (ticking) return 0;
  ticking = true;
  let sent = 0;
  try {
    const notify = (text: string) => { const o = ctx.ownerId(); return o ? ctx.api('sendMessage', { chat_id: o, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } }) : null; };
    // a post stuck in "sending" (restart mid-publish) is NOT retried: it may already be in the channel
    for (const r of db.prepare(`SELECT id, caption FROM scheduled_posts WHERE status = 'sending' AND next_try < ?`).all(now - 5 * 60_000) as any[]) {
      db.prepare(`UPDATE scheduled_posts SET status = 'failed', error = 'прервано при публикации (перезапуск) — проверь канал' WHERE id = ?`).run(r.id);
      await reportError('schedule', `Пост #${r.id} прерван при публикации`, { alert: false }).catch(() => {});
      await notify(`⚠️ Пост #${r.id} «${h(snippet(r.caption))}» был прерван на публикации (перезапуск сервиса). Проверь канал — возможно, он уже вышел. Автоповтора нет, чтобы не было дубля.`);
    }
    const due = db.prepare(`SELECT * FROM scheduled_posts WHERE status = 'pending' AND run_at <= ? AND next_try <= ? ORDER BY run_at, id LIMIT 3`).all(now, now) as any[];
    for (const row of due) {
      const ch = ctx.getChannel();
      if (!ch || !ch.canPost) {
        if (!row.notified) {
          db.prepare('UPDATE scheduled_posts SET notified = 1 WHERE id = ?').run(row.id);
          await notify(`⏳ Пост #${row.id} пора публиковать, но канал не привязан или у бота нет права публикации. Он подождёт в очереди. Привяжи канал: /linkchannel @username`);
        }
        continue;
      }
      if (db.prepare(`UPDATE scheduled_posts SET status = 'sending', next_try = ? WHERE id = ? AND status = 'pending'`).run(now, row.id).changes !== 1) continue;
      const body: Record<string, unknown> = {
        chat_id: ch.id, photo: row.photo_blob ? new Uint8Array(row.photo_blob) : row.photo_file_id,
        reply_markup: { inline_keyboard: [[{ text: '🚀 Открыть Mini App', url: ctx.miniAppLink() }]] },
      };
      if (row.caption) { body.caption = row.caption; if (row.caption_entities) body.caption_entities = JSON.parse(row.caption_entities); }
      const res = await ctx.api('sendPhoto', body);
      if (res.ok) {
        const mid = Number(res.result.message_id);
        db.prepare(`UPDATE scheduled_posts SET status = 'sent', sent_message_id = ?, photo_blob = NULL, error = '' WHERE id = ?`).run(mid, row.id);
        ctx.savePost(ch.id, mid, 'art');
        sent++;
        const url = ctx.postUrl(ch, mid);
        await notify(`✅ Опубликован пост #${row.id}: ${url}`);
        try { ctx.onPublished?.({ kind: 'art', caption: row.caption, fileId: res.result.photo?.at(-1)?.file_id ?? (row.photo_blob ? undefined : row.photo_file_id), bytes: row.photo_blob ? new Uint8Array(row.photo_blob) : undefined, url }); }
        catch (e) { logError('schedule', e); }
      } else {
        const attempts = row.attempts + 1;
        const err = String(res.description || 'sendPhoto failed').slice(0, 300);
        if (attempts >= 3) {
          db.prepare(`UPDATE scheduled_posts SET status = 'failed', attempts = ?, error = ? WHERE id = ?`).run(attempts, err, row.id);
          await reportError('schedule', `Пост #${row.id} не опубликован: ${err}`, { alert: false }).catch(() => {});
          await notify(`❌ Пост #${row.id} не опубликован после 3 попыток: ${h(err)}`);
        } else db.prepare(`UPDATE scheduled_posts SET status = 'pending', attempts = ?, error = ?, next_try = ? WHERE id = ?`).run(attempts, err, now + 60_000, row.id);
      }
    }
  } finally { ticking = false; }
  return sent;
}
let timer: NodeJS.Timeout | null = null;
export function startScheduler(ctx: Ctx, everyMs = 20_000) {
  if (timer) return;
  timer = setInterval(() => runDue(ctx).catch(e => logError('schedule', e)), everyMs);
  timer.unref?.();
  runDue(ctx).catch(e => logError('schedule', e));
}
export function stopScheduler() {
  if (timer) { clearInterval(timer); timer = null; }
}

// ---------- owner dialogue (DM) ----------
const WHEN_HELP = 'Ответь на это сообщение временем (Екатеринбург, UTC+5):\n<code>21:30</code> · <code>завтра 18:00</code> · <code>30.11 12:00</code> · <code>через 2 часа</code>';
const presetKeyboard = (id: number) => ({
  inline_keyboard: [
    [{ text: '⚡ Сейчас', callback_data: `sch:${id}:now` }, { text: '⏱ Через 1 час', callback_data: `sch:${id}:+60` }],
    [{ text: '🌆 Сегодня 20:00', callback_data: `sch:${id}:t20` }, { text: '🌅 Завтра 12:00', callback_data: `sch:${id}:m12` }],
    [{ text: '🌙 Завтра 20:00', callback_data: `sch:${id}:m20` }, { text: '❌ Отмена', callback_data: `sch:${id}:x` }],
  ],
});
const cancelKeyboard = (id: number) => ({ inline_keyboard: [[{ text: '❌ Отменить публикацию', callback_data: `sch:${id}:x` }]] });
const scheduledText = (id: number, ts: number) => `✅ <b>Запланировано</b> · #${id}\n🕒 ${fmtLocal(ts)} (${TZ_NAME})`;
let lastGroup = '';

/** Owner sent a photo: store a draft and ask for the time. */
export async function onOwnerPhoto(m: any, ctx: Ctx): Promise<boolean> {
  if (!m.photo?.length) return false;
  const say = (text: string, extra: any = {}) => ctx.api('sendMessage', { chat_id: m.chat.id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra });
  if (m.media_group_id) { if (m.media_group_id === lastGroup) return true; lastGroup = m.media_group_id; }
  const caption = String(m.caption || '');
  if (caption.length > 1024) { await say('⚠️ Подпись длиннее 1024 символов — Telegram не примет. Сократи и пришли ещё раз.'); return true; }
  const fileId = m.photo[m.photo.length - 1].file_id;
  const id = Number(db.prepare(`INSERT INTO scheduled_posts (photo_file_id, caption, caption_entities, status, source, created_at) VALUES (?, ?, ?, 'draft', 'dm', ?)`)
    .run(fileId, caption, m.caption_entities ? JSON.stringify(m.caption_entities) : null, Date.now()).lastInsertRowid);
  const ch = ctx.getChannel();
  const warn = ch ? '' : '\n\n⚠️ Канал пока не привязан (/linkchannel @username) — пост будет ждать в очереди.';
  const r = await say(`🖼 <b>Арт принят</b> · #${id}\n${caption ? `«${h(snippet(caption, 80))}»\n` : 'Без подписи.\n'}\n<b>Когда опубликовать в канале?</b>\nВыбери кнопку или ${WHEN_HELP}${warn}`, { reply_markup: presetKeyboard(id), reply_to_message_id: m.message_id });
  if (r.ok) db.prepare('UPDATE scheduled_posts SET prompt_msg_id = ? WHERE id = ?').run(Number(r.result.message_id), id);
  return true;
}

/** /queue, /cancel N, and a typed time for the latest draft. */
export async function onOwnerText(m: any, ctx: Ctx, now = Date.now()): Promise<boolean> {
  const text = String(m.text || '').trim();
  const say = (t: string, extra: any = {}) => ctx.api('sendMessage', { chat_id: m.chat.id, text: t, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra });
  const cmd = text.split(/\s+/)[0].split('@')[0].toLowerCase();
  if (cmd === '/queue') {
    const q = listQueue();
    const lines = q.pending.map(r => `#${r.id} · ${r.run_at ? fmtLocal(r.run_at) : '—'}${r.status === 'sending' ? ' (публикуется)' : ''}${r.source === 'admin' ? ' · админка' : ''}\n   ${h(snippet(r.caption))}`);
    let out = `🗓 <b>Очередь публикаций</b> (${TZ_NAME})\n\n` + (lines.length ? lines.join('\n') : 'Пусто.');
    if (q.waiting) out += `\n\n🕓 Ждут выбора времени: ${q.waiting}`;
    if (q.recent.length) out += `\n\n<b>Недавние</b>\n` + q.recent.map(r => `${r.status === 'sent' ? '✅' : '❌'} #${r.id} · ${h(snippet(r.caption, 30))}${r.status === 'failed' ? ` — ${h(r.error)}` : ''}`).join('\n');
    out += '\n\nОтмена: /cancel &lt;номер&gt; или кнопка ниже.';
    const kb = q.pending.filter(r => r.status === 'pending').map(r => [{ text: `❌ Отменить #${r.id}`, callback_data: `sch:${r.id}:x` }]);
    await say(out, kb.length ? { reply_markup: { inline_keyboard: kb } } : {});
    return true;
  }
  if (cmd === '/cancel') {
    const id = Number(text.split(/\s+/)[1]);
    await say(id && cancelScheduled(id) ? `❌ Пост #${id} отменён.` : 'Не нашёл такой пост в очереди. Смотри /queue.');
    return true;
  }
  if (text.startsWith('/')) return false;
  // a typed time: reply to the prompt, or the most recent draft (last 2 hours)
  let row: any = null;
  if (m.reply_to_message?.message_id) row = db.prepare(`SELECT * FROM scheduled_posts WHERE prompt_msg_id = ? AND status IN ('draft','pending')`).get(m.reply_to_message.message_id);
  const replied = !!row;
  if (!row) row = db.prepare(`SELECT * FROM scheduled_posts WHERE status = 'draft' AND created_at > ? ORDER BY id DESC LIMIT 1`).get(now - 2 * 3_600_000);
  if (!row) return false;
  const when = parseWhen(text, now);
  if (when == null) { if (replied) await say(`🤔 Не понял время. ${WHEN_HELP}`); return replied; }
  if (!setPending(row.id, when)) return false;
  await say(when <= now + 1000 ? `⚡ Публикую пост #${row.id} сейчас…` : scheduledText(row.id, when), when <= now + 1000 ? {} : { reply_markup: cancelKeyboard(row.id) });
  if (when <= now + 1000) await runDue(ctx, now);
  return true;
}

/** Inline buttons sch:<id>:<code>. */
export async function onScheduleCallback(q: any, ctx: Ctx, now = Date.now()): Promise<boolean> {
  const m = /^sch:(\d+):([\w+]+)$/.exec(q.data || '');
  if (!m) return false;
  const id = Number(m[1]), code = m[2];
  const chat_id = q.message?.chat?.id, message_id = q.message?.message_id;
  const answer = (text: string) => ctx.api('answerCallbackQuery', { callback_query_id: q.id, text });
  const edit = (text: string, reply_markup?: unknown) => chat_id ? ctx.api('editMessageText', { chat_id, message_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...(reply_markup ? { reply_markup } : {}) }) : null;
  const row = getRow(id);
  if (!row) { await answer('Пост не найден'); return true; }
  if (code === 'x') {
    const ok = cancelScheduled(id);
    await answer(ok ? 'Отменено' : 'Уже нельзя отменить');
    if (ok) await edit(`❌ Пост #${id} отменён.`);
    return true;
  }
  if (!['draft', 'pending'].includes(row.status)) { await answer('Пост уже обработан'); return true; }
  const when = presetTime(code, now);
  if (when == null || !setPending(id, when)) { await answer('Не получилось'); return true; }
  await answer(when <= now ? 'Публикую…' : 'Запланировано ✅');
  if (when <= now) { await edit(`⚡ Публикую пост #${id} сейчас…`); await runDue(ctx, now); }
  else await edit(scheduledText(id, when), cancelKeyboard(id));
  return true;
}

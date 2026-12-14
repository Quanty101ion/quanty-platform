/**
 * Art commissions from the Telegram Mini App. No payment.
 * A verified user picks a kind, a plain-text description (no HTML, up to 1000 characters)
 * and an optional reference link. At most ART_ORDER_MAX_OPEN rows in status new|accepted,
 * and at most ART_ORDER_RATE_MAX creates per ART_ORDER_RATE_WINDOW_MS.
 */
import { db } from './db.ts';
import { blockedHost, readEnvInt } from './net.ts';
import { h } from './format.ts';
import { hit } from './ratelimit.ts';

// Table art_orders is migration v6. publish.ts calls migrate() after published_arts exists.
// Do not call migrate() from this module: v2 indexes published_arts, which is created in publish.ts.

export const ART_KINDS = [
  { id: 'portrait', title: 'Портрет' },
  { id: 'full', title: 'В полный рост' },
  { id: 'scene', title: 'Сцена' },
  { id: 'chibi', title: 'Чиби' },
  { id: 'sticker', title: 'Стикер' },
  { id: 'other', title: 'Другое' },
] as const;

export type ArtKindId = typeof ART_KINDS[number]['id'];
const KIND_IDS = new Set<string>(ART_KINDS.map(k => k.id));

export const ORDER_ACTIONS = ['accept', 'reject', 'done'] as const;
export type OrderAction = typeof ORDER_ACTIONS[number];

const DESC_MIN = 5;
const DESC_MAX = 1000;
const REF_MAX = 500;
const OPEN = `('new', 'accepted')`;

export type ArtOrder = {
  id: number;
  user_id: number;
  user_name: string;
  kind: string;
  description: string;
  ref_url: string;
  status: 'new' | 'accepted' | 'rejected' | 'done';
  created_at: number;
  updated_at: number;
};

export type OrderPublic = {
  id: number;
  kind: string;
  description: string;
  refUrl: string;
  status: ArtOrder['status'];
  createdAt: number;
  updatedAt: number;
};

export type OrderAdmin = OrderPublic & { userId: number; userName: string };

function limits() {
  return {
    maxOpen: readEnvInt('ART_ORDER_MAX_OPEN', 3, 1, 50),
    rateMax: readEnvInt('ART_ORDER_RATE_MAX', 3, 1, 1000),
    rateWindowMs: readEnvInt('ART_ORDER_RATE_WINDOW_MS', 3_600_000, 1_000, 86_400_000),
  };
}

const INTAKE_KEY = 'orders.accepting';
/** Shown to customers while intake is closed (RU first, then EN). */
export const ORDERS_CLOSED_TEXT = '⛔ Заказы временно не принимаются\n🇬🇧 Orders are temporarily closed';

/**
 * Whether new art orders are accepted. Stored in kv so it survives restarts.
 * Default (no row yet, e.g. right after the deploy): CLOSED.
 */
export function ordersAccepting(): boolean {
  try {
    const r = db.prepare('SELECT v FROM kv WHERE k = ?').get(INTAKE_KEY) as { v: string } | undefined;
    return r?.v === '1';
  } catch { return false; }
}
export function setOrdersAccepting(open: boolean): boolean {
  db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(INTAKE_KEY, open ? '1' : '0');
  return ordersAccepting();
}
export function ordersIntakeStatus() {
  return { accepting: ordersAccepting() };
}

export function orderLimits() {
  return limits();
}

export function kindTitle(id: string): string {
  return ART_KINDS.find(k => k.id === id)?.title || id;
}

export function statusTitle(status: string): string {
  if (status === 'new') return 'новый';
  if (status === 'accepted') return 'принят';
  if (status === 'rejected') return 'отклонён';
  if (status === 'done') return 'готов';
  return status;
}

export function toPublic(o: ArtOrder): OrderPublic {
  return {
    id: o.id,
    kind: o.kind,
    description: o.description,
    refUrl: o.ref_url,
    status: o.status,
    createdAt: o.created_at,
    updatedAt: o.updated_at,
  };
}

export function toAdmin(o: ArtOrder): OrderAdmin {
  return { ...toPublic(o), userId: o.user_id, userName: o.user_name };
}

const HTMLISH = /[<>]|<(?:\/?[a-z!]|!--)|&(?:#\d+|#x[\da-f]+|lt|gt|amp);/i;

/** Plain text only. Tags, angle brackets and the entities that hide them are refused. */
export function cleanDescription(raw: unknown): { ok: true; text: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: 'Нужно описание' };
  const stripped = raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    .replace(/\r\n?/g, '\n')
    .trim();
  if (stripped.length > DESC_MAX) return { ok: false, error: `Слишком длинно: максимум ${DESC_MAX} символов (сейчас ${stripped.length}).` };
  if (HTMLISH.test(stripped)) return { ok: false, error: 'HTML нельзя — только обычный текст.' };
  const text = stripped.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ');
  if (text.length < DESC_MIN) return { ok: false, error: `Опиши заказ хотя бы в ${DESC_MIN} символов.` };
  return { ok: true, text };
}

/** Optional reference. Empty is fine. http(s) only, no credentials, no private hosts. The URL is stored, not fetched. */
export function normalizeRefUrl(raw: unknown): { ok: true; url: string } | { ok: false; error: string } {
  if (raw == null || raw === '') return { ok: true, url: '' };
  if (typeof raw !== 'string') return { ok: false, error: 'Ссылка должна быть строкой' };
  const s = raw.trim();
  if (!s) return { ok: true, url: '' };
  if (s.length > REF_MAX) return { ok: false, error: 'Ссылка слишком длинная' };
  if (/[\s<>]/.test(s)) return { ok: false, error: 'Некорректная ссылка' };
  let url: URL;
  try { url = new URL(s); } catch { return { ok: false, error: 'Некорректная ссылка' }; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, error: 'Нужна ссылка http или https' };
  if (url.username || url.password) return { ok: false, error: 'Некорректная ссылка' };
  if (blockedHost(url.hostname)) return { ok: false, error: 'Такой адрес нельзя' };
  return { ok: true, url: url.href };
}

export function getOrder(id: number): ArtOrder | undefined {
  return db.prepare('SELECT * FROM art_orders WHERE id = ?').get(id) as ArtOrder | undefined;
}

export function listMyOrders(userId: number, limit = 50): ArtOrder[] {
  return db.prepare('SELECT * FROM art_orders WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId, limit) as ArtOrder[];
}

export function listOrders(limit = 50): ArtOrder[] {
  return db.prepare(`SELECT * FROM art_orders ORDER BY CASE status WHEN 'new' THEN 0 WHEN 'accepted' THEN 1 ELSE 2 END, id DESC LIMIT ?`).all(limit) as ArtOrder[];
}

export type OrderResult = { ok: true; order: ArtOrder } | { ok: false; status: number; error: string };

export function createOrder(input: {
  userId: number;
  userName: string;
  kind: string;
  description: unknown;
  refUrl?: unknown;
  now?: number;
}): OrderResult {
  // Server-side intake switch: closed intake never creates an order, whatever the client sends.
  if (!ordersAccepting()) return { ok: false, status: 403, error: ORDERS_CLOSED_TEXT };
  const userId = input.userId;
  if (!Number.isSafeInteger(userId) || userId <= 0) return { ok: false, status: 400, error: 'Некорректный пользователь' };
  if (!KIND_IDS.has(input.kind)) return { ok: false, status: 400, error: 'Выбери тип арта' };
  const desc = cleanDescription(input.description);
  if (!desc.ok) return { ok: false, status: 400, error: desc.error };
  const ref = normalizeRefUrl(input.refUrl);
  if (!ref.ok) return { ok: false, status: 400, error: ref.error };
  const now = input.now ?? Date.now();
  const lim = limits();
  const name = String(input.userName || '').slice(0, 80);
  db.exec('BEGIN IMMEDIATE');
  try {
    const open = Number((db.prepare(`SELECT COUNT(*) c FROM art_orders WHERE user_id = ? AND status IN ${OPEN}`).get(userId) as { c: number }).c);
    if (open >= lim.maxOpen) {
      db.exec('ROLLBACK');
      return { ok: false, status: 429, error: `Лимит: не больше ${lim.maxOpen} открытых заказов.` };
    }
    const rate = hit(`order:user:${userId}`, lim.rateMax, lim.rateWindowMs, now);
    if (!rate.ok) {
      db.exec('ROLLBACK');
      return { ok: false, status: 429, error: `Слишком часто. Подожди ${rate.retryAfterSec} с.` };
    }
    const id = Number(db.prepare(
      `INSERT INTO art_orders (user_id, user_name, kind, description, ref_url, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'new', ?, ?)`,
    ).run(userId, name, input.kind, desc.text, ref.url, now, now).lastInsertRowid);
    db.exec('COMMIT');
    const order = getOrder(id);
    if (!order) return { ok: false, status: 500, error: 'Не удалось сохранить заказ' };
    return { ok: true, order };
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* already closed */ }
    throw e;
  }
}

/** Owner decision. accept only from new; reject and done from new or accepted. Terminal rows stay put. */
export function setOrderStatus(id: number, action: OrderAction, now = Date.now()): ArtOrder | null {
  if (!ORDER_ACTIONS.includes(action) || !Number.isSafeInteger(id) || id <= 0) return null;
  const next = action === 'accept' ? 'accepted' : action === 'reject' ? 'rejected' : 'done';
  const from = action === 'accept' ? ['new'] : ['new', 'accepted'];
  const placeholders = from.map(() => '?').join(', ');
  const changed = db.prepare(`UPDATE art_orders SET status = ?, updated_at = ? WHERE id = ? AND status IN (${placeholders})`).run(next, now, id, ...from);
  if (!changed.changes) return null;
  return getOrder(id) ?? null;
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

export function orderOwnerHtml(o: ArtOrder): string {
  const ref = o.ref_url ? `\n🔗 ${h(o.ref_url)}` : '';
  return `🎨 <b>Заказ арта</b> · #${o.id}\nТип: <b>${h(kindTitle(o.kind))}</b>\n«${h(clip(o.description, 700))}»${ref}\n\n👤 ${h(o.user_name || 'аноним')} · <code>${o.user_id}</code>\nСтатус: <b>${h(statusTitle(o.status))}</b>`;
}

export function orderUserHtml(o: ArtOrder): string {
  const head = o.status === 'accepted' ? `✅ <b>Заказ #${o.id} принят</b>`
    : o.status === 'rejected' ? `🙏 <b>Заказ #${o.id} отклонён</b>`
    : o.status === 'done' ? `🎨 <b>Заказ #${o.id} готов</b>`
    : `🎨 <b>Заказ #${o.id}</b>`;
  const tail = o.status === 'accepted' ? '\n\nКванти возьмёт его в работу.'
    : o.status === 'rejected' ? '\n\nВ этот раз не получится. Когда освободится место, можно прислать другой.'
    : o.status === 'done' ? '\n\nЗаказ отмечен готовым.'
    : '';
  return `${head}\n${h(kindTitle(o.kind))}\n«${h(clip(o.description, 300))}»${tail}`;
}

export function ordersListHtml(limit = 20): string {
  const rows = listOrders(limit);
  if (!rows.length) return '🎨 <b>Заказы арта</b>\n\nПока пусто.';
  const lines = rows.map(o => {
    const ref = o.ref_url ? `\n🔗 ${h(o.ref_url)}` : '';
    return `<b>#${o.id}</b> · ${h(kindTitle(o.kind))} · ${h(statusTitle(o.status))}\n${h(clip(o.description, 180))}${ref}\n👤 ${h(o.user_name || '—')} · <code>${o.user_id}</code>`;
  });
  return `🎨 <b>Заказы арта</b>\n\n${lines.join('\n\n')}`.slice(0, 4000);
}

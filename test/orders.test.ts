import { after, test } from 'node:test';
import assert from 'node:assert';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

process.env.DATA_DIR = '/tmp/quanty-test-orders-' + process.pid;
process.env.ADMIN_TOKEN = 'admin-token-test';
process.env.PUBLISH_KEY = 'publish-key-test';
process.env.LAPTOP_KEY = 'laptop-key-test';
process.env.TELEGRAM_WEBHOOK_SECRET = 'webhook-secret-test';
process.env.TELEGRAM_BOT_TOKEN = '123:TEST';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.ART_ORDER_MAX_OPEN = '3';
process.env.ART_ORDER_RATE_MAX = '100';
process.env.ART_ORDER_RATE_WINDOW_MS = '3600000';
process.env.RATE_LIMIT_HTTP_BURST_MAX = '500';
process.env.RATE_LIMIT_IP_PER_MIN = '5000';
process.env.RATE_LIMIT_HTTP_USER_PER_MIN = '5000';
process.env.MONITOR_ALERTS = '0';
process.env.BACKUP_ENABLED = '0';
process.env.NET_RETRY_ATTEMPTS = '1';

await import('../src/publish.ts');
const orders = await import('../src/orders.ts');
const { db } = await import('../src/db.ts');
const { resetLimits } = await import('../src/ratelimit.ts');
const { buildReplies, UNKNOWN_PUBLIC } = await import('../src/telegram.ts');

const OWNER = 6346641244;
const DESC = 'Кванти на крыше ночного города, неоновый дождь';

function wipe() {
  db.exec('DELETE FROM art_orders');
  resetLimits();
  orders.setOrdersAccepting(true); // intake is CLOSED by default; these tests exercise open intake
}
function make(userId: number, extra: Partial<{ kind: string; description: string; refUrl: string; now: number }> = {}) {
  return orders.createOrder({
    userId,
    userName: 'Ann',
    kind: extra.kind ?? 'portrait',
    description: extra.description ?? DESC,
    refUrl: extra.refUrl,
    now: extra.now,
  });
}

test('create stores plain text, kind and an optional public reference', () => {
  wipe();
  const badHtml = make(11, { description: 'Привет <b>мир</b>' });
  assert.strictEqual(badHtml.ok, false);
  if (!badHtml.ok) assert.match(badHtml.error, /HTML/);
  assert.strictEqual((db.prepare('SELECT COUNT(*) c FROM art_orders').get() as { c: number }).c, 0);
  assert.strictEqual(make(11, { description: 'a'.repeat(1001) }).ok, false);
  assert.strictEqual(make(11, { description: 'мало' }).ok, false);
  assert.strictEqual(make(11, { kind: 'poster' }).ok, false);
  assert.strictEqual(make(11, { refUrl: 'javascript:alert(1)' }).ok, false);
  assert.strictEqual(make(11, { refUrl: 'http://127.0.0.1/a.png' }).ok, false);
  assert.strictEqual(make(11, { refUrl: 'https://user:pw@example.com/a' }).ok, false);
  const ok = make(11, { description: 'a'.repeat(1000), refUrl: 'https://example.com/ref?q=1' });
  assert.strictEqual(ok.ok, true);
  if (!ok.ok) return;
  assert.strictEqual(ok.order.description, 'a'.repeat(1000));
  assert.strictEqual(ok.order.kind, 'portrait');
  assert.strictEqual(ok.order.status, 'new');
  assert.strictEqual(ok.order.ref_url, 'https://example.com/ref?q=1');
  assert.strictEqual(ok.order.user_id, 11);
  const amp = make(12, { description: 'Tom & Jerry на луне' });
  assert.strictEqual(amp.ok, true);
  if (amp.ok) assert.strictEqual(amp.order.description, 'Tom & Jerry на луне');
  assert.deepStrictEqual(orders.listMyOrders(11).map(o => o.user_id), [11]);
  assert.ok(!orders.toPublic(ok.order).hasOwnProperty('userId'));
});

test('open-order cap is 3; a rejected order frees a slot, an accepted one does not', () => {
  wipe();
  process.env.ART_ORDER_MAX_OPEN = '3';
  process.env.ART_ORDER_RATE_MAX = '100';
  for (let i = 0; i < 3; i++) {
    const r = make(21, { description: DESC + ' вариант ' + i });
    assert.strictEqual(r.ok, true, String(i));
  }
  const blocked = make(21, { description: DESC + ' четвёртый' });
  assert.strictEqual(blocked.ok, false);
  if (!blocked.ok) {
    assert.strictEqual(blocked.status, 429);
    assert.match(blocked.error, /3 открытых/);
  }
  assert.strictEqual(make(22, { description: DESC + ' другой человек' }).ok, true);
  const first = orders.listMyOrders(21)[0];
  assert.ok(orders.setOrderStatus(first.id, 'reject'));
  const again = make(21, { description: DESC + ' после отказа' });
  assert.strictEqual(again.ok, true);
  if (!again.ok) return;
  assert.ok(orders.setOrderStatus(again.order.id, 'accept'));
  const still = make(21, { description: DESC + ' всё ещё три' });
  assert.strictEqual(still.ok, false);
  if (!still.ok) assert.match(still.error, /открытых/);
});

test('create rate limit is per user and does not depend on the open-order cap', () => {
  wipe();
  process.env.ART_ORDER_MAX_OPEN = '10';
  process.env.ART_ORDER_RATE_MAX = '2';
  const now = 1_700_000_000_000;
  assert.strictEqual(make(31, { description: DESC + ' раз', now }).ok, true);
  assert.strictEqual(make(31, { description: DESC + ' два', now: now + 1 }).ok, true);
  const third = make(31, { description: DESC + ' три', now: now + 2 });
  assert.strictEqual(third.ok, false);
  if (!third.ok) {
    assert.strictEqual(third.status, 429);
    assert.match(third.error, /Слишком часто/);
  }
  assert.strictEqual(make(32, { description: DESC + ' чужой', now: now + 3 }).ok, true);
  process.env.ART_ORDER_MAX_OPEN = '3';
  process.env.ART_ORDER_RATE_MAX = '100';
});

test('status moves new → accepted → done, and a finished order cannot change again', () => {
  wipe();
  const created = make(41, { description: 'Tom & Jerry, крупный план' });
  assert.strictEqual(created.ok, true);
  if (!created.ok) return;
  const id = created.order.id;
  assert.strictEqual(orders.setOrderStatus(id, 'accept')?.status, 'accepted');
  assert.strictEqual(orders.setOrderStatus(id, 'accept'), null);
  assert.strictEqual(orders.setOrderStatus(id, 'done')?.status, 'done');
  assert.strictEqual(orders.setOrderStatus(id, 'reject'), null);
  const direct = make(41, { description: 'Второй заказ, сразу готов' });
  assert.strictEqual(direct.ok, true);
  if (!direct.ok) return;
  assert.strictEqual(orders.setOrderStatus(direct.order.id, 'done')?.status, 'done');
  const drop = make(41, { description: 'Третий заказ, отказ' });
  assert.strictEqual(drop.ok, true);
  if (!drop.ok) return;
  assert.strictEqual(orders.setOrderStatus(drop.order.id, 'reject')?.status, 'rejected');
  assert.strictEqual(orders.setOrderStatus(999999, 'accept'), null);
});

test('/orders is owner-only; buttons accept, reject and done, and the customer is told', () => {
  wipe();
  const created = make(51, { description: 'Tom & Jerry на крыше', refUrl: 'https://example.com/ref' });
  assert.strictEqual(created.ok, true);
  if (!created.ok) return;
  const id = created.order.id;
  const unknown = `🤔 ${UNKNOWN_PUBLIC}`;
  const stranger = buildReplies({ message: { text: '/orders', chat: { id: 51 }, from: { id: 51 } } }, 'https://ex.test').filter(c => !c.optional);
  assert.strictEqual(stranger[0].text, unknown);
  const list = buildReplies({ message: { text: '/orders', chat: { id: OWNER }, from: { id: OWNER } } }, 'https://ex.test').filter(c => !c.optional);
  assert.match(String(list[0].text), /Tom &amp; Jerry/);
  assert.match(String(list[0].text), /https:\/\/example\.com\/ref/);
  assert.doesNotMatch(String(list[0].text), /<script/);
  const cb = (uid: number, data: string) => ({ callback_query: { id: 'q' + data, data, from: { id: uid }, message: { chat: { id: OWNER }, message_id: 9 } } });
  const denied = buildReplies(cb(51, `order:${id}:accept`), 'https://ex.test');
  assert.strictEqual(denied.length, 1);
  assert.strictEqual(orders.getOrder(id)?.status, 'new');
  const accepted = buildReplies(cb(OWNER, `order:${id}:accept`), 'https://ex.test');
  assert.strictEqual(orders.getOrder(id)?.status, 'accepted');
  const labels = (accepted.find(c => c.method === 'editMessageText') as any).reply_markup.inline_keyboard.flat().map((b: any) => b.text);
  assert.deepStrictEqual(labels, ['Отклонить', 'Готово']);
  const note = accepted.find(c => c.method === 'sendMessage' && c.chat_id === 51) as any;
  assert.ok(note);
  assert.match(note.text, /принят/);
  assert.match(note.text, /Tom &amp; Jerry/);
  assert.strictEqual(note.optional, true);
  assert.match(String(buildReplies(cb(OWNER, `order:${id}:accept`), 'https://ex.test')[0].text), /Уже обработано/);
  const done = buildReplies(cb(OWNER, `order:${id}:done`), 'https://ex.test');
  assert.strictEqual(orders.getOrder(id)?.status, 'done');
  assert.match(String(done.find(c => c.chat_id === 51 && c.method === 'sendMessage')?.text), /готов/);
  assert.deepStrictEqual((done.find(c => c.method === 'editMessageText') as any).reply_markup.inline_keyboard, []);
});

test('Mini App tab is public and offers the same art kinds', () => {
  const html = readFileSync(new URL('../public/app.html', import.meta.url), 'utf8');
  assert.match(html, /id="tab-order"/);
  assert.match(html, /data-i18n="order.title"/);
  assert.match(html, /data-tab="order"><i data-px="spark"><\/i><span data-i18n="nav.order">/);
  const btn = html.match(/<button data-tab="order"[^>]*>/)?.[0] || '';
  assert.ok(btn && !btn.includes('owner'));
  assert.match(html, /id="tab-gallery"/);
  assert.match(html, /id="tab-vote"/);
  assert.match(html, /id="tab-profile"/);
  assert.match(html, /id="adminOrders"/);
  for (const k of orders.ART_KINDS) assert.match(html, new RegExp(`value="${k.id}"`));
  assert.match(readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), /id="adminOrders"/);
});

const { server } = await import('../src/server.ts');
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
const port = (server.address() as { port: number }).port;
const base = `http://127.0.0.1:${port}`;

type Sent = { method: string; chat_id?: number; text?: string; buttons: string[] };
const sent: Sent[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input);
  if (url.includes('api.telegram.org')) {
    const method = url.split('/').pop() || '';
    let body: any = {};
    try { body = JSON.parse(String(init?.body || '{}')); } catch { body = {}; }
    const buttons = (body.reply_markup?.inline_keyboard || []).flat().map((b: any) => String(b.text));
    sent.push({ method, chat_id: body.chat_id, text: body.text, buttons });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return realFetch(input, init);
}) as typeof fetch;

after(() => new Promise<void>(resolve => {
  globalThis.fetch = realFetch;
  server.closeAllConnections?.();
  server.close(() => resolve());
}));

function sign(id: number, name = 'Ann') {
  const fields = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: name }) };
  const dc = Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update('123:TEST').digest();
  const hash = createHmac('sha256', secret).update(dc).digest('hex');
  return new URLSearchParams({ ...fields, hash }).toString();
}
async function api(path: string, opts: RequestInit = {}) {
  const res = await fetch(base + path, opts);
  const text = await res.text();
  let body: any = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
  return { status: res.status, body };
}
const hdr = (init: string, extra: Record<string, string> = {}) => ({ 'content-type': 'application/json', 'x-telegram-init-data': init, ...extra });

test('HTTP: only a verified Mini App user can create and see their own orders', async () => {
  wipe();
  sent.length = 0;
  const stranger = sign(61, 'Ann');
  const other = sign(62, 'Bob');
  const owner = sign(OWNER, 'Quanty');
  assert.strictEqual((await api('/api/orders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'scene', description: DESC }) })).status, 401);
  const tampered = stranger.replace(/61/, '63');
  assert.strictEqual((await api('/api/orders', { method: 'POST', headers: hdr(tampered), body: JSON.stringify({ kind: 'scene', description: DESC }) })).status, 401);
  assert.strictEqual((await api('/api/orders', { headers: hdr(stranger) })).status, 200);
  const created = await api('/api/orders', { method: 'POST', headers: hdr(stranger), body: JSON.stringify({ kind: 'scene', description: DESC + ' для Анны', refUrl: 'https://example.com/a.png' }) });
  assert.strictEqual(created.status, 200);
  assert.strictEqual(created.body.order.kind, 'scene');
  assert.strictEqual(created.body.order.status, 'new');
  assert.strictEqual(created.body.order.refUrl, 'https://example.com/a.png');
  assert.strictEqual(created.body.order.userId, undefined);
  const html = await api('/api/orders', { method: 'POST', headers: hdr(stranger), body: JSON.stringify({ kind: 'scene', description: '<img src=x onerror=alert(1)> длинное описание заказа' }) });
  assert.strictEqual(html.status, 400);
  assert.match(html.body.error, /HTML/);
  const mine = await api('/api/orders', { headers: hdr(stranger) });
  assert.strictEqual(mine.body.orders.length, 1);
  assert.strictEqual(mine.body.orders[0].description, DESC + ' для Анны');
  const theirs = await api('/api/orders', { headers: hdr(other) });
  assert.deepStrictEqual(theirs.body.orders, []);
  const note = sent.find(s => s.method === 'sendMessage' && s.chat_id === OWNER);
  assert.ok(note);
  assert.deepStrictEqual(note!.buttons, ['Принять', 'Отклонить', 'Готово']);
  assert.match(note!.text || '', /для Анны/);
  assert.strictEqual((await api('/api/admin/orders', { headers: hdr(stranger) })).status, 403);
  assert.strictEqual((await api('/api/admin/orders/' + created.body.order.id + '/accept', { method: 'POST', headers: hdr(stranger) })).status, 403);
  const adminList = await api('/api/admin/orders', { headers: hdr(owner) });
  assert.strictEqual(adminList.status, 200);
  assert.strictEqual(adminList.body.orders[0].userId, 61);
  sent.length = 0;
  const decided = await api('/api/admin/orders/' + created.body.order.id + '/reject', { method: 'POST', headers: { authorization: 'Bearer admin-token-test' } });
  assert.strictEqual(decided.status, 200);
  assert.strictEqual(decided.body.order.status, 'rejected');
  const userNote = sent.find(s => s.method === 'sendMessage' && s.chat_id === 61);
  assert.ok(userNote);
  assert.match(userNote!.text || '', /отклон/);
  const afterReject = await api('/api/orders', { headers: hdr(stranger) });
  assert.strictEqual(afterReject.body.orders[0].status, 'rejected');
  const again = await api('/api/admin/orders/' + created.body.order.id + '/done', { method: 'POST', headers: hdr(owner) });
  assert.strictEqual(again.status, 404);
});

test('intake switch: closed by default, persisted in kv, blocks creation on the server', () => {
  wipe();
  db.prepare('DELETE FROM kv WHERE k = ?').run('orders.accepting');
  assert.strictEqual(orders.ordersAccepting(), false, 'default after deploy is closed');
  const closed = make(71, { description: DESC + ' при закрытом приёме' });
  assert.strictEqual(closed.ok, false);
  if (!closed.ok) {
    assert.strictEqual(closed.status, 403);
    assert.match(closed.error, /Заказы временно не принимаются/);
    assert.match(closed.error, /Orders are temporarily closed/);
  }
  assert.strictEqual((db.prepare('SELECT COUNT(*) c FROM art_orders').get() as { c: number }).c, 0);
  assert.strictEqual(orders.setOrdersAccepting(true), true);
  assert.strictEqual((db.prepare('SELECT v FROM kv WHERE k = ?').get('orders.accepting') as { v: string }).v, '1');
  assert.strictEqual(make(71, { description: DESC + ' при открытом приёме' }).ok, true);
  assert.strictEqual(orders.setOrdersAccepting(false), false);
  assert.strictEqual(make(72, { description: DESC + ' снова закрыто' }).ok, false);
});

test('bot: owner /orders shows the intake switch; only the owner can flip it; customers get the closed notice', () => {
  wipe();
  orders.setOrdersAccepting(false);
  const msg = (id: number, text: string) => ({ message: { text, chat: { id, type: 'private' }, from: { id } } });
  const list = buildReplies(msg(OWNER, '/orders'), 'https://ex.test').filter(c => !c.optional);
  assert.match(String(list[0].text), /Приём заказов: закрыт/);
  const kb = (list[0] as any).reply_markup.inline_keyboard.flat();
  assert.strictEqual(kb[0].callback_data, 'ordersintake:open');
  assert.match(kb[0].text, /закрыт/);
  const cb = (uid: number, data: string) => ({ callback_query: { id: 'q' + data, data, from: { id: uid }, message: { chat: { id: OWNER }, message_id: 9 } } });
  buildReplies(cb(71, 'ordersintake:open'), 'https://ex.test');
  assert.strictEqual(orders.ordersAccepting(), false, 'stranger cannot open intake');
  const opened = buildReplies(cb(OWNER, 'ordersintake:open'), 'https://ex.test');
  assert.strictEqual(orders.ordersAccepting(), true);
  assert.match(String((opened.find(c => c.method === 'editMessageText') as any).text), /Приём заказов: открыт/);
  assert.strictEqual(((opened.find(c => c.method === 'editMessageText') as any).reply_markup.inline_keyboard.flat()[0]).callback_data, 'ordersintake:close');
  buildReplies(cb(OWNER, 'ordersintake:close'), 'https://ex.test');
  assert.strictEqual(orders.ordersAccepting(), false);
  for (const text of ['/order', '/zakaz', 'хочу заказать арт', 'Заказ', 'order art']) {
    const r = buildReplies(msg(71, text), 'https://ex.test').filter(c => !c.optional);
    assert.match(String(r[0].text), /Заказы временно не принимаются/, text);
    assert.match(String(r[0].text), /Orders are temporarily closed/, text);
  }
  assert.strictEqual((db.prepare('SELECT COUNT(*) c FROM art_orders').get() as { c: number }).c, 0);
  orders.setOrdersAccepting(true);
  const openReply = buildReplies(msg(71, '/order'), 'https://ex.test').filter(c => !c.optional);
  assert.match(String(openReply[0].text), /Mini App/);
});

test('Mini App order tab has the closed notice; admin cards have the intake switch', () => {
  const html = readFileSync(new URL('../public/app.html', import.meta.url), 'utf8');
  assert.match(html, /id="orderClosed"/);
  assert.match(html, /Заказы временно не принимаются/);
  assert.match(html, /Orders are temporarily closed/);
  assert.match(html, /\/api\/orders\/status/);
  assert.match(html, /id="ordersIntake"/);
  const dash = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(dash, /id="ordersIntake"/);
  assert.match(readFileSync(new URL('../public/orders-admin.js', import.meta.url), 'utf8'), /\/api\/admin\/orders\/intake/);
});

test('HTTP: intake status is public, closed intake refuses POST /api/orders, admin switch is owner-only', async () => {
  wipe();
  orders.setOrdersAccepting(false);
  const stranger = sign(81, 'Ann');
  const owner = sign(OWNER, 'Quanty');
  const st = await api('/api/orders/status');
  assert.strictEqual(st.status, 200);
  assert.strictEqual(st.body.accepting, false);
  const refused = await api('/api/orders', { method: 'POST', headers: hdr(stranger), body: JSON.stringify({ kind: 'scene', description: DESC + ' закрыто' }) });
  assert.strictEqual(refused.status, 403);
  assert.match(refused.body.error, /Заказы временно не принимаются/);
  assert.strictEqual((db.prepare('SELECT COUNT(*) c FROM art_orders').get() as { c: number }).c, 0);
  const mine = await api('/api/orders', { headers: hdr(stranger) });
  assert.strictEqual(mine.body.accepting, false);
  assert.strictEqual((await api('/api/admin/orders/intake')).status, 403);
  assert.strictEqual((await api('/api/admin/orders/intake', { headers: hdr(stranger) })).status, 403);
  assert.strictEqual((await api('/api/admin/orders/intake', { method: 'POST', headers: hdr(stranger), body: JSON.stringify({ accepting: true }) })).status, 403);
  assert.strictEqual(orders.ordersAccepting(), false);
  const bad = await api('/api/admin/orders/intake', { method: 'POST', headers: hdr(owner), body: JSON.stringify({ accepting: 'yes' }) });
  assert.strictEqual(bad.status, 400);
  const opened = await api('/api/admin/orders/intake', { method: 'POST', headers: hdr(owner), body: JSON.stringify({ accepting: true }) });
  assert.strictEqual(opened.status, 200);
  assert.strictEqual(opened.body.accepting, true);
  assert.strictEqual((await api('/api/orders/status')).body.accepting, true);
  const ok = await api('/api/orders', { method: 'POST', headers: hdr(stranger), body: JSON.stringify({ kind: 'scene', description: DESC + ' открыто' }) });
  assert.strictEqual(ok.status, 200);
  const closedByDash = await api('/api/admin/orders/intake', { method: 'POST', headers: { authorization: 'Bearer admin-token-test', 'content-type': 'application/json' }, body: JSON.stringify({ accepting: false }) });
  assert.strictEqual(closedByDash.status, 200);
  assert.strictEqual(closedByDash.body.accepting, false);
  const refused2 = await api('/api/orders', { method: 'POST', headers: hdr(stranger), body: JSON.stringify({ kind: 'scene', description: DESC + ' снова закрыто' }) });
  assert.strictEqual(refused2.status, 403);
  const adminGet = await api('/api/admin/orders/intake', { headers: { authorization: 'Bearer admin-token-test' } });
  assert.strictEqual(adminGet.body.accepting, false);
});

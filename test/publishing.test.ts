import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.TELEGRAM_BOT_TOKEN = '999:TEST';
process.env.MONITOR_ALERTS = '0'; // owner alerts would call the real Bot API
process.env.DATA_DIR = '/tmp/quanty-test-publishing-' + process.pid;

const OWNER = 6346641244;
const CH = -1004428564359;
const ch = await import('../src/channel.ts');
const pub = await import('../src/publish.ts');
const queue = await import('../src/artqueue.ts');
const meta = await import('../src/artmeta.ts');
const { db } = await import('../src/db.ts');

const jpeg = (n: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, n, n]);
const webp = () => new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2]);
let nextId = 3000;
let tgFail: string | null = null;
let sendPhotoResult: any = null;
const calls: { method: string }[] = [];
ch._setApi(async (method: string, body: any = {}) => {
  calls.push({ method });
  if (method === 'getChat') return { ok: true, result: { id: CH, type: 'channel', title: 'Quanty family', username: '', linked_chat_id: 1 } };
  if (method === 'getChatMember') return { ok: true, result: { status: 'administrator', can_post_messages: true, can_edit_messages: true } };
  if (method === 'sendPhoto') {
    if (sendPhotoResult) return sendPhotoResult;
    if (tgFail) return { ok: false, description: tgFail };
    return { ok: true, result: { message_id: nextId++, photo: [{ file_id: 'f' }] } };
  }
  return { ok: true, result: { message_id: nextId++ } };
});
const dcIds: string[] = [];
pub.setDiscordSender(async () => { const id = 'dc' + (dcIds.length + 1); dcIds.push(id); return { status: 'sent', messageId: id }; });
const photos = () => calls.filter(c => c.method === 'sendPhoto').length;

test('dashboard exposes the approval queue, calendar and publish stats', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = readFileSync(new URL('../public/common.js', import.meta.url), 'utf8');
  assert.match(html, /id="pub"/);
  assert.match(html, /id="pubcal"/);
  assert.match(html, /id="pubstats"/);
  assert.match(js, /function mountPublishing/);
  assert.match(js, /Одобрить/);
  assert.match(js, /уже в канале/);
  assert.match(js, /Отклонить/);
  assert.match(js, /Перенести/);
  assert.match(js, /\/x-url/);
});

test('publish response contract stays photo-only: id, telegram, discord (+ galleryId)', async () => {
  await ch.handleChannelUpdate({ message: { message_id: 1, text: '/linkchannel -1004428564359', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
  const direct = await pub.publishPlainArt(jpeg(1));
  assert.strictEqual(direct.ok, true);
  if (!direct.ok) return;
  assert.deepStrictEqual(Object.keys(direct).sort(), ['discord', 'galleryId', 'id', 'ok', 'telegram']);
  assert.deepStrictEqual(Object.keys(direct.telegram).sort(), ['messageId', 'url']);
  assert.deepStrictEqual(Object.keys(direct.discord).sort(), ['status']);
  assert.strictEqual((db.prepare('SELECT source, discord_message_id FROM published_arts WHERE id = ?').get(direct.id) as any).source, 'api');
  assert.strictEqual((db.prepare('SELECT discord_message_id FROM published_arts WHERE id = ?').get(direct.id) as any).discord_message_id, 'dc1');
});

test('inbox: upload, preview, reject, approve through the plain-art pipeline', async () => {
  const bad = queue.addToInbox(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]));
  assert.strictEqual(bad.ok, false);
  const file = jpeg(2);
  const added = queue.addToInbox(file, { note: '  обложка  ', filename: 'a.jpg' });
  assert.strictEqual(added.ok, true);
  if (!added.ok) return;
  const dup = queue.addToInbox(file);
  assert.strictEqual(dup.ok, false);
  if (dup.ok) return;
  assert.strictEqual(dup.status, 409);
  const img = queue.inboxImage(added.id);
  assert.ok(img);
  assert.strictEqual(img!.mime, 'image/jpeg');
  assert.strictEqual(img!.bytes.length, file.length);
  assert.strictEqual(queue.listInbox().pending.some(r => r.id === added.id && r.note === 'обложка'), true);
  const web = queue.addToInbox(webp(), { note: 'webp' });
  assert.strictEqual(web.ok, true);
  if (!web.ok) return;
  assert.strictEqual(queue.rejectInbox(web.id).ok, true);
  assert.strictEqual(queue.inboxImage(web.id), null);
  assert.strictEqual(queue.listInbox().pending.some(r => r.id === web.id), false);
  const before = photos();
  const ok = await queue.approveInbox(added.id);
  assert.strictEqual(ok.ok, true);
  if (!ok.ok) return;
  assert.strictEqual(photos(), before + 1);
  const row = db.prepare('SELECT source, discord, discord_message_id FROM published_arts WHERE id = ?').get(ok.publishedId) as any;
  assert.strictEqual(row.source, 'queue');
  assert.strictEqual(row.discord, 'sent');
  assert.ok(row.discord_message_id);
  assert.strictEqual(queue.listInbox().pending.some(r => r.id === added.id), false);
});

test('approve reports a duplicate and can force it; the plain endpoint dedupe text is unchanged', async () => {
  const file = jpeg(2);
  const again = queue.addToInbox(file);
  assert.strictEqual(again.ok, true);
  if (!again.ok) return;
  const denied = await queue.approveInbox(again.id);
  assert.strictEqual(denied.ok, false);
  if (denied.ok) return;
  assert.strictEqual(denied.status, 409);
  assert.match(denied.error, /force=1/);
  assert.strictEqual(queue.listInbox().pending.find(r => r.id === again.id)?.error.includes('force=1'), true);
  const forced = await queue.approveInbox(again.id, { force: true });
  assert.strictEqual(forced.ok, true);
});

test('calendar: Yekaterinburg time, reschedule, cancel, and a due row publishes from sqlite alone', async () => {
  const added = queue.addToInbox(jpeg(3));
  assert.strictEqual(added.ok, true);
  if (!added.ok) return;
  const now = Date.parse('2026-11-28T12:00:00Z');
  const past = queue.scheduleInbox(added.id, '2026-11-28T16:00', now);
  assert.strictEqual(past.ok, false);
  const plan = queue.scheduleInbox(added.id, '2026-11-29T20:30', now);
  assert.strictEqual(plan.ok, true);
  if (!plan.ok) return;
  assert.strictEqual(plan.runAt, Date.parse('2026-11-29T20:30:00+05:00'));
  assert.strictEqual(plan.when, '29.11.2026 20:30');
  const moved = queue.scheduleInbox(added.id, plan.runAt + 3_600_000, now);
  assert.strictEqual(moved.ok, true);
  if (!moved.ok) return;
  assert.strictEqual(await queue.runArtQueue(moved.runAt - 1000), 0);
  assert.strictEqual(queue.cancelInbox(added.id).ok, true);
  assert.strictEqual(await queue.runArtQueue(moved.runAt + 1000), 0);
  assert.strictEqual(queue.listInbox().pending.some(r => r.id === added.id), true);
  const again = queue.scheduleInbox(added.id, moved.runAt, now);
  assert.strictEqual(again.ok, true);
  const before = photos();
  assert.strictEqual(await queue.runArtQueue(moved.runAt + 1000), 1);
  assert.strictEqual(photos(), before + 1);
  assert.strictEqual((db.prepare(`SELECT source FROM published_arts ORDER BY id DESC LIMIT 1`).get() as any).source, 'schedule');
  assert.strictEqual(await queue.runArtQueue(moved.runAt + 2000), 0);
});

test('a row left in publishing by a restart is not sent again', async () => {
  const sha = 'stuck-sha';
  const decided = Date.now() - 10 * 60_000;
  const id = Number(db.prepare(`INSERT INTO art_inbox (created_at, sha, mime, ext, status, decided_at) VALUES (?, ?, 'image/jpeg', 'jpg', 'publishing', ?)`).run(decided, sha, decided).lastInsertRowid);
  const before = photos();
  assert.strictEqual(await queue.runArtQueue(Date.now()), 0);
  assert.strictEqual(photos(), before);
  assert.strictEqual((db.prepare('SELECT status, error FROM art_inbox WHERE id = ?').get(id) as any).status, 'failed');
  assert.match((db.prepare('SELECT error FROM art_inbox WHERE id = ?').get(id) as any).error, /перезапуск/);
  const decided2 = Date.now() - 10 * 60_000;
  const pubId = Number(db.prepare(`INSERT INTO published_arts (ts, sha, tg_url) VALUES (?, ?, 'https://t.me/c/1/9')`).run(decided2, 'linked-sha').lastInsertRowid);
  const id2 = Number(db.prepare(`INSERT INTO art_inbox (created_at, sha, mime, ext, status, decided_at) VALUES (?, 'linked-sha', 'image/jpeg', 'jpg', 'publishing', ?)`).run(decided2, decided2).lastInsertRowid);
  await queue.runArtQueue(Date.now());
  const linked = db.prepare('SELECT status, published_id FROM art_inbox WHERE id = ?').get(id2) as any;
  assert.strictEqual(linked.status, 'published');
  assert.strictEqual(linked.published_id, pubId);
  assert.strictEqual(photos(), before);
});

test('a network error after send fails once and asks to check the channel; only telegram 429 waits retry_after', async () => {
  const added = queue.addToInbox(jpeg(4));
  assert.strictEqual(added.ok, true);
  if (!added.ok) return;
  const t0 = Date.now();
  queue.scheduleInbox(added.id, t0 + 1000, t0);
  tgFail = 'network error: The operation was aborted due to timeout';
  const before = photos();
  await queue.runArtQueue(t0 + 2000);
  await queue.runArtQueue(t0 + 2 * 60 * 60_000);
  const net = db.prepare('SELECT status, attempts, error FROM art_inbox WHERE id = ?').get(added.id) as any;
  assert.strictEqual(net.status, 'failed');
  assert.strictEqual(net.attempts, 0);
  assert.match(net.error, /проверь канал/);
  assert.strictEqual(photos(), before + 1);
  tgFail = null;

  const flood = queue.addToInbox(jpeg(41));
  assert.strictEqual(flood.ok, true);
  if (!flood.ok) return;
  queue.scheduleInbox(flood.id, t0 + 1000, t0);
  sendPhotoResult = { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 30 } };
  await queue.runArtQueue(t0 + 2000);
  const held = db.prepare('SELECT status, attempts, next_try FROM art_inbox WHERE id = ?').get(flood.id) as any;
  assert.strictEqual(held.status, 'scheduled');
  assert.strictEqual(held.attempts, 1);
  assert.strictEqual(held.next_try, t0 + 2000 + 30_000);
  const sent = photos();
  await queue.runArtQueue(t0 + 2000 + 10_000);
  assert.strictEqual(photos(), sent);
  db.prepare(`UPDATE art_inbox SET status = 'failed' WHERE id = ?`).run(flood.id);
  sendPhotoResult = null;
});

test('hourly 429 defers next_try until a slot frees and does not burn attempts; a day-late slot is expired', async () => {
  const added = queue.addToInbox(jpeg(42));
  assert.strictEqual(added.ok, true);
  if (!added.ok) return;
  const t0 = Date.now();
  const oldest = t0 - 60_000;
  const ins = db.prepare('INSERT INTO published_arts (ts, sha, tg_url) VALUES (?, ?, ?)');
  for (let i = 0; i < pub.LIMITS.perHour; i++) ins.run(oldest, 'cap' + i, '');
  queue.scheduleInbox(added.id, t0 + 1000, t0);
  await queue.runArtQueue(t0 + 2000);
  const row = db.prepare('SELECT status, attempts, next_try, error FROM art_inbox WHERE id = ?').get(added.id) as any;
  assert.strictEqual(row.status, 'scheduled');
  assert.strictEqual(row.attempts, 0);
  assert.match(row.error, /Лимит/);
  assert.strictEqual(row.next_try, pub.hourlyLimitResetAt(t0 + 2000));
  db.prepare(`DELETE FROM published_arts WHERE sha LIKE 'cap%'`).run();

  const late = queue.addToInbox(jpeg(43));
  assert.strictEqual(late.ok, true);
  if (!late.ok) return;
  queue.scheduleInbox(late.id, t0 + 5_000, t0);
  db.prepare('UPDATE art_inbox SET run_at = ? WHERE id = ?').run(t0 - queue.MISSED_SLOT_MS - 1000, late.id);
  const before = photos();
  await queue.runArtQueue(t0 + 10_000);
  const expired = db.prepare('SELECT status, error, bytes FROM art_inbox WHERE id = ?').get(late.id) as any;
  assert.strictEqual(expired.status, 'failed');
  assert.strictEqual(expired.error, 'просрочено');
  assert.strictEqual(expired.bytes, null);
  assert.strictEqual(photos(), before);

  const stale = queue.addToInbox(jpeg(44));
  assert.strictEqual(stale.ok, true);
  if (!stale.ok) return;
  db.prepare(`UPDATE art_inbox SET status = 'failed', decided_at = ? WHERE id = ?`).run(t0 - queue.BLOB_TTL_MS - 1000, stale.id);
  await queue.runArtQueue(t0);
  assert.strictEqual((db.prepare('SELECT bytes FROM art_inbox WHERE id = ?').get(stale.id) as any).bytes, null);
});

test('channel not linked keeps the calendar row without burning attempts', async () => {
  const added = queue.addToInbox(jpeg(5));
  assert.strictEqual(added.ok, true);
  if (!added.ok) return;
  const t0 = Date.now();
  queue.scheduleInbox(added.id, t0 + 1000, t0);
  ch.clearChannel();
  await queue.runArtQueue(t0 + 2000);
  const row = db.prepare('SELECT status, attempts, error FROM art_inbox WHERE id = ?').get(added.id) as any;
  assert.strictEqual(row.status, 'scheduled');
  assert.strictEqual(row.attempts, 0);
  assert.match(row.error, /Канал не привязан/);
  await ch.handleChannelUpdate({ message: { message_id: 2, text: '/linkchannel -1004428564359', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
  assert.strictEqual(await queue.runArtQueue(t0 + 2000 + queue.QUEUE_RETRY_MS), 1);
});

test('x_url accepts an X status link and rejects anything else', () => {
  const id = Number((db.prepare('SELECT id FROM published_arts ORDER BY id DESC LIMIT 1').get() as any).id);
  assert.strictEqual(meta.setArtXUrl(id, 'http://x.com/quanty/status/1').ok, false);
  assert.strictEqual(meta.setArtXUrl(id, 'https://example.com/quanty/status/1').ok, false);
  assert.strictEqual(meta.setArtXUrl(id, 'https://x.com/home').ok, false);
  const ok = meta.setArtXUrl(id, 'https://x.com/Quanty/status/1234567890?s=20');
  assert.strictEqual(ok.ok, true);
  if (!ok.ok) return;
  assert.strictEqual(ok.x_url, 'https://x.com/Quanty/status/1234567890');
  assert.strictEqual(meta.setArtXUrl(id, 'https://x.com:444/Quanty/status/1').ok, false);
  assert.strictEqual(meta.setArtXUrl(id, '').ok, true);
  assert.strictEqual((db.prepare('SELECT x_url FROM published_arts WHERE id = ?').get(id) as any).x_url, '');
  assert.strictEqual(meta.setArtXUrl(999999, 'https://x.com/Quanty/status/1').ok, false);
  const put = meta.setArtXUrl(id, 'https://twitter.com/Quanty/status/55/');
  assert.strictEqual(put.ok, true);
  if (!put.ok) return;
  assert.strictEqual(put.x_url, 'https://twitter.com/Quanty/status/55');
  const photo = meta.setArtXUrl(id, 'https://x.com/Quanty/status/55/photo/1');
  assert.strictEqual(photo.ok, true);
  if (!photo.ok) return;
  assert.strictEqual(photo.x_url, 'https://x.com/Quanty/status/55/photo/1');
});

test('stats group publishes by Yekaterinburg day and channel, and keep errors, views and reactions', async () => {
  const now = Date.parse('2026-11-29T12:00:00Z');
  const on28 = Date.parse('2026-11-28T18:00:00Z');
  const on29 = Date.parse('2026-11-28T19:30:00Z');
  db.prepare(`INSERT INTO published_arts (ts, sha, tg_url, discord, x_url, tg_message_id) VALUES (?, 'day28', 'https://t.me/c/1/28', 'sent', '', 28)`).run(on28);
  db.prepare(`INSERT INTO published_arts (ts, sha, tg_url, discord, x_url, tg_message_id, discord_message_id) VALUES (?, 'day29', 'https://t.me/c/1/29', 'failed', 'https://x.com/Quanty/status/9', 29, 'disc-29')`).run(on29);
  db.prepare(`INSERT INTO publish_errors (ts, sha, stage, status, error) VALUES (?, 'day29', 'discord', 502, 'missing access')`).run(on29);
  await ch.handleChannelUpdate({ channel_post: { message_id: 29, chat: { id: CH, type: 'channel' }, views: 17 } });
  await ch.handleChannelUpdate({ message_reaction_count: { chat: { id: CH, type: 'channel' }, message_id: 29, reactions: [{ total_count: 2 }, { total_count: 3 }] } });
  meta.setDiscordEngagement(async (messageId) => messageId === 'disc-29' ? { reactions: 4 } : null);
  const s = await meta.publishStats({ days: 2, now, live: true });
  assert.strictEqual(s.tz, 'Asia/Yekaterinburg');
  assert.strictEqual(s.days.length, 2);
  const d28 = s.days.find(d => d.date === '28.11.2026');
  const d29 = s.days.find(d => d.date === '29.11.2026');
  assert.ok(d28 && d29);
  assert.ok(d28!.telegram >= 1);
  assert.ok(d29!.telegram >= 1);
  assert.ok(d29!.discordFailed >= 1);
  assert.ok(s.channels.telegram >= 2);
  assert.ok(s.channels.discord.failed >= 1);
  assert.ok(s.errorCount >= 1);
  assert.ok(s.errors.some(e => e.stage === 'discord' && /missing access/.test(e.error)));
  const art = s.recent.find(r => r.tgUrl.endsWith('/29'));
  assert.ok(art);
  assert.strictEqual(art!.views, 17);
  assert.strictEqual(art!.reactions.telegram, 5);
  assert.strictEqual(art!.reactions.discord, 4);
  assert.strictEqual(art!.xUrl, 'https://x.com/Quanty/status/9');
  assert.match(s.notes.join('\n'), /Bot API/);
  assert.match(s.notes.join('\n'), /Discord/);
});

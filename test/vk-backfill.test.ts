import { test, after } from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.DATA_DIR = '/tmp/quanty-test-vk-backfill-' + process.pid;
process.env.ADMIN_TOKEN = 'adm-vk-bf';
process.env.PORT = '0';
process.env.PUBLIC_URL = 'https://quanty-hub-production.up.railway.app';
process.env.TELEGRAM_BOT_TOKEN = '999:TEST';
process.env.MONITOR_ALERTS = '0';
process.env.DISCORD_BOT_TOKEN = '';
process.env.OWNER_TELEGRAM_ID = '6346641244';

const bf = await import('../src/vk-backfill.ts');
await import('../src/publish.ts');
const { db } = await import('../src/db.ts');
const { server } = await import('../src/server.ts');
if (!server.listening) await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as AddressInfo).port;
after(() => { bf.stopVkBackfillScheduler(); server.close(); setTimeout(() => process.exit(0), 50).unref(); });

const call = (method: string, path: string, body?: unknown, auth = 'Bearer adm-vk-bf') => new Promise<{ status: number; json: any }>((resolve, reject) => {
  const data = body === undefined ? undefined : JSON.stringify(body);
  const req = http.request({ host: '127.0.0.1', port, path, method, headers: { ...(auth ? { authorization: auth } : {}), ...(data ? { 'content-type': 'application/json' } : {}) } }, res => {
    let s = ''; res.on('data', c => s += c); res.on('end', () => { try { resolve({ status: res.statusCode || 0, json: JSON.parse(s || '{}') }); } catch { resolve({ status: res.statusCode || 0, json: {} }); } });
  });
  req.on('error', reject); req.end(data);
});

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 2, 3, 4, 5]);

// Hub knows Telegram post 611. The rest of the range is resolved from the channel mock.
db.prepare(`INSERT INTO published_arts (id, ts, sha, tg_message_id, tg_url, status, caption) VALUES (1, 1000, 'sha611', 611, 'https://t.me/Quanty_family/611', 'published', '')`).run();
db.prepare(`INSERT INTO gallery_arts (id, published_id, file_id, url, sha, created_at, caption) VALUES (1, 1, 'hub-611', 'https://t.me/Quanty_family/611', 'sha611', 1000, '')`).run();
db.prepare(`INSERT INTO kv (k, v) VALUES ('vk.oauth', ?)`).run(JSON.stringify({
  access: 'tok', refresh: 'ref', deviceId: 'dev', expiresAt: Date.now() + 3_600_000, userId: '1', scope: 'wall photos',
}));

const channel = new Map<number, { fileId?: string; caption?: string; skip?: string }>();
for (const id of bf.backfillMessageIds()) channel.set(id, { fileId: 'ch-' + id, caption: id >= 736 ? 'подпись ' + id : '' });
channel.set(612, { skip: 'нет одной картинки арта' });
bf._setVkChannelReader(async (id) => {
  const row = channel.get(id);
  if (!row || row.skip) return { ok: false, skip: true, error: row?.skip || 'нет поста' };
  return { ok: true, fileId: row.fileId!, caption: row.caption || '', date: 0 };
});

const posted: { caption: string }[] = [];
bf._setVkBackfillLoader(async (messageId) => ({ ok: true, bytes: jpeg, mime: 'image/jpeg', caption: channel.get(messageId)?.caption || '' }));
bf._setVkBackfillPoster(async (_b, _m, caption) => {
  posted.push({ caption });
  return { status: 'posted', postId: 200 + posted.length, url: 'https://vk.com/wall-240416218_' + (200 + posted.length) };
});

test('anchor ranges are 611-710, 716-745 and 747-756, and preview does not start the queue', async () => {
  assert.strictEqual(bf.backfillMessageIds().length, 140);
  assert.strictEqual(bf.backfillMessageIds()[0], 611);
  assert.ok(!bf.backfillMessageIds().includes(610));
  assert.ok(!bf.backfillMessageIds().includes(711));
  assert.ok(!bf.backfillMessageIds().includes(746));
  assert.ok(bf.backfillMessageIds().includes(747));
  assert.strictEqual(bf.backfillMessageIds().at(-1), 756);
  assert.deepStrictEqual(bf.vkBackfillRanges({ VK_BACKFILL_RANGES: '611-710,716-745,747-756' }), [[611, 710], [716, 745], [747, 756]]);
  assert.deepStrictEqual(bf.vkBackfillRanges({ VK_BACKFILL_RANGES: 'nope' }), bf.vkBackfillRanges({}));
  assert.strictEqual(bf.VK_BACKFILL_TICK_MS, 15_000);
  assert.strictEqual(bf.vkBackfillSpacingMs({ VK_BACKFILL_SPACING_MS: '15000' }), 15_000);
  assert.strictEqual((await call('GET', '/api/admin/vk/backfill', undefined, '')).status, 403);
  const r = await call('GET', '/api/admin/vk/backfill');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.count, 139);
  assert.strictEqual(r.json.items[0].tgMessageId, 611);
  assert.strictEqual(r.json.items[0].imageSource, 'hub');
  assert.strictEqual(r.json.items[1].tgMessageId, 613);
  assert.ok(r.json.skipped.some((s: any) => s.tgMessageId === 612));
  assert.ok(r.json.items.find((i: any) => i.tgMessageId === 736).caption.includes('736'));
  assert.ok(r.json.missingCaption > 0);
  assert.strictEqual(r.json.queue.state, 'idle');
  assert.ok(Array.isArray(r.json.recentErrors));
  assert.strictEqual(await bf.runVkBackfillTick(), 'idle');
  assert.strictEqual(posted.length, 0);
  let reads = 0;
  bf._setVkChannelReader(async (id) => { reads++; return { ok: true, fileId: 'ch-' + id, caption: '', date: 0 }; });
  const again = await bf.previewVkBackfill();
  assert.strictEqual(again.count, 139);
  assert.strictEqual(reads, 0, 'cached channel file ids and skips are reused');
  const cheap = await bf.previewVkBackfill({ resolveChannel: false });
  assert.strictEqual(cheap.queue.state, 'idle');
});

test('start posts oldest first with an empty VK caption, pause stops, and a Telegram post is not sent twice', async () => {
  assert.strictEqual((await call('POST', '/api/admin/vk/backfill/start', {})).status, 400);
  const started = await call('POST', '/api/admin/vk/backfill/start', { confirm: true });
  assert.strictEqual(started.status, 200);
  assert.strictEqual(started.json.queue.state, 'running');

  const t0 = 2_000_000;
  assert.strictEqual(await bf.runVkBackfillTick(t0), 'posted');
  assert.strictEqual((db.prepare('SELECT vk_post_id FROM published_arts WHERE tg_message_id = 611').get() as any).vk_post_id, 201);
  assert.strictEqual(bf.vkBackfillSpacingMs(), 2 * 60_000);
  assert.strictEqual(await bf.runVkBackfillTick(t0 + 1000), 'wait');

  await call('POST', '/api/admin/vk/backfill/pause', {});
  assert.strictEqual(await bf.runVkBackfillTick(t0 + bf.VK_BACKFILL_SPACING_MS + 1), 'idle');
  assert.strictEqual(posted.length, 1);

  await bf.startVkBackfill();
  assert.strictEqual(await bf.runVkBackfillTick(t0 + bf.VK_BACKFILL_SPACING_MS + 1), 'posted');
  assert.strictEqual((db.prepare('SELECT status, vk_post_id FROM vk_backfill WHERE tg_message_id = 613').get() as any).vk_post_id, 202);
  assert.strictEqual(posted.length, 2);

  // re-running the same message is blocked by the stored vk post id
  db.prepare(`UPDATE vk_backfill SET status = 'pending' WHERE tg_message_id = 613`).run();
  assert.strictEqual(await bf.runVkBackfillTick(t0 + 2 * bf.VK_BACKFILL_SPACING_MS + 5), 'skipped');
  assert.strictEqual(posted.length, 2);
  bf.pauseVkBackfill();
});

test('daily cap counts recent VK posts and blocks another post', async () => {
  const now = 50_000_000;
  db.prepare('DELETE FROM vk_post_log').run();
  for (let i = 0; i < 40; i++) bf.noteVkPost({ postId: i + 1, source: 'live', ts: now - 1000 });
  await bf.startVkBackfill();
  const before = posted.length;
  assert.strictEqual(await bf.runVkBackfillTick(now), 'wait');
  assert.strictEqual(posted.length, before);
  bf.pauseVkBackfill();
});

test('backfill wall.post has no message even when the channel caption is set', async () => {
  const vp = await import('../src/vkpost.ts');
  bf._setVkBackfillPoster(null);
  bf._setVkBackfillLoader(async () => ({ ok: true, bytes: jpeg, mime: 'image/jpeg', caption: 'лор только для Telegram и X' }));
  const bodies: string[] = [];
  vp._setVkFetch((async (url: any, init: any) => {
    const u = String(url);
    if (typeof init?.body === 'string') bodies.push(init.body);
    if (u.includes('photos.getWallUploadServer')) return new Response(JSON.stringify({ response: { upload_url: 'https://pu.vk.ru/upload.php' } }), { status: 200 });
    if (u === 'https://pu.vk.ru/upload.php') return new Response(JSON.stringify({ server: 1, photo: '[{}]', hash: 'abc' }), { status: 200 });
    if (u.includes('photos.saveWallPhoto')) return new Response(JSON.stringify({ response: [{ owner_id: -240416218, id: 55 }] }), { status: 200 });
    if (u.includes('wall.post')) return new Response(JSON.stringify({ response: { post_id: 88 } }), { status: 200 });
    return new Response('{}', { status: 500 });
  }) as typeof fetch);
  db.prepare('DELETE FROM vk_post_log').run();
  await bf.startVkBackfill();
  assert.strictEqual(await bf.runVkBackfillTick(Date.now()), 'posted');
  const wall = bodies.find(b => b.includes('owner_id=-240416218') || b.includes('from_group=1'));
  assert.ok(wall);
  assert.doesNotMatch(wall!, /(?:^|&)message=/);
  assert.doesNotMatch(wall!, /лор/);
  bf.pauseVkBackfill();
  vp._setVkFetch(null);
});

test('VK flood control and captcha leave the row pending and retry later', async () => {
  db.prepare('DELETE FROM vk_post_log').run();
  db.prepare(`UPDATE vk_backfill SET status = 'pending', vk_post_id = 0, vk_url = '', error = '' WHERE status != 'posted'`).run();
  const next = db.prepare(`SELECT tg_message_id AS id FROM vk_backfill WHERE status = 'pending' ORDER BY tg_message_id LIMIT 1`).get() as { id: number };
  assert.ok(next?.id);
  bf._setVkBackfillPoster(async () => ({ status: 'failed', error: 'пост: Flood control', code: 9 }));
  await bf.startVkBackfill();
  const t = Date.now() + 60 * 60_000;
  assert.strictEqual(await bf.runVkBackfillTick(t), 'wait');
  const row = db.prepare('SELECT status, error FROM vk_backfill WHERE tg_message_id = ?').get(next.id) as any;
  assert.strictEqual(row.status, 'pending');
  assert.match(row.error, /Flood/);
  assert.strictEqual(bf.vkBackfillState(), 'running');
  bf._setVkBackfillPoster(async () => ({ status: 'failed', error: 'пост: Captcha needed', code: 14 }));
  assert.strictEqual(await bf.runVkBackfillTick(t + 1000), 'wait');
  assert.strictEqual((db.prepare('SELECT status FROM vk_backfill WHERE tg_message_id = ?').get(next.id) as any).status, 'pending');
  bf.pauseVkBackfill();
});

test('a deleted channel post is skipped, and new range ids append without resetting posted rows', async () => {
  bf._setVkChannelReader(async (id) => {
    if (id === 747) return { ok: false, skip: true, error: 'пост удалён или не найден' };
    const row = channel.get(id);
    if (!row || row.skip) return { ok: false, skip: true, error: row?.skip || 'нет поста' };
    return { ok: true, fileId: row.fileId!, caption: row.caption || '', date: 0 };
  });
  db.prepare('DELETE FROM vk_backfill WHERE tg_message_id BETWEEN 747 AND 756').run();
  const postedBefore = db.prepare(`SELECT tg_message_id, status, vk_post_id FROM vk_backfill WHERE status = 'posted' ORDER BY tg_message_id`).all();
  db.prepare(`INSERT INTO kv (k, v) VALUES ('vk.backfill.state', 'running') ON CONFLICT(k) DO UPDATE SET v = 'running'`).run();
  const added = await bf.appendMissingBackfillItems();
  assert.ok(added >= 10);
  assert.strictEqual((db.prepare('SELECT status, error FROM vk_backfill WHERE tg_message_id = 747').get() as any).status, 'skipped');
  assert.match(String((db.prepare('SELECT error FROM vk_backfill WHERE tg_message_id = 747').get() as any).error), /удалён|не найден/);
  assert.strictEqual((db.prepare('SELECT status FROM vk_backfill WHERE tg_message_id = 756').get() as any).status, 'pending');
  const postedAfter = db.prepare(`SELECT tg_message_id, status, vk_post_id FROM vk_backfill WHERE status = 'posted' ORDER BY tg_message_id`).all();
  assert.deepStrictEqual(postedAfter, postedBefore);
  const next = db.prepare(`SELECT tg_message_id AS id FROM vk_backfill WHERE status = 'pending' ORDER BY tg_message_id LIMIT 1`).get() as { id: number };
  assert.ok(next.id < 747, 'new posts stay behind the existing queue');
  bf.pauseVkBackfill();
  bf._setVkChannelReader(async (id) => {
    const row = channel.get(id);
    if (!row || row.skip) return { ok: false, skip: true, error: row?.skip || 'нет поста' };
    return { ok: true, fileId: row.fileId!, caption: row.caption || '', date: 0 };
  });
});

test('photo upload failure stays pending, and a failed row is requeued only when it has no VK post', async () => {
  db.prepare('DELETE FROM vk_post_log').run();
  db.prepare(`DELETE FROM kv WHERE k = 'vk.backfill.retryAt'`).run();
  db.prepare(`UPDATE vk_backfill SET status = 'pending', vk_post_id = 0, vk_url = '', error = '' WHERE status != 'posted'`).run();
  const next = db.prepare(`SELECT tg_message_id AS id FROM vk_backfill WHERE status = 'pending' ORDER BY tg_message_id LIMIT 1`).get() as { id: number };
  bf._setVkBackfillPoster(async () => ({ status: 'failed', error: 'сохранение фото: photo is undefined' }));
  await bf.startVkBackfill();
  const t = Date.now() + 2 * 60 * 60_000;
  assert.strictEqual(await bf.runVkBackfillTick(t), 'wait');
  assert.strictEqual((db.prepare('SELECT status FROM vk_backfill WHERE tg_message_id = ?').get(next.id) as any).status, 'pending');

  db.prepare(`UPDATE vk_backfill SET status = 'failed', error = 'сохранение фото: photo is undefined', vk_post_id = 0, vk_url = '' WHERE tg_message_id = ?`).run(next.id);
  const postedId = next.id === 611 ? 613 : 611;
  db.prepare(`UPDATE vk_backfill SET status = 'failed', error = 'сохранение фото: photo is undefined', vk_post_id = 1826, vk_url = 'https://vk.com/wall-240416218_1826' WHERE tg_message_id = ?`).run(postedId);
  assert.strictEqual(bf.requeueRetryableVkFailures(), 1);
  assert.strictEqual((db.prepare('SELECT status FROM vk_backfill WHERE tg_message_id = ?').get(next.id) as any).status, 'pending');
  assert.strictEqual((db.prepare('SELECT status, vk_post_id FROM vk_backfill WHERE tg_message_id = ?').get(postedId) as any).vk_post_id, 1826);
  const preview = await bf.previewVkBackfill({ resolveChannel: false });
  assert.ok(preview.recentErrors.some(e => e.tgMessageId === next.id && /photo is undefined/.test(e.error)));
  bf.pauseVkBackfill();
});

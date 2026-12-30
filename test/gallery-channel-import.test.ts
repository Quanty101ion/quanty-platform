import { after, test } from 'node:test';
import assert from 'node:assert';

process.env.DATA_DIR = '/tmp/quanty-test-gallery-channel-import-' + process.pid;
process.env.ADMIN_TOKEN = 'admin-token-test';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.MONITOR_ALERTS = '0';
process.env.RATE_LIMIT_HTTP_BURST_MAX = '500';
process.env.RATE_LIMIT_IP_PER_MIN = '5000';

const { server } = await import('../src/server.ts');
const { db } = await import('../src/db.ts');
const imp = await import('../src/gallery-channel-import.ts');
const gallery = await import('../src/gallery.ts');
const channel = await import('../src/channel.ts');
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => new Promise<void>(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); }));
const ADMIN = { authorization: 'Bearer admin-token-test', 'content-type': 'application/json' };

// Any outgoing network call would mean something was posted or fetched: fail the test.
const realFetch = globalThis.fetch;
let outgoing = 0;
globalThis.fetch = (async (input: any, init?: any) => {
  const u = String(input?.url || input);
  if (u.startsWith(base)) return realFetch(input, init);
  outgoing++;
  throw new Error('unexpected outgoing request ' + u);
}) as any;

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63fcffff3f0300050001', 'hex');
const chat = { id: -1004428564359, username: 'Quanty_family', type: 'channel' };
const photo = (n: number) => [{ file_id: `small-${n}-xxxxxxxxxx`, width: 90, height: 120 }, { file_id: `big-${n}-xxxxxxxxxxxx`, width: 960, height: 1280 }];
const count = () => Number((db.prepare('SELECT COUNT(*) c FROM gallery_arts').get() as any).c);

// Existing Hub art: TG 528 -> gallery.
db.prepare(`INSERT INTO published_arts (id, ts, sha, tg_message_id, tg_url, source, status) VALUES (74, ?, 'sha528', 528, 'https://t.me/Quanty_family/528', 'api', 'published')`).run(Date.now());
db.prepare(`INSERT INTO gallery_arts (id, published_id, file_id, url, sha, created_at) VALUES (74, 74, 'hub-file-528', 'https://t.me/Quanty_family/528', 'sha528', ?)`).run(Date.now());
// Stored channel file ids from the VK backfill.
db.prepare(`INSERT INTO vk_backfill (tg_message_id, status, file_id, updated_at) VALUES (611, 'posted', 'vk-file-611-xxxxxxxxx', 0)`).run();

test('channel_post with a single photo is recorded in the gallery, without posting', async () => {
  const before = count();
  const handled = await channel.handleChannelUpdate({ channel_post: { message_id: 839, chat, date: 1798700000, photo: photo(839) } });
  assert.equal(handled, true);
  assert.equal(count(), before + 1);
  const row = db.prepare(`SELECT * FROM gallery_arts WHERE url = 'https://t.me/Quanty_family/839'`).get() as any;
  assert.equal(row.file_id, 'big-839-xxxxxxxxxxxx');
  assert.equal(row.published_id, null);
  assert.equal(row.created_at, 1798700000 * 1000);
  assert.equal(row.caption, '');
});

test('duplicates, albums, other chats, known Hub posts and edited posts are ignored', async () => {
  const before = count();
  await channel.handleChannelUpdate({ channel_post: { message_id: 839, chat, date: 1798700000, photo: photo(839) } });
  await channel.handleChannelUpdate({ channel_post: { message_id: 528, chat, date: 1, photo: photo(528) } });
  await channel.handleChannelUpdate({ channel_post: { message_id: 840, chat, date: 1, photo: photo(840), media_group_id: 'g1' } });
  await channel.handleChannelUpdate({ channel_post: { message_id: 841, chat: { id: -100999, type: 'channel' }, date: 1, photo: photo(841) } });
  await channel.handleChannelUpdate({ channel_post: { message_id: 842, chat, date: 1, text: 'hello' } });
  await channel.handleChannelUpdate({ channel_post: { message_id: 843, chat, date: 1, photo: photo(843), caption: '🏆 Топ недели' } });
  await channel.handleChannelUpdate({ edited_channel_post: { message_id: 844, chat, date: 1, photo: photo(844) } });
  assert.equal(count(), before);
});

test('18+ spoiler posts get the 18plus tag', () => {
  assert.ok(imp.recordChannelArt({ message_id: 845, chat, date: 1, photo: photo(845), has_media_spoiler: true }) > 0);
  const row = db.prepare(`SELECT tags FROM gallery_arts WHERE url = 'https://t.me/Quanty_family/845'`).get() as any;
  assert.deepEqual(JSON.parse(row.tags), ['18plus']);
});

test('admin import: auth required, dry run by default, stored file ids and uploaded images', async () => {
  const noAuth = await realFetch(base + '/api/admin/gallery/import-channel', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.ok(noAuth.status === 401 || noAuth.status === 403);
  const before = count();
  const dry = await realFetch(base + '/api/admin/gallery/import-channel', { method: 'POST', headers: ADMIN,
    body: JSON.stringify({ items: [{ tgMessageId: 611 }, { tgMessageId: 819, image: PNG.toString('base64') }, { tgMessageId: 529 }, { tgMessageId: 528 }] }) });
  assert.equal(dry.status, 200);
  const d = await dry.json() as any;
  assert.equal(d.dryRun, true);
  assert.deepEqual(d.added.map((a: any) => [a.tgMessageId, a.source]), [[611, 'stored'], [819, 'upload']]);
  assert.deepEqual(d.skipped.map((s: any) => s.tgMessageId).sort(), [528, 529]);
  assert.equal(count(), before);

  const real = await realFetch(base + '/api/admin/gallery/import-channel', { method: 'POST', headers: ADMIN,
    body: JSON.stringify({ dryRun: false, items: [{ tgMessageId: 611 }, { tgMessageId: 819, image: PNG.toString('base64'), createdAt: '2026-12-30T10:25:49Z' }, { tgMessageId: 532, image: PNG.toString('base64'), adult: true }] }) });
  const r = await real.json() as any;
  assert.equal(r.added.length, 3);
  assert.equal(count(), before + 3);
  const a611 = db.prepare(`SELECT * FROM gallery_arts WHERE url = 'https://t.me/Quanty_family/611'`).get() as any;
  assert.equal(a611.file_id, 'vk-file-611-xxxxxxxxx');
  const a819 = db.prepare(`SELECT * FROM gallery_arts WHERE url = 'https://t.me/Quanty_family/819'`).get() as any;
  assert.equal(a819.file_id, 'local:tg-819');
  assert.equal(a819.created_at, Date.parse('2026-12-30T10:25:49Z'));
  const a532 = db.prepare(`SELECT id, tags FROM gallery_arts WHERE url = 'https://t.me/Quanty_family/532'`).get() as any;
  assert.deepEqual(JSON.parse(a532.tags), ['18plus']);
  // Not put on the public site automatically.
  assert.equal(Number((db.prepare('SELECT COUNT(*) c FROM portfolio_arts WHERE art_id IN (?, ?, ?)').get(a611.id, a819.id, a532.id) as any).c), 0);

  const img = await realFetch(`${base}/api/gallery/${a819.id}/image`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.equal(Buffer.from(await img.arrayBuffer()).length, PNG.length);

  // Second run adds nothing.
  const again = await realFetch(base + '/api/admin/gallery/import-channel', { method: 'POST', headers: ADMIN,
    body: JSON.stringify({ dryRun: false, items: [{ tgMessageId: 611 }, { tgMessageId: 819, image: PNG.toString('base64') }] }) });
  const ag = await again.json() as any;
  assert.equal(ag.added.length, 0);
  assert.equal(ag.skipped.length, 2);
  assert.equal(count(), before + 3);

  const list = await realFetch(base + '/api/admin/portfolio', { headers: ADMIN });
  const l = await list.json() as any;
  assert.ok(l.arts.some((x: any) => x.id === a819.id && x.inPortfolio === false));

  const stored = await realFetch(base + '/api/admin/gallery/import-channel', { headers: ADMIN });
  assert.equal(stored.status, 200);
  assert.deepEqual((await stored.json() as any).stored, []);
});

test('publishing through the Hub reuses a row recorded earlier from the channel_post update', () => {
  const gid = imp.recordChannelArt({ message_id: 900, chat, date: 1, photo: photo(900) });
  assert.ok(gid > 0);
  db.prepare(`INSERT INTO published_arts (id, ts, sha, tg_message_id, tg_url, source, status) VALUES (500, ?, 'sha900', 900, 'https://t.me/Quanty_family/900', 'api', 'published')`).run(Date.now());
  const before = count();
  const same = gallery.recordGalleryArt({ publishedId: 500, fileId: 'hub-900', thumbFileId: '', url: 'https://t.me/Quanty_family/900', sha: 'sha900', createdAt: Date.now() });
  assert.equal(same, gid);
  assert.equal(count(), before);
  assert.equal((db.prepare('SELECT published_id FROM gallery_arts WHERE id = ?').get(gid) as any).published_id, 500);
});

test('nothing was sent outside', () => { assert.equal(outgoing, 0); });

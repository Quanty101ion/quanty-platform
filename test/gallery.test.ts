import { test, after } from 'node:test';
import assert from 'node:assert';
import { createHash, generateKeyPairSync, sign as edSign } from 'node:crypto';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
process.env.DATA_DIR = '/tmp/quanty-test-gallery-' + process.pid;
process.env.TELEGRAM_BOT_ID = '123';
process.env.TELEGRAM_PUBKEY_HEX = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex');
process.env.PORT = '0';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.ADMIN_TOKEN = 'adm-test';
delete process.env.TELEGRAM_BOT_TOKEN;
delete process.env.PUBLIC_URL;
delete process.env.DISCORD_BOT_TOKEN;
delete process.env.RAILWAY_PUBLIC_DOMAIN;
delete process.env.GALLERY_ART_OF_DAY_POST;

const origFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const u = String(input?.url || input || '');
  if (u.includes('api.telegram.org')) throw new Error('real Telegram request: ' + u.split('?')[0]);
  return origFetch(input, init);
}) as typeof fetch;

const g = await import('../src/gallery.ts');
const ch = await import('../src/channel.ts');
const calls: { method: string; body: any }[] = [];
ch._setApi(async (method: string, body: any = {}) => {
  calls.push({ method, body });
  if (method === 'sendPhoto') {
    const photo = body.photo instanceof Uint8Array ? `FILE-${body.photo[12]}` : body.photo;
    return { ok: true, result: { message_id: 800 + calls.length, photo: [{ file_id: photo }, { file_id: photo + '-lg' }] } };
  }
  return { ok: true, result: { message_id: 1 } };
});
let shareBody: any = null;
g._setShareApi(async (method: string, body: any = {}) => {
  shareBody = { method, body };
  return { ok: true, result: { id: 'prep-' + body.user_id, expiration_date: 1 } };
});
const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
g._setFileLoader(async () => ({ ok: true, bytes: jpegBytes, mime: 'image/jpeg' }));

const pub = await import('../src/publish.ts');
const community = await import('../src/community.ts');
const { db } = await import('../src/db.ts');
const { server } = await import('../src/server.ts');

await new Promise<void>(r => server.listening ? r() : server.once('listening', () => r()));
const addr = server.address();
const base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
after(() => new Promise<void>(r => server.close(() => r())));

const OWNER = 6346641244;
const jpeg = (n: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, n, n]);

function sign(user: { id: number; name: string }, authDate = Math.floor(Date.now() / 1000)) {
  const fields: Record<string, string> = { auth_date: String(authDate), user: JSON.stringify({ id: user.id, first_name: user.name }) };
  const dc = '123:WebAppData\n' + Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const signature = edSign(null, Buffer.from(dc), privateKey).toString('base64url');
  return new URLSearchParams({ ...fields, signature }).toString();
}
async function api(method: string, path: string, opts: { user?: { id: number; name: string }; body?: unknown; token?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.user) headers['x-telegram-init-data'] = sign(opts.user);
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.token) headers.authorization = 'Bearer ' + opts.token;
  const res = await fetch(base + path, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json, text, headers: res.headers };
}
function linkChannel() {
  const ins = db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v');
  ins.run('ch.id', '-1004428564359');
  ins.run('ch.post', '1');
  ins.run('ch.title', 'Quanty');
  ins.run('ch.username', '');
  ins.run('ch.edit', '1');
}
const xpOf = (id: number) => community.getProfile(`tg:${id}`).xp;
const aotdKeys = () => Number((db.prepare("SELECT COUNT(*) c FROM kv WHERE k LIKE 'gallery.aotd.%'").get() as any).c);

test('migration copies published arts, does not invent a file id, and can restore one if the column exists', () => {
  const optBefore = Number((db.prepare('SELECT COUNT(*) c FROM options').get() as any).c);
  db.prepare('INSERT INTO published_arts (ts, sha, tg_url) VALUES (?, ?, ?)').run(1_700_000_000_000, 'abc123', 'https://t.me/c/1/9');
  assert.ok(g.backfillPublishedArts() >= 1);
  assert.equal(g.backfillPublishedArts(), 0);
  const row = db.prepare('SELECT url, sha, file_id, author_key FROM gallery_arts WHERE sha = ?').get('abc123') as any;
  assert.equal(row.url, 'https://t.me/c/1/9');
  assert.equal(row.file_id, '');
  assert.equal(row.author_key, `tg:${OWNER}`);
  assert.equal(g.restoreMissingFileIds(), 0);
  assert.equal((db.prepare('SELECT tg_url FROM published_arts WHERE sha = ?').get('abc123') as any).tg_url, 'https://t.me/c/1/9');
  assert.equal(Number((db.prepare('SELECT COUNT(*) c FROM options').get() as any).c), optBefore);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'schema_migrations'").get(), undefined);
  db.exec(`ALTER TABLE published_arts ADD COLUMN file_id TEXT NOT NULL DEFAULT ''`);
  db.prepare('UPDATE published_arts SET file_id = ? WHERE sha = ?').run('RESTORED', 'abc123');
  assert.equal(g.restoreMissingFileIds(), 1);
  assert.equal((db.prepare('SELECT file_id FROM gallery_arts WHERE sha = ?').get('abc123') as any).file_id, 'RESTORED');
});

test('publish stores file id, thumb, hash, tags and x_url without calling Telegram', async () => {
  linkChannel();
  const bytes = jpeg(4);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const r: any = await pub.publishPlainArt(bytes, { tags: ['Winter', '#night'], xUrl: 'https://x.com/quanty/status/9' });
  assert.equal(r.ok, true, JSON.stringify(r));
  const art = await api('GET', '/api/gallery/' + r.galleryId);
  assert.equal(art.status, 200);
  assert.equal(art.json.hasImage, true);
  assert.equal(art.json.image, `/api/gallery/${r.galleryId}/image`);
  assert.equal(art.json.thumb, `/api/gallery/${r.galleryId}/thumb`);
  assert.equal(art.json.postUrl.includes('t.me'), true);
  assert.deepEqual(art.json.tags, ['winter', 'night']);
  assert.equal(art.json.xUrl, 'https://x.com/quanty/status/9');
  assert.equal(art.json.title, null);
  assert.equal(art.json.caption, null);
  assert.deepEqual(art.json.author, { name: 'Quanty' });
  assert.equal(art.json.likes, 0);
  assert.equal(art.json.liked, false);
  assert.equal(JSON.stringify(art.json).includes('api.telegram.org'), false);
  const stored = db.prepare('SELECT file_id, thumb_file_id, sha, author_key FROM gallery_arts WHERE id = ?').get(r.galleryId) as any;
  assert.equal(stored.file_id, 'FILE-4-lg');
  assert.equal(stored.thumb_file_id, 'FILE-4');
  assert.equal(stored.sha, sha);
  assert.equal(stored.author_key, `tg:${OWNER}`);
  const dup: any = await pub.publishPlainArt(bytes);
  assert.equal(dup.ok, false);
  assert.equal(dup.status, 409);
});

test('list contract: pagination, sort, tag, hasImage filter', async () => {
  for (let i = 0; i < 25; i++) {
    g.recordGalleryArt({
      publishedId: 3000 + i, fileId: 'F' + i, url: 'https://t.me/c/1/' + i, sha: 'sha-' + i,
      createdAt: 1_800_000_000_000 + i * 1000, tags: i % 2 ? ['winter'] : ['neon'], authorKey: 'tg:111',
    });
  }
  const hidden = await api('GET', '/api/gallery?sort=new&page=1');
  assert.equal(hidden.status, 200);
  assert.equal(hidden.json.pageSize, 20);
  assert.equal(hidden.json.arts.length, 20);
  assert.equal(hidden.json.hasMore, true);
  assert.ok(hidden.json.total >= 25);
  assert.equal(hidden.json.pages, Math.ceil(hidden.json.total / 20));
  assert.ok(hidden.json.arts.every((a: any) => a.hasImage));
  assert.ok(hidden.json.arts[0].createdAt >= hidden.json.arts[1].createdAt);
  const page2 = await api('GET', '/api/gallery?page=2');
  assert.equal(page2.json.arts.length, hidden.json.total - 20);
  assert.equal(page2.json.hasMore, false);

  const noImage = db.prepare("SELECT id FROM gallery_arts WHERE sha = 'abc123'").get() as any;
  // restored in the migration test, so hide it from the grid by clearing file_id again
  db.prepare("UPDATE gallery_arts SET file_id = '' WHERE sha = 'abc123'").run();
  const grid = await api('GET', '/api/gallery?page=1&sort=new');
  assert.equal(grid.json.arts.some((a: any) => a.id === noImage.id), false);
  const bare = await api('GET', '/api/gallery/' + noImage.id);
  assert.equal(bare.status, 200);
  assert.equal(bare.json.hasImage, false);

  const winterId = (db.prepare("SELECT id FROM gallery_arts WHERE sha = 'sha-1'").get() as any).id;
  await api('POST', '/api/gallery/' + winterId + '/like', { user: { id: 501, name: 'A' } });
  await api('POST', '/api/gallery/' + winterId + '/like', { user: { id: 502, name: 'B' } });
  const top = await api('GET', '/api/gallery?sort=top&tag=winter', { user: { id: 501, name: 'A' } });
  assert.equal(top.status, 200);
  assert.ok(top.json.arts.every((a: any) => a.tags.includes('winter')));
  assert.equal(top.json.arts[0].id, winterId);
  assert.equal(top.json.arts[0].likes, 2);
  assert.equal(top.json.arts[0].liked, true);
  const anon = await api('GET', '/api/gallery/' + winterId);
  assert.equal(anon.json.liked, false);
  const tags = await api('GET', '/api/gallery/tags');
  assert.equal(tags.json.tags.find((t: any) => t.tag === 'winter').count, 13);
  assert.equal(tags.json.tags.find((t: any) => t.tag === 'neon').count, 13);
  assert.equal((await api('GET', '/api/gallery?sort=hot')).status, 400);
  assert.equal((await api('GET', '/api/gallery/999999')).status, 404);
});

test('image and thumb are proxied bytes, never a bot file URL', async () => {
  const id = (db.prepare("SELECT id FROM gallery_arts WHERE sha = 'sha-1'").get() as any).id;
  const img = await fetch(base + '/api/gallery/' + id + '/image');
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  assert.equal(img.headers.get('cache-control'), 'public, max-age=86400');
  assert.deepEqual(new Uint8Array(await img.arrayBuffer()), jpegBytes);
  const thumb = await fetch(base + '/api/gallery/' + id + '/thumb');
  assert.equal(thumb.status, 200);
  assert.equal(thumb.headers.get('cache-control'), 'public, max-age=86400');
  const dumped = Buffer.from(await thumb.arrayBuffer()).toString('utf8') + (thumb.headers.get('content-type') || '');
  assert.equal(dumped.includes('api.telegram.org'), false);
  g._setFileLoader(null);
  const missing = await api('GET', '/api/gallery/' + id + '/image');
  assert.equal(missing.status, 503);
  assert.equal(missing.text.includes('api.telegram.org'), false);
  g._setFileLoader(async () => ({ ok: true, bytes: jpegBytes, mime: 'image/jpeg' }));
  const bare = (db.prepare("SELECT id FROM gallery_arts WHERE sha = 'abc123'").get() as any).id;
  assert.equal((await api('GET', '/api/gallery/' + bare + '/image')).status, 404);
});

test('likes use like_given and like_received, one per user', async () => {
  g._setNow(() => 1_900_000_000_000);
  const id = g.recordGalleryArt({
    publishedId: 4001, fileId: 'FA', url: 'https://t.me/c/1/a', sha: 'sha-like',
    createdAt: 1_900_000_000_000, tags: [], authorKey: 'tg:111',
  });
  assert.equal((await api('POST', '/api/gallery/' + id + '/like')).status, 401);
  const before = xpOf(77);
  const authorBefore = xpOf(111);
  const put = await api('POST', '/api/gallery/' + id + '/like', { user: { id: 77, name: 'Fan' } });
  assert.deepEqual(put.json, { liked: true, likes: 1 });
  assert.equal(xpOf(77), before + 1);
  assert.equal(xpOf(111), authorBefore + 2);
  const reasons = (db.prepare("SELECT user_key, reason FROM xp_log WHERE event_key = ?").all(`like:${id}:77`) as any[])
    .map(r => r.user_key + ':' + r.reason).sort();
  assert.deepEqual(reasons, ['tg:111:like_received', 'tg:77:like_given']);
  assert.equal((db.prepare("SELECT COUNT(*) c FROM xp_log WHERE reason = 'like'").get() as any).c, 0);
  const again = await api('POST', '/api/gallery/' + id + '/like', { user: { id: 77, name: 'Fan' } });
  assert.deepEqual(again.json, { liked: true, likes: 1 });
  assert.equal(xpOf(77), before + 1);
  const own = await api('POST', '/api/gallery/' + id + '/like', { user: { id: 111, name: 'Author' } });
  assert.equal(own.json.liked, true);
  assert.equal(xpOf(111), authorBefore + 2);
  const off = await api('DELETE', '/api/gallery/' + id + '/like', { user: { id: 77, name: 'Fan' } });
  assert.equal(off.json.liked, false);
  assert.equal(xpOf(77), before + 1);
  g._setNow(() => Date.now());
});

test('art of the day is deterministic and GET does not write or post', async () => {
  const day = Date.UTC(2026, 10, 28, 10, 0);
  const next = Date.UTC(2026, 10, 28, 20, 0);
  assert.equal(g.yekaterinburgDateKey(day), '2026-11-28');
  assert.equal(g.yekaterinburgDateKey(next), '2026-11-29');
  assert.equal(g.pickArtId([3, 1, 2], '2026-11-28'), g.pickArtId([1, 2, 3], '2026-11-28'));
  const keysBefore = aotdKeys();
  const sendsBefore = calls.filter(c => c.method === 'sendPhoto').length;
  g._setNow(() => day);
  const a = await api('GET', '/api/gallery/art-of-day');
  const b = await api('GET', '/api/gallery/art-of-day');
  assert.equal(a.status, 200);
  assert.equal(a.json.date, '2026-11-28');
  assert.equal(a.json.art.id, b.json.art.id);
  assert.equal(a.json.art.hasImage, true);
  assert.equal(Object.keys(a.json).sort().join(), 'art,date');
  assert.equal(aotdKeys(), keysBefore);
  assert.equal(calls.filter(c => c.method === 'sendPhoto').length, sendsBefore);
  g._setNow(() => next);
  const c = await api('GET', '/api/gallery/art-of-day');
  assert.equal(c.json.date, '2026-11-29');
  assert.equal(aotdKeys(), keysBefore);
  g._setNow(() => Date.now());
});

test('art of the day post runs from the scheduler, and a stuck pending flag is retried', async () => {
  linkChannel();
  const day = Date.UTC(2026, 5, 2, 8, 0);
  g._setNow(() => day);
  const date = g.yekaterinburgDateKey(day);
  db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
    .run(`gallery.aotd.posted.${date}`, `pending:${day - 11 * 60_000}`);
  calls.length = 0;
  process.env.GALLERY_ART_OF_DAY_POST = '1';
  await g.postArtOfDayIfDue(day);
  await g.postArtOfDayIfDue(day);
  const posts = calls.filter(c => c.method === 'sendPhoto');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.chat_id, -1004428564359);
  assert.match(posts[0].body.caption, /02\.06\.2026/);
  assert.equal((db.prepare('SELECT v FROM kv WHERE k = ?').get(`gallery.aotd.posted.${date}`) as any).v, '1');
  delete process.env.GALLERY_ART_OF_DAY_POST;
  g._setNow(() => Date.now());
});

test('share is prepared for the initData user and rate limited; empty file cannot be shared', async () => {
  const id = g.recordGalleryArt({
    publishedId: 6001, fileId: 'SHAREFILE', url: 'https://t.me/c/1/s', sha: 'sha-share',
    createdAt: Date.now(), tags: [], xUrl: 'https://x.com/quanty/status/3', authorKey: 'tg:1',
  });
  assert.equal((await api('POST', '/api/gallery/' + id + '/share')).status, 401);
  const ok = await api('POST', '/api/gallery/' + id + '/share', { user: { id: 900, name: 'Fan' } });
  assert.deepEqual(ok.json, { preparedMessageId: 'prep-900' });
  assert.equal(shareBody.body.user_id, 900);
  assert.equal(shareBody.body.allow_channel_chats, true);
  assert.equal(shareBody.body.result.photo_file_id, 'SHAREFILE');
  let last = ok.status;
  for (let i = 0; i < 10; i++) last = (await api('POST', '/api/gallery/' + id + '/share', { user: { id: 900, name: 'Fan' } })).status;
  assert.equal(last, 429);
  const empty = (db.prepare("SELECT id FROM gallery_arts WHERE sha = 'abc123'").get() as any).id;
  assert.equal((await api('POST', '/api/gallery/' + empty + '/share', { user: { id: 901, name: 'Z' } })).status, 409);
});

test('admin can hide an art; it leaves the grid', async () => {
  const id = g.recordGalleryArt({
    publishedId: 7001, fileId: 'HIDE', url: 'https://t.me/c/1/h', sha: 'sha-hide',
    createdAt: Date.now(), tags: ['hide'], authorKey: 'tg:1',
  });
  assert.equal((await api('DELETE', '/api/gallery/' + id)).status, 403);
  const hidden = await api('DELETE', '/api/gallery/' + id, { token: 'adm-test' });
  assert.deepEqual(hidden.json, { ok: true, hidden: true });
  assert.equal((await api('GET', '/api/gallery/' + id)).status, 404);
  const list = await api('GET', '/api/gallery?tag=hide');
  assert.equal(list.json.total, 0);
});

test('community routes still answer and publish meta rejects a bad x_url', async () => {
  assert.equal((await api('GET', '/api/health')).status, 200);
  const top = await api('GET', '/api/top?period=week');
  assert.equal(top.status, 200);
  assert.ok(Array.isArray(top.json.top));
  assert.equal(g.parsePublishMeta({ x_url: 'http://x.com/a' }).ok, false);
});

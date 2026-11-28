import { test, after } from 'node:test';
import assert from 'node:assert';
import { createHash, createHmac } from 'node:crypto';

process.env.DATA_DIR = '/tmp/quanty-test-gallery-' + process.pid;
process.env.TELEGRAM_BOT_TOKEN = '123:TEST';
process.env.TELEGRAM_BOT_ID = '123';
process.env.PORT = '0';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.ADMIN_TOKEN = 'adm-test';
delete process.env.PUBLIC_URL;
delete process.env.DISCORD_BOT_TOKEN;
delete process.env.RAILWAY_PUBLIC_DOMAIN;
delete process.env.GALLERY_ART_OF_DAY_POST;

const g = await import('../src/gallery.ts');
const ch = await import('../src/channel.ts');
const calls: { method: string; body: any }[] = [];
ch._setApi(async (method: string, body: any = {}) => {
  calls.push({ method, body });
  if (method === 'sendPhoto') {
    const photo = body.photo instanceof Uint8Array ? `FILE-${body.photo[12]}` : body.photo;
    return { ok: true, result: { message_id: 800 + calls.length, photo: [{ file_id: photo }] } };
  }
  return { ok: true, result: { message_id: 1 } };
});
let shareBody: any = null;
g._setShareApi(async (method: string, body: any = {}) => {
  shareBody = { method, body };
  if (body.user_id === 404) return { ok: false, description: 'USER_INVALID' };
  return { ok: true, result: { id: 'prep-' + body.user_id, expiration_date: 1 } };
});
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

function sign(user: { id: number; name: string }) {
  const fields: Record<string, string> = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: user.id, first_name: user.name }) };
  const dc = Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update('123:TEST').digest();
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', secret).update(dc).digest('hex') }).toString();
}
async function api(method: string, path: string, opts: { user?: { id: number; name: string }; body?: unknown; token?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.user) headers['x-telegram-init-data'] = sign(opts.user);
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.token) headers.authorization = 'Bearer ' + opts.token;
  const res = await fetch(base + path, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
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

test('migration copies published arts and does not touch existing rows', () => {
  const optBefore = Number((db.prepare('SELECT COUNT(*) c FROM options').get() as any).c);
  db.prepare('INSERT INTO published_arts (ts, sha, tg_url) VALUES (?, ?, ?)').run(1_700_000_000_000, 'abc123', 'https://t.me/c/1/9');
  const n = g.backfillPublishedArts();
  assert.ok(n >= 1);
  assert.equal(g.backfillPublishedArts(), 0);
  const row = db.prepare('SELECT url, sha, file_id, author_key FROM gallery_arts WHERE sha = ?').get('abc123') as any;
  assert.equal(row.url, 'https://t.me/c/1/9');
  assert.equal(row.file_id, '');
  assert.equal(row.author_key, `tg:${OWNER}`);
  assert.equal((db.prepare('SELECT tg_url FROM published_arts WHERE sha = ?').get('abc123') as any).tg_url, 'https://t.me/c/1/9');
  assert.equal(Number((db.prepare('SELECT COUNT(*) c FROM options').get() as any).c), optBefore);
});

test('publish-art stores file id, hash, tags, x_url and default author', async () => {
  linkChannel();
  const bytes = jpeg(4);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const r = await api('POST', '/api/publish-art', {
    token: 'adm-test',
    body: { image: Buffer.from(bytes).toString('base64'), tags: ['Winter', '#night'], x_url: 'https://x.com/quanty/status/9' },
  });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.galleryId > 0, true);
  const art = await api('GET', '/api/gallery/' + r.json.galleryId);
  assert.equal(art.status, 200);
  assert.equal(art.json.fileId, 'FILE-4');
  assert.equal(art.json.sha, sha);
  assert.deepEqual(art.json.tags, ['winter', 'night']);
  assert.equal(art.json.xUrl, 'https://x.com/quanty/status/9');
  assert.equal(art.json.likes, 0);
  assert.equal(art.json.liked, false);
  assert.equal((db.prepare('SELECT author_key FROM gallery_arts WHERE id = ?').get(r.json.galleryId) as any).author_key, `tg:${OWNER}`);
  const dup = await api('POST', '/api/publish-art', { token: 'adm-test', body: { image: Buffer.from(bytes).toString('base64') } });
  assert.equal(dup.status, 409);
  assert.equal(Number((db.prepare('SELECT COUNT(*) c FROM gallery_arts WHERE sha = ?').get(sha) as any).c), 1);
});

test('list: pagination, sort=top, tag filter, tags endpoint', async () => {
  const baseId = 3000;
  for (let i = 0; i < 25; i++) {
    g.recordGalleryArt({
      publishedId: baseId + i, fileId: 'F' + i, url: 'https://t.me/c/1/' + i, sha: 'sha-' + i,
      createdAt: 1_800_000_000_000 + i * 1000, tags: i % 2 ? ['winter'] : ['neon'], authorKey: 'tg:111',
    });
  }
  const newest = await api('GET', '/api/gallery?sort=new&page=1');
  assert.equal(newest.status, 200);
  assert.equal(newest.json.pageSize, 20);
  assert.equal(newest.json.arts.length, 20);
  assert.ok(newest.json.total >= 25);
  assert.ok(newest.json.arts[0].createdAt >= newest.json.arts[1].createdAt);
  const page2 = await api('GET', '/api/gallery?page=2&sort=new');
  assert.equal(page2.json.arts.length, newest.json.total - 20);
  assert.equal(page2.json.page, 2);

  const winterId = (db.prepare("SELECT id FROM gallery_arts WHERE sha = 'sha-1'").get() as any).id;
  await api('POST', '/api/gallery/' + winterId + '/like', { user: { id: 501, name: 'A' } });
  await api('POST', '/api/gallery/' + winterId + '/like', { user: { id: 502, name: 'B' } });
  const neonId = (db.prepare("SELECT id FROM gallery_arts WHERE sha = 'sha-0'").get() as any).id;
  await api('POST', '/api/gallery/' + neonId + '/like', { user: { id: 503, name: 'C' } });
  const top = await api('GET', '/api/gallery?sort=top&tag=winter');
  assert.equal(top.status, 200);
  assert.equal(top.json.tag, 'winter');
  assert.equal(top.json.sort, 'top');
  assert.ok(top.json.arts.every((a: any) => a.tags.includes('winter')));
  assert.equal(top.json.arts[0].id, winterId);
  assert.equal(top.json.arts[0].likes, 2);
  const liked = await api('GET', '/api/gallery/' + winterId, { user: { id: 501, name: 'A' } });
  assert.equal(liked.json.liked, true);
  const anon = await api('GET', '/api/gallery/' + winterId);
  assert.equal(anon.json.liked, false);

  const tags = await api('GET', '/api/gallery/tags');
  const winter = tags.json.tags.find((t: any) => t.tag === 'winter');
  const neon = tags.json.tags.find((t: any) => t.tag === 'neon');
  assert.equal(winter.count, 13); // 12 seeded + the published art
  assert.equal(neon.count, 13);
  assert.equal(await api('GET', '/api/gallery?sort=hot').then(r => r.status), 400);
  assert.equal((await api('GET', '/api/gallery/999999')).status, 404);
});

test('likes: one per user, unlike, XP with author anti-farm', async () => {
  g._setNow(() => 1_900_000_000_000);
  const id = g.recordGalleryArt({
    publishedId: 4001, fileId: 'FA', url: 'https://t.me/c/1/a', sha: 'sha-like',
    createdAt: 1_900_000_000_000, tags: [], authorKey: 'tg:111',
  });
  const other = g.recordGalleryArt({
    publishedId: 4002, fileId: 'FB', url: 'https://t.me/c/1/b', sha: 'sha-like-2',
    createdAt: 1_900_000_001_000, tags: [], authorKey: 'tg:111',
  });
  const noAuth = await api('POST', '/api/gallery/' + id + '/like');
  assert.equal(noAuth.status, 401);

  const before = xpOf(77);
  const put = await api('POST', '/api/gallery/' + id + '/like', { user: { id: 77, name: 'Fan' } });
  assert.deepEqual(put.json, { liked: true, likes: 1 });
  assert.equal(xpOf(77), before + 1);
  const log = db.prepare("SELECT reason, event_key, amount FROM xp_log WHERE user_key = 'tg:77' AND reason = 'like'").all() as any[];
  assert.deepEqual(log.map(r => r.event_key), [`like:${id}:77`]);

  const again = await api('POST', '/api/gallery/' + id + '/like', { user: { id: 77, name: 'Fan' } });
  assert.deepEqual(again.json, { liked: true, likes: 1 });
  assert.equal(xpOf(77), before + 1);

  const ownBefore = xpOf(111);
  const own = await api('POST', '/api/gallery/' + id + '/like', { user: { id: 111, name: 'Author' } });
  assert.deepEqual(own.json, { liked: true, likes: 2 });
  assert.equal(xpOf(111), ownBefore);

  const off = await api('DELETE', '/api/gallery/' + id + '/like', { user: { id: 77, name: 'Fan' } });
  assert.deepEqual(off.json, { liked: false, likes: 1 });
  assert.equal(xpOf(77), before + 1);
  const back = await api('POST', '/api/gallery/' + id + '/like', { user: { id: 77, name: 'Fan' } });
  assert.deepEqual(back.json, { liked: true, likes: 2 });
  assert.equal(xpOf(77), before + 1);

  const second = await api('POST', '/api/gallery/' + other + '/like', { user: { id: 88, name: 'G' } });
  assert.equal(second.json.liked, true);
  g._setNow(() => 1_900_000_000_000);
  const cooled = await api('POST', '/api/gallery/' + id + '/like', { user: { id: 88, name: 'G' } });
  assert.equal(cooled.json.liked, true);
  assert.equal(xpOf(88), 1);
  g._setNow(() => Date.now());
});

test('art of the day is stable within a Yekaterinburg date and changes after midnight', async () => {
  const day = Date.UTC(2026, 10, 28, 10, 0);
  const next = Date.UTC(2026, 10, 28, 20, 0);
  assert.equal(g.yekaterinburgDateKey(day), '2026-11-28');
  assert.equal(g.yekaterinburgDateKey(next), '2026-11-29');
  assert.equal(g.pickArtId([3, 1, 2], '2026-11-28'), g.pickArtId([1, 2, 3], '2026-11-28'));

  g._setNow(() => day);
  const a = await api('GET', '/api/gallery/art-of-day');
  assert.equal(a.status, 200);
  assert.equal(a.json.date, '2026-11-28');
  assert.equal(a.json.tz, 'Asia/Yekaterinburg');
  const extra = g.recordGalleryArt({
    publishedId: 5001, fileId: 'LATE', url: 'https://t.me/c/1/late', sha: 'sha-late',
    createdAt: day, tags: [], authorKey: 'tg:1',
  });
  const b = await api('GET', '/api/gallery/art-of-day');
  assert.equal(b.json.art.id, a.json.art.id);
  assert.notEqual(b.json.art.id, extra);
  g._setNow(() => next);
  const c = await api('GET', '/api/gallery/art-of-day');
  assert.equal(c.json.date, '2026-11-29');
  assert.notEqual((db.prepare("SELECT v FROM kv WHERE k = 'gallery.aotd.2026-11-28'").get() as any).v, undefined);
  g._setNow(() => Date.now());
});

test('art of the day channel post is off unless GALLERY_ART_OF_DAY_POST is set, and posts once', async () => {
  linkChannel();
  db.prepare("UPDATE gallery_arts SET file_id = 'FILLED' WHERE file_id = ''").run();
  const day = Date.UTC(2026, 5, 2, 8, 0);
  g._setNow(() => day);
  delete process.env.GALLERY_ART_OF_DAY_POST;
  calls.length = 0;
  const first = await api('GET', '/api/gallery/art-of-day');
  assert.equal(first.json.date, '2026-06-02');
  assert.equal(calls.filter(c => c.method === 'sendPhoto').length, 0);

  process.env.GALLERY_ART_OF_DAY_POST = '1';
  await api('GET', '/api/gallery/art-of-day');
  await api('GET', '/api/gallery/art-of-day');
  const posts = calls.filter(c => c.method === 'sendPhoto');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.chat_id, -1004428564359);
  assert.equal(posts[0].body.photo, first.json.art.fileId);
  assert.match(posts[0].body.caption, /Арт дня/);
  assert.match(posts[0].body.caption, /02\.06\.2026/);
  delete process.env.GALLERY_ART_OF_DAY_POST;
  g._setNow(() => Date.now());
});

test('share prepares an inline photo for the initData user', async () => {
  const id = g.recordGalleryArt({
    publishedId: 6001, fileId: 'SHAREFILE', url: 'https://t.me/c/1/s', sha: 'sha-share',
    createdAt: Date.now(), tags: [], xUrl: 'https://x.com/quanty/status/3', authorKey: 'tg:1',
  });
  const missing = await api('POST', '/api/gallery/' + id + '/share');
  assert.equal(missing.status, 401);
  const ok = await api('POST', '/api/gallery/' + id + '/share', { user: { id: 77, name: 'Fan' } });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json, { preparedMessageId: 'prep-77' });
  assert.equal(shareBody.method, 'savePreparedInlineMessage');
  assert.equal(shareBody.body.user_id, 77);
  assert.equal(shareBody.body.allow_user_chats, true);
  assert.equal(shareBody.body.allow_bot_chats, true);
  assert.equal(shareBody.body.allow_group_chats, true);
  assert.equal(shareBody.body.allow_channel_chats, true);
  assert.equal(shareBody.body.result.type, 'photo');
  assert.equal(shareBody.body.result.photo_file_id, 'SHAREFILE');
  const empty = g.recordGalleryArt({
    publishedId: 6002, fileId: '', url: 'https://t.me/c/1/empty', sha: 'sha-nofile',
    createdAt: Date.now(), tags: [], authorKey: 'tg:1',
  });
  assert.equal((await api('POST', '/api/gallery/' + empty + '/share', { user: { id: 77, name: 'Fan' } })).status, 409);
  assert.equal((await api('POST', '/api/gallery/999999/share', { user: { id: 77, name: 'Fan' } })).status, 404);
});

test('community routes still answer', async () => {
  assert.equal((await api('GET', '/api/health')).status, 200);
  const top = await api('GET', '/api/top?period=week');
  assert.equal(top.status, 200);
  assert.equal(top.json.period, 'week');
  assert.ok(Array.isArray(top.json.top));
});

test('publish meta rejects a bad x_url before any post', () => {
  const bad = g.parsePublishMeta({ x_url: 'http://x.com/a' });
  assert.equal(bad.ok, false);
  const good = g.parsePublishMeta({ tags: 'a, b', author: '42' });
  assert.deepEqual(good, { ok: true, tags: ['a', 'b'], xUrl: '', authorKey: 'tg:42' });
});

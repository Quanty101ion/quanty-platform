import { test, after } from 'node:test';
import assert from 'node:assert';

// Fake token only: tgMode is "full" so /api/publish-art accepts the request; every Telegram call is stubbed.
process.env.DATA_DIR = '/tmp/quanty-test-gallery-auth-' + process.pid;
process.env.TELEGRAM_BOT_TOKEN = '999:FAKE-AUTH-TEST';
process.env.ADMIN_TOKEN = 'adm-auth-test';
process.env.PUBLISH_KEY = 'pk-auth-test';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.PORT = '0';
delete process.env.PUBLIC_URL;
delete process.env.RAILWAY_PUBLIC_DOMAIN;
delete process.env.DISCORD_BOT_TOKEN;
delete process.env.GALLERY_ART_OF_DAY_POST;

const origFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const u = new URL(String(input?.url || input || ''));
  if (u.hostname !== '127.0.0.1') throw new Error('network blocked in test: ' + u.hostname);
  return origFetch(input, init);
}) as typeof fetch;

const ch = await import('../src/channel.ts');
let nextId = 500;
ch._setApi(async (method: string) => {
  if (method === 'sendPhoto') { const id = nextId++; return { ok: true, result: { message_id: id, photo: [{ file_id: 'T' + id }, { file_id: 'L' + id }] } }; }
  return { ok: true, result: { message_id: nextId++ } };
});
const pub = await import('../src/publish.ts');
pub.setDiscordSender(async () => ({ status: 'skipped' } as any));
const { db } = await import('../src/db.ts');
const { server } = await import('../src/server.ts');
await new Promise<void>(r => server.listening ? r() : server.once('listening', () => r()));
const addr = server.address();
const base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
after(() => new Promise<void>(r => server.close(() => r())));

const ins = db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v');
for (const [k, v] of [['ch.id', '-1004428564359'], ['ch.post', '1'], ['ch.title', 'Quanty'], ['ch.username', ''], ['ch.edit', '1']]) ins.run(k, v);

const jpeg = (n: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, n, n]).toString('base64');
const post = (token: string, body: unknown) => fetch(base + '/api/publish-art', {
  method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body),
});

test('author (who gets like XP) can be set only with ADMIN_TOKEN, not with PUBLISH_KEY', async () => {
  const spoof = await post('pk-auth-test', { image: jpeg(1), author: 'tg:42' });
  assert.equal(spoof.status, 403);
  const q = await fetch(base + '/api/publish-art?author=tg:42', {
    method: 'POST', headers: { authorization: 'Bearer pk-auth-test', 'content-type': 'application/json' }, body: JSON.stringify({ image: jpeg(2) }),
  });
  assert.equal(q.status, 403, 'query author too');
  assert.equal(Number((db.prepare('SELECT COUNT(*) c FROM published_arts').get() as any).c), 0, 'nothing was posted');

  const plain = await post('pk-auth-test', { image: jpeg(3), tags: 'night', x_url: 'https://x.com/quanty/status/77' });
  assert.equal(plain.status, 200);
  const pj: any = await plain.json();
  const row = db.prepare('SELECT author_key, tags FROM gallery_arts WHERE id = ?').get(pj.galleryId) as any;
  assert.equal(row.author_key, 'tg:6346641244', 'PUBLISH_KEY without author: channel owner');
  assert.equal((db.prepare('SELECT x_url FROM published_arts WHERE id = ?').get(pj.id) as any).x_url, 'https://x.com/quanty/status/77');

  const admin = await post('adm-auth-test', { image: jpeg(4), author: 'tg:42' });
  assert.equal(admin.status, 200);
  const aj: any = await admin.json();
  assert.equal((db.prepare('SELECT author_key FROM gallery_arts WHERE id = ?').get(aj.galleryId) as any).author_key, 'tg:42');
});

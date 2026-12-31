import { test, after } from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';

process.env.DATA_DIR = '/tmp/quanty-test-vk-publish-' + process.pid;
process.env.ADMIN_TOKEN = 'adm-vk';
process.env.PUBLISH_KEY = '';
process.env.PORT = '0';
process.env.PUBLIC_URL = 'https://quanty-hub-production.up.railway.app';
process.env.TELEGRAM_BOT_TOKEN = '999:TEST';
process.env.TELEGRAM_WEBHOOK_SECRET = '';
process.env.DISCORD_BOT_TOKEN = '';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.MONITOR_ALERTS = '0';
process.env.WEEKLY_POLL = '';
delete process.env.VK_ART_AUTOPOST;
delete process.env.VK_SERVICE_TOKEN;

const vk = await import('../src/vkauth.ts');
const vp = await import('../src/vkpost.ts');
const ch = await import('../src/channel.ts');
const pub = await import('../src/publish.ts');
const { db } = await import('../src/db.ts');
const { server } = await import('../src/server.ts');
if (!server.listening) await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as AddressInfo).port;
after(() => { server.close(); setTimeout(() => process.exit(0), 50).unref(); });

const call = (method: string, path: string, body?: unknown, auth = 'Bearer adm-vk') => new Promise<{ status: number; json: any; text: string; type: string }>((resolve, reject) => {
  const data = body === undefined ? undefined : JSON.stringify(body);
  const req = http.request({ host: '127.0.0.1', port, path, method, headers: { ...(auth ? { authorization: auth } : {}), ...(data ? { 'content-type': 'application/json' } : {}) } }, res => {
    let s = ''; res.on('data', c => s += c); res.on('end', () => {
      let json: any = {};
      try { json = JSON.parse(s || '{}'); } catch { json = {}; }
      resolve({ status: res.statusCode || 0, json, text: s, type: String(res.headers['content-type'] || '') });
    });
  });
  req.on('error', reject); req.end(data);
});

const jpeg = (n: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, n, n]);
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');

let mid = 8000;
ch._setApi(async (method: string) => {
  if (method === 'getChat') return { ok: true, result: { id: -1004428564359, type: 'channel', title: 'Quanty family', username: 'quanty_family' } };
  if (method === 'getChatMember') return { ok: true, result: { status: 'administrator', can_post_messages: true, can_edit_messages: true } };
  if (method === 'sendPhoto') { const m = mid++; return { ok: true, result: { message_id: m, photo: [{ file_id: `small${m}`, width: 90, height: 90 }, { file_id: `big${m}`, width: 1280, height: 1280 }] } }; }
  return { ok: true, result: {} };
});
await ch.handleChannelUpdate({ message: { message_id: 1, text: '/linkchannel -1004428564359', chat: { id: 6346641244, type: 'private' }, from: { id: 6346641244 } } });
pub.setDiscordSender(async () => ({ status: 'sent', messageId: 'd1' }));
pub._setXArtPoster(async () => ({ status: 'skipped', reason: 'test' }));

test('GET /vk/connect and /vk/callback respond, connect page asks for wall photos and keeps PKCE on the server', async () => {
  const page = await call('GET', '/vk/connect', undefined, '');
  assert.strictEqual(page.status, 200);
  assert.match(page.type, /text\/html/);
  assert.match(page.text, /vk-connect\.js/);
  assert.match(page.text, /@vkid\/sdk@2\.6\.12/);
  assert.match(page.text, /wall, photos и groups/);
  assert.doesNotMatch(page.text, /offline/);
  const cb = await call('GET', '/vk/callback', undefined, '');
  assert.strictEqual(cb.status, 200);
  assert.match(cb.text, /VK callback/);
  assert.doesNotMatch(cb.text, /<script/i);
  const head = await call('HEAD', '/vk/connect', undefined, '');
  assert.strictEqual(head.status, 200);
});

test('admin VK status and start require ADMIN_TOKEN and never return tokens or the PKCE verifier', async () => {
  vk.vkDisconnect();
  assert.strictEqual((await call('GET', '/api/admin/vk', undefined, '')).status, 403);
  const st = await call('GET', '/api/admin/vk');
  assert.strictEqual(st.status, 200);
  assert.strictEqual(st.json.connected, false);
  assert.deepStrictEqual(st.json.needed, ['wall', 'photos']);
  assert.ok(!JSON.stringify(st.json).includes('access'));
  const start = await call('GET', '/api/admin/vk/start');
  assert.strictEqual(start.status, 200);
  assert.strictEqual(start.json.scope, 'wall photos groups');
  assert.strictEqual(start.json.redirectUrl, 'https://quanty-hub-production.up.railway.app/vk/callback');
  assert.ok(start.json.codeChallenge);
  assert.ok(start.json.state.length >= 32);
  assert.strictEqual(start.json.verifier, undefined);
  assert.strictEqual(start.json.codeVerifier, undefined);
  const pending = JSON.parse((db.prepare('SELECT v FROM kv WHERE k = ?').get('vk.oauth.pending') as any).v);
  const expect = createHash('sha256').update(pending.verifier).digest('base64url');
  assert.strictEqual(start.json.codeChallenge, expect);
});

test('code exchange stores tokens server-side, refresh rotates them, status shows wall photos groups without requiring groups to post', async () => {
  vk.vkDisconnect();
  const start = vk.vkStart();
  assert.ok(start.ok);
  const tokenCalls: { body: string }[] = [];
  vk._setVkAuthFetch((async (_url: any, init: any) => {
    tokenCalls.push({ body: String(init.body) });
    const n = tokenCalls.length;
    return new Response(JSON.stringify({
      access_token: `vk-access-${n}`,
      refresh_token: `vk-refresh-${n}`,
      expires_in: n === 1 ? 1 : 3600,
      user_id: 42,
      scope: 'wall photos groups',
    }), { status: 200 });
  }) as typeof fetch);

  const bad = await vk.vkExchange('code1', 'dev1', 'wrong-state');
  assert.strictEqual(bad.ok, false);
  const again = vk.vkStart();
  assert.ok(again.ok);
  const ok = await vk.vkExchange('code1', 'dev1', again.state);
  assert.ok(ok.ok);
  assert.match(tokenCalls[0].body, /grant_type=authorization_code/);
  assert.match(tokenCalls[0].body, /code_verifier=/);
  assert.doesNotMatch(tokenCalls[0].body, /access_token=/);
  const stored = JSON.parse((db.prepare('SELECT v FROM kv WHERE k = ?').get('vk.oauth') as any).v);
  assert.strictEqual(stored.access, 'vk-access-1');
  assert.strictEqual(stored.deviceId, 'dev1');
  const st = vk.vkStatus();
  assert.strictEqual(st.connected, true);
  assert.deepStrictEqual(st.scopes, ['wall', 'photos', 'groups']);
  assert.deepStrictEqual(st.missing, []);
  assert.deepStrictEqual(st.optionalMissing, []);
  assert.ok(!JSON.stringify(st).includes('vk-access'));
  assert.ok(!JSON.stringify(st).includes('vk-refresh'));

  const tok = await vk.vkAccessToken();
  assert.strictEqual(tok, 'vk-access-2');
  assert.match(tokenCalls[1].body, /grant_type=refresh_token/);
  assert.match(tokenCalls[1].body, /refresh_token=vk-refresh-1/);
  assert.match(tokenCalls[1].body, /device_id=dev1/);

  const httpSt = await call('GET', '/api/admin/vk');
  assert.strictEqual(httpSt.json.connected, true);
  assert.ok(!JSON.stringify(httpSt.json).includes('vk-access'));
  const health = await call('GET', '/api/health', undefined, '');
  assert.strictEqual(health.json.vk, true);
  assert.ok(!JSON.stringify(health.json).includes('vk-access'));
  vk._setVkAuthFetch(null);
});

test('wall post uploads one photo to group 240416218 even when groups is not granted', async () => {
  vk.vkDisconnect();
  const start = vk.vkStart();
  assert.ok(start.ok);
  vk._setVkAuthFetch((async () => new Response(JSON.stringify({
    access_token: 'wall-token', refresh_token: 'wall-refresh', expires_in: 3600, user_id: 7, scope: 'wall photos',
  }), { status: 200 })) as typeof fetch);
  assert.ok((await vk.vkExchange('c', 'd', start.state)).ok);

  const calls: { url: string; body: string }[] = [];
  vp._setVkFetch((async (url: any, init: any) => {
    const u = String(url);
    calls.push({ url: u, body: typeof init.body === 'string' ? init.body : '' });
    if (u.includes('photos.getWallUploadServer')) return new Response(JSON.stringify({ response: { upload_url: 'https://pu.vk.ru/upload.php' } }), { status: 200 });
    if (u === 'https://pu.vk.ru/upload.php') return new Response(JSON.stringify({ server: 1, photo: '[{}]', hash: 'abc' }), { status: 200 });
    if (u.includes('photos.saveWallPhoto')) return new Response(JSON.stringify({ response: [{ owner_id: -240416218, id: 99 }] }), { status: 200 });
    if (u.includes('wall.post')) return new Response(JSON.stringify({ response: { post_id: 17 } }), { status: 200 });
    return new Response('{}', { status: 500 });
  }) as typeof fetch);

  process.env.VK_ART_TEXT = 'этот текст не должен попасть в VK';
  const posted = await vp.postArtToVk(jpeg(1), 'image/jpeg', process.env, { text: 'и этот тоже' });
  assert.strictEqual(posted.status, 'posted');
  if (posted.status === 'posted') assert.strictEqual(posted.url, 'https://vk.com/wall-240416218_17');
  assert.match(calls[0].body, /group_id=240416218/);
  assert.match(calls[0].body, /access_token=wall-token/);
  const wall = calls.find(c => c.url.includes('wall.post'))!;
  assert.match(wall.body, /owner_id=-240416218/);
  assert.match(wall.body, /from_group=1/);
  assert.match(wall.body, /attachments=photo-240416218_99/);
  assert.match(wall.body, /v=5.199/);
  assert.doesNotMatch(wall.body, /(?:^|&)message=/);
  delete process.env.VK_ART_TEXT;

  vp._setVkFetch(null);
  vk._setVkAuthFetch(null);
});

test('empty VK upload photo is retried and is not sent to saveWallPhoto', async () => {
  vk.vkDisconnect();
  const start = vk.vkStart();
  assert.ok(start.ok);
  vk._setVkAuthFetch((async () => new Response(JSON.stringify({
    access_token: 'wall-token', refresh_token: 'wall-refresh', expires_in: 3600, user_id: 7, scope: 'wall photos',
  }), { status: 200 })) as typeof fetch);
  assert.ok((await vk.vkExchange('c', 'd', start.state)).ok);
  let uploads = 0;
  let servers = 0;
  const saved: string[] = [];
  vp._setVkFetch((async (url: any, init: any) => {
    const u = String(url);
    if (u.includes('photos.getWallUploadServer')) { servers++; return new Response(JSON.stringify({ response: { upload_url: 'https://pu.vk.ru/upload.php' } }), { status: 200 }); }
    if (u === 'https://pu.vk.ru/upload.php') {
      uploads++;
      const photo = uploads === 1 ? '[]' : '[{"photo":"ok"}]';
      return new Response(JSON.stringify({ server: 1, photo, hash: 'abc' }), { status: 200 });
    }
    if (u.includes('photos.saveWallPhoto')) { saved.push(String(init.body)); return new Response(JSON.stringify({ response: [{ owner_id: -240416218, id: 77 }] }), { status: 200 }); }
    if (u.includes('wall.post')) return new Response(JSON.stringify({ response: { post_id: 18 } }), { status: 200 });
    return new Response('{}', { status: 500 });
  }) as typeof fetch);
  const posted = await vp.postArtToVk(jpeg(3), 'image/jpeg');
  assert.strictEqual(posted.status, 'posted');
  assert.strictEqual(uploads, 2);
  assert.strictEqual(servers, 2);
  assert.strictEqual(saved.length, 1);
  assert.match(saved[0], /photo=/);
  assert.doesNotMatch(saved[0], /photo=%5B%5D/);
  vp._setVkFetch(null);
  vk._setVkAuthFetch(null);
  vk.vkDisconnect();
});

test('VK upload re-encodes a real PNG to JPEG with no alpha and a side of at most 2560', async () => {
  const sharp = (await import('sharp')).default;
  const png = await sharp({ create: { width: 3000, height: 1000, channels: 4, background: { r: 20, g: 40, b: 80, alpha: 0.4 } } }).png().toBuffer();
  const jpeg = await vp.jpegForVk(new Uint8Array(png));
  const meta = await sharp(jpeg).metadata();
  assert.strictEqual(meta.format, 'jpeg');
  assert.strictEqual(meta.hasAlpha, false);
  assert.ok((meta.width || 0) <= 2560 && (meta.height || 0) <= 2560);
  assert.strictEqual(meta.width, 2560);
});

test('publishPlainArt still succeeds when VK fails, and stores vk_url when VK posts', async () => {
  let mode: 'fail' | 'posted' = 'fail';
  const vkTexts: unknown[] = [];
  pub._setVkArtPoster(async (_b, _m, opts) => {
    vkTexts.push(opts?.text);
    return mode === 'fail' ? { status: 'failed', error: 'vk down' } : { status: 'posted', url: 'https://vk.com/wall-240416218_21', postId: 21 };
  });
  const fail = await call('POST', '/api/publish-art', { image: b64(jpeg(8)), caption: 'подпись только для X' });
  assert.strictEqual(fail.status, 200);
  assert.strictEqual(fail.json.ok, true);
  assert.strictEqual((db.prepare('SELECT vk_url FROM published_arts WHERE id = ?').get(fail.json.id) as any).vk_url, '');

  mode = 'posted';
  const ok = await call('POST', '/api/publish-art', { image: b64(jpeg(9)), caption: 'подпись только для X' });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual((db.prepare('SELECT vk_url FROM published_arts WHERE id = ?').get(ok.json.id) as any).vk_url, 'https://vk.com/wall-240416218_21');
  assert.deepStrictEqual(vkTexts, ['', '']);
  pub._setVkArtPoster(null);
  vk.vkDisconnect();
});

test('missing token skips VK; missing wall/photos skips; groups is not required', async () => {
  vk.vkDisconnect();
  const skip = await vp.postArtToVk(jpeg(2), 'image/jpeg');
  assert.strictEqual(skip.status, 'skipped');

  const start = vk.vkStart();
  assert.ok(start.ok);
  vk._setVkAuthFetch((async () => new Response(JSON.stringify({
    access_token: 't', refresh_token: 'r', expires_in: 3600, user_id: 1, scope: 'wall',
  }), { status: 200 })) as typeof fetch);
  assert.ok((await vk.vkExchange('c', 'd', start.state)).ok);
  const miss = await vp.postArtToVk(jpeg(2), 'image/jpeg');
  assert.strictEqual(miss.status, 'skipped');
  if (miss.status === 'skipped') assert.match(miss.reason, /photos/);
  vk.vkDisconnect();
  vk._setVkAuthFetch(null);
});

test('admin direct VK upload sends an explicit caption to the community and prevents duplicates', async () => {
  vk.vkDisconnect();
  const start = vk.vkStart();
  assert.ok(start.ok);
  vk._setVkAuthFetch((async () => new Response(JSON.stringify({
    access_token: 'direct-token', refresh_token: 'direct-refresh', expires_in: 3600, user_id: 7, scope: 'wall photos',
  }), { status: 200 })) as typeof fetch);
  assert.ok((await vk.vkExchange('c', 'd', start.state)).ok);
  const posts: URLSearchParams[] = [];
  vp._setVkFetch((async (url: any, init: any) => {
    const u = String(url);
    const respond = (response: any) => new Response(JSON.stringify({ response }), { status: 200 });
    if (u.includes('photos.getWallUploadServer')) return respond({ upload_url: 'https://pu.vk.ru/upload.php' });
    if (u === 'https://pu.vk.ru/upload.php') return new Response(JSON.stringify({ server: 1, photo: '[{}]', hash: 'abc' }), { status: 200 });
    if (u.includes('photos.saveWallPhoto')) return respond([{ owner_id: -240416218, id: 99 }]);
    if (u.endsWith('wall.post')) { posts.push(new URLSearchParams(String(init.body))); return respond({ post_id: 100 + posts.length }); }
    if (u.endsWith('wall.getById')) return respond({ items: [{ id: 100 + posts.length, owner_id: -240416218, from_id: -240416218, text: posts.at(-1)?.get('message') || '', attachments: [{ type: 'photo' }] }] });
    return new Response('{}', { status: 500 });
  }) as typeof fetch);
  try {
    const caption = 'С наступающим 2027 годом!\nHappy New Year 2027!';
    const send = async (id: number, auth: boolean, text?: string) => {
      const r = await fetch(`http://127.0.0.1:${port}/api/admin/vk/direct?confirm=true&tg=${id}`, {
        method: 'POST',
        headers: { ...(auth ? { authorization: 'Bearer adm-vk' } : {}), 'content-type': 'image/jpeg', ...(text ? { 'x-vk-caption': encodeURIComponent(text) } : {}) },
        body: jpeg(1),
      });
      return { status: r.status, body: await r.json() as any };
    };
    assert.strictEqual((await send(90001, false, caption)).status, 403);
    assert.strictEqual(posts.length, 0);
    const first = await send(90001, true, caption);
    assert.strictEqual(first.status, 200, JSON.stringify(first.body));
    assert.strictEqual(posts.length, 1);
    assert.strictEqual(posts[0].get('message'), caption);
    assert.strictEqual(posts[0].get('owner_id'), '-240416218');
    assert.strictEqual(posts[0].get('from_group'), '1');
    assert.strictEqual(first.body.verification.text, caption);
    const duplicate = await send(90001, true, caption);
    assert.strictEqual(duplicate.body.existing, true);
    assert.strictEqual(posts.length, 1);
    const plain = await send(90002, true);
    assert.strictEqual(plain.status, 200);
    assert.strictEqual(posts[1].has('message'), false);
    const status = await call('GET', '/api/admin/vk/direct?from=90001&to=90002');
    assert.strictEqual(status.json.items.length, 2);
  } finally {
    vp._setVkFetch(null);
    vk._setVkAuthFetch(null);
  }
});

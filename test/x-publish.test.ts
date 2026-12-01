import { test, after } from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.DATA_DIR = '/tmp/quanty-test-x-publish-' + process.pid;
process.env.ADMIN_TOKEN = 'adm-x';
process.env.PUBLISH_KEY = '';
process.env.PORT = '0';
process.env.PUBLIC_URL = '';
process.env.TELEGRAM_BOT_TOKEN = '999:TEST';
process.env.TELEGRAM_WEBHOOK_SECRET = '';
process.env.DISCORD_BOT_TOKEN = '';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.MONITOR_ALERTS = '0';
process.env.WEEKLY_POLL = '';
for (const k of ['X_API_KEY', 'X_API_SECRET', 'X_ACCESS_TOKEN', 'X_ACCESS_TOKEN_SECRET', 'X_ACCESS_SECRET', 'X_ART_AUTOPOST', 'X_ART_TEXT', 'X_CLIENT_ID', 'X_CLIENT_SECRET']) delete process.env[k];

const x = await import('../src/xpost.ts');
const xa = await import('../src/xauth.ts');
const ch = await import('../src/channel.ts');
const pub = await import('../src/publish.ts');
const gal = await import('../src/gallery.ts');
const { db } = await import('../src/db.ts');
const { server } = await import('../src/server.ts');
if (!server.listening) await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as AddressInfo).port;
after(() => { server.close(); setTimeout(() => process.exit(0), 50).unref(); });

const call = (method: string, path: string, body?: unknown, auth = 'Bearer adm-x') => new Promise<{ status: number; json: any }>((resolve, reject) => {
  const data = body === undefined ? undefined : JSON.stringify(body);
  const req = http.request({ host: '127.0.0.1', port, path, method, headers: { ...(auth ? { authorization: auth } : {}), ...(data ? { 'content-type': 'application/json' } : {}) } }, res => {
    let s = ''; res.on('data', c => s += c); res.on('end', () => { try { resolve({ status: res.statusCode || 0, json: JSON.parse(s || '{}') }); } catch { resolve({ status: res.statusCode || 0, json: s }); } });
  });
  req.on('error', reject); req.end(data);
});

const KEYS = { X_API_KEY: 'ck', X_API_SECRET: 'cs-secret', X_ACCESS_TOKEN: 'at', X_ACCESS_SECRET: 'ats-secret-value' };
const jpeg = (n: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, n, n]);
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
type XCall = { url: string; body: any; auth: string };
function fakeX(calls: XCall[]) {
  x._setXFetch((async (url: any, init: any) => {
    calls.push({ url: String(url), body: JSON.parse(String(init.body)), auth: String(init.headers.authorization) });
    if (String(url) === x.X_MEDIA_UPLOAD) return new Response(JSON.stringify({ data: { id: '1880000000000000001' } }), { status: 200 });
    return new Response(JSON.stringify({ data: { id: String(1990000000000000000n + BigInt(calls.length)) } }), { status: 201 });
  }) as typeof fetch);
}
const setEnv = (e: Record<string, string>) => Object.assign(process.env, e);
const clearKeys = () => { for (const k of Object.keys(KEYS)) delete process.env[k]; delete process.env.X_ART_AUTOPOST; };

let mid = 7000;
ch._setApi(async (method: string) => {
  if (method === 'getChat') return { ok: true, result: { id: -1004428564359, type: 'channel', title: 'Quanty family', username: 'quanty_family' } };
  if (method === 'getChatMember') return { ok: true, result: { status: 'administrator', can_post_messages: true, can_edit_messages: true } };
  if (method === 'sendPhoto') { const m = mid++; return { ok: true, result: { message_id: m, photo: [{ file_id: `small${m}`, width: 90, height: 90 }, { file_id: `big${m}`, width: 1280, height: 1280 }] } }; }
  return { ok: true, result: {} };
});
await ch.handleChannelUpdate({ message: { message_id: 1, text: '/linkchannel -1004428564359', chat: { id: 6346641244, type: 'private' }, from: { id: 6346641244 } } });
pub.setDiscordSender(async () => ({ status: 'sent', messageId: 'd1' }));

test('health shows x:false without keys and x:true with them, never the keys', async () => {
  clearKeys();
  let h = await call('GET', '/api/health', undefined, '');
  assert.strictEqual(h.json.x, false);
  setEnv(KEYS);
  h = await call('GET', '/api/health', undefined, '');
  assert.strictEqual(h.json.x, true);
  const raw = JSON.stringify(h.json);
  for (const v of Object.values(KEYS)) assert.ok(!raw.includes(v));
  const st = await call('GET', '/api/admin/x');
  assert.deepStrictEqual(st.json, { ready: true, mode: 'oauth1', autopost: false });
  clearKeys();
});

test('publish-art: x=1 posts to X with the caption even when autopost is off; x=0 skips; no flag keeps the old response', async () => {
  setEnv(KEYS);
  const calls: XCall[] = [];
  fakeX(calls);
  const r = await call('POST', '/api/publish-art', { image: b64(jpeg(1)), x: true, caption: 'Новый арт Кванти 🦊' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(r.json.x.status, 'posted');
  assert.strictEqual(calls[1].url, x.X_TWEETS);
  assert.strictEqual(calls[1].body.text, 'Новый арт Кванти 🦊');
  assert.deepStrictEqual(calls[1].body.media, { media_ids: ['1880000000000000001'] });
  assert.match(calls[0].auth, /^OAuth /);
  assert.ok(!calls[0].auth.includes('ats-secret-value'), 'token secret is never sent in clear');
  assert.strictEqual((db.prepare('SELECT x_url FROM published_arts WHERE id = ?').get(r.json.id) as any).x_url, r.json.x.url);

  calls.length = 0;
  const off = await call('POST', '/api/publish-art?x=0', { image: b64(jpeg(2)) });
  assert.strictEqual(off.status, 200);
  assert.strictEqual(off.json.x.status, 'skipped');
  assert.strictEqual(calls.length, 0);

  const plain = await call('POST', '/api/publish-art', { image: b64(jpeg(3)) });
  assert.strictEqual(plain.status, 200);
  assert.strictEqual('x' in plain.json, false, 'old contract: no x field without the flag');
  assert.strictEqual(calls.length, 0, 'autopost off → nothing sent');

  const long = await call('POST', '/api/publish-art', { image: b64(jpeg(4)), x: true, caption: 'a'.repeat(281) });
  assert.strictEqual(long.status, 400);
  clearKeys();
});

test('admin POST /api/admin/arts/:id/x: posts a stored art with a caption, saves x_url, refuses a second post unless force', async () => {
  clearKeys();
  // a published art without X
  const p = await call('POST', '/api/publish-art', { image: b64(jpeg(5)) });
  assert.strictEqual(p.status, 200);
  const id = p.json.id;
  const loaded: string[] = [];
  gal._setFileLoader(async (fileId: string) => { loaded.push(fileId); return { ok: true, bytes: jpeg(5), mime: 'image/jpeg' }; });
  const calls: XCall[] = [];
  fakeX(calls);

  assert.ok([401, 403].includes((await call('POST', `/api/admin/arts/${id}/x`, { confirm: true }, '')).status), 'needs ADMIN_TOKEN');
  assert.strictEqual((await call('POST', `/api/admin/arts/${id}/x`, { caption: 'x' })).status, 400, 'confirm required');
  const noKeys = await call('POST', `/api/admin/arts/${id}/x`, { confirm: true });
  assert.strictEqual(noKeys.status, 503);
  assert.match(noKeys.json.error, /ключей/);
  assert.strictEqual(calls.length, 0);

  setEnv(KEYS);
  const ok = await call('POST', `/api/admin/arts/${id}/x`, { confirm: true, caption: 'Зимний Кванти ❄️' });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.json));
  assert.match(ok.json.x_url, /^https:\/\/x\.com\/Quanty_101_ion\/status\/\d+$/);
  assert.strictEqual(calls[1].body.text, 'Зимний Кванти ❄️');
  assert.ok(loaded[0].startsWith('big'), 'largest Telegram size is used');
  assert.strictEqual((db.prepare('SELECT x_url FROM published_arts WHERE id = ?').get(id) as any).x_url, ok.json.x_url);

  const again = await call('POST', `/api/admin/arts/${id}/x`, { confirm: true });
  assert.strictEqual(again.status, 409);
  assert.strictEqual(again.json.x_url, ok.json.x_url);
  const forced = await call('POST', `/api/admin/arts/${id}/x`, { confirm: true, force: true });
  assert.strictEqual(forced.status, 200);
  assert.notStrictEqual(forced.json.x_url, ok.json.x_url);

  assert.strictEqual((await call('POST', '/api/admin/arts/999999/x', { confirm: true })).status, 404);
  gal._setFileLoader(null);
  clearKeys();
});

test('OAuth 2.0 (new X apps): PKCE start URL, callback stores tokens, Bearer header, refresh on expiry', async () => {
  clearKeys();
  setEnv({ X_CLIENT_ID: 'cid', X_CLIENT_SECRET: 'csec-secret' });
  assert.strictEqual(xa.xAuthMode(), null, 'not connected yet');
  const s = xa.oauth2StartUrl('https://hub.test/x/oauth2/callback');
  assert.ok(s.ok);
  if (!s.ok) return;
  const u = new URL(s.url);
  assert.strictEqual(u.origin + u.pathname, xa.X_AUTHORIZE);
  assert.strictEqual(u.searchParams.get('scope'), 'tweet.read tweet.write users.read media.write offline.access');
  assert.strictEqual(u.searchParams.get('code_challenge_method'), 'S256');
  const tokenCalls: { body: string; auth: string }[] = [];
  let n = 0;
  xa._setXAuthFetch((async (_url: any, init: any) => {
    tokenCalls.push({ body: String(init.body), auth: String(init.headers.authorization || '') });
    n++;
    return new Response(JSON.stringify({ access_token: `acc${n}`, refresh_token: `ref${n}`, expires_in: n === 1 ? 1 : 7200, scope: 'tweet.write media.write' }), { status: 200 });
  }) as typeof fetch);
  assert.strictEqual((await xa.oauth2Callback('code1', 'wrong-state')).ok, false);
  const again = xa.oauth2StartUrl('https://hub.test/x/oauth2/callback');
  const state = again.ok ? new URL(again.url).searchParams.get('state')! : '';
  const cb = await xa.oauth2Callback('code1', state);
  assert.ok(cb.ok);
  assert.match(tokenCalls[0].body, /grant_type=authorization_code/);
  assert.match(tokenCalls[0].body, /code_verifier=/);
  assert.match(tokenCalls[0].auth, /^Basic /);
  assert.strictEqual(xa.xAuthMode(), 'oauth2');
  // first token expires in 1 s → refreshed with the rotated refresh token
  const h = await xa.xAuthorization('POST', x.X_TWEETS);
  assert.strictEqual(h, 'Bearer acc2');
  assert.match(tokenCalls[1].body, /grant_type=refresh_token&refresh_token=ref1/);
  assert.strictEqual(await xa.xAuthorization('POST', x.X_TWEETS), 'Bearer acc2', 'valid token is reused');
  const hh = await call('GET', '/api/health', undefined, '');
  assert.strictEqual(hh.json.x, true);
  assert.ok(!JSON.stringify(hh.json).includes('acc2'));
  xa.oauth2Disconnect();
  assert.strictEqual(xa.xAuthMode(), null);
  xa._setXAuthFetch(null);
  delete process.env.X_CLIENT_ID; delete process.env.X_CLIENT_SECRET;
});

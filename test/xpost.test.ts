import { test } from 'node:test';
import assert from 'node:assert';

process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.TELEGRAM_BOT_TOKEN = '999:TEST';
process.env.MONITOR_ALERTS = '0';
process.env.DATA_DIR = '/tmp/quanty-test-xpost-' + process.pid;
for (const k of ['X_API_KEY', 'X_API_SECRET', 'X_ACCESS_TOKEN', 'X_ACCESS_TOKEN_SECRET', 'X_ART_AUTOPOST', 'X_ART_TEXT']) delete process.env[k];

const x = await import('../src/xpost.ts');
const ch = await import('../src/channel.ts');
const pub = await import('../src/publish.ts');
const { db } = await import('../src/db.ts');

const KEYS = { X_API_KEY: 'ck', X_API_SECRET: 'cs', X_ACCESS_TOKEN: 'at', X_ACCESS_TOKEN_SECRET: 'ats-secret-value' };
const jpeg = (n: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, n, n]);

type Call = { url: string; body: Record<string, any>; auth: string };
function fakeX(calls: Call[], opts: { uploadStatus?: number } = {}) {
  x._setXFetch((async (url: any, init: any) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url: String(url), body, auth: String(init.headers.authorization) });
    if (String(url) === x.X_MEDIA_UPLOAD) {
      if (opts.uploadStatus) return new Response(JSON.stringify({ title: 'Forbidden', detail: 'not allowed' }), { status: opts.uploadStatus });
      return new Response(JSON.stringify({ data: { id: '1880000000000000001', media_key: '3_1' } }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: { id: '1990000000000000002', text: '' } }), { status: 201 });
  }) as typeof fetch);
}

test('off by default: no keys or no X_ART_AUTOPOST means skipped, no request', async () => {
  const calls: Call[] = [];
  fakeX(calls);
  assert.strictEqual(x.xArtAutopostEnabled({}), false);
  assert.strictEqual(x.xArtAutopostEnabled({ ...KEYS }), false);
  assert.strictEqual(x.xArtAutopostEnabled({ X_ART_AUTOPOST: '1' }), false);
  assert.strictEqual(x.xArtAutopostEnabled({ ...KEYS, X_ART_AUTOPOST: '1' }), true);
  assert.strictEqual((await x.postArtToX(jpeg(1), 'image/jpeg', { ...KEYS })).status, 'skipped');
  assert.strictEqual((await x.postArtToX(jpeg(1), 'image/jpeg', { X_ART_AUTOPOST: '1' })).status, 'skipped');
  assert.strictEqual(calls.length, 0);
});

test('upload then post with media_ids, OAuth 1.0a header, picture only unless X_ART_TEXT', async () => {
  const calls: Call[] = [];
  fakeX(calls);
  const r = await x.postArtToX(jpeg(2), 'image/jpeg', { ...KEYS, X_ART_AUTOPOST: '1' });
  assert.deepStrictEqual(r, { status: 'posted', id: '1990000000000000002', url: 'https://x.com/Quanty_101_ion/status/1990000000000000002' });
  assert.strictEqual(calls[0].url, x.X_MEDIA_UPLOAD);
  assert.strictEqual(calls[0].body.media_category, 'tweet_image');
  assert.deepStrictEqual(new Uint8Array(Buffer.from(calls[0].body.media, 'base64')), jpeg(2));
  assert.strictEqual(calls[1].url, x.X_TWEETS);
  assert.deepStrictEqual(calls[1].body, { media: { media_ids: ['1880000000000000001'] } });
  assert.match(calls[0].auth, /^OAuth .*oauth_signature_method="HMAC-SHA1"/);
  assert.ok(!calls[0].auth.includes('ats-secret-value') && !calls[0].auth.includes('cs"'));
  calls.length = 0;
  await x.postArtToX(jpeg(3), 'image/jpeg', { ...KEYS, X_ART_AUTOPOST: '1', X_ART_TEXT: 'Новый арт Кванти' });
  const withText: Record<string, unknown> = calls[1].body;
  assert.strictEqual(withText.text, 'Новый арт Кванти');
});

test('limits and errors: >5 MB and HTTP errors fail without throwing', async () => {
  const calls: Call[] = [];
  fakeX(calls, { uploadStatus: 403 });
  const big = new Uint8Array(x.X_IMAGE_MAX + 1); big[0] = 0xff; big[1] = 0xd8;
  assert.strictEqual((await x.postArtToX(big, 'image/jpeg', { ...KEYS, X_ART_AUTOPOST: '1' })).status, 'failed');
  const r = await x.postArtToX(jpeg(4), 'image/jpeg', { ...KEYS, X_ART_AUTOPOST: '1' });
  assert.strictEqual(r.status, 'failed');
  if (r.status === 'failed') assert.match(r.error, /HTTP 403/);
});

test('publishPlainArt: X runs after Telegram + Discord, saves x_url; a given x_url skips X; X failure keeps the post', async () => {
  const CH = -1004428564359; let mid = 5000;
  ch._setApi(async (method: string) => {
    if (method === 'getChat') return { ok: true, result: { id: CH, type: 'channel', title: 'Quanty family', username: 'quanty_family' } };
    if (method === 'getChatMember') return { ok: true, result: { status: 'administrator', can_post_messages: true, can_edit_messages: true } };
    if (method === 'sendPhoto') return { ok: true, result: { message_id: mid++, photo: [{ file_id: 'f' }] } };
    return { ok: true, result: {} };
  });
  await ch.handleChannelUpdate({ message: { message_id: 1, text: '/linkchannel -1004428564359', chat: { id: 6346641244, type: 'private' }, from: { id: 6346641244 } } });
  const order: string[] = [];
  pub.setDiscordSender(async () => { order.push('discord'); return { status: 'sent', messageId: 'd1' }; });
  pub._setXArtPoster(async () => { order.push('x'); return { status: 'posted', id: '77', url: 'https://x.com/Quanty_101_ion/status/77' }; });
  const r = await pub.publishPlainArt(jpeg(10));
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepStrictEqual(order, ['discord', 'x']);
  assert.strictEqual((db.prepare('SELECT x_url FROM published_arts WHERE id = ?').get(r.id) as any).x_url, 'https://x.com/Quanty_101_ion/status/77');

  order.length = 0;
  const r2 = await pub.publishPlainArt(jpeg(11), { xUrl: 'https://x.com/Quanty_101_ion/status/1' });
  assert.ok(r2.ok);
  assert.deepStrictEqual(order, ['discord']);

  pub._setXArtPoster(async () => ({ status: 'failed', error: 'HTTP 402' }));
  const r3 = await pub.publishPlainArt(jpeg(12));
  assert.ok(r3.ok, 'Telegram post stays a success');
  const err = db.prepare(`SELECT stage, error FROM publish_errors WHERE stage = 'x' ORDER BY id DESC LIMIT 1`).get() as any;
  assert.strictEqual(err.error, 'HTTP 402');
  pub._setXArtPoster(null);
});

test('caption queue (schedule.ts) posts to X only when enabled', async () => {
  const calls: Call[] = [];
  fakeX(calls);
  const off = await x.postScheduledArtToX({ kind: 'art', bytes: jpeg(20), url: 'https://t.me/x/1' }, { ...KEYS });
  assert.strictEqual(off.status, 'skipped');
  const vote = await x.postScheduledArtToX({ kind: 'vote', url: 'https://t.me/x/2' }, { ...KEYS, X_ART_AUTOPOST: '1' });
  assert.strictEqual(vote.status, 'skipped');
  const on = await x.postScheduledArtToX({ kind: 'art', bytes: jpeg(21), url: 'https://t.me/x/3' }, { ...KEYS, X_ART_AUTOPOST: '1' });
  assert.strictEqual(on.status, 'posted');
  assert.strictEqual(calls.length, 2);
  x._setXFetch(null);
});

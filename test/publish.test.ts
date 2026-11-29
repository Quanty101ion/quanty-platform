import { test } from 'node:test';
import assert from 'node:assert';
import { createHash } from 'node:crypto';

process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.TELEGRAM_BOT_TOKEN = '999:TEST';
process.env.MONITOR_ALERTS = '0';
process.env.DATA_DIR = '/tmp/quanty-test-publish-' + process.pid;

const OWNER = 6346641244;
const CH = -1004428564359;
const ch = await import('../src/channel.ts');
const pub = await import('../src/publish.ts');
const { db } = await import('../src/db.ts');

const jpeg = (n: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, n, n]);
const png = () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 1]);

const log: string[] = []; let calls: { method: string; body: any }[] = [];
let tgFail: string | null = null; let nextId = 1000; let tgDelay = 0;
ch._setApi(async (method: string, body: any = {}) => {
  calls.push({ method, body });
  if (method === 'getChat') return { ok: true, result: { id: CH, type: 'channel', title: 'Quanty family', username: '', linked_chat_id: -1004456442835 } };
  if (method === 'getChatMember') return { ok: true, result: { status: 'administrator', can_post_messages: true, can_edit_messages: true } };
  if (method === 'sendPhoto') {
    log.push('tg:start');
    if (tgDelay) await new Promise(r => setTimeout(r, tgDelay));
    if (tgFail) { log.push('tg:fail'); return { ok: false, description: tgFail }; }
    log.push('tg:done');
    return { ok: true, result: { message_id: nextId++, photo: [{ file_id: 'f' }] } };
  }
  return { ok: true, result: { message_id: nextId++ } };
});
let dcMode: 'sent' | 'skipped' | 'throw' = 'sent'; let dcDelay = 0; const dcFiles: { name: string; size: number }[] = [];
pub.setDiscordSender(async (bytes, name) => {
  log.push('dc:start');
  if (dcDelay) await new Promise(r => setTimeout(r, dcDelay));
  if (dcMode === 'throw') { log.push('dc:fail'); throw new Error('Missing Permissions'); }
  if (dcMode === 'skipped') return { status: 'skipped', reason: 'канал для кросспоста не выбран (/setchannel)' };
  dcFiles.push({ name, size: bytes.length }); log.push('dc:done');
  return { status: 'sent' };
});
const reset = () => { log.length = 0; calls = []; };
const by = (m: string) => calls.filter(c => c.method === m);

test('auth: ADMIN_TOKEN or PUBLISH_KEY work; anything else (or empty config) does not', () => {
  const env: any = { ADMIN_TOKEN: 'adm-123', PUBLISH_KEY: 'pub-456' };
  assert.strictEqual(pub.isPublishAuth('Bearer adm-123', env), true);
  assert.strictEqual(pub.isPublishAuth('Bearer pub-456', env), true);
  assert.strictEqual(pub.isPublishAuth('Bearer nope', env), false);
  assert.strictEqual(pub.isPublishAuth('', env), false);
  assert.strictEqual(pub.isPublishAuth(undefined, env), false);
  assert.strictEqual(pub.isPublishAuth('Bearer ', {} as any), false);
  assert.strictEqual(pub.isPublishAuth('Bearer x', { ADMIN_TOKEN: '' } as any), false);
});

test('refuses when the channel is not linked; rejects non-images', async () => {
  const r = await pub.publishPlainArt(jpeg(1));
  assert.deepStrictEqual([r.ok, (r as any).status], [false, 409]);
  assert.strictEqual(by('sendPhoto').length, 0);
  await ch.handleChannelUpdate({ message: { message_id: 1, text: '/linkchannel -1004428564359', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
  assert.strictEqual(ch.getChannel()!.id, CH);
  const bad = await pub.publishPlainArt(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]));
  assert.strictEqual((bad as any).status, 400);
  const huge = new Uint8Array(pub.MAX_BYTES + 1); huge.set([0xff, 0xd8, 0xff, 0xe0]);
  assert.strictEqual(((await pub.publishPlainArt(huge)) as any).status, 413);
});

test('publishes photo only (no caption, no buttons) to the channel, THEN the same file to Discord', async () => {
  reset();
  const r = await pub.publishPlainArt(jpeg(2));
  assert.ok(r.ok);
  const photo = by('sendPhoto')[0].body;
  assert.strictEqual(photo.chat_id, CH);
  assert.ok(photo.photo instanceof Uint8Array);
  assert.strictEqual(photo.caption, undefined); assert.strictEqual(photo.reply_markup, undefined);
  assert.deepStrictEqual(log, ['tg:start', 'tg:done', 'dc:start', 'dc:done']);
  assert.deepStrictEqual(dcFiles.at(-1), { name: 'art.jpg', size: jpeg(2).length });
  assert.deepStrictEqual((r as any).discord, { status: 'sent' });
  assert.match((r as any).telegram.url, /t\.me\/c\/4428564359\/\d+/);
  assert.strictEqual(by('sendMessage').length, 0); // no text anywhere
});

test('Discord failure does not roll the Telegram post back; skipped is reported', async () => {
  reset(); dcMode = 'throw';
  const r: any = await pub.publishPlainArt(jpeg(3));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.discord.status, 'failed'); assert.match(r.discord.error, /Missing Permissions/);
  assert.strictEqual(by('deleteMessage').length, 0);
  assert.deepStrictEqual(log, ['tg:start', 'tg:done', 'dc:start', 'dc:fail']);
  assert.strictEqual((db.prepare('SELECT discord FROM published_arts WHERE id = ?').get(r.id) as any).discord, 'failed');
  reset(); dcMode = 'skipped';
  const r2: any = await pub.publishPlainArt(jpeg(4));
  assert.strictEqual(r2.ok, true); assert.strictEqual(r2.discord.status, 'skipped'); assert.match(r2.discord.error, /setchannel/);
  dcMode = 'sent';
});

test('Telegram failure -> Discord is never attempted', async () => {
  reset(); tgFail = 'Bad Request: PHOTO_INVALID_DIMENSIONS';
  const r: any = await pub.publishPlainArt(jpeg(5));
  assert.strictEqual(r.ok, false); assert.strictEqual(r.status, 502); assert.match(r.error, /PHOTO_INVALID_DIMENSIONS/);
  assert.deepStrictEqual(log, ['tg:start', 'tg:fail']);
  tgFail = null;
});

test('duplicates are refused unless force; PNG keeps its extension on Discord', async () => {
  reset();
  const a = await pub.publishPlainArt(jpeg(6)); assert.ok(a.ok);
  const dup: any = await pub.publishPlainArt(jpeg(6));
  assert.strictEqual(dup.status, 409); assert.match(dup.error, /force=1/);
  assert.strictEqual(by('sendPhoto').length, 1);
  assert.ok((await pub.publishPlainArt(jpeg(6), { force: true })).ok);
  assert.ok((await pub.publishPlainArt(png())).ok);
  assert.strictEqual(dcFiles.at(-1)!.name, 'art.png');
});

test('concurrent requests are serialised: TG1, DC1, then TG2, DC2', async () => {
  reset(); tgDelay = 20; dcDelay = 20;
  const [x, y] = await Promise.all([pub.publishPlainArt(jpeg(7)), pub.publishPlainArt(jpeg(8))]);
  assert.ok(x.ok && y.ok);
  assert.deepStrictEqual(log, ['tg:start', 'tg:done', 'dc:start', 'dc:done', 'tg:start', 'tg:done', 'dc:start', 'dc:done']);
  tgDelay = 0; dcDelay = 0;
});

test('plain posts get no auto-comment in the discussion group; notify is opt-in (no subscriber spam by default)', async () => {
  const row: any = db.prepare("SELECT message_id FROM channel_posts WHERE kind='art_plain' ORDER BY created_at DESC").get();
  reset();
  await ch.handleChannelUpdate({ message: { message_id: 5, chat: { id: -1004456442835, type: 'supergroup' }, is_automatic_forward: true, forward_origin: { type: 'channel', chat: { id: CH }, message_id: row.message_id }, sender_chat: { id: CH } } });
  assert.strictEqual(by('sendMessage').length, 0);
});

test('hourly cap', async () => {
  db.exec('DELETE FROM published_arts');
  const ins = db.prepare('INSERT INTO published_arts (ts, sha) VALUES (?, ?)');
  for (let i = 0; i < pub.LIMITS.perHour; i++) ins.run(Date.now(), 'x' + i);
  const r: any = await pub.publishPlainArt(jpeg(99));
  assert.strictEqual(r.status, 429);
});

test('the publish row is claimed before sendPhoto, and a retry does not send twice', async () => {
  db.exec('DELETE FROM published_arts');
  reset();
  const sha = (n: number) => createHash('sha256').update(jpeg(n)).digest('hex');
  const probe = db.prepare(`SELECT COUNT(*) c FROM published_arts WHERE status = 'publishing'`);
  tgDelay = 30;
  try {
    const pending = pub.publishPlainArt(jpeg(70));
    await new Promise(r => setTimeout(r, 10));
    assert.strictEqual(Number((probe.get() as any).c), 1);
    const first: any = await pending;
    assert.strictEqual(first.ok, true);
    assert.strictEqual((db.prepare(`SELECT status FROM published_arts WHERE id = ?`).get(first.id) as any).status, 'published');
  } finally { tgDelay = 0; }

  reset();
  tgFail = 'network error: ETIMEDOUT';
  const uncertain: any = await pub.publishPlainArt(jpeg(71));
  assert.strictEqual(uncertain.uncertain, true);
  assert.strictEqual((db.prepare(`SELECT status FROM published_arts WHERE sha = ?`).get(sha(71)) as any).status, 'publishing');
  const again: any = await pub.publishPlainArt(jpeg(71));
  assert.strictEqual(again.status, 409);
  assert.strictEqual(by('sendPhoto').length, 1);
  tgFail = null;

  reset();
  tgFail = 'Bad Request: PHOTO_INVALID_DIMENSIONS';
  const bad: any = await pub.publishPlainArt(jpeg(72));
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(db.prepare(`SELECT id FROM published_arts WHERE sha = ?`).get(sha(72)), undefined);
  tgFail = null;
  const retried: any = await pub.publishPlainArt(jpeg(72));
  assert.strictEqual(retried.ok, true);
});

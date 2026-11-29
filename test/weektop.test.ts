import { test } from 'node:test';
import assert from 'node:assert';

process.env.DATA_DIR = '/tmp/quanty-test-weektop-' + process.pid;
process.env.OWNER_TELEGRAM_ID = '42';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.MONITOR_ALERTS = '0';
process.env.GALLERY_WEEK_TOP_AT = 'sun 20:00';
process.env.GALLERY_WEEK_TOP_N = '5';
process.env.GALLERY_ART_OF_DAY_POST = '';
process.env.DISCORD_BOT_TOKEN = '';
for (const k of ['X_API_KEY', 'X_API_SECRET', 'X_ACCESS_TOKEN', 'X_ACCESS_TOKEN_SECRET']) delete process.env[k];

const w = await import('../src/weektop.ts');
const { db } = await import('../src/db.ts');
await import('../src/publish.ts');
const community = await import('../src/community.ts');
const { buildReplies } = await import('../src/telegram.ts');
const shutdown = await import('../src/shutdown.ts');
const g = await import('../src/gallery.ts');

const DAY = 86_400_000;
/** Sunday 29 Nov 2026 20:00 Asia/Yekaterinburg. */
const SLOT = Date.parse('2026-11-29T15:00:00.000Z');
const OWNER = 42;

const calls: { method: string }[] = [];
let mode: 'ok' | 'fail' | 'network' = 'ok';
w._setApi(async (method: string) => {
  calls.push({ method });
  if (mode === 'fail') return { ok: false, description: 'Bad Request: PHOTO_INVALID' };
  if (mode === 'network') return { ok: false, description: 'network error: ETIMEDOUT' };
  if (method === 'sendMediaGroup') return { ok: true, result: [{ message_id: 900 }] };
  if (method === 'sendPhoto') return { ok: true, result: { message_id: 901 } };
  return { ok: true, result: { message_id: 1 } };
});
w._setXPoster(async () => { throw new Error('X must not be called without credentials'); });

const logs: string[] = [];
const origLog = console.log;
console.log = (...args: unknown[]) => {
  logs.push(args.map(a => String(a)).join(' '));
};

function linkChannel() {
  const ins = db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v');
  ins.run('ch.id', '-1004428564359');
  ins.run('ch.post', '1');
  ins.run('ch.username', 'quantyart');
  ins.run('ch.title', 'Quanty');
}
function addArt(id: number, title: string, opts: { hidden?: number; file?: string } = {}) {
  db.prepare(`INSERT INTO gallery_arts (id, published_id, file_id, url, sha, created_at, title, hidden, tags)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]')`).run(
    id, id, opts.file ?? `fid-${id}`, `https://t.me/quantyart/${id}`, `sha-${id}`, SLOT - 30 * DAY, title, opts.hidden ?? 0,
  );
}
function addLike(artId: number, userId: number, at: number, userKey = '') {
  db.prepare('INSERT INTO gallery_likes (art_id, user_id, created_at, user_key) VALUES (?, ?, ?, ?)').run(artId, userId, at, userKey || `tg:${userId}`);
}
const row = (key: string) => db.prepare('SELECT status, tg_url, x_status FROM gallery_week_tops WHERE week_key = ?').get(key) as { status: string; tg_url: string; x_status: string } | undefined;

test('schedule is Sunday 20:00 Yekaterinburg and a bad value falls back', () => {
  const cfg = w.weekTopConfig();
  assert.equal(cfg.weekday, 0);
  assert.equal(cfg.hour, 20);
  assert.equal(cfg.minute, 0);
  assert.equal(cfg.n, 5);
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.scheduleFallback, false);
  const slot = w.scheduledSlot(SLOT, cfg);
  assert.equal(slot.at, SLOT);
  assert.equal(slot.weekKey, '2026-11-29');
  assert.equal(slot.end - slot.start, w.WEEK_MS);
  const before = w.scheduledSlot(SLOT - 60_000, cfg);
  assert.equal(before.weekKey, '2026-11-22');
  assert.equal(w.nextSlotAt(SLOT - 60_000, cfg), SLOT);
  assert.equal(w.nextSlotAt(SLOT, cfg), SLOT + w.WEEK_MS);
  assert.equal(w.parseWeekTopAt('вс 21:05').hour, 21);
  assert.equal(w.parseWeekTopAt('вс 21:05').weekday, 0);
  assert.equal(w.parseWeekTopAt('3 09:30').weekday, 3);
  assert.equal(w.parseWeekTopAt('20:00').weekday, 0);
  const bad = w.parseWeekTopAt('not-a-time');
  assert.equal(bad.fallback, true);
  assert.equal(bad.weekday, 0);
  assert.equal(bad.hour, 20);
  assert.equal(w.parseWeekTopN(''), 5);
  assert.equal(w.parseWeekTopN('8'), 8);
  assert.equal(w.parseWeekTopN('0'), 5);
  assert.equal(w.parseWeekTopN('11'), 5);
  assert.equal(w.weekTopConfig({ GALLERY_WEEK_TOP: '0' } as NodeJS.ProcessEnv).enabled, false);
});

test('oauth 1.0a signature matches the published Twitter example', () => {
  const sig = w.oauth1Signature({
    method: 'POST',
    url: 'https://api.twitter.com/1.1/statuses/update.json',
    extra: { include_entities: 'true', status: 'Hello Ladies + Gentlemen, a signed OAuth request!' },
    consumerKey: 'xvz1evFS4wEEPTGEFPHBog',
    consumerSecret: 'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw',
    token: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb',
    tokenSecret: 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE',
    nonce: 'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg',
    timestamp: '1318622958',
  });
  assert.equal(sig, 'hCtSmYh+iHYCEqBWrE7C7hYmtUk=');
});

test('caption is bilingual and escaped; the X text stays within 280 characters', () => {
  const cap = w.weekTopCaption([{
    id: 1, title: '<b> &', fileId: 'f', url: 'https://t.me/quantyart/1', likes: 2, place: 1, firstLikeAt: 1,
  }], '2026-11-29');
  assert.match(cap, /Топ недели/);
  assert.match(cap, /Top of the week/);
  assert.match(cap, /&lt;b&gt; &amp;/);
  assert.ok(!cap.includes('<b> &'), 'the art title is escaped');
  assert.match(cap, /<b>Топ недели<\/b>/);
  assert.ok(cap.length <= 1024);
  const long = Array.from({ length: 10 }, (_, i) => ({ place: i + 1, title: 'Название '.repeat(12), likes: 10 - i }));
  const text = w.weekTopXText(long, '2026-11-29');
  assert.ok(text.length <= 280);
  assert.ok(!text.includes('<'));
  assert.match(text, /Top of the week/);
});

test('ranking counts a linked Telegram and Discord account once, inside the 7-day window', () => {
  db.prepare(`INSERT INTO account_links (dc_key, tg_key, ts) VALUES ('dc:555', 'tg:10', 1)`).run();
  addArt(2, 'Три');
  addArt(4, 'Раньше');
  addArt(8, 'Двое');
  addArt(3, 'Позже');
  addArt(1, 'Связка <b>');
  addArt(5, 'Скрыт', { hidden: 1 });
  addArt(6, 'Без файла', { file: '' });
  addArt(7, 'Мимо окна');
  addLike(2, 21, SLOT - 3 * DAY);
  addLike(2, 22, SLOT - 2 * DAY);
  addLike(2, 23, SLOT - DAY);
  addLike(2, 98, SLOT - w.WEEK_MS - 1); // before the window
  addLike(2, 99, SLOT); // exactly at the end, excluded
  addLike(4, 31, SLOT - 4 * DAY);
  addLike(4, 32, SLOT - DAY);
  addLike(8, 20, SLOT - 3.5 * DAY, 'tg:20');
  addLike(8, 777, SLOT - DAY, 'dc:777');
  addLike(3, 41, SLOT - 2 * DAY);
  addLike(3, 42, SLOT - 2 * DAY + 1000);
  addLike(1, 10, SLOT - 5 * DAY, 'tg:10');
  addLike(1, 555, SLOT - DAY, 'dc:555');
  for (let i = 0; i < 6; i++) addLike(5, 500 + i, SLOT - DAY);
  for (let i = 0; i < 6; i++) addLike(6, 600 + i, SLOT - DAY);
  addLike(7, 70, SLOT - w.WEEK_MS - 5);
  addLike(7, 71, SLOT);

  const ranked = w.rankGalleryWeek(SLOT - w.WEEK_MS, SLOT, 5);
  assert.deepEqual(ranked.map(a => [a.id, a.likes]), [[2, 3], [4, 2], [8, 2], [3, 2], [1, 1]]);
  assert.equal(ranked.find(a => a.id === 1)!.likes, 1, 'linked tg+discord is one ballot');
  assert.ok(!ranked.some(a => a.id === 5 || a.id === 6 || a.id === 7));

  const merged = community.mergeLinkedVoteKeys('dc:555', 'tg:10');
  assert.ok(merged >= 1);
  const left = db.prepare('SELECT user_key, user_id FROM gallery_likes WHERE art_id = 1').all() as { user_key: string; user_id: number }[];
  assert.equal(left.length, 1);
  assert.equal(left[0].user_key, 'tg:10');
  assert.equal(left[0].user_id, 10);
  const still = w.rankGalleryWeek(SLOT - w.WEEK_MS, SLOT, 5);
  assert.equal(still.find(a => a.id === 1)!.likes, 1);
  const unlinked = db.prepare('SELECT COUNT(*) c FROM gallery_likes WHERE art_id = 8').get() as { c: number };
  assert.equal(unlinked.c, 2);
});

test('publish is idempotent per week; an explicit Telegram error can be retried; a network error cannot', async () => {
  linkChannel();
  const slot = w.scheduledSlot(SLOT);
  calls.length = 0;
  logs.length = 0;
  const first = await w.publishWeekTop(slot, { terminalIfEmpty: true, now: SLOT });
  assert.equal(first.ok, true);
  assert.equal(first.ok && first.status, 'posted');
  if (first.ok && first.status === 'posted') {
    assert.match(first.url, /^https:\/\/t\.me\/quantyart\/900$/);
    assert.equal(first.x, 'skipped');
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'sendMediaGroup');
  assert.ok(logs.some(l => l.includes('X post skipped')));
  assert.equal(row('2026-11-29')!.status, 'posted');

  const again = await w.publishWeekTop(slot, { terminalIfEmpty: true, now: SLOT + 1000 });
  assert.equal(again.ok, true);
  assert.equal(again.ok && again.status, 'already');
  assert.equal(calls.length, 1, 'the same week is not posted twice');

  const wait = await w.weekTopTick(SLOT + 1000);
  assert.ok(wait > 6 * DAY, 'after a post the scheduler waits until the next slot');
  assert.equal(calls.length, 1);

  db.prepare(`DELETE FROM gallery_week_tops WHERE week_key = '2026-11-29'`).run();
  mode = 'fail';
  calls.length = 0;
  const failed = await w.publishWeekTop(slot, { terminalIfEmpty: true, now: SLOT });
  assert.equal(failed.ok, false);
  if (!failed.ok) assert.equal(failed.status, 'failed');
  assert.equal(row('2026-11-29')!.status, 'failed');
  mode = 'ok';
  const retried = await w.publishWeekTop(slot, { terminalIfEmpty: true, now: SLOT });
  assert.equal(retried.ok, true);
  assert.equal(retried.ok && retried.status, 'posted');
  assert.equal(calls.filter(c => c.method === 'sendMediaGroup').length, 2);
  assert.equal(row('2026-11-29')!.status, 'posted');

  db.prepare(`DELETE FROM gallery_week_tops WHERE week_key = '2026-11-29'`).run();
  mode = 'network';
  calls.length = 0;
  const net = await w.publishWeekTop(slot, { terminalIfEmpty: true, now: SLOT });
  assert.equal(net.ok, false);
  if (!net.ok) assert.equal(net.status, 'uncertain');
  const net2 = await w.publishWeekTop(slot, { terminalIfEmpty: true, now: SLOT + PENDING_LATER });
  assert.equal(calls.length, 1, 'a network failure is not sent again');
  assert.equal(row('2026-11-29')!.status, 'uncertain');
  if (net2.ok) assert.equal(net2.status, 'already');
  mode = 'ok';
});

const PENDING_LATER = w.PENDING_MS + 1000;

test('X post runs only when all four credentials are set, and the values are not logged', async () => {
  const secret = 'x-secret-value-not-for-logs';
  const key = 'x-key-value-not-for-logs';
  db.prepare(`DELETE FROM gallery_week_tops WHERE week_key = '2026-12-06'`).run();
  const at = SLOT + w.WEEK_MS;
  // Likes for that window, so there is something to post.
  addLike(2, 2100, at - DAY);
  let posted = '';
  w._setXPoster(async (text: string) => { posted = text; return { ok: true }; });
  process.env.X_API_KEY = key;
  process.env.X_API_SECRET = secret;
  process.env.X_ACCESS_TOKEN = 'x-token-value-not-for-logs';
  process.env.X_ACCESS_TOKEN_SECRET = 'x-token-secret-not-for-logs';
  logs.length = 0;
  calls.length = 0;
  mode = 'ok';
  const slot = w.scheduledSlot(at);
  const r = await w.publishWeekTop(slot, { terminalIfEmpty: true, now: at });
  assert.equal(r.ok, true);
  assert.equal(r.ok && r.status, 'posted');
  if (r.ok && r.status === 'posted') assert.equal(r.x, 'posted');
  assert.match(posted, /Top of the week/);
  assert.ok(posted.length <= 280);
  const joined = logs.join('\n');
  assert.ok(!joined.includes(secret));
  assert.ok(!joined.includes(key));
  assert.ok(joined.includes('X post sent'));
  assert.equal(row('2026-12-06')!.x_status, 'posted');
  for (const k of ['X_API_KEY', 'X_API_SECRET', 'X_ACCESS_TOKEN', 'X_ACCESS_TOKEN_SECRET']) delete process.env[k];
  w._setXPoster(async () => { throw new Error('X must not be called without credentials'); });
});

test('Mini App week-top follows the posted digest; /weektop is owner-only', async () => {
  g._setNow(() => SLOT + 3_600_000);
  const view = await g.handleGallery('GET', new URL('http://local/api/gallery/week-top'), {});
  assert.equal(view?.status, 200);
  const body = view?.body as { posted: boolean; week: string; tz: string; arts: { id: number; weekLikes: number; place: number; title: string | null }[] };
  // One hour after the slot, the like stamped exactly on the slot belongs to the new week.
  assert.equal(body.posted, false);
  assert.equal(body.week, '2026-12-06');
  assert.equal(body.tz, 'Asia/Yekaterinburg');
  assert.deepEqual(body.arts.map(a => [a.id, a.weekLikes, a.place]), [[2, 1, 1], [7, 1, 2]]);

  const stranger = buildReplies({ message: { text: '/weektop', chat: { id: 7, type: 'private' }, from: { id: 7 } } }, 'https://ex.test').filter(c => !c.optional);
  assert.match(String(stranger[0].text), /^🤔 Не знаю такую команду/);
  const owner = buildReplies({ message: { text: '/weektop', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } }, 'https://ex.test').filter(c => !c.optional);
  assert.match(String(owner[0].text), /Топ недели/);
  assert.match(String(owner[0].text), /предпросмотр/);
  const group = buildReplies({ message: { text: '/weektop now', chat: { id: -100, type: 'group' }, from: { id: OWNER } } }, 'https://ex.test').filter(c => !c.optional);
  assert.match(String(group[0].text), /^🤔 Не знаю такую команду/);
  const before = calls.length;
  const quiet = await w.publishWeekTop(w.scheduledSlot(SLOT + 2 * w.WEEK_MS), { terminalIfEmpty: true, now: SLOT + 2 * w.WEEK_MS });
  assert.equal(quiet.ok, true);
  assert.equal(quiet.ok && quiet.status, 'empty');
  assert.equal(calls.length, before, 'a week with no likes does not post');
});

test('the week-top scheduler is stopped by the shutdown drain', async () => {
  assert.ok(shutdown.shutdownHookNames().includes('weektop'));
  w.startWeekTopScheduler(60_000);
  assert.equal(w.weekTopSchedulerRunning(), true);
  await shutdown.runShutdownHooks(1_000);
  assert.equal(w.weekTopSchedulerRunning(), false);
  shutdown._resetShutdownHooks();
  console.log = origLog;
});

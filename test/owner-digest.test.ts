import { test } from 'node:test';
import assert from 'node:assert';

process.env.DATA_DIR = '/tmp/quanty-test-digest-' + process.pid;
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.OWNER_TELEGRAM_ID = '6346641244';
delete process.env.OWNER_DIGEST;

await import('../src/publish.ts'); // published_arts, gallery tables, migrations
const d = await import('../src/owner-digest.ts');
const { db } = await import('../src/db.ts');

const DAY = 86_400_000;
// Sunday 2026-12-06 20:00 Ekb = 15:00 UTC
const SLOT = Date.UTC(2026, 11, 6, 15, 0, 0);
const sent: { chat: number; html: string }[] = [];
const overview = (g: any) => async () => ({ growth: g, channels: [], generatedAt: '', tz: '', periodDays: 7, notes: [] } as any);
const base = (g: any = { 'telegram.subscribers': { now: 120, d7: 5, d30: null }, 'discord.members': { now: 40, d7: -1, d30: null } }) =>
  d._setDigestDeps({ stats: overview(g), refreshDiscord: async () => 0, send: async (chat, html) => { sent.push({ chat, html }); return { ok: true }; } });

test('config: off by default, schedule parsed like the week top', () => {
  assert.deepStrictEqual(d.digestConfig({}), { enabled: false, weekday: 0, hour: 20, minute: 0 });
  assert.deepStrictEqual(d.digestConfig({ OWNER_DIGEST: '1', OWNER_DIGEST_AT: 'fri 18:30' }), { enabled: true, weekday: 5, hour: 18, minute: 30 });
  assert.strictEqual(d.digestConfig({ OWNER_DIGEST: '0' }).enabled, false);
  assert.strictEqual(d.digestConfig({ OWNER_DIGEST: '1', OWNER_DIGEST_AT: 'nonsense' }).weekday, 0);
});

test('empty week: every section says there is no data, nothing is invented', async () => {
  base({});
  const html = await d.buildDigest(SLOT - 7 * DAY, SLOT);
  assert.match(html, /Сводка недели \/ Weekly digest/);
  assert.match(html, /Telegram: нет данных \/ no data/);
  assert.match(html, /Discord: нет данных \/ no data/);
  assert.match(html, /реакций на арты недели пока нет/);
  assert.match(html, /итогов опроса за неделю нет/);
  assert.match(html, /06\.12\.2026/);
});

test('growth, top arts by reactions (TG + Discord + Mini App, only arts of the week) and poll results', async () => {
  const ins = db.prepare(`INSERT INTO published_arts (sha, ts, status, tg_message_id, tg_url, tg_reactions, discord_reactions) VALUES (?, ?, 'published', ?, ?, ?, ?)`);
  const a = Number(ins.run('d-a', SLOT - 2 * DAY, 1, 'https://t.me/c/1/1', 10, 3).lastInsertRowid);
  const b = Number(ins.run('d-b', SLOT - 1 * DAY, 2, 'https://t.me/c/1/2', 4, 0).lastInsertRowid);
  const old = Number(ins.run('d-old', SLOT - 20 * DAY, 3, 'https://t.me/c/1/3', 99, 99).lastInsertRowid);
  const zero = Number(ins.run('d-zero', SLOT - 3 * DAY, 4, 'https://t.me/c/1/4', 0, 0).lastInsertRowid);
  const g = db.prepare(`INSERT INTO gallery_arts (published_id, file_id, sha, created_at, title) VALUES (?, 'f', ?, 1, ?)`);
  const gb = Number(g.run(b, 'gs-b', 'Лиса <i>зимой</i>').lastInsertRowid);
  g.run(a, 'gs-a', '');
  for (let u = 1; u <= 20; u++) db.prepare(`INSERT INTO gallery_reactions (art_id, user_id, emoji, created_at) VALUES (?, ?, '🔥', 1)`).run(gb, u);
  db.prepare(`INSERT INTO kv (k, v) VALUES (?, ?)`).run('wp.run.2026-12-06', JSON.stringify({ weekKey: '2026-12-06', status: 'done', updatedAt: SLOT - 3_600_000,
    results: [{ index: 1, label: 'Зимний лес', tg: 7, dc: 2, total: 9 }, { index: 0, label: 'Ёлка', tg: 3, dc: 1, total: 4 }, { index: 2, label: 'Пусто', tg: 0, dc: 0, total: 0 }] }));
  db.prepare(`INSERT INTO kv (k, v) VALUES (?, ?)`).run('wp.run.2026-11-29', JSON.stringify({ weekKey: '2026-11-29', status: 'done', updatedAt: SLOT - 9 * DAY, results: [{ index: 0, label: 'Старый', tg: 50, dc: 0, total: 50 }] }));
  base();
  const html = await d.buildDigest(SLOT - 7 * DAY, SLOT);
  assert.match(html, /Telegram: 120 \(\+5 за 7 дн\./);
  assert.match(html, /Discord: 40 \(-1 за 7 дн\./);
  const ids = [...html.matchAll(/арт #(\d+)/g)].map(m => Number(m[1]));
  assert.deepStrictEqual(ids, [b, a], 'b has 4+20 reactions, a has 13; old and zero are out');
  assert.ok(!ids.includes(old) && !ids.includes(zero));
  assert.match(html, /🥇 Лиса &lt;i&gt;зимой&lt;\/i&gt; <a href="https:\/\/t\.me\/c\/1\/2">арт #\d+ \/ art #\d+<\/a> — 24 \(TG 4 · DC 0 · Mini App 20\)/);
  assert.match(html, /Итоги 2026-12-06 \/ Results 2026-12-06/);
  assert.match(html, /🥇 Зимний лес — 9 \(TG 7 · DC 2\)/);
  assert.match(html, /🥈 Ёлка — 4/);
  assert.ok(!/Пусто|Старый/.test(html));
  assert.ok(html.length < 4000);
});

test('a failing stats source does not break the digest', async () => {
  d._setDigestDeps({ stats: async () => { throw new Error('boom'); }, refreshDiscord: async () => { throw new Error('discord down'); }, send: async (c, h) => { sent.push({ chat: c, html: h }); return { ok: true }; } });
  const html = await d.buildDigest(SLOT - 7 * DAY, SLOT);
  assert.match(html, /нет данных \/ no data \(boom\)/);
  assert.match(html, /Топ-арты/);
});

test('tick: nothing while off; once per slot when on; missed slot inside 12 h is sent, older is not; failure is retried', async () => {
  sent.length = 0; base();
  const on = d.digestConfig({ OWNER_DIGEST: '1' });
  await d.digestTick(SLOT + 60_000, d.digestConfig({}));
  assert.strictEqual(sent.length, 0);
  await d.digestTick(SLOT - 60_000, on); // before the slot
  assert.strictEqual(sent.length, 0);
  await d.digestTick(SLOT + 60_000, on);
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].chat, 6346641244);
  await d.digestTick(SLOT + 120_000, on); // same week: not again
  await d.digestTick(SLOT + 3 * DAY, on);
  assert.strictEqual(sent.length, 1);
  const NEXT = SLOT + 7 * DAY;
  await d.digestTick(NEXT + 13 * 3_600_000, on); // too late for this slot: skipped, not sent
  assert.strictEqual(sent.length, 1);
  const NEXT2 = NEXT + 7 * DAY;
  let fail = true;
  d._setDigestDeps({ stats: overview({}), refreshDiscord: async () => 0, send: async (c, h) => fail ? { ok: false, description: 'blocked' } : (sent.push({ chat: c, html: h }), { ok: true }) });
  assert.strictEqual(await d.digestTick(NEXT2 + 60_000, on), 5 * 60_000);
  assert.strictEqual(sent.length, 1);
  fail = false;
  await d.digestTick(NEXT2 + 6 * 60_000, on); // retried
  assert.strictEqual(sent.length, 2);
  await d.digestTick(NEXT2 + 7 * 60_000, on);
  assert.strictEqual(sent.length, 2);
});

test('/digest command: confirms on success, reports the error otherwise', async () => {
  base();
  assert.match(await d.ownerDigestCommand(SLOT), /Сводка отправлена/);
  d._setDigestDeps({ stats: overview({}), refreshDiscord: async () => 0, send: async () => ({ ok: false, description: 'chat not found' }) });
  assert.match(await d.ownerDigestCommand(SLOT), /chat not found/);
  d._setDigestDeps(null);
  assert.match(await d.ownerDigestCommand(SLOT), /TELEGRAM_BOT_TOKEN/); // real deps, no token: nothing is sent
});


test('digest shows both community chats on their own: members with growth and the week activity', async () => {
  process.env.GENERAL_CHAT_ID = '-1001';
  const EN = -1005967983499;
  db.exec(`CREATE TABLE IF NOT EXISTS act_daily (chat_id INTEGER NOT NULL, user_id INTEGER NOT NULL, day INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (chat_id, user_id, day))`);
  db.exec('DELETE FROM act_daily');
  const dd = (ms: number) => Math.floor((ms + 5 * 3_600_000) / DAY);
  const ins = db.prepare('INSERT INTO act_daily (chat_id, user_id, day, n) VALUES (?, ?, ?, ?)');
  ins.run(-1001, 1, dd(SLOT - DAY), 6); ins.run(-1001, 2, dd(SLOT - 3 * DAY), 2); ins.run(EN, 9, dd(SLOT - 2 * DAY), 3);
  ins.run(EN, 9, dd(SLOT - 10 * DAY), 40); // last week: not in this digest
  base({ 'telegram.subscribers': { now: 120, d7: 5, d30: null }, 'chat_ru.members': { now: 230, d7: 12, d30: null }, 'chat_en.members': { now: 14, d7: 3, d30: null } });
  const html = await d.buildDigest(SLOT - 7 * DAY, SLOT);
  assert.match(html, /Русский чат \/ Russian chat: 230 \(\+12 за 7 дн\./);
  assert.match(html, /Английский чат \/ English chat: 14 \(\+3 за 7 дн\./);
  assert.match(html, /Активность чатов \/ Chat activity/);
  assert.match(html, /Русский чат \/ Russian chat: 8 сообщ\. от 2 чел\. \/ 8 messages from 2 people/);
  assert.match(html, /Английский чат \/ English chat: 3 сообщ\. от 1 чел\. \/ 3 messages from 1 person/);
});

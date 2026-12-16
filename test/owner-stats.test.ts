import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

process.env.DATA_DIR = '/tmp/quanty-test-ownerstats-' + process.pid;
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.TELEGRAM_BOT_TOKEN = '999:TEST';
process.env.MONITOR_ALERTS = '0';
for (const k of ['X_API_KEY', 'X_API_SECRET', 'X_ACCESS_TOKEN', 'X_ACCESS_TOKEN_SECRET', 'VK_GROUP_TOKEN', 'INSTAGRAM_ACCESS_TOKEN', 'DISCORD_BOT_TOKEN']) delete process.env[k];

const ch = await import('../src/channel.ts');
await import('../src/publish.ts');
const st = await import('../src/owner-stats.ts');
const { db } = await import('../src/db.ts');
const NOW = Date.UTC(2026, 10, 30, 12);
const DAY = 86_400_000;
const byKey = (o: any, k: string) => o.channels.find((c: any) => c.key === k);

test('nothing connected: every unknown number is null with a reason, never a guess', async () => {
  st._setStatsDeps({ now: () => NOW, tg: async () => ({ ok: false, description: 'chat not found' }), fetch: async () => { throw new Error('no network in tests'); } });
  const o = await st.statsOverview({ refresh: true });
  assert.strictEqual(byKey(o, 'telegram').metrics.subscribers.value, null);
  assert.match(byKey(o, 'telegram').metrics.subscribers.note, /не привязан/);
  assert.strictEqual(byKey(o, 'x').metrics.followers.value, null);
  assert.match(byKey(o, 'x').metrics.followers.note, /X_API/);
  assert.strictEqual(byKey(o, 'vk').metrics.members.value, null);
  assert.strictEqual(byKey(o, 'instagram').metrics.followers.value, null);
  assert.strictEqual(byKey(o, 'discord').metrics.members.value, null);
  assert.strictEqual(byKey(o, 'bot').metrics.notifySubscribers.value, 0);
  assert.strictEqual(byKey(o, 'telegram').metrics.views.value, null, 'no views recorded yet');
});

test('real numbers from Telegram, the database, X, VK and Instagram; snapshots give growth', async () => {
  ch._setApi(async (method: string) => {
    if (method === 'getChat') return { ok: true, result: { id: -1004428564359, type: 'channel', title: 'Quanty family', username: '' } };
    if (method === 'getChatMember') return { ok: true, result: { status: 'administrator', can_post_messages: true, can_edit_messages: true } };
    return { ok: true, result: {} };
  });
  await ch.handleChannelUpdate({ message: { message_id: 1, text: '/linkchannel -1004428564359', chat: { id: 6346641244, type: 'private' }, from: { id: 6346641244 } } });
  db.prepare(`INSERT INTO published_arts (ts, sha, status, tg_views, tg_reactions, discord) VALUES (?, 'a', 'published', 120, 7, 'sent'), (?, 'b', 'published', NULL, NULL, 'sent'), (?, 'old', 'published', 999, 99, 'sent')`)
    .run(NOW - DAY, NOW - 2 * DAY, NOW - 60 * DAY);
  // a snapshot from 8 days ago
  db.prepare(`INSERT INTO stats_snapshots (day, metric, value, ts) VALUES (?, 'telegram.subscribers', 140, ?)`).run(st.dayKey(NOW - 8 * DAY), NOW - 8 * DAY);
  Object.assign(process.env, { X_API_KEY: 'k', X_API_SECRET: 's', X_ACCESS_TOKEN: 't', X_ACCESS_TOKEN_SECRET: 'ts', VK_GROUP_TOKEN: 'vk-token-secret', INSTAGRAM_ACCESS_TOKEN: 'ig-token' });
  const seen: string[] = [];
  st._setStatsDeps({
    now: () => NOW,
    tg: async (method: string) => {
      if (method === 'getChatMemberCount') return { ok: true, result: 152 };
      if (method === 'getChat') return { ok: true, result: { id: -1004428564359, type: 'channel', title: 'Quanty family', username: '' } };
      return { ok: true, result: { status: 'administrator', can_post_messages: true } };
    },
    fetch: (async (url: any, init: any) => {
      const u = String(url); seen.push(u);
      if (u.startsWith('https://api.x.com/2/users/me')) {
        assert.match(String(init.headers.authorization), /^OAuth /);
        return new Response(JSON.stringify({ data: { username: 'Quanty_101_ion', public_metrics: { followers_count: 33, tweet_count: 12, like_count: 5 } } }), { status: 200 });
      }
      if (u.startsWith('https://api.vk.ru/method/groups.getById')) {
        assert.ok(!u.includes('vk-token-secret'), 'VK token goes in the body, not the URL');
        return new Response(JSON.stringify({ response: { groups: [{ id: 241596389, name: 'Quanty family', members_count: 48 }] } }), { status: 200 });
      }
      if (u.startsWith('https://graph.instagram.com/me')) return new Response(JSON.stringify({ username: 'quanty_101_ion', followers_count: 210, media_count: 30 }), { status: 200 });
      throw new Error('unexpected ' + u);
    }) as typeof fetch,
  });
  const o = await st.statsOverview({ refresh: true });
  const tg = byKey(o, 'telegram');
  assert.strictEqual(tg.metrics.subscribers.value, 152);
  assert.strictEqual(tg.metrics.posts.value, 2, 'only the last 30 days');
  assert.strictEqual(tg.metrics.views.value, 120);
  assert.match(tg.metrics.views.note, /1 из 2/);
  assert.strictEqual(tg.metrics.reactions.value, 7);
  assert.strictEqual(byKey(o, 'x').metrics.followers.value, 33);
  assert.strictEqual(byKey(o, 'vk').metrics.members.value, 48);
  assert.strictEqual(byKey(o, 'instagram').metrics.followers.value, 210);
  assert.strictEqual(byKey(o, 'discord').metrics.posts.value, 2);
  assert.deepStrictEqual(o.growth['telegram.subscribers'], { now: 152, d7: 12, d30: null });
  const snap = db.prepare(`SELECT value FROM stats_snapshots WHERE metric = 'telegram.subscribers' AND day = ?`).get(st.dayKey(NOW)) as any;
  assert.strictEqual(snap.value, 152);
  assert.ok(!JSON.stringify(o).includes('vk-token-secret') && !JSON.stringify(o).includes('ig-token'));
});

test('an API error becomes "no data" with the reason; cache is 5 minutes', async () => {
  let calls = 0;
  st._setStatsDeps({
    now: () => NOW,
    tg: async () => ({ ok: true, result: 152 }),
    fetch: (async () => { calls++; return new Response(JSON.stringify({ title: 'Unauthorized' }), { status: 401 }); }) as typeof fetch,
  });
  const o = await st.statsOverview({ refresh: true });
  assert.strictEqual(byKey(o, 'x').metrics.followers.value, null);
  assert.match(byKey(o, 'x').metrics.followers.note, /401/);
  const before = calls;
  await st.statsOverview();
  assert.strictEqual(calls, before, 'second call within 5 minutes uses the cache');
  st._setStatsDeps(null);
});

test('owner card is in the Mini App admin tab and on the dashboard', () => {
  const app = readFileSync(new URL('../public/app.html', import.meta.url), 'utf8');
  const dash = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(app, /id="ownerStats"/);
  assert.match(dash, /id="ownerStats"/);
  const js = readFileSync(new URL('../public/stats.js', import.meta.url), 'utf8');
  assert.doesNotThrow(() => new Function(js));
  assert.match(js, /нет данных/);
  assert.match(js, /no data/);
});


test('both community chats are shown separately: members from Telegram, messages and active people from CHAT_ACTIVITY, growth by snapshot', async () => {
  process.env.GENERAL_CHAT_ID = '-1001';
  const EN = -1005967983499;
  db.exec(`CREATE TABLE IF NOT EXISTS act_daily (chat_id INTEGER NOT NULL, user_id INTEGER NOT NULL, day INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (chat_id, user_id, day))`);
  db.exec('DELETE FROM act_daily');
  const d = (ms: number) => Math.floor((ms + 5 * 3_600_000) / DAY);
  const ins = db.prepare('INSERT INTO act_daily (chat_id, user_id, day, n) VALUES (?, ?, ?, ?)');
  ins.run(-1001, 1, d(NOW - DAY), 5); ins.run(-1001, 2, d(NOW - 2 * DAY), 3); ins.run(EN, 7, d(NOW - DAY), 4); ins.run(EN, 7, d(NOW - 40 * DAY), 50);
  db.prepare(`INSERT INTO stats_snapshots (day, metric, value, ts) VALUES (?, 'chat_en.members', 10, ?) ON CONFLICT(day, metric) DO UPDATE SET value = 10`).run(st.dayKey(NOW - 8 * DAY), NOW - 8 * DAY);
  const asked: number[] = [];
  st._setStatsDeps({ now: () => NOW, tg: async (m: string, b: any) => { if (m === 'getChatMemberCount') { asked.push(b.chat_id); return { ok: true, result: b.chat_id === EN ? 14 : 230 }; } return { ok: false }; }, fetch: async () => { throw new Error('offline'); } });
  const o = await st.statsOverview({ refresh: true, days: 30 });
  const ru = byKey(o, 'chat_ru'), en = byKey(o, 'chat_en');
  assert.ok(asked.includes(-1001) && asked.includes(EN));
  assert.strictEqual(ru.metrics.members.value, 230); assert.strictEqual(en.metrics.members.value, 14);
  assert.strictEqual(ru.metrics.messages.value, 8); assert.strictEqual(ru.metrics.active.value, 2);
  assert.strictEqual(en.metrics.messages.value, 4, 'older than the period is not counted'); assert.strictEqual(en.metrics.active.value, 1);
  assert.match(ru.title, /Русский чат/); assert.match(en.title, /English chat/);
  assert.strictEqual(o.growth['chat_en.members'].d7, 4);
  assert.deepStrictEqual(st.chatActivity(EN, NOW - 7 * DAY, NOW), { messages: 4, active: 1 });
  // the owner card knows the new metric names
  const js = readFileSync(new URL('../public/stats.js', import.meta.url), 'utf8');
  assert.match(js, /messages: 'сообщения'/); assert.match(js, /active: 'active people'/);
  st._setStatsDeps(null);
});

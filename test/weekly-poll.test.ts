import { test, after } from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.DATA_DIR = '/tmp/quanty-test-weekly-poll-' + process.pid;
process.env.ADMIN_TOKEN = 'adm-wp';
process.env.PORT = '0';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.TELEGRAM_WEBHOOK_SECRET = '';
process.env.DISCORD_BOT_TOKEN = 'test-dc';
process.env.OWNER_TELEGRAM_ID = '42';
process.env.MONITOR_ALERTS = '0';
process.env.WEEKLY_POLL = '';

const wp = await import('../src/weekly-poll.ts');
const f = await import('../src/features.ts');
const dcc = await import('../src/discord-community.ts');
const votes = await import('../src/votes.ts');
const { server } = await import('../src/server.ts');
if (!server.listening) await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as AddressInfo).port;
after(() => { server.close(); setTimeout(() => process.exit(0), 50).unref(); });

const call = (method: string, path: string, body?: unknown) => new Promise<{ status: number; json: any }>((resolve, reject) => {
  const data = body === undefined ? undefined : JSON.stringify(body);
  const req = http.request({ host: '127.0.0.1', port, path, method, headers: { authorization: 'Bearer adm-wp', ...(data ? { 'content-type': 'application/json' } : {}) } }, res => {
    let s = ''; res.on('data', c => s += c); res.on('end', () => { try { resolve({ status: res.statusCode || 0, json: JSON.parse(s || '{}') }); } catch { resolve({ status: res.statusCode || 0, json: s }); } });
  });
  req.on('error', reject); req.end(data);
});

test('tally + leaders: TG and Discord add up, ties at third place are kept, zero votes are no leaders', () => {
  const opts = ['A', 'B', 'C', 'D', 'E'].map(label => ({ label }));
  const rows = wp.tally(opts, [3, 0, 1, 1, 0], [1, 2, 0, 0, 0]);
  assert.deepStrictEqual(rows.map(r => [r.label, r.total]), [['A', 4], ['B', 2], ['C', 1], ['D', 1], ['E', 0]]);
  assert.deepStrictEqual(wp.leaders(rows).map(r => r.label), ['A', 'B', 'C', 'D']);
  assert.deepStrictEqual(wp.leaders(wp.tally(opts, null, null)), []);
  assert.match(wp.resultsText(rows, true), /🥇 A — 4 \(TG 3 · Discord 1\)/);
  assert.match(wp.resultsText(wp.tally([{ label: '<b>x' }], [1], null), true), /&lt;b&gt;x/);
});

test('planNextOptions: ideas first (max N, unused), then pool themes never used before; deterministic per week', () => {
  const idea = (id: number, text: string) => ({ id, text, userName: '', source: 'tg', status: 'new', createdAt: 0, discordLikes: 0, votes: 0, score: 0 });
  const history = wp.BOOTSTRAP.options.map(o => wp.normTheme(o.label));
  const a = wp.planNextOptions({ ideas: [idea(1, 'Лис в библиотеке'), idea(2, 'Старая идея'), idea(3, 'Кот-пекарь'), idea(4, 'Ещё')], history, usedIdeas: [2], weekKey: '2026-11-30', maxIdeas: 2 });
  assert.strictEqual(a.options.length, 10);
  assert.deepStrictEqual(a.options.slice(0, 2).map(o => o.ideaId), [1, 3]);
  for (const o of a.options) assert.ok(!history.includes(wp.normTheme(o.label)), o.label);
  assert.strictEqual(new Set(a.options.map(o => wp.normTheme(o.label))).size, 10);
  const b = wp.planNextOptions({ ideas: [], history, usedIdeas: [], weekKey: '2026-11-30', maxIdeas: 2 });
  const c = wp.planNextOptions({ ideas: [], history, usedIdeas: [], weekKey: '2026-11-30', maxIdeas: 2 });
  assert.deepStrictEqual(b, c);
  for (const o of b.options) assert.ok(o.label.length <= 100 && / \/ /.test(o.label), 'bilingual: ' + o.label);
  // exhausted pool still yields a full poll
  const all = [...wp.THEME_POOL, ...history].map(wp.normTheme);
  assert.strictEqual(wp.planNextOptions({ ideas: [], history: all, usedIdeas: [], weekKey: 'x', maxIdeas: 0 }).options.length, 10);
});

test('bootstrap picks up the live poll: TG 443, Discord message 1576528112550674433, 10 options; schedule Monday 00:00 Ekb, off by default', () => {
  const cur = wp.currentPoll();
  assert.strictEqual(cur.tg?.messageId, 443);
  assert.strictEqual(cur.dc?.messageId, '1576528112550674433');
  assert.strictEqual(cur.options.length, 10);
  const cfg = wp.weeklyPollConfig({});
  assert.deepStrictEqual([cfg.enabled, cfg.weekday, cfg.hour, cfg.minute], [false, 1, 0, 0]);
  assert.strictEqual(wp.weeklyPollConfig({ WEEKLY_POLL: '1' }).enabled, true);
  // Monday 2026-11-30 00:00 Ekb = Sunday 19:00 UTC; the whole Monday belongs to that week
  assert.strictEqual(wp.slotFor(Date.UTC(2026, 10, 29, 19, 5), cfg).weekKey, '2026-11-30');
  assert.strictEqual(wp.slotFor(Date.UTC(2026, 10, 29, 18, 55), cfg).weekKey, '2026-11-23');
  assert.strictEqual(wp.slotFor(Date.UTC(2026, 10, 30, 6, 5), cfg).weekKey, '2026-11-30');
});

test('scheduled run is skipped while WEEKLY_POLL is off', async () => {
  const r = await wp.runWeeklyPoll({ now: Date.UTC(2026, 10, 30, 6, 5) });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.ok === false && r.status, 'skipped');
});

test('full run: stopPoll + reactions → results in both places, new poll sent/pinned/duplicated, owner told; then idempotent', async () => {
  const calls: string[] = [];
  const tgCalls: any[] = [];
  wp._setOps({
    sleep: async () => {},
    tg: async (method, body) => {
      tgCalls.push({ method, body }); calls.push('tg:' + method);
      if (method === 'stopPoll') return { ok: true, result: { options: wp.BOOTSTRAP.options.map((_, i) => ({ voter_count: i === 2 ? 5 : i === 0 ? 1 : 0 })) } };
      if (method === 'sendPoll') return { ok: true, result: { message_id: 500 } };
      return { ok: true, result: { message_id: 499 } };
    },
    discord: async (method, path, body: any) => {
      calls.push(`dc:${method} ${path.replace(/reactions\/[^/]+/, 'reactions/X')}`);
      if (method === 'GET') return { status: 200, body: { content: 'old', reactions: wp.KEYCAPS.map((k, i) => ({ emoji: { name: k }, count: i === 0 ? 4 : 1, me: true })) } };
      if (method === 'POST') return { status: 200, body: { id: body.content.includes('Итоги') ? '900' : '901' } };
      return { status: 204, body: null };
    },
  });
  const now = Date.UTC(2026, 10, 30, 6, 5);
  const r = await wp.runWeeklyPoll({ now, manual: true });
  assert.ok(r.ok, JSON.stringify(r));
  if (!r.ok) return;
  assert.deepStrictEqual(r.results.slice(0, 2).map(x => [x.label, x.tg, x.dc]), [[wp.BOOTSTRAP.options[2].label, 5, 0], [wp.BOOTSTRAP.options[0].label, 1, 3]]);
  const stop = tgCalls.find(c => c.method === 'stopPoll');
  assert.deepStrictEqual(stop.body, { chat_id: '@Quanty_family', message_id: 443 });
  const poll = tgCalls.find(c => c.method === 'sendPoll');
  assert.strictEqual(poll.body.allows_multiple_answers, true);
  assert.strictEqual(poll.body.options.length, 10);
  assert.ok(tgCalls.some(c => c.method === 'pinChatMessage' && c.body.message_id === 500));
  assert.ok(tgCalls.some(c => c.method === 'unpinChatMessage' && c.body.message_id === 443));
  assert.ok(tgCalls.some(c => c.method === 'sendMessage' && c.body.chat_id === 42 && /Лидеры/.test(c.body.text)));
  assert.strictEqual(calls.filter(c => c.startsWith('dc:PUT') && c.includes('reactions')).length, 10);
  assert.ok(calls.includes('dc:PATCH /channels/1576527159714127993/messages/1576528112550674433'));
  const cur = wp.currentPoll();
  assert.deepStrictEqual([cur.tg?.messageId, cur.dc?.messageId, cur.weekKey], [500, '901', '2026-11-30']);
  for (const o of cur.options) assert.ok(!wp.BOOTSTRAP.options.some(b => b.label === o.label));
  const again = await wp.runWeeklyPoll({ now: now + 60_000, manual: true });
  assert.strictEqual(again.ok === false && again.status, 'skipped');
});

test('a send that may have gone through marks the week uncertain and is not repeated', async () => {
  let polls = 0;
  wp._setOps({
    sleep: async () => {},
    tg: async (method) => {
      if (method === 'stopPoll') return { ok: true, result: { options: [] } };
      if (method === 'sendPoll') { polls++; return { ok: false, description: 'network error: ETIMEDOUT' }; }
      return { ok: true, result: { message_id: 1 } };
    },
    discord: async (method) => method === 'GET' ? { status: 200, body: { reactions: [] } } : { status: 200, body: { id: '1' } },
  });
  const now = Date.UTC(2026, 11, 7, 6, 5);
  const r = await wp.runWeeklyPoll({ now, manual: true });
  assert.strictEqual(r.ok === false && r.status, 'uncertain');
  const again = await wp.runWeeklyPoll({ now: now + 1000, manual: true });
  assert.strictEqual(again.ok === false && again.status, 'skipped');
  assert.strictEqual(polls, 1);
});

test('hidden ideas: not public, not in topIdeas; admin hide/restore + XP top + poll preview endpoints', async () => {
  const a = f.addIdea('tg', 'tg:7', 'Ann', 'Фея с фонариком в лесу');
  assert.ok(a.ok);
  const id = a.ok ? a.id : 0;
  f.decideIdea(id, true);
  assert.ok(dcc.topIdeas().some(i => i.id === id));
  assert.ok(votes.listPublicIdeas().some(i => i.id === id));
  assert.strictEqual((await call('POST', `/api/admin/ideas/${id}/hide`)).status, 200);
  assert.ok(!dcc.topIdeas().some(i => i.id === id));
  assert.ok(!votes.listPublicIdeas().some(i => i.id === id));
  assert.ok(f.listIdeas().find((i: any) => i.id === id).hidden);
  assert.strictEqual((await call('POST', `/api/admin/ideas/${id}/restore`)).status, 200);
  assert.ok(dcc.topIdeas().some(i => i.id === id));
  assert.strictEqual((await call('POST', '/api/admin/ideas/999999/hide')).status, 404);
  const xp = await call('GET', '/api/admin/discord/xp-top');
  assert.ok(Array.isArray(xp.json.week) && Array.isArray(xp.json.all));
  const st = await call('GET', '/api/admin/discord/status');
  assert.strictEqual(st.status, 200);
  assert.strictEqual(st.json.connected, false);
  assert.strictEqual((await call('GET', '/api/admin/discord/art-of-week')).status, 503);
  assert.strictEqual((await call('POST', '/api/admin/discord/weekly-poll', {})).status, 400);
  wp._setOps({ discord: async () => ({ status: 200, body: { reactions: [] } }) });
  const pv = await call('GET', '/api/admin/discord/weekly-poll');
  assert.strictEqual(pv.status, 200, JSON.stringify(pv.json));
  assert.strictEqual(pv.json.next.length, 10);
  assert.strictEqual(pv.json.enabled, false);
});

test('manualTgCounts: parses owner counts only when they match the options', async () => {
  const { manualTgCounts } = await import('../src/weekly-poll.ts');
  assert.deepEqual(manualTgCounts('5,5,3', 3), [5, 5, 3]);
  assert.equal(manualTgCounts('5,5', 3), null);
  assert.equal(manualTgCounts('5,x,3', 3), null);
  assert.equal(manualTgCounts(undefined, 3), null);
});

test('admin POST: force re-run after a hand-closed TG poll with tgCounts + exact themes; bad input → 400', async () => {
  const tgCalls: any[] = [];
  wp._setOps({
    sleep: async () => {},
    tg: async (method, body) => {
      tgCalls.push({ method, body });
      if (method === 'stopPoll') return { ok: false, description: 'Bad Request: poll has already been closed' };
      if (method === 'sendPoll') return { ok: true, result: { message_id: 777 } };
      return { ok: true, result: { message_id: 776 } };
    },
    discord: async (method, _path, body: any) => method === 'GET' ? { status: 200, body: { content: 'old', reactions: [] } } : method === 'POST' ? { status: 200, body: { id: body.content.includes('Итоги') ? '950' : '951' } } : { status: 204, body: null },
  });
  const n = wp.currentPoll().options.length;
  assert.strictEqual((await call('POST', '/api/admin/discord/weekly-poll', { confirm: true, force: true, themes: ['A / A'] })).status, 400);
  assert.strictEqual((await call('POST', '/api/admin/discord/weekly-poll', { confirm: true, force: true, tgCounts: '1,x' })).status, 400);
  assert.strictEqual(tgCalls.length, 0);
  const themes = ['Наряжаем ёлку / Decorating the tree 🎄', 'Снегурочка / Snow Maiden ❄️', 'Бой курантов / Midnight countdown 🥂'];
  const counts = Array.from({ length: n }, (_, i) => (i === 1 ? 3 : 0));
  const r = await call('POST', '/api/admin/discord/weekly-poll', { confirm: true, force: true, tgCounts: counts.join(','), themes });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(r.json.results[0].tg, 3);
  const poll = tgCalls.find(c => c.method === 'sendPoll');
  assert.deepStrictEqual(poll.body.options.map((o: any) => o.text), themes);
  assert.strictEqual(wp.currentPoll().tg?.messageId, 777);
});

test('Telegram "poll can\'t be stopped" (closed by hand) is treated as closed: needs tgCounts, then runs', async () => {
  const sent: string[] = [];
  wp._setOps({
    sleep: async () => {},
    tg: async (method) => { sent.push(method); if (method === 'stopPoll') return { ok: false, description: "Bad Request: poll can't be stopped" }; if (method === 'sendPoll') return { ok: true, result: { message_id: 778 } }; return { ok: true, result: { message_id: 1 } }; },
    discord: async (method, _p, body: any) => method === 'GET' ? { status: 200, body: { content: 'old', reactions: [] } } : method === 'POST' ? { status: 200, body: { id: body.content.includes('Итоги') ? '960' : '961' } } : { status: 204, body: null },
  });
  const n = wp.currentPoll().options.length;
  const noCounts = await call('POST', '/api/admin/discord/weekly-poll', { confirm: true, force: true });
  assert.strictEqual(noCounts.status, 502);
  assert.match(noCounts.json.reason, /tgCounts/);
  assert.deepStrictEqual(sent, ['stopPoll']);
  const ok = await call('POST', '/api/admin/discord/weekly-poll', { confirm: true, force: true, tgCounts: Array(n).fill(1).join(',') });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.json));
  assert.ok(sent.includes('sendPoll'));
});

test('admin POST pin-current-poll: pins the current Discord copy with the bot, checks messageId, reports 403', async () => {
  const cur = wp.currentPoll();
  assert.ok(cur.dc, 'current poll has a Discord copy');
  const dcCalls: { method: string; path: string }[] = [];
  let status = 204;
  wp._setOps({ discord: async (method, path) => { dcCalls.push({ method, path }); return { status, body: status === 403 ? { message: 'Missing Permissions' } : null }; } });
  assert.strictEqual((await call('POST', '/api/admin/discord/pin-current-poll', {})).status, 400, 'confirm required');
  assert.strictEqual((await call('POST', '/api/admin/discord/pin-current-poll', { confirm: true, messageId: 'abc' })).status, 400);
  const wrong = await call('POST', '/api/admin/discord/pin-current-poll', { confirm: true, messageId: '1234567890' });
  assert.strictEqual(wrong.status, 409);
  assert.strictEqual(dcCalls.length, 0, 'a stale id pins nothing');
  const ok = await call('POST', '/api/admin/discord/pin-current-poll', { confirm: true, messageId: cur.dc!.messageId });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.json));
  assert.strictEqual(ok.json.messageId, cur.dc!.messageId);
  assert.deepStrictEqual(dcCalls, [{ method: 'PUT', path: `/channels/${cur.dc!.channelId}/pins/${cur.dc!.messageId}` }]);
  status = 403;
  const denied = await call('POST', '/api/admin/discord/pin-current-poll', { confirm: true });
  assert.strictEqual(denied.status, 502);
  assert.match(denied.json.error, /403.*Закреплять/);
  const noAuth = await new Promise<number>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/admin/discord/pin-current-poll', method: 'POST', headers: { 'content-type': 'application/json' } }, res => { res.resume(); resolve(res.statusCode || 0); });
    req.on('error', reject); req.end(JSON.stringify({ confirm: true }));
  });
  assert.ok(noAuth === 401 || noAuth === 403, `no ADMIN_TOKEN → ${noAuth}`);
  wp._setOps(null);
});

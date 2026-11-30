import { test, after } from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.DATA_DIR = '/tmp/quanty-test-dc-server-' + process.pid;
process.env.ADMIN_TOKEN = 'adm-dcs';
process.env.PUBLISH_KEY = 'pub-dcs';
process.env.PORT = '0';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.TELEGRAM_WEBHOOK_SECRET = '';
process.env.DISCORD_BOT_TOKEN = '';
process.env.LAPTOP_KEY = '';
process.env.DISCORD_LEVEL_ROLES = '';

const s = await import('../src/discord-server.ts');
const dcc = await import('../src/discord-community.ts');
const discord = await import('../src/discord.ts');
const dl = await import('../src/discord-logic.ts');
const { db } = await import('../src/db.ts');
const f = await import('../src/features.ts');
const { server } = await import('../src/server.ts');
const queue = await import('../src/artqueue.ts');

if (!server.listening) await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => new Promise<void>(resolve => { queue._stopArtScheduler(); server.close(() => resolve()); }));
queue._stopArtScheduler();
void http;

const G = '100000000000000001', BOT = '200000000000000002', MEMBER = '300000000000000003', ADULT = '400000000000000004';
const VIEW = 1024n;

test('roles: existing ones are reused by exact name, the rest are created with no permissions', () => {
  const p = s.planRoles([{ id: '11111', name: '✅ Участник / Member' }, { id: '22222', name: 'Other' }]);
  assert.strictEqual(p.found.member, '11111');
  assert.deepStrictEqual(p.create.map(r => r.key), ['adult', 'lvl2', 'lvl5', 'lvl10', 'lvl15']);
  assert.strictEqual(s.roleCreateBody(s.ADULT_ROLE).permissions, '0');
  const tiers = s.levelTiersFrom({ lvl2: '55555', lvl10: '66666' });
  assert.deepStrictEqual(tiers, [{ level: 2, roleId: '55555' }, { level: 10, roleId: '66666' }]);
  dcc.storeRoleIds({ member: '11111', adult: '77777', lvl2: '55555', lvl10: '66666' });
  assert.strictEqual(dcc.memberRoleId(), '11111');
  assert.strictEqual(dcc.adultRoleId(), '77777');
  assert.deepStrictEqual(dcc.levelTiers(), tiers);
  process.env.DISCORD_LEVEL_ROLES = '3:99999';
  assert.deepStrictEqual(dcc.levelTiers(), [{ level: 3, roleId: '99999' }]); // manual env wins
  process.env.DISCORD_LEVEL_ROLES = '';
  assert.match(dl.tierName(12), /Старожил \/ Regular/);
  assert.strictEqual(dl.tierName(1), '');
  const up = dl.levelUpPayload({ userKey: 'dc:1', level: 5, prevLevel: 4, xp: 500 }, '1');
  assert.match(up.content, /Новая роль \/ New role: \*\*✨ Фан \/ Fan\*\*/);
  assert.match(up.content, /reached \*\*level 5\*\*/);
});

test('channels: found by name without emoji, env override wins, only text channels', () => {
  const list = [
    { id: '1576527155939250206', name: '🎨арты', type: 0 }, { id: '9', name: '🎨 АРТЫ', type: 4 },
    { id: '1576527145629524079', name: '📢объявления', type: 0 }, { id: '1576527166957420604', name: '💡идеи-артов', type: 0 },
    { id: '1576527149257461780', name: '📜правила', type: 0 }, { id: '1576317084261031990', name: 'основной', type: 0 },
    { id: '1576317084261031991', name: 'Основной', type: 2 }, { id: '5', name: '🔞арты-18', type: 0 },
  ];
  assert.deepStrictEqual(s.resolveChannels(list, {}), {
    art: '1576527155939250206', announce: '1576527145629524079', ideas: '1576527166957420604',
    rules: '1576527149257461780', general: '1576317084261031990',
  });
  assert.strictEqual(s.resolveChannels(list, { DISCORD_ART_CHANNEL_ID: '123456789' }).art, '123456789');
});

test('gate buttons: rules give Member once; 18+ needs Member and a second confirmation', () => {
  const st = (o: Partial<Parameters<typeof s.gateAction>[1]> = {}) => ({ memberRoleId: MEMBER, adultRoleId: ADULT, hasMember: false, hasAdult: false, ...o });
  const a = s.gateAction(s.GATE.rules, st())!;
  assert.strictEqual(a.addRole, MEMBER); assert.strictEqual(a.announce, true); assert.match(a.content, /Welcome/);
  assert.strictEqual(s.gateAction(s.GATE.rules, st({ hasMember: true }))!.addRole, null);
  assert.strictEqual(s.gateAction(s.GATE.rules, st({ memberRoleId: null }))!.addRole, null);
  assert.match(s.gateAction(s.GATE.age, st())!.content, /accept the rules first/);
  const ask = s.gateAction(s.GATE.age, st({ hasMember: true }))!;
  assert.strictEqual(ask.addRole, null);
  assert.deepStrictEqual(ask.components![0].components.map((b: any) => b.custom_id), [s.GATE.ageYes, s.GATE.ageNo]);
  const yes = s.gateAction(s.GATE.ageYes, st({ hasMember: true }))!;
  assert.strictEqual(yes.addRole, ADULT); assert.strictEqual(yes.mode, 'update');
  assert.strictEqual(s.gateAction(s.GATE.ageYes, st({ hasMember: false }))!.addRole, null);
  assert.strictEqual(s.gateAction(s.GATE.ageNo, st())!.addRole, null);
  assert.strictEqual(s.gateAction('vote:1', st()), null);
  assert.ok(s.isGateButton(s.GATE.ageYes) && !s.isGateButton('p:opt:1:2'));
  const msg = s.rulesGateMessage();
  assert.strictEqual(msg.components[0].components[0].custom_id, s.GATE.rules);
  assert.match(msg.embeds[0].description, /🇷🇺 RU[\s\S]*🇬🇧 EN/);
  assert.match(s.welcomeDm('Fox', '42').content, /<#42>[\s\S]*Welcome/);
});

test('gate plan: everything outside ИНФО and 18+ is hidden from @everyone, Member and the bot keep access; idempotent', () => {
  const ro = [{ id: G, type: 0, allow: '66624', deny: '377957124096' }, { id: BOT, type: 1, allow: '59456', deny: '0' }];
  const chans: any[] = [
    { id: 'c-info', name: '📢 ИНФО', type: 4 }, { id: 'rules', name: '📜правила', type: 0, parent_id: 'c-info', permission_overwrites: ro },
    { id: 'c-art', name: '🎨 АРТЫ', type: 4, permission_overwrites: [] }, { id: 'art', name: '🎨арты', type: 0, parent_id: 'c-art', permission_overwrites: ro },
    { id: 'talk', name: 'основной', type: 0, parent_id: 'c-chat' }, { id: 'c-adult', name: '🔞 18+', type: 4 }, { id: 'a1', name: '🔞чат-18', type: 0, parent_id: 'c-adult' },
  ];
  const plan = s.planGate(chans, G, MEMBER, BOT);
  assert.deepStrictEqual(plan.map(c => c.id).sort(), ['art', 'c-art', 'talk']);
  const art = plan.find(c => c.id === 'art')!.after;
  const ev = art.find(o => o.id === G)!, mem = art.find(o => o.id === MEMBER)!, bot = art.find(o => o.id === BOT)!;
  assert.ok(BigInt(ev.deny) & VIEW); assert.strictEqual(ev.allow, '0');
  assert.ok(BigInt(mem.allow) & VIEW); assert.strictEqual(BigInt(mem.allow) & 2048n, 0n); // read-only stays read-only
  assert.ok(BigInt(mem.deny) & 2048n);
  assert.ok(BigInt(bot.allow) & VIEW && BigInt(bot.allow) & 2048n);
  // Second run on the result changes nothing.
  const again = chans.map(c => ({ ...c, permission_overwrites: plan.find(p => p.id === c.id)?.after ?? c.permission_overwrites }));
  assert.deepStrictEqual(s.planGate(again, G, MEMBER, BOT), []);
  const adult = s.adultOverwrites(G, ADULT, BOT, true);
  assert.ok(BigInt(adult[0].deny) & VIEW);
  assert.ok(BigInt(adult[1].allow) & VIEW); assert.ok(BigInt(adult[1].deny) & 2048n);
  assert.strictEqual(BigInt(s.adultOverwrites(G, ADULT, BOT, false)[1].deny), 0n);
});

test('art of the week: Discord reactions + gallery likes of the same art; gallery-only art can win; zero never wins', () => {
  const dc = [
    { messageId: 'm1', channelId: 'art', reactions: 3, postedAt: 10, imageUrl: 'https://cdn/1.png', caption: 'A' },
    { messageId: 'm2', channelId: 'art', reactions: 2, postedAt: 5, imageUrl: 'https://cdn/2.png', caption: 'B' },
  ];
  let w = s.pickArtOfWeek(dc, [{ galleryId: 7, likes: 2, discordMessageId: 'm2' }])!;
  assert.strictEqual(w.messageId, 'm2'); assert.strictEqual(w.score, 4); assert.strictEqual(w.galleryLikes, 2);
  w = s.pickArtOfWeek(dc, [{ galleryId: 8, likes: 9, title: 'G', fileId: 'f' }])!;
  assert.strictEqual(w.galleryId, 8); assert.strictEqual(w.messageId, null);
  assert.strictEqual(s.pickArtOfWeek(dc, [{ galleryId: 1, likes: 1, discordMessageId: 'm2' }])!.messageId, 'm2'); // 3 vs 3: earlier post
  assert.strictEqual(s.pickArtOfWeek([{ ...dc[0], reactions: 0 }], []), null);
  const p = s.artOfWeekPayload(s.pickArtOfWeek(dc, [])!, '2026-11-29', G, true);
  assert.match(p.embeds[0].title, /Арт недели \/ Art of the week · 29\.11\.2026/);
  assert.match(p.embeds[0].description, /discord\.com\/channels\/100000000000000001\/art\/m1/);
  assert.strictEqual((p.embeds[0] as any).image.url, 'attachment://art-of-week.jpg');
});

test('art of the week schedule: Sunday 20:30 Yekaterinburg, once per week, failed retried, uncertain never', () => {
  const sunday2031 = Date.UTC(2026, 10, 29, 15, 31); // 20:31 UTC+5
  const due = dcc.dueArtOfWeek(sunday2031)!;
  assert.strictEqual(due.weekKey, '2026-11-29');
  assert.strictEqual(due.end - due.start, 7 * 86_400_000);
  assert.strictEqual(dcc.dueArtOfWeek(Date.UTC(2026, 10, 29, 15, 29)), null); // 20:29: not yet, last week's slot is too old
  assert.strictEqual(dcc.dueArtOfWeek(sunday2031 + 2 * 86_400_000), null); // too late to catch up
  assert.ok(dcc.claimArtOfWeek('2026-11-29', sunday2031));
  assert.ok(!dcc.claimArtOfWeek('2026-11-29', sunday2031)); // second claim refused
  assert.strictEqual(dcc.dueArtOfWeek(sunday2031), null);
  dcc.finishArtOfWeek('2026-11-29', 'failed', { error: 'x' });
  assert.ok(dcc.dueArtOfWeek(sunday2031));
  assert.ok(dcc.claimArtOfWeek('2026-11-29', sunday2031));
  dcc.finishArtOfWeek('2026-11-29', 'uncertain', { error: 'timeout' });
  assert.strictEqual(dcc.dueArtOfWeek(sunday2031), null);
  assert.strictEqual(dcc.artOfWeekRow('2026-11-29').status, 'uncertain');
  assert.strictEqual(dcc.artOfWeekConfig({ DISCORD_ART_OF_WEEK: '0' }).enabled, false);
  assert.strictEqual(dcc.dueArtOfWeek(sunday2031 + 7 * 86_400_000, dcc.artOfWeekConfig({ DISCORD_ART_OF_WEEK: 'off' })), null);
});

test('ideas: Discord 👍 + Mini App likes rank the top; GET /api/ideas/top needs PUBLISH_KEY or ADMIN_TOKEN', async () => {
  const now = Date.now();
  const a = f.addIdea('dc', 'dc:9001', 'Fox', 'Лисёнок в библиотеке, тёплый свет');
  const b = f.addIdea('dc', 'dc:9002', 'Wolf', 'Волк на крыше ночного города');
  assert.ok(a.ok && b.ok);
  if (!a.ok || !b.ok) return;
  dcc.recordIdeaPost('msg-a', a.id, 'ideas', now);
  dcc.recordIdeaPost('msg-b', b.id, 'ideas', now);
  assert.strictEqual(dcc.ideaForPost('msg-b'), b.id);
  assert.strictEqual(dcc.ideaForPost('nope'), null);
  dcc.setIdeaPostLikes('msg-a', 1);
  dcc.setIdeaPostLikes('msg-b', 3);
  db.prepare("UPDATE ideas SET status = 'rejected' WHERE id = -1").run();
  const top = dcc.topIdeas({ limit: 5 });
  assert.deepStrictEqual(top.slice(0, 2).map(i => [i.id, i.discordLikes, i.score]), [[b.id, 3, 3], [a.id, 1, 1]]);
  db.prepare("UPDATE ideas SET status = 'rejected' WHERE id = ?").run(b.id);
  assert.strictEqual(dcc.topIdeas().some(i => i.id === b.id), false); // rejected ideas never go to the poll
  const call = (h: Record<string, string> = {}) => fetch(base + '/api/ideas/top?limit=3', { headers: h });
  assert.strictEqual((await call()).status, 401);
  assert.strictEqual((await call({ authorization: 'Bearer wrong' })).status, 401);
  const ok = await call({ authorization: 'Bearer pub-dcs' });
  assert.strictEqual(ok.status, 200);
  const j: any = await ok.json();
  assert.strictEqual(j.ideas[0].id, a.id);
  assert.strictEqual((await call({ authorization: 'Bearer adm-dcs' })).status, 200);
  const post = s.ideaPostPayload(5, 'Fox', 'text');
  assert.match(post.embeds[0].title, /Идея #5 \/ Idea #5/);
});

test('intents: disallowed-intents errors are recognised; DISCORD_PRIVILEGED_INTENTS=0 opts out', () => {
  assert.ok(discord.isDisallowedIntents(new Error('Used disallowed intents')));
  assert.ok(discord.isDisallowedIntents({ code: 'DisallowedIntents' }));
  assert.ok(discord.isDisallowedIntents({ code: 4014 }));
  assert.ok(!discord.isDisallowedIntents(new Error('An invalid token was provided.')));
  assert.strictEqual(discord.wantPrivilegedIntents({}), true);
  assert.strictEqual(discord.wantPrivilegedIntents({ DISCORD_PRIVILEGED_INTENTS: '0' }), false);
  assert.strictEqual(discord.discordPrivilegedIntents(), false);
});

test('pickArtChannel: arts never go to #основной by accident', () => {
  const map = { art: '111111', general: '222222' };
  assert.strictEqual(s.pickArtChannel(null, map, {}), '111111');
  assert.strictEqual(s.pickArtChannel('222222', map, {}), '111111', '/setchannel on general is ignored while #арты exists');
  assert.strictEqual(s.pickArtChannel('333333', map, {}), '333333', 'another /setchannel choice is kept');
  assert.strictEqual(s.pickArtChannel('222222', map, { DISCORD_ART_CHANNEL_ID: '444444' }), '444444', 'env wins');
  assert.strictEqual(s.pickArtChannel('222222', { general: '222222' }, {}), '222222', 'no art channel: keep the explicit choice');
  assert.strictEqual(s.pickArtChannel(null, {}, {}), null);
});

import { test } from 'node:test';
import assert from 'node:assert';

process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.OWNER_DISCORD_ID = '555';
process.env.TELEGRAM_BOT_TOKEN = '888:TEST';
process.env.PUBLIC_URL = 'https://ex.test';
process.env.DISCORD_LEVEL_ROLES = '3:111111,5:222222';
process.env.DATA_DIR = '/tmp/quanty-test-community-' + process.pid;

const c = await import('../src/community.ts');
const { db, castVote, addOption } = await import('../src/db.ts');
const f = await import('../src/features.ts');
const { buildReplies } = await import('../src/telegram.ts');
const dl = await import('../src/discord-logic.ts');

const T0 = Date.UTC(2026, 10, 25, 12); // Wed
const DAY = 86_400_000;
const xpOf = (k: string) => c.getProfile(k).xp;

test('levels: thresholds and progress', () => {
  assert.deepStrictEqual([1, 2, 3, 4, 5].map(c.xpForLevel), [0, 50, 150, 300, 500]);
  assert.strictEqual(c.levelForXp(0), 1);
  assert.strictEqual(c.levelForXp(49), 1);
  assert.strictEqual(c.levelForXp(50), 2);
  assert.strictEqual(c.levelForXp(299), 3);
  const p = c.levelProgress(100);
  assert.strictEqual(p.level, 2); assert.strictEqual(p.pct, 50);
});

test('awardXp: basic award, unknown reason, bad user', () => {
  const r = c.awardXp('tg:1', 'idea_submitted', { eventKey: 'idea:x1', name: 'Аня', now: T0 });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.awarded, 10); assert.strictEqual(r.xp, 10);
  assert.strictEqual(c.awardXp('tg:1', 'nope', { now: T0 }).blocked, 'unknown_reason');
  assert.strictEqual(c.awardXp('evil', 'vote', { now: T0 }).blocked, 'bad_user');
  assert.strictEqual(c.awardXp("tg:1' OR 1", 'vote', { now: T0 }).blocked, 'bad_user');
});

test('anti-farm: duplicate eventKey, self, cooldown, per-reason cap, daily cap', () => {
  assert.strictEqual(c.awardXp('tg:2', 'vote', { eventKey: 'option:1', now: T0 }).ok, true);
  assert.strictEqual(c.awardXp('tg:2', 'vote', { eventKey: 'option:1', now: T0 + 1000 }).blocked, 'duplicate');
  assert.strictEqual(c.awardXp('tg:2', 'like_given', { targetUserId: 'tg:2', now: T0 }).blocked, 'self');
  assert.strictEqual(c.awardXp('tg:2', 'like_given', { targetUserId: 'tg:9', eventKey: 'like:idea:1', now: T0 }).ok, true);
  assert.strictEqual(c.awardXp('tg:2', 'like_given', { targetUserId: 'tg:9', eventKey: 'like:idea:2', now: T0 + 1000 }).blocked, 'cooldown');
  for (let i = 2; i <= 5; i++) assert.strictEqual(c.awardXp('tg:2', 'vote', { eventKey: `option:${i}`, now: T0 + i }).ok, true);
  assert.strictEqual(c.awardXp('tg:2', 'vote', { eventKey: 'option:6', now: T0 + 10 }).blocked, 'reason_daily_cap');
  assert.strictEqual(c.awardXp('tg:2', 'vote', { eventKey: 'option:6', now: T0 + DAY + 10 }).ok, true); // next day ok

  // daily cap across reasons
  let total = 0;
  for (let i = 0; i < 400; i++) {
    const reason = ['discord_message', 'art_reaction', 'like_received', 'idea_submitted'][i % 4];
    const r = c.awardXp('dc:7001', reason, { eventKey: `e${i}`, now: T0 + i * 61_000 });
    total += r.awarded;
  }
  assert.ok(total <= c.DAILY_XP_CAP, `total ${total}`);
  // idea_accepted is exempt
  assert.strictEqual(c.awardXp('dc:7001', 'idea_accepted', { eventKey: 'idea:1', now: T0 + 30_000_000 }).awarded, 50);
});

test('level-up hook and achievements', () => {
  const ups: any[] = [];
  c.onLevelUp(e => { if (e.userKey === 'tg:3') ups.push(e); });
  const r = c.awardXp('tg:3', 'idea_accepted', { eventKey: 'idea:a', now: T0 });
  assert.strictEqual(r.leveledUp, true); assert.strictEqual(r.level, 2);
  assert.ok(r.newAchievements.some(a => a.code === 'idea_accepted'));
  assert.deepStrictEqual(ups.map(u => [u.prevLevel, u.level]), [[1, 2]]);
  assert.strictEqual(c.checkAchievements('tg:3', 2, T0).length, 0); // not re-awarded
});

test('opt-out: no XP and hidden from boards', () => {
  c.awardXp('tg:4', 'idea_accepted', { eventKey: 'idea:o', name: 'Скрытный', now: Date.now() });
  assert.ok(c.allTimeTop(50).some(r => r.userKey === 'tg:4'));
  c.setXpOptOut('tg:4', true);
  assert.strictEqual(c.awardXp('tg:4', 'vote', { eventKey: 'o1' }).blocked, 'opted_out');
  assert.ok(!c.allTimeTop(50).some(r => r.userKey === 'tg:4'));
  assert.ok(!c.weeklyTop(50).some(r => r.userKey === 'tg:4'));
  assert.strictEqual(c.getProfile('tg:4').optedOut, true);
  c.setXpOptOut('tg:4', false);
  assert.strictEqual(c.awardXp('tg:4', 'vote', { eventKey: 'o1' }).ok, true);
});

test('weekly board and last-week champion', () => {
  // A fixed far-away week: other tests write XP at T0 and at the real clock, which must not leak into it.
  const now = c.weekStart(Date.UTC(2030, 0, 16, 12)) + DAY;
  const lastWeek = c.weekStart(now) - 2 * DAY;
  c.awardXp('tg:50', 'idea_accepted', { eventKey: 'idea:w1', name: 'Чемпион', now: lastWeek });
  c.awardXp('tg:51', 'idea_submitted', { eventKey: 'idea:w2', name: 'Второй', now: lastWeek });
  assert.strictEqual(c.lastWeekChampion(now)?.userKey, 'tg:50');
  assert.ok(!c.weeklyTop(50, now).some(r => r.userKey === 'tg:50' || r.userKey === 'tg:51')); // last week isn't in this week's top
});

test('linking Discord to Telegram merges XP and is one-to-one', () => {
  c.awardXp('dc:8001', 'discord_message', { now: T0, name: 'dcUser' });
  c.awardXp('tg:80', 'idea_submitted', { eventKey: 'idea:l', now: T0 });
  assert.strictEqual(c.linkDiscord('dc:8001', '000000').ok, false);
  const code = c.createLinkCode('tg:80', T0);
  assert.match(code, /^\d{6}$/);
  assert.strictEqual(c.linkDiscord('dc:8001', code, T0 + 11 * 60_000).ok, false); // expired
  const code2 = c.createLinkCode('tg:80', T0);
  const r = c.linkDiscord('dc:8001', code2, T0 + 1000);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(xpOf('tg:80'), 12);
  assert.strictEqual(xpOf('dc:8001'), 12); // resolves to the same profile
  assert.strictEqual(c.discordKeyFor('tg:80'), 'dc:8001');
  assert.strictEqual(c.awardXp('dc:8001', 'discord_message', { now: T0 + 120_000 }).userKey, 'tg:80');
  assert.strictEqual(c.linkDiscord('dc:8002', c.createLinkCode('tg:80', T0), T0).ok, false); // tg already linked
  assert.strictEqual(dl.discordIdFor('tg:80'), '8001');
  assert.strictEqual(dl.discordIdFor('dc:9'), '9');
  assert.strictEqual(dl.discordIdFor('tg:1'), null);
});

test('level roles: parse and plan', () => {
  assert.deepStrictEqual(c.parseLevelRoles('10:333333, 5:222222,bad,3:x'), [{ level: 5, roleId: '222222' }, { level: 10, roleId: '333333' }]);
  assert.deepStrictEqual(c.rolePlan(1, ['999']), { add: [], remove: [] });
  assert.deepStrictEqual(c.rolePlan(4, ['999']), { add: ['111111'], remove: [] });
  assert.deepStrictEqual(c.rolePlan(6, ['111111', '999']), { add: ['222222'], remove: ['111111'] });
  assert.deepStrictEqual(c.rolePlan(6, ['222222']), { add: [], remove: [] });
});

test('votes and ideas award XP through the shared hooks', () => {
  const opt = addOption('Тест XP');
  const before = xpOf('tg:60');
  assert.strictEqual(castVote('tg:60', opt, 'Голосующий'), true);
  assert.strictEqual(xpOf('tg:60'), before + 5);
  castVote('tg:60', opt, 'Голосующий'); // same option again: no farm
  assert.strictEqual(xpOf('tg:60'), before + 5);
  const idea = f.addIdea('tg', 'tg:61', 'Идеатор', 'Кванти на велосипеде');
  assert.strictEqual(idea.ok, true);
  assert.strictEqual(xpOf('tg:61'), 10);
  f.decideIdea((idea as any).id, true);
  assert.strictEqual(xpOf('tg:61'), 60);
});

test('Telegram art reactions: attributable reactions on art posts only', () => {
  db.prepare(`INSERT OR REPLACE INTO channel_posts (chat_id, message_id, kind, thread_msg_id, last_hash, created_at) VALUES (-100, 10, 'art', 77, '', 0)`).run();
  db.prepare(`INSERT OR REPLACE INTO kv (k, v) VALUES ('ch.id', '-100'), ('ch.disc', '-200')`).run();
  const react = (msgId: number, user: any = { id: 70, first_name: 'Фан' }, chat = -200) => c.telegramArtReaction({ chat: { id: chat }, message_id: msgId, user, new_reaction: [{ type: 'emoji', emoji: '❤' }] });
  assert.strictEqual(react(77, { id: 71 }, -999), null);          // same message id in a foreign chat: ignored
  assert.strictEqual(react(10, { id: 71 }, -200), null);          // channel message id used in the discussion group: no match
  assert.strictEqual(react(10, { id: 72 }, -100)?.ok, true);      // reaction on the channel post itself (attributable)
  assert.strictEqual(react(77)?.ok, true);
  assert.strictEqual(react(77)?.blocked, 'duplicate');
  assert.strictEqual(react(78), null);
  assert.strictEqual(react(77, {} as any), null);
  assert.strictEqual(c.telegramArtReaction({ chat: { id: -100 }, message_id: 10, user: { id: 70 }, new_reaction: [] }), null);
  c.rememberDiscordArt('123');
  assert.strictEqual(c.isDiscordArt('123'), true); assert.strictEqual(c.isDiscordArt('124'), false);
});

test('Telegram /profile, /top, /link, /xp', () => {
  const say = (text: string, from = 90) => buildReplies({ message: { message_id: 1, text, chat: { id: from, type: 'private' }, from: { id: from, first_name: 'Ю' } } }, 'https://ex.test').filter(x => !x.optional);
  assert.match(String(say('/profile')[0].text), /Уровень 1/);
  assert.match(String(say('/top')[0].text), /Топ недели/);
  assert.match(String(say('/top all')[0].text), /Топ за всё время/);
  assert.match(String(say('/link')[0].text), /<code>\d{6}<\/code>/);
  assert.match(String(say('/xp off')[0].text), /выключен/);
  assert.strictEqual(c.isXpOptedOut('tg:90'), true);
  say('/xp on');
  assert.strictEqual(c.isXpOptedOut('tg:90'), false);
  const group = buildReplies({ message: { message_id: 1, text: '/link', chat: { id: -5, type: 'supergroup' }, from: { id: 90 } } }, 'https://ex.test').filter(x => !x.optional);
  assert.match(String(group[0].text), /в личку/);
});

test('Discord /rank escapes markdown and mentions in the display name', () => {
  const rank: any = dl.rankPayload('1', 'evil *name* <@123> `code`');
  assert.match(rank.embeds[0].title, /\\\*/);
  assert.match(rank.embeds[0].title, /\\</);
  assert.match(rank.embeds[0].title, /\\@/);
  assert.doesNotMatch(rank.embeds[0].title, /<@123>/);
  const html = buildReplies({ message: { message_id: 1, text: '/rank', chat: { id: 91, type: 'private' }, from: { id: 91, first_name: '<b>x</b>' } } }, 'https://ex.test').filter(x => !x.optional);
  assert.strictEqual(html[0].parse_mode, 'HTML');
  assert.match(String(html[0].text), /&lt;b&gt;x&lt;\/b&gt;/);
  assert.doesNotMatch(String(html[0].text), /<b>x<\/b>/);
});

test('Discord /rank, /top, /link, /xp, /setlevelchannel', async () => {
  const run = (name: string, extra: any = {}, userId = '8100') => dl.handleCommand({ name, userId, userName: 'D', ...extra } as any, { notifyIdea: async () => {} });
  const rank: any = await run('rank');
  assert.match(rank.embeds[0].description, /Уровень \/ Level 1/);
  assert.strictEqual(rank.ephemeral, true);
  const top: any = await run('top', { period: 'all' });
  assert.match(top.embeds[0].title, /всё время/);
  const bad: any = await run('link', { code: '123' });
  assert.match(bad.content, /⚠️/);
  const ok: any = await run('link', { code: c.createLinkCode('tg:81') });
  assert.match(ok.content, /связаны/);
  await run('xp', { mode: 'off' });
  assert.strictEqual(c.isXpOptedOut('tg:81'), true); // opt-out follows the linked profile
  await run('xp', { mode: 'on' });
  const denied: any = await run('setlevelchannel', { currentChannelId: '42' });
  assert.match(denied.content, /Не знаю такую команду/);
  const set: any = await run('setlevelchannel', { currentChannelId: '42' }, '555');
  assert.match(set.content, /<#42>/);
  assert.strictEqual(dl.levelChannelId(), '42');
  assert.ok(dl.COMMANDS.some((x: any) => x.name === 'rank'));
  assert.ok((dl.INVITE_PERMISSIONS & 268435456) !== 0);
});

test('review: opt-out made before /link survives the link (both directions)', () => {
  c.setXpOptOut('dc:8200', true);
  c.awardXp('tg:82', 'idea_submitted', { eventKey: 'idea:o82', now: T0 });
  assert.strictEqual(c.linkDiscord('dc:8200', c.createLinkCode('tg:82', T0), T0).ok, true);
  assert.strictEqual(c.isXpOptedOut('tg:82'), true);
  assert.strictEqual(c.isXpOptedOut('dc:8200'), true);
  assert.strictEqual((db.prepare("SELECT COUNT(*) c FROM xp_optout WHERE user_key = 'dc:8200'").get() as { c: number }).c, 0);
  assert.strictEqual(c.awardXp('dc:8200', 'discord_message', { now: T0 + 1 }).blocked, 'opted_out');
  assert.ok(!c.allTimeTop(100).some(r => r.userKey === 'tg:82'));
});

test('review: mergedXp is the real difference of xp_log sums', () => {
  c.awardXp('dc:8300', 'idea_submitted', { eventKey: 'idea:same', now: T0 });  // duplicates a tg event -> dropped
  c.awardXp('dc:8300', 'discord_message', { now: T0 });
  c.awardXp('tg:83', 'idea_submitted', { eventKey: 'idea:same', now: T0 });
  const r = c.linkDiscord('dc:8300', c.createLinkCode('tg:83', T0), T0) as any;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.mergedXp, 2);
  assert.strictEqual(xpOf('tg:83'), 12);
});

test('review: wrong link codes are rate-limited and burn pending codes', () => {
  const now = T0 + 5 * DAY;
  for (let i = 0; i < c.LINK_MAX_FAILS_PER_USER; i++) assert.strictEqual(c.linkDiscord('dc:8400', '999999', now + i).ok, false);
  const good = c.createLinkCode('tg:84', now);
  const r = c.linkDiscord('dc:8400', good, now + 100) as any;
  assert.strictEqual(r.ok, false); assert.match(r.error, /Слишком много/);       // even the right code is refused now
  assert.strictEqual(c.linkDiscord('dc:8400', good, now + 11 * 60_000).ok, false); // code itself expired meanwhile
  // global brute force: many users guessing -> every pending code is burned
  const pending = c.createLinkCode('tg:85', now + 20 * 60_000);
  let u = 0;
  for (let i = 0; i < c.LINK_MAX_FAILS_GLOBAL; i++) c.linkDiscord(`dc:85${String(Math.floor(i / 4)).padStart(2, '0')}0`, '111111', now + 20 * 60_000 + i), u++;
  assert.strictEqual((db.prepare('SELECT COUNT(*) c FROM link_codes WHERE code = ?').get(pending) as { c: number }).c, 0);
});

test('review: account_links.tg_key is unique', () => {
  db.prepare("INSERT INTO account_links (dc_key, tg_key, ts) VALUES ('dc:8601', 'tg:86', 0)").run();
  assert.throws(() => db.prepare("INSERT INTO account_links (dc_key, tg_key, ts) VALUES ('dc:8602', 'tg:86', 0)").run(), /UNIQUE/);
});

test('review: Discord XP only on the community guild', () => {
  assert.strictEqual(dl.isCommunityGuild('1', '1', ''), true);      // no DISCORD_GUILD_ID -> primary guild
  assert.strictEqual(dl.isCommunityGuild('2', '1', ''), false);
  assert.strictEqual(dl.isCommunityGuild('2', '1', '2'), true);     // DISCORD_GUILD_ID wins over the primary guild
  assert.strictEqual(dl.isCommunityGuild('1', '1', '2'), false);
  assert.strictEqual(dl.isCommunityGuild(null, '1', ''), false);    // DMs
  assert.strictEqual(dl.isCommunityGuild('1', undefined, ''), false);
});

test('review: /top escapes markdown in names', async () => {
  c.awardXp('tg:87', 'idea_accepted', { eventKey: 'idea:md', name: '**Злой**_@everyone', now: Date.now() });
  const top: any = dl.topPayload('all');
  assert.ok(top.embeds[0].description.includes('\\*\\*Злой\\*\\*\\_\\@everyone'));
  assert.strictEqual(dl.mdEscape('a_b'), 'a\\_b');
});

test('review: SQLite errors are reported as db_error, not bad_user', () => {
  const orig = console.error; const logs: string[] = []; console.error = (...a: any[]) => { logs.push(a.join(' ')); };
  db.exec('ALTER TABLE profiles RENAME TO profiles_tmp');
  try {
    const r = c.awardXp('tg:88', 'idea_accepted', { eventKey: 'idea:dberr' });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.blocked, 'db_error');
  } finally { db.exec('ALTER TABLE profiles_tmp RENAME TO profiles'); console.error = orig; }
  assert.ok(logs.some(l => l.includes('[xp]')));
  assert.strictEqual(c.awardXp('tg:88', 'idea_accepted', { eventKey: 'idea:dberr' }).ok, true); // rolled back cleanly
});

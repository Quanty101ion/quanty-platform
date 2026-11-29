import { test } from 'node:test';
import assert from 'node:assert';

process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.OWNER_DISCORD_ID = '555';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.DATA_DIR = '/tmp/quanty-test-votes-' + process.pid;
process.env.VOTE_MIN_ACCOUNT_AGE_HOURS = '0';
process.env.POLL_MEMBERS_ONLY = '1';

const v = await import('../src/votes.ts');
const { db, pollResults, castVote, addOption } = await import('../src/db.ts');
const { getProfile, linkDiscord, createLinkCode, migrateLinkedDiscordVotes } = await import('../src/community.ts');
const f = await import('../src/features.ts');
const dl = await import('../src/discord-logic.ts');

const snow = (ms: number) => ((BigInt(ms) - 1420070400000n) << 22n).toString();

test('migration keeps the art poll and can add columns twice', () => {
  const n = pollResults().options.length;
  assert.ok(n >= 3);
  const title = pollResults().options[0].title;
  db.exec('DROP TABLE ideas');
  db.exec(`CREATE TABLE ideas (
    id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, user_key TEXT NOT NULL,
    user_name TEXT NOT NULL DEFAULT '', text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new',
    option_id INTEGER, created_at INTEGER NOT NULL)`);
  db.prepare(`INSERT INTO ideas (source, user_key, text, created_at) VALUES ('tg', 'tg:9', 'старая идея', 10)`).run();
  db.prepare('DELETE FROM votes_migrations WHERE id = ?').run('20261128_votes_ideas');
  v.migrate();
  assert.strictEqual(pollResults().options.length, n);
  assert.strictEqual(pollResults().options[0].title, title);
  const row = db.prepare('SELECT text, closed_at FROM ideas WHERE user_key = ?').get('tg:9') as any;
  assert.strictEqual(row.text, 'старая идея');
  assert.strictEqual(row.closed_at, null);
  v.migrate();
  assert.strictEqual((db.prepare('SELECT text FROM ideas WHERE user_key = ?').get('tg:9') as any).text, 'старая идея');
});

test('poll: single choice is shared, multi is capped, results hide until close', () => {
  const made = v.createPoll({ title: 'Куда дальше?', options: ['Лес', 'Море'], hideResults: true });
  assert.strictEqual(made.ok, true);
  const id = (made as any).id;
  const hidden = v.pollView(id, { userKey: 'tg:1' })!;
  assert.strictEqual(hidden.hidden, true);
  assert.strictEqual(hidden.options[0].votes, null);
  assert.strictEqual(v.pollView(id, { reveal: true })!.options[0].votes, 0);

  const a = hidden.options[0].id, b = hidden.options[1].id;
  const one = v.castPollVote(id, 'tg:1', 'Аня', [a]);
  assert.strictEqual(one.ok, true);
  const two = v.castPollVote(id, 'dc:777', 'Ди', [a]);
  assert.strictEqual(two.ok, true);
  assert.strictEqual(v.pollView(id, { reveal: true })!.total, 2);
  v.castPollVote(id, 'tg:1', 'Аня', [b]);
  const revealed = v.pollView(id, { reveal: true })!;
  assert.strictEqual(revealed.options.find(o => o.id === a)!.votes, 1);
  assert.strictEqual(revealed.options.find(o => o.id === b)!.votes, 1);
  assert.deepStrictEqual(v.pollView(id, { userKey: 'tg:1' })!.myVotes, [b]);

  const multi = v.createPoll({ title: 'Цвета', options: ['а', 'б', 'в'], multi: true, maxChoices: 2 });
  const mid = (multi as any).id;
  const opts = v.pollView(mid)!.options.map(o => o.id);
  assert.strictEqual(v.castPollVote(mid, 'tg:2', 'Б', opts).ok, false);
  assert.strictEqual(v.castPollVote(mid, 'tg:2', 'Б', opts.slice(0, 2)).ok, true);
  assert.strictEqual(v.pollView(mid, { userKey: 'tg:2' })!.myVotes.length, 2);

  const xp = getProfile('tg:1').xp;
  v.castPollVote(id, 'tg:1', 'Аня', [b]);
  assert.strictEqual(getProfile('tg:1').xp, xp);
  const effect = v.closePoll(id)!;
  assert.match(effect.html, /не публикуется/);
  assert.strictEqual(effect.stopPoll, undefined);
  assert.strictEqual(v.pollView(id)!.hidden, false);
  assert.strictEqual(v.pollView(id)!.status, 'closed');
  assert.strictEqual((v.castPollVote(id, 'tg:3', 'В', [a]) as any).status, 409);
  assert.strictEqual(v.closePoll(id), null);
});

test('own option, suggestions and account age', () => {
  const made = v.createPoll({
    title: 'Свои', suggestions: true, blockOwn: true,
    options: [{ title: 'чужой', authorKey: '' }, { title: 'мой', authorKey: 'tg:10' }],
  });
  const id = (made as any).id;
  const [other, mine] = v.pollView(id)!.options;
  assert.strictEqual((v.castPollVote(id, 'tg:10', 'Я', [mine.id]) as any).status, 403);
  assert.strictEqual(v.castPollVote(id, 'tg:10', 'Я', [other.id]).ok, true);
  assert.strictEqual(v.castPollVote(id, 'tg:11', 'Ты', [mine.id]).ok, true);
  const sug = v.addPollOption(id, 'tg:11', 'Ты', 'ещё');
  assert.strictEqual(sug.ok, true);
  const added = v.pollView(id, { userKey: 'tg:11' })!.options.find(o => o.title === 'ещё')!;
  assert.strictEqual(added.authored, true);
  assert.strictEqual((v.castPollVote(id, 'tg:11', 'Ты', [added.id]) as any).status, 403);

  process.env.VOTE_MIN_ACCOUNT_AGE_HOURS = '24';
  const fresh = v.createPoll({ title: 'Возраст', options: ['да', 'нет'] });
  const fid = (fresh as any).id;
  const opt = v.pollView(fid)!.options[0].id;
  const young = v.castPollVote(fid, 'tg:50', 'новый', [opt]);
  assert.strictEqual(young.ok, false);
  assert.match((young as any).error, /старше 24/);
  db.prepare('UPDATE accounts SET first_seen = ? WHERE user_key = ?').run(Date.now() - 48 * 3600_000, 'tg:50');
  assert.strictEqual(v.castPollVote(fid, 'tg:50', 'новый', [opt]).ok, true);
  const oldDc = snow(Date.now() - 30 * 86400_000);
  const newDc = snow(Date.now() - 3600_000);
  assert.strictEqual(v.castPollVote(fid, `dc:${oldDc}`, 'старый', [opt], Date.now(), v.discordCreatedMs(oldDc)).ok, true);
  assert.strictEqual(v.castPollVote(fid, `dc:${newDc}`, 'новый', [opt], Date.now(), v.discordCreatedMs(newDc)).ok, false);
  process.env.VOTE_MIN_ACCOUNT_AGE_HOURS = '0';
});

test('timer closes a poll and a contest without posting', () => {
  const made = v.createPoll({ title: 'Таймер', options: ['а', 'б'], closesAt: Date.now() + 60_000 });
  const id = (made as any).id;
  db.prepare('UPDATE polls SET closes_at = ? WHERE id = ?').run(Date.now() - 1000, id);
  const notes = v.sweep();
  assert.strictEqual(notes.length, 1);
  assert.match(notes[0].html, /Таймер/);
  assert.strictEqual(v.pollView(id)!.status, 'closed');
  assert.strictEqual(v.sweep().length, 0);

  const c = v.createContest({ title: 'Гонка', jury: true, audience: true });
  const cid = (c as any).id;
  assert.strictEqual(v.advanceContest(cid, 'submit').ok, true);
  assert.strictEqual(v.submitEntry(cid, 'tg:70', 'Автор', 'Работа').ok, true);
  assert.strictEqual(v.submitEntry(cid, 'tg:71', 'Друг', 'Другая').ok, true);
  db.prepare('UPDATE contests SET submit_closes_at = ?, vote_closes_at = ? WHERE id = ?').run(Date.now() - 2000, Date.now() - 1000, cid);
  const jumped = v.sweep();
  assert.ok(jumped.some(n => /Гонка/.test(n.html) && /не публикуется/.test(n.html)));
  assert.strictEqual(v.contestView(cid)!.phase, 'results');
});

test('ideas: like after accept, not your own, XP via awardXp, close notifies', () => {
  db.exec('DELETE FROM ideas');
  const idea = f.addIdea('tg', 'tg:80', 'Автор', 'Кванти на марсе', Date.now());
  assert.strictEqual(idea.ok, true);
  const id = (idea as any).id;
  assert.strictEqual(getProfile('tg:80').xp >= 10, true);
  assert.strictEqual((v.voteIdea(id, 'tg:81', 'Зритель') as any).status, 409);
  f.decideIdea(id, true);
  assert.strictEqual((v.voteIdea(id, 'tg:80', 'Автор') as any).status, 403);
  const before = getProfile('tg:81').xp;
  const like = v.voteIdea(id, 'tg:81', 'Зритель');
  assert.strictEqual(like.ok, true);
  assert.strictEqual((like as any).votes, 1);
  assert.strictEqual(getProfile('tg:81').xp, before + 1);
  assert.ok(getProfile('tg:80').xp >= 12);
  assert.strictEqual(v.voteIdea(id, 'tg:81', 'Зритель').ok, true);
  assert.strictEqual((v.voteIdea(id, 'tg:81', 'Зритель') as any).votes, 1);
  const closed = v.closeIdeaVoting(id);
  assert.strictEqual(closed.ok, true);
  assert.match((closed as any).html, /не публикуется/);
  assert.strictEqual((v.voteIdea(id, 'tg:82', 'Ещё') as any).status, 409);
});

test('contest phases, jury vs audience, no vote for your work', () => {
  const c = v.createContest({ title: 'Битва', jury: true, audience: true });
  const id = (c as any).id;
  assert.strictEqual(v.contestView(id), null);
  assert.strictEqual(v.contestView(id, { reveal: true })!.phase, 'draft');
  assert.strictEqual((v.submitEntry(id, 'tg:90', 'А', 'Работа А') as any).status, 409);
  assert.strictEqual(v.advanceContest(id, 'vote').ok, false);
  assert.strictEqual(v.advanceContest(id, 'submit').ok, true);
  const a = v.submitEntry(id, 'tg:90', 'А', 'Работа А') as any;
  const b = v.submitEntry(id, 'tg:91', 'Б', 'Работа Б') as any;
  assert.strictEqual(v.setContestJury(id, 'dc:555', true).ok, true);
  assert.strictEqual(v.advanceContest(id, 'vote').ok, true);
  assert.strictEqual((v.castContestVote(id, 'tg:90', 'А', a.id) as any).status, 403);
  assert.strictEqual(v.castContestVote(id, 'tg:92', 'Зритель', b.id).ok, true);
  assert.strictEqual((v.castContestVote(id, 'dc:555', 'Жюри', a.id) as any).role, 'jury');
  const view = v.contestView(id, { reveal: true })!;
  assert.strictEqual(view.entries.find(e => e.id === b.id)!.votesAudience, 1);
  assert.strictEqual(view.entries.find(e => e.id === a.id)!.votesJury, 1);
  const done = v.advanceContest(id, 'results') as any;
  assert.match(done.effect.html, /Работа Б/);
  assert.match(done.effect.html, /Работа А/);
  assert.match(done.effect.html, /не публикуется/);
  assert.strictEqual(done.effect.stopPoll, undefined);
  assert.strictEqual((v.castContestVote(id, 'tg:93', 'Поздно', b.id) as any).status, 409);
  assert.strictEqual(v.advanceContest(id, 'submit').ok, false);
});

test('art-poll vote and a new poll both grant XP once, on different keys', () => {
  const opt = pollResults().options[0].id;
  const before = getProfile('tg:60').xp;
  assert.strictEqual(castVote('tg:60', opt, 'Голос'), true);
  const afterArt = getProfile('tg:60').xp;
  assert.strictEqual(afterArt, before + 5);
  castVote('tg:60', opt, 'Голос');
  assert.strictEqual(getProfile('tg:60').xp, afterArt);
  const made = v.createPoll({ title: 'Рядом', options: ['x', 'y'] });
  const id = (made as any).id;
  const choice = v.pollView(id)!.options[0].id;
  assert.strictEqual(v.castPollVote(id, 'tg:60', 'Голос', [choice]).ok, true);
  assert.strictEqual(getProfile('tg:60').xp, afterArt + 5);
  const keys = (db.prepare(`SELECT event_key FROM xp_log WHERE user_key = 'tg:60' AND reason = 'vote' ORDER BY id`).all() as any[]).map(r => r.event_key);
  assert.ok(keys.includes(`option:${opt}`));
  assert.ok(keys.includes(`poll:${id}`));
  assert.ok(!keys.includes(`poll:${id}:option:${choice}`));
});

test('Discord buttons and select share the ballot; /idea still works', async () => {
  const made = v.createPoll({ title: 'Дискорд', options: ['Раз', 'Два'] });
  const id = (made as any).id;
  const list: any = await dl.handleCommand({ name: 'polls', userId: '42', userName: 'u' }, { notifyIdea: () => {} });
  assert.ok(list.components[0].components.some((b: any) => b.custom_id === `p:open:${id}`));
  const open: any = dl.handleButton(`p:open:${id}`, '42', 'u');
  assert.ok(open.components[0].components[0].custom_id.startsWith(`p:opt:${id}:`));
  const opt = Number(open.components[0].components[0].custom_id.split(':')[3]);
  const upd: any = dl.handleButton(`p:opt:${id}:${opt}`, '42', 'u');
  assert.ok(upd.embeds[0].description.includes('1'));
  v.castPollVote(id, 'tg:42', 'Тг', [opt]);
  const again: any = dl.handleButton(`p:open:${id}`, '1', 'z');
  assert.match(again.embeds[0].footer.text, /2/);

  const wide = v.createPoll({ title: 'Мульти', options: ['а', 'б', 'в'], multi: true, maxChoices: 2 });
  const wid = (wide as any).id;
  const msg: any = dl.handleButton(`p:open:${wid}`, '42', 'u');
  assert.strictEqual(msg.components[0].components[0].type, 3);
  assert.strictEqual(msg.components[0].components[0].max_values, 2);
  const ids = v.pollView(wid)!.options.slice(0, 2).map(o => String(o.id));
  const sel: any = dl.handleSelect(`p:sel:${wid}`, ids, '42', 'u');
  assert.strictEqual(v.pollView(wid, { userKey: 'dc:42' })!.myVotes.length, 2);
  assert.ok(sel.embeds[0].description.includes('**а** — 1'));
  assert.strictEqual(dl.handleButton('nope', '1', 'u'), null);

  const bad: any = dl.handleSelect('i:sel', ['999999'], '42', 'u');
  assert.strictEqual(bad.ephemeral, true);
});

test('sendPoll sends hide_results_until_closes and members_only, then drops what the API rejects', async () => {
  const soon = v.createPoll({ title: 'Скоро', options: ['а', 'б'], hideResults: true, closesAt: Date.now() + 120_000 });
  const id = (soon as any).id;
  const calls: any[] = [];
  const ok = await v.sendPollWithFallback(async (_m, body) => { calls.push(body); return { ok: true, result: { message_id: 5, poll: { id: 'P1', options: [{ voter_count: 0 }, { voter_count: 0 }] } } }; }, -100, id);
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(calls[0].hide_results_until_closes, true);
  assert.strictEqual(calls[0].members_only, true);
  assert.ok(calls[0].close_date);
  assert.deepStrictEqual(calls[0].options, [{ text: 'а' }, { text: 'б' }]);
  assert.deepStrictEqual((ok as any).dropped, []);

  const later = v.createPoll({ title: 'Позже', options: ['а', 'б'], hideResults: true, closesAt: Date.now() + 2 * 3600_000 });
  const lid = (later as any).id;
  const calls2: any[] = [];
  const refused = await v.sendPollWithFallback(async (_m, body) => {
    calls2.push(JSON.parse(JSON.stringify(body)));
    return { ok: false, description: 'Bad Request: unsupported parameter hide_results_until_closes' };
  }, -100, lid);
  assert.strictEqual(refused.ok, false);
  assert.match((refused as any).error, /hide_results_until_closes/);
  assert.strictEqual(calls2.length, 1);
  assert.strictEqual(calls2[0].hide_results_until_closes, true);
  assert.strictEqual(v.pollView(lid)!.status, 'open');

  const plain = v.createPoll({ title: 'Без скрытия', options: ['а', 'б'], hideResults: false });
  const pid = (plain as any).id;
  const calls3: any[] = [];
  const dropped = await v.sendPollWithFallback(async (_m, body: any) => {
    calls3.push(JSON.parse(JSON.stringify(body)));
    if (body.members_only) return { ok: false, description: 'Bad Request: unsupported parameter members_only' };
    if (body.options?.[0] && typeof body.options[0] === 'object') return { ok: false, description: 'Bad Request: options must be a string' };
    return { ok: true, result: { message_id: 9, poll: { id: 'P2', options: [{ voter_count: 1 }, { voter_count: 2 }] } } };
  }, -100, pid);
  assert.strictEqual(dropped.ok, true);
  assert.deepStrictEqual((dropped as any).dropped, ['members_only', 'input_poll_option']);
  assert.deepStrictEqual(calls3.at(-1).options, ['а', 'б']);
  assert.strictEqual(calls3[0].hide_results_until_closes, undefined);
  const effect = v.applyTelegramPoll({ id: 'P2', is_closed: true, options: [{ voter_count: 3 }, { voter_count: 4 }] });
  assert.match(effect!.html, /Без скрытия/);
  assert.strictEqual(effect!.stopPoll, undefined);
  const view = v.pollView(pid, { reveal: true })!;
  assert.strictEqual(view.status, 'closed');
  assert.strictEqual(view.options[0].channelVotes, 3);
  assert.strictEqual(view.channelTotal, 7);

  const denied = await v.sendPollWithFallback(async () => ({ ok: false, description: 'Bad Request: chat not found' }), -100, id);
  assert.strictEqual(denied.ok, false);
  assert.match((denied as any).error, /chat not found/);
});

test('linked Telegram and Discord accounts cast a single ballot', () => {
  db.prepare('INSERT INTO account_links (dc_key, tg_key, ts) VALUES (?, ?, ?)').run('dc:9102', 'tg:9101', Date.now());
  const made = v.createPoll({ title: 'Связка', options: ['а', 'б'] });
  const id = (made as any).id;
  const opt = v.pollView(id)!.options[0].id;
  assert.strictEqual(v.castPollVote(id, 'tg:9101', 'Т', [opt]).ok, true);
  assert.strictEqual(v.castPollVote(id, 'dc:9102', 'Д', [opt]).ok, true);
  const rows = db.prepare('SELECT user_key FROM poll_ballots WHERE poll_id = ?').all(id) as any[];
  assert.deepStrictEqual(rows.map(r => r.user_key), ['tg:9101']);
  assert.strictEqual(v.pollView(id, { reveal: true })!.total, 1);
  assert.deepStrictEqual(v.pollView(id, { userKey: 'dc:9102' })!.myVotes, [opt]);

  const idea = f.addIdea('tg', 'tg:9200', 'Автор', 'Идея для связки', Date.now()) as any;
  f.decideIdea(idea.id, true);
  assert.strictEqual((v.voteIdea(idea.id, 'tg:9101', 'Т') as any).votes, 1);
  const again = v.voteIdea(idea.id, 'dc:9102', 'Д') as any;
  assert.strictEqual(again.on, true);
  assert.strictEqual(again.votes, 1);
  const received = db.prepare(`SELECT event_key FROM xp_log WHERE reason = 'like_received' AND event_key LIKE ?`).all(`like:idea:${idea.id}:%`) as any[];
  assert.deepStrictEqual(received.map(r => r.event_key), [`like:idea:${idea.id}:tg:9101`]);

  const c = v.createContest({ title: 'Связка конкурс', audience: true, jury: false });
  const cid = (c as any).id;
  v.advanceContest(cid, 'submit');
  const entry = v.submitEntry(cid, 'tg:9200', 'Автор', 'Работа') as any;
  v.advanceContest(cid, 'vote');
  v.castContestVote(cid, 'tg:9101', 'Т', entry.id);
  v.castContestVote(cid, 'dc:9102', 'Д', entry.id);
  const ballots = db.prepare('SELECT user_key FROM contest_votes WHERE contest_id = ?').all(cid) as any[];
  assert.deepStrictEqual(ballots.map(r => r.user_key), ['tg:9101']);
});

test('owner result HTML escapes titles, ideas and entries', () => {
  const nasty = '<b>&';
  const made = v.createPoll({ title: nasty, options: [nasty, 'нормальный'] });
  const closed = v.closePoll((made as any).id)!;
  assert.ok(closed.html.includes('&lt;b&gt;&amp;'));
  assert.ok(!closed.html.includes('<b>&'));
  const idea = f.addIdea('tg', 'tg:9300', 'А', 'Идея <b>& длинная', Date.now()) as any;
  f.decideIdea(idea.id, true);
  const ideaHtml = v.closeIdeaVoting(idea.id) as any;
  assert.ok(ideaHtml.html.includes('&lt;b&gt;&amp;'));
  assert.ok(!ideaHtml.html.includes('<b>&'));
  const c = v.createContest({ title: nasty, audience: true });
  const cid = (c as any).id;
  v.advanceContest(cid, 'submit');
  const entry = v.submitEntry(cid, 'tg:9301', 'Б', nasty + ' работа') as any;
  const fin = v.advanceContest(cid, 'vote') as any;
  v.castContestVote(cid, 'tg:9302', 'З', entry.id);
  const done = v.advanceContest(cid, 'results') as any;
  assert.strictEqual(fin.effect, null);
  assert.ok(done.effect.html.includes('&lt;b&gt;&amp;'));
  assert.ok(!done.effect.html.includes('<b>&'));
});

test('suggestions are limited per person and contest votes stay hidden until results', () => {
  const made = v.createPoll({ title: 'Предложения', options: ['один', 'два'], suggestions: true });
  const id = (made as any).id;
  assert.strictEqual(v.addPollOption(id, 'tg:77', 'Я', 'ок').ok, false);
  assert.strictEqual(v.addPollOption(id, 'tg:77', 'Я', 'Лес').ok, true);
  assert.strictEqual(v.addPollOption(id, 'tg:77', 'Я', 'Море').ok, true);
  assert.strictEqual((v.addPollOption(id, 'tg:77', 'Я', 'Горы') as any).status, 429);

  const c = v.createContest({ title: 'Тихий счёт', audience: true });
  const cid = (c as any).id;
  v.advanceContest(cid, 'submit');
  const a = v.submitEntry(cid, 'tg:78', 'А', 'Работа А') as any;
  v.submitEntry(cid, 'tg:79', 'Б', 'Работа Б');
  v.advanceContest(cid, 'vote');
  v.castContestVote(cid, 'tg:80', 'З', a.id);
  const hidden = v.contestView(cid)!;
  assert.strictEqual(hidden.entries[0].votesAudience, null);
  const quiet: any = dl.handleButton(`c:open:${cid}`, '80', 'z');
  assert.ok(!quiet.embeds[0].description.includes('— 1'));
  const open = v.createContest({ title: 'Открытый счёт', audience: true, hideResults: false });
  const oid = (open as any).id;
  v.advanceContest(oid, 'submit');
  const e = v.submitEntry(oid, 'tg:81', 'А', 'Работа') as any;
  v.advanceContest(oid, 'vote');
  v.castContestVote(oid, 'tg:82', 'З', e.id);
  assert.strictEqual(v.contestView(oid)!.entries[0].votesAudience, 1);
  const shown: any = dl.handleButton(`c:open:${oid}`, '82', 'z');
  assert.match(shown.embeds[0].description, /— 1/);
  v.advanceContest(cid, 'results');
  assert.strictEqual(v.contestView(cid)!.entries.find((x: any) => x.id === a.id)!.votesAudience, 1);
});

test('linked Discord votes fold into the Telegram tally, and the migration is idempotent', () => {
  const optA = addOption('Слияние А');
  const optB = addOption('Слияние Б');
  assert.strictEqual(castVote('dc:9401', optA, 'Disc'), true);
  assert.strictEqual(castVote('tg:94', optB, 'Tg'), true);
  db.prepare(`UPDATE votes SET created_at = '2000-01-01 00:00:00' WHERE user_key = 'tg:94'`).run();
  const linked = linkDiscord('dc:9401', createLinkCode('tg:94'), Date.now());
  assert.strictEqual(linked.ok, true);
  const rows = db.prepare(`SELECT user_key, option_id FROM votes WHERE user_key IN ('dc:9401', 'tg:94')`).all() as { user_key: string; option_id: number }[];
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].user_key, 'tg:94');
  assert.strictEqual(Number(rows[0].option_id), optA);
  assert.strictEqual(castVote('dc:9401', optB, 'Disc2'), true);
  const again = db.prepare(`SELECT user_key FROM votes WHERE user_key IN ('dc:9401', 'tg:94')`).all() as { user_key: string }[];
  assert.deepStrictEqual(again.map(r => r.user_key), ['tg:94']);

  const made = v.createPoll({ title: 'До связи', options: ['один', 'два'] });
  const pollId = (made as any).id;
  const opts = v.pollView(pollId)!.options;
  assert.strictEqual(v.castPollVote(pollId, 'dc:9502', 'D', [opts[0].id]).ok, true);
  const onlyDc = linkDiscord('dc:9502', createLinkCode('tg:952'), Date.now());
  assert.strictEqual(onlyDc.ok, true);
  const moved = db.prepare('SELECT user_key FROM poll_ballots WHERE poll_id = ?').all(pollId) as { user_key: string }[];
  assert.deepStrictEqual(moved.map(r => r.user_key), ['tg:952']);

  assert.strictEqual(castVote('dc:9402', optA, 'Old'), true);
  db.prepare(`INSERT INTO account_links (dc_key, tg_key, ts) VALUES ('dc:9402', 'tg:9402', 1)`).run();
  assert.ok(migrateLinkedDiscordVotes() >= 1);
  assert.strictEqual(db.prepare(`SELECT user_key FROM votes WHERE user_key = 'dc:9402'`).get(), undefined);
  assert.strictEqual(Number((db.prepare(`SELECT option_id FROM votes WHERE user_key = 'tg:9402'`).get() as any).option_id), optA);
  assert.strictEqual(migrateLinkedDiscordVotes(), 0);

  const before = pollResults().options.find(o => o.id === optB)!.votes;
  assert.strictEqual(castVote('dc:9600', optB, 'Solo'), true);
  assert.strictEqual(pollResults().options.find(o => o.id === optB)!.votes, before + 1);
  assert.strictEqual((db.prepare(`SELECT user_key FROM votes WHERE user_key = 'dc:9600'`).get() as any).user_key, 'dc:9600');
});

test('Discord poll text escapes markdown', async () => {
  const made = v.createPoll({ title: 'a * b', options: ['x * y', 'второй'] });
  const id = (made as any).id;
  const msg: any = dl.handleButton(`p:open:${id}`, '42', 'u');
  assert.ok(msg.embeds[0].title.includes('a \\* b'));
  assert.ok(msg.embeds[0].description.includes('x \\* y'));
});

import { after, test } from 'node:test';
import assert from 'node:assert';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

process.env.DATA_DIR = '/tmp/quanty-test-profile-' + process.pid;
process.env.TELEGRAM_BOT_TOKEN = '123:TEST';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.ADMIN_TOKEN = 'admin-token-test';
process.env.RATE_LIMIT_HTTP_BURST_MAX = '500';
process.env.RATE_LIMIT_IP_PER_MIN = '5000';
process.env.RATE_LIMIT_USER_PER_MIN = '5000';
process.env.RATE_LIMIT_BURST_MAX = '500';
process.env.PUBLIC_URL = '';

const { server } = await import('../src/server.ts');
const c = await import('../src/community.ts');
const { db } = await import('../src/db.ts');
const { GALLERY_PAGE_SIZE } = await import('../src/gallery.ts');

await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
const port = (server.address() as { port: number }).port;
const base = `http://127.0.0.1:${port}`;
after(() => new Promise<void>(resolve => {
  server.closeAllConnections?.();
  server.close(() => resolve());
}));

const DAY = 86_400_000;
const TZ = 5 * 3_600_000;
/** Noon of a fixed Yekaterinburg day index. */
const noon = (day: number) => day * DAY - TZ + 12 * 3_600_000;
const unlocks = (key: string, code: string) =>
  Number((db.prepare('SELECT COUNT(*) c FROM achievements WHERE user_key = ? AND code = ?').get(key, code) as { c: number }).c);
const codes = (key: string) => new Set(c.getProfile(key).achievements.filter(a => a.unlocked).map(a => a.code));

function sign(id: number, name = 'Ann', photo?: string) {
  const user: Record<string, unknown> = { id, first_name: name };
  if (photo) user.photo_url = photo;
  const fields = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify(user) };
  const dc = Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update('123:TEST').digest();
  const hash = createHmac('sha256', secret).update(dc).digest('hex');
  return new URLSearchParams({ ...fields, hash }).toString();
}
async function api(path: string, initData?: string, method = 'GET') {
  const headers: Record<string, string> = {};
  if (initData) headers['x-telegram-init-data'] = initData;
  const res = await fetch(base + path, { method, headers });
  const text = await res.text();
  let body: any = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
  return { status: res.status, body };
}
function addArt(sha: string, opts: { file?: string; author?: string; hidden?: number; title?: string; at?: number } = {}) {
  return Number(db.prepare(`INSERT INTO gallery_arts (file_id, sha, created_at, author_key, title, hidden)
    VALUES (?, ?, ?, ?, ?, ?)`).run(opts.file ?? 'file-' + sha, sha, opts.at ?? Date.now(), opts.author ?? '', opts.title ?? sha, opts.hidden ?? 0).lastInsertRowid);
}
function addLike(artId: number, userId: number, at: number) {
  db.prepare('INSERT INTO gallery_likes (art_id, user_id, created_at) VALUES (?, ?, ?)').run(artId, userId, at);
}

test('achievements unlock once from existing rows', () => {
  const art = addArt('like-one');
  addLike(art, 501, noon(20000));
  const first = c.checkAchievements('tg:501', 1, noon(20000));
  assert.ok(first.some(a => a.code === 'first_like'));
  assert.ok(!first.some(a => a.code === 'likes_given_10'));
  assert.deepStrictEqual(c.checkAchievements('tg:501', 1, noon(20000)).filter(a => a.code === 'first_like'), []);
  assert.strictEqual(unlocks('tg:501', 'first_like'), 1);
  assert.ok(codes('tg:501').has('first_like'));

  for (let i = 0; i < 10; i++) addLike(addArt('likes10-' + i), 502, noon(20010) + i);
  const many = c.checkAchievements('tg:502', 1, noon(20010));
  assert.ok(many.some(a => a.code === 'likes_given_10'));
  assert.ok(!many.some(a => a.code === 'likes_given_50'));
  assert.strictEqual(c.checkAchievements('tg:502', 1, noon(20010)).length, 0);
  assert.strictEqual(unlocks('tg:502', 'likes_given_10'), 1);

  db.prepare('INSERT INTO vote_log (ts, user_key, option_id) VALUES (?, ?, ?)').run(noon(20020), 'tg:503', 1);
  assert.ok(c.checkAchievements('tg:503', 1, noon(20020)).some(a => a.code === 'first_vote'));
  assert.strictEqual(c.getProfile('tg:503').xp, 0);
  for (let i = 1; i <= 10; i++) db.prepare('INSERT INTO vote_log (ts, user_key, option_id) VALUES (?, ?, ?)').run(noon(20021), 'tg:504', i);
  assert.ok(c.checkAchievements('tg:504', 1, noon(20021)).some(a => a.code === 'votes_10'));

  db.prepare(`INSERT INTO ideas (source, user_key, user_name, text, created_at) VALUES ('tg', 'tg:505', 'A', 'Кванти на луне сегодня', ?)`).run(noon(20030));
  assert.ok(c.checkAchievements('tg:505', 1, noon(20030)).some(a => a.code === 'first_idea'));
  assert.ok(!codes('tg:505').has('idea_accepted'));

  addArt('pub-506', { author: 'tg:506', title: 'Poster' });
  assert.ok(c.checkAchievements('tg:506', 1, noon(20040)).some(a => a.code === 'published'));
  addArt('hid-507', { author: 'tg:507', hidden: 1 });
  assert.ok(!c.checkAchievements('tg:507', 1, noon(20040)).some(a => a.code === 'published'));

  for (let i = 0; i < 3; i++) {
    db.prepare('INSERT INTO xp_log (user_key, reason, amount, event_key, ts) VALUES (?, ?, ?, ?, ?)')
      .run('tg:508', 'vote', 1, 'streak-' + i, noon(20100 + i));
  }
  const streakNow = noon(20102);
  const streak = c.activityStreak('tg:508', streakNow);
  assert.strictEqual(streak.current, 3);
  assert.strictEqual(streak.best, 3);
  assert.ok(c.checkAchievements('tg:508', 1, streakNow).some(a => a.code === 'streak_3'));
  assert.ok(!codes('tg:508').has('streak_7'));
  assert.strictEqual(unlocks('tg:508', 'streak_3'), 1);
  // A later day does not revoke the unlock and does not insert it again.
  assert.strictEqual(c.activityStreak('tg:508', streakNow + 40 * DAY).current, 0);
  assert.deepStrictEqual(c.checkAchievements('tg:508', 1, streakNow + 40 * DAY).filter(a => a.code === 'streak_3'), []);
  assert.strictEqual(unlocks('tg:508', 'streak_3'), 1);
});

test('profile and like history require verified initData', async () => {
  assert.strictEqual((await api('/api/profile')).status, 401);
  assert.strictEqual((await api('/api/profile/likes')).status, 401);
  const good = sign(900, 'Ann');
  const tampered = good.replace('900', '901');
  assert.strictEqual((await api('/api/profile', tampered)).status, 401);
  assert.strictEqual((await api('/api/profile/likes', tampered)).status, 401);
  assert.strictEqual((await api('/api/profile/likes', good, 'POST')).status, 405);

  const art = addArt('api-like', { title: 'Liked', at: noon(20200) });
  addLike(art, 900, noon(20200));
  const prof = await api('/api/profile', good);
  assert.strictEqual(prof.status, 200);
  assert.strictEqual(prof.body.name, 'Ann');
  assert.strictEqual(prof.body.photoUrl, null);
  assert.strictEqual(prof.body.level, 1);
  assert.strictEqual(typeof prof.body.xp, 'number');
  assert.strictEqual(typeof prof.body.pct, 'number');
  assert.strictEqual(typeof prof.body.levelFrom, 'number');
  assert.strictEqual(typeof prof.body.levelTo, 'number');
  assert.ok(prof.body.streak && typeof prof.body.streak.current === 'number' && typeof prof.body.streak.best === 'number');
  assert.ok(prof.body.achievements.some((a: any) => a.code === 'first_like' && a.unlocked));
  assert.ok(prof.body.rules && prof.body.rules.vote);
  const again = await api('/api/profile', good);
  assert.ok(again.body.achievements.some((a: any) => a.code === 'first_like' && a.unlocked));
  assert.strictEqual(unlocks('tg:900', 'first_like'), 1);

  const withPhoto = await api('/api/profile', sign(910, 'Photo', 'https://t.me/i/userpic/320/me.jpg'));
  assert.strictEqual(withPhoto.status, 200);
  assert.strictEqual(withPhoto.body.photoUrl, 'https://t.me/i/userpic/320/me.jpg');
  const badPhoto = await api('/api/profile', sign(911, 'Nope', 'http://evil.test/a.jpg'));
  assert.strictEqual(badPhoto.body.photoUrl, null);

  const baseAt = noon(20300);
  const ids: number[] = [];
  for (let i = 0; i < GALLERY_PAGE_SIZE + 1; i++) {
    const id = addArt('page-' + i, { title: 'P' + i, at: baseAt + i });
    addLike(id, 920, baseAt + i);
    ids.push(id);
  }
  addLike(addArt('hidden-like', { hidden: 1 }), 920, baseAt + 100);
  addLike(ids[0], 921, baseAt + 200);
  const init = sign(920, 'Fan');
  const page1 = await api('/api/profile/likes?page=1', init);
  assert.strictEqual(page1.status, 200);
  assert.strictEqual(page1.body.page, 1);
  assert.strictEqual(page1.body.pageSize, GALLERY_PAGE_SIZE);
  assert.strictEqual(page1.body.total, GALLERY_PAGE_SIZE + 1);
  assert.strictEqual(page1.body.hasMore, true);
  assert.strictEqual(page1.body.arts.length, GALLERY_PAGE_SIZE);
  assert.strictEqual(page1.body.arts[0].id, ids[ids.length - 1]);
  assert.strictEqual(page1.body.arts[0].liked, true);
  assert.match(page1.body.arts[0].thumb, /\/thumb\?v=\d+$/);
  assert.ok(!page1.body.arts.some((a: any) => a.title === 'hidden-like'));
  const page2 = await api('/api/profile/likes?page=2', init);
  assert.strictEqual(page2.body.arts.length, 1);
  assert.strictEqual(page2.body.arts[0].id, ids[0]);
  assert.strictEqual(page2.body.hasMore, false);
  const other = await api('/api/profile/likes', sign(921, 'Other'));
  assert.strictEqual(other.body.total, 1);
  assert.strictEqual(other.body.arts[0].id, ids[0]);
  const empty = await api('/api/profile/likes', sign(922, 'Empty'));
  assert.strictEqual(empty.body.total, 0);
  assert.deepStrictEqual(empty.body.arts, []);
  assert.strictEqual((await api('/api/profile/likes?page=0', init)).status, 400);
  assert.strictEqual((await api('/api/profile/likes?page=nope', init)).status, 400);
  assert.strictEqual((await api('/api/profile/likes?page=100001', init)).status, 400);
});

test('profile tab is in the Mini App nav and keeps the level-up sound hook', () => {
  const html = readFileSync(new URL('../public/app.html', import.meta.url), 'utf8');
  assert.match(html, /id="tab-profile"/);
  assert.match(html, /data-tab="profile"><i data-px="crown"><\/i><span data-i18n="nav.profile">/);
  const btn = html.match(/<button data-tab="profile"[^>]*>/)?.[0] || '';
  assert.ok(btn && !btn.includes('owner'));
  assert.match(html, /QSound\.noteLevel\(p\.level\)/);
  assert.match(html, /\/api\/profile\/likes\?page=/);
});

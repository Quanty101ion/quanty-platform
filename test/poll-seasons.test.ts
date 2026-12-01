import { test } from 'node:test';
import assert from 'node:assert';

process.env.DATA_DIR = '/tmp/quanty-test-poll-seasons-' + process.pid;
process.env.MONITOR_ALERTS = '0';
const ps = await import('../src/poll-seasons.ts');
const wp = await import('../src/weekly-poll.ts');

// Monday 00:00 Asia/Yekaterinburg = Sunday 19:00 UTC
const slot = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) - 5 * 3_600_000;
const idea = (id: number, text: string) => ({ id, text, userName: '', source: 'tg', status: 'new', createdAt: 0, discordLikes: 0, votes: 0, score: 0 });

test('Easter dates (Western + Orthodox)', () => {
  const d = (n: number) => new Date(n).toISOString().slice(0, 10);
  assert.strictEqual(d(ps.westernEaster(2026)), '2026-04-05');
  assert.strictEqual(d(ps.orthodoxEaster(2026)), '2026-04-12');
  assert.strictEqual(d(ps.westernEaster(2027)), '2027-03-28');
  assert.strictEqual(d(ps.orthodoxEaster(2027)), '2027-05-02');
  assert.strictEqual(d(ps.orthodoxEaster(2025)), '2025-04-20');
});

test('seasons: Dec 1 – Jan 15 New Year only; then winter/spring/summer/autumn', () => {
  const p = ps.seasonPlan(slot(2026, 11, 30));
  assert.strictEqual(p.season, 'newyear');
  assert.strictEqual(p.exclusive, true);
  assert.deepStrictEqual(p.groups.map(g => g.key), ['newyear']);
  assert.deepStrictEqual(p.week, { from: '2026-11-30', to: '2026-12-06' });
  assert.match(p.question, /новогодние/);
  assert.strictEqual(ps.seasonPlan(slot(2027, 1, 11)).season, 'newyear'); // mid-week Jan 14
  assert.strictEqual(ps.seasonPlan(slot(2027, 1, 18)).season, 'winter');
  assert.strictEqual(ps.seasonPlan(slot(2026, 11, 23)).season, 'autumn');
  assert.strictEqual(ps.seasonPlan(slot(2027, 3, 8)).season, 'spring');
  assert.strictEqual(ps.seasonPlan(slot(2027, 6, 14)).season, 'summer');
  assert.strictEqual(ps.seasonPlan(slot(2027, 9, 13)).season, 'autumn');
});

test('holidays: Valentine (peak week), Halloween (October, peak on Oct 31), Easter, none mid-summer', () => {
  const v = ps.seasonPlan(slot(2027, 2, 8)); // Feb 8–14
  assert.deepStrictEqual(v.groups.map(g => [g.key, g.max]), [['valentine', 6], ['winter', 10]]);
  const h1 = ps.seasonPlan(slot(2027, 10, 4));
  assert.deepStrictEqual(h1.groups.map(g => [g.key, g.max]), [['halloween', 5], ['autumn', 10]]);
  const h2 = ps.seasonPlan(slot(2027, 10, 25)); // Oct 25–31
  assert.strictEqual(h2.groups[0].max, 7);
  assert.match(h2.question, /хэллоуин/i);
  assert.ok(!ps.seasonPlan(slot(2027, 11, 8)).holidays.length);
  assert.ok(ps.seasonPlan(slot(2027, 3, 22)).holidays.includes('Пасха')); // Western Easter Mar 28 2027
  assert.ok(ps.seasonPlan(slot(2027, 4, 26)).holidays.includes('Пасха')); // Orthodox May 2 2027
  assert.deepStrictEqual(ps.seasonPlan(slot(2027, 7, 19)).holidays, []);
});

test('all pools are bilingual and fit a Telegram poll option', () => {
  for (const list of [ps.NEWYEAR_THEMES, ps.WINTER_THEMES, ps.SPRING_THEMES, ps.SUMMER_THEMES, ps.AUTUMN_THEMES, ...ps.HOLIDAYS.map(h => h.themes)]) {
    for (const t of list) assert.ok(t.length <= 100 && / \/ /.test(t), t);
    assert.strictEqual(new Set(list.map(wp.normTheme)).size, list.length, 'duplicates in ' + list[0]);
  }
});

test('planNextOptions with a season: New Year poll is 10 festive themes, off-season ideas wait, festive ideas go in', () => {
  const season = ps.seasonPlan(slot(2026, 11, 30));
  const history = [...wp.BOOTSTRAP.options.map(o => wp.normTheme(o.label))];
  const r = wp.planNextOptions({ ideas: [idea(1, 'Кванти на пляже'), idea(2, 'Кванти в костюме Санты'), idea(3, 'Летний фестиваль')], history, usedIdeas: [], season, weekKey: '2026-11-30', maxIdeas: 4 });
  assert.strictEqual(r.options.length, 10);
  assert.deepStrictEqual(r.options.filter(o => o.ideaId).map(o => o.ideaId), [2]);
  const ny = new Set(ps.NEWYEAR_THEMES.map(wp.normTheme));
  for (const o of r.options) if (!o.ideaId) assert.ok(ny.has(wp.normTheme(o.label)), o.label);
  // deterministic
  assert.deepStrictEqual(r, wp.planNextOptions({ ideas: [idea(1, 'Кванти на пляже'), idea(2, 'Кванти в костюме Санты'), idea(3, 'Летний фестиваль')], history, usedIdeas: [], season, weekKey: '2026-11-30', maxIdeas: 4 }));
  // the next weeks do not repeat until the pool runs out, and still give 10
  const h2 = [...history, ...r.options.map(o => wp.normTheme(o.label))];
  const r2 = wp.planNextOptions({ ideas: [], history: h2, usedIdeas: [], season, weekKey: '2026-12-07', maxIdeas: 4 });
  for (const o of r2.options) assert.ok(!h2.includes(wp.normTheme(o.label)), o.label);
  const all = [...h2, ...ps.NEWYEAR_THEMES.map(wp.normTheme)];
  const r3 = wp.planNextOptions({ ideas: [], history: all, usedIdeas: [], season, weekKey: '2026-12-14', maxIdeas: 4 });
  assert.strictEqual(r3.options.length, 10);
  assert.strictEqual(r3.poolReset, true);
});

test('planNextOptions with Halloween week: holiday themes first (≤ max), rest autumn', () => {
  const season = ps.seasonPlan(slot(2027, 10, 25));
  const r = wp.planNextOptions({ ideas: [], history: [], usedIdeas: [], season, weekKey: '2027-10-25', maxIdeas: 0 });
  const hw = new Set(ps.HOLIDAYS.find(h => h.key === 'halloween')!.themes.map(wp.normTheme));
  assert.strictEqual(r.options.length, 10);
  assert.strictEqual(r.options.filter(o => hw.has(wp.normTheme(o.label))).length, 7);
});

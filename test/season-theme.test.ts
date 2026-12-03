import { after, test } from 'node:test';
import assert from 'node:assert';

process.env.DATA_DIR = '/tmp/quanty-test-season-' + process.pid;
process.env.ADMIN_TOKEN = 'admin-token-test';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.RATE_LIMIT_HTTP_BURST_MAX = '500';
process.env.RATE_LIMIT_IP_PER_MIN = '5000';
delete process.env.SEASON_THEME;

const s = await import('../src/season-theme.ts');
const persona = await import('../src/persona.ts');
const { server } = await import('../src/server.ts');
await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => new Promise<void>(r => { server.closeAllConnections?.(); server.close(() => r()); }));

// Ekb = UTC+5: noon Ekb on a given date is 07:00 UTC
const ekb = (y: number, mo: number, d: number, h = 12) => Date.UTC(y, mo - 1, d, h - 5, 0, 0);

test('calendar by Yekaterinburg dates: holidays win, boundaries are inclusive', () => {
  const cases: [number, number, number, string][] = [
    [2026, 12, 1, 'newyear'], [2027, 1, 15, 'newyear'], [2027, 1, 16, 'winter'], [2027, 2, 7, 'winter'], [2027, 2, 8, 'valentine'],
    [2027, 2, 15, 'valentine'], [2027, 2, 16, 'winter'], [2027, 3, 1, 'spring'], [2027, 5, 31, 'spring'], [2027, 6, 1, 'summer'],
    [2027, 8, 31, 'summer'], [2027, 9, 1, 'autumn'], [2027, 10, 23, 'autumn'], [2027, 10, 24, 'halloween'], [2027, 11, 2, 'halloween'],
    [2027, 11, 3, 'autumn'], [2027, 11, 30, 'autumn'], [2027, 12, 31, 'newyear'],
  ];
  for (const [y, m, d, want] of cases) assert.strictEqual(s.themeByCalendar(ekb(y, m, d)), want, `${y}-${m}-${d}`);
  // 23:30 UTC on 31 Jan is 04:30 on 1 Feb in Ekb → still winter; 20:00 UTC on 7 Feb is 01:00 on 8 Feb → valentine
  assert.strictEqual(s.themeByCalendar(Date.UTC(2027, 1, 7, 20, 0)), 'valentine');
  assert.strictEqual(s.themeByCalendar(Date.UTC(2027, 1, 7, 18, 0)), 'winter');
});

test('nextCalendarChange finds the next different theme at an Ekb midnight', () => {
  const n = s.nextCalendarChange(ekb(2027, 2, 10))!;
  assert.strictEqual(n.theme, 'winter');
  assert.strictEqual(n.at, ekb(2027, 2, 16, 0));
  assert.strictEqual(s.nextCalendarChange(ekb(2027, 7, 4))!.theme, 'autumn');
});

test('default is off: nothing is themed until the owner or SEASON_THEME turns it on', () => {
  assert.strictEqual(s.getMode({}), 'off');
  assert.strictEqual(s.effectiveTheme(ekb(2026, 12, 3), {}), null);
  assert.deepStrictEqual(s.publicSeason(ekb(2026, 12, 3), {}), { theme: null, name: null });
  assert.strictEqual(s.getMode({ SEASON_THEME: 'auto' }), 'auto');
  assert.strictEqual(s.getMode({ SEASON_THEME: '1' }), 'auto');
  assert.strictEqual(s.getMode({ SEASON_THEME: 'halloween' }), 'halloween');
  assert.strictEqual(s.getMode({ SEASON_THEME: 'garbage' }), 'off');
  // bot lines stay exactly the old Russian ones while off
  persona._setPersonaRng(() => 0);
  assert.ok(!/EN|🇬🇧/.test(persona.seasonNote(ekb(2026, 12, 3))));
});

test('mode: stored override beats env, manual theme beats the calendar, bad values refused', () => {
  assert.deepStrictEqual(s.setMode('nope'), { ok: false, error: `mode: ${s.MODES.join(', ')}` });
  assert.strictEqual(s.setMode('auto').ok, true);
  const dec = ekb(2026, 12, 3);
  assert.strictEqual(s.effectiveTheme(dec, { SEASON_THEME: 'off' }), 'newyear'); // stored mode wins over env
  assert.strictEqual(s.setMode('halloween').ok, true);
  assert.strictEqual(s.effectiveTheme(dec), 'halloween');
  const a = s.adminSeason(dec);
  assert.strictEqual(a.mode, 'halloween'); assert.strictEqual(a.calendar, 'newyear'); assert.strictEqual(a.effective, 'halloween');
  assert.ok(a.next && a.next.theme === 'winter');
});

test('themed bot line is Russian then English, and covers every theme', () => {
  s.setMode('auto');
  persona._setPersonaRng(() => 0);
  const line = persona.seasonNote(ekb(2027, 10, 30));
  assert.match(line, /🎃/); assert.match(line, /\n🇬🇧 Halloween/);
  for (const k of s.THEME_KEYS) {
    s.setMode(k);
    const l = s.themedNote(ekb(2027, 5, 5), a => a[0])!;
    assert.ok(l.includes('\n🇬🇧 '), k);
    assert.ok(s.THEME_NAMES[k].ru && s.THEME_NAMES[k].en);
  }
});

test('HTTP: GET /api/season is public; POST /api/admin/season needs the owner or ADMIN_TOKEN', async () => {
  s.setMode('off');
  const off = await fetch(base + '/api/season');
  assert.strictEqual(off.status, 200);
  assert.deepStrictEqual(await off.json(), { theme: null, name: null });
  assert.strictEqual((await fetch(base + '/api/admin/season')).status, 403);
  const bad = await fetch(base + '/api/admin/season', { method: 'POST', headers: { authorization: 'Bearer wrong', 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'winter' }) });
  assert.strictEqual(bad.status, 403);
  const H = { authorization: 'Bearer admin-token-test', 'content-type': 'application/json' };
  assert.strictEqual((await fetch(base + '/api/admin/season', { method: 'POST', headers: H, body: JSON.stringify({ mode: 'sparkles' }) })).status, 400);
  const ok = await fetch(base + '/api/admin/season', { method: 'POST', headers: H, body: JSON.stringify({ mode: 'valentine' }) });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(((await ok.json()) as any).effective, 'valentine');
  const pub: any = await (await fetch(base + '/api/season')).json();
  assert.strictEqual(pub.theme, 'valentine');
  assert.deepStrictEqual(pub.name, { ru: 'День святого Валентина', en: "Valentine's Day" });
  assert.deepStrictEqual(Object.keys(pub).sort(), ['name', 'theme']); // nothing else is public
});

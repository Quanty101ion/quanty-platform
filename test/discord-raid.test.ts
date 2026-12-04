import { test } from 'node:test';
import assert from 'node:assert';

process.env.DATA_DIR = '/tmp/quanty-test-dcraid-' + process.pid;
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.DISCORD_BOT_TOKEN = '';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.GENERAL_CHAT_ID = '-1001';
process.env.ADMIN_CHAT_ID = '-1009';
process.env.TELEGRAM_BOT_ID = '777';
process.env.CHAT_CAPTCHA = '0';
process.env.ANTI_RAID = '1';
process.env.RAID_JOINS = '3';
process.env.RAID_WINDOW_MIN = '5';
process.env.RAID_MINUTES = '30';

const f = await import('../src/discord-filter.ts');
const r = await import('../src/antiraid.ts');
const x = await import('../src/community-extras.ts');
const m = await import('../src/community-more.ts');
const b = await import('../src/badwords.ts');
const ml = await import('../src/modlog.ts');
const { db } = await import('../src/db.ts');
const { h } = await import('../src/format.ts');

const GEN = -1001, ADM = -1009, NOW = 1_700_000_000_000;
let calls: { method: string; body: any }[] = [];
const fake = async (method: string, body?: any) => { calls.push({ method, body: body || {} }); return { ok: true, result: { message_id: 500 + calls.length, status: 'member' } }; };
x._setExtrasApi(fake); m._setMoreApi(fake); b._setBadwordsApi(fake);
const used = (k: string) => calls.filter(c => c.method === k);

test('discord verdict: strict roots win, stop words second, clean text is null', () => {
  db.exec('DELETE FROM stopwords; DELETE FROM dc_strikes');
  m.stopCommand('add казино');
  assert.deepStrictEqual(f.dcVerdict('ну Пиздец'), { kind: 'bad', word: 'Пиздец' });
  assert.deepStrictEqual(f.dcVerdict('зайди в казино'), { kind: 'stop', word: 'казино' });
  assert.strictEqual(f.dcVerdict('привет, классный арт'), null);
  assert.strictEqual(f.dcVerdict(''), null);
});

test('discord plan: strict = timeout capped at 28 days, stop = warn then mute1 then mute2; notices show reason and word', () => {
  ml.setModSetting('ban_days', 60);
  const bad = f.dcPlan({ kind: 'bad', word: 'x*y' }, 1, '<@1>');
  assert.strictEqual(bad.timeoutMs, f.DC_MAX_TIMEOUT_MS);
  assert.match(bad.notice, /Причина: мат или 18\+ · Слово: «x\\\*y»/);
  assert.match(bad.notice, /Reason: profanity or 18\+ language · Word:/);
  ml.setModSetting('ban_days', 'default');
  const s1 = f.dcPlan({ kind: 'stop', word: 'казино' }, 1, '<@1>');
  assert.strictEqual(s1.action, 'warn'); assert.strictEqual(s1.timeoutMs, 0);
  assert.strictEqual(f.dcPlan({ kind: 'stop', word: 'казино' }, 2, '<@1>').timeoutMs, 10 * 60_000);
  assert.strictEqual(f.dcPlan({ kind: 'stop', word: 'казино' }, 3, '<@1>').timeoutMs, 60 * 60_000);
  const html = f.dcAdminHtml(bad, '<Bob>', '42', '<b>', h);
  assert.ok(!html.includes('<Bob>') && html.includes('&lt;b&gt;'));
  assert.strictEqual(f.dcStrike('9', NOW), 1); assert.strictEqual(f.dcStrike('9', NOW + 1), 2);
  assert.strictEqual(f.dcStrike('9', NOW + 25 * 3_600_000), 1); // strike window 24 h
  // mention injection is escaped
  assert.ok(!f.dcPlan({ kind: 'bad', word: '@everyone' }, 1, '<@1>').notice.includes(' @everyone'));
});

test('antiraid core: N distinct joins in the window start raid once; duplicates do not count; it ends and is announced once', () => {
  r._resetRaid();
  assert.strictEqual(r.noteJoin('dc', 'a', NOW), null);
  assert.strictEqual(r.noteJoin('dc', 'a', NOW + 1), null); // same person twice
  assert.strictEqual(r.noteJoin('dc', 'b', NOW + 2), null);
  assert.strictEqual(r.noteJoin('dc', 'c', NOW + 3), 'start');
  assert.ok(r.raidActive('dc', NOW + 4));
  assert.strictEqual(r.noteJoin('dc', 'd', NOW + 5), null); // already on, extends
  assert.ok(r.isRaider('dc', 'd', NOW + 6));
  assert.ok(!r.isRaider('dc', 'a', NOW + 6));
  assert.ok(!r.raidActive('tg', NOW));
  assert.deepStrictEqual(r.raidEnded(NOW + 10), []);
  assert.deepStrictEqual(r.raidEnded(NOW + 31 * 60_000), ['dc']);
  assert.deepStrictEqual(r.raidEnded(NOW + 32 * 60_000), []);
  assert.ok(r.hasLink('go https://x.y') && r.hasLink('discord.gg/abc') && r.hasLink('t.me/spam') && !r.hasLink('просто текст'));
  process.env.ANTI_RAID = '0';
  assert.strictEqual(r.noteJoin('dc', 'z', NOW), null);
  process.env.ANTI_RAID = '1';
});

test('telegram raid: alert in admins chat, forced captcha, links from raiders deleted and logged, end announced', async () => {
  r._resetRaid(); calls = []; db.exec('DELETE FROM mod_log; DELETE FROM chat_captcha');
  const join = (id: number, t: number) => x.extrasMessage({ chat: { id: GEN }, new_chat_members: [{ id, first_name: 'N' + id }] }, null, t);
  await join(101, NOW); await join(102, NOW + 1000);
  assert.strictEqual(used('restrictChatMember').length, 0); // captcha off, no raid yet
  await join(103, NOW + 2000);
  assert.ok(used('sendMessage').some(c => c.body.chat_id === ADM && /Анти-рейд включён/.test(c.body.text) && /Anti-raid on/.test(c.body.text)));
  assert.ok(used('restrictChatMember').length >= 1); // raid forces the captcha
  await join(104, NOW + 3000);
  calls = [];
  assert.ok(await x.extrasMessage({ chat: { id: GEN, type: 'supergroup' }, message_id: 9, from: { id: 104, first_name: 'S' }, text: 'go https://spam.example' }, null, NOW + 4000));
  assert.strictEqual(used('deleteMessage')[0].body.message_id, 9);
  assert.strictEqual(ml.listModLog(1)[0].action, 'delete');
  // an old member's link is fine
  calls = [];
  await x.extrasMessage({ chat: { id: GEN, type: 'supergroup' }, message_id: 10, from: { id: 55, first_name: 'Old' }, text: 'https://ok.example' }, null, NOW + 5000);
  assert.strictEqual(used('deleteMessage').length, 0);
  calls = [];
  await x.raidTick(NOW + 40 * 60_000);
  assert.ok(used('sendMessage').some(c => c.body.chat_id === ADM && /Анти-рейд выключен/.test(c.body.text)));
});

test('CHAT_XP=1: general chat messages give shared XP (tg_chat_message)', async () => {
  const { XP_RULES } = await import('../src/community.ts');
  assert.ok(XP_RULES.tg_chat_message);
  process.env.CHAT_ACTIVITY = '1'; process.env.CHAT_XP = '1';
  db.exec('DELETE FROM xp_log');
  await x.extrasMessage({ chat: { id: GEN, type: 'supergroup' }, message_id: 11, from: { id: 77, first_name: 'X' }, text: 'всем привет' }, null, Date.now());
  const n = Number((db.prepare("SELECT COUNT(*) c FROM xp_log WHERE reason = 'tg_chat_message'").get() as any).c);
  assert.strictEqual(n, 1);
  process.env.CHAT_XP = '0';
  await x.extrasMessage({ chat: { id: GEN, type: 'supergroup' }, message_id: 12, from: { id: 78, first_name: 'Y' }, text: 'ещё' }, null, Date.now());
  assert.strictEqual(Number((db.prepare("SELECT COUNT(*) c FROM xp_log WHERE reason = 'tg_chat_message'").get() as any).c), 1);
});

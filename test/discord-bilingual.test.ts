import { test } from 'node:test';
import assert from 'node:assert';

process.env.DATA_DIR = '/tmp/quanty-test-dc-bilingual-' + process.pid;
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.DISCORD_BOT_TOKEN = '';
process.env.OWNER_DISCORD_ID = '555';
for (const k of ['DISCORD_ART_CHANNEL_ID', 'DISCORD_ANNOUNCE_CHANNEL_ID', 'DISCORD_IDEAS_CHANNEL_ID', 'DISCORD_RULES_CHANNEL_ID', 'DISCORD_GENERAL_CHANNEL_ID']) delete process.env[k];

const s = await import('../src/discord-server.ts');
const i18n = await import('../src/i18n.ts');
const dl = await import('../src/discord-logic.ts');
const c = await import('../src/community.ts');

// The live server layout before the rename (ids are the real ones, names as they were).
const OLD = [
  { id: 'c1', type: 4, name: '📢 ИНФО' }, { id: 'c2', type: 4, name: '🎨 АРТЫ' }, { id: 'c3', type: 4, name: '💬 ОБЩЕНИЕ' },
  { id: 'c4', type: 4, name: 'Текстовые каналы' }, { id: 'c5', type: 4, name: 'Голосовые каналы' }, { id: 'c6', type: 4, name: '🔞 18+' },
  { id: 't1', type: 0, name: 'основной', parent_id: 'c3' }, { id: 'v1', type: 2, name: 'Основной', parent_id: 'c5' },
  { id: 't2', type: 0, name: '📢объявления', parent_id: 'c1' }, { id: 't3', type: 0, name: '🎮игры', parent_id: 'c3' },
  { id: 't4', type: 0, name: '📜правила', parent_id: 'c1' }, { id: 't5', type: 0, name: '📸мемы-и-фото', parent_id: 'c3' },
  { id: 't6', type: 0, name: '🎨арты', parent_id: 'c2' }, { id: 't7', type: 0, name: '🗳голосования', parent_id: 'c2' },
  { id: 't8', type: 0, name: '💬обсуждение-артов', parent_id: 'c2' }, { id: 't9', type: 0, name: '💡идеи-артов', parent_id: 'c2' },
  { id: 'a1', type: 0, name: '🔞арты-18', parent_id: 'c6' }, { id: 'a2', type: 0, name: '🔞чат-18', parent_id: 'c6' },
];

test('planRenames: every known category/channel gets "emoji рус · eng", 18+ category and unknown names stay', () => {
  const plan = s.planRenames(OLD as any);
  const by = Object.fromEntries(plan.map(p => [p.id, p.after]));
  assert.strictEqual(by.c1, '📢 ИНФО · INFO');
  assert.strictEqual(by.t2, '📢объявления・announcements');
  assert.strictEqual(by.t1, '💬основной・general');
  assert.strictEqual(by.v1, '🔊 Основной · General');
  assert.strictEqual(by.a1, '🔞арты-18・arts-18');
  assert.strictEqual(by.c6, undefined);
  assert.strictEqual(plan.length, OLD.length - 1);
  for (const p of plan) {
    assert.ok(p.after.length <= 100);
    if (p.type === 0) assert.ok(!/\s/.test(p.after) && p.after === p.after.toLowerCase(), p.after);
  }
  // Second run is a no-op; a half-renamed server only renames what is left.
  const renamed = OLD.map(ch => ({ ...ch, name: by[ch.id] || ch.name }));
  assert.deepStrictEqual(s.planRenames(renamed as any), []);
  const half = OLD.map(ch => (ch.id === 't3' ? { ...ch, name: by.t3 } : ch));
  assert.ok(!s.planRenames(half as any).some(p => p.id === 't3'));
});

test('resolveChannels finds the same channels under old and bilingual names', () => {
  const want = { art: 't6', announce: 't2', ideas: 't9', rules: 't4', general: 't1' };
  assert.deepStrictEqual(s.resolveChannels(OLD as any, {}), want);
  const plan = Object.fromEntries(s.planRenames(OLD as any).map(p => [p.id, p.after]));
  const renamed = OLD.map(ch => ({ ...ch, name: plan[ch.id] || ch.name }));
  assert.deepStrictEqual(s.resolveChannels(renamed as any, {}), want);
  // "арты" must not hit "арты-18・arts-18"; English-only names still work.
  assert.deepStrictEqual(s.resolveChannels([{ id: 'x', type: 0, name: '🔞арты-18・arts-18' }], {}), {});
  assert.deepStrictEqual(s.resolveChannels([{ id: 'y', type: 0, name: 'rules' }], {}), { rules: 'y' });
  assert.deepStrictEqual(s.nameParts('🎨арты・arts'), ['артыarts', 'арты', 'arts']);
});

test('18+ channels are found under old and bilingual names; info category still detected', () => {
  for (const name of ['🔞арты-18', '🔞арты-18・arts-18']) {
    const ch = s.findAdultChannel([{ id: 'a1', type: 0, name, parent_id: 'c6' }] as any, 'c6', s.ADULT_CHANNELS[0]);
    assert.strictEqual(ch?.id, 'a1');
  }
  assert.ok(s.isInfoCategory({ id: 'c1', type: 4, name: '📢 ИНФО · INFO' }));
  assert.ok(s.isAdultCategory({ id: 'c6', type: 4, name: s.ADULT_CATEGORY }));
});

test('welcome DM, gate texts and level-up are Russian then English', () => {
  const dm = s.welcomeDm('Ann').content;
  assert.match(dm, /Привет, Ann![\s\S]*Hi, Ann!/);
  assert.ok(dm.includes('#📜правила・rules'));
  const gate = s.rulesGateMessage();
  assert.match(gate.components[0].components[0].label, /Принять правила \/ Accept rules/);
  assert.match(dl.levelUpPayload({ level: 5, prevLevel: 4, xp: 300 } as any, '42').content, /уровня[\s\S]*level 5/);
});

test('slash commands: "рус / eng" default, ru and en localizations, Discord limits', () => {
  for (const cmd of dl.COMMANDS as any[]) {
    const all = [cmd, ...(cmd.options || [])];
    for (const x of all) {
      assert.ok(x.description.length >= 1 && x.description.length <= 100, `${x.name}: ${x.description}`);
      assert.ok(x.description.includes(' / '), `${x.name} default is bilingual: ${x.description}`);
      assert.ok(x.description_localizations?.ru && x.description_localizations?.['en-US'], x.name);
      assert.ok(!/[А-Яа-яЁё]/.test(x.description_localizations['en-US']), `${x.name} en has no Cyrillic`);
      for (const ch of x.choices || []) assert.ok(ch.name.includes(' / ') && ch.name_localizations['en-US']);
    }
  }
  assert.deepStrictEqual(i18n.cmdText('а'.repeat(60), 'b'.repeat(60)).description, 'а'.repeat(60));
});

test('shared Russian errors get an English line in Discord; unknown ones stay as they are', () => {
  assert.strictEqual(i18n.errorBoth('Лимит: 3 идеи в сутки. Приходи завтра 💜'), '⚠️ Лимит: 3 идеи в сутки. Приходи завтра 💜\n⚠️ Limit: 3 ideas per day. Come back tomorrow 💜');
  assert.match(i18n.errorBoth('Слишком коротко — опиши идею хотя бы в 5 символа.'), /at least 5 characters/);
  assert.match(i18n.errorBoth('Голосовать можно с аккаунтов старше 24 ч. Подожди ещё около 3 ч.'), /older than 24 h\. Please wait about 3 h more/);
  assert.match(i18n.errorBoth('Код не найден или истёк. Получи новый в Telegram: /link'), /expired/);
  assert.strictEqual(i18n.errorBoth('что-то новое'), '⚠️ что-то новое');
});

test('every achievement has an English name for /rank', async () => {
  for (const a of c.ACHIEVEMENTS) assert.ok(dl.ACHIEVEMENT_EN[a.code], a.code);
  assert.strictEqual(dl.achievementTitle({ code: 'first_vote', title: 'Первый голос' }), 'Первый голос / First vote');
  const r: any = await dl.handleCommand({ name: 'idea', userId: '8', userName: 'u', text: 'ок' }, { notifyIdea: () => {} });
  assert.match(r.content, /^⚠️ .+\n⚠️ Too short/);
  const unknown: any = await dl.handleCommand({ name: 'nope', userId: '8', userName: 'u' }, { notifyIdea: () => {} });
  assert.match(unknown.content, /Не знаю такую команду[\s\S]*\nUnknown command/);
});

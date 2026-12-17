import { test } from 'node:test';
import assert from 'node:assert';

delete process.env.TELEGRAM_BOT_TOKEN; // reply-only mode: handleUpdate returns the webhook body, no network
process.env.TELEGRAM_BOT_ID = '123';
process.env.MONITOR_ALERTS = '0';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.DATA_DIR = '/tmp/quanty-test-persona-' + process.pid;

const p = await import('../src/persona.ts');
const { buildReplies, handleUpdate } = await import('../src/telegram.ts');
const mod = await import('../src/moderation.ts');

const at = (hh: number) => Date.UTC(2026, 11, 1, hh - 5, 0); // hh:00 Yekaterinburg on Dec 1
const OWNER = 6346641244;

test('time of day follows Yekaterinburg (UTC+5) and the New Year season starts Dec 1', () => {
  assert.strictEqual(p.dayPart(at(8)), 'morning');
  assert.strictEqual(p.dayPart(at(14)), 'day');
  assert.strictEqual(p.dayPart(at(20)), 'evening');
  assert.strictEqual(p.dayPart(at(2)), 'night');
  assert.strictEqual(p.seasonNow(Date.UTC(2026, 10, 30, 20, 0)), 'newyear'); // 01:00 Dec 1 in Ekb
  assert.strictEqual(p.seasonNow(Date.UTC(2026, 6, 1)), 'summer');
});

test('greetings: name for everyone, the owner is greeted neutrally by name (Кванти), names are escaped', () => {
  for (let i = 0; i < 10; i++) {
    p._setPersonaRng(() => i / 10);
    assert.match(p.greet('<Ann>', false, at(9)), /&lt;Ann&gt;/);
    assert.match(p.greet('Q', true, at(9)), /Кванти/);
    assert.match(p.smallTalk('спасибо', 'Q', true, at(13)), /Кванти|Обращайся/);
  }
  p._setPersonaRng(() => 0);
  assert.match(p.smallTalk('привет!', 'Ann', false, at(21)), /^Добрый вечер, Ann!/);
  assert.match(p.smallTalk('спокойной ночи', 'Ann', false, at(23)), /ночи|снов/i);
  p._setPersonaRng(() => 0.99);
  const a = new Set(Array.from({ length: 3 }, (_, i) => { p._setPersonaRng(() => i / 3); return p.greet('Ann', false, at(14)); }));
  assert.ok(a.size > 1, 'phrases vary');
  p._setPersonaRng(Math.random);
});

test('bot: private free text gets a live answer, owner is recognised by id only', () => {
  const r = buildReplies({ message: { message_id: 1, text: 'спасибо', chat: { id: OWNER, type: 'private' }, from: { id: OWNER, first_name: 'Q' } } }, 'https://ex.test').filter(c => !c.optional);
  assert.match(String(r[0].text), /Кванти|Обращайся/);
  const fake = buildReplies({ message: { message_id: 2, text: 'спасибо', chat: { id: 9, type: 'private' }, from: { id: 9, first_name: 'Q', username: 'quanty' } } }, 'https://ex.test').filter(c => !c.optional);
  assert.doesNotMatch(String(fake[0].text), /хозя|создател/i);
  const start = buildReplies({ message: { message_id: 3, text: '/start', chat: { id: OWNER, type: 'private' }, from: { id: OWNER, first_name: 'Q' } } }, 'https://ex.test').find(c => c.method === 'sendMessage' && c.reply_markup)!;
  assert.match(JSON.stringify(start.reply_markup), /mn:a:mod/, 'owner gets the admin menu');
  // group chatter is not answered
  assert.deepStrictEqual(buildReplies({ message: { message_id: 4, text: 'привет', chat: { id: -5, type: 'supergroup' }, from: { id: 9 } } }, 'https://ex.test'), []);
});

test('handleUpdate: banned user gets no answer; owner /ban works in reply-only mode', async () => {
  const ban = await handleUpdate({ update_id: 1, message: { message_id: 10, text: '/ban 4242 тест', chat: { id: OWNER, type: 'private' }, from: { id: OWNER, first_name: 'Q' } } }, 'https://ex.test');
  assert.strictEqual(ban?.method, 'sendMessage');
  assert.match(String(ban?.text), /4242/);
  assert.strictEqual(mod.isBlockedTelegram(4242), 'ban');
  const silent = await handleUpdate({ update_id: 2, message: { message_id: 11, text: '/start', chat: { id: 4242, type: 'private' }, from: { id: 4242, first_name: 'X' } } }, 'https://ex.test');
  assert.strictEqual(silent, null);
  const refused = await handleUpdate({ update_id: 3, message: { message_id: 12, text: '/ban 4243', chat: { id: 7, type: 'private' }, from: { id: 7, first_name: 'Y' } } }, 'https://ex.test');
  assert.strictEqual(mod.isBlockedTelegram(4243), null);
  assert.ok(refused && /Кванти|владельц/.test(String(refused.text)));
});

test('owner replies are friendly but neutral: no хозяин/создатель, no love talk, no hearts', () => {
  const bad = /хозя|создател|люблю тебя|И я тебя|служу|💜|❤|🥰|💕/i;
  const texts: string[] = [];
  for (let i = 0; i < 20; i++) {
    p._setPersonaRng(() => i / 20);
    for (const hr of [2, 9, 14, 20]) {
      texts.push(p.greet('Q', true, at(hr)), p.startIntro('Q', true, at(hr)), p.unknownCommandIntro(true), p.notOwnerModeration());
      for (const t of ['привет', 'спасибо', 'как дела', 'люблю тебя', 'кто ты', 'доброе утро', 'спокойной ночи', 'ну такое']) texts.push(p.smallTalk(t, 'Q', true, at(hr)));
    }
    texts.push(p.pick(p.IDEA_THANKS_OWNER), p.pick(p.VOTE_THANKS_OWNER));
  }
  p._setPersonaRng(Math.random);
  for (const t of texts) assert.doesNotMatch(t, bad, t);
});

import { test } from 'node:test';
import assert from 'node:assert';

process.env.DATA_DIR = '/tmp/quanty-test-chat-rules-' + process.pid;
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.OWNER_TELEGRAM_ID = '6346641244';
delete process.env.CHAT_BADWORDS;
delete process.env.CHAT_STOPWORDS;
delete process.env.CHAT_NEWCOMER_HOURS;

const r = await import('../src/chat-rules.ts');
const extras = await import('../src/community-extras.ts');
const chats = await import('../src/community-chats.ts');
const { db } = await import('../src/db.ts');

const coreRu = [
  'Уважай людей: без оскорблений и травли.',
  'Без спама, рекламы и мошенничества.',
  'Ссылки от новичков первые 24 ч удаляются автоматически.',
  'Спорные вопросы решают админы.',
];
const coreEn = [
  'Be kind: no insults or harassment.',
  'No spam, ads or scams.',
  'Links from newcomers are removed automatically during the first 24 h.',
  'Admins have the final word.',
];
const mat = {
  ru: 'Мат и 18+ слова запрещены: сообщение удаляется, бан на 14 дней.',
  en: 'No profanity or 18+ words: the message is deleted and you get a 14-day ban.',
};
const stop = {
  ru: 'Запрещённые слова: предупреждение, затем мут 10 мин, затем 1 ч.',
  en: 'Banned words: a warning, then a 10-minute mute, then 1 hour.',
};

test('default: four core rules, same list in /rules and welcome, RU then EN, no invented arts rule', () => {
  const items = r.chatRuleItems();
  assert.deepStrictEqual(items.map(i => i.ru), coreRu);
  assert.deepStrictEqual(items.map(i => i.en), coreEn);
  const post = extras.rulesHtml();
  const hello = chats.welcomeHtml([{ id: 1, name: 'A<b>' }]);
  assert.ok(post.indexOf('Правила') < post.indexOf('rules') || post.indexOf('Правила') < post.indexOf('Rules'));
  assert.ok(hello.indexOf('Добро пожаловать') < hello.indexOf('Welcome'));
  assert.ok(post.includes(r.formatRuleList('ru')) && post.includes(r.formatRuleList('en')));
  assert.ok(hello.includes(r.formatRuleList('ru')) && hello.includes(r.formatRuleList('en')));
  assert.ok(!hello.includes('A<b>') && hello.includes('A&lt;b&gt;'));
  assert.ok(!post.toLowerCase().includes('арт запрещ') && !post.includes('18+ арт'));
});

test('CHAT_BADWORDS adds the mat/18+ point after respect and before spam', () => {
  process.env.CHAT_BADWORDS = '1';
  const items = r.chatRuleItems();
  assert.strictEqual(items[0].ru, coreRu[0]);
  assert.deepStrictEqual(items[1], mat);
  assert.strictEqual(items[2].ru, coreRu[1]);
  assert.ok(extras.rulesHtml().includes(mat.ru) && extras.rulesHtml().includes(mat.en));
  assert.ok(extras.rulesHtml().indexOf(mat.ru) < extras.rulesHtml().indexOf(mat.en));
  process.env.CHAT_BADWORDS = '';
  assert.ok(!r.chatRuleItems().some(i => i.ru === mat.ru));
});

test('stop-word point only when the flag is on and the list is not empty, after newcomer links, before admins', () => {
  process.env.CHAT_STOPWORDS = '1';
  db.exec('DELETE FROM stopwords');
  assert.ok(!r.chatRuleItems().some(i => i.ru === stop.ru), 'empty list: no point');
  db.prepare('INSERT INTO stopwords (word, created_at) VALUES (?, ?)').run('казино', 1);
  const items = r.chatRuleItems();
  assert.deepStrictEqual(items[items.length - 2], stop);
  assert.strictEqual(items[items.length - 1].ru, coreRu[3]);
  assert.ok(chats.welcomeHtml([{ id: 2, name: 'N' }]).includes(stop.en));
  db.exec('DELETE FROM stopwords');
  process.env.CHAT_STOPWORDS = '';
  assert.ok(!r.chatRuleItems().some(i => i.ru === stop.ru));
});

test('both optional points: respect, mat, spam, links, stopwords, admins; newcomer hours follow the env', () => {
  process.env.CHAT_BADWORDS = '1';
  process.env.CHAT_STOPWORDS = '1';
  process.env.CHAT_NEWCOMER_HOURS = '48';
  db.prepare('INSERT INTO stopwords (word, created_at) VALUES (?, ?)').run('казино', 1);
  const items = r.chatRuleItems();
  assert.deepStrictEqual(items.map(i => i.ru), [
    coreRu[0], mat.ru, coreRu[1],
    'Ссылки от новичков первые 48 ч удаляются автоматически.',
    stop.ru, coreRu[3],
  ]);
  const ru = r.formatRuleList('ru');
  assert.match(ru, /^1\. /);
  assert.match(ru, /6\. Спорные вопросы/);
  db.exec('DELETE FROM stopwords');
  delete process.env.CHAT_NEWCOMER_HOURS;
  process.env.CHAT_BADWORDS = '';
  process.env.CHAT_STOPWORDS = '';
});

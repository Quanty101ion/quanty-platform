import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { bilingual } from '../src/i18n.ts';

test('bilingual formats a RU block, a blank line, then an EN block', () => {
  const out = bilingual('Привет, это Кванти.', 'Hi, this is Quanty.');
  assert.strictEqual(out, '🇷🇺 RU\nПривет, это Кванти.\n\n🇬🇧 EN\nHi, this is Quanty.');
  assert.match(out, /^🇷🇺 RU\n/);
  assert.ok(out.includes('\n\n🇬🇧 EN\n'));
});

test('bilingual keeps inner line breaks and does not drop empty bodies', () => {
  const out = bilingual('А\nБ', '');
  assert.strictEqual(out, '🇷🇺 RU\nА\nБ\n\n🇬🇧 EN\n');
});

const code = readFileSync(new URL('../public/i18n.js', import.meta.url), 'utf8');
function loadQI() {
  const sandbox: any = { localStorage: { store: {} as Record<string, string>, getItem(k: string) { return this.store[k] ?? null; }, setItem(k: string, v: string) { this.store[k] = v; } } };
  new Function('window', 'globalThis', 'module', code.replace(/\}\)\(typeof window.*$/s, '})(window);'))(sandbox, sandbox, { exports: {} });
  return sandbox.QI;
}

test('Mini App i18n: ru/en strings, localStorage wins, language_code default (ru, otherwise en)', () => {
  const QI = loadQI();
  assert.strictEqual(QI.detect('ru'), 'ru');
  assert.strictEqual(QI.detect('ru-RU'), 'ru');
  assert.strictEqual(QI.detect('en'), 'en');
  assert.strictEqual(QI.detect('de'), 'en');
  assert.strictEqual(QI.detect(''), 'ru');

  QI.init({ languageCode: 'en' });
  assert.strictEqual(QI.lang, 'en');
  assert.strictEqual(QI.t('vote.title'), 'Next Quanty art');
  assert.strictEqual(QI.t('hello', { name: 'Ann' }), 'Hi, Ann!');
  assert.strictEqual(QI.votes(1), '1 vote');
  assert.strictEqual(QI.votes(3), '3 votes');
  assert.strictEqual(QI.weekday('Пн'), 'Mo');

  QI.setLang('ru');
  assert.strictEqual(QI.lang, 'ru');
  assert.strictEqual(QI.t('vote.title'), 'Следующий арт Кванти');
  assert.strictEqual(QI.t('hello', { name: 'Анна' }), 'Привет, Анна!');
  assert.strictEqual(QI.votes(1), '1 голос');
  assert.strictEqual(QI.votes(2), '2 голоса');
  assert.strictEqual(QI.votes(5), '5 голосов');
  assert.strictEqual(QI.votes(21), '21 голос');
  assert.strictEqual(QI.weekday('Пн'), 'Пн');

  // persisted choice beats a new language_code
  const QI2 = loadQI();
  QI2.KEY; // same key
  // share storage: the IIFE uses root.localStorage — a new sandbox has empty storage
  // so simulate saved value:
  const QI3 = loadQI();
  QI3.setLang('en');
  assert.strictEqual(QI3.detect('ru'), 'en');
});

test('Mini App i18n dictionary covers both languages for every key', () => {
  const QI = loadQI();
  const ru = Object.keys(QI.dict.ru);
  const en = Object.keys(QI.dict.en);
  assert.ok(ru.length >= 40);
  assert.deepStrictEqual(ru.slice().sort(), en.slice().sort());
});

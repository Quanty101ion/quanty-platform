#!/usr/bin/env node
/**
 * Prepare a SQLite restore for Quanty Hub. Never overwrites the live database.
 *
 *   node scripts/restore-sqlite.mjs <backup-file> [--data-dir ./data]
 *
 * The script checks the backup (SQLite header + PRAGMA integrity_check) and copies
 * it to <data-dir>/restore/quanty.db when that path is free. It does not write
 * <data-dir>/quanty.db, delete the WAL, or restart the service. Those steps are
 * printed and stay manual, so a bad backup cannot replace the live file by itself.
 */
import { closeSync, copyFileSync, constants, existsSync, mkdirSync, openSync, readSync, statSync, writeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const HELP = `Использование: node scripts/restore-sqlite.mjs <файл-бэкапа> [--data-dir ./data]

Скрипт только проверяет бэкап и кладёт копию в <data-dir>/restore/quanty.db.
Живую базу quanty.db он не перезаписывает. Подмена файла — вручную, после остановки сервиса.`;

function fail(message) {
  writeSync(2, message + '\n');
  process.exit(1);
}

const args = process.argv.slice(2);
let file = '';
let dataDir = process.env.DATA_DIR || './data';
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--help' || a === '-h') { console.log(HELP); process.exit(0); }
  if (a === '--data-dir') {
    const v = args[++i];
    if (!v) fail('Нужно значение после --data-dir');
    dataDir = v;
    continue;
  }
  if (a.startsWith('-')) fail(`Неизвестный аргумент: ${a}\n\n${HELP}`);
  if (file) fail('Укажи один файл бэкапа');
  file = a;
}
if (!file) fail(HELP);

const live = resolve(dataDir, 'quanty.db');
const dest = resolve(dataDir, 'restore', 'quanty.db');
if (dest === live) fail(`Отказ: путь восстановления совпал с живой базой ${live}`);
if (!existsSync(file)) fail(`Файл не найден: ${file}`);

const source = resolve(file);
if (source === live) {
  console.log('Источник — текущая живая база. Она будет только прочитана, не изменена.');
}
if (source === dest) fail('Источник и путь копии совпадают');

const header = Buffer.alloc(16);
try {
  const fd = openSync(source, 'r');
  try { if (readSync(fd, header, 0, 16, 0) < 16) fail('Файл короче заголовка SQLite'); }
  finally { closeSync(fd); }
} catch (e) {
  if (e?.code === undefined) throw e;
  fail(`Не удалось прочитать файл: ${e?.message || e}`);
}
if (header.toString('utf8', 0, 15) !== 'SQLite format 3') {
  fail('Это не файл SQLite (нет заголовка "SQLite format 3")');
}

let check;
try {
  const c = new DatabaseSync(source, { readOnly: true });
  try { check = c.prepare('PRAGMA integrity_check').get(); }
  finally { c.close(); }
} catch (e) {
  fail(`База не открывается: ${e?.message || e}`);
}
if (!check || check.integrity_check !== 'ok') fail(`integrity_check не прошёл: ${check?.integrity_check || 'пусто'}`);

if (existsSync(dest)) {
  fail(`Копия уже есть: ${dest}\nУдали её вручную, если нужна новая. Скрипт ничего не перезаписывает.`);
}

mkdirSync(dirname(dest), { recursive: true });
try { copyFileSync(source, dest, constants.COPYFILE_EXCL); }
catch (e) { fail(`Не удалось скопировать в ${dest}: ${e?.message || e}`); }

if (existsSync(live) && statSync(live).ino === statSync(dest).ino && statSync(live).dev === statSync(dest).dev) {
  fail('Отказ: копия указывает на тот же файл, что и живая база');
}

const bytes = statSync(dest).size;
console.log(`Бэкап проверен: ${source} (integrity_check ok, ${bytes} байт)`);
console.log(`Копия для восстановления: ${dest}`);
console.log(`Живая база не изменена: ${live}`);
console.log('');
console.log('Дальше только вручную, после остановки сервиса quanty-hub:');
console.log('1. Останови сервис (не перезаписывай базу деплоем).');
console.log('2. Сохрани текущие файлы:');
console.log(`   cp -a ${live} ${live}.before-restore`);
console.log('3. Удали журнал WAL, иначе SQLite смешает его с новой базой:');
console.log(`   rm -f ${live}-wal ${live}-shm`);
console.log('4. Подмени файл:');
console.log(`   cp -a ${dest} ${live}`);
console.log('5. Запусти сервис и проверь /api/health и данные.');

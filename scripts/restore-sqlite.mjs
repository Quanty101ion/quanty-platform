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
import { closeSync, copyFileSync, constants, existsSync, linkSync, mkdirSync, openSync, readSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const HELP = `Использование: node scripts/restore-sqlite.mjs <файл-бэкапа> [--data-dir ./data]

Скрипт только проверяет бэкап и кладёт копию в <data-dir>/restore/quanty.db.
Живую базу quanty.db он не перезаписывает. Подмену делает старт сервиса с RESTORE_ON_BOOT=1.`;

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
// Copy to a temp name first, then publish it with link()+unlink(): an interrupted copy never
// leaves a half-written restore/quanty.db, and an existing copy is never overwritten.
const tmp = `${dest}.tmp-${process.pid}`;
try {
  copyFileSync(source, tmp, constants.COPYFILE_EXCL);
  const c = new DatabaseSync(tmp, { readOnly: true });
  let ok;
  try { ok = c.prepare('PRAGMA integrity_check').get()?.integrity_check === 'ok'; }
  finally { c.close(); }
  if (!ok) throw new Error('integrity_check копии не прошёл');
  linkSync(tmp, dest);
} catch (e) {
  try { unlinkSync(tmp); } catch { /* not created */ }
  fail(e?.code === 'EEXIST' ? `Копия уже есть: ${dest}` : `Не удалось скопировать в ${dest}: ${e?.message || e}`);
}
try { unlinkSync(tmp); } catch { /* already gone */ }

if (existsSync(live) && statSync(live).ino === statSync(dest).ino && statSync(live).dev === statSync(dest).dev) {
  fail('Отказ: копия указывает на тот же файл, что и живая база');
}

const bytes = statSync(dest).size;
console.log(`Бэкап проверен: ${source} (integrity_check ok, ${bytes} байт)`);
console.log(`Копия для восстановления: ${dest}`);
console.log(`Живая база не изменена: ${live}`);
console.log('');
console.log('Дальше (Railway): поставь переменную RESTORE_ON_BOOT=1 и перезапусти сервис quanty-hub.');
console.log('При старте, до открытия базы, сервис проверит копию, сохранит текущую базу вместе с -wal/-shm');
console.log(`как ${live}.before-restore-<время> и подставит копию. После старта убери RESTORE_ON_BOOT.`);
console.log('');
console.log('Вручную (только если сервис остановлен и диск доступен):');
console.log(`   mv ${live} ${live}.before-restore; mv ${live}-wal ${live}.before-restore-wal 2>/dev/null; mv ${live}-shm ${live}.before-restore-shm 2>/dev/null`);
console.log(`   mv ${dest} ${live}`);

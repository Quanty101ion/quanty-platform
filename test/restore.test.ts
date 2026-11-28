import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const script = 'scripts/restore-sqlite.mjs';

function run(args: string[], dataDir?: string) {
  return spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', script, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, ...(dataDir ? { DATA_DIR: dataDir } : {}) },
  });
}

function makeDb(file: string, key: string, value: string) {
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT)');
  db.prepare('INSERT INTO kv (k, v) VALUES (?, ?)').run(key, value);
  db.close();
}

test('--help explains that the live database is not overwritten', () => {
  const r = run(['--help']);
  assert.strictEqual(r.status, 0);
  assert.match(r.stdout, /не перезаписывает/);
});

test('a checked backup is copied aside and the live database is left untouched', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quanty-restore-'));
  const backup = join(dir, 'quanty-20261128-040000.db');
  makeDb(backup, 'k', 'from-backup');
  const data = join(dir, 'data');
  mkdirSync(data, { recursive: true });
  makeDb(join(data, 'quanty.db'), 'k', 'live');
  const before = readFileSync(join(data, 'quanty.db'));
  const mtime = statSync(join(data, 'quanty.db')).mtimeMs;
  const r = run([backup, '--data-dir', data]);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /Живая база не изменена/);
  assert.match(r.stdout, /RESTORE_ON_BOOT=1/);
  assert.match(r.stdout, /-wal/);
  assert.deepStrictEqual(readdirSync(join(data, 'restore')), ['quanty.db'], 'no temp copy is left behind');
  assert.deepStrictEqual(readFileSync(join(data, 'quanty.db')), before);
  assert.strictEqual(statSync(join(data, 'quanty.db')).mtimeMs, mtime);
  const copy = new DatabaseSync(join(data, 'restore', 'quanty.db'), { readOnly: true });
  try { assert.strictEqual((copy.prepare(`SELECT v FROM kv WHERE k = 'k'`).get() as any).v, 'from-backup'); }
  finally { copy.close(); }
  const again = run([backup, '--data-dir', data]);
  assert.notStrictEqual(again.status, 0);
  assert.match(again.stderr, /не перезаписывает|уже есть/);
  assert.deepStrictEqual(readFileSync(join(data, 'quanty.db')), before);
});

test('garbage is rejected and a missing live database is not created', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quanty-restore-bad-'));
  const junk = join(dir, 'nope.db');
  writeFileSync(junk, 'this is definitely not a sqlite database file');
  const data = join(dir, 'data');
  const r = run([junk, '--data-dir', data]);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /не файл SQLite/);
  assert.strictEqual(existsSync(join(data, 'quanty.db')), false);
  assert.strictEqual(existsSync(join(data, 'restore', 'quanty.db')), false);
  const missing = run([join(dir, 'absent.db'), '--data-dir', data]);
  assert.notStrictEqual(missing.status, 0);
  assert.match(missing.stderr, /не найден/);
});

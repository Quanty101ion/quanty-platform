import { test } from 'node:test';
import assert from 'node:assert';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { restoreOnBoot, restoreFilePath } from '../src/restore-boot.ts';

function makeDb(file: string, v: string, wal = false) {
  const d = new DatabaseSync(file);
  if (wal) d.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;');
  d.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
  d.prepare('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)').run('k', v);
  return d;
}
const read = (file: string) => {
  const d = new DatabaseSync(file, { readOnly: true });
  try { return (d.prepare(`SELECT v FROM kv WHERE k = 'k'`).get() as any)?.v; } finally { d.close(); }
};
const ON = { RESTORE_ON_BOOT: '1' };
const NOW = Date.parse('2026-11-29T00:00:00Z'); // 05:00 YEKT

test('without RESTORE_ON_BOOT a prepared copy is ignored', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qrb-off-'));
  makeDb(join(dir, 'quanty.db'), 'live').close();
  mkdirSync(join(dir, 'restore'));
  makeDb(restoreFilePath(dir), 'backup').close();
  assert.strictEqual(restoreOnBoot(dir, {}, NOW), null);
  assert.strictEqual(read(join(dir, 'quanty.db')), 'live');
  assert.ok(existsSync(restoreFilePath(dir)));
});

test('RESTORE_ON_BOOT swaps the copy in, keeps the old database with its WAL, and runs only once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qrb-on-'));
  // A crashed process leaves quanty.db plus a WAL holding the newest row: copy both while a writer is open.
  const src = mkdtempSync(join(tmpdir(), 'qrb-src-'));
  const live = makeDb(join(src, 'quanty.db'), 'live', true);
  live.prepare('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)').run('k', 'live-in-wal');
  copyFileSync(join(src, 'quanty.db'), join(dir, 'quanty.db'));
  copyFileSync(join(src, 'quanty.db-wal'), join(dir, 'quanty.db-wal'));
  live.close();
  mkdirSync(join(dir, 'restore'));
  makeDb(restoreFilePath(dir), 'backup').close();
  const r = restoreOnBoot(dir, ON, NOW);
  assert.ok(r && r.ok, JSON.stringify(r));
  if (!r || !r.ok) return;
  assert.strictEqual(r.savedAs, join(dir, 'quanty.db.before-restore-20261129-050000'));
  assert.strictEqual(read(join(dir, 'quanty.db')), 'backup');
  assert.strictEqual(existsSync(join(dir, 'quanty.db-wal')), false, 'no stale WAL next to the restored file');
  assert.strictEqual(read(r.savedAs!), 'live-in-wal', 'saved copy opens with its own WAL');
  assert.strictEqual(existsSync(restoreFilePath(dir)), false);
  assert.strictEqual(restoreOnBoot(dir, ON, NOW + 1000), null, 'second boot with the variable still set does nothing');
  assert.strictEqual(read(join(dir, 'quanty.db')), 'backup');
});

test('a corrupt copy is rejected and the live database stays', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qrb-bad-'));
  makeDb(join(dir, 'quanty.db'), 'live').close();
  mkdirSync(join(dir, 'restore'));
  writeFileSync(restoreFilePath(dir), 'SQLite format 3\0' + 'garbage'.repeat(100));
  const r = restoreOnBoot(dir, ON, NOW);
  assert.ok(r && !r.ok);
  assert.strictEqual(read(join(dir, 'quanty.db')), 'live');
  assert.deepStrictEqual(readdirSync(join(dir, 'restore')), ['quanty.db.rejected-20261129-050000']);
});

test('a restore with no previous database just moves the copy in', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qrb-empty-'));
  mkdirSync(join(dir, 'restore'));
  makeDb(restoreFilePath(dir), 'backup').close();
  const r = restoreOnBoot(dir, ON, NOW);
  assert.ok(r && r.ok && r.savedAs === null);
  assert.strictEqual(read(join(dir, 'quanty.db')), 'backup');
});

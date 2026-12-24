import { test } from 'node:test';
import assert from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

process.env.DATA_DIR = '/tmp/quanty-test-migrate-' + process.pid;
mkdirSync(process.env.DATA_DIR, { recursive: true });

const raw = new DatabaseSync(join(process.env.DATA_DIR, 'quanty.db'));
raw.exec(`CREATE TABLE published_arts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  sha TEXT NOT NULL,
  tg_message_id INTEGER,
  tg_url TEXT NOT NULL DEFAULT '',
  discord TEXT NOT NULL DEFAULT '',
  discord_error TEXT NOT NULL DEFAULT ''
)`);
raw.prepare(`INSERT INTO published_arts (ts, sha, tg_message_id, tg_url, discord, discord_error) VALUES (1700000000000, 'abc', 42, 'https://t.me/c/1/42', 'sent', '')`).run();
raw.close();

const { migrate } = await import('../src/migrate.ts');
const { db } = await import('../src/db.ts');
await import('../src/publish.ts');

const cols = () => (db.prepare('PRAGMA table_info(published_arts)').all() as { name: string }[]).map(c => c.name);

test('sqlite waits for a busy database instead of failing at once', () => {
  const row = db.prepare('PRAGMA busy_timeout').get() as any;
  assert.strictEqual(Number(row.timeout ?? Object.values(row)[0]), 5000);
});

test('migration adds publishing columns and keeps existing rows', () => {
  for (const name of ['x_url', 'vk_url', 'vk_post_id', 'caption', 'discord_message_id', 'tg_views', 'tg_reactions', 'discord_reactions', 'stats_at', 'source']) {
    assert.ok(cols().includes(name), name);
  }
  const row = db.prepare('SELECT ts, sha, tg_message_id, tg_url, discord, x_url, source, tg_views FROM published_arts').get() as any;
  assert.strictEqual(row.sha, 'abc');
  assert.strictEqual(row.tg_message_id, 42);
  assert.strictEqual(row.tg_url, 'https://t.me/c/1/42');
  assert.strictEqual(row.discord, 'sent');
  assert.strictEqual(row.x_url, '');
  assert.strictEqual(row.source, 'api');
  assert.strictEqual(row.tg_views, null);
  assert.strictEqual((db.prepare('SELECT COUNT(*) c FROM published_arts').get() as any).c, 1);
  assert.ok(db.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'art_inbox'`).get());
  assert.ok(db.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'publish_errors'`).get());
});

test('migrations are recorded once and a second run does not change data', () => {
  migrate();
  migrate();
  const rows = db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all() as { version: number; name: string }[];
  const byVersion = new Map(rows.map(r => [r.version, r.name]));
  assert.strictEqual(byVersion.get(6), 'gallery_week_tops');
  assert.strictEqual(byVersion.get(20), 'gallery_reactions_and_comments');
  assert.strictEqual(byVersion.get(21), 'art_orders');
  assert.strictEqual(byVersion.get(22), 'profile_theme');
  assert.strictEqual(byVersion.get(26), 'subscriber_profile');
  assert.ok((db.prepare('PRAGMA table_info(subscribers)').all() as { name: string }[]).some(c => c.name === 'username'));
  assert.ok((db.prepare('PRAGMA table_info(subscribers)').all() as { name: string }[]).some(c => c.name === 'source'));
  assert.ok(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'art_orders'`).get());
  assert.ok((db.prepare('PRAGMA table_info(profiles)').all() as { name: string }[]).some(c => c.name === 'theme'));
  assert.ok(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'achievements'`).get());
  assert.ok(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'gallery_likes_user'`).get());
  assert.ok(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'gallery_reactions'`).get());
  assert.ok(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'gallery_comments'`).get());
  assert.strictEqual((db.prepare('SELECT status FROM published_arts').get() as any).status, 'published');
  assert.strictEqual((db.prepare('SELECT COUNT(*) c FROM published_arts').get() as any).c, 1);
  assert.strictEqual((db.prepare('SELECT sha FROM published_arts').get() as any).sha, 'abc');
});

test('gallery migration (v3) creates its tables and backfills the old published art', () => {
  assert.ok(db.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'gallery_arts'`).get());
  assert.ok(db.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'gallery_likes'`).get());
  const gcols = (db.prepare('PRAGMA table_info(gallery_arts)').all() as { name: string }[]).map(c => c.name);
  assert.ok(!gcols.includes('x_url'), 'x_url stays on published_arts only');
  const g = db.prepare('SELECT published_id, sha, url, file_id FROM gallery_arts').all() as any[];
  assert.strictEqual(g.length, 1);
  assert.strictEqual(g[0].sha, 'abc');
  assert.strictEqual(g[0].url, 'https://t.me/c/1/42');
  assert.strictEqual(g[0].file_id, '');
  const likeCols = (db.prepare('PRAGMA table_info(gallery_likes)').all() as { name: string }[]).map(c => c.name);
  assert.ok(likeCols.includes('user_key'));
  assert.ok(db.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'gallery_week_tops'`).get());
});

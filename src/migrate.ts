/**
 * Forward-only SQLite migrations. Each version runs once, inside a transaction.
 * Adding a column is skipped when it is already there, so a database created by the
 * current CREATE TABLE and an older one both end on the same schema without losing rows.
 */
import { db } from './db.ts';

db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);

export function columnExists(table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return rows.some(c => c.name === column);
}

function addColumn(table: string, column: string, ddl: string) {
  if (!columnExists(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}

function tableExists(name: string): boolean {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name);
}

const migrations: { version: number; name: string; up: () => void }[] = [
  {
    version: 1,
    name: 'published_arts_x_url_and_engagement',
    up() {
      if (!tableExists('published_arts')) return;
      addColumn('published_arts', 'x_url', `TEXT NOT NULL DEFAULT ''`);
      addColumn('published_arts', 'discord_message_id', `TEXT NOT NULL DEFAULT ''`);
      addColumn('published_arts', 'tg_views', `INTEGER`);
      addColumn('published_arts', 'tg_reactions', `INTEGER`);
      addColumn('published_arts', 'discord_reactions', `INTEGER`);
      addColumn('published_arts', 'stats_at', `INTEGER NOT NULL DEFAULT 0`);
      addColumn('published_arts', 'source', `TEXT NOT NULL DEFAULT 'api'`);
    },
  },
  {
    version: 2,
    name: 'art_inbox_and_publish_errors',
    up() {
      db.exec(`
        CREATE TABLE IF NOT EXISTS art_inbox (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          created_at INTEGER NOT NULL,
          sha TEXT NOT NULL,
          mime TEXT NOT NULL,
          ext TEXT NOT NULL,
          bytes BLOB,
          filename TEXT NOT NULL DEFAULT '',
          note TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL,
          run_at INTEGER,
          published_id INTEGER,
          error TEXT NOT NULL DEFAULT '',
          decided_at INTEGER,
          attempts INTEGER NOT NULL DEFAULT 0,
          next_try INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS publish_errors (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts INTEGER NOT NULL,
          sha TEXT NOT NULL DEFAULT '',
          stage TEXT NOT NULL,
          status INTEGER NOT NULL DEFAULT 0,
          error TEXT NOT NULL,
          art_id INTEGER
        );
        CREATE INDEX IF NOT EXISTS art_inbox_due ON art_inbox (status, run_at);
        CREATE INDEX IF NOT EXISTS publish_errors_ts ON publish_errors (ts);
        CREATE INDEX IF NOT EXISTS published_arts_ts ON published_arts (ts);
      `);
    },
  },
  {
    // Gallery (src/gallery.ts). The X link is not stored here: it is published_arts.x_url (v1).
    version: 3,
    name: 'gallery_arts_and_likes',
    up() {
      db.exec(`
        CREATE TABLE IF NOT EXISTS gallery_arts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          published_id INTEGER UNIQUE,
          file_id TEXT NOT NULL DEFAULT '',
          thumb_file_id TEXT NOT NULL DEFAULT '',
          thumb_px INTEGER NOT NULL DEFAULT 0,
          url TEXT NOT NULL DEFAULT '',
          sha TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          tags TEXT NOT NULL DEFAULT '[]',
          author_key TEXT NOT NULL DEFAULT '',
          author_name TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL DEFAULT '',
          caption TEXT NOT NULL DEFAULT '',
          hidden INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS gallery_likes (
          art_id INTEGER NOT NULL,
          user_id INTEGER NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (art_id, user_id)
        );
      `);
      // A gallery_arts made by an early build of the gallery branch: bring it to the same columns.
      addColumn('gallery_arts', 'thumb_file_id', `TEXT NOT NULL DEFAULT ''`);
      addColumn('gallery_arts', 'tags', `TEXT NOT NULL DEFAULT '[]'`);
      addColumn('gallery_arts', 'author_key', `TEXT NOT NULL DEFAULT ''`);
      addColumn('gallery_arts', 'author_name', `TEXT NOT NULL DEFAULT ''`);
      addColumn('gallery_arts', 'title', `TEXT NOT NULL DEFAULT ''`);
      addColumn('gallery_arts', 'caption', `TEXT NOT NULL DEFAULT ''`);
      addColumn('gallery_arts', 'hidden', `INTEGER NOT NULL DEFAULT 0`);
      // Such a table may also carry its own x_url: move it into published_arts.x_url where that is empty.
      if (columnExists('gallery_arts', 'x_url') && tableExists('published_arts') && columnExists('published_arts', 'x_url')) {
        db.exec(`
          UPDATE published_arts SET x_url = (
            SELECT g.x_url FROM gallery_arts g WHERE g.published_id = published_arts.id
          )
          WHERE x_url = '' AND EXISTS (
            SELECT 1 FROM gallery_arts g WHERE g.published_id = published_arts.id AND g.x_url != ''
          )
        `);
      }
      db.exec(`
        CREATE INDEX IF NOT EXISTS gallery_arts_created ON gallery_arts (created_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS gallery_likes_art ON gallery_likes (art_id);
      `);
    },
  },
  {
    version: 4,
    name: 'published_arts_claim_status',
    up() {
      if (!tableExists('published_arts')) return;
      addColumn('published_arts', 'status', `TEXT NOT NULL DEFAULT 'published'`);
      db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS published_arts_inflight ON published_arts (sha) WHERE status = 'publishing'`);
    },
  },
  {
    // Mini App profile. Unlock rows are (user_key, code) and are inserted with OR IGNORE,
    // so granting the same achievement again does not add a second row.
    version: 5,
    name: 'profile_achievement_unlocks',
    up() {
      db.exec(`
        CREATE TABLE IF NOT EXISTS achievements (
          user_key TEXT NOT NULL,
          code TEXT NOT NULL,
          ts INTEGER NOT NULL,
          PRIMARY KEY (user_key, code)
        );
      `);
      if (tableExists('gallery_likes')) {
        db.exec('CREATE INDEX IF NOT EXISTS gallery_likes_user ON gallery_likes (user_id, created_at)');
      }
    },
  },
  {
    // One row per published week. user_key lets a linked Discord like collapse into the Telegram person.
    version: 6,
    name: 'gallery_week_tops',
    up() {
      db.exec(`
        CREATE TABLE IF NOT EXISTS gallery_week_tops (
          week_key TEXT PRIMARY KEY,
          period_start INTEGER NOT NULL,
          period_end INTEGER NOT NULL,
          n INTEGER NOT NULL,
          arts_json TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL,
          tg_message_id INTEGER,
          tg_url TEXT NOT NULL DEFAULT '',
          x_status TEXT NOT NULL DEFAULT '',
          error TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          posted_at INTEGER
        );
      `);
      if (!tableExists('gallery_likes')) return;
      addColumn('gallery_likes', 'user_key', `TEXT NOT NULL DEFAULT ''`);
      db.exec(`UPDATE gallery_likes SET user_key = 'tg:' || user_id WHERE user_key = ''`);
      db.exec(`CREATE INDEX IF NOT EXISTS gallery_likes_created ON gallery_likes (created_at)`);
      db.exec(`CREATE INDEX IF NOT EXISTS gallery_likes_user_key ON gallery_likes (user_key)`);
    },
  },
  {
    // Version 20, not 7: it landed beside v6. Keep this number so the rows do not collide.
    version: 20,
    name: 'gallery_reactions_and_comments',
    up() {
      db.exec(`
        CREATE TABLE IF NOT EXISTS gallery_reactions (
          art_id INTEGER NOT NULL,
          user_id INTEGER NOT NULL,
          emoji TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (art_id, user_id, emoji)
        );
        CREATE TABLE IF NOT EXISTS gallery_comments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          art_id INTEGER NOT NULL,
          user_id INTEGER NOT NULL,
          author_name TEXT NOT NULL DEFAULT '',
          body TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS gallery_reactions_art ON gallery_reactions (art_id, emoji);
        CREATE INDEX IF NOT EXISTS gallery_comments_art ON gallery_comments (art_id, id DESC);
        CREATE INDEX IF NOT EXISTS gallery_comments_user_art ON gallery_comments (art_id, user_id, created_at);
      `);
    },
  },
  {
    // Art commissions from the Mini App. No payment. Open rows are status new|accepted.
    // Version 21: next free number after gallery_week_tops (6) and gallery reactions (20).
    version: 21,
    name: 'art_orders',
    up() {
      db.exec(`
        CREATE TABLE IF NOT EXISTS art_orders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          user_name TEXT NOT NULL DEFAULT '',
          kind TEXT NOT NULL,
          description TEXT NOT NULL,
          ref_url TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'accepted', 'rejected', 'done')),
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS art_orders_user_status ON art_orders (user_id, status);
        CREATE INDEX IF NOT EXISTS art_orders_status ON art_orders (status, id DESC);
      `);
    },
  },
  {
    // Mini App theme. v22: v6 is gallery_week_tops (already applied in production) and v21 is art_orders.
    // NULL means the user has not chosen yet (client keeps localStorage).
    // Values written by the API: auto | dark | light | quanty.
    version: 22,
    name: 'profile_theme',
    up() {
      if (!tableExists('profiles')) return;
      addColumn('profiles', 'theme', 'TEXT');
    },
  },
  {
    // Sharp gallery thumbnails. Until now publish stored Telegram's smallest PhotoSize (~90 px) as the
    // thumbnail, so the grid stretched a 90 px JPEG to ~540 device px. Those rows (thumb_px = 0, the size
    // was never recorded) drop their thumbnail id: /thumb then serves the largest size (file_id). New
    // publishes store a >= 640 px size with its thumb_px. No Telegram/Discord/X call, nothing is re-posted.
    version: 23,
    name: 'gallery_sharp_thumbs',
    up() {
      if (!tableExists('gallery_arts')) return;
      addColumn('gallery_arts', 'thumb_px', 'INTEGER NOT NULL DEFAULT 0');
      db.exec(`UPDATE gallery_arts SET thumb_file_id = '' WHERE thumb_px = 0 AND thumb_file_id != ''`);
    },
  },
  {
    // Discord server update: idea posts in #идеи-артов (👍 count per message) and the weekly
    // "art of the week" claim (one row per week, the row is the idempotency key).
    version: 24,
    name: 'discord_ideas_and_art_of_week',
    up() {
      db.exec(`
        CREATE TABLE IF NOT EXISTS dc_idea_posts (
          message_id TEXT PRIMARY KEY,
          idea_id INTEGER NOT NULL,
          channel_id TEXT NOT NULL DEFAULT '',
          likes INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS dc_idea_posts_idea ON dc_idea_posts (idea_id);
        CREATE TABLE IF NOT EXISTS dc_art_of_week (
          week_key TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          message_id TEXT NOT NULL DEFAULT '',
          winner_json TEXT NOT NULL DEFAULT '',
          error TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);
    },
  },
  {
    // Admin idea moderation (hide / restore). Also created by features.ts for a fresh database.
    version: 25,
    name: 'idea_hidden',
    up() {
      db.exec('CREATE TABLE IF NOT EXISTS idea_hidden (idea_id INTEGER PRIMARY KEY, hidden_at INTEGER NOT NULL)');
    },
  },
  {
    // DM subscribers from /start (username, name, source). features.ts also adds these for a fresh database.
    version: 26,
    name: 'subscriber_profile',
    up() {
      db.exec(`CREATE TABLE IF NOT EXISTS subscribers (
        user_id INTEGER PRIMARY KEY,
        created_at INTEGER NOT NULL,
        username TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT ''
      )`);
      addColumn('subscribers', 'username', "TEXT NOT NULL DEFAULT ''");
      addColumn('subscribers', 'name', "TEXT NOT NULL DEFAULT ''");
      addColumn('subscribers', 'source', "TEXT NOT NULL DEFAULT ''");
    },
  },
  {
    version: 27,
    name: 'published_arts_vk_url',
    up() {
      if (!tableExists('published_arts')) return;
      addColumn('published_arts', 'vk_url', `TEXT NOT NULL DEFAULT ''`);
    },
  },
  {
    version: 28,
    name: 'vk_backfill_and_art_caption',
    up() {
      if (tableExists('published_arts')) {
        addColumn('published_arts', 'caption', `TEXT NOT NULL DEFAULT ''`);
        addColumn('published_arts', 'vk_post_id', `INTEGER NOT NULL DEFAULT 0`);
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS vk_backfill (
          tg_message_id INTEGER PRIMARY KEY,
          published_id INTEGER,
          status TEXT NOT NULL,
          vk_post_id INTEGER NOT NULL DEFAULT 0,
          vk_url TEXT NOT NULL DEFAULT '',
          file_id TEXT NOT NULL DEFAULT '',
          caption TEXT NOT NULL DEFAULT '',
          error TEXT NOT NULL DEFAULT '',
          attempts INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS vk_post_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts INTEGER NOT NULL,
          published_id INTEGER,
          vk_post_id INTEGER NOT NULL DEFAULT 0,
          source TEXT NOT NULL DEFAULT 'live'
        );
        CREATE INDEX IF NOT EXISTS vk_post_log_ts ON vk_post_log (ts);
      `);
    },
  },
];

/** Apply any pending migrations. Safe to call more than once; already-applied versions are skipped. */
export function migrate() {
  const have = new Set((db.prepare('SELECT version FROM schema_migrations').all() as { version: number }[]).map(r => r.version));
  for (const m of migrations) {
    if (have.has(m.version)) continue;
    db.exec('BEGIN');
    try {
      m.up();
      db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(m.version, m.name);
      db.exec('COMMIT');
      have.add(m.version);
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}

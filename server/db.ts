import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type Database = DatabaseSync;

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS calendars (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#2f8f5f',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  type TEXT NOT NULL DEFAULT 'local' CHECK (type IN ('local', 'subscription')),
  source_url TEXT,
  refresh_minutes INTEGER NOT NULL DEFAULT 15,
  sync_token INTEGER NOT NULL DEFAULT 1,
  last_refresh_at INTEGER,
  last_refresh_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(user_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_calendars_user ON calendars(user_id);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
  resource TEXT NOT NULL,
  uid TEXT NOT NULL,
  etag TEXT NOT NULL,
  raw TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  dtstart_utc INTEGER NOT NULL,
  dtend_utc INTEGER NOT NULL,
  start_date TEXT,
  end_date TEXT,
  start_local TEXT,
  end_local TEXT,
  all_day INTEGER NOT NULL DEFAULT 0,
  tzid TEXT,
  recurring INTEGER NOT NULL DEFAULT 0,
  rrule TEXT,
  status TEXT NOT NULL DEFAULT 'CONFIRMED',
  sequence INTEGER NOT NULL DEFAULT 0,
  component_count INTEGER NOT NULL DEFAULT 1,
  last_modified INTEGER NOT NULL,
  change_seq INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(calendar_id, resource)
);
CREATE INDEX IF NOT EXISTS idx_events_calendar ON events(calendar_id, deleted);
CREATE INDEX IF NOT EXISTS idx_events_change ON events(calendar_id, change_seq);
CREATE INDEX IF NOT EXISTS idx_events_range ON events(calendar_id, dtstart_utc, dtend_utc);
CREATE INDEX IF NOT EXISTS idx_events_uid ON events(calendar_id, uid);
`;

interface Migration {
  version: number;
  name: string;
  apply: (db: Database) => void;
}

const MIGRATIONS: Migration[] = [
  {
    version: 2,
    name: 'calendar sort order',
    apply(db) {
      db.exec(`ALTER TABLE calendars ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0`);
      const calendars = db
        .prepare('SELECT id, user_id FROM calendars ORDER BY user_id, created_at ASC, name ASC')
        .all() as unknown as { id: string; user_id: number }[];
      const counters = new Map<number, number>();
      const update = db.prepare('UPDATE calendars SET sort_order = ? WHERE id = ?');
      for (const calendar of calendars) {
        const index = counters.get(calendar.user_id) ?? 0;
        update.run(index, calendar.id);
        counters.set(calendar.user_id, index + 1);
      }
    },
  },
  {
    version: 3,
    name: 'event reminder minutes',
    apply(db) {
      db.exec(`ALTER TABLE events ADD COLUMN reminder_minutes INTEGER`);
    },
  },
  {
    version: 4,
    name: 'user avatar color',
    apply(db) {
      db.exec(`ALTER TABLE users ADD COLUMN avatar_color TEXT`);
    },
  },
  {
    version: 5,
    name: 'api tokens for mcp',
    apply(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS api_tokens (
          id TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          token_prefix TEXT NOT NULL,
          scope TEXT NOT NULL DEFAULT 'read_write' CHECK (scope IN ('read', 'read_write')),
          last_used_at INTEGER,
          expires_at INTEGER,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens(user_id);
      `);
    },
  },
  {
    version: 6,
    name: 'api token calendar allowlist',
    apply(db) {
      db.exec(`ALTER TABLE api_tokens ADD COLUMN calendar_ids TEXT`);
    },
  },
];

function schemaVersion(db: Database): number {
  const row = db.prepare('PRAGMA user_version').get() as Record<string, unknown>;
  return Number(row?.user_version ?? 0);
}

function migrate(db: Database): void {
  let current = schemaVersion(db);
  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      migration.apply(db);
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec('COMMIT');
      current = migration.version;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}

export function openDatabase(dataDir: string): Database {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(dataDir, 0o700);
    } catch {
      // best effort: directory may be owned by another user
    }
  }
  const db = new DatabaseSync(path.join(dataDir, 'demeter.db'));
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

export function closeDatabase(db: Database): void {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {
    // read-only or already closed: checkpoint not possible
  }
  try {
    db.close();
  } catch {
    // already closed
  }
}

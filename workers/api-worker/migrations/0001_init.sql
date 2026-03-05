-- DevDrop schema
-- Run: npm run db:migrate (local) or npm run db:migrate:remote (production)

CREATE TABLE IF NOT EXISTS drops (
  id TEXT PRIMARY KEY,
  token TEXT UNIQUE NOT NULL,
  r2_key TEXT NOT NULL,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  download_count INTEGER DEFAULT 0,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER NULL
);

CREATE INDEX IF NOT EXISTS idx_drops_token ON drops(token);
CREATE INDEX IF NOT EXISTS idx_drops_expires_at ON drops(expires_at);
CREATE INDEX IF NOT EXISTS idx_drops_deleted_at ON drops(deleted_at);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  drop_id TEXT NOT NULL,
  type TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (drop_id) REFERENCES drops(id)
);

CREATE INDEX IF NOT EXISTS idx_events_drop_id ON events(drop_id);

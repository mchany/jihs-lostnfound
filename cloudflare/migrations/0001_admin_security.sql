-- Case B: not applied remotely. Administrator tables now live in ADMIN_DB.
-- Apply once, only after reviewing the live schema and obtaining approval.
ALTER TABLE posts ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN hidden_at TEXT;
ALTER TABLE post_comments ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
ALTER TABLE post_comments ADD COLUMN hidden_at TEXT;

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS posts_hidden_created_idx ON posts (hidden, created_at);

-- Apply once, only after reviewing the live schema and obtaining approval.
ALTER TABLE posts ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN hidden_at TEXT;
ALTER TABLE post_comments ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
ALTER TABLE post_comments ADD COLUMN hidden_at TEXT;

CREATE TABLE admin_actions (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL CHECK (action IN ('hide', 'unhide', 'delete', 'force_delete', 'login_success', 'login_failed')),
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE admin_totp_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_step INTEGER NOT NULL
);
INSERT OR IGNORE INTO admin_totp_state (id, last_step) VALUES (1, 0);

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS posts_hidden_created_idx ON posts (hidden, created_at);

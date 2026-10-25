CREATE TABLE IF NOT EXISTS admin_actions (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL CHECK (action IN ('hide', 'unhide', 'delete', 'force_delete', 'login_success', 'login_failed')),
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('pending', 'ok', 'failed')),
  actor_id TEXT NOT NULL DEFAULT 'admin',
  event_type TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_totp_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_step INTEGER NOT NULL
);
INSERT OR IGNORE INTO admin_totp_state (id, last_step) VALUES (1, 0);

CREATE TABLE IF NOT EXISTS admin_rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS admin_actions_created_idx ON admin_actions (created_at);

CREATE TABLE IF NOT EXISTS admin_accounts (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  credential_id TEXT NOT NULL UNIQUE,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_iterations INTEGER NOT NULL CHECK (password_iterations = 100000),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  auth_version INTEGER NOT NULL DEFAULT 1 CHECK (auth_version > 0),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_identity_totp_state (
  credential_id TEXT PRIMARY KEY,
  last_step INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_registration_tickets (
  credential_id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS admin_actions_actor_created_idx ON admin_actions (actor_id, created_at);

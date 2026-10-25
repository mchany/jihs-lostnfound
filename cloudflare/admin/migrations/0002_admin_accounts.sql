-- Apply to ADMIN_DB once, before the new administrator code is deployed.
-- Existing credentials, singleton TOTP step, audit rows, and limits are retained.
ALTER TABLE admin_actions ADD COLUMN actor_id TEXT NOT NULL DEFAULT 'admin';
ALTER TABLE admin_actions ADD COLUMN event_type TEXT NOT NULL DEFAULT '';

CREATE TABLE admin_accounts (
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

CREATE TABLE admin_identity_totp_state (
  credential_id TEXT PRIMARY KEY,
  last_step INTEGER NOT NULL
);

CREATE TABLE admin_registration_tickets (
  credential_id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX admin_actions_actor_created_idx ON admin_actions (actor_id, created_at);

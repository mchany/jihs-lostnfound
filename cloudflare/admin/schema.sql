CREATE TABLE IF NOT EXISTS admin_actions (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL CHECK (action IN ('hide', 'unhide', 'delete', 'force_delete', 'login_success', 'login_failed')),
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('pending', 'ok', 'failed')),
  actor_id TEXT NOT NULL DEFAULT 'admin',
  event_type TEXT NOT NULL DEFAULT '',
  target_text TEXT,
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
-- Apply once to ADMIN_DB before deploying the activity-log code.
-- Existing accounts, OTP state, limits, and audit rows are retained.


CREATE TABLE admin_audit_events (
  id TEXT PRIMARY KEY NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('hide', 'unhide', 'delete', 'force_delete', 'login', 'logout')),
  actor_id TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('admin', 'post', 'comment')),
  target_id TEXT NOT NULL,
  target_text TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX admin_audit_events_created_idx ON admin_audit_events (created_at DESC, id DESC);

CREATE TABLE admin_session_revocations (
  session_id TEXT PRIMARY KEY NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

-- Historical deleted text cannot be recovered; retain NULL instead of guessing.
INSERT INTO admin_audit_events (id, event_type, actor_id, target_type, target_id, target_text, created_at)
SELECT id, CASE WHEN action = 'login_success' THEN 'login' ELSE action END,
  actor_id, target_type, target_id, target_text, created_at
FROM admin_actions WHERE status = 'ok' AND (
  (action IN ('hide', 'unhide', 'delete', 'force_delete') AND target_type IN ('post', 'comment'))
  OR (action = 'login_success' AND event_type IN ('', 'password_login', 'registration_complete'))
);

CREATE TRIGGER admin_audit_events_no_update BEFORE UPDATE ON admin_audit_events
BEGIN SELECT RAISE(ABORT, 'Activity logs are immutable'); END;
CREATE TRIGGER admin_audit_events_no_delete BEFORE DELETE ON admin_audit_events
BEGIN SELECT RAISE(ABORT, 'Activity logs are immutable'); END;
-- INSERT OR REPLACE must not bypass DELETE triggers when recursive_triggers is off.
CREATE TRIGGER admin_audit_events_no_replace BEFORE INSERT ON admin_audit_events
WHEN EXISTS (SELECT 1 FROM admin_audit_events WHERE id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'Activity logs are immutable'); END;

-- Only the server's one-way pending -> ok/failed completion is mutable.
CREATE TRIGGER admin_actions_no_delete BEFORE DELETE ON admin_actions
BEGIN SELECT RAISE(ABORT, 'Audit records cannot be deleted'); END;
CREATE TRIGGER admin_actions_no_replace BEFORE INSERT ON admin_actions
WHEN EXISTS (SELECT 1 FROM admin_actions WHERE id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'Audit records cannot be replaced'); END;
CREATE TRIGGER admin_actions_guard_update BEFORE UPDATE ON admin_actions
WHEN OLD.status <> 'pending' OR NEW.status NOT IN ('ok', 'failed') OR NOT (
  NEW.id IS OLD.id AND NEW.action IS OLD.action AND NEW.target_type IS OLD.target_type
  AND NEW.target_id IS OLD.target_id AND NEW.actor_id IS OLD.actor_id
  AND NEW.event_type IS OLD.event_type AND NEW.target_text IS OLD.target_text
  AND NEW.created_at IS OLD.created_at
)
BEGIN SELECT RAISE(ABORT, 'Audit records are immutable except pending completion'); END;

CREATE TRIGGER admin_actions_activity_insert AFTER INSERT ON admin_actions
WHEN NEW.status = 'ok' AND (
  (NEW.action IN ('hide', 'unhide', 'delete', 'force_delete') AND NEW.target_type IN ('post', 'comment'))
  OR (NEW.action = 'login_success' AND NEW.event_type IN ('', 'password_login', 'registration_complete'))
)
BEGIN
  INSERT INTO admin_audit_events (id, event_type, actor_id, target_type, target_id, target_text, created_at)
  VALUES (NEW.id, CASE WHEN NEW.action = 'login_success' THEN 'login' ELSE NEW.action END,
    NEW.actor_id, NEW.target_type, NEW.target_id, NEW.target_text, NEW.created_at);
END;

CREATE TRIGGER admin_actions_activity_complete AFTER UPDATE OF status ON admin_actions
WHEN OLD.status <> 'ok' AND NEW.status = 'ok'
  AND NEW.action IN ('hide', 'unhide', 'delete', 'force_delete') AND NEW.target_type IN ('post', 'comment')
BEGIN
  INSERT INTO admin_audit_events (id, event_type, actor_id, target_type, target_id, target_text, created_at)
  VALUES (NEW.id, NEW.action, NEW.actor_id, NEW.target_type, NEW.target_id, NEW.target_text, NEW.created_at);
END;
-- Apply once to ADMIN_DB before deploying session-expiry logging.
-- Only pending session identifiers, actor IDs and expiry times are stored.
-- Existing sessions cannot be reconstructed and are not backfilled.
CREATE TABLE admin_session_expiries (
  session_id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL UNIQUE,
  actor_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX admin_session_expiries_time_idx ON admin_session_expiries (expires_at);

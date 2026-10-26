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

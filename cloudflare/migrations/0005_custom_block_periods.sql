-- Apply once to the cookie-block content DB (after 0004), before deploying.
-- Preserve existing block IDs, exact expirations and immutable audit events.
DROP TRIGGER user_blocks_audit_insert;
DROP TRIGGER user_blocks_audit_update;
ALTER TABLE user_block_events ADD COLUMN reason TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500);
ALTER TABLE user_blocks RENAME TO user_blocks_previous_periods;

CREATE TABLE user_blocks (
  token TEXT PRIMARY KEY NOT NULL CHECK (length(token) = 81
    AND substr(token, 1, 17) = 'cookie-author:v1:' AND substr(token, 18) NOT GLOB '*[^0-9a-f]*'),
  id TEXT NOT NULL UNIQUE,
  duration TEXT NOT NULL CHECK (duration = 'permanent'
    OR (duration = printf('%dd', CAST(duration AS INTEGER)) AND CAST(duration AS INTEGER) BETWEEN 1 AND 36500)),
  expires_at INTEGER,
  actor_id TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('post', 'comment')),
  target_id TEXT NOT NULL,
  target_text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  reason TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
  CHECK ((duration = 'permanent' AND expires_at IS NULL)
    OR (duration <> 'permanent' AND expires_at IS NOT NULL AND typeof(expires_at) = 'integer'))
);
-- No new audit event for a schema migration; old missing reasons remain NULL.
INSERT INTO user_blocks (token,id,duration,expires_at,actor_id,target_type,target_id,target_text,created_at)
  SELECT token,id,duration,expires_at,actor_id,target_type,target_id,target_text,created_at FROM user_blocks_previous_periods;
DROP TABLE user_blocks_previous_periods;

CREATE TRIGGER user_blocks_audit_insert AFTER INSERT ON user_blocks
BEGIN
  INSERT INTO user_block_events (id, token, duration, expires_at, actor_id, target_type, target_id, target_text, created_at, reason)
  VALUES (NEW.id, NEW.token, NEW.duration, NEW.expires_at, NEW.actor_id, NEW.target_type, NEW.target_id, NEW.target_text, NEW.created_at, NEW.reason);
END;
CREATE TRIGGER user_blocks_audit_update AFTER UPDATE ON user_blocks
BEGIN
  INSERT INTO user_block_events (id, token, duration, expires_at, actor_id, target_type, target_id, target_text, created_at, reason)
  VALUES (NEW.id, NEW.token, NEW.duration, NEW.expires_at, NEW.actor_id, NEW.target_type, NEW.target_id, NEW.target_text, NEW.created_at, NEW.reason);
END;

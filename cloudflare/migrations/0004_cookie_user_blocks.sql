-- Apply AFTER 0003, before deploying cookie-based author blocking.
-- IP HMACs cannot be mapped to anonymous cookies. Retain them for history only.
DROP TRIGGER user_blocks_audit_insert;
DROP TRIGGER user_blocks_audit_update;
ALTER TABLE user_blocks RENAME TO retired_hmac_user_blocks;

CREATE TABLE user_blocks (
  token TEXT PRIMARY KEY NOT NULL CHECK (length(token) = 81
    AND substr(token, 1, 17) = 'cookie-author:v1:' AND substr(token, 18) NOT GLOB '*[^0-9a-f]*'),
  id TEXT NOT NULL UNIQUE,
  duration TEXT NOT NULL CHECK (duration IN ('1d', '7d', 'permanent')),
  expires_at INTEGER,
  actor_id TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('post', 'comment')),
  target_id TEXT NOT NULL,
  target_text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK ((duration = 'permanent' AND expires_at IS NULL)
    OR (duration IN ('1d', '7d') AND expires_at IS NOT NULL AND typeof(expires_at) = 'integer'))
);
-- Immutable user_block_events is shared historical audit data; do not rewrite it.
CREATE TRIGGER user_blocks_audit_insert AFTER INSERT ON user_blocks
BEGIN
  INSERT INTO user_block_events (id, token, duration, expires_at, actor_id, target_type, target_id, target_text, created_at)
  VALUES (NEW.id, NEW.token, NEW.duration, NEW.expires_at, NEW.actor_id, NEW.target_type, NEW.target_id, NEW.target_text, NEW.created_at);
END;
CREATE TRIGGER user_blocks_audit_update AFTER UPDATE ON user_blocks
BEGIN
  INSERT INTO user_block_events (id, token, duration, expires_at, actor_id, target_type, target_id, target_text, created_at)
  VALUES (NEW.id, NEW.token, NEW.duration, NEW.expires_at, NEW.actor_id, NEW.target_type, NEW.target_id, NEW.target_text, NEW.created_at);
END;
-- Existing HMAC author values are retained as historical metadata. Code accepts
-- only the cookie-author:v1: format for new blocks; never attribute an old author
-- to a viewer, password editor or reporter during this transition.

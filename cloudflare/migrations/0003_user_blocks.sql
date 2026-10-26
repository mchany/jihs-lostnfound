-- Apply to the content DB before deploying the global block middleware.
-- Legacy authors cannot be recovered from password/report HMACs.
ALTER TABLE posts ADD COLUMN author_token TEXT;
ALTER TABLE post_comments ADD COLUMN author_token TEXT;

CREATE TABLE user_blocks (
  token TEXT PRIMARY KEY NOT NULL CHECK (length(token) = 91 AND token GLOB 'public-password:v1:network:*'),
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
-- No content FK: deleting the source post/comment must not lift a block.
CREATE TABLE user_block_events (
  id TEXT PRIMARY KEY NOT NULL,
  token TEXT NOT NULL,
  duration TEXT NOT NULL,
  expires_at INTEGER,
  actor_id TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_text TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX user_block_events_created_idx ON user_block_events (created_at DESC, id DESC);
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
CREATE TRIGGER user_block_events_no_update BEFORE UPDATE ON user_block_events
BEGIN SELECT RAISE(ABORT, 'Block events are immutable'); END;
CREATE TRIGGER user_block_events_no_delete BEFORE DELETE ON user_block_events
BEGIN SELECT RAISE(ABORT, 'Block events are immutable'); END;
CREATE TRIGGER user_block_events_no_replace BEFORE INSERT ON user_block_events
WHEN EXISTS (SELECT 1 FROM user_block_events WHERE id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'Block events are immutable'); END;

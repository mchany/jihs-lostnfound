CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('lost', 'found')),
  item TEXT NOT NULL,
  location TEXT NOT NULL,
  storage TEXT NOT NULL DEFAULT '',
  simple_description TEXT NOT NULL,
  detailed_description TEXT NOT NULL DEFAULT '',
  nickname TEXT NOT NULL,
  photo TEXT NOT NULL DEFAULT '',
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0,
  resolved_at TEXT,
  found_date TEXT NOT NULL DEFAULT '',
  found_time TEXT NOT NULL DEFAULT '',
  lost_date TEXT NOT NULL DEFAULT '',
  lost_time TEXT NOT NULL DEFAULT '',
  hidden INTEGER NOT NULL DEFAULT 0,
  hidden_at TEXT,
  report_count INTEGER NOT NULL DEFAULT 0 CHECK (report_count >= 0),
  report_hidden INTEGER NOT NULL DEFAULT 0 CHECK (report_hidden IN (0, 1)),
  author_token TEXT
);

CREATE TABLE IF NOT EXISTS post_comments (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  nickname TEXT NOT NULL,
  content TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  hidden_at TEXT,
  report_count INTEGER NOT NULL DEFAULT 0 CHECK (report_count >= 0),
  report_hidden INTEGER NOT NULL DEFAULT 0 CHECK (report_hidden IN (0, 1)),
  author_token TEXT
);

CREATE INDEX IF NOT EXISTS post_comments_post_created_idx
  ON post_comments (post_id, created_at);

CREATE TABLE IF NOT EXISTS post_image_cleanup_queue (
  post_id TEXT PRIMARY KEY,
  object_key TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS posts_hidden_created_idx ON posts (hidden, created_at);
CREATE INDEX IF NOT EXISTS posts_photo_idx ON posts (photo);

CREATE TABLE photo_cleanup_queue (
  photo TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX photo_cleanup_queue_created_idx ON photo_cleanup_queue (created_at, photo);

CREATE TRIGGER posts_queue_replaced_photo AFTER UPDATE OF photo ON posts
WHEN OLD.photo GLOB '/uploads/*' AND OLD.photo <> NEW.photo
BEGIN
  INSERT OR IGNORE INTO photo_cleanup_queue (photo, created_at)
  VALUES (OLD.photo, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER posts_queue_deleted_photo AFTER DELETE ON posts
WHEN OLD.photo GLOB '/uploads/*'
BEGIN
  INSERT OR IGNORE INTO photo_cleanup_queue (photo, created_at)
  VALUES (OLD.photo, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TABLE content_reports (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  comment_id TEXT REFERENCES post_comments(id) ON DELETE CASCADE,
  reporter_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dismissed')),
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX content_reports_reporter_idx ON content_reports (post_id, COALESCE(comment_id, ''), reporter_hash);
CREATE INDEX content_reports_comment_idx ON content_reports (comment_id);
CREATE INDEX posts_report_queue_idx ON posts (created_at DESC, id DESC) WHERE report_count > 0;
CREATE INDEX comments_report_queue_idx ON post_comments (created_at DESC, id DESC) WHERE report_count > 0;

-- One INSERT commits the report and its review count atomically.
CREATE TRIGGER content_reports_post_insert AFTER INSERT ON content_reports WHEN NEW.comment_id IS NULL
BEGIN
  UPDATE posts SET report_count = report_count + 1 WHERE id = NEW.post_id;
END;
CREATE TRIGGER content_reports_comment_insert AFTER INSERT ON content_reports WHEN NEW.comment_id IS NOT NULL
BEGIN
  UPDATE post_comments SET report_count = report_count + 1
  WHERE id = NEW.comment_id AND post_id = NEW.post_id;
END;
-- Keep deduplication history after review; dismissed reporters cannot report again.
CREATE TRIGGER posts_reports_review AFTER UPDATE OF report_count ON posts
WHEN NEW.report_count = 0 AND OLD.report_count > 0
BEGIN UPDATE content_reports SET status = 'dismissed' WHERE post_id = NEW.id AND comment_id IS NULL AND status = 'pending'; END;
CREATE TRIGGER comments_reports_review AFTER UPDATE OF report_count ON post_comments
WHEN NEW.report_count = 0 AND OLD.report_count > 0
BEGIN UPDATE content_reports SET status = 'dismissed' WHERE comment_id = NEW.id AND status = 'pending'; END;

-- Cookie-based author blocks. Existing databases use versioned migrations.
-- No content FK: deleting a source post/comment must not lift its author block.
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
CREATE TABLE user_block_events (
  id TEXT PRIMARY KEY NOT NULL,
  token TEXT NOT NULL,
  duration TEXT NOT NULL,
  expires_at INTEGER,
  actor_id TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  reason TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500)
);
CREATE INDEX user_block_events_created_idx ON user_block_events (created_at DESC, id DESC);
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
CREATE TRIGGER user_block_events_no_update BEFORE UPDATE ON user_block_events
BEGIN SELECT RAISE(ABORT, 'Block events are immutable'); END;
CREATE TRIGGER user_block_events_no_delete BEFORE DELETE ON user_block_events
BEGIN SELECT RAISE(ABORT, 'Block events are immutable'); END;
CREATE TRIGGER user_block_events_no_replace BEFORE INSERT ON user_block_events
WHEN EXISTS (SELECT 1 FROM user_block_events WHERE id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'Block events are immutable'); END;

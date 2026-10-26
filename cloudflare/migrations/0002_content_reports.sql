-- Apply once to DB. Existing content, credentials and manual visibility survive.
ALTER TABLE posts ADD COLUMN report_count INTEGER NOT NULL DEFAULT 0 CHECK (report_count >= 0);
ALTER TABLE posts ADD COLUMN report_hidden INTEGER NOT NULL DEFAULT 0 CHECK (report_hidden IN (0, 1));
ALTER TABLE post_comments ADD COLUMN report_count INTEGER NOT NULL DEFAULT 0 CHECK (report_count >= 0);
ALTER TABLE post_comments ADD COLUMN report_hidden INTEGER NOT NULL DEFAULT 0 CHECK (report_hidden IN (0, 1));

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

-- One INSERT commits the report, count, and third-report hiding atomically.
CREATE TRIGGER content_reports_post_insert AFTER INSERT ON content_reports WHEN NEW.comment_id IS NULL
BEGIN
  UPDATE posts SET report_count = report_count + 1,
    report_hidden = CASE WHEN report_count + 1 >= 3 AND hidden = 0 THEN 1 ELSE report_hidden END,
    hidden_at = CASE WHEN report_count + 1 >= 3 AND hidden = 0 THEN NEW.created_at ELSE hidden_at END,
    hidden = CASE WHEN report_count + 1 >= 3 THEN 1 ELSE hidden END
  WHERE id = NEW.post_id;
END;
CREATE TRIGGER content_reports_comment_insert AFTER INSERT ON content_reports WHEN NEW.comment_id IS NOT NULL
BEGIN
  UPDATE post_comments SET report_count = report_count + 1,
    report_hidden = CASE WHEN report_count + 1 >= 3 AND hidden = 0 THEN 1 ELSE report_hidden END,
    hidden_at = CASE WHEN report_count + 1 >= 3 AND hidden = 0 THEN NEW.created_at ELSE hidden_at END,
    hidden = CASE WHEN report_count + 1 >= 3 THEN 1 ELSE hidden END
  WHERE id = NEW.comment_id AND post_id = NEW.post_id;
END;
-- Keep deduplication history after review; dismissed reporters cannot report again.
CREATE TRIGGER posts_reports_review AFTER UPDATE OF report_count ON posts
WHEN NEW.report_count = 0 AND OLD.report_count > 0
BEGIN UPDATE content_reports SET status = 'dismissed' WHERE post_id = NEW.id AND comment_id IS NULL AND status = 'pending'; END;
CREATE TRIGGER comments_reports_review AFTER UPDATE OF report_count ON post_comments
WHEN NEW.report_count = 0 AND OLD.report_count > 0
BEGIN UPDATE content_reports SET status = 'dismissed' WHERE comment_id = NEW.id AND status = 'pending'; END;

-- Keep historical visibility and reporter deduplication while changing new reports.
DROP TRIGGER content_reports_post_insert;
DROP TRIGGER content_reports_comment_insert;

CREATE TRIGGER content_reports_post_insert AFTER INSERT ON content_reports WHEN NEW.comment_id IS NULL
BEGIN
  UPDATE posts SET report_count = report_count + 1 WHERE id = NEW.post_id;
END;

CREATE TRIGGER content_reports_comment_insert AFTER INSERT ON content_reports WHEN NEW.comment_id IS NOT NULL
BEGIN
  UPDATE post_comments SET report_count = report_count + 1
  WHERE id = NEW.comment_id AND post_id = NEW.post_id;
END;

CREATE INDEX IF NOT EXISTS posts_photo_idx ON posts (photo);

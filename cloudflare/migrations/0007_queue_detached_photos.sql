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

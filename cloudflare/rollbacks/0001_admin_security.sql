-- Separate approval required. Remove only the new content visibility schema.
DROP INDEX IF EXISTS posts_hidden_created_idx;
ALTER TABLE post_comments DROP COLUMN hidden_at;
ALTER TABLE post_comments DROP COLUMN hidden;
ALTER TABLE posts DROP COLUMN hidden_at;
ALTER TABLE posts DROP COLUMN hidden;
-- Preserve the general rate_limits table, including any unrelated users.

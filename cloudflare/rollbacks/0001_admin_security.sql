-- Never apply automatically. Requires separate approval after checking ownership.
-- Disable the admin deployment first. This removes its audit/replay/limit state.
DROP INDEX IF EXISTS posts_hidden_created_idx;
ALTER TABLE post_comments DROP COLUMN hidden_at;
ALTER TABLE post_comments DROP COLUMN hidden;
ALTER TABLE posts DROP COLUMN hidden_at;
ALTER TABLE posts DROP COLUMN hidden;
DROP TABLE admin_totp_state;
DROP TABLE admin_actions;
-- Include this DROP only if 0001 created rate_limits and no other code uses it.
-- It was absent during the initial remote inspection on 2026-10-25.
DROP TABLE rate_limits;

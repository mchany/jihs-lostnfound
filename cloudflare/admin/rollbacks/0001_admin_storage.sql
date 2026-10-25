-- Separate approval required. Only for the tables introduced by admin 0001.
-- Disable administrator requests first; audit, replay and lock state will be lost.
DROP INDEX IF EXISTS admin_actions_created_idx;
DROP TABLE admin_rate_limits;
DROP TABLE admin_totp_state;
DROP TABLE admin_actions;

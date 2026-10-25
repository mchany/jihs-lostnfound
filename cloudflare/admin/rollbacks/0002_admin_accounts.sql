-- Reference only. Prefer a code rollback while retaining the additive schema.
-- This destroys newly registered accounts/tickets/identity steps. Separate approval required.
DROP INDEX IF EXISTS admin_actions_actor_created_idx;
DROP TABLE IF EXISTS admin_registration_tickets;
DROP TABLE IF EXISTS admin_identity_totp_state;
DROP TABLE IF EXISTS admin_accounts;
ALTER TABLE admin_actions DROP COLUMN event_type;
ALTER TABLE admin_actions DROP COLUMN actor_id;

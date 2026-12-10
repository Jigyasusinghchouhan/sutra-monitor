-- Web Push (installable PWA notifications): a per-device subscription store and the 'web_push' notification channel kind.
-- Each row is one browser/device of one user. The push endpoint and both keys are secrets (the endpoint URL alone lets anyone
-- who learns it send to that device), so all three are AES-256-GCM ciphertexts (MONITOR_ENCRYPTION_KEY); only a SHA-256 of the
-- endpoint is kept in clear for de-duplication. A 'web_push' channel (target is the literal text 'devices') fans an incident
-- notification out to every stored subscription. Rows are deleted when the push service answers 404/410 (subscription expired).
-- Only widens CHECK constraints (051 and 061 are untouched), keeping every existing kind.
-- Rollback: DELETE FROM notification_channels WHERE kind = 'web_push'; DELETE FROM notifications WHERE channel = 'web_push';
--           DROP TABLE push_subscriptions; then restore the constraints from 061_google_chat_email_channels.sql.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id           UUID NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  endpoint_hash      TEXT NOT NULL UNIQUE,
  endpoint_ciphertext TEXT NOT NULL,
  p256dh_ciphertext  TEXT NOT NULL,
  auth_ciphertext    TEXT NOT NULL,
  user_agent         TEXT CHECK (user_agent IS NULL OR length(user_agent) <= 300),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_success_at    TIMESTAMPTZ,
  last_error         TEXT
);
CREATE INDEX IF NOT EXISTS push_subscriptions_admin_idx ON push_subscriptions (admin_id);

ALTER TABLE notification_channels DROP CONSTRAINT IF EXISTS notification_channels_kind_check;
ALTER TABLE notification_channels ADD CONSTRAINT notification_channels_kind_check
  CHECK (kind IN ('slack', 'teams_webhook', 'pagerduty', 'webhook', 'google_chat', 'email', 'web_push'));
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_channel_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_channel_check
  CHECK (channel IN ('teams', 'smtp', 'dashboard', 'power_automate', 'email_user', 'teams_user', 'slack', 'teams_webhook', 'pagerduty', 'webhook', 'google_chat', 'email', 'web_push'));

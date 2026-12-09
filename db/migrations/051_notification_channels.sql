-- Extra notification channels beyond Teams / e-mail / Power Automate: Slack (incoming webhook), Microsoft Teams (webhook),
-- PagerDuty (Events API v2) and a generic HMAC-signed webhook. Several channels of each kind may exist.
-- target_ciphertext holds the webhook URL (slack / teams_webhook / webhook) or the PagerDuty routing key; signing_secret_ciphertext
-- holds the HMAC secret of a generic webhook. Both are encrypted with MONITOR_ENCRYPTION_KEY (AES-256-GCM) and never returned by the API.
-- policy_only = true: the channel gets nothing automatically, only what an escalation policy step sends to it (053).
-- Rollback: ALTER TABLE notifications DROP COLUMN channel_id; DROP TABLE notification_channels;
--           (and restore the previous notifications_channel_check from 041_alert_subscriptions.sql after deleting rows that use the new kinds)
CREATE TABLE IF NOT EXISTS notification_channels (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        TEXT NOT NULL CHECK (kind IN ('slack', 'teams_webhook', 'pagerduty', 'webhook')),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  target_ciphertext TEXT NOT NULL,
  signing_secret_ciphertext TEXT,
  enabled     BOOLEAN NOT NULL DEFAULT true,
  policy_only BOOLEAN NOT NULL DEFAULT false,
  created_by  UUID REFERENCES admins(id) ON DELETE SET NULL,
  updated_by  UUID REFERENCES admins(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS notification_channels_name_idx ON notification_channels (lower(name));

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS channel_id UUID REFERENCES notification_channels(id) ON DELETE SET NULL;
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_channel_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_channel_check
  CHECK (channel IN ('teams', 'smtp', 'dashboard', 'power_automate', 'email_user', 'teams_user', 'slack', 'teams_webhook', 'pagerduty', 'webhook'));
CREATE INDEX IF NOT EXISTS notifications_channel_id_idx ON notifications (channel_id) WHERE channel_id IS NOT NULL;

-- Google Chat (incoming webhook) and Email (own recipient list, sent through the app's built-in SMTP settings) as notification channel kinds.
-- For 'email', target_ciphertext holds the encrypted newline-separated recipient list; for 'google_chat' the encrypted webhook URL.
-- Only widens CHECK constraints (051 is untouched).
-- Rollback: DELETE FROM notification_channels WHERE kind IN ('google_chat', 'email') (cascades policy steps; notifications.channel_id -> NULL),
--           DELETE FROM notifications WHERE channel IN ('google_chat', 'email'), then restore the constraints from 051_notification_channels.sql.
ALTER TABLE notification_channels DROP CONSTRAINT IF EXISTS notification_channels_kind_check;
ALTER TABLE notification_channels ADD CONSTRAINT notification_channels_kind_check
  CHECK (kind IN ('slack', 'teams_webhook', 'pagerduty', 'webhook', 'google_chat', 'email'));
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_channel_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_channel_check
  CHECK (channel IN ('teams', 'smtp', 'dashboard', 'power_automate', 'email_user', 'teams_user', 'slack', 'teams_webhook', 'pagerduty', 'webhook', 'google_chat', 'email'));

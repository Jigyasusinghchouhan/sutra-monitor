-- Alert grouping: failure notifications are held for group_window_seconds after the incident opens so that several checks of the
-- same server failing together leave as ONE message (Teams, Slack and Teams-webhook channels). 0 = off (previous behaviour).
-- Rollback: ALTER TABLE notification_settings DROP COLUMN group_window_seconds;
ALTER TABLE notification_settings
  ADD COLUMN IF NOT EXISTS group_window_seconds INTEGER NOT NULL DEFAULT 0 CHECK (group_window_seconds BETWEEN 0 AND 3600);

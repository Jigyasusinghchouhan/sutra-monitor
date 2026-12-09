-- Explicit on/off switches for the Power Automate and Escalation (second Teams webhook) channels.
-- Off = nothing is queued for that channel (and anything already queued is discarded with reason 'channel_disabled'); the stored
-- URL is kept, so switching it back on needs no re-entry. Default on = unchanged behaviour for existing installs.
-- Rollback: ALTER TABLE notification_settings DROP COLUMN power_automate_enabled, DROP COLUMN escalation_enabled;
ALTER TABLE notification_settings
  ADD COLUMN IF NOT EXISTS power_automate_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS escalation_enabled BOOLEAN NOT NULL DEFAULT true;

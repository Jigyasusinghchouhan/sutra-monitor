-- Notification cooldown for flapping checks: after a check recovers, a new incident within the
-- cooldown window still gets recorded (for accurate history) but doesn't re-send Teams/SMTP/Power
-- Automate — separate from the existing "still open" reminder interval.
ALTER TABLE notification_settings ADD COLUMN IF NOT EXISTS flapping_cooldown_minutes INTEGER NOT NULL DEFAULT 0 CHECK (flapping_cooldown_minutes >= 0);

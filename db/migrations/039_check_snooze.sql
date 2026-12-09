-- F04 snooze: a snoozed check keeps collecting results, but while snoozed_until > now() the worker opens no new
-- incident for it and claims/queues no failure, reminder or escalation notification (recoveries still go out).
-- Unsnooze = both columns back to NULL. An expired snooze needs no cleanup: every reader compares with now().
ALTER TABLE checks ADD COLUMN IF NOT EXISTS snoozed_until TIMESTAMPTZ;
ALTER TABLE checks ADD COLUMN IF NOT EXISTS snoozed_by UUID REFERENCES admins(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS checks_snoozed_until_idx ON checks (snoozed_until) WHERE snoozed_until IS NOT NULL;

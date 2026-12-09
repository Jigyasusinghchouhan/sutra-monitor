-- Escalation: a second Teams webhook + delay, fired once per incident after it's gone too long
-- without being acknowledged. escalated_at prevents re-escalating the same incident repeatedly.
ALTER TABLE notification_settings ADD COLUMN IF NOT EXISTS escalation_teams_webhook_ciphertext TEXT;
ALTER TABLE notification_settings ADD COLUMN IF NOT EXISTS escalation_after_minutes INT NOT NULL DEFAULT 15;
ALTER TABLE incidents ADD COLUMN IF NOT EXISTS escalated_at TIMESTAMPTZ;

-- Public status page: opt a check in explicitly; the public endpoint only ever reads
-- is_public=true rows, so nothing shows up there by default.
ALTER TABLE checks ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT false;

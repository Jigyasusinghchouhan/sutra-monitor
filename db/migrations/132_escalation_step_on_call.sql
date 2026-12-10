-- An escalation step may target "whoever is on call on schedule X" instead of a fixed channel. Exactly one of channel_id /
-- oncall_schedule_id is set. The person is resolved when the step fires (worker), never stored.
-- Rollback: DELETE FROM escalation_steps WHERE channel_id IS NULL; ALTER TABLE escalation_steps DROP CONSTRAINT escalation_steps_target_check;
--           ALTER TABLE escalation_steps DROP COLUMN oncall_schedule_id; ALTER TABLE escalation_steps ALTER COLUMN channel_id SET NOT NULL;
ALTER TABLE escalation_steps ALTER COLUMN channel_id DROP NOT NULL;
ALTER TABLE escalation_steps ADD COLUMN IF NOT EXISTS oncall_schedule_id UUID REFERENCES on_call_schedules(id) ON DELETE CASCADE;
ALTER TABLE escalation_steps DROP CONSTRAINT IF EXISTS escalation_steps_target_check;
ALTER TABLE escalation_steps ADD CONSTRAINT escalation_steps_target_check CHECK ((channel_id IS NULL) <> (oncall_schedule_id IS NULL));

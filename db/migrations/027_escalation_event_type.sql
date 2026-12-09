-- Escalations reuse the existing 'teams' channel (routed to the escalation webhook instead of
-- the primary one by event_type), so only event_type needs a new allowed value.
ALTER TABLE notifications DROP CONSTRAINT notifications_event_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_event_type_check
  CHECK (event_type IN ('failure', 'recovery', 'reminder', 'escalation'));

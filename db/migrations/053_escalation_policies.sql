-- Escalation policies: an ordered list of steps, each = "notify this channel after N minutes". Step delay 0 fires as soon as the incident
-- opens; later steps fire only while the incident is still unacknowledged (status 'open').
-- server_id NULL = the default policy (at most one); a policy bound to a server overrides the default for that server's incidents (at most one per server).
-- Rollback: DROP TABLE escalation_steps; DROP TABLE escalation_policies;
CREATE TABLE IF NOT EXISTS escalation_policies (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  enabled    BOOLEAN NOT NULL DEFAULT true,
  server_id  UUID REFERENCES servers(id) ON DELETE CASCADE,
  created_by UUID REFERENCES admins(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS escalation_policies_one_per_server ON escalation_policies (server_id) WHERE server_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS escalation_policies_one_default ON escalation_policies ((true)) WHERE server_id IS NULL;
CREATE TABLE IF NOT EXISTS escalation_steps (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  policy_id     UUID NOT NULL REFERENCES escalation_policies(id) ON DELETE CASCADE,
  step_order    SMALLINT NOT NULL CHECK (step_order BETWEEN 1 AND 20),
  delay_minutes INTEGER NOT NULL CHECK (delay_minutes BETWEEN 0 AND 1440),
  channel_id    UUID NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
  UNIQUE (policy_id, step_order)
);

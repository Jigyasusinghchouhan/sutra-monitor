-- Remote commands for the agent: an admin requests a restart, the agent polls for and executes
-- its own pending commands on the next heartbeat, then reports the result back.
CREATE TABLE IF NOT EXISTS agent_commands (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  command_type TEXT NOT NULL CHECK (command_type IN ('restart_service', 'restart_container')),
  target TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
  requested_by UUID REFERENCES admins(id),
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  result_detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_agent_commands_pending ON agent_commands (server_id, status) WHERE status = 'pending';

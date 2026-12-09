-- On-demand log fetching for Services/Docker pages — same claim-before-execute pattern as
-- agent_commands (migration 029) so a failed report-back can't cause the agent to refetch forever,
-- though logs are read-only so that risk is much lower than restarts.
CREATE TABLE log_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id UUID NOT NULL REFERENCES servers(id),
  target_type TEXT NOT NULL CHECK (target_type IN ('systemd_service', 'systemd_timer', 'docker_container')),
  target TEXT NOT NULL,
  lines INT NOT NULL DEFAULT 150,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'done', 'failed')),
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  log_text TEXT,
  error_detail TEXT,
  requested_by UUID REFERENCES admins(id)
);
CREATE INDEX idx_log_requests_pending ON log_requests (server_id, status) WHERE status = 'pending';
-- Request rows are ephemeral (polled for a few seconds then abandoned) — nothing reads anything
-- older than this, so there's no reason to let the table grow unbounded.
CREATE INDEX idx_log_requests_requested_at ON log_requests (requested_at);

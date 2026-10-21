-- Monitor/agent health: the agent's own process CPU/RAM/uptime and its most recent collection
-- error, reported to the dashboard instead of only being visible in the agent's local logs.
ALTER TABLE servers
  ADD COLUMN IF NOT EXISTS agent_cpu_percent NUMERIC(5,2),
  ADD COLUMN IF NOT EXISTS agent_mem_mb INTEGER,
  ADD COLUMN IF NOT EXISTS agent_uptime_sec INTEGER,
  ADD COLUMN IF NOT EXISTS agent_last_error TEXT,
  ADD COLUMN IF NOT EXISTS agent_last_error_at TIMESTAMPTZ;

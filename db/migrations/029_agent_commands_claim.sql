-- Adds an atomic claim step before execution. Without this, if the agent's "done" report-back
-- ever fails (a deploy race, a network blip — confirmed happening in production: a restart command
-- got re-executed ~11 times in 90 seconds because the report-back kept 502ing during a deploy),
-- the command stays 'pending' forever and gets re-fetched and re-executed on every heartbeat.
-- 'in_progress' + claimed_at lets the agent mark a command claimed the moment it fetches it, and
-- lets a claim that's gone stale (agent crashed mid-execution) revert to 'pending' for a retry
-- instead of either being lost or looping forever.
ALTER TABLE agent_commands DROP CONSTRAINT agent_commands_status_check;
ALTER TABLE agent_commands ADD CONSTRAINT agent_commands_status_check
  CHECK (status IN ('pending', 'in_progress', 'done', 'failed'));
ALTER TABLE agent_commands ADD COLUMN claimed_at TIMESTAMPTZ;

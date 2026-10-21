-- Adds the systemd actions an admin can request from the dashboard (agent 0.5.0+): start, stop, reset-failed, daemon-reload.
-- Rollback: delete any such rows, then re-add the previous CHECK (restart_service, restart_container, restart_pm2).
ALTER TABLE agent_commands DROP CONSTRAINT IF EXISTS agent_commands_command_type_check;
ALTER TABLE agent_commands ADD CONSTRAINT agent_commands_command_type_check
  CHECK (command_type IN ('restart_service', 'restart_container', 'restart_pm2', 'start_service', 'stop_service', 'reset_failed_service', 'daemon_reload'));

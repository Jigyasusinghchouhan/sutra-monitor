-- PM2 process monitoring. PM2 keeps one daemon per OS user, so processes are keyed by (server, owner, name).
CREATE TABLE IF NOT EXISTS server_pm2_processes (
  server_id UUID NOT NULL REFERENCES servers(id),
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  pm_id INTEGER,
  pid INTEGER,
  status TEXT NOT NULL,
  restarts INTEGER NOT NULL DEFAULT 0,
  unstable_restarts INTEGER NOT NULL DEFAULT 0,
  started_at TIMESTAMPTZ,
  cpu_percent DOUBLE PRECISION,
  memory_bytes BIGINT,
  exec_mode TEXT,
  crash_looping BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (server_id, owner, name)
);

ALTER TABLE checks DROP CONSTRAINT IF EXISTS checks_check_type_check;
ALTER TABLE checks ADD CONSTRAINT checks_check_type_check
  CHECK (check_type IN ('website', 'systemd_service', 'systemd_timer', 'docker_container', 'aws_instance', 'celery_worker', 'agent_heartbeat', 'ssl', 'pm2_process'));

ALTER TABLE agent_commands DROP CONSTRAINT IF EXISTS agent_commands_command_type_check;
ALTER TABLE agent_commands ADD CONSTRAINT agent_commands_command_type_check
  CHECK (command_type IN ('restart_service', 'restart_container', 'restart_pm2'));

ALTER TABLE log_requests DROP CONSTRAINT IF EXISTS log_requests_target_type_check;
ALTER TABLE log_requests ADD CONSTRAINT log_requests_target_type_check
  CHECK (target_type IN ('systemd_service', 'systemd_timer', 'docker_container', 'pm2_process'));

-- pm2_process checks belong to a server, like the other agent-reported check types.
ALTER TABLE checks DROP CONSTRAINT IF EXISTS checks_check;
ALTER TABLE checks ADD CONSTRAINT checks_check
  CHECK (
    (check_type IN ('website', 'aws_instance', 'celery_worker', 'ssl') AND server_id IS NULL)
    OR (check_type IN ('systemd_service', 'systemd_timer', 'docker_container', 'agent_heartbeat', 'pm2_process') AND server_id IS NOT NULL)
  );

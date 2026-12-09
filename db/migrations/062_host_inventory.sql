-- Cross-platform host inventory (agent 0.7.0): Windows services, macOS launchd jobs, top processes, scheduled tasks/cron,
-- volumes, listening ports, network throughput and boot time. Windows/macOS inventories are stored here, NOT in
-- server_systemd_units, so nothing is mislabelled as systemd. Every table is overwritten/pruned on each heartbeat and
-- capped by the heartbeat route, so growth is bounded per server.
-- Rollback: DROP the six tables below, ALTER TABLE servers DROP COLUMN boot_time, and restore the previous checks constraints.

CREATE TABLE IF NOT EXISTS server_host_services (
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('windows_service', 'launchd_job')),
  name TEXT NOT NULL,
  display_name TEXT,
  state TEXT NOT NULL,
  start_type TEXT,
  pid INTEGER,
  last_exit INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (server_id, kind, name)
);

CREATE TABLE IF NOT EXISTS server_top_processes (
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  rank INTEGER NOT NULL,
  pid INTEGER NOT NULL,
  name TEXT NOT NULL,
  cpu_percent DOUBLE PRECISION,
  mem_mb DOUBLE PRECISION,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (server_id, rank)
);

CREATE TABLE IF NOT EXISTS server_scheduled_tasks (
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('windows_task', 'cron')),
  name TEXT NOT NULL,
  state TEXT NOT NULL,
  last_run TIMESTAMPTZ,
  last_result BIGINT,
  next_run TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (server_id, kind, name)
);

CREATE TABLE IF NOT EXISTS server_volumes (
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  mount TEXT NOT NULL,
  label TEXT,
  fs_type TEXT,
  total_gb DOUBLE PRECISION NOT NULL,
  used_gb DOUBLE PRECISION NOT NULL,
  percent DOUBLE PRECISION NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (server_id, mount)
);

CREATE TABLE IF NOT EXISTS server_listening_ports (
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  proto TEXT NOT NULL DEFAULT 'tcp',
  address TEXT NOT NULL,
  port INTEGER NOT NULL,
  process_name TEXT,
  pid INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (server_id, proto, address, port)
);

CREATE TABLE IF NOT EXISTS server_net_interfaces (
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  rx_bps DOUBLE PRECISION,
  tx_bps DOUBLE PRECISION,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (server_id, name)
);

ALTER TABLE servers ADD COLUMN IF NOT EXISTS boot_time TIMESTAMPTZ;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS uptime_sec BIGINT;

-- New agent-evaluated check types: windows_service (config {service}) and launchd_job (config {label}).
ALTER TABLE checks DROP CONSTRAINT IF EXISTS checks_check_type_check;
ALTER TABLE checks ADD CONSTRAINT checks_check_type_check
  CHECK (check_type IN ('website', 'systemd_service', 'systemd_timer', 'docker_container', 'aws_instance', 'celery_worker', 'agent_heartbeat', 'ssl', 'pm2_process', 'domain', 'dns', 'tcp', 'heartbeat', 'windows_service', 'launchd_job'));

ALTER TABLE checks DROP CONSTRAINT IF EXISTS checks_check;
ALTER TABLE checks ADD CONSTRAINT checks_check
  CHECK (
    (check_type IN ('website', 'aws_instance', 'celery_worker', 'ssl', 'domain', 'dns', 'tcp', 'heartbeat') AND server_id IS NULL)
    OR (check_type IN ('systemd_service', 'systemd_timer', 'docker_container', 'agent_heartbeat', 'pm2_process', 'windows_service', 'launchd_job') AND server_id IS NOT NULL)
  );

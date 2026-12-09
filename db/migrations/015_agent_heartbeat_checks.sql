-- Agent offline detection: a synthetic per-server check that fails when a server's last
-- heartbeat is older than the configured timeout, flowing through the same incident/notification
-- pipeline as every other check type (dedup, thresholds, Teams/SMTP/Power Automate all reused).
ALTER TABLE checks DROP CONSTRAINT checks_check_type_check;
ALTER TABLE checks ADD CONSTRAINT checks_check_type_check
  CHECK (check_type IN ('website', 'systemd_service', 'systemd_timer', 'docker_container', 'aws_instance', 'celery_worker', 'agent_heartbeat'));

ALTER TABLE checks DROP CONSTRAINT checks_check;
ALTER TABLE checks ADD CONSTRAINT checks_check
  CHECK (
    (check_type IN ('website', 'aws_instance', 'celery_worker') AND server_id IS NULL) OR
    (check_type IN ('systemd_service', 'systemd_timer', 'docker_container', 'agent_heartbeat') AND server_id IS NOT NULL)
  );

-- One heartbeat check per server — the worker upserts these, so this stops it inserting duplicates.
CREATE UNIQUE INDEX IF NOT EXISTS idx_checks_agent_heartbeat ON checks (server_id)
  WHERE check_type = 'agent_heartbeat' AND archived_at IS NULL;

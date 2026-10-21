-- SSL certificate expiry monitoring: worker-run (no server_id), config = {hostname, port?}.
ALTER TABLE checks DROP CONSTRAINT checks_check_type_check;
ALTER TABLE checks ADD CONSTRAINT checks_check_type_check
  CHECK (check_type IN ('website', 'systemd_service', 'systemd_timer', 'docker_container', 'aws_instance', 'celery_worker', 'agent_heartbeat', 'ssl'));

ALTER TABLE checks DROP CONSTRAINT checks_check;
ALTER TABLE checks ADD CONSTRAINT checks_check
  CHECK (
    (check_type IN ('website', 'aws_instance', 'celery_worker', 'ssl') AND server_id IS NULL)
    OR (check_type IN ('systemd_service', 'systemd_timer', 'docker_container', 'agent_heartbeat') AND server_id IS NOT NULL)
  );

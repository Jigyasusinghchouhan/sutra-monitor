-- New worker-run check types: domain (WHOIS/RDAP expiry), dns (resolution), tcp (port connect),
-- heartbeat (passive cron check-in). All have server_id NULL, like website/ssl.
ALTER TABLE checks DROP CONSTRAINT IF EXISTS checks_check_type_check;
ALTER TABLE checks ADD CONSTRAINT checks_check_type_check
  CHECK (check_type IN ('website', 'systemd_service', 'systemd_timer', 'docker_container', 'aws_instance', 'celery_worker', 'agent_heartbeat', 'ssl', 'pm2_process', 'domain', 'dns', 'tcp', 'heartbeat'));

ALTER TABLE checks DROP CONSTRAINT IF EXISTS checks_check;
ALTER TABLE checks ADD CONSTRAINT checks_check
  CHECK (
    (check_type IN ('website', 'aws_instance', 'celery_worker', 'ssl', 'domain', 'dns', 'tcp', 'heartbeat') AND server_id IS NULL)
    OR (check_type IN ('systemd_service', 'systemd_timer', 'docker_container', 'agent_heartbeat', 'pm2_process') AND server_id IS NOT NULL)
  );

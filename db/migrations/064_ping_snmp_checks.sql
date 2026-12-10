-- Agentless network-device checks run by the worker: ICMP ping and SNMP v1/v2c GET. server_id stays NULL, like tcp/dns.
-- Rollback: restore the 062 constraints (only valid while no ping/snmp checks exist).
ALTER TABLE checks DROP CONSTRAINT IF EXISTS checks_check_type_check;
ALTER TABLE checks ADD CONSTRAINT checks_check_type_check
  CHECK (check_type IN ('website', 'systemd_service', 'systemd_timer', 'docker_container', 'aws_instance', 'celery_worker', 'agent_heartbeat', 'ssl', 'pm2_process', 'domain', 'dns', 'tcp', 'heartbeat', 'windows_service', 'launchd_job', 'ping', 'snmp'));
ALTER TABLE checks DROP CONSTRAINT IF EXISTS checks_check;
ALTER TABLE checks ADD CONSTRAINT checks_check
  CHECK (
    (check_type IN ('website', 'aws_instance', 'celery_worker', 'ssl', 'domain', 'dns', 'tcp', 'heartbeat', 'ping', 'snmp') AND server_id IS NULL)
    OR (check_type IN ('systemd_service', 'systemd_timer', 'docker_container', 'agent_heartbeat', 'pm2_process', 'windows_service', 'launchd_job') AND server_id IS NOT NULL)
  );

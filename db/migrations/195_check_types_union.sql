-- Several feature migrations (064, 090/110/154/190 ...) each rewrote the checks type constraints independently, so the last
-- one applied silently dropped types added by the others (ping, snmp). This migration is the single source of truth: the
-- union of every check type, in both constraints. Future migrations that add a type must extend THIS list.
-- Rollback: re-apply the previous constraint definitions (only valid while no ping/snmp checks exist).
ALTER TABLE checks DROP CONSTRAINT IF EXISTS checks_check_type_check;
ALTER TABLE checks ADD CONSTRAINT checks_check_type_check
  CHECK (check_type IN ('website', 'systemd_service', 'systemd_timer', 'docker_container', 'aws_instance', 'celery_worker', 'agent_heartbeat', 'ssl', 'pm2_process', 'domain', 'dns', 'tcp', 'heartbeat', 'windows_service', 'launchd_job', 'ping', 'snmp', 'snmp_interfaces', 'api_flow', 'metric_rule', 'k8s_workload', 'k8s_node', 'external_alert'));
ALTER TABLE checks DROP CONSTRAINT IF EXISTS checks_check;
ALTER TABLE checks ADD CONSTRAINT checks_check
  CHECK (
    (check_type IN ('website', 'aws_instance', 'celery_worker', 'ssl', 'domain', 'dns', 'tcp', 'heartbeat', 'ping', 'snmp', 'api_flow', 'k8s_workload', 'k8s_node', 'external_alert') AND server_id IS NULL)
    OR (check_type IN ('systemd_service', 'systemd_timer', 'docker_container', 'agent_heartbeat', 'pm2_process', 'windows_service', 'launchd_job') AND server_id IS NOT NULL)
    OR (check_type = 'metric_rule')
    OR (check_type = 'snmp_interfaces' AND server_id IS NOT NULL)
  );

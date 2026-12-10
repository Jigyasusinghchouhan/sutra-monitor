-- Alert rules on metrics (2/2): allow the synthetic 'metric_rule' check type (one per rule+server, created by the worker), keeping every
-- existing type, plus a unique index so the worker never creates duplicates for the same rule+server.
-- Rollback: UPDATE checks SET archived_at = now() WHERE check_type = 'metric_rule'; then re-apply the constraints from migration 062 (after DELETE of metric_rule rows).
ALTER TABLE checks DROP CONSTRAINT IF EXISTS checks_check_type_check;
ALTER TABLE checks ADD CONSTRAINT checks_check_type_check
  CHECK (check_type IN ('website', 'systemd_service', 'systemd_timer', 'docker_container', 'aws_instance', 'celery_worker', 'agent_heartbeat', 'ssl', 'pm2_process', 'domain', 'dns', 'tcp', 'heartbeat', 'windows_service', 'launchd_job', 'metric_rule'));

ALTER TABLE checks DROP CONSTRAINT IF EXISTS checks_check;
ALTER TABLE checks ADD CONSTRAINT checks_check
  CHECK (
    (check_type IN ('website', 'aws_instance', 'celery_worker', 'ssl', 'domain', 'dns', 'tcp', 'heartbeat') AND server_id IS NULL)
    OR (check_type IN ('systemd_service', 'systemd_timer', 'docker_container', 'agent_heartbeat', 'pm2_process', 'windows_service', 'launchd_job') AND server_id IS NOT NULL)
    OR check_type = 'metric_rule'
  );

CREATE UNIQUE INDEX IF NOT EXISTS idx_checks_metric_rule ON checks ((config->>'ruleId'), (COALESCE(server_id::text, '')))
  WHERE check_type = 'metric_rule' AND archived_at IS NULL;

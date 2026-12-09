-- Lets AWS instances and Celery/Flower workers flow through the same checks/incidents/notifications
-- pipeline as everything else, instead of being a visual-only flag on their dashboard pages.

ALTER TABLE checks DROP CONSTRAINT checks_check_type_check;
ALTER TABLE checks ADD CONSTRAINT checks_check_type_check
  CHECK (check_type IN ('website', 'systemd_service', 'systemd_timer', 'docker_container', 'aws_instance', 'celery_worker'));

ALTER TABLE checks DROP CONSTRAINT checks_check;
ALTER TABLE checks ADD CONSTRAINT checks_check
  CHECK (
    (check_type IN ('website', 'aws_instance', 'celery_worker') AND server_id IS NULL) OR
    (check_type IN ('systemd_service', 'systemd_timer', 'docker_container') AND server_id IS NOT NULL)
  );

-- The worker auto-creates one check per discovered AWS instance / Flower instance; this keeps it from
-- inserting duplicates every polling cycle.
CREATE UNIQUE INDEX IF NOT EXISTS idx_checks_external_identity ON checks (check_type, name)
  WHERE check_type IN ('aws_instance', 'celery_worker') AND archived_at IS NULL;

-- A single, configurable uptime SLA target (default 99.99%), replacing the hardcoded sample number
-- on the Uptime page.
CREATE TABLE IF NOT EXISTS sla_settings (
  id BOOLEAN PRIMARY KEY DEFAULT true CHECK (id = true),
  target_pct NUMERIC(6,3) NOT NULL DEFAULT 99.990,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID REFERENCES admins(id)
);
INSERT INTO sla_settings (id, target_pct) VALUES (true, 99.990) ON CONFLICT (id) DO NOTHING;

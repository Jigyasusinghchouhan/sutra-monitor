-- Alert rules on metrics (1/2): a rule = metric + scope + condition + duration + severity. The worker (alert-rules.ts) evaluates each rule
-- against server_resource_metrics (cpu/memory/disk) or custom_metric_points (metric 'custom:<name>') and drives one synthetic
-- 'metric_rule' check per rule+server through the normal incident/notification pipeline.
-- condition (jsonb): {"kind":"threshold","op":">|>=|<|<=|=","value":N} | {"kind":"no_data","minutes":N} | {"kind":"change","pct":N,"direction":"increase|decrease|any","windowMinutes":N}
-- Rollback: DROP TABLE alert_rules;  (synthetic checks: UPDATE checks SET archived_at = now() WHERE check_type = 'metric_rule';)
CREATE TABLE IF NOT EXISTS alert_rules (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name              TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  enabled           BOOLEAN NOT NULL DEFAULT true,
  metric            TEXT NOT NULL CHECK (length(metric) BETWEEN 1 AND 160),
  scope_kind        TEXT NOT NULL DEFAULT 'all' CHECK (scope_kind IN ('all', 'tag', 'server')),
  scope_tag         TEXT,
  scope_server_id   UUID REFERENCES servers(id) ON DELETE CASCADE,
  condition         JSONB NOT NULL,
  duration_minutes  INTEGER NOT NULL DEFAULT 0 CHECK (duration_minutes BETWEEN 0 AND 1440),
  severity          TEXT NOT NULL DEFAULT 'warning' CHECK (severity IN ('info', 'warning', 'critical')),
  created_by        UUID REFERENCES admins(id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((scope_kind = 'tag') = (scope_tag IS NOT NULL)),
  CHECK ((scope_kind = 'server') = (scope_server_id IS NOT NULL))
);

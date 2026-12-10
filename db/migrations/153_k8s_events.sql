-- Kubernetes monitoring (4/5): recent Warning events (snapshot per ingest, capped by the server).
-- Rollback: DROP TABLE k8s_events;
CREATE TABLE IF NOT EXISTS k8s_events (
  id BIGSERIAL PRIMARY KEY,
  cluster_id UUID NOT NULL REFERENCES k8s_clusters(id) ON DELETE CASCADE,
  namespace TEXT NOT NULL,
  involved_kind TEXT,
  involved_name TEXT,
  reason TEXT NOT NULL,
  message TEXT NOT NULL,
  count INT NOT NULL DEFAULT 1,
  last_seen TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_k8s_events_cluster ON k8s_events (cluster_id, last_seen DESC);

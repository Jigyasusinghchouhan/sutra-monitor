-- Kubernetes monitoring (1/5): registered clusters. A cluster is created by an admin; the in-cluster collector authenticates
-- with the one-time-shown token (only its SHA-256 is stored) and pushes a full snapshot to /api/k8s/ingest.
-- Rollback: DROP TABLE k8s_clusters CASCADE;
CREATE TABLE IF NOT EXISTS k8s_clusters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  token_hash TEXT NOT NULL UNIQUE,
  created_by UUID REFERENCES admins(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ,
  collector_version TEXT,
  kubernetes_version TEXT,
  last_error TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_k8s_clusters_name ON k8s_clusters (lower(name)) WHERE revoked_at IS NULL;

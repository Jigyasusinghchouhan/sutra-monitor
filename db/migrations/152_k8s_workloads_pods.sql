-- Kubernetes monitoring (3/5): workloads (Deployment/StatefulSet/DaemonSet) and pods.
-- Rollback: DROP TABLE k8s_pods, k8s_workloads;
CREATE TABLE IF NOT EXISTS k8s_workloads (
  cluster_id UUID NOT NULL REFERENCES k8s_clusters(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('Deployment', 'StatefulSet', 'DaemonSet')),
  namespace TEXT NOT NULL,
  name TEXT NOT NULL,
  desired INT NOT NULL DEFAULT 0,
  ready INT NOT NULL DEFAULT 0,
  updated INT NOT NULL DEFAULT 0,
  PRIMARY KEY (cluster_id, kind, namespace, name)
);
CREATE TABLE IF NOT EXISTS k8s_pods (
  cluster_id UUID NOT NULL REFERENCES k8s_clusters(id) ON DELETE CASCADE,
  namespace TEXT NOT NULL,
  name TEXT NOT NULL,
  node TEXT,
  phase TEXT NOT NULL,
  ready BOOLEAN NOT NULL DEFAULT false,
  restarts INT NOT NULL DEFAULT 0,
  reason TEXT,                                       -- CrashLoopBackOff, OOMKilled, ImagePullBackOff, ... (collector-derived)
  owner_kind TEXT,
  owner_name TEXT,
  started_at TIMESTAMPTZ,
  PRIMARY KEY (cluster_id, namespace, name)
);
CREATE INDEX IF NOT EXISTS idx_k8s_pods_owner ON k8s_pods (cluster_id, namespace, owner_kind, owner_name);

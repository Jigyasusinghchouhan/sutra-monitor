-- Kubernetes monitoring (2/5): nodes and namespaces. Each ingest replaces the cluster's snapshot atomically.
-- Rollback: DROP TABLE k8s_nodes, k8s_namespaces;
CREATE TABLE IF NOT EXISTS k8s_nodes (
  cluster_id UUID NOT NULL REFERENCES k8s_clusters(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  ready BOOLEAN NOT NULL,
  conditions TEXT[] NOT NULL DEFAULT '{}',          -- pressure/unavailable conditions that are true (MemoryPressure, ...)
  unschedulable BOOLEAN NOT NULL DEFAULT false,
  kubelet_version TEXT,
  cpu_allocatable_m BIGINT NOT NULL DEFAULT 0,
  cpu_requested_m BIGINT NOT NULL DEFAULT 0,
  mem_allocatable_mb BIGINT NOT NULL DEFAULT 0,
  mem_requested_mb BIGINT NOT NULL DEFAULT 0,
  pods_allocatable INT NOT NULL DEFAULT 0,
  pod_count INT NOT NULL DEFAULT 0,
  PRIMARY KEY (cluster_id, name)
);
CREATE TABLE IF NOT EXISTS k8s_namespaces (
  cluster_id UUID NOT NULL REFERENCES k8s_clusters(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phase TEXT NOT NULL DEFAULT 'Active',
  PRIMARY KEY (cluster_id, name)
);

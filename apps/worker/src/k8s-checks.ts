import type { Pool, PoolClient } from "pg";
import { evaluateIncident, type Check } from "./incidents.js";
import { classifyNode, classifyPod, classifyWorkload, pastGrace, type K8sHealth } from "./k8s-health.js";

// Auto-checks for unhealthy Kubernetes objects. A synthetic worker-run check (type k8s_workload / k8s_node, server_id NULL) is created the first
// time a workload or node has been unhealthy for the grace period, then kept: ok results resolve the incident through the normal pipeline,
// and the check is archived when the object (or its cluster) disappears. Nothing is evaluated while a collector is silent (stale snapshot).

const GRACE_MS = Number(process.env.MONITOR_K8S_GRACE_SEC ?? 120) * 1000;
const STALE_MS = 5 * 60_000;
const firstUnhealthy = new Map<string, number>();

type Obj = { key: string; checkType: "k8s_workload" | "k8s_node"; kind: string; namespace: string | null; name: string; health: K8sHealth; description: string };
const objectKey = (kind: string, ns: string | null, name: string) => `${kind}|${ns ?? ""}|${name}`;

async function loadObjects(client: PoolClient, clusterId: string): Promise<Obj[]> {
  const [workloads, pods, nodes] = await Promise.all([
    client.query(`SELECT kind, namespace, name, desired, ready FROM k8s_workloads WHERE cluster_id = $1`, [clusterId]),
    client.query(`SELECT namespace, phase, ready, restarts, reason, owner_kind AS "ownerKind", owner_name AS "ownerName" FROM k8s_pods WHERE cluster_id = $1 AND owner_kind IS NOT NULL`, [clusterId]),
    client.query(`SELECT name, ready, conditions FROM k8s_nodes WHERE cluster_id = $1`, [clusterId]),
  ]);
  const podsByOwner = new Map<string, ReturnType<typeof classifyPod>[]>();
  for (const p of pods.rows as Array<{ namespace: string; phase: string; ready: boolean; restarts: number; reason: string | null; ownerKind: string; ownerName: string }>) {
    const k = objectKey(p.ownerKind, p.namespace, p.ownerName);
    const list = podsByOwner.get(k) ?? [];
    list.push(classifyPod(p));
    podsByOwner.set(k, list);
  }
  const out: Obj[] = [];
  for (const w of workloads.rows as Array<{ kind: string; namespace: string; name: string; desired: number; ready: number }>) {
    const c = classifyWorkload(w, podsByOwner.get(objectKey(w.kind, w.namespace, w.name)) ?? []);
    out.push({ key: objectKey(w.kind, w.namespace, w.name), checkType: "k8s_workload", kind: w.kind, namespace: w.namespace, name: w.name, health: c.health,
      description: `${w.kind} ${w.namespace}/${w.name}: ${w.ready}/${w.desired} ready${c.reasons.length ? ` (${c.reasons.join(", ")})` : ""}` });
  }
  for (const n of nodes.rows as Array<{ name: string; ready: boolean; conditions: string[] }>) {
    const c = classifyNode(n);
    out.push({ key: objectKey("Node", null, n.name), checkType: "k8s_node", kind: "Node", namespace: null, name: n.name, health: c.health, description: `Node ${n.name}: ${c.reason ?? "healthy"}` });
  }
  return out;
}

async function record(client: PoolClient, checkId: string, status: "ok" | "fail", detail: Record<string, unknown>, lastStatus: string | undefined, lastAt: Date | undefined): Promise<boolean> {
  // Only transitions plus a 5-minute keep-alive are stored (thresholds are 1/1), not a row every cycle.
  if (lastStatus === status && lastAt && Date.now() - lastAt.getTime() < 5 * 60_000) return false;
  const key = `k8s:${checkId}:${Math.floor(Date.now() / 30_000)}`;
  await client.query(
    `WITH fresh AS (INSERT INTO check_result_keys (check_id, idempotency_key) VALUES ($1, $4) ON CONFLICT DO NOTHING RETURNING 1)
     INSERT INTO check_results (check_id, status, latency_ms, detail, source, idempotency_key) SELECT $1, $2, NULL, $3, 'worker', $4 FROM fresh`,
    [checkId, status, JSON.stringify(detail), key],
  );
  return true;
}

export async function runK8sChecks(pool: Pool, flappingCooldownMinutes: number): Promise<{ clusters: number; unhealthy: number; created: number }> {
  const client = await pool.connect();
  let unhealthyTotal = 0, created = 0;
  try {
    const clusters = (await client.query(`SELECT id, name, last_seen_at AS "lastSeenAt" FROM k8s_clusters WHERE revoked_at IS NULL`)).rows as Array<{ id: string; name: string; lastSeenAt: Date | null }>;
    // Checks of revoked/deleted clusters: archive (the cycle's orphan sweep resolves their incidents).
    await client.query(
      `UPDATE checks SET archived_at = now() WHERE check_type IN ('k8s_workload', 'k8s_node') AND archived_at IS NULL AND NOT (config->>'clusterId' = ANY($1::text[]))`,
      [clusters.map((c) => c.id)]);

    for (const cluster of clusters) {
      try {
        if (!cluster.lastSeenAt || Date.now() - new Date(cluster.lastSeenAt).getTime() > STALE_MS) continue; // collector silent: judge nothing
        const objects = await loadObjects(client, cluster.id);
        const byKey = new Map(objects.map((o) => [o.key, o]));
        const now = Date.now();
        for (const o of objects) {
          const fk = `${cluster.id}|${o.key}`;
          if (o.health === "ok") firstUnhealthy.delete(fk);
          else { if (!firstUnhealthy.has(fk)) firstUnhealthy.set(fk, now); unhealthyTotal += 1; }
        }
        for (const fk of [...firstUnhealthy.keys()]) if (fk.startsWith(`${cluster.id}|`) && !byKey.has(fk.slice(cluster.id.length + 1))) firstUnhealthy.delete(fk);

        const existing = (await client.query(
          `SELECT c.id, c.check_type AS "checkType", c.name, c.config, c.severity, r.status AS "lastStatus", r.received_at AS "lastAt"
             FROM checks c LEFT JOIN LATERAL (SELECT status, received_at FROM check_results WHERE check_id = c.id ORDER BY received_at DESC LIMIT 1) r ON true
            WHERE c.check_type IN ('k8s_workload', 'k8s_node') AND c.archived_at IS NULL AND c.config->>'clusterId' = $1`, [cluster.id])).rows as Array<{ id: string; checkType: Obj["checkType"]; name: string; config: Record<string, unknown>; severity: Check["severity"]; lastStatus?: string; lastAt?: Date }>;
        const have = new Set<string>();
        for (const c of existing) {
          const key = objectKey(String(c.config.kind), typeof c.config.namespace === "string" ? c.config.namespace : null, String(c.config.name));
          const o = byKey.get(key);
          if (!o) { await client.query("UPDATE checks SET archived_at = now() WHERE id = $1", [c.id]); continue; }
          have.add(key);
        }
        // Create checks for objects past the grace period that have none yet.
        for (const o of objects) {
          if (o.health === "ok" || have.has(o.key) || !pastGrace(firstUnhealthy.get(`${cluster.id}|${o.key}`), now, GRACE_MS)) continue;
          const name = `${cluster.name}: ${o.kind} ${o.namespace ? `${o.namespace}/` : ""}${o.name}`.slice(0, 240);
          const config = { clusterId: cluster.id, kind: o.kind, namespace: o.namespace, name: o.name, description: o.description };
          const row = await client.query(
            `INSERT INTO checks (check_type, name, server_id, config, severity, failure_threshold, recovery_threshold, interval_sec)
             VALUES ($1, $2, NULL, $3, $4, 1, 1, 30) ON CONFLICT DO NOTHING RETURNING id`,
            [o.checkType, name, JSON.stringify(config), o.health === "critical" ? "critical" : "warning"]);
          if (row.rows[0]) { created += 1; existing.push({ id: row.rows[0].id, checkType: o.checkType, name, config, severity: o.health === "critical" ? "critical" : "warning" }); have.add(o.key); }
        }
        for (const c of existing) {
          const key = objectKey(String(c.config.kind), typeof c.config.namespace === "string" ? c.config.namespace : null, String(c.config.name));
          const o = byKey.get(key);
          if (!o) continue;
          const severity: Check["severity"] = o.health === "critical" ? "critical" : "warning";
          const sev = o.health === "ok" ? c.severity : severity;
          const failing = o.health !== "ok" && (pastGrace(firstUnhealthy.get(`${cluster.id}|${o.key}`), now, GRACE_MS) || c.lastStatus === "fail");
          const config = { ...c.config, description: o.description };
          if (JSON.stringify(config) !== JSON.stringify(c.config) || sev !== c.severity) {
            await client.query("UPDATE checks SET config = $2, severity = $3 WHERE id = $1", [c.id, JSON.stringify(config), sev]);
          }
          const wrote = await record(client, c.id, failing ? "fail" : "ok", { error: failing ? o.description : undefined, description: o.description, health: o.health }, c.lastStatus, c.lastAt);
          if (wrote) {
            const check: Check = { id: c.id, checkType: c.checkType, name: c.name, config, serverId: null, intervalSec: 30, failureThreshold: 1, recoveryThreshold: 1, severity: sev };
            await evaluateIncident(client, check, flappingCooldownMinutes);
          }
        }
      } catch (error) {
        console.error(JSON.stringify({ event: "k8s_check_error", clusterId: cluster.id, error: error instanceof Error ? error.message : "Unknown error" }));
      }
    }
    return { clusters: clusters.length, unhealthy: unhealthyTotal, created };
  } finally {
    client.release();
  }
}

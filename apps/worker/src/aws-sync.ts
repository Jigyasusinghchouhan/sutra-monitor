import { PoolClient } from "pg";
import { CloudWatchClient, GetMetricDataCommand } from "@aws-sdk/client-cloudwatch";
import { EC2Client, DescribeInstancesCommand } from "@aws-sdk/client-ec2";
import { RDSClient, DescribeDBInstancesCommand } from "@aws-sdk/client-rds";
import type { Check } from "./incidents.js";

const REGIONS = (process.env.MONITOR_AWS_REGIONS ?? "af-south-1,ap-south-1").split(",").map((r) => r.trim()).filter(Boolean);

// A hung AWS call must never hang the whole worker cycle — cap both connection setup and the
// request itself well under the external-sync interval.
const AWS_CLIENT_CONFIG = { requestHandler: { connectionTimeout: 3_000, requestTimeout: 8_000 } };

type Instance = { id: string; name: string; region: string; kind: "ec2" | "rds"; status: string; cpu: number | null; memory: number | null; disk: number | null };

async function discover(region: string): Promise<Instance[]> {
  const ec2 = new EC2Client({ region, ...AWS_CLIENT_CONFIG });
  const rds = new RDSClient({ region, ...AWS_CLIENT_CONFIG });
  const [ec2Res, rdsRes] = await Promise.all([
    ec2.send(new DescribeInstancesCommand({ Filters: [{ Name: "instance-state-name", Values: ["running"] }] })).catch(() => null),
    rds.send(new DescribeDBInstancesCommand({})).catch(() => null),
  ]);

  const instances: Instance[] = [];
  for (const reservation of ec2Res?.Reservations ?? []) {
    for (const inst of reservation.Instances ?? []) {
      if (!inst.InstanceId) continue;
      instances.push({
        id: inst.InstanceId,
        name: inst.Tags?.find((t) => t.Key === "Name")?.Value ?? inst.InstanceId,
        region,
        kind: "ec2",
        status: "running",
        cpu: null,
        memory: null,
        disk: null,
      });
    }
  }
  for (const db of rdsRes?.DBInstances ?? []) {
    if (!db.DBInstanceIdentifier || db.DBInstanceStatus !== "available") continue;
    instances.push({
      id: db.DBInstanceIdentifier,
      name: db.DBInstanceIdentifier,
      region,
      kind: "rds",
      status: "available",
      cpu: null,
      memory: null,
      disk: null,
    });
  }

  if (instances.length === 0) return instances;

  const cw = new CloudWatchClient({ region, ...AWS_CLIENT_CONFIG });
  const now = new Date();
  const startTime = new Date(now.getTime() - 10 * 60 * 1000);
  const queries = instances.flatMap((inst) => {
    const dim = inst.kind === "ec2" ? { Name: "InstanceId", Value: inst.id } : { Name: "DBInstanceIdentifier", Value: inst.id };
    const namespace = inst.kind === "ec2" ? "AWS/EC2" : "AWS/RDS";
    const cleanId = `${inst.kind}_${inst.id.replace(/[^a-zA-Z0-9]/g, "")}`;
    const base = [{ Id: `${cleanId}_cpu`, MetricStat: { Metric: { Namespace: namespace, MetricName: "CPUUtilization", Dimensions: [dim] }, Period: 300, Stat: "Average" }, ReturnData: true }];
    if (inst.kind === "ec2") {
      base.push(
        { Id: `${cleanId}_mem`, MetricStat: { Metric: { Namespace: "CWAgent", MetricName: "mem_used_percent", Dimensions: [dim] }, Period: 300, Stat: "Average" }, ReturnData: true },
        { Id: `${cleanId}_disk`, MetricStat: { Metric: { Namespace: "CWAgent", MetricName: "disk_used_percent", Dimensions: [dim] }, Period: 300, Stat: "Average" }, ReturnData: true },
      );
    }
    return base;
  });

  try {
    const response = await cw.send(new GetMetricDataCommand({ MetricDataQueries: queries, StartTime: startTime, EndTime: now, ScanBy: "TimestampDescending" }));
    const values: Record<string, number> = {};
    for (const res of response.MetricDataResults ?? []) {
      if (res.Values && res.Values.length > 0 && res.Id) values[res.Id] = res.Values[0];
    }
    for (const inst of instances) {
      const cleanId = `${inst.kind}_${inst.id.replace(/[^a-zA-Z0-9]/g, "")}`;
      inst.cpu = values[`${cleanId}_cpu`] ?? null;
      inst.memory = values[`${cleanId}_mem`] ?? null;
      inst.disk = values[`${cleanId}_disk`] ?? null;
    }
  } catch (error) {
    console.error(JSON.stringify({ event: "aws_metrics_error", region, error: error instanceof Error ? error.message : "Unknown error" }));
  }

  return instances;
}

async function loadThresholds(client: PoolClient) {
  const result = await client.query("SELECT metric, warning_pct, critical_pct FROM resource_thresholds");
  const map: Record<string, { warning: number; critical: number }> = {};
  for (const row of result.rows as Array<{ metric: string; warning_pct: string; critical_pct: string }>) {
    map[row.metric] = { warning: Number(row.warning_pct), critical: Number(row.critical_pct) };
  }
  return {
    cpu: map.cpu ?? { warning: 80, critical: 90 },
    memory: map.memory ?? { warning: 80, critical: 90 },
    storage: map.storage ?? { warning: 80, critical: 90 },
  };
}

export async function syncAwsChecks(client: PoolClient): Promise<Check[]> {
  if (REGIONS.length === 0 || !process.env.AWS_ACCESS_KEY_ID) return [];

  const thresholds = await loadThresholds(client);
  const discovered = (await Promise.all(REGIONS.map((region) => discover(region).catch((error) => {
    console.error(JSON.stringify({ event: "aws_discover_error", region, error: error instanceof Error ? error.message : "Unknown error" }));
    return [] as Instance[];
  })))).flat();

  const touched: Check[] = [];
  for (const inst of discovered) {
    const failing = inst.cpu != null && inst.cpu > thresholds.cpu.critical
      || (inst.memory != null && inst.memory > thresholds.memory.critical)
      || (inst.disk != null && inst.disk > thresholds.storage.critical);

    const upserted = await client.query(
      `INSERT INTO checks (check_type, name, config, severity, failure_threshold, recovery_threshold)
       VALUES ('aws_instance', $1, $2, 'critical', 3, 2)
       ON CONFLICT (check_type, name) WHERE check_type IN ('aws_instance', 'celery_worker') AND archived_at IS NULL
       DO UPDATE SET config = EXCLUDED.config
       RETURNING id, check_type AS "checkType", name, config, server_id AS "serverId", interval_sec AS "intervalSec",
         failure_threshold AS "failureThreshold", recovery_threshold AS "recoveryThreshold", severity`,
      [inst.name, JSON.stringify({ instanceId: inst.id, kind: inst.kind, region: inst.region })],
    );
    const check = upserted.rows[0] as Check;

    const idempotencyKey = `aws:${check.id}:${Math.floor(Date.now() / 60_000)}`;
    await client.query(
      `INSERT INTO check_results (check_id, status, detail, source, idempotency_key)
       VALUES ($1, $2, $3, 'worker', $4) ON CONFLICT DO NOTHING`,
      [check.id, failing ? "fail" : "ok", JSON.stringify({ cpu: inst.cpu, memory: inst.memory, disk: inst.disk, region: inst.region }), idempotencyKey],
    );
    touched.push(check);
  }

  return touched;
}

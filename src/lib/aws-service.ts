import { CloudWatchClient, GetMetricDataCommand, ListMetricsCommand, MetricDataQuery } from "@aws-sdk/client-cloudwatch";
import { EC2Client, DescribeInstancesCommand } from "@aws-sdk/client-ec2";
import { RDSClient, DescribeDBInstancesCommand } from "@aws-sdk/client-rds";

export type Instance = {
  id: string;
  name: string;
  publicIp: string | null;
  privateIp: string | null;
  region: string;
  status: "running" | "stopped" | "starting" | "stopping" | "error";
  cpu: number | null;
  memory: number | null;
  disk_percent: number | null;
  memoryUnavailableReason?: "agent_missing" | null;
  diskUnavailableReason?: "agent_missing" | null;
  load1?: number | null;
  networkIn: number;
  networkOut: number;
  cpuHistory: { value: number }[];
  type: "ec2";
  instanceType?: string;
  imageId?: string;
  launchTime?: string;
};

export type RdsInstance = {
  id: string;
  name: string;
  region: string;
  status: "available" | "stopped" | "starting" | "stopping" | "error";
  cpu: number | null;
  storage: number;
  storage_total: number;
  connections: number | null;
  readIops: number;
  writeIops: number;
  cpuHistory: { value: number }[];
  type: "rds";
  engine?: string;
  engineVersion?: string;
  instanceClass?: string;
};

const cloudwatchClients: Record<string, CloudWatchClient> = {};
const ec2Clients: Record<string, EC2Client> = {};
const rdsClients: Record<string, RDSClient> = {};

// A hung AWS call must never hang a dashboard request — cap connection setup and the request itself.
// af-south-1 (Cape Town) was measured taking ~2.1s to connect from this host against the old 3s
// ceiling — too close for comfort under any normal network jitter, and a connection timeout here
// gets silently swallowed by discoverInstances()'s catch, dropping that whole region's instances
// from the page with no visible error. Widened to give geographically distant regions headroom.
const AWS_CLIENT_CONFIG = { requestHandler: { connectionTimeout: 8_000, requestTimeout: 20_000 } };

function getCWClient(region: string) {
  if (!cloudwatchClients[region]) cloudwatchClients[region] = new CloudWatchClient({ region, ...AWS_CLIENT_CONFIG });
  return cloudwatchClients[region];
}
function getEC2Client(region: string) {
  if (!ec2Clients[region]) ec2Clients[region] = new EC2Client({ region, ...AWS_CLIENT_CONFIG });
  return ec2Clients[region];
}
function getRDSClient(region: string) {
  if (!rdsClients[region]) rdsClients[region] = new RDSClient({ region, ...AWS_CLIENT_CONFIG });
  return rdsClients[region];
}

// Distinguishes "the CloudWatch Agent was never installed on this instance" (metric doesn't exist
// at all) from "no data point in this window yet" (metric exists, just no recent value) — otherwise
// both look identical to a user as a plain "N/A". Cached briefly since ListMetrics is a separate,
// slower call we only want to make for instances actually missing a value, not on every refresh.
const cwAgentAvailabilityCache = new Map<string, { available: boolean; checkedAt: number }>();
const CW_AGENT_CACHE_TTL_MS = 10 * 60 * 1000;

async function isCwAgentMetricAvailable(cw: CloudWatchClient, instanceId: string, metricName: string): Promise<boolean> {
  const cacheKey = `${instanceId}:${metricName}`;
  const cached = cwAgentAvailabilityCache.get(cacheKey);
  if (cached && Date.now() - cached.checkedAt < CW_AGENT_CACHE_TTL_MS) return cached.available;
  try {
    const result = await cw.send(new ListMetricsCommand({
      Namespace: "CWAgent", MetricName: metricName, Dimensions: [{ Name: "InstanceId", Value: instanceId }],
    }));
    const available = (result.Metrics?.length ?? 0) > 0;
    cwAgentAvailabilityCache.set(cacheKey, { available, checkedAt: Date.now() });
    return available;
  } catch {
    return true; // validation call itself failed — don't claim "agent missing" on top of an API error
  }
}

export async function discoverInstances(region: string): Promise<(Instance | RdsInstance)[]> {
  const ec2Client = getEC2Client(region);
  const rdsClient = getRDSClient(region);

  try {
    const [ec2Response, rdsResponse] = await Promise.all([
      ec2Client.send(new DescribeInstancesCommand({ Filters: [{ Name: "instance-state-name", Values: ["running"] }] })),
      rdsClient.send(new DescribeDBInstancesCommand({})),
    ]);

    const ec2s: Instance[] = (ec2Response.Reservations ?? []).flatMap((res) =>
      (res.Instances ?? []).map((inst) => ({
        id: inst.InstanceId!,
        name: inst.Tags?.find((t) => t.Key === "Name")?.Value ?? "Unnamed",
        publicIp: inst.PublicIpAddress ?? null,
        privateIp: inst.PrivateIpAddress ?? null,
        region: inst.Placement?.AvailabilityZone?.slice(0, -1) ?? region,
        status: "running" as const,
        cpu: null,
        memory: null,
        disk_percent: null,
        networkIn: 0,
        networkOut: 0,
        cpuHistory: [] as { value: number }[],
        type: "ec2" as const,
        instanceType: inst.InstanceType,
        imageId: inst.ImageId,
        launchTime: inst.LaunchTime?.toISOString(),
      })),
    );

    const rds: RdsInstance[] = (rdsResponse.DBInstances ?? [])
      .filter((db) => db.DBInstanceStatus === "available")
      .map((db) => ({
        id: db.DBInstanceIdentifier!,
        name: db.DBInstanceIdentifier!,
        region: db.AvailabilityZone?.slice(0, -1) ?? region,
        status: "available" as const,
        cpu: null,
        storage: 0,
        storage_total: db.AllocatedStorage ?? 0,
        connections: null,
        readIops: 0,
        writeIops: 0,
        cpuHistory: [] as { value: number }[],
        type: "rds" as const,
        engine: db.Engine,
        engineVersion: db.EngineVersion,
        instanceClass: db.DBInstanceClass,
      }));

    return [...ec2s, ...rds];
  } catch (error) {
    console.error(`Discovery error in ${region}:`, error);
    return [];
  }
}

export async function fetchMetrics(region: string, instances: (Instance | RdsInstance)[]): Promise<(Instance | RdsInstance)[]> {
  if (instances.length === 0) return instances;

  const cw = getCWClient(region);
  const now = new Date();
  const startTime = new Date(now.getTime() - 60 * 60 * 1000);

  const queries: MetricDataQuery[] = [];

  instances.forEach((inst) => {
    const cleanId = inst.id.replace(/[^a-zA-Z0-9]/g, "");
    const baseId = `${inst.type}_${cleanId}`;

    if (inst.type === "ec2") {
      queries.push(
        { Id: `${baseId}_cpu`, MetricStat: { Metric: { Namespace: "AWS/EC2", MetricName: "CPUUtilization", Dimensions: [{ Name: "InstanceId", Value: inst.id }] }, Period: 60, Stat: "Average" }, ReturnData: true },
        { Id: `${baseId}_nin`, MetricStat: { Metric: { Namespace: "AWS/EC2", MetricName: "NetworkIn", Dimensions: [{ Name: "InstanceId", Value: inst.id }] }, Period: 60, Stat: "Sum" }, ReturnData: true },
        { Id: `${baseId}_nout`, MetricStat: { Metric: { Namespace: "AWS/EC2", MetricName: "NetworkOut", Dimensions: [{ Name: "InstanceId", Value: inst.id }] }, Period: 60, Stat: "Sum" }, ReturnData: true },
        { Id: `${baseId}_hist`, MetricStat: { Metric: { Namespace: "AWS/EC2", MetricName: "CPUUtilization", Dimensions: [{ Name: "InstanceId", Value: inst.id }] }, Period: 60, Stat: "Average" }, ReturnData: true },
        { Id: `${baseId}_mem`, MetricStat: { Metric: { Namespace: "CWAgent", MetricName: "mem_used_percent", Dimensions: [{ Name: "InstanceId", Value: inst.id }] }, Period: 60, Stat: "Average" }, ReturnData: true },
        { Id: `${baseId}_disk`, MetricStat: { Metric: { Namespace: "CWAgent", MetricName: "disk_used_percent", Dimensions: [{ Name: "InstanceId", Value: inst.id }] }, Period: 60, Stat: "Average" }, ReturnData: true },
        { Id: `${baseId}_load`, MetricStat: { Metric: { Namespace: "CWAgent", MetricName: "load1", Dimensions: [{ Name: "InstanceId", Value: inst.id }] }, Period: 60, Stat: "Average" }, ReturnData: true },
      );
    } else {
      queries.push(
        { Id: `${baseId}_cpu`, MetricStat: { Metric: { Namespace: "AWS/RDS", MetricName: "CPUUtilization", Dimensions: [{ Name: "DBInstanceIdentifier", Value: inst.id }] }, Period: 60, Stat: "Average" }, ReturnData: true },
        { Id: `${baseId}_conn`, MetricStat: { Metric: { Namespace: "AWS/RDS", MetricName: "DatabaseConnections", Dimensions: [{ Name: "DBInstanceIdentifier", Value: inst.id }] }, Period: 60, Stat: "Average" }, ReturnData: true },
        { Id: `${baseId}_free`, MetricStat: { Metric: { Namespace: "AWS/RDS", MetricName: "FreeStorageSpace", Dimensions: [{ Name: "DBInstanceIdentifier", Value: inst.id }] }, Period: 60, Stat: "Average" }, ReturnData: true },
        { Id: `${baseId}_readi`, MetricStat: { Metric: { Namespace: "AWS/RDS", MetricName: "ReadIOPS", Dimensions: [{ Name: "DBInstanceIdentifier", Value: inst.id }] }, Period: 60, Stat: "Average" }, ReturnData: true },
        { Id: `${baseId}_writei`, MetricStat: { Metric: { Namespace: "AWS/RDS", MetricName: "WriteIOPS", Dimensions: [{ Name: "DBInstanceIdentifier", Value: inst.id }] }, Period: 60, Stat: "Average" }, ReturnData: true },
        { Id: `${baseId}_hist`, MetricStat: { Metric: { Namespace: "AWS/RDS", MetricName: "CPUUtilization", Dimensions: [{ Name: "DBInstanceIdentifier", Value: inst.id }] }, Period: 60, Stat: "Average" }, ReturnData: true },
      );
    }
  });

  try {
    const response = await cw.send(new GetMetricDataCommand({
      MetricDataQueries: queries, StartTime: startTime, EndTime: now, ScanBy: "TimestampDescending",
    }));

    const resultsMap: Record<string, Record<string, number | { value: number }[]>> = {};
    response.MetricDataResults?.forEach((res) => {
      const id = res.Id!;
      const parts = id.split("_");
      if (parts.length < 3) return;
      const key = `${parts[0]}_${parts[1]}`;
      const metric = parts[2];
      if (!resultsMap[key]) resultsMap[key] = {};

      if (metric === "hist") {
        resultsMap[key].history = (res.Values || []).map((v) => ({ value: v })).reverse().slice(-60);
      } else if (res.Values && res.Values.length > 0) {
        resultsMap[key][metric] = res.Values[0];
      }
    });

    return await Promise.all(instances.map(async (inst) => {
      const key = `${inst.type}_${inst.id.replace(/[^a-zA-Z0-9]/g, "")}`;
      const data = resultsMap[key];
      if (!data) return inst;

      if (inst.type === "ec2") {
        const memory = (data.mem as number) ?? inst.memory;
        const disk_percent = (data.disk as number) ?? inst.disk_percent;
        const [memoryAvailable, diskAvailable] = memory == null || disk_percent == null
          ? await Promise.all([
              memory == null ? isCwAgentMetricAvailable(cw, inst.id, "mem_used_percent") : true,
              disk_percent == null ? isCwAgentMetricAvailable(cw, inst.id, "disk_used_percent") : true,
            ])
          : [true, true];
        return {
          ...inst,
          cpu: (data.cpu as number) ?? inst.cpu,
          memory,
          disk_percent,
          memoryUnavailableReason: memory == null ? (memoryAvailable ? null : "agent_missing" as const) : null,
          diskUnavailableReason: disk_percent == null ? (diskAvailable ? null : "agent_missing" as const) : null,
          load1: (data.load as number) ?? null,
          networkIn: ((data.nin as number ?? 0) / 60) * 8 / 1_000_000,
          networkOut: ((data.nout as number ?? 0) / 60) * 8 / 1_000_000,
          cpuHistory: (data.history as { value: number }[])?.length ? (data.history as { value: number }[]) : inst.cpuHistory,
        };
      } else {
        const free = data.free as number | null | undefined;
        const usedGb = free == null ? inst.storage : inst.storage_total - free / 1024 ** 3;
        return {
          ...inst,
          cpu: (data.cpu as number) ?? inst.cpu,
          connections: (data.conn as number) ?? inst.connections,
          storage: Math.max(0, usedGb),
          readIops: (data.readi as number) ?? 0,
          writeIops: (data.writei as number) ?? 0,
          cpuHistory: (data.history as { value: number }[])?.length ? (data.history as { value: number }[]) : inst.cpuHistory,
        };
      }
    }));
  } catch (error) {
    console.error(`Metric fetch error for ${region}:`, error);
    return instances;
  }
}

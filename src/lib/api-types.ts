// The API contract as TypeScript. Backend routes build these shapes; UI pages consume them. Change here first.
// Every endpoint below returns the envelope  { success: true, data: <T>, message: null }  or
// { success: false, data: null, message: "<reason>" }  (see src/lib/api-response.ts).
import type { AgentStatus, CheckStatus, ComponentStatus, HealthStatus, Hosting, IncidentStatus, NotificationStatus, Severity } from "./status";
import type { ComponentCategory } from "./components";
import type { OsFamily } from "./os-family";

export type Envelope<T> = { success: true; data: T; message: null } | { success: false; data: null; message: string };

export type ComponentCounts = { running: number; failed: number; stopped: number; total: number };

/** GET /api/servers → { servers: ServerDto[] } ;  GET /api/servers/{id} → { server: ServerDto } */
export type ServerDto = {
  id: string; name: string;
  hostLabel: string;                     // the label operators typed (often an IP)
  environment: Hosting;                  // "aws" | "on_prem"  (sourceType in the spec)
  tags: string[];
  agentStatus: AgentStatus;              // connected | stale | offline | pending
  healthStatus: HealthStatus;            // healthy | unhealthy | unknown
  healthReasons: string[];               // why unhealthy, human readable, most important first
  lastHeartbeat: string | null; heartbeatAgeSec: number | null; lastHealthCheckAt: string | null;
  cpuPercent: number | null; memPercent: number | null; diskPercent: number | null;
  docker: ComponentCounts; services: ComponentCounts; processes: ComponentCounts; databases: ComponentCounts;
  checks: ChecksSummary;
  failing: Array<{ checkId: string; name: string; checkType: string; category: ComponentCategory | "other"; since: string | null; acknowledged: boolean; snoozed: boolean }>;
  crashLooping: number;                  // systemd units + PM2 processes restarting in a loop right now
  agent: { version: string | null; hostname: string | null; ip: string | null; os: string | null; uptimeSec: number | null; cpuPercent: number | null; memMb: number | null; lastError: string | null; lastErrorAt: string | null };
  /** Working-hours schedule for notifications (null = none configured). `paused` = enabled and outside the working period right now. */
  notificationSchedule: { enabled: boolean; timezone: string; days: number[]; start: string; end: string; paused: boolean; description: string } | null;
  checkIntervalSec: number; awsInstanceId: string | null; awsRegion: string | null; createdAt: string; osFamily: OsFamily | null;
};

export type ChecksSummary = { total: number; passing: number; failing: number; active: number; disabled: number };

/** GET /api/servers/{id}/docker?status=running|failed|stopped  → { containers: DockerDto[]; counts } */
export type DockerDto = {
  name: string; image: string | null; status: ComponentStatus; rawStatus: string | null; health: string | null; ports: string | null;
  cpuPercent: number | null; memPercent: number | null; restartCount: number | null; uptime: string | null; error: string | null;
  category: ComponentCategory; monitored: boolean; checkId: string | null; updatedAt: string;
};

/** GET /api/servers/{id}/services?status=running|failed|stopped&kind=service|timer|process  → { services: ServiceDto[]; counts } */
export type ServiceDto = {
  kind: "service" | "timer" | "process"; name: string; owner: string | null;   // owner = OS user for PM2 processes
  status: ComponentStatus; rawState: string | null; enabledState: string | null; restartCount: number | null; uptime: string | null; error: string | null;
  category: ComponentCategory; monitored: boolean; checkId: string | null; updatedAt: string;
};

/** GET /api/systemd/units — fleet-wide systemd service/timer inventory, every server joined (non-enveloped; see api-client.legacyGet) */
export type SystemdUnitDto = {
  serverId: string; serverName: string; environment: Hosting; unitType: "service" | "timer"; name: string;
  activeState: string | null; enabledState: string | null; lastResult: string | null;
  restartCount: number | null; crashLooping: boolean; updatedAt: string; status: ComponentStatus;
  /** True only when an enabled check exists for this unit — the agent auto-discovers every unit on the box
   * (including stock OS services like systemd-journald/cron/NetworkManager), most of which are never monitored. */
  monitored: boolean; checkId: string | null;
};

/** GET /api/servers/{id}/metrics?range=1H|6H|24H|7D|30D → current values + status + trend */
export type MetricsDto = {
  current: { cpu: MetricPoint; memory: MetricPoint; disk: MetricPoint };
  trend: Array<{ at: string; cpuPercent: number | null; memPercent: number | null; diskPercent: number | null }>;
};
export type MetricPoint = { percent: number | null; status: "ok" | "warning" | "critical" | "unknown"; warningAt: number; criticalAt: number };

/** GET /api/servers/{id}/checks?status=&enabled=&type=&category=&q=&frequency=  → { checks, summary } */
export type CheckDto = {
  id: string; serverId: string; name: string; checkType: string; target: string; category: ComponentCategory | "other";
  status: CheckStatus; enabled: boolean; frequencySec: number; lastChecked: string | null; lastSuccess: string | null; lastFailure: string | null;
  failureReason: string | null; severity: Severity; hasOpenIncident: boolean;
};

/** GET|PUT /api/servers/{id}/configuration */
export type ServerConfigurationDto = {
  server: { id: string; name: string; hostLabel: string; environment: Hosting; awsInstanceId: string | null; awsRegion: string | null; osFamily: OsFamily | null };
  checkIntervalSec: number;                                           // 10 | 30 | 60 | 300
  monitoring: { services: boolean; docker: boolean; processes: boolean; databases: boolean };   // category master switches
  components: Array<{ kind: "service" | "timer" | "container" | "pm2"; category: ComponentCategory; name: string; owner: string | null; status: ComponentStatus; monitored: boolean; checkId: string | null }>;
};
export type ServerConfigurationUpdate = Partial<{
  displayName: string; hostname: string; environment: Hosting; awsInstanceId: string | null; awsRegion: string | null; checkIntervalSec: number; osFamily: OsFamily | null;
  monitoring: Partial<ServerConfigurationDto["monitoring"]>;
  components: Array<{ kind: "service" | "timer" | "container" | "pm2"; name: string; owner?: string; monitor: boolean }>;
}>;

/** GET /api/agents  (client-side table; optional ?q=&status=&hosting=&sort=&order=&page=&pageSize=) */
export type AgentDto = {
  id: string; serverId: string; serverName: string; environment: Hosting; status: AgentStatus; version: string | null; hostname: string | null;
  lastHeartbeat: string | null; heartbeatAgeSec: number | null; ip: string | null; os: string | null;
  cpuPercent: number | null; memPercent: number | null; diskPercent: number | null; uptimeSec: number | null; lastError: string | null; checkIntervalSec: number;
};
export type AgentsResponse = { agents: AgentDto[]; summary: { total: number; healthy: number; stale: number; offline: number; pending: number }; page?: { page: number; pageSize: number; totalItems: number } };

/** GET /api/pm2 (legacy, non-envelope — see `legacyGet`): one row per PM2 process, across every server, plus every
 * live server (status active|stale) so the fleet page can show "no PM2 data yet" for ones whose agent hasn't
 * reported PM2. `status` is PM2's own raw state ("online" | "errored" | "stopped" | …) — run it through
 * `pm2Status()` from "@/lib/component-status" for the running/failed/stopped vocabulary. */
export type Pm2ProcessDto = {
  serverId: string; serverName: string; owner: string; name: string; pmId: number | null; pid: number | null; status: string;
  restarts: number; unstableRestarts: number; startedAt: string | null; cpuPercent: number | null; memoryBytes: number | null;
  execMode: string | null; crashLooping: boolean; updatedAt: string;
  /** True only when an enabled check exists for this process — PM2 processes are auto-discovered with no
   * check required, so most of them (anything not deliberately turned on) are not actually monitored. */
  monitored: boolean; checkId: string | null;
};
export type Pm2ServerDto = { id: string; name: string; status: string; agentVersion: string | null };
export type Pm2Response = { processes: Pm2ProcessDto[]; servers: Pm2ServerDto[] };

/** GET /api/incidents  (≤500, newest first; optional server-side ?status=&severity=&serverId=&hosting=&type=&autoResolved=&q=&from=&to=) */
export type IncidentDto = {
  id: string; title: string; status: IncidentStatus; acknowledged: boolean; severity: Severity;
  serverId: string | null; serverName: string | null; environment: Hosting | null;
  type: string;                                   // issue type label e.g. "Service down"
  category: ComponentCategory | "other"; target: string;      // affected service / container / process / database / url
  createdAt: string; resolvedAt: string | null; autoResolved: boolean; resolutionType: "auto" | "manual" | null;
  errorDetails: string | null; checkId: string; hasReport: boolean; escalatedAt: string | null;
};

/** GET /api/notifications/history  → { notifications, channels } (channel stats for the last 30 days) */
export type NotificationDto = {
  id: string; incidentId: string; serverId: string | null; serverName: string | null; environment: Hosting | null;
  channel: "teams" | "smtp" | "power_automate" | "slack" | "teams_webhook" | "pagerduty" | "webhook" | "google_chat" | "email"; channelLabel: string;
  eventType: "failure" | "recovery" | "reminder" | "escalation" | "delivery_failure"; typeLabel: string;
  incidentTitle: string; severity: Severity; status: NotificationStatus; retryCount: number;
  createdAt: string; sentAt: string | null; nextAttemptAt: string | null; error: string | null; skipReason: string | null;
};
export type NotificationChannelStats = { channel: string; sent: number; pending: number; failed: number; skipped: number; lastSentAt: string | null };

/** GET /api/dashboard/summary — the top cards of the Dashboard page */
export type DashboardSummaryDto = {
  servers: { total: number; healthy: number; unhealthy: number; unknown: number; aws: number; onPrem: number };
  agents: { total: number; connected: number; stale: number; offline: number };
  incidents: { open: number; critical: number; autoResolvedToday: number; resolvedToday: number };
  checks: { total: number; passing: number; failing: number; disabled: number };
  notifications: { failedLast24h: number; pending: number };
  pipeline: { status: "ok" | "degraded" | "stopped"; reasons: string[] };
  trends?: {
    unhealthy: number[];
    incidents: number[];
    agentsOff: number[];
    failing: number[];
  };
};

// Fleet-wide Docker inventory (across every server). Unlike the rest of this file, these three routes
// return their payload directly ({ images }/{ networks }/{ volumes }), not the { success, data, message }
// envelope — fetch them with `legacyGet`, the same as /uptime and /auth/me.
/** GET /api/docker/images → { images: DockerImageDto[] } */
export type DockerImageDto = { serverId: string; serverName: string; repository: string; tag: string; size: string | null; createdSince: string | null };
/** GET /api/docker/networks → { networks: DockerNetworkDto[] } */
export type DockerNetworkDto = { serverId: string; serverName: string; name: string; driver: string | null };
/** GET /api/docker/volumes → { volumes: DockerVolumeDto[] } */
export type DockerVolumeDto = { serverId: string; serverName: string; name: string; driver: string | null; mountpoint: string | null };

/** Real-time: GET /api/stream (Server-Sent Events) and polling fallback GET /api/changes?since=<id> → { events, latestId } */
export type StatusEventType =
  | "server.health_changed" | "agent.connected" | "agent.disconnected" | "service.failed" | "service.recovered"
  | "docker.failed" | "docker.recovered" | "incident.created" | "incident.auto_resolved" | "incident.resolved";
export type StatusEventDto = { id: number; at: string; type: StatusEventType; serverId: string | null; serverName: string | null; subject: string | null; detail: string | null };

/** GET /api/servers/{id}/host → what runs on / belongs to the machine itself (agent 0.7.0+). Windows services and macOS launchd jobs are
 * `services`; systemd units stay in /services. */
export type HostDto = {
  services: Array<{ kind: "windows_service" | "launchd_job"; name: string; displayName: string | null; state: string; startType: string | null; pid: number | null; lastExit: number | null; updatedAt: string; monitored: boolean; checkId: string | null }>;
  topProcesses: Array<{ pid: number; name: string; cpuPercent: number | null; memMb: number | null }>;
  scheduledTasks: Array<{ kind: "windows_task" | "cron"; name: string; state: string; lastRun: string | null; lastResult: number | null; nextRun: string | null }>;
  volumes: Array<{ mount: string; label: string | null; fsType: string | null; totalGb: number; usedGb: number; percent: number }>;
  listeningPorts: Array<{ address: string; port: number; processName: string | null; pid: number | null }>;
  network: Array<{ name: string; rxBps: number | null; txBps: number | null }>;
  bootTime: string | null;
  uptimeSec: number | null;
};

/** Ticket created in Jira / GitHub / Linear / ServiceNow for an incident. GET /api/incidents/[id] returns `externalTickets: ExternalTicketDto[]`. */
export type ExternalTicketDto = {
  id: string; kind: "jira" | "github" | "linear" | "servicenow"; integration: string; key: string | null; url: string | null;
  status: "pending" | "open" | "closed" | "failed"; error: string | null;
};

/** GET /api/servers/{id}/interfaces → latest per-interface state and bits/sec from the device's 'snmp_interfaces' checks, plus a bucketed series over `hours`.
 * `inBps`/`outBps` are null when a rate cannot be computed honestly (first sample, counter reset, ambiguous 32-bit wrap). */
export type InterfaceDto = {
  checkId: string; ifIndex: number; name: string; alias: string | null; operStatus: number; operStatusLabel: string; speedBps: number | null;
  inBps: number | null; outBps: number | null; counterBits: 32 | 64; sampledAt: string; series: Array<{ t: string; inBps: number | null; outBps: number | null }>;
};
export type InterfacesDto = { hours: number; checks: Array<{ id: string; name: string; enabled: boolean; intervalSec: number }>; interfaces: InterfaceDto[] };

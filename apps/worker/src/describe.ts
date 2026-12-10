// Human wording for alerts. The worker's tsconfig (rootDir "src") cannot import src/lib, so the few pure helpers it needs
// from src/lib/components.ts are mirrored here; tests/worker-describe.test.ts asserts the two stay identical.
export type Category = "service" | "docker" | "process" | "database" | "other";

const DATABASE_RE = /(postgres|mysql|mysqld|mariadb|mongo|redis|memcached|elasticsearch|opensearch|cassandra|influx|clickhouse|couchdb|rethinkdb|etcd)/i;
const KIND: Record<string, "service" | "timer" | "container" | "pm2" | undefined> = { systemd_service: "service", systemd_timer: "timer", docker_container: "container", pm2_process: "pm2" };

export function checkCategory(checkType: string, name: string, config: Record<string, unknown> | null, image?: string | null): Category {
  const kind = KIND[checkType];
  if (!kind) return "other";
  const component = componentName(checkType, name, config);
  if (DATABASE_RE.test(component.replace(/\.(service|timer)$/, "")) || (kind === "container" && image && DATABASE_RE.test(image))) return "database";
  return kind === "container" ? "docker" : kind === "pm2" ? "process" : "service";
}

export function issueLabel(checkType: string, category?: Category): string {
  if (category === "database") return "Database unhealthy";
  switch (checkType) {
    case "systemd_service": return "Service down";
    case "systemd_timer": return "Scheduled job failing";
    case "docker_container": return "Docker container down";
    case "pm2_process": return "PM2 process down";
    case "windows_service": return "Windows service down";
    case "launchd_job": return "macOS launchd job down";
    case "agent_heartbeat": return "Agent not reporting (server may be down)";
    case "website": return "Website down";
    case "ssl": return "SSL certificate problem";
    case "domain": return "Domain expiring or lookup failing";
    case "dns": return "DNS resolution problem";
    case "tcp": return "TCP port unreachable";
    case "api_flow": return "API flow failing";
    case "ping": return "Device not answering ping";
    case "snmp": return "SNMP check failing";
    case "heartbeat": return "Scheduled job missed its check-in";
    case "metric_rule": return "Metric alert rule firing";
    case "external_alert": return "External alert firing";
    case "k8s_workload": return "Kubernetes workload unhealthy";
    case "k8s_node": return "Kubernetes node unhealthy";
    default: return "Check failing";
  }
}

export function componentName(checkType: string, name: string, config: Record<string, unknown> | null): string {
  const c = config ?? {};
  if (checkType === "systemd_service" || checkType === "systemd_timer") return typeof c.unit === "string" ? c.unit : name;
  if (checkType === "docker_container") return typeof c.container === "string" ? c.container : name;
  if (checkType === "windows_service") return typeof c.service === "string" ? c.service : name;
  if (checkType === "launchd_job") return typeof c.label === "string" ? c.label : name;
  if (checkType === "pm2_process") return typeof c.owner === "string" && typeof c.name === "string" ? `${c.owner}/${c.name}` : name;
  if (checkType === "website") return typeof c.url === "string" ? c.url : name;
  if (checkType === "ssl" || checkType === "dns" || checkType === "tcp" || checkType === "ping" || checkType === "snmp") return typeof c.hostname === "string" ? c.hostname : name;
  if (checkType === "domain") return typeof c.domain === "string" ? c.domain : name;
  if (checkType === "api_flow") return name;
  return name;
}

/** Which transition event a failing/recovering check maps to (only service and docker flips are in the real-time feed). */
export function flipEventPrefix(checkType: string): "service" | "docker" | null {
  if (checkType === "docker_container") return "docker";
  if (checkType === "systemd_service" || checkType === "systemd_timer" || checkType === "pm2_process") return "service";
  return null;
}

const SECRET_RE = /((?:pass(?:word)?|secret|token|api[-_]?key|authorization|bearer)\s*[=:]\s*)\S+/gi;
const redact = (line: string) => line.replace(SECRET_RE, "$1[redacted]");

export type FailureDetails = { state: string | null; reason: string | null; error: string | null; restarts: number | null; statusCode: number | null; logExcerpt: string[] };

/** The facts an on-call person needs from the latest FAILING check result: state, reason, error, restarts and the last few log lines. */
export function failureDetails(detail: unknown): FailureDetails {
  const d = (detail && typeof detail === "object" ? detail : {}) as Record<string, unknown>;
  const text = (v: unknown, max = 300) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
  const logs = Array.isArray(d.recentLogs) ? d.recentLogs : typeof d.recentLogs === "string" ? d.recentLogs.split("\n") : [];
  return {
    state: text(d.state), reason: text(d.reason), error: text(d.error),
    restarts: typeof d.restarts === "number" ? d.restarts : null, statusCode: typeof d.statusCode === "number" ? d.statusCode : null,
    logExcerpt: logs.filter((l): l is string => typeof l === "string" && l.trim().length > 0).slice(-5).map((l) => redact(l.trim().slice(0, 200))),
  };
}

export function failureSummaryLine(f: FailureDetails): string | null {
  const parts = [f.reason, f.error, f.state ? `state: ${f.state}` : null, f.restarts !== null && f.restarts > 0 ? `${f.restarts} restarts` : null, f.statusCode !== null && f.statusCode >= 400 ? `HTTP ${f.statusCode}` : null].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

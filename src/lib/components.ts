// How the dashboard groups the things an agent reports. Pure functions, shared by API routes and the UI.
export type ComponentKind = "service" | "timer" | "container" | "pm2";
export type ComponentCategory = "service" | "docker" | "process" | "database";

const DATABASE_RE = /(postgres|mysql|mysqld|mariadb|mongo|redis|memcached|elasticsearch|opensearch|cassandra|influx|clickhouse|couchdb|rethinkdb|etcd)/i;

/** Databases are recognised by name (unit, container or image); everything else falls into its natural bucket. */
export function categorize(kind: ComponentKind, name: string, image?: string | null): ComponentCategory {
  if (DATABASE_RE.test(name.replace(/\.(service|timer)$/, "")) || (kind === "container" && image && DATABASE_RE.test(image))) return "database";
  if (kind === "container") return "docker";
  if (kind === "pm2") return "process";
  return "service";
}

export const CHECK_TYPE_TO_KIND: Record<string, ComponentKind | null> = {
  systemd_service: "service", systemd_timer: "timer", docker_container: "container", pm2_process: "pm2",
};

/** Human label for the kind of problem a check type represents (used in incidents and notifications). */
export function issueLabel(checkType: string, category?: ComponentCategory): string {
  if (category === "database") return "Database unhealthy";
  switch (checkType) {
    case "systemd_service": return "Service down";
    case "systemd_timer": return "Scheduled job failing";
    case "docker_container": return "Docker container down";
    case "pm2_process": return "PM2 process down";
    case "agent_heartbeat": return "Agent not reporting (server may be down)";
    case "website": return "Website down";
    case "ssl": return "SSL certificate problem";
    default: return "Check failing";
  }
}

/** The thing a check watches, as shown to humans: unit / container / "user/process" / url. */
export function componentName(checkType: string, name: string, config: Record<string, unknown> | null): string {
  const c = config ?? {};
  if (checkType === "systemd_service" || checkType === "systemd_timer") return typeof c.unit === "string" ? c.unit : name;
  if (checkType === "docker_container") return typeof c.container === "string" ? c.container : name;
  if (checkType === "pm2_process") return typeof c.owner === "string" && typeof c.name === "string" ? `${c.owner}/${c.name}` : name;
  if (checkType === "website") return typeof c.url === "string" ? c.url : name;
  if (checkType === "ssl") return typeof c.hostname === "string" ? c.hostname : name;
  return name;
}

export const AGENT_CONNECTED_SEC = 90;
export const AGENT_STALE_SEC = 600;
export type AgentState = "connected" | "stale" | "offline" | "pending";

export function agentState(status: string, heartbeatAgeSec: number | null): AgentState {
  if (status === "pending" || heartbeatAgeSec === null) return "pending";
  if (heartbeatAgeSec <= AGENT_CONNECTED_SEC) return "connected";
  if (heartbeatAgeSec <= AGENT_STALE_SEC) return "stale";
  return "offline";
}

// F13 — pure helpers for empty / error states. No React, no DOM: everything here is unit-tested
// in tests/f13-states.test.ts.

/* ------------------------------------------------------------------------------------------------
 * Agent install command
 * ------------------------------------------------------------------------------------------------ */

export type InstallMethod = "full" | "docker" | "systemd";
export const INSTALL_METHODS: readonly InstallMethod[] = ["full", "docker", "systemd"];
export const INSTALL_METHOD_LABEL: Record<InstallMethod, string> = { full: "Docker (full)", docker: "Docker only", systemd: "systemd" };

export const AGENT_IMAGE = "jigyasusinghchouhan/monitor-agent:latest";
/** Shown in place of the token when the viewer has none (viewers, or before an admin generates one). */
export const TOKEN_PLACEHOLDER = "<ENROLLMENT_TOKEN>";

/** Strip characters that would break out of a double-quoted shell string (or add a new line). */
export function shellQuoteSafe(value: string): string {
  return value.replace(/["`$\\\r\n]/g, "").trim();
}

/**
 * The copy-ready agent install command. Text is identical to the one EnrollmentModal shows, so a
 * command copied from either place behaves the same. Without a token the placeholder is used.
 */
export function buildInstallCommand({ method, origin, token }: { method: InstallMethod; origin: string; token?: string | null }): string {
  const url = shellQuoteSafe(origin);
  const tok = token ? shellQuoteSafe(token) || TOKEN_PLACEHOLDER : TOKEN_PLACEHOLDER;
  // Paste-and-run, nothing to copy to the server. The first line clears a previous agent and its saved credential: that
  // credential is dead once a server is removed and re-added, and the agent would otherwise never use the new token.
  const reset = "sudo docker rm -f monitor-agent 2>/dev/null; sudo docker volume rm monitor-agent-data 2>/dev/null";
  const env = `-e MONITOR_URL="${url}" -e MONITOR_ENROLLMENT_TOKEN="${tok}"`;
  const mounts = "-v /var/run/docker.sock:/var/run/docker.sock -v /:/hostfs:ro -v monitor-agent-data:/var/lib/monitor-agent";
  if (method === "full") return `${reset}\nsudo docker run -d --pull always --name monitor-agent --restart unless-stopped \\\n  --pid=host --cap-add SYS_PTRACE --cap-add SYS_ADMIN --security-opt apparmor=unconfined \\\n  ${env} -e MONITOR_SYSTEMD_VIA_NSENTER=true \\\n  ${mounts} \\\n  ${AGENT_IMAGE}`;
  if (method === "docker") return `${reset}\nsudo docker run -d --pull always --name monitor-agent --restart unless-stopped \\\n  ${env} \\\n  ${mounts} \\\n  ${AGENT_IMAGE}`;
  return `export MONITOR_URL="${url}"\nexport MONITOR_ENROLLMENT_TOKEN="${tok}"\nsudo -E bash scripts/install-agent.sh`;
}

/** The one-line hint under the command (same wording as EnrollmentModal). */
export function installMethodHint(method: InstallMethod): string {
  if (method === "full") return "Run on the server — only Docker is needed. Monitors Docker, systemd services and PM2 from one container (root-equivalent on that host).";
  if (method === "docker") return "Run on the server — only Docker is needed. Docker containers and resources only; no systemd or PM2.";
  return "Needs the Monitor repo (apps/agent) checked out on the server, plus Node.js 20+.";
}

/** A server whose agent has never sent a heartbeat ("pending" = enrolled/created but never reported). */
export function agentNeverReported(server: { agentStatus: string; lastHeartbeat: string | null }): boolean {
  return server.agentStatus === "pending" || server.lastHeartbeat == null;
}

/* ------------------------------------------------------------------------------------------------
 * Error details
 * ------------------------------------------------------------------------------------------------ */

const SECRET_KEYS = "(?:token|secret|password|passwd|api[_-]?key|authorization|cookie)";
const KEY_VALUE_RE = new RegExp(`([A-Za-z0-9_-]*${SECRET_KEYS})(\\s*["']?\\s*[:=]\\s*["']?)([^\\s"',;&}]+)`, "gi");
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;

/** Mask anything that looks like a credential so a details panel never shows (or lets users copy) one. */
export function redactSecrets(text: string): string {
  return text.replace(BEARER_RE, "Bearer [redacted]").replace(KEY_VALUE_RE, (_m, key: string, sep: string, value: string) => (value === "Bearer" || value === "[redacted]" ? `${key}${sep}${value}` : `${key}${sep}[redacted]`));
}

/** HTTP status carried by an ApiError-like object, or parsed from "Request failed (503)." text. */
export function errorStatus(error: unknown): number | null {
  if (error && typeof error === "object" && "status" in error) {
    const s = (error as { status?: unknown }).status;
    if (typeof s === "number" && s > 0) return s;
  }
  const text = typeof error === "string" ? error : error instanceof Error ? error.message : "";
  const m = /\((\d{3})\)/.exec(text);
  return m ? Number(m[1]) : null;
}

function describeOne(error: unknown, depth: number): string {
  if (error === null || error === undefined || error === "") return "";
  if (typeof error === "string") return error.trim();
  if (error instanceof Error) {
    const lines = [error.name && error.name !== "Error" ? `${error.name}: ${error.message}` : error.message];
    const status = errorStatus(error);
    if (status && !error.message.includes(`(${status})`)) lines.push(`HTTP status: ${status}`);
    const cause = (error as { cause?: unknown }).cause;
    if (cause !== undefined && depth < 3) {
      const inner = describeOne(cause, depth + 1);
      if (inner) lines.push(`Caused by: ${inner}`);
    }
    return lines.filter(Boolean).join("\n");
  }
  if (typeof error === "object") {
    try { return JSON.stringify(error, null, 2) ?? String(error); } catch { return String(error); }
  }
  return String(error);
}

/**
 * Turn whatever a failed call produced (Error, ApiError, a string, a JSON payload) into the text for
 * the "Show details" panel: readable, secrets masked, bounded in length.
 */
export function formatErrorDetails(error: unknown, maxLength = 4000): string {
  const text = redactSecrets(describeOne(error, 0));
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(0, maxLength))}… (truncated)`;
}

/** A short human headline for an API failure, chosen by status (falls back to `fallback`). */
export function errorHeadline(error: unknown, fallback = "Unable to retrieve data."): string {
  const status = errorStatus(error);
  if (status === 401) return "Your session has expired.";
  if (status === 403) return "You don't have access to this.";
  if (status === 404) return "Not found.";
  if (status === 429) return "Too many requests — try again in a moment.";
  if (status !== null && status >= 500) return "The monitor server had a problem.";
  const text = typeof error === "string" ? error : error instanceof Error ? error.message : "";
  if (/could not reach|failed to fetch|network/i.test(text)) return "Could not reach the server.";
  return fallback;
}

/* ------------------------------------------------------------------------------------------------
 * Empty-state presets
 * ------------------------------------------------------------------------------------------------ */

/** Names accepted by `<EmptyState icon="…">` / `<ErrorState icon="…">` (mapped to lucide icons). */
export const STATE_ICON_PRESETS = ["inbox", "search", "servers", "agent", "containers", "processes", "services", "checks", "incidents-clear", "all-clear", "notifications", "error", "offline", "clock"] as const;
export type StateIconPreset = (typeof STATE_ICON_PRESETS)[number];

export function isStateIconPreset(value: unknown): value is StateIconPreset {
  return typeof value === "string" && (STATE_ICON_PRESETS as readonly string[]).includes(value);
}

/** `{ label, onClick | href }` passed as an EmptyState / ErrorState action (instead of a ReactNode). */
export type StateActionSpec = { label: string; onClick?: () => void; href?: string; variant?: "primary" | "secondary" | "ghost" };

export function isStateActionSpec(value: unknown): value is StateActionSpec {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !("$$typeof" in value)
    && typeof (value as { label?: unknown }).label === "string";
}

/** Ready-made DataTable empty copy (spread it: `<DataTable emptyIcon={…} {...F13_EMPTY.containers} …/>`). */
export const F13_EMPTY = {
  containers: {
    emptyTitle: "No containers",
    emptyBody: "This server's agent hasn't reported any Docker containers. If Docker runs here, make sure the agent can read the Docker socket.",
  },
  services: {
    emptyTitle: "No services or PM2 processes",
    emptyBody: "Nothing reported yet. systemd services and databases appear after the agent's next discovery; PM2 processes appear once PM2 is running on the server.",
  },
} as const;

/** Copy shared by the F13 components. */
export const F13_COPY = {
  agentNotInstalled: { title: "Agent not installed yet" },
  offline: { title: "You're offline", description: "Data on screen may be out of date. It refreshes automatically when the connection returns." },
  backOnline: { title: "Back online", description: "Live data is refreshing again." },
} as const;

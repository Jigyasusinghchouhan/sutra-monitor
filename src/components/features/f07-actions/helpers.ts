// F07 — pure helpers for the server "Actions" menu. No React / DOM here so tests/f07-actions.test.ts can import it.
import type { DockerDto, ServerConfigurationDto, ServerDto, ServiceDto } from "@/lib/api-types";
import type { ComponentStatus } from "@/lib/status";

/** The signed-in user's role as returned by GET /api/auth/me (`admin` | `viewer`); null while unknown. */
export type ViewerRole = string | null;

/** Mirrors src/lib/authz.ts: only `admin` holds commands:execute / logs:read / servers:write. Unknown → read-only. */
export const isAdminRole = (role: ViewerRole): boolean => role === "admin";

export type MonitoringKey = "docker" | "services" | "processes";
export type MonitoringState = Pick<ServerConfigurationDto["monitoring"], MonitoringKey>;
export const MONITORING_CATEGORIES: ReadonlyArray<{ key: MonitoringKey; label: string; noun: string }> = [
  { key: "docker", label: "Docker", noun: "container" },
  { key: "services", label: "Services", noun: "systemd service and timer" },
  { key: "processes", label: "PM2", noun: "PM2 process" },
];

export type ActionId = "restart" | "logs" | `monitor:${MonitoringKey}` | "copy-ip" | "copy-hostname" | "copy-id" | "open-agents" | "enroll";
export type ActionGroup = "Operate" | "Monitoring" | "Copy" | "Go to" | "Admin";
export const ACTION_GROUP_ORDER: readonly ActionGroup[] = ["Operate", "Monitoring", "Copy", "Go to", "Admin"];

export type ActionItem = {
  id: ActionId;
  group: ActionGroup;
  label: string;
  hint?: string;
  /** action = plain menuitem, toggle = menuitemcheckbox, link = navigates */
  kind: "action" | "toggle" | "link";
  href?: string;
  checked?: boolean;
  disabled?: boolean;
  /** Safe for viewers (copy + links). Everything else is admin-only. */
  readOnly: boolean;
};

export type CopyValues = { ip: string | null; hostname: string | null; id: string };

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
export function isIpAddress(value: string | null | undefined): boolean {
  const v = (value ?? "").trim();
  if (!v) return false;
  const m = IPV4_RE.exec(v);
  if (m) return m.slice(1).every((part) => Number(part) <= 255);
  return /^[0-9a-f:.]+$/i.test(v) && (v.match(/:/g)?.length ?? 0) >= 2;
}

/** IP / hostname / id to copy. The agent's reported values win; `hostLabel` (what the operator typed) fills the gap. */
export function copyValuesFor(server: Pick<ServerDto, "id" | "hostLabel" | "agent">): CopyValues {
  const label = (server.hostLabel ?? "").trim();
  const ip = server.agent.ip?.trim() || (isIpAddress(label) ? label : "");
  const hostname = server.agent.hostname?.trim() || (label && !isIpAddress(label) ? label : "");
  return { ip: ip || null, hostname: hostname || null, id: server.id };
}

/** The menu for a role. Viewers only get read-only items (copy + links); admins get everything. */
export function buildActionItems(opts: { role: ViewerRole; copy: CopyValues; monitoring: MonitoringState | null; busy?: boolean }): ActionItem[] {
  const { role, copy, monitoring, busy = false } = opts;
  const items: ActionItem[] = [];
  const admin = isAdminRole(role);

  if (admin) {
    items.push({ id: "restart", group: "Operate", label: "Restart…", hint: "Service, container or PM2 process", kind: "action", disabled: busy, readOnly: false });
    items.push({ id: "logs", group: "Operate", label: "View logs…", hint: "Pick a component", kind: "action", readOnly: false });
    for (const c of MONITORING_CATEGORIES) {
      const known = monitoring !== null;
      const on = monitoring ? monitoring[c.key] : undefined;
      items.push({
        id: `monitor:${c.key}`, group: "Monitoring", label: `${c.label} monitoring`,
        hint: !known ? "Loading…" : on ? "ON" : "OFF",
        kind: "toggle", checked: on, disabled: !known || busy, readOnly: false,
      });
    }
  }

  items.push({ id: "copy-ip", group: "Copy", label: "Copy IP", hint: copy.ip ?? "Not reported", kind: "action", disabled: !copy.ip, readOnly: true });
  items.push({ id: "copy-hostname", group: "Copy", label: "Copy hostname", hint: copy.hostname ?? "Not reported", kind: "action", disabled: !copy.hostname, readOnly: true });
  items.push({ id: "copy-id", group: "Copy", label: "Copy server id", hint: shortId(copy.id), kind: "action", disabled: !copy.id, readOnly: true });
  items.push({ id: "open-agents", group: "Go to", label: "Open in Agents", kind: "link", href: AGENTS_HREF, readOnly: true });

  if (admin) items.push({ id: "enroll", group: "Admin", label: "Generate enrollment token", hint: "Shown once", kind: "action", disabled: busy, readOnly: false });

  return items;
}

export const AGENTS_HREF = "/agents";

export function shortId(id: string): string {
  return id.length > 13 ? `${id.slice(0, 8)}…` : id;
}

/** Items bucketed in display order; empty groups are dropped. */
export function groupActionItems(items: ActionItem[]): Array<{ group: ActionGroup; items: ActionItem[] }> {
  return ACTION_GROUP_ORDER.map((group) => ({ group, items: items.filter((i) => i.group === group) })).filter((g) => g.items.length > 0);
}

/** Wrap-around index for arrow-key navigation; -1 when there is nothing to focus. */
export function wrapIndex(current: number, delta: number, length: number): number {
  if (length <= 0) return -1;
  const start = current < 0 ? (delta > 0 ? -1 : 0) : current;
  return (((start + delta) % length) + length) % length;
}

// ---------------------------------------------------------------- component picker (Restart… / View logs…)

/** Same values the dashboard's restart buttons send to POST /api/servers/{id}/commands (api.restart). */
export type RestartCommand = "restart_service" | "restart_container" | "restart_pm2";
/** Same union as LogsModal's `targetType`. */
export type LogTargetType = "systemd_service" | "systemd_timer" | "docker_container" | "pm2_process";
export type PickerGroup = "Containers" | "Services" | "PM2 processes";
export const PICKER_GROUP_ORDER: readonly PickerGroup[] = ["Containers", "Services", "PM2 processes"];
export type PickerMode = "restart" | "logs";

export type PickerTarget = {
  key: string;
  group: PickerGroup;
  /** Human label — the same one the dashboard's confirm() uses (container / unit / PM2 name). */
  label: string;
  sub: string | null;
  status: ComponentStatus;
  /** Exact `target` for the commands + logs endpoints (PM2: `owner:name`). */
  target: string;
  /** null when the backend would refuse a restart (the agent itself, PM2 without an owner). */
  restart: RestartCommand | null;
  logType: LogTargetType;
  checkId: string | null;
};

const AGENT_UNIT_RE = /^monitor-agent(\.service)?$/;
/** PM2 target as DashboardTab builds it. */
export const pm2Target = (owner: string | null, name: string) => `${owner ?? ""}:${name}`;

export function buildPickerTargets(containers: readonly DockerDto[], services: readonly ServiceDto[]): PickerTarget[] {
  const out: PickerTarget[] = [];
  for (const c of containers) {
    out.push({ key: `container:${c.name}`, group: "Containers", label: c.name, sub: c.image, status: c.status, target: c.name, restart: "restart_container", logType: "docker_container", checkId: c.checkId });
  }
  for (const s of services) {
    if (s.kind === "process") {
      out.push({
        key: `process:${s.owner ?? ""}:${s.name}`, group: "PM2 processes", label: s.name, sub: s.owner ? `user ${s.owner}` : null, status: s.status,
        target: pm2Target(s.owner, s.name), restart: s.owner ? "restart_pm2" : null, logType: "pm2_process", checkId: s.checkId,
      });
    } else {
      out.push({
        key: `${s.kind}:${s.name}`, group: "Services", label: s.name, sub: s.kind === "timer" ? "timer" : null, status: s.status,
        target: s.name, restart: AGENT_UNIT_RE.test(s.name) ? null : "restart_service", logType: s.kind === "timer" ? "systemd_timer" : "systemd_service", checkId: s.checkId,
      });
    }
  }
  const rank = (t: PickerTarget) => PICKER_GROUP_ORDER.indexOf(t.group) * 10 + (t.status === "failed" ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
}

/** Targets usable in a mode (restart drops what the backend would reject) narrowed by a whitespace-separated query. */
export function filterPickerTargets(targets: readonly PickerTarget[], mode: PickerMode, query: string): PickerTarget[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return targets.filter((t) => {
    if (mode === "restart" && t.restart === null) return false;
    if (terms.length === 0) return true;
    const hay = `${t.label} ${t.sub ?? ""} ${t.target} ${t.group} ${t.status}`.toLowerCase();
    return terms.every((term) => hay.includes(term));
  });
}

/** Identical wording to the dashboard's Restart buttons. */
export const restartConfirmText = (label: string, serverName: string) => `Restart ${label} on ${serverName}? This runs immediately.`;
export const restartRequestedText = (label: string) => `Restart requested for ${label}. The agent picks it up within a few seconds.`;

export function monitoringConfirmText(key: MonitoringKey, on: boolean, serverName: string): string {
  const c = MONITORING_CATEGORIES.find((x) => x.key === key)!;
  return on
    ? `Turn ${c.label} monitoring ON for ${serverName}? Every discovered ${c.noun} is monitored — including stopped or inactive ones, which will raise incidents until they run.`
    : `Turn ${c.label} monitoring OFF for ${serverName}? All ${c.noun} checks on this server stop (history is kept).`;
}
export function monitoringDoneText(key: MonitoringKey, on: boolean): string {
  const c = MONITORING_CATEGORIES.find((x) => x.key === key)!;
  return `${c.label} monitoring ${on ? "ON" : "OFF"}.`;
}

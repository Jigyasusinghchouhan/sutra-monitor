// Maps what the agent reported (raw docker status strings, systemd active states, PM2 states) onto the one
// running / failed / stopped vocabulary of src/lib/status.ts, and phrases health reasons for humans.
import { categorize, componentName, CHECK_TYPE_TO_KIND, type ComponentCategory, type ComponentKind } from "./components";
import { componentStatus, type ComponentStatus } from "./status";
import type { ComponentCounts } from "./api-types";

export function dockerStatus(raw: string | null, health: string | null, restartCount: number | null): ComponentStatus {
  const st = (raw ?? "").toLowerCase();
  const unhealthy = st.includes("unhealthy") || (health ?? "").toLowerCase() === "unhealthy";
  const exited = st.match(/^exited \((\d+)\)/);
  const failed = unhealthy || st.startsWith("dead") || st.startsWith("restarting") || (exited !== null && exited[1] !== "0") || (restartCount !== null && restartCount >= 3 && !st.startsWith("up"));
  const running = st.startsWith("up") || st.startsWith("running");
  return componentStatus(running, failed);
}

/**
 * A "static" service (systemd cannot enable it: a timer or another unit starts it) is `inactive` between runs. That is idle, not
 * stopped — only a real failure ("failed", a crash loop) counts. enabledState is optional for callers that don't have it.
 */
export const isIdleStaticService = (unitType: string, activeState: string | null, enabledState?: string | null) =>
  unitType === "service" && activeState === "inactive" && enabledState === "static";

export function serviceStatus(unitType: string, activeState: string | null, crashLooping: boolean, lastResult: string | null, enabledState?: string | null): ComponentStatus {
  if (isIdleStaticService(unitType, activeState, enabledState) && !crashLooping) return componentStatus(true, false);
  const timerFailed = unitType === "timer" && activeState === "active" && Boolean(lastResult) && lastResult !== "success";
  const failed = activeState === "failed" || crashLooping || timerFailed;
  return componentStatus(activeState === "active" || activeState === "activating" || activeState === "reloading", failed);
}

export function pm2Status(status: string | null, crashLooping: boolean): ComponentStatus {
  const st = (status ?? "").toLowerCase();
  const failed = st === "errored" || crashLooping;
  return componentStatus(st === "online" || st === "launching", failed);
}

export function countComponents(statuses: ComponentStatus[]): ComponentCounts {
  const c: ComponentCounts = { running: 0, failed: 0, stopped: 0, total: statuses.length };
  for (const s of statuses) c[s] += 1;
  return c;
}

/** Master-switch key (servers.monitoring_config) for a component category. */
export type MonitoringKey = "services" | "docker" | "processes" | "databases";
export const CATEGORY_TO_KEY: Record<ComponentCategory, MonitoringKey> = { service: "services", docker: "docker", process: "processes", database: "databases" };
export type MonitoringConfig = Record<MonitoringKey, boolean>;
export const ALL_MONITORING_ON: MonitoringConfig = { services: true, docker: true, processes: true, databases: true };

export function normalizeMonitoring(value: unknown): MonitoringConfig {
  const v = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return { services: v.services !== false, docker: v.docker !== false, processes: v.processes !== false, databases: v.databases !== false };
}
export const categoryEnabled = (config: MonitoringConfig, category: ComponentCategory | "other") => category === "other" || config[CATEGORY_TO_KEY[category]];

/** Category of a check (null for checks that are not agent components: website, ssl, heartbeat). */
export function checkCategory(checkType: string, name: string, config: Record<string, unknown> | null, image?: string | null): ComponentCategory | "other" {
  const kind = CHECK_TYPE_TO_KIND[checkType];
  return kind ? categorize(kind, componentName(checkType, name, config), image) : "other";
}

export const kindOfCheck = (checkType: string): ComponentKind | null => CHECK_TYPE_TO_KIND[checkType] ?? null;

const capitalize = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** e.g. "Redis service is stopped", "Docker container sutra-api is unhealthy". `state` is the component's current status/raw state, if known. */
export function healthReason(checkType: string, component: string, state: { status: ComponentStatus | null; raw: string | null } | null): string {
  const verb = (fallback: string) => {
    if (!state?.status) return fallback;
    if (state.status === "stopped") return "stopped";
    if (state.status === "running") return fallback;
    const raw = (state.raw ?? "").toLowerCase();
    return raw.includes("unhealthy") ? "unhealthy" : raw.startsWith("restarting") ? "restarting" : "failed";
  };
  switch (checkType) {
    case "systemd_service": return `${capitalize(component.replace(/\.service$/, ""))} service is ${verb("failing")}`;
    case "systemd_timer": return `${capitalize(component.replace(/\.timer$/, ""))} timer is ${verb("failing")}`;
    case "docker_container": return `Docker container ${component} is ${verb("failing")}`;
    case "pm2_process": return `PM2 process ${component} is ${verb("failing")}`;
    case "windows_service": return `Windows service ${component} is ${verb("failing")}`;
    case "launchd_job": return `launchd job ${component} is ${verb("failing")}`;
    case "website": return `Website ${component} is down`;
    case "ssl": return `SSL certificate for ${component} has a problem`;
    case "domain": return `Domain ${component} is expiring or its registration lookup is failing`;
    case "dns": return `DNS resolution for ${component} is failing`;
    case "tcp": return `TCP port ${component} is unreachable`;
    case "api_flow": return `API flow ${component} is failing`;
    case "ping": return `${component} is not answering ping`;
    case "snmp": return `SNMP polling of ${component} is failing`;
    case "heartbeat": return `${component} missed its expected check-in`;
    default: return `${component} is failing`;
  }
}

/** One-line operator-facing error text from a check result's detail JSON (never log excerpts: those are admin-only). */
export function resultMessage(detail: unknown): string | null {
  if (!detail || typeof detail !== "object") return null;
  const d = detail as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" && v ? v : null);
  if (text(d.reason)) return text(d.reason);
  if (text(d.error)) return text(d.error);
  if (typeof d.statusCode === "number" && d.statusCode >= 400) return `HTTP ${d.statusCode}`;
  const state = text(d.state);
  if (state) return `state: ${state}${typeof d.restarts === "number" && d.restarts > 0 ? `, ${d.restarts} restarts` : ""}`;
  return null;
}

/** "3d 4h" / "5h 12m" / "42s" since a timestamp. */
export function uptimeSince(from: string | Date | null): string | null {
  if (!from) return null;
  const sec = Math.max(0, Math.round((Date.now() - new Date(from).getTime()) / 1000));
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
  return `${Math.floor(sec / 86400)}d ${Math.floor((sec % 86400) / 3600)}h`;
}

// The ONE place the UI calls the envelope endpoints from docs/API_CONTRACT.md. Every call unwraps
// { success, data, message } and throws an ApiError carrying a human message on failure.
import type { CommandType } from "@/lib/agent-commands";
import type { NotificationSchedule } from "../../apps/worker/src/notification-schedule";
import type {
  AgentsResponse, CheckDto, ChecksSummary, ComponentCounts, DashboardSummaryDto, HostDto, InterfacesDto, DockerDto, DockerImageDto, DockerNetworkDto, DockerVolumeDto, IncidentDto, MetricsDto,
  NotificationChannelStats, NotificationDto, Pm2Response, ServerConfigurationDto, ServerConfigurationUpdate, ServerDto, ServiceDto, StatusEventDto, SystemdUnitDto,
} from "./api-types";
import type { Hosting } from "./status";
import type { OsFamily } from "./os-family";
import type { ServerRollups } from "./server-rollups";
import type { WebsiteSummary } from "./website-summary";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status = 0) { super(message); this.name = "ApiError"; this.status = status; }
}

type Envelope = { success?: boolean; data?: unknown; message?: string | null; error?: string };

// Concurrent identical GETs share one network call, and a fresh result is reused for GET_TTL_MS. Several widgets
// (sidebar, topbar, attention bar, page) ask for the same summary at the same instant on every live update.
// Any write clears it so a reload() after an action never sees pre-action data.
const GET_TTL_MS = 1500;
const getCache = new Map<string, { at: number; promise: Promise<unknown> }>();

function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (method !== "GET") { getCache.clear(); return send<T>(method, path, body); }
  const hit = getCache.get(path);
  if (hit && Date.now() - hit.at < GET_TTL_MS) return hit.promise as Promise<T>;
  const promise = send<T>(method, path, body);
  getCache.set(path, { at: Date.now(), promise });
  promise.catch(() => { if (getCache.get(path)?.promise === promise) getCache.delete(path); });
  return promise;
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    throw new ApiError("Could not reach the server. Check your connection.");
  }
  if (response.status === 401 && typeof window !== "undefined") {
    // A wall display renews its own read-only session (the server falls back to /login when it has no kiosk key).
    window.location.assign(window.location.pathname.startsWith("/tv") ? "/api/kiosk/renew" : "/login");
    throw new ApiError("Your session has expired.", 401);
  }
  const payload = await response.json().catch(() => null) as Envelope | null;
  if (!payload || typeof payload !== "object") throw new ApiError(`Unexpected response (${response.status}).`, response.status);
  if (payload.success === false || !response.ok) throw new ApiError(payload.message ?? payload.error ?? `Request failed (${response.status}).`, response.status);
  return payload.data as T;
}

const qs = (params: Record<string, string | number | undefined | null>) => {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "");
  return entries.length ? `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString()}` : "";
};

export type MetricsRange = "1H" | "6H" | "24H" | "7D" | "30D";
export type ServerCreateBody = { displayName: string; hostname: string; hosting: Hosting; awsInstanceId?: string; awsRegion?: string; environment?: string; osFamily?: OsFamily };

export type NotificationScheduleView = { configured: boolean; schedule: NotificationSchedule; paused: boolean; description: string; localNow: { weekday: number; time: string } };

export const api = {
  dashboardSummary: () => request<DashboardSummaryDto>("GET", "/dashboard/summary"),

  servers: () => request<{ servers: ServerDto[] }>("GET", "/servers").then((d) => d.servers),
  server: (id: string) => request<{ server: ServerDto }>("GET", `/servers/${id}`).then((d) => d.server),
  createServer: (body: ServerCreateBody) => request<{ server: ServerDto }>("POST", "/servers", body).then((d) => d.server),
  deleteServer: (id: string) => request<{ deleted: true }>("DELETE", `/servers/${id}`),
  createEnrollment: (id: string) => request<{ token: string; expiresAt: string }>("POST", `/servers/${id}/enrollment`),

  docker: (id: string, status?: string) => request<{ containers: DockerDto[]; counts: ComponentCounts }>("GET", `/servers/${id}/docker${qs({ status })}`),
  host: (id: string) => request<HostDto>("GET", `/servers/${id}/host`),
  createCheck: (body: Record<string, unknown>) => request<unknown>("POST", "/checks", body),
  interfaces: (id: string, hours = 6) => request<InterfacesDto>("GET", `/servers/${id}/interfaces${qs({ hours: String(hours) })}`),
  /** "Monitor this" on a Windows service / launchd job: creates the agent-evaluated check (POST /api/checks). */
  monitorHostService: (serverId: string, kind: "windows_service" | "launchd_job", name: string) => request<unknown>("POST", "/checks", { checkType: kind, name: `${kind === "windows_service" ? "Windows service" : "launchd"}: ${name}`.slice(0, 120), serverId, config: kind === "windows_service" ? { service: name } : { label: name }, intervalSec: 60 }),
  services: (id: string, filter: { status?: string; kind?: string } = {}) => request<{ services: ServiceDto[]; counts: ComponentCounts }>("GET", `/servers/${id}/services${qs(filter)}`),
  metrics: (id: string, range: MetricsRange = "24H") => request<MetricsDto>("GET", `/servers/${id}/metrics${qs({ range })}`),
  websitesSummary: () => request<WebsiteSummary>("GET", "/websites/summary"),
  rollups: (id: string, days = 30) => request<ServerRollups>("GET", `/servers/${id}/rollups${qs({ days })}`),
  checks: (id: string) => request<{ checks: CheckDto[]; summary: ChecksSummary }>("GET", `/servers/${id}/checks`),
  configuration: (id: string) => request<ServerConfigurationDto>("GET", `/servers/${id}/configuration`),
  updateConfiguration: (id: string, body: ServerConfigurationUpdate) => request<ServerConfigurationDto>("PUT", `/servers/${id}/configuration`, body),

  /** Fleet-wide Docker inventory. These three routes are not enveloped (see api-types.ts), so they go through `legacyGet`. */
  dockerImages: () => legacyGet<{ images: DockerImageDto[] }>("/docker/images").then((d) => d.images),
  dockerNetworks: () => legacyGet<{ networks: DockerNetworkDto[] }>("/docker/networks").then((d) => d.networks),
  dockerVolumes: () => legacyGet<{ volumes: DockerVolumeDto[] }>("/docker/volumes").then((d) => d.volumes),

  agents: () => request<AgentsResponse>("GET", "/agents"),
  /** Non-enveloped, like `/uptime`/`/pipeline`: see legacyGet. */
  systemdUnits: () => legacyGet<{ units: SystemdUnitDto[] }>("/systemd/units").then((d) => d.units),
  /** GET /api/pm2 does not use the envelope (see `legacyGet`) — every PM2 process across the fleet, plus every live server. */
  pm2: () => legacyGet<Pm2Response>("/pm2"),
  incidents: () => request<{ incidents: IncidentDto[] }>("GET", "/incidents").then((d) => d.incidents),
  notifications: () => request<{ notifications: NotificationDto[]; channels: NotificationChannelStats[] }>("GET", "/notifications/history"),
  retryNotification: (id: string) => request<{ queued: true }>("POST", `/notifications/${id}/retry`),
  /** `/changes` without `since` only reports the newest event id; used to fetch just the tail of the feed. */
  changesLatest: () => request<{ events: StatusEventDto[]; latestId: number }>("GET", "/changes").then((d) => d.latestId),
  changes: (since: number) => request<{ events: StatusEventDto[]; latestId: number }>("GET", `/changes${qs({ since })}`),

  /** Restart actions use the unchanged (non-envelope) commands endpoint. */
  notificationSchedule: (serverId: string) => request<NotificationScheduleView>("GET", `/servers/${serverId}/notification-schedule`),
  saveNotificationSchedule: (serverId: string, schedule: NotificationSchedule) => request<NotificationScheduleView>("PUT", `/servers/${serverId}/notification-schedule`, schedule),
  restart: async (serverId: string, commandType: CommandType, target: string) => {
    const response = await fetch(`/api/servers/${serverId}/commands`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ commandType, target }) });
    const payload = await response.json().catch(() => null) as { error?: string; message?: string } | null;
    if (!response.ok) throw new ApiError(payload?.error ?? payload?.message ?? "Could not send the command.", response.status);
  },
};

export const STREAM_URL = "/api/stream";

/** Raw JSON GET that never throws on HTTP errors. Identical requests made within `ttlMs` share ONE network call, so the many
 * components on a page that each ask for the same thing (/auth/me, /pipeline, /ready…) cost a single request. */
export type SharedJson = { ok: boolean; status: number; data: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
const sharedCache = new Map<string, { at: number; promise: Promise<SharedJson> }>();
export function sharedJson(path: string, ttlMs = GET_TTL_MS): Promise<SharedJson> {
  const hit = sharedCache.get(path);
  if (hit && Date.now() - hit.at < ttlMs) return hit.promise;
  const promise = fetch(`/api${path}`, { cache: "no-store" })
    .then(async (r): Promise<SharedJson> => ({ ok: r.ok, status: r.status, data: await r.json().catch(() => null) }))
    .catch((): SharedJson => ({ ok: false, status: 0, data: null }));
  sharedCache.set(path, { at: Date.now(), promise });
  return promise;
}

/** Unchanged (non-envelope) endpoints: `/uptime`, `/pipeline`, … — returns the raw JSON, throws ApiError on a non-2xx. */
export async function legacyGet<T>(path: string, ttlMs = GET_TTL_MS): Promise<T> {
  const r = await sharedJson(path, ttlMs);
  if (r.status === 0) throw new ApiError("Could not reach the server.");
  if (!r.ok || !r.data) throw new ApiError((r.data as { error?: string } | null)?.error ?? `Request failed (${r.status}).`, r.status);
  return r.data as T;
}
export type UptimeOverview = { targetPct: number; fleetUptimePct: number | null; incidentsThisMonth: number; checks: Array<{ id: string; name: string; checkType: string; serverName: string | null; uptimePct: number | null; history: (number | null)[] }> };

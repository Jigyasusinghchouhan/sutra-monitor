// F08 TV / NOC wall: pure helpers (no React, no DOM) so they can be unit-tested in tests/f08-tv.test.ts.
import type { ServerDto } from "@/lib/api-types";

export type TileTone = "good" | "warning" | "critical" | "unknown";

/** Usage at or above these is called out even if the server is otherwise healthy. */
export const METRIC_WARN = 80;
export const METRIC_CRIT = 90;

export function metricTone(percent: number | null | undefined): TileTone {
  if (percent === null || percent === undefined || Number.isNaN(percent)) return "unknown";
  if (percent >= METRIC_CRIT) return "critical";
  if (percent >= METRIC_WARN) return "warning";
  return "good";
}

type TileInput = Pick<ServerDto, "healthStatus" | "agentStatus" | "cpuPercent" | "memPercent" | "diskPercent"> & {
  checks?: Pick<ServerDto["checks"], "failing">;
};

/**
 * The colour of a server:
 * - critical: unhealthy (a failing check) or the agent is offline;
 * - warning: healthy but the agent heartbeat is stale, or CPU/Mem/Disk is at or above 90%;
 * - unknown: no data yet (pending agent / unknown health);
 * - good: everything passes.
 */
export function tileHealthTone(server: TileInput): TileTone {
  if (server.healthStatus === "unhealthy" || server.agentStatus === "offline") return "critical";
  if ((server.checks?.failing ?? 0) > 0) return "critical";
  if (server.agentStatus === "pending" || server.healthStatus === "unknown") return "unknown";
  if (server.agentStatus === "stale") return "warning";
  const hot = [server.cpuPercent, server.memPercent, server.diskPercent].some((v) => metricTone(v) === "critical");
  return hot ? "warning" : "good";
}

const TONE_RANK: Record<TileTone, number> = { critical: 0, warning: 1, unknown: 2, good: 3 };

/** Inside "critical": servers with failing checks first (most failing first), then offline agents, then the rest. */
function criticalRank(s: TileInput): number {
  if ((s.checks?.failing ?? 0) > 0) return 0;
  return s.agentStatus === "offline" ? 1 : 2;
}

/** Worst first (critical → warning → unknown → good). Among critical: failing checks first (most first), then offline, then by name. */
export function sortServersForTv<T extends TileInput & { name: string }>(servers: readonly T[]): T[] {
  return [...servers].sort((a, b) => {
    const ta = tileHealthTone(a), tb = tileHealthTone(b);
    if (TONE_RANK[ta] !== TONE_RANK[tb]) return TONE_RANK[ta] - TONE_RANK[tb];
    if (ta === "critical") {
      const r = criticalRank(a) - criticalRank(b);
      if (r !== 0) return r;
      const f = (b.checks?.failing ?? 0) - (a.checks?.failing ?? 0);
      if (f !== 0) return f;
    }
    return a.name.localeCompare(b.name);
  });
}

export type TvFailingCheck = ServerDto["failing"][number] & { serverId: string; serverName: string; environment: ServerDto["environment"] };

/** Every failing check across the fleet, longest-failing first (unknown start last). */
export function flattenFailing(servers: readonly ServerDto[]): TvFailingCheck[] {
  const rows = servers.flatMap((s) => s.failing.map((f) => ({ ...f, serverId: s.id, serverName: s.name, environment: s.environment })));
  const t = (iso: string | null) => (iso ? Date.parse(iso) : Number.POSITIVE_INFINITY);
  return rows.sort((a, b) => t(a.since) - t(b.since) || a.serverName.localeCompare(b.serverName) || a.name.localeCompare(b.name));
}

/** "2h 14m", "45s", "3d 4h" — elapsed time since `iso`. */
export function durationSince(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "–";
  const start = Date.parse(iso);
  if (Number.isNaN(start)) return "–";
  const sec = Math.max(0, Math.floor((now - start) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hours = Math.floor(min / 60);
  if (hours < 48) return `${hours}h ${min % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

// ---------------------------------------------------------------------------------------------------------------
// Fleet roll-up for the wall's left column

export type Counts = { running: number; failed: number; total: number };
export type FleetStats = {
  servers: { total: number; ok: number; warning: number; critical: number; unknown: number };
  docker: Counts; services: Counts; processes: Counts; databases: Counts;
  failingChecks: number; totalChecks: number;
  tone: TileTone;
};

const sum = (list: ReadonlyArray<{ running: number; failed: number; total: number }>): Counts =>
  list.reduce((a, c) => ({ running: a.running + c.running, failed: a.failed + c.failed, total: a.total + c.total }), { running: 0, failed: 0, total: 0 });

export function fleetStats(servers: readonly ServerDto[]): FleetStats {
  const tones = servers.map((s) => tileHealthTone(s));
  const count = (t: TileTone) => tones.filter((x) => x === t).length;
  const critical = count("critical");
  const warning = count("warning");
  return {
    servers: { total: servers.length, ok: count("good"), warning, critical, unknown: count("unknown") },
    docker: sum(servers.map((s) => s.docker)),
    services: sum(servers.map((s) => s.services)),
    processes: sum(servers.map((s) => s.processes)),
    databases: sum(servers.map((s) => s.databases)),
    failingChecks: servers.reduce((a, s) => a + s.checks.failing, 0),
    totalChecks: servers.reduce((a, s) => a + s.checks.active, 0),
    tone: servers.length === 0 ? "unknown" : critical > 0 ? "critical" : warning > 0 ? "warning" : count("unknown") > 0 ? "unknown" : "good",
  };
}

/** One page of a list (page wraps around). */
export function pageOf<T>(items: readonly T[], page: number, size: number): T[] {
  if (size <= 0) return [];
  const pages = Math.max(1, Math.ceil(items.length / size));
  const p = ((page % pages) + pages) % pages;
  return items.slice(p * size, (p + 1) * size);
}

export function pageCount(total: number, size: number): number {
  return size <= 0 ? 1 : Math.max(1, Math.ceil(total / size));
}

// ---------------------------------------------------------------------------------------------------------------
// "New", acknowledged / snoozed, grouping by server, agent version drift

/** A check that started failing within this window is flagged NEW. */
export const NEW_WINDOW_MS = 60 * 60_000;

export function isNewFailure(since: string | null | undefined, now: number): boolean {
  if (!since || now === 0) return false;
  const t = Date.parse(since);
  return !Number.isNaN(t) && now - t >= 0 && now - t < NEW_WINDOW_MS;
}

/** Order inside a server's list: NEW first, then ones that still need a human (not acknowledged/snoozed), then longest-failing. */
export function sortFailingItems(items: readonly TvFailingCheck[], now: number): TvFailingCheck[] {
  const rank = (f: TvFailingCheck) => (isNewFailure(f.since, now) ? 0 : f.acknowledged || f.snoozed ? 2 : 1);
  const t = (iso: string | null) => (iso ? Date.parse(iso) : Number.POSITIVE_INFINITY);
  return [...items].sort((a, b) => rank(a) - rank(b) || t(a.since) - t(b.since) || a.name.localeCompare(b.name));
}

export type FailingGroup = {
  serverId: string; serverName: string; environment: ServerDto["environment"];
  items: TvFailingCheck[]; count: number; longestSince: string | null;
  newCount: number; ackCount: number; snoozedCount: number;
  byCategory: Array<{ category: string; count: number }>;
};

/** Failing checks grouped by server (a server with 31 failures is ONE card). Groups with new failures first, then biggest. */
export function groupFailing(rows: readonly TvFailingCheck[], now: number): FailingGroup[] {
  const by = new Map<string, TvFailingCheck[]>();
  for (const r of rows) (by.get(r.serverId) ?? by.set(r.serverId, []).get(r.serverId)!).push(r);
  const groups = [...by.values()].map((list): FailingGroup => {
    const items = sortFailingItems(list, now);
    const cats = new Map<string, number>();
    for (const i of list) cats.set(i.category, (cats.get(i.category) ?? 0) + 1);
    const since = list.map((i) => i.since).filter((x): x is string => !!x).sort()[0] ?? null;
    return {
      serverId: list[0].serverId, serverName: list[0].serverName, environment: list[0].environment, items, count: list.length, longestSince: since,
      newCount: list.filter((i) => isNewFailure(i.since, now)).length, ackCount: list.filter((i) => i.acknowledged).length, snoozedCount: list.filter((i) => i.snoozed).length,
      byCategory: [...cats.entries()].map(([category, count]) => ({ category, count })).sort((a, b) => b.count - a.count),
    };
  });
  return groups.sort((a, b) => (b.newCount > 0 ? 1 : 0) - (a.newCount > 0 ? 1 : 0) || b.count - a.count || a.serverName.localeCompare(b.serverName));
}

function parseVersion(v: string | null | undefined): number[] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec((v ?? "").trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function compareVersions(a: string | null | undefined, b: string | null | undefined): number {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** The newest agent version reported anywhere in the fleet — the yardstick for "this agent is behind". */
export function latestAgentVersion(servers: readonly Pick<ServerDto, "agent">[]): string | null {
  let best: string | null = null;
  for (const s of servers) if (parseVersion(s.agent.version) && (best === null || compareVersions(s.agent.version, best) > 0)) best = s.agent.version;
  return best;
}

export const isAgentOutdated = (version: string | null | undefined, latest: string | null): boolean => latest !== null && parseVersion(version) !== null && compareVersions(version, latest) < 0;

/** Computes the best grid columns and rows for a given server count so 10+ servers fit cleanly without unused space. */
export function gridDimensions(count: number): { cols: number; rows: number } {
  if (count <= 1) return { cols: 1, rows: 1 };
  if (count === 2) return { cols: 2, rows: 1 };
  if (count === 3) return { cols: 3, rows: 1 };
  if (count === 4) return { cols: 2, rows: 2 };
  if (count <= 6) return { cols: 3, rows: 2 };
  if (count <= 8) return { cols: 4, rows: 2 };
  if (count <= 10) return { cols: 5, rows: 2 };
  if (count <= 12) return { cols: 6, rows: 2 };
  if (count <= 16) return { cols: 4, rows: 4 };
  const cols = Math.min(6, Math.max(3, Math.ceil(Math.sqrt(count))));
  const rows = Math.ceil(count / cols);
  return { cols, rows };
}

/** Determines how many failing checks to display per cycle to maximize screen usage and eliminate blank space. */
export function failingPageSize(rows: number): number {
  if (rows <= 1) return 10;
  if (rows === 2) return 5;
  return 3;
}

/** Formats agent uptime in seconds to human readable days/hours. */
export function formatUptime(uptimeSec: number | null | undefined): string {
  if (!uptimeSec || uptimeSec <= 0) return "Active";
  const days = Math.floor(uptimeSec / 86400);
  const hours = Math.floor((uptimeSec % 86400) / 3600);
  if (days > 0) return `${days}d ${hours}h`;
  const mins = Math.floor((uptimeSec % 3600) / 60);
  return `${hours}h ${mins}m`;
}

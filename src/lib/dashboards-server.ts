// Server-side dashboards: persistence helpers and the widget data evaluator. Never import from client code.
import { db } from "@/lib/db";
import { queryMetric } from "@/lib/custom-metrics-store";
import {
  RANGE_MS, RANGE_STEP_SEC, resolveRef,
  type DashboardDefinition, type NumberSource, type RangeKey, type SeriesSpec, type Widget,
} from "@/lib/dashboards";

export type DashboardRow = {
  id: string; ownerId: string; ownerEmail: string | null; name: string; description: string; shared: boolean;
  hasShareLink: boolean; definition: DashboardDefinition; createdAt: string; updatedAt: string;
};
export const DASHBOARD_SELECT = `d.id, d.owner_id AS "ownerId", a.email AS "ownerEmail", d.name, d.description, d.shared,
  (d.share_nonce IS NOT NULL) AS "hasShareLink", d.share_nonce AS "shareNonce", d.definition, d.created_at AS "createdAt", d.updated_at AS "updatedAt"
  FROM dashboards d LEFT JOIN admins a ON a.id = d.owner_id`;

export type Tone = "good" | "warning" | "critical" | "unknown";
export type WidgetData =
  | { kind: "timeseries"; series: Array<{ label: string; points: Array<{ t: string; value: number }> }> }
  | { kind: "number"; value: number | null }
  | { kind: "statuslist"; items: Array<{ id: string; name: string; tone: Tone; detail: string; href: string | null }> }
  | { kind: "incidents"; items: Array<{ id: string; severity: string; summary: string; status: string; openedAt: string; checkName: string; serverName: string | null }> }
  | { kind: "unresolved"; variable: string }
  | { kind: "markdown" };

const METRIC_COLUMN = { cpu: "cpu_percent", mem: "mem_percent", disk: "disk_percent" } as const;
const SERVER_NAME_SQL = `SELECT display_name FROM servers WHERE id = $1`;

type Values = Record<string, string>;
type Resolved<T> = { ok: true; value: T } | { ok: false; variable: string };

function ref(value: string, values: Values): Resolved<string> {
  const r = resolveRef(value, values);
  return "unresolved" in r ? { ok: false, variable: r.unresolved } : { ok: true, value: r.value };
}

async function seriesPoints(spec: SeriesSpec, values: Values, range: RangeKey): Promise<Resolved<{ label: string; points: Array<{ t: string; value: number }> }>> {
  const stepSec = RANGE_STEP_SEC[range];
  const windowSec = RANGE_MS[range] / 1000;
  if (spec.source === "server") {
    const id = ref(spec.server, values); if (!id.ok) return id;
    const col = METRIC_COLUMN[spec.metric]; // fixed literal from an enum
    const [rows, name] = await Promise.all([
      db.query(`SELECT to_timestamp(floor(extract(epoch FROM recorded_at) / $3) * $3) AS t, avg(${col})::float8 AS value
                FROM server_resource_metrics WHERE server_id = $1 AND recorded_at > now() - ($2 * interval '1 second') AND ${col} IS NOT NULL GROUP BY 1 ORDER BY 1`, [id.value, windowSec, stepSec]),
      db.query(SERVER_NAME_SQL, [id.value]),
    ]);
    const serverName = (name.rows[0] as { display_name?: string } | undefined)?.display_name ?? "server";
    return { ok: true, value: { label: spec.label ?? `${serverName} ${spec.metric.toUpperCase()}`, points: (rows.rows as Array<{ t: Date; value: number }>).map((r) => ({ t: new Date(r.t).toISOString(), value: Math.round(r.value * 10) / 10 })) } };
  }
  if (spec.source === "check_latency") {
    const id = ref(spec.check, values); if (!id.ok) return id;
    const name = await db.query("SELECT name FROM checks WHERE id = $1", [id.value]);
    const checkName = (name.rows[0] as { name?: string } | undefined)?.name ?? "check";
    // Raw results are only retained for a few days; the 7d range reads the hourly rollup instead.
    const rows = range === "7d"
      ? await db.query(`SELECT bucket AS t, (latency_sum::float8 / latency_count) AS value FROM check_result_hourly
                        WHERE check_id = $1 AND bucket > now() - ($2 * interval '1 second') AND latency_count > 0 ORDER BY bucket`, [id.value, windowSec])
      : await db.query(`SELECT to_timestamp(floor(extract(epoch FROM received_at) / $3) * $3) AS t, avg(latency_ms)::float8 AS value
                        FROM check_results WHERE check_id = $1 AND received_at > now() - ($2 * interval '1 second') AND latency_ms IS NOT NULL GROUP BY 1 ORDER BY 1`, [id.value, windowSec, stepSec]);
    return { ok: true, value: { label: spec.label ?? checkName, points: (rows.rows as Array<{ t: Date; value: number }>).map((r) => ({ t: new Date(r.t).toISOString(), value: Math.round(r.value) })) } };
  }
  const to = new Date();
  const points = await queryMetric({ name: spec.name, tags: spec.tags, from: new Date(to.getTime() - RANGE_MS[range]), to, stepSec, agg: spec.agg });
  return { ok: true, value: { label: spec.label ?? spec.name, points } };
}

async function numberValue(src: NumberSource, values: Values, range: RangeKey): Promise<Resolved<number | null>> {
  const windowSec = RANGE_MS[range] / 1000;
  switch (src.source) {
    case "open_incidents": {
      const r = await db.query("SELECT count(*)::int AS n FROM incidents WHERE status IN ('open', 'acknowledged')");
      return { ok: true, value: (r.rows[0] as { n: number }).n };
    }
    case "failing_checks": {
      const r = await db.query(`SELECT count(*)::int AS n FROM checks c
        JOIN LATERAL (SELECT status FROM check_results WHERE check_id = c.id ORDER BY received_at DESC LIMIT 1) l ON true
        WHERE c.enabled AND c.archived_at IS NULL AND c.paused_at IS NULL AND l.status = 'fail'`);
      return { ok: true, value: (r.rows[0] as { n: number }).n };
    }
    case "server": {
      const id = ref(src.server, values); if (!id.ok) return id;
      const col = METRIC_COLUMN[src.metric];
      const r = src.agg === "last"
        ? await db.query(`SELECT ${col}::float8 AS v FROM servers WHERE id = $1`, [id.value])
        : await db.query(`SELECT ${src.agg === "avg" ? "avg" : "max"}(${col})::float8 AS v FROM server_resource_metrics WHERE server_id = $1 AND recorded_at > now() - ($2 * interval '1 second')`, [id.value, windowSec]);
      const v = (r.rows[0] as { v: number | null } | undefined)?.v;
      return { ok: true, value: v === null || v === undefined ? null : Number(v) };
    }
    case "check_latency": {
      const id = ref(src.check, values); if (!id.ok) return id;
      const r = src.agg === "last"
        ? await db.query("SELECT latency_ms::float8 AS v FROM check_results WHERE check_id = $1 AND latency_ms IS NOT NULL ORDER BY received_at DESC LIMIT 1", [id.value])
        : await db.query(`SELECT ${src.agg === "avg" ? "avg" : "max"}(latency_ms)::float8 AS v FROM check_results WHERE check_id = $1 AND latency_ms IS NOT NULL AND received_at > now() - ($2 * interval '1 second')`, [id.value, windowSec]);
      const v = (r.rows[0] as { v: number | null } | undefined)?.v;
      return { ok: true, value: v === null || v === undefined ? null : Number(v) };
    }
    case "custom": {
      const to = new Date();
      const points = await queryMetric({ name: src.name, tags: src.tags, from: new Date(to.getTime() - RANGE_MS[range]), to, stepSec: windowSec, agg: src.agg });
      return { ok: true, value: points.length ? points[points.length - 1].value : null };
    }
  }
}

function checkTone(status: string | null, severity: string): Tone {
  if (status === "ok") return "good";
  if (status === "fail") return severity === "critical" ? "critical" : "warning";
  return "unknown";
}

async function statusList(cfg: Extract<Widget["config"], { type: "statuslist" }>, values: Values): Promise<Resolved<WidgetData>> {
  let tag = "";
  if (cfg.tag) { const t = ref(cfg.tag, values); if (!t.ok) return t; tag = t.value; }
  if (cfg.kind === "servers") {
    const rows = await db.query(
      `SELECT id, display_name AS name, status, last_heartbeat AS "lastHeartbeat" FROM servers
       WHERE revoked_at IS NULL AND ($1::text = '' OR $1::text = ANY(tags)) ORDER BY display_name LIMIT $2`, [tag, cfg.limit]);
    return { ok: true, value: { kind: "statuslist", items: (rows.rows as Array<{ id: string; name: string; status: string; lastHeartbeat: Date | null }>).map((r) => ({
      id: r.id, name: r.name, tone: r.status === "active" ? "good" : r.status === "stale" ? "warning" : "unknown",
      detail: r.status, href: `/servers/${r.id}`,
    })) } };
  }
  const rows = await db.query(
    `SELECT c.id, c.name, c.severity, l.status, s.display_name AS "serverName", c.check_type AS "checkType"
     FROM checks c
     LEFT JOIN servers s ON s.id = c.server_id
     LEFT JOIN LATERAL (SELECT status FROM check_results WHERE check_id = c.id ORDER BY received_at DESC LIMIT 1) l ON true
     WHERE c.enabled AND c.archived_at IS NULL
       AND ($3::boolean OR c.check_type = 'website')
       AND ($1::text = '' OR $1::text = ANY(s.tags))
     ORDER BY (l.status = 'fail') DESC, c.name LIMIT $2`, [tag, cfg.limit, cfg.kind === "checks"]);
  return { ok: true, value: { kind: "statuslist", items: (rows.rows as Array<{ id: string; name: string; severity: string; status: string | null; serverName: string | null; checkType: string }>).map((r) => ({
    id: r.id, name: r.name, tone: checkTone(r.status, r.severity), detail: r.serverName ?? r.checkType, href: `/checks/${r.id}`,
  })) } };
}

/** Evaluates one validated widget. Each widget is independent, so a failing one never blanks the dashboard. */
export async function evaluateWidget(widget: Widget, values: Values, range: RangeKey): Promise<WidgetData> {
  const cfg = widget.config;
  switch (cfg.type) {
    case "markdown": return { kind: "markdown" };
    case "timeseries": {
      const results = await Promise.all(cfg.series.map((s) => seriesPoints(s, values, range)));
      const missing = results.find((r) => !r.ok);
      if (missing && !missing.ok) return { kind: "unresolved", variable: missing.variable };
      return { kind: "timeseries", series: results.flatMap((r) => (r.ok ? [r.value] : [])) };
    }
    case "number": {
      const r = await numberValue(cfg.value, values, range);
      return r.ok ? { kind: "number", value: r.value } : { kind: "unresolved", variable: r.variable };
    }
    case "statuslist": {
      const r = await statusList(cfg, values);
      return r.ok ? r.value : { kind: "unresolved", variable: r.variable };
    }
    case "incidents": {
      const rows = await db.query(
        `SELECT i.id, i.severity, i.summary, i.status, i.opened_at AS "openedAt", c.name AS "checkName", s.display_name AS "serverName"
         FROM incidents i JOIN checks c ON c.id = i.check_id LEFT JOIN servers s ON s.id = c.server_id
         WHERE ($1::text = 'all' OR i.status IN ('open', 'acknowledged')) ORDER BY i.opened_at DESC LIMIT $2`, [cfg.status, cfg.limit]);
      return { kind: "incidents", items: (rows.rows as Array<{ id: string; severity: string; summary: string; status: string; openedAt: Date; checkName: string; serverName: string | null }>).map((r) => ({ ...r, openedAt: new Date(r.openedAt).toISOString() })) };
    }
  }
}

export type DashboardOptions = {
  servers: Array<{ id: string; name: string; tags: string[] }>;
  tags: string[];
  checks: Array<{ id: string; name: string; type: string }>;
  metricNames: string[];
};

export async function loadOptions(listMetricNames: () => Promise<string[]>): Promise<DashboardOptions> {
  const [servers, checks, metricNames] = await Promise.all([
    db.query(`SELECT id, display_name AS name, tags FROM servers WHERE revoked_at IS NULL ORDER BY display_name LIMIT 500`),
    db.query(`SELECT id, name, check_type AS type FROM checks WHERE enabled AND archived_at IS NULL ORDER BY name LIMIT 1000`),
    listMetricNames(),
  ]);
  const sv = servers.rows as DashboardOptions["servers"];
  return { servers: sv, tags: [...new Set(sv.flatMap((s) => s.tags ?? []))].sort(), checks: checks.rows as DashboardOptions["checks"], metricNames };
}

export async function loadDashboard(id: string): Promise<(DashboardRow & { shareNonce: string | null }) | null> {
  const r = await db.query(`SELECT ${DASHBOARD_SELECT} WHERE d.id = $1`, [id]);
  return (r.rows[0] as (DashboardRow & { shareNonce: string | null }) | undefined) ?? null;
}

export const canView = (d: { ownerId: string; shared: boolean }, adminId: string) => d.ownerId === adminId || d.shared;

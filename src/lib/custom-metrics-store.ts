import { createHash, randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { AGG_SQL, MAX_SERIES_PER_SOURCE, tagsKey, type MetricPoint, type MetricQuery } from "@/lib/custom-metrics";

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }> };

const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

export type MetricTokenScope = "ingest" | "scrape";
export type MetricTokenRow = { id: string; label: string; scope: MetricTokenScope; createdAt: string; lastUsedAt: string | null; revokedAt: string | null };

export async function createMetricToken(label: string, scope: MetricTokenScope, createdBy: string): Promise<{ id: string; token: string }> {
  const token = `smt_${randomBytes(32).toString("base64url")}`;
  const r = await db.query("INSERT INTO metric_tokens (label, scope, token_hash, created_by) VALUES ($1, $2, $3, $4) RETURNING id", [label, scope, hashToken(token), createdBy]);
  return { id: r.rows[0].id as string, token };
}

export async function listMetricTokens(): Promise<MetricTokenRow[]> {
  const r = await db.query(`SELECT id, label, scope, created_at AS "createdAt", last_used_at AS "lastUsedAt", revoked_at AS "revokedAt" FROM metric_tokens ORDER BY created_at DESC`);
  return r.rows as MetricTokenRow[];
}

export async function revokeMetricToken(id: string): Promise<{ label: string; scope: string } | null> {
  const r = await db.query("UPDATE metric_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING label, scope", [id]);
  return (r.rows[0] as { label: string; scope: string } | undefined) ?? null;
}

/** Resolves an Authorization: Bearer header to a live token of the given scope (and records the use), or null. */
export async function authenticateMetricToken(header: string | null, scope: MetricTokenScope): Promise<{ id: string; label: string } | null> {
  const m = header?.match(/^Bearer\s+(\S{20,200})$/i);
  if (!m) return null;
  const r = await db.query(
    "UPDATE metric_tokens SET last_used_at = now() WHERE token_hash = $1 AND scope = $2 AND revoked_at IS NULL RETURNING id, label",
    [hashToken(m[1]), scope],
  );
  return (r.rows[0] as { id: string; label: string } | undefined) ?? null;
}

export class SeriesLimitError extends Error {}

/** Stores points for one source. Series are upserted set-based; throws SeriesLimitError past the per-source cap. */
export async function storePoints(q: Queryable, source: string, serverId: string | null, points: MetricPoint[]): Promise<number> {
  if (points.length === 0) return 0;
  const groups = new Map<string, { name: string; tags: Record<string, string>; key: string; lastTs: Date; lastValue: number }>();
  for (const p of points) {
    const key = tagsKey(p.tags);
    const id = `${p.name}\u0000${key}`;
    const g = groups.get(id);
    if (!g) groups.set(id, { name: p.name, tags: p.tags, key, lastTs: p.ts, lastValue: p.value });
    else if (p.ts >= g.lastTs) { g.lastTs = p.ts; g.lastValue = p.value; }
  }
  const list = [...groups.values()];
  const existing = await q.query(
    "SELECT count(*)::int AS total, count(*) FILTER (WHERE (name, tags_key) IN (SELECT * FROM unnest($2::text[], $3::text[])))::int AS matched FROM custom_metric_series WHERE source = $1",
    [source, list.map((g) => g.name), list.map((g) => g.key)],
  );
  const { total, matched } = existing.rows[0] as { total: number; matched: number };
  if (total + (list.length - matched) > MAX_SERIES_PER_SOURCE) throw new SeriesLimitError(`Series limit reached (${MAX_SERIES_PER_SOURCE} per source). Remove tags with unbounded values.`);
  const series = await q.query(
    `INSERT INTO custom_metric_series (name, tags, tags_key, source, server_id, last_value, last_at)
     SELECT n, t::jsonb, k, $1, $2, v, a FROM unnest($3::text[], $4::text[], $5::text[], $6::float8[], $7::timestamptz[]) AS u(n, t, k, v, a)
     ON CONFLICT (name, tags_key, source) DO UPDATE SET
       last_value = CASE WHEN custom_metric_series.last_at IS NULL OR EXCLUDED.last_at >= custom_metric_series.last_at THEN EXCLUDED.last_value ELSE custom_metric_series.last_value END,
       last_at = GREATEST(custom_metric_series.last_at, EXCLUDED.last_at)
     RETURNING id, name, tags_key`,
    [source, serverId, list.map((g) => g.name), list.map((g) => JSON.stringify(g.tags)), list.map((g) => g.key), list.map((g) => g.lastValue), list.map((g) => g.lastTs.toISOString())],
  );
  const ids = new Map<string, number>();
  for (const row of series.rows as Array<{ id: string | number; name: string; tags_key: string }>) ids.set(`${row.name}\u0000${row.tags_key}`, Number(row.id));
  await q.query(
    "INSERT INTO custom_metric_points (series_id, ts, value) SELECT * FROM unnest($1::bigint[], $2::timestamptz[], $3::float8[])",
    [points.map((p) => ids.get(`${p.name}\u0000${tagsKey(p.tags)}`)), points.map((p) => p.ts.toISOString()), points.map((p) => p.value)],
  );
  return points.length;
}

export type SeriesRow = { id: number; name: string; tags: Record<string, string>; source: string; serverId: string | null; lastValue: number | null; lastAt: string | null };

export async function listSeries(name: string | null, limit = 500): Promise<SeriesRow[]> {
  const r = await db.query(
    `SELECT id::int AS id, name, tags, source, server_id AS "serverId", last_value AS "lastValue", last_at AS "lastAt"
       FROM custom_metric_series WHERE ($1::text IS NULL OR name = $1) ORDER BY name, last_at DESC NULLS LAST LIMIT $2`,
    [name, limit],
  );
  return r.rows as SeriesRow[];
}

export async function queryMetric(query: MetricQuery): Promise<Array<{ t: string; value: number }>> {
  const r = await db.query(
    // AGG_SQL values are fixed literals chosen from a validated enum; everything else is bound.
    `SELECT to_timestamp(floor(extract(epoch FROM p.ts) / $5::float8) * $5::float8) AS t, ${AGG_SQL[query.agg]} AS value
       FROM custom_metric_points p JOIN custom_metric_series s ON s.id = p.series_id
      WHERE s.name = $1 AND s.tags @> $2::jsonb AND p.ts >= $3 AND p.ts < $4
      GROUP BY 1 ORDER BY 1`,
    [query.name, JSON.stringify(query.tags), query.from.toISOString(), query.to.toISOString(), query.stepSec],
  );
  return (r.rows as Array<{ t: Date; value: number }>).map((row) => ({ t: new Date(row.t).toISOString(), value: Number(row.value) }));
}

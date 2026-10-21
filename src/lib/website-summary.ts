import type { Pool, PoolClient } from "pg";
import { db } from "@/lib/db";

type Queryable = Pick<Pool | PoolClient, "query">;

export type WebsiteItem = {
  checkId: string; name: string; host: string; type: "website" | "ssl";
  since: string | null; acknowledged: boolean; snoozed: boolean; statusCode: number | null; error: string | null;
};
export type WebsiteSummary = {
  total: number; up: number; down: number; paused: number; unknown: number;
  /** The SSL certificate closest to expiry among healthy SSL checks. */
  sslSoonest: { name: string; daysRemaining: number } | null;
  /** Down sites, longest-down first (at most 50). */
  items: WebsiteItem[];
};

const SQL = `
  SELECT c.id, c.name, c.check_type AS "type", c.config->>'url' AS url, (c.paused_at IS NOT NULL) AS paused,
         (c.snoozed_until IS NOT NULL AND c.snoozed_until > now()) AS snoozed,
         r.status, r.received_at AS "lastChecked", r.detail,
         i.opened_at AS "incidentSince", COALESCE(i.status = 'acknowledged', false) AS acknowledged
  FROM checks c
  LEFT JOIN LATERAL (SELECT status, received_at, detail FROM check_results x WHERE x.check_id = c.id AND x.received_at > now() - interval '1 day' ORDER BY x.received_at DESC LIMIT 1) r ON true
  LEFT JOIN LATERAL (SELECT opened_at, status FROM incidents n WHERE n.check_id = c.id AND n.status IN ('open', 'acknowledged') ORDER BY n.opened_at LIMIT 1) i ON true
  WHERE c.check_type IN ('website', 'ssl') AND c.server_id IS NULL AND c.archived_at IS NULL AND c.enabled`;

const hostOf = (url: string | null, fallback: string) => { try { return new URL(url ?? "").host || fallback; } catch { return fallback; } };

export async function fetchWebsiteSummary(client: Queryable = db): Promise<WebsiteSummary> {
  const rows = (await client.query(SQL)).rows as Array<{
    id: string; name: string; type: "website" | "ssl"; url: string | null; paused: boolean; snoozed: boolean;
    status: string | null; lastChecked: Date | string | null; detail: Record<string, unknown> | null; incidentSince: Date | string | null; acknowledged: boolean;
  }>;
  const out: WebsiteSummary = { total: rows.length, up: 0, down: 0, paused: 0, unknown: 0, sslSoonest: null, items: [] };
  const iso = (v: Date | string | null) => (v ? new Date(v).toISOString() : null);
  for (const r of rows) {
    if (r.paused) { out.paused += 1; continue; }
    if (r.status === "ok") {
      out.up += 1;
      const days = typeof r.detail?.daysRemaining === "number" ? r.detail.daysRemaining : null;
      if (r.type === "ssl" && days !== null && (!out.sslSoonest || days < out.sslSoonest.daysRemaining)) out.sslSoonest = { name: r.name, daysRemaining: days };
    } else if (r.status === "fail") {
      out.down += 1;
      const d = r.detail ?? {};
      out.items.push({
        checkId: r.id, name: r.name, host: hostOf(r.url, r.name), type: r.type, since: iso(r.incidentSince) ?? iso(r.lastChecked),
        acknowledged: r.acknowledged, snoozed: r.snoozed,
        statusCode: typeof d.statusCode === "number" ? d.statusCode : null,
        error: typeof d.error === "string" ? d.error.slice(0, 120) : null,
      });
    } else out.unknown += 1;
  }
  out.items.sort((a, b) => (a.since ?? "9999").localeCompare(b.since ?? "9999") || a.name.localeCompare(b.name));
  out.items = out.items.slice(0, 50);
  return out;
}

import { db } from "@/lib/db";
import { componentName, issueLabel } from "@/lib/components";
import { checkCategory, resultMessage } from "@/lib/component-status";
import { incidentStatus, INCIDENT_STATUS, SEVERITY } from "@/lib/status";
import type { IncidentDto } from "@/lib/api-types";
import type { WithSnooze } from "@/lib/features/f04-types";

export type IncidentFilters = { status?: string | null; severity?: string | null; serverId?: string | null; hosting?: string | null; type?: string | null; autoResolved?: string | null; q?: string | null; from?: string | null; to?: string | null };

/** Returns an error message when a filter value is not valid, else null. */
export function validateIncidentFilters(f: IncidentFilters): string | null {
  if (f.status && !(f.status in INCIDENT_STATUS)) return "status must be open, resolved or auto_resolved.";
  if (f.severity && !(f.severity in SEVERITY)) return "severity must be critical, warning or info.";
  if (f.hosting && f.hosting !== "aws" && f.hosting !== "on_prem") return "hosting must be aws or on_prem.";
  if (f.serverId && !/^[0-9a-f-]{36}$/i.test(f.serverId)) return "serverId must be a UUID.";
  for (const d of [f.from, f.to]) if (d && Number.isNaN(Date.parse(d))) return "from/to must be ISO dates.";
  return null;
}

export async function fetchIncidents(f: IncidentFilters = {}, limit = 500): Promise<Array<IncidentDto & WithSnooze>> {
  const rows = await db.query(`
    SELECT i.id, i.check_id AS "checkId", i.status, i.severity, i.summary, i.opened_at AS "openedAt", i.acknowledged_at AS "acknowledgedAt",
           i.resolved_at AS "resolvedAt", i.escalated_at AS "escalatedAt", i.auto_resolved AS "autoResolved",
           c.name AS "checkName", c.check_type AS "checkType", c.config - ARRAY['authPasswordCiphertext', 'authPassword', 'headers', 'body', 'authUsername'] AS config,
           (SELECT d.image FROM server_docker_containers d WHERE d.server_id = c.server_id AND c.check_type = 'docker_container' AND d.name = c.config->>'container' LIMIT 1) AS image,
           s.id AS "serverId", s.display_name AS "serverName", s.environment, (r.incident_id IS NOT NULL) AS "hasReport", c.snoozed_until AS "snoozedUntil"
    FROM incidents i
    JOIN checks c ON c.id = i.check_id
    LEFT JOIN servers s ON s.id = c.server_id
    LEFT JOIN incident_reports r ON r.incident_id = i.id
    WHERE ($1::text IS NULL OR ($1 = 'open' AND i.status IN ('open', 'acknowledged')) OR ($1 = 'resolved' AND i.status = 'resolved' AND NOT i.auto_resolved) OR ($1 = 'auto_resolved' AND i.status = 'resolved' AND i.auto_resolved))
      AND ($2::text IS NULL OR i.severity = $2) AND ($3::uuid IS NULL OR s.id = $3) AND ($4::text IS NULL OR s.environment = $4)
      AND ($5::boolean IS NULL OR i.auto_resolved = $5) AND ($6::timestamptz IS NULL OR i.opened_at >= $6) AND ($7::timestamptz IS NULL OR i.opened_at <= $7)
    ORDER BY CASE WHEN i.status IN ('open', 'acknowledged') THEN 0 ELSE 1 END, i.opened_at DESC
    LIMIT 5000`,
    [f.status || null, f.severity || null, f.serverId || null, f.hosting || null, f.autoResolved === "true" ? true : f.autoResolved === "false" ? false : null, f.from || null, f.to || null]);

  const q = f.q?.trim().toLowerCase();
  const typeFilter = f.type?.trim().toLowerCase();
  const built = (rows.rows as Array<Record<string, unknown>>).map((r) => {
    const checkType = r.checkType as string;
    const config = r.config as Record<string, unknown>;
    const category = checkCategory(checkType, r.checkName as string, config, r.image as string | null);
    const target = componentName(checkType, r.checkName as string, config);
    const type = issueLabel(checkType, category === "other" ? undefined : category);
    const status = incidentStatus(r.status as string, Boolean(r.autoResolved));
    const dto: IncidentDto & WithSnooze = {
      id: r.id as string, title: `${type}: ${target}`, status, acknowledged: r.status === "acknowledged" || r.acknowledgedAt !== null, severity: r.severity as IncidentDto["severity"],
      serverId: (r.serverId as string | null) ?? null, serverName: (r.serverName as string | null) ?? null, environment: (r.environment as IncidentDto["environment"]) ?? null,
      type, category, target, createdAt: r.openedAt as string, resolvedAt: r.resolvedAt as string | null,
      autoResolved: status === "auto_resolved", resolutionType: status === "auto_resolved" ? "auto" : status === "resolved" ? "manual" : null,
      errorDetails: (r.summary as string | null) ?? null, checkId: r.checkId as string, hasReport: Boolean(r.hasReport), escalatedAt: r.escalatedAt as string | null,
      snoozedUntil: (r.snoozedUntil as string | null) ?? undefined,
    };
    return { dto, checkType };
  }).filter(({ dto, checkType }) =>
    (!typeFilter || dto.type.toLowerCase() === typeFilter || checkType === typeFilter) &&
    (!q || [dto.title, dto.target, dto.serverName, dto.type].some((v) => v?.toLowerCase().includes(q)))).slice(0, limit).map((x) => x.dto);

  if (built.length > 0) {
    // errorDetails: the latest FAILING result at or before the incident closed (state / reason / error). Never the raw log excerpt (admin-only).
    const details = await db.query(
      `SELECT i.id, d.detail FROM incidents i
       CROSS JOIN LATERAL (SELECT x.detail FROM check_results x WHERE x.check_id = i.check_id AND x.status = 'fail' AND x.received_at <= COALESCE(i.resolved_at, now()) ORDER BY x.received_at DESC LIMIT 1) d
       WHERE i.id = ANY($1::uuid[])`, [built.map((b) => b.id)]);
    const byId = new Map((details.rows as Array<{ id: string; detail: unknown }>).map((r) => [r.id, resultMessage(r.detail)]));
    for (const b of built) b.errorDetails = byId.get(b.id) ?? b.errorDetails;
  }
  return built;
}

/** { type, target, category, title } for the check behind an incident — shared by the incident list and the notification history. */
export function describeCheck(checkType: string, checkName: string, config: Record<string, unknown> | null, image?: string | null) {
  const category = checkCategory(checkType, checkName, config, image);
  const target = componentName(checkType, checkName, config);
  const type = issueLabel(checkType, category === "other" ? undefined : category);
  return { category, target, type, title: `${type}: ${target}` };
}

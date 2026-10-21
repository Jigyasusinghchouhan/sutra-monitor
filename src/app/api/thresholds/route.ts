import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";

export const runtime = "nodejs";

const METRICS = new Set(["cpu", "memory", "storage"]);

export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const result = await db.query(
    `SELECT metric, warning_pct::float8 AS "warningPct", critical_pct::float8 AS "criticalPct" FROM resource_thresholds ORDER BY metric`,
  );
  return NextResponse.json({ thresholds: result.rows });
}

export async function PUT(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const body = await request.json().catch(() => null);
  const metric = typeof body?.metric === "string" ? body.metric : "";
  const warningPct = Number(body?.warningPct);
  const criticalPct = Number(body?.criticalPct);

  if (!METRICS.has(metric) || !Number.isFinite(warningPct) || !Number.isFinite(criticalPct) || warningPct <= 0 || warningPct > 100 || criticalPct <= 0 || criticalPct > 100 || warningPct >= criticalPct) {
    return NextResponse.json({ error: "Warning % must be positive and less than critical %, both within 0-100." }, { status: 400 });
  }

  const result = await db.query(
    `UPDATE resource_thresholds SET warning_pct = $2, critical_pct = $3, updated_at = now() WHERE metric = $1
     RETURNING metric, warning_pct::float8 AS "warningPct", critical_pct::float8 AS "criticalPct"`,
    [metric, warningPct, criticalPct],
  );
  if (result.rowCount !== 1) return NextResponse.json({ error: "Unknown metric." }, { status: 404 });
  await logAudit({ actorId: authz.admin.id, action: "thresholds.update", targetType: "threshold", detail: { metric, warningPct, criticalPct } });
  return NextResponse.json({ threshold: result.rows[0] });
}

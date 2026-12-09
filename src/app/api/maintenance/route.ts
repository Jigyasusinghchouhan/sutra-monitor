import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const result = await db.query(`
    SELECT m.id, m.scope, m.reason, m.starts_at AS "startsAt", m.ends_at AS "endsAt", m.ended_at AS "endedAt",
           m.created_at AS "createdAt", a.email AS "createdBy",
           s.display_name AS "serverName", c.name AS "checkName",
           COALESCE(sup.suppressed_checks, 0)::int AS "suppressedChecks",
           COALESCE(sup.suppressed_failures, 0)::int AS "suppressedFailures"
    FROM maintenance_windows m
    LEFT JOIN admins a ON a.id = m.created_by
    LEFT JOIN servers s ON s.id = m.server_id
    LEFT JOIN checks c ON c.id = m.check_id
    LEFT JOIN (
      SELECT maintenance_window_id, count(*) AS suppressed_checks, sum(consecutive_failures) AS suppressed_failures
      FROM maintenance_suppressions GROUP BY maintenance_window_id
    ) sup ON sup.maintenance_window_id = m.id
    ORDER BY (m.ended_at IS NULL AND (m.ends_at IS NULL OR m.ends_at > now())) DESC, m.starts_at DESC
    LIMIT 100
  `);
  return NextResponse.json({ windows: result.rows });
}

export async function POST(request: NextRequest) {
  const authz = await authorize("maintenance:write"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const body = await request.json().catch(() => null);
  const scope = body?.scope;
  const targetId = typeof body?.targetId === "string" ? body.targetId : "";
  const reason = typeof body?.reason === "string" ? body.reason.trim().slice(0, 500) : null;
  const endsAt = typeof body?.endsAt === "string" && body.endsAt ? body.endsAt : null;

  if ((scope !== "server" && scope !== "check") || !targetId) {
    return NextResponse.json({ error: "scope must be 'server' or 'check', and targetId is required." }, { status: 400 });
  }
  if (endsAt && Number.isNaN(Date.parse(endsAt))) {
    return NextResponse.json({ error: "Invalid end time." }, { status: 400 });
  }
  // Optional scheduled start (a future window silences nothing until it begins); omitted = starts now.
  const startsAt = typeof body?.startsAt === "string" && body.startsAt ? body.startsAt : null;
  if (startsAt && Number.isNaN(Date.parse(startsAt))) {
    return NextResponse.json({ error: "Invalid start time." }, { status: 400 });
  }
  if (endsAt && Date.parse(endsAt) <= (startsAt ? Date.parse(startsAt) : Date.now())) {
    return NextResponse.json({ error: "The end time must be after the start time." }, { status: 400 });
  }

  const result = await db.query(
    `INSERT INTO maintenance_windows (scope, server_id, check_id, reason, starts_at, ends_at, created_by)
     VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, now()), $6, $7)
     RETURNING id`,
    [scope, scope === "server" ? targetId : null, scope === "check" ? targetId : null, reason, startsAt, endsAt, admin.id],
  );
  await logAudit({ actorId: admin.id, action: "maintenance.create", targetType: "maintenance_window", targetId: result.rows[0].id, detail: { scope, targetId, reason, startsAt, endsAt } });
  return NextResponse.json({ id: result.rows[0].id }, { status: 201 });
}

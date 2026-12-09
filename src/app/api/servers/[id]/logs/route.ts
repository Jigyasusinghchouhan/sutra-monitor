import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { CONTAINER_NAME_RE, PM2_NAME_RE, PM2_OWNER_RE, UNIT_NAME_RE } from "@/lib/check-validation";
import { logAudit } from "@/lib/audit";

export const runtime = "nodejs";

const TARGET_TYPES = new Set(["systemd_service", "systemd_timer", "docker_container", "pm2_process"]);

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("logs:read"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const { id } = await params;
  const body = await request.json().catch(() => null);
  const targetType = typeof body?.targetType === "string" ? body.targetType : "";
  const target = typeof body?.target === "string" ? body.target.trim() : "";
  const lines = Number.isInteger(body?.lines) ? Math.min(Math.max(Number(body.lines), 10), 500) : 150;

  const targetOk = targetType === "docker_container" ? CONTAINER_NAME_RE.test(target) : targetType === "pm2_process" ? (() => { const i = target.indexOf(":"); return i > 0 && PM2_OWNER_RE.test(target.slice(0, i)) && PM2_NAME_RE.test(target.slice(i + 1)); })() : UNIT_NAME_RE.test(target);
  if (!TARGET_TYPES.has(targetType) || !target || target.length > 255 || !targetOk) {
    return NextResponse.json({ error: "targetType must be systemd_service, systemd_timer, or docker_container, and target is required." }, { status: 400 });
  }

  const server = await db.query("SELECT id FROM servers WHERE id = $1", [id]);
  if (server.rowCount !== 1) return NextResponse.json({ error: "Server not found." }, { status: 404 });

  // Reuse a very recent still-open request for the same target instead of piling up duplicates —
  // the "live" log panel polls this endpoint every few seconds while open.
  const recent = await db.query(
    `SELECT id FROM log_requests
     WHERE server_id = $1 AND target_type = $2 AND target = $3
       AND status IN ('pending', 'in_progress') AND requested_at > now() - interval '10 seconds'
     ORDER BY requested_at DESC LIMIT 1`,
    [id, targetType, target],
  );
  if (recent.rowCount === 1) return NextResponse.json({ requestId: recent.rows[0].id });

  const result = await db.query(
    `INSERT INTO log_requests (server_id, target_type, target, lines, requested_by)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [id, targetType, target, lines, admin.id],
  );
  await logAudit({ actorId: admin.id, action: "logs.requested", targetType: "server", targetId: id, detail: { targetType, target } });
  return NextResponse.json({ requestId: result.rows[0].id }, { status: 201 });
}

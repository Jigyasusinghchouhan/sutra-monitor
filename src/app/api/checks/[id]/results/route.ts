import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize, roleHas } from "@/lib/authz";

export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const { id } = await params;
  const result = await db.query(
    `SELECT status, latency_ms AS "latencyMs", detail, source, received_at AS "receivedAt"
     FROM check_results WHERE check_id = $1 ORDER BY received_at DESC LIMIT 20`,
    [id],
  );
  // Raw journal/container log lines attached to failing results may contain secrets/PII: same gate as the logs API.
  if (!roleHas(authz.admin.role, "logs:read")) {
    for (const row of result.rows as Array<{ detail: Record<string, unknown> | null }>) if (row.detail && "recentLogs" in row.detail) delete row.detail.recentLogs;
  }
  return NextResponse.json({ results: result.rows });
}

import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";

export const runtime = "nodejs";

const CHANNELS = ["teams", "smtp", "power_automate"] as const;
const CONSECUTIVE_FAILURE_THRESHOLD = 3;

export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;

  const channels = await Promise.all(CHANNELS.map(async (channel) => {
    const result = await db.query(
      `SELECT status, created_at AS "createdAt", error_detail AS "errorDetail"
       FROM notifications
       WHERE channel = $1 AND status IN ('sent', 'exhausted', 'failed')
       ORDER BY created_at DESC LIMIT 5`,
      [channel],
    );
    const recent = result.rows as Array<{ status: string; createdAt: string; errorDetail: string | null }>;
    let consecutiveFailures = 0;
    for (const row of recent) {
      if (row.status !== "failed" && row.status !== "exhausted") break;
      consecutiveFailures += 1;
    }
    const healthy = recent.length === 0 || consecutiveFailures < CONSECUTIVE_FAILURE_THRESHOLD;
    return {
      channel,
      healthy,
      consecutiveFailures,
      lastAttemptAt: recent[0]?.createdAt ?? null,
      lastError: recent[0] && recent[0].status !== "sent" ? recent[0].errorDetail : null,
    };
  }));

  const pending = await db.query(
    `SELECT count(*) FILTER (WHERE status = 'exhausted' AND created_at > now() - interval '7 days')::int AS exhausted,
            count(*) FILTER (WHERE status IN ('pending', 'retrying', 'sending') AND next_attempt_at < now() - interval '5 minutes')::int AS overdue,
            count(*) FILTER (WHERE status = 'skipped' AND created_at > now() - interval '24 hours')::int AS skipped24h
     FROM notifications`,
  );
  const alerts = await db.query("SELECT kind, message, created_at AS \"createdAt\" FROM system_alerts WHERE resolved_at IS NULL ORDER BY created_at DESC");
  return NextResponse.json({ channels, ...pending.rows[0], systemAlerts: alerts.rows });
}

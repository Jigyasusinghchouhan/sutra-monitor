import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";

export const runtime = "nodejs";

const RANGE_TO_INTERVAL: Record<string, string> = {
  "1H": "1 hour",
  "6H": "6 hours",
  "24H": "24 hours",
  "7D": "7 days",
  "30D": "30 days",
};

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const { id } = await params;
  const range = request.nextUrl.searchParams.get("range") ?? "24H";
  const interval = RANGE_TO_INTERVAL[range] ?? RANGE_TO_INTERVAL["24H"];

  const result = await db.query(
    `SELECT cpu_percent::float8 AS "cpuPercent", mem_percent::float8 AS "memPercent", disk_percent::float8 AS "diskPercent", recorded_at AS "recordedAt"
     FROM server_resource_metrics
     WHERE server_id = $1 AND recorded_at > now() - $2::interval
     ORDER BY recorded_at ASC
     LIMIT 500`,
    [id, interval],
  );

  return NextResponse.json({ history: result.rows });
}

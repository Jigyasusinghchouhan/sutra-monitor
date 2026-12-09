import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { getPipelineStatus } from "../../../../apps/worker/src/pipeline-status";

export const runtime = "nodejs";

/** Health of the monitoring system itself (worker, agents, result ingestion, notification delivery). */
export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const status = await getPipelineStatus(db);
  return NextResponse.json({ ...status, deadmanConfigured: Boolean(process.env.MONITOR_DEADMAN_URL), deadmanRequired: process.env.NODE_ENV === "production", environment: process.env.MONITOR_ENV_NAME ?? "unlabelled", generatedAt: new Date().toISOString() });
}

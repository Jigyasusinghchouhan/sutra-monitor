import { NextResponse } from "next/server";
import { authorize } from "@/lib/authz";

export const runtime = "nodejs";

// Single source of truth for monitored AWS regions, shared by the dashboard and the worker's
// AWS sync (apps/worker/src/aws-sync.ts reads the same MONITOR_AWS_REGIONS env var directly).
export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const regions = (process.env.MONITOR_AWS_REGIONS ?? "us-west-1,af-south-1,ap-south-1")
    .split(",")
    .map((r) => r.trim())
    .filter(Boolean);
  return NextResponse.json({ regions });
}

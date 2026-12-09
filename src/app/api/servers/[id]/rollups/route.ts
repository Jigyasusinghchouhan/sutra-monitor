import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { UUID_RE } from "@/lib/server-config";
import { clampDays, fetchServerRollups } from "@/lib/server-rollups";

export const runtime = "nodejs";

/** Server-wide uptime % and mean latency: last 24 hours (hourly) and last ?days= (1–30, default 30) days (daily). */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Server not found.", 404);
  return ok(await fetchServerRollups(db, id, clampDays(request.nextUrl.searchParams.get("days"))));
}

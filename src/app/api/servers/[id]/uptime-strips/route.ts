import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { UUID_RE } from "@/lib/server-config";
import { clampHours } from "@/lib/features/f05-uptime";
import { fetchUptimeStrips } from "@/lib/features/f05-uptime-query";

export const runtime = "nodejs";

/** F05: per-hour ok % for each of this server's checks, from the hourly rollups. ?hours= is clamped to 1–168 (default 24).
 * → { [checkId]: Array<{ hour: iso, okPct: number | null, samples: number }> }, oldest hour first; empty hours are null. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Server not found.", 404);
  const hours = clampHours(request.nextUrl.searchParams.get("hours"));
  return ok(await fetchUptimeStrips(db, id, hours));
}

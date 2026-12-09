import { NextRequest } from "next/server";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { filterChecks, loadChecks, summarizeChecks, toCheckDto } from "@/lib/server-checks";
import { UUID_RE } from "@/lib/server-config";
import { CHECK_STATUS } from "@/lib/status";

export const runtime = "nodejs";

/** Every health check of one server as CheckDto + summary. Optional filters: status, enabled, type, category, q, frequency. The summary is unfiltered. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Server not found.", 404);
  const q = request.nextUrl.searchParams;
  const status = q.get("status");
  if (status && !(status in CHECK_STATUS)) return fail("status must be passing, failing, disabled or unknown.");
  const frequency = q.get("frequency");
  if (frequency && !Number.isFinite(Number(frequency))) return fail("frequency must be a number of seconds.");
  const rows = await loadChecks({ serverId: id, withHistory: true });
  const checks = filterChecks(rows.map(toCheckDto), { status, enabled: q.get("enabled"), type: q.get("type"), category: q.get("category"), q: q.get("q"), frequency });
  return ok({ checks, summary: summarizeChecks(rows) });
}

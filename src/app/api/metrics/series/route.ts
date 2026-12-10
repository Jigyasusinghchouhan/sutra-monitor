import { NextRequest } from "next/server";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { METRIC_NAME_RE } from "@/lib/custom-metrics";
import { listSeries } from "@/lib/custom-metrics-store";

export const runtime = "nodejs";

/** Known series (name, tags, latest value) for the metric explorer; optional ?name= filter. */
export async function GET(request: NextRequest) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const name = request.nextUrl.searchParams.get("name");
  if (name !== null && !METRIC_NAME_RE.test(name)) return fail("Invalid metric name.");
  return ok({ series: await listSeries(name) });
}

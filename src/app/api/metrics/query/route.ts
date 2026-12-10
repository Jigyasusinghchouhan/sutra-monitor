import { NextRequest } from "next/server";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { parseMetricQuery } from "@/lib/custom-metrics";
import { queryMetric } from "@/lib/custom-metrics-store";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const parsed = parseMetricQuery(request.nextUrl.searchParams);
  if ("error" in parsed) return fail(parsed.error);
  const { query } = parsed;
  const points = await queryMetric(query);
  return ok({ name: query.name, tags: query.tags, agg: query.agg, stepSec: query.stepSec, from: query.from.toISOString(), to: query.to.toISOString(), points });
}

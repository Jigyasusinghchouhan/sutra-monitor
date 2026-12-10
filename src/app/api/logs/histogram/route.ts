import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { buildLogWhere, histogramBucketSeconds, parseLogQuery } from "@/lib/logs";

export const runtime = "nodejs";

/** Volume over time for the same filters as /api/logs/search: [{ t, count, errors, warnings }]. */
export async function GET(request: NextRequest) {
  const authz = await authorize("logs:read"); if ("error" in authz) return authz.error;
  const parsed = parseLogQuery(request.nextUrl.searchParams);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const q = parsed.value;
  const bucketSeconds = histogramBucketSeconds(q.from, q.to);
  const { where, values } = buildLogWhere(q);
  values.push(bucketSeconds);
  const n = values.length;
  const result = await db.query(
    `SELECT to_char(to_timestamp(floor(extract(epoch FROM ts) / $${n}) * $${n}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS t,
            count(*)::int AS count,
            count(*) FILTER (WHERE level IN ('error','fatal'))::int AS errors,
            count(*) FILTER (WHERE level = 'warn')::int AS warnings
     FROM log_entries WHERE ${where} GROUP BY 1 ORDER BY 1`,
    values,
  );
  return NextResponse.json({ bucketSeconds, buckets: result.rows });
}

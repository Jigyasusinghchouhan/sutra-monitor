import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;

  const trend = await db.query(`
    SELECT date_trunc('week', opened_at) AS week,
           avg(extract(epoch FROM (acknowledged_at - opened_at)) / 60) FILTER (WHERE acknowledged_at IS NOT NULL) AS "mttaMinutes",
           avg(extract(epoch FROM (resolved_at - opened_at)) / 60) FILTER (WHERE resolved_at IS NOT NULL) AS "mttrMinutes"
    FROM incidents
    WHERE opened_at > now() - interval '90 days'
    GROUP BY week
    ORDER BY week ASC
  `);

  const averages = await db.query(`
    SELECT avg(extract(epoch FROM (acknowledged_at - opened_at)) / 60) FILTER (WHERE acknowledged_at IS NOT NULL) AS "mttaMinutes",
           avg(extract(epoch FROM (resolved_at - opened_at)) / 60) FILTER (WHERE resolved_at IS NOT NULL) AS "mttrMinutes",
           count(*) FILTER (WHERE resolved_at IS NOT NULL) AS "resolvedCount"
    FROM incidents
    WHERE opened_at > now() - interval '30 days'
  `);

  // Per-period summary (7/30/90 days): MTTA/MTTR means, MTTR median, and how many resolved incidents have a root cause recorded.
  const periods = [];
  for (const days of [7, 30, 90]) {
    const r = await db.query(`
      SELECT count(*) AS "total",
             count(*) FILTER (WHERE resolved_at IS NOT NULL) AS "resolvedCount",
             count(*) FILTER (WHERE resolved_at IS NOT NULL AND root_cause IS NOT NULL) AS "withRootCause",
             avg(extract(epoch FROM (acknowledged_at - opened_at)) / 60) FILTER (WHERE acknowledged_at IS NOT NULL) AS "mtta",
             avg(extract(epoch FROM (resolved_at - opened_at)) / 60) FILTER (WHERE resolved_at IS NOT NULL) AS "mttr",
             percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (resolved_at - opened_at)) / 60) FILTER (WHERE resolved_at IS NOT NULL) AS "mttrMedian"
      FROM incidents WHERE opened_at > now() - make_interval(days => $1::int)`, [days]);
    const row = r.rows[0];
    const num = (v: unknown) => (v !== null && v !== undefined ? Number(v) : null);
    periods.push({ days, total: Number(row.total), resolvedCount: Number(row.resolvedCount), withRootCause: Number(row.withRootCause), mttaMinutes: num(row.mtta), mttrMinutes: num(row.mttr), mttrMedianMinutes: num(row.mttrMedian) });
  }

  return NextResponse.json({
    periods,
    trend: trend.rows.map((row) => ({
      week: row.week,
      mttaMinutes: row.mttaMinutes !== null ? Number(row.mttaMinutes) : null,
      mttrMinutes: row.mttrMinutes !== null ? Number(row.mttrMinutes) : null,
    })),
    last30Days: {
      mttaMinutes: averages.rows[0].mttaMinutes !== null ? Number(averages.rows[0].mttaMinutes) : null,
      mttrMinutes: averages.rows[0].mttrMinutes !== null ? Number(averages.rows[0].mttrMinutes) : null,
      resolvedCount: Number(averages.rows[0].resolvedCount),
    },
  });
}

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

  return NextResponse.json({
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

import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";

export const runtime = "nodejs";

/** Storage usage: database size, largest tables (partitions rolled up into their parent) and per-day check_results growth. */
export async function GET() {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;

  const dbSize = await db.query("SELECT pg_database_size(current_database())::bigint AS bytes");
  const tables = await db.query(
    `SELECT COALESCE(p.relname, c.relname) AS name,
            sum(pg_total_relation_size(c.oid))::bigint AS bytes,
            sum(GREATEST(c.reltuples, 0))::bigint AS "estRows"
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
     LEFT JOIN pg_inherits i ON i.inhrelid = c.oid
     LEFT JOIN pg_class p ON p.oid = i.inhparent
     WHERE c.relkind IN ('r', 'm') AND (c.relispartition = false OR p.oid IS NOT NULL)
     GROUP BY COALESCE(p.relname, c.relname)
     ORDER BY bytes DESC LIMIT 25`,
  );
  const partitions = await db.query(
    `SELECT c.relname AS name, pg_total_relation_size(c.oid)::bigint AS bytes, GREATEST(c.reltuples, 0)::bigint AS "estRows"
     FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent
     WHERE p.relname = 'check_results' ORDER BY c.relname DESC LIMIT 120`,
  );
  const recent = await db.query(
    `SELECT count(*) FILTER (WHERE received_at > now() - interval '1 hour')::int AS "lastHour",
            count(*) FILTER (WHERE received_at > now() - interval '24 hours')::int AS "last24h"
     FROM check_results WHERE received_at > now() - interval '24 hours'`,
  );
  const partitionRows = (partitions.rows as Array<{ name: string; bytes: string; estRows: string }>).map((r) => ({
    name: r.name, day: /_p(\d{4})(\d{2})(\d{2})$/.exec(r.name)?.slice(1, 4).join("-") ?? null, bytes: Number(r.bytes), estRows: Number(r.estRows),
  })).sort((a, b) => (a.day ?? "").localeCompare(b.day ?? ""));
  return NextResponse.json({
    databaseBytes: Number(dbSize.rows[0].bytes),
    tables: (tables.rows as Array<{ name: string; bytes: string; estRows: string }>).map((r) => ({ name: r.name, bytes: Number(r.bytes), estRows: Number(r.estRows) })),
    checkResults: { partitions: partitionRows, ingestedLastHour: recent.rows[0].lastHour, ingestedLast24h: recent.rows[0].last24h },
    generatedAt: new Date().toISOString(),
  });
}

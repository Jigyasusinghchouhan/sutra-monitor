import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { buildLogWhere, encodeCursor, parseLogQuery } from "@/lib/logs";

export const runtime = "nodejs";

/** Newest-first keyset pagination on (ts, id). Logs may contain sensitive text, so this is `logs:read` (admin only). */
export async function GET(request: NextRequest) {
  const authz = await authorize("logs:read"); if ("error" in authz) return authz.error;
  const parsed = parseLogQuery(request.nextUrl.searchParams);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const q = parsed.value;

  const { where, values } = buildLogWhere(q);
  let cursorSql = "";
  if (q.cursor) { values.push(q.cursor.ts, q.cursor.id); cursorSql = ` AND (ts, id) < ($${values.length - 1}::timestamptz, $${values.length}::bigint)`; }
  values.push(q.limit + 1);
  const result = await db.query(
    `SELECT id::text AS id, to_char(ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS ts,
            level, service, host, message, tags
     FROM log_entries WHERE ${where}${cursorSql}
     ORDER BY ts DESC, id DESC LIMIT $${values.length}`,
    values,
  );
  const rows = result.rows as Array<{ id: string; ts: string }>;
  const hasMore = rows.length > q.limit;
  const page = hasMore ? rows.slice(0, q.limit) : rows;
  const last = page[page.length - 1];
  return NextResponse.json({ entries: page, nextCursor: hasMore && last ? encodeCursor(last.ts, last.id) : null });
}

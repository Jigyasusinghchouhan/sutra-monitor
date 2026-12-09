import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { CSV_HEADER, csvLine, EXPORT_BATCH, EXPORT_ROW_CAP, jsonItem, parseRange, type ExportRow } from "@/lib/audit-export";

export const runtime = "nodejs";

/**
 * Audit-log export (admin only via audit:read), CSV or JSON, date-range bounded. Streamed in keyset-paginated batches
 * so memory stays flat, and hard-capped at EXPORT_ROW_CAP rows (a trailing marker says if it was truncated).
 * The export itself is audited (before any data leaves).
 */
export async function GET(request: NextRequest) {
  const authz = await authorize("audit:read"); if ("error" in authz) return authz.error;
  const params = request.nextUrl.searchParams;
  const format = params.get("format") === "json" ? "json" : "csv";
  const parsed = parseRange(params.get("from"), params.get("to"));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { from, to } = parsed.range;

  await logAudit({ actorId: authz.admin.id, action: "audit.export", targetType: "audit_log", detail: { format, from: from.toISOString(), to: to.toISOString(), rowCap: EXPORT_ROW_CAP } });

  const encoder = new TextEncoder();
  let cursor: { at: Date | string; id: string } | null = null;
  let sent = 0;
  let first = true;
  let done = false;

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (done) return;
      try {
        if (sent === 0 && first) controller.enqueue(encoder.encode(format === "csv" ? "﻿" + CSV_HEADER : "["));
        const limit = Math.min(EXPORT_BATCH, EXPORT_ROW_CAP - sent);
        const result = limit > 0 ? await db.query(
          `SELECT a.id::text AS id, a.created_at, ad.email AS actor_email, a.action, a.target_type, a.target_id::text AS target_id, a.detail
           FROM audit_log a LEFT JOIN admins ad ON ad.id = a.actor_id
           WHERE a.created_at >= $1 AND a.created_at < $2 AND ($3::timestamptz IS NULL OR (a.created_at, a.id) > ($3::timestamptz, $4::bigint))
           ORDER BY a.created_at, a.id LIMIT $5`,
          [from, to, cursor ? new Date(cursor.at) : null, cursor?.id ?? 0, limit],
        ) : { rows: [] as ExportRow[] };
        const rows = result.rows as ExportRow[];
        let chunk = "";
        for (const r of rows) { chunk += format === "csv" ? csvLine(r) : `${first ? "" : ","}\n${jsonItem(r)}`; first = false; }
        sent += rows.length;
        if (rows.length) { const last = rows[rows.length - 1]; cursor = { at: last.created_at, id: last.id }; }
        if (rows.length < limit || sent >= EXPORT_ROW_CAP) {
          const truncated = sent >= EXPORT_ROW_CAP && rows.length === limit;
          if (format === "json") chunk += "\n]"; // JSON has no room for a marker; the cap is announced by the X-Export-Row-Cap header
          else if (truncated) chunk += `"# truncated at ${EXPORT_ROW_CAP} rows; narrow the date range"\r\n`;
          done = true;
        }
        if (chunk) controller.enqueue(encoder.encode(chunk));
        if (done) controller.close();
      } catch (error) {
        console.error(JSON.stringify({ event: "audit_export_error", error: error instanceof Error ? error.message : String(error) }));
        controller.error(error);
      }
    },
  });

  const stamp = new Date().toISOString().slice(0, 10);
  return new Response(stream, {
    headers: {
      "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="audit-log-${stamp}.${format}"`,
      "Cache-Control": "no-store",
      "X-Export-Row-Cap": String(EXPORT_ROW_CAP),
    },
  });
}

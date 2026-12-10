import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { resolveRange, type RangePreset } from "../../../../../apps/worker/src/sla-math";
import { buildSlaReport, reportToCsv, reportToHtml } from "../../../../../apps/worker/src/sla-report";

export const runtime = "nodejs";

/** GET /api/reports/sla?range=week|month|quarter|custom&from=&to=&format=json|csv|html */
export async function GET(request: NextRequest) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const p = request.nextUrl.searchParams;
  const preset = (p.get("range") ?? "month") as RangePreset;
  const range = resolveRange(preset, new Date(), { from: p.get("from"), to: p.get("to") });
  if ("error" in range) return fail(range.error);
  const format = p.get("format") ?? "json";
  if (!["json", "csv", "html"].includes(format)) return fail("format must be json, csv or html.");
  const report = await buildSlaReport(db, range);
  const stamp = `${report.from.slice(0, 10)}_${report.to.slice(0, 10)}`;
  if (format === "csv") return new Response(reportToCsv(report), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="sla-report-${stamp}.csv"`, "cache-control": "no-store" } });
  if (format === "html") return new Response(reportToHtml(report), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" } });
  return ok(report);
}

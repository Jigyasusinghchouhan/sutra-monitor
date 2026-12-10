import { db } from "@/lib/db";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { reportSecret, verifyReportToken } from "@/lib/report-token";
import { buildSlaReport, reportToHtml } from "../../../../../apps/worker/src/sla-report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public, read-only SLA report. The signed, expiring token is the credential; a bad or expired token is a plain 404. */
export async function GET(request: Request, ctx: { params: Promise<{ token: string }> }) {
  const limited = rateLimit(`shared-report:${clientIp(request)}`, 30, 60_000);
  if (!limited.ok) return new Response("Too many requests", { status: 429, headers: { "retry-after": String(limited.retryAfterSec) } });
  const { token } = await ctx.params;
  const share = verifyReportToken(token, reportSecret());
  if (!share) return new Response("Not found", { status: 404, headers: { "x-robots-tag": "noindex" } });
  const report = await buildSlaReport(db, { start: new Date(share.from), end: new Date(share.to) });
  return new Response(reportToHtml(report), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" } });
}

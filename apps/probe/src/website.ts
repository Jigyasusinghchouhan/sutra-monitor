import type { Check } from "../../worker/src/incidents.js";
import type { ProbeResult } from "../../worker/src/extra-probes.js";
import { safeFetch, TargetBlockedError } from "../../worker/src/safe-fetch.js";

/** Accepted-status matcher: "200-299,301,302" (default 2xx), or a legacy exact `expectedStatus`. */
export function statusAccepted(config: Record<string, unknown>, code: number): boolean {
  const spec = typeof config.acceptedStatusCodes === "string" ? config.acceptedStatusCodes : "";
  if (!spec && typeof config.expectedStatus === "number") return code === config.expectedStatus;
  return (spec || "200-299").split(",").map((p) => p.trim()).filter(Boolean).some((part) => {
    const range = part.match(/^(\d{3})-(\d{3})$/);
    if (range) return code >= Number(range[1]) && code <= Number(range[2]);
    return code === Number(part);
  });
}

/** Website probe for remote locations: same network policy (safeFetch/net-guard) and assertions as the central worker
 * (status codes, keyword). Checks that need Basic auth or JSON assertions are not assigned to remote probes. */
export async function websiteProbe(check: Check): Promise<ProbeResult> {
  const url = typeof check.config.url === "string" ? check.config.url : "";
  if (!url) return { status: "unknown", detail: { error: "Website URL is missing" } };
  const keyword = typeof check.config.keyword === "string" && check.config.keyword ? check.config.keyword : undefined;
  const keywordType = check.config.keywordType === "not_contains" ? "not_contains" : "contains";
  const timeoutMs = Math.min(Math.max(Number(check.config.timeoutMs ?? 10_000) || 10_000, 1_000), 30_000);
  const headers = check.config.headers && typeof check.config.headers === "object" ? check.config.headers as Record<string, string> : {};
  const started = Date.now();
  try {
    const response = await safeFetch(url, {
      method: typeof check.config.method === "string" ? check.config.method.toUpperCase() : "GET",
      headers,
      body: typeof check.config.body === "string" && check.config.body ? check.config.body : undefined,
      followRedirects: check.config.followRedirects !== false,
      ignoreTlsErrors: Boolean(check.config.ignoreTlsErrors),
      timeoutMs,
      readBody: Boolean(keyword),
    });
    const statusOk = statusAccepted(check.config, response.status);
    const keywordMatches = keyword ? response.bodyText.includes(keyword) === (keywordType === "contains") : true;
    const ok = statusOk && keywordMatches;
    return {
      status: ok ? "ok" : "fail",
      latencyMs: Date.now() - started,
      detail: { statusCode: response.status, ...(keyword ? { keywordMatches } : {}), ...(ok ? {} : { error: !statusOk ? `Unexpected HTTP status ${response.status}` : "Keyword assertion failed" }) },
    };
  } catch (error) {
    const blocked = error instanceof TargetBlockedError || (error as { code?: string }).code === "EBLOCKEDTARGET" || (error as { cause?: { code?: string } }).cause?.code === "EBLOCKEDTARGET";
    return { status: "fail", latencyMs: Date.now() - started, detail: { error: blocked ? "Target blocked by network policy (private/internal destination)" : error instanceof Error ? error.message : "Request failed" } };
  }
}

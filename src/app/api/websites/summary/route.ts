import { authorize } from "@/lib/authz";
import { failFrom, ok } from "@/lib/api-response";
import { fetchWebsiteSummary } from "@/lib/website-summary";

export const runtime = "nodejs";

/** Counts of up/down/paused website + SSL checks, the SSL certificate closest to expiry, and the sites that are down. */
export async function GET() {
  const authz = await authorize("tv:read"); if ("error" in authz) return failFrom(authz.error);
  return ok(await fetchWebsiteSummary());
}

import { authorize } from "@/lib/authz";
import { failFrom, ok } from "@/lib/api-response";
import { fetchWebsiteStreaksAndSsl } from "@/lib/website-streaks";

export const runtime = "nodejs";

/**
 * Returns up/down streaks ("how much time up") and SSL certificate details (expiry, days remaining, issuer)
 * for all monitored websites and SSL checks, mirroring Uptime Kuma monitoring cards.
 */
export async function GET() {
  const authz = await authorize("monitoring:read");
  if ("error" in authz) return failFrom(authz.error);
  return ok(await fetchWebsiteStreaksAndSsl());
}

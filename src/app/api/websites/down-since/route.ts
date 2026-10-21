import { authorize } from "@/lib/authz";
import { failFrom, ok } from "@/lib/api-response";
import { fetchWebsiteDownSince } from "@/lib/features/f03-downfor-query";

export const runtime = "nodejs";

/** F03: `{ [checkId]: iso }` — start of the current failing streak for each currently failing serverless
 * website/SSL check (the Websites page). Same streak rule and 30-day bound as /api/servers/[id]/down-since. */
export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  return ok(await fetchWebsiteDownSince());
}

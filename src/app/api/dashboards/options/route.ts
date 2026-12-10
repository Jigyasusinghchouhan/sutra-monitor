import { authorize } from "@/lib/authz";
import { failFrom, ok } from "@/lib/api-response";
import { loadOptions } from "@/lib/dashboards-server";
import { listSeries } from "@/lib/custom-metrics-store";

export const runtime = "nodejs";

/** Choices for the editor and the variable dropdowns: servers, tags, checks and known custom-metric names. */
export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  return ok(await loadOptions(async () => [...new Set((await listSeries(null, 500)).map((s) => s.name))].sort()));
}

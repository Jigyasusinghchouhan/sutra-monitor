import { NextRequest } from "next/server";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { fetchIncidents, validateIncidentFilters, type IncidentFilters } from "@/lib/incident-list";

export const runtime = "nodejs";

/** Incidents, open first then newest (max 500). Optional filters: status (open|resolved|auto_resolved), severity, serverId, hosting, type, autoResolved, q, from, to. */
export async function GET(request: NextRequest) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const p = request.nextUrl.searchParams;
  const filters: IncidentFilters = Object.fromEntries(["status", "severity", "serverId", "hosting", "type", "autoResolved", "q", "from", "to"].map((k) => [k, p.get(k)]));
  const invalid = validateIncidentFilters(filters);
  if (invalid) return fail(invalid);
  return ok({ incidents: await fetchIncidents(filters) });
}

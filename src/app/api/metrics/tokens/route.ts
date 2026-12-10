import { NextRequest } from "next/server";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { createMetricToken, listMetricTokens } from "@/lib/custom-metrics-store";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("settings:manage"); if ("error" in authz) return failFrom(authz.error);
  return ok({ tokens: await listMetricTokens() });
}

/** Mints an ingest or scrape token. The plaintext token is in this response ONLY. */
export async function POST(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return failFrom(authz.error);
  const body = await request.json().catch(() => null);
  const label = typeof body?.label === "string" ? body.label.trim() : "";
  const scope = body?.scope;
  if (label.length < 1 || label.length > 80) return fail("Give the token a short label (1-80 characters).");
  if (scope !== "ingest" && scope !== "scrape") return fail('scope must be "ingest" or "scrape".');
  const { id, token } = await createMetricToken(label, scope, authz.admin.id);
  await logAudit({ actorId: authz.admin.id, action: "metric_token.create", targetType: "metric_token", targetId: id, detail: { label, scope } });
  return ok({ id, label, scope, token }, { status: 201 });
}

import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { validateApiFlowConfig } from "@/lib/api-flow-config";
import { UUID_RE } from "@/lib/server-config";
import { runApiFlow } from "../../../../../../apps/worker/src/api-flow";
import type { ApiFlowStep } from "../../../../../../apps/worker/src/api-flow-spec";
import { safeFetch } from "../../../../../../apps/worker/src/safe-fetch";
import { decryptSecret } from "../../../../../../apps/worker/src/secrets";

export const runtime = "nodejs";

/** Dry run: executes the flow once through the same SSRF-guarded runner as the worker and returns per-step status and
 * timing. Nothing is stored (no check_results, no incident). `checkId` lets blank secret headers reuse the stored value. */
export async function POST(request: NextRequest) {
  const authz = await authorize("checks:write"); if ("error" in authz) return authz.error;
  const body = await request.json().catch(() => null) as { config?: unknown; checkId?: unknown } | null;
  if (!body?.config || typeof body.config !== "object" || Array.isArray(body.config)) return NextResponse.json({ error: "Invalid config." }, { status: 400 });

  let existing: Record<string, unknown> | null = null;
  if (body.checkId !== undefined && body.checkId !== null) {
    if (typeof body.checkId !== "string" || !UUID_RE.test(body.checkId)) return NextResponse.json({ error: "Invalid check id." }, { status: 400 });
    const row = await db.query("SELECT config FROM checks WHERE id = $1 AND check_type = 'api_flow' AND archived_at IS NULL", [body.checkId]);
    if (row.rowCount !== 1) return NextResponse.json({ error: "Check not found." }, { status: 404 });
    existing = row.rows[0].config as Record<string, unknown>;
  }

  const validated = await validateApiFlowConfig(body.config as Record<string, unknown>, existing);
  if (!validated.ok) return NextResponse.json({ error: validated.error }, { status: 400 });
  const steps = validated.config.steps as ApiFlowStep[];

  let result;
  try {
    result = await runApiFlow(steps, {
      send: async (req) => {
        const t0 = Date.now();
        const response = await safeFetch(req.url, { method: req.method, headers: req.headers, body: req.body, followRedirects: req.followRedirects, timeoutMs: req.timeoutMs, readBody: true });
        return { status: response.status, headers: response.headers, bodyText: response.bodyText, durationMs: Date.now() - t0 };
      },
    }, (h) => decryptSecret(h.valueCiphertext ?? null) ?? "");
  } catch (error) {
    return NextResponse.json({ error: `Test run failed: ${error instanceof Error ? error.message : "unknown error"}` }, { status: 500 });
  }
  await logAudit({ actorId: authz.admin.id, action: "check.api_flow_test", targetType: "check", targetId: typeof body.checkId === "string" ? body.checkId : null, detail: { steps: steps.length, ok: result.ok, failedStep: result.failedStep ?? null } });
  return NextResponse.json({ ok: result.ok, totalMs: result.totalMs, steps: result.steps, ...(result.ok ? {} : { failedStep: result.failedStep, error: result.error }) });
}

import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { getSetting, putSetting } from "@/lib/system-settings";
import { effectiveRetention, RETENTION_DEFAULTS, RETENTION_META, validateRetentionOverrides } from "../../../../../apps/worker/src/retention-config";

export const runtime = "nodejs";

async function view() {
  const stored = await getSetting("retention");
  return { defaults: RETENTION_DEFAULTS, overrides: stored?.value ?? {}, effective: effectiveRetention(stored?.value), meta: RETENTION_META, updatedAt: stored?.updatedAt ?? null, updatedBy: stored?.updatedBy ?? null };
}

export async function GET() {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  return NextResponse.json(await view());
}

/** Body: { overrides: { rawResultsDays: 5, ... } } — replaces all overrides; an empty object restores the defaults. Applies at the worker's next retention run (every 6 h). */
export async function PUT(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const body = await request.json().catch(() => null);
  const checked = validateRetentionOverrides(body?.overrides);
  if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 });
  const before = (await getSetting("retention"))?.value ?? {};
  await putSetting("retention", checked.value, authz.admin.id);
  await logAudit({ actorId: authz.admin.id, action: "system.retention_changed", targetType: "system", detail: { before, after: checked.value } });
  return NextResponse.json(await view());
}

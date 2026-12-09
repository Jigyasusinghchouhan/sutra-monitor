import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { fetchUptimeOverview, updateSlaTarget } from "@/lib/uptime";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const overview = await fetchUptimeOverview();
  return NextResponse.json(overview);
}

export async function PUT(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const body = await request.json().catch(() => null);
  const targetPct = Number(body?.targetPct);
  if (!Number.isFinite(targetPct) || targetPct <= 0 || targetPct > 100) {
    return NextResponse.json({ error: "targetPct must be between 0 and 100." }, { status: 400 });
  }
  const updated = await updateSlaTarget(targetPct, admin.id);
  await logAudit({ actorId: admin.id, action: "sla.update", targetType: "sla", detail: { targetPct: updated } });
  return NextResponse.json({ targetPct: updated });
}

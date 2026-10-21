import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { ConfigError, setComponentMonitoring, UUID_RE } from "@/lib/server-config";

export const runtime = "nodejs";

/** Turn monitoring of one component (service, timer, container, PM2 process) ON or OFF for a server (logic: lib/server-config.ts).
 * Old-shape response (no envelope): the UI may still call it; the same toggles are available through PUT /configuration. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("checks:write"); if ("error" in authz) return authz.error;
  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Invalid id." }, { status: 400 });
  const body = await request.json().catch(() => null);
  const monitor = body?.monitor === true;
  let result;
  try { result = await setComponentMonitoring(db, id, { kind: body?.kind, name: body?.name, owner: body?.owner, monitor }); }
  catch (error) { if (error instanceof ConfigError) return NextResponse.json({ error: error.message }, { status: error.status }); throw error; }
  await logAudit({ actorId: authz.admin.id, action: monitor ? "component.monitor_on" : "component.monitor_off", targetType: "server", targetId: id, detail: result.auditDetail });
  return NextResponse.json({ monitored: monitor, checkId: result.checkId });
}

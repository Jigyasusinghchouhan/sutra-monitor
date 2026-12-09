import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { putSetting } from "@/lib/system-settings";

export const runtime = "nodejs";

/** Records THAT the encryption key was escrowed (flag + time + who + free-text location hint). The key itself is never accepted or stored. */
export async function POST(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const body = await request.json().catch(() => null);
  const note = typeof body?.note === "string" ? body.note.trim().slice(0, 200) : "";
  if (body?.confirm !== true) return NextResponse.json({ error: "Confirm that the key is stored in a secure, separate location." }, { status: 400 });
  if (/^[0-9a-f]{64}$/i.test(note)) return NextResponse.json({ error: "That looks like the key itself. Describe where it is stored instead; never paste the key here." }, { status: 400 });
  await putSetting("key_escrow", { acknowledged: true, acknowledgedAt: new Date().toISOString(), acknowledgedBy: authz.admin.email, note }, authz.admin.id);
  await db.query("UPDATE system_alerts SET resolved_at = now() WHERE kind = 'encryption_key_not_escrowed' AND resolved_at IS NULL");
  await logAudit({ actorId: authz.admin.id, action: "system.key_escrow_acknowledged", targetType: "system", detail: { note } });
  return NextResponse.json({ acknowledged: true });
}

/** Withdraw the acknowledgement (e.g. after rotating the key): the warning returns until it is re-acknowledged. */
export async function DELETE() {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  await putSetting("key_escrow", { acknowledged: false }, authz.admin.id);
  await logAudit({ actorId: authz.admin.id, action: "system.key_escrow_cleared", targetType: "system" });
  return NextResponse.json({ acknowledged: false });
}

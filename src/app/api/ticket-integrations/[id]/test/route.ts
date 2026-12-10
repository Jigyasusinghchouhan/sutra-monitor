import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { isUuid } from "@/lib/notification-channels";
import { decodeCredentials, defaultHttp, testConnection } from "../../../../../../apps/worker/src/ticketing";

export const runtime = "nodejs";

/** Read-only connectivity check (authenticates and looks up the configured project/repo/team); creates nothing in the ticket system. */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "Integration not found." }, { status: 404 });
  const row = (await db.query("SELECT kind, name, config, credentials_ciphertext FROM ticket_integrations WHERE id = $1", [id])).rows[0];
  if (!row) return NextResponse.json({ error: "Integration not found." }, { status: 404 });
  let ok = true; let message = ""; 
  try { message = await testConnection(row.kind, defaultHttp, row.config, decodeCredentials(row.credentials_ciphertext)); }
  catch (e) { ok = false; message = e instanceof Error ? e.message : "Connection test failed."; }
  await logAudit({ actorId: authz.admin.id, action: "ticket_integration.test", targetType: "ticket_integration", targetId: id, detail: { kind: row.kind, name: row.name, ok } });
  return NextResponse.json({ ok, message }, { status: ok ? 200 : 502 });
}

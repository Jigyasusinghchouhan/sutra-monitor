import { NextRequest } from "next/server";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { createKioskKey, listKioskKeys } from "@/lib/kiosk";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("users:manage"); if ("error" in authz) return failFrom(authz.error);
  return ok({ keys: await listKioskKeys() });
}

/** Creates a kiosk key. The plaintext key and ready-to-open URL are in this response ONLY. */
export async function POST(request: NextRequest) {
  const authz = await authorize("users:manage"); if ("error" in authz) return failFrom(authz.error);
  const body = await request.json().catch(() => null);
  const label = typeof body?.label === "string" ? body.label.trim() : "";
  if (label.length < 1 || label.length > 80) return fail("Give the key a short label (1–80 characters), e.g. the TV's location.");
  const { id, key } = await createKioskKey(label, authz.admin.id);
  await logAudit({ actorId: authz.admin.id, action: "kiosk_key.create", targetType: "kiosk_key", targetId: id, detail: { label } });
  const base = process.env.NEXT_PUBLIC_APP_URL ?? request.nextUrl.origin;
  return ok({ id, label, url: `${base}/api/kiosk/enter?key=${encodeURIComponent(key)}` }, { status: 201 });
}

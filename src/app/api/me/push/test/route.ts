import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { deliverPushToAll } from "../../../../../../apps/worker/src/web-push-delivery";

export const runtime = "nodejs";

/** Sends a test notification to the CALLER's own devices only (session-keyed, like the rest of /api/me). */
export async function POST() {
  const authz = await authorize("session"); if ("error" in authz) return failFrom(authz.error);
  const admin = authz.admin;
  let result: { sent: number; expired: number; failed: number };
  try {
    result = await deliverPushToAll(db, { title: "Sutra test notification", body: "If you can read this, push notifications work on this device.", url: "/profile", tag: "sutra-test" }, admin.id);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Send failed.";
    await logAudit({ actorId: admin.id, action: "push_subscription.test", targetType: "push_subscription", detail: { ok: false, error: message } });
    return fail(message, 502);
  }
  await logAudit({ actorId: admin.id, action: "push_subscription.test", targetType: "push_subscription", detail: { ok: result.sent > 0, ...result } });
  if (result.sent === 0 && result.expired === 0) return fail("You have no subscribed devices. Enable notifications on this device first.", 409);
  return ok(result);
}

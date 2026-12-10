import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { encryptSecret } from "@/lib/secrets";
import { logAudit } from "@/lib/audit";
import { describeUserAgent, endpointHash, parseSubscription } from "@/lib/web-push-subscription";
import { validateResolvedTarget } from "../../../../../apps/worker/src/net-guard";
import { validateVapidKeys, vapidFromEnv } from "../../../../../apps/worker/src/web-push";

export const runtime = "nodejs";
const MAX_DEVICES_PER_USER = 10;

/** The caller's OWN push devices. Any signed-in user (viewer included): personal settings keyed by the session's admin id.
 * Returns the public VAPID key the browser needs to subscribe, and null when web push is not configured on the server. */
export async function GET() {
  const authz = await authorize("session"); if ("error" in authz) return failFrom(authz.error);
  const keys = vapidFromEnv();
  const configured = Boolean(keys) && validateVapidKeys(keys!) === null;
  const rows = await db.query(
    `SELECT id, endpoint_hash AS "endpointHash", user_agent AS "device", created_at AS "createdAt", last_success_at AS "lastSuccessAt", last_error AS "lastError"
     FROM push_subscriptions WHERE admin_id = $1 ORDER BY created_at`, [authz.admin.id]);
  return ok({ configured, publicKey: configured ? keys!.publicKey : null, devices: rows.rows });
}

export async function POST(request: NextRequest) {
  const authz = await authorize("session"); if ("error" in authz) return failFrom(authz.error);
  const admin = authz.admin;
  if (!vapidFromEnv()) return fail("Web push is not configured on this server (MONITOR_VAPID_PUBLIC_KEY / MONITOR_VAPID_PRIVATE_KEY).", 503);
  const parsed = parseSubscription(await request.json().catch(() => null));
  if (!parsed.ok) return fail(parsed.error);
  const { endpoint, p256dh, auth } = parsed.value;
  const resolved = await validateResolvedTarget(new URL(endpoint).hostname);
  if (!resolved.ok) return fail(`Push endpoint: ${resolved.error}`);
  const hash = endpointHash(endpoint);
  const count = await db.query("SELECT count(*)::int AS n, bool_or(endpoint_hash = $2) AS has FROM push_subscriptions WHERE admin_id = $1", [admin.id, hash]);
  if (!count.rows[0].has && count.rows[0].n >= MAX_DEVICES_PER_USER) return fail(`At most ${MAX_DEVICES_PER_USER} devices per user. Remove one first.`, 409);
  const ua = describeUserAgent(request.headers.get("user-agent"));
  // Re-subscribing the same endpoint refreshes its keys (and moves it to the current user: a shared browser changes hands).
  const result = await db.query(
    `INSERT INTO push_subscriptions (admin_id, endpoint_hash, endpoint_ciphertext, p256dh_ciphertext, auth_ciphertext, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (endpoint_hash) DO UPDATE SET admin_id = EXCLUDED.admin_id, endpoint_ciphertext = EXCLUDED.endpoint_ciphertext,
       p256dh_ciphertext = EXCLUDED.p256dh_ciphertext, auth_ciphertext = EXCLUDED.auth_ciphertext, user_agent = EXCLUDED.user_agent, last_error = NULL
     RETURNING id`,
    [admin.id, hash, encryptSecret(endpoint), encryptSecret(p256dh), encryptSecret(auth), ua]);
  // The delivery channel for incidents: created once, on first subscription, and then managed like any channel (disable, policy-only, delete).
  const existing = await db.query("SELECT 1 FROM notification_channels WHERE kind = 'web_push' LIMIT 1");
  let channelCreated = false;
  if (existing.rowCount === 0) {
    const c = await db.query(
      `INSERT INTO notification_channels (kind, name, target_ciphertext, enabled, policy_only, created_by, updated_by)
       VALUES ('web_push', 'Web Push (mobile / browser)', $1, true, false, $2, $2) ON CONFLICT DO NOTHING RETURNING id`, [encryptSecret("devices"), admin.id]);
    channelCreated = (c.rowCount ?? 0) > 0;
    if (channelCreated) await logAudit({ actorId: admin.id, action: "notification_channel.create", targetType: "notification_channel", targetId: c.rows[0].id, detail: { kind: "web_push", name: "Web Push (mobile / browser)", auto: true } });
  }
  await logAudit({ actorId: admin.id, action: "push_subscription.create", targetType: "push_subscription", targetId: result.rows[0].id, detail: { device: ua } });
  return ok({ id: result.rows[0].id, channelCreated }, { status: 201 });
}

/** Unsubscribe one of the caller's devices: by `endpoint` (this browser) or `id` (from the device list). */
export async function DELETE(request: NextRequest) {
  const authz = await authorize("session"); if ("error" in authz) return failFrom(authz.error);
  const admin = authz.admin;
  const body = await request.json().catch(() => null) as { endpoint?: unknown; id?: unknown } | null;
  let result;
  if (typeof body?.endpoint === "string" && body.endpoint) result = await db.query("DELETE FROM push_subscriptions WHERE admin_id = $1 AND endpoint_hash = $2 RETURNING id", [admin.id, endpointHash(body.endpoint)]);
  else if (typeof body?.id === "string" && /^[0-9a-f-]{36}$/i.test(body.id)) result = await db.query("DELETE FROM push_subscriptions WHERE admin_id = $1 AND id = $2 RETURNING id", [admin.id, body.id]);
  else return fail("endpoint or id is required.");
  // Not an error if the row is already gone (expired and cleaned up): the browser-side unsubscribe still proceeds.
  for (const row of result.rows) await logAudit({ actorId: admin.id, action: "push_subscription.delete", targetType: "push_subscription", targetId: row.id });
  return ok({ removed: result.rowCount ?? 0 });
}


// Fan-out of an incident notification to every stored Web Push subscription (the 'web_push' channel kind).
// Expired subscriptions (push service answers 404/410) are deleted; other failures are recorded on the row and surface as a
// delivery error only when NO device could be reached (so one stale phone does not make the whole notification retry-loop).
import type { PoolClient } from "pg";
import { decryptSecret } from "./secrets.js";
import { incidentUrl } from "./formatters.js";
import { sendPush, validateVapidKeys, vapidFromEnv, type PushPayload } from "./web-push.js";
import type { Notification } from "./notifications.js";

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Pure: the notification as shown on the device. Relative deep link so the service worker opens it on its own origin. */
export function pushPayloadFor(n: Pick<Notification, "eventType" | "checkName" | "serverName" | "summary" | "severity" | "incidentId" | "incidentStatus">): PushPayload {
  const where = n.serverName ? ` on ${n.serverName}` : "";
  const resolved = n.eventType === "recovery";
  const title = resolved ? `Resolved: ${n.checkName}${where}` : n.eventType === "escalation" ? `Escalated: ${n.checkName}${where}` : n.eventType === "reminder" ? `Still open: ${n.checkName}${where}` : `${n.severity === "critical" ? "Critical" : "Incident"}: ${n.checkName}${where}`;
  return {
    title: clip(title, 120), body: clip(n.summary || (resolved ? "The incident has recovered." : "A check is failing."), 240),
    url: `/incidents/${n.incidentId}`, tag: `incident-${n.incidentId}`, incidentId: n.incidentId,
    ack: !resolved && n.incidentStatus === "open", event: n.eventType,
  };
}

export type StoredSubscription = { id: string; endpoint: string; p256dh: string; auth: string };

export async function loadSubscriptions(client: Pick<PoolClient, "query">, adminId?: string): Promise<StoredSubscription[]> {
  const r = adminId
    ? await client.query("SELECT id, endpoint_ciphertext, p256dh_ciphertext, auth_ciphertext FROM push_subscriptions WHERE admin_id = $1", [adminId])
    : await client.query("SELECT id, endpoint_ciphertext, p256dh_ciphertext, auth_ciphertext FROM push_subscriptions");
  const out: StoredSubscription[] = [];
  for (const row of r.rows) {
    try { out.push({ id: row.id, endpoint: decryptSecret(row.endpoint_ciphertext) ?? "", p256dh: decryptSecret(row.p256dh_ciphertext) ?? "", auth: decryptSecret(row.auth_ciphertext) ?? "" }); }
    catch (error) { console.error(JSON.stringify({ event: "push_subscription_decrypt_failed", subscriptionId: row.id, error: error instanceof Error ? error.message : String(error) })); }
  }
  return out;
}

/** Sends `payload` to all subscriptions (optionally one user's). Returns counts; throws when configuration is missing or nothing was delivered. */
export async function deliverPushToAll(client: Pick<PoolClient, "query">, payload: PushPayload, onlyAdminId?: string): Promise<{ sent: number; expired: number; failed: number }> {
  const keys = vapidFromEnv();
  if (!keys) throw new Error("Web push is not configured: set MONITOR_VAPID_PUBLIC_KEY and MONITOR_VAPID_PRIVATE_KEY (node scripts/generate-vapid-keys.mjs).");
  const bad = validateVapidKeys(keys);
  if (bad) throw new Error(bad);
  const subs = await loadSubscriptions(client, onlyAdminId);
  let sent = 0, expired = 0, failed = 0;
  let lastError = "";
  for (const sub of subs) {
    const result = await sendPush(sub, payload, keys);
    if (result.ok) { sent += 1; await client.query("UPDATE push_subscriptions SET last_success_at = now(), last_error = NULL WHERE id = $1", [sub.id]); }
    else if (result.expired) { expired += 1; await client.query("DELETE FROM push_subscriptions WHERE id = $1", [sub.id]); }
    else { failed += 1; lastError = result.error; await client.query("UPDATE push_subscriptions SET last_error = $2 WHERE id = $1", [sub.id, result.error.slice(0, 300)]); }
  }
  if (subs.length > 0 && sent === 0 && failed > 0) throw new Error(`Web push could not reach any device (${lastError})`);
  return { sent, expired, failed };
}

export async function deliverWebPush(client: Pick<PoolClient, "query">, n: Notification) {
  const base = incidentUrl(n.incidentId);
  const payload = pushPayloadFor(n);
  if (base) payload.url = base.replace(/^https?:\/\/[^/]+/i, ""); // keep it relative; the origin is the service worker's own
  await deliverPushToAll(client, payload);
}

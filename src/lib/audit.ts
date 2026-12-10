import { headers } from "next/headers";
import { db } from "@/lib/db";

/** Appends to the audit trail (the table is append-only at the database level). The caller's network address is
 * captured automatically from the proxy-set header so every entry says where it came from. */
export async function logAudit(params: {
  actorId: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  detail?: Record<string, unknown>;
}) {
  let ip: string | null = null;
  let via: string | null = null;
  try {
    const h = await headers();
    ip = h.get("x-real-ip");
    if (/^Bearer\s+sutra_pat_/i.test(h.get("authorization") ?? "")) via = "api_token"; // performed with a personal API token
  } catch { /* outside a request context */ }
  await db.query(
    `INSERT INTO audit_log (actor_id, action, target_type, target_id, detail) VALUES ($1, $2, $3, $4, $5)`,
    [params.actorId, params.action, params.targetType, params.targetId ?? null, JSON.stringify({ ...(params.detail ?? {}), ...(ip ? { ip } : {}), ...(via ? { via } : {}) })],
  );
}

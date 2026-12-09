import type { Pool } from "pg";

/**
 * Operational-safety posture: conditions that are not failures yet but leave the monitor unable to tell anyone when
 * it dies, or unable to recover its own secrets. In PRODUCTION they raise persistent system alerts (shown on the
 * dashboard pipeline card) until fixed; elsewhere they are only logged so local dev stays quiet.
 */
export type PostureInput = { production: boolean; deadmanConfigured: boolean; escrowAcknowledged: boolean };
export type PostureAlert = { kind: string; message: string; active: boolean };

export const DEADMAN_ALERT = "deadman_not_configured";
export const ESCROW_ALERT = "encryption_key_not_escrowed";

export function evaluatePosture(input: PostureInput): PostureAlert[] {
  return [
    {
      kind: DEADMAN_ALERT,
      active: input.production && !input.deadmanConfigured,
      message: "MONITOR_DEADMAN_URL is not set: if this host, its network or the worker dies, nothing external will tell anyone. Set it to an external dead-man's-switch (Healthchecks.io, Better Stack, ...).",
    },
    {
      kind: ESCROW_ALERT,
      active: input.production && !input.escrowAcknowledged,
      message: "MONITOR_ENCRYPTION_KEY has not been confirmed as escrowed. Losing it makes stored SMTP/webhook/agent secrets unrecoverable. Store it in a password manager or vault, then acknowledge under Configuration > System.",
    },
  ];
}

export async function isEscrowAcknowledged(pool: Pick<Pool, "query">): Promise<boolean> {
  const r = await pool.query("SELECT value FROM system_settings WHERE key = 'key_escrow'");
  return r.rows[0]?.value?.acknowledged === true;
}

export async function applyPosture(pool: Pick<Pool, "query">, input: PostureInput) {
  const alerts = evaluatePosture(input);
  for (const a of alerts) {
    if (a.active) {
      await pool.query(
        `INSERT INTO system_alerts (kind, message, detail) VALUES ($1, $2, $3) ON CONFLICT (kind) WHERE resolved_at IS NULL DO UPDATE SET message = EXCLUDED.message`,
        [a.kind, a.message, JSON.stringify({ persistent: true })],
      );
    } else {
      await pool.query("UPDATE system_alerts SET resolved_at = now() WHERE kind = $1 AND resolved_at IS NULL", [a.kind]);
    }
  }
  return alerts;
}

export async function runPostureCheck(pool: Pick<Pool, "query">) {
  const production = process.env.NODE_ENV === "production";
  const input: PostureInput = { production, deadmanConfigured: Boolean(process.env.MONITOR_DEADMAN_URL), escrowAcknowledged: await isEscrowAcknowledged(pool) };
  const alerts = await applyPosture(pool, input);
  if (!production) for (const a of evaluatePosture({ ...input, production: true }).filter((x) => x.active)) console.warn(JSON.stringify({ event: "posture_notice", kind: a.kind, note: "would be a system alert in production" }));
  return alerts.filter((a) => a.active).map((a) => a.kind);
}

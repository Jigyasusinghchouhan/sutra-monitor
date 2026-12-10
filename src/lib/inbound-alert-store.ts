// Turns a NormalizedAlert into incident-pipeline input: one synthetic 'external_alert' check per (alert source, dedup key), plus a check_result
// ('fail' for firing, 'ok' for resolved). The worker's normal evaluation then opens the incident (threshold 1) and auto-resolves it on 'ok',
// so maintenance windows, snooze, notifications, escalation and ticketing all apply unchanged.
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import type { NormalizedAlert, Severity, SourceKind } from "@/lib/inbound-alerts";

export type AlertSource = { id: string; name: string; kind: SourceKind; defaultSeverity: Severity; snsTopicArn: string | null };
export type ApplyOutcome = "opened_or_updated" | "resolved" | "ignored_resolved_unknown";

export async function applyInboundAlert(source: AlertSource, alert: NormalizedAlert): Promise<ApplyOutcome> {
  const severity = alert.severity ?? source.defaultSeverity;
  const name = `${alert.title}`.slice(0, 200);
  const config = { sourceId: source.id, sourceName: source.name, sourceKind: source.kind, dedupKey: alert.dedupKey, description: alert.description, labels: alert.labels ?? {} };

  const find = () => db.query(
    `SELECT id FROM checks WHERE check_type = 'external_alert' AND archived_at IS NULL AND config->>'sourceId' = $1 AND config->>'dedupKey' = $2`,
    [source.id, alert.dedupKey]);

  let checkId: string | undefined;
  if (alert.status === "firing") {
    // Refresh name/severity/description in place (an Alertmanager repeat or a changed annotation updates the same check) and re-enable it.
    const updated = await db.query(
      `UPDATE checks SET name = $3, severity = $4, config = $5, enabled = true, updated_at = now()
       WHERE check_type = 'external_alert' AND archived_at IS NULL AND config->>'sourceId' = $1 AND config->>'dedupKey' = $2 RETURNING id`,
      [source.id, alert.dedupKey, name, severity, JSON.stringify(config)]);
    checkId = updated.rows[0]?.id;
    if (!checkId) {
      const created = await db.query(
        `INSERT INTO checks (check_type, name, server_id, config, severity, failure_threshold, recovery_threshold, interval_sec)
         VALUES ('external_alert', $1, NULL, $2, $3, 1, 1, 30) ON CONFLICT DO NOTHING RETURNING id`,
        [name, JSON.stringify(config), severity]);
      checkId = created.rows[0]?.id ?? (await find()).rows[0]?.id; // lost a creation race: use the winner's row
    }
  } else {
    checkId = (await find()).rows[0]?.id;
    if (!checkId) return "ignored_resolved_unknown"; // a resolve for something we never saw fire: nothing to close
  }
  if (!checkId) throw new Error("could not create the alert check");

  const status = alert.status === "firing" ? "fail" : "ok";
  const key = `ext:${checkId}:${randomUUID()}`;
  await db.query(
    `WITH fresh AS (INSERT INTO check_result_keys (check_id, idempotency_key) VALUES ($1, $4) ON CONFLICT DO NOTHING RETURNING 1)
     INSERT INTO check_results (check_id, status, latency_ms, detail, source, idempotency_key)
     SELECT $1, $2, NULL, $3, 'worker', $4 FROM fresh`,
    [checkId, status, JSON.stringify({ source: source.name, kind: source.kind, dedupKey: alert.dedupKey, title: alert.title, description: alert.description }), key]);
  return alert.status === "firing" ? "opened_or_updated" : "resolved";
}

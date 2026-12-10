import type { Pool, PoolClient } from "pg";
export type { RuleRow } from "./alert-rule-eval.js";
import { describeCondition, evaluateRule, lookbackMinutes, loadSeries, resolveTargets, RULE_COLUMNS, type RuleRow, type RuleSpec, type TargetServer } from "./alert-rule-eval.js";
import { evaluateIncident, type Check } from "./incidents.js";

const toSpec = (r: RuleRow): RuleSpec => ({ condition: r.condition, durationMinutes: r.durationMinutes });

/** Upserts the synthetic check for rule+server; returns it as a worker Check. */
async function ensureCheck(client: PoolClient, rule: RuleRow, server: TargetServer): Promise<Check> {
  const description = describeCondition(rule.metric, toSpec(rule));
  const name = `${rule.name} — ${server.displayName}`;
  const config = { ruleId: rule.id, metric: rule.metric, description };
  const existing = await client.query(
    `UPDATE checks SET name = $3, severity = $4, config = $5, enabled = true
     WHERE check_type = 'metric_rule' AND config->>'ruleId' = $1 AND server_id = $2 AND archived_at IS NULL RETURNING id`,
    [rule.id, server.id, name, rule.severity, JSON.stringify(config)]);
  let id = existing.rows[0]?.id as string | undefined;
  if (!id) {
    const created = await client.query(
      `INSERT INTO checks (check_type, name, server_id, config, severity, failure_threshold, recovery_threshold, interval_sec)
       VALUES ('metric_rule', $1, $2, $3, $4, 1, 1, 30) ON CONFLICT DO NOTHING RETURNING id`,
      [name, server.id, JSON.stringify(config), rule.severity]);
    id = created.rows[0]?.id;
  }
  if (!id) throw new Error(`could not create check for rule ${rule.id}`);
  return { id, checkType: "metric_rule", name, config, serverId: server.id, intervalSec: 30, failureThreshold: 1, recoveryThreshold: 1, severity: rule.severity };
}

/** Archives synthetic checks that no longer belong to an enabled rule's current targets (their open incidents are then resolved by the cycle's orphan sweep). */
export async function archiveStaleRuleChecks(client: PoolClient, liveKeys: Array<{ ruleId: string; serverId: string }>): Promise<number> {
  const ruleIds = liveKeys.map((k) => k.ruleId), serverIds = liveKeys.map((k) => k.serverId);
  const r = await client.query(
    `UPDATE checks SET archived_at = now() WHERE check_type = 'metric_rule' AND archived_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM unnest($1::text[], $2::text[]) AS k(rule_id, server_id) WHERE k.rule_id = config->>'ruleId' AND k.server_id = checks.server_id::text)`,
    [ruleIds, serverIds]);
  return r.rowCount ?? 0;
}

async function record(client: PoolClient, check: Check, status: "ok" | "fail" | "unknown", detail: Record<string, unknown>) {
  const last = (await client.query("SELECT status, received_at FROM check_results WHERE check_id = $1 ORDER BY received_at DESC LIMIT 1", [check.id])).rows[0] as { status: string; received_at: Date } | undefined;
  // Only the latest result matters (thresholds are 1/1), so record transitions plus a 5-minute keep-alive rather than a row every cycle.
  if (last && last.status === status && Date.now() - new Date(last.received_at).getTime() < 5 * 60_000) return false;
  const key = `rule:${check.id}:${Date.now()}`; // a result per transition: a coarser bucket could silently drop a back-to-back transition
  await client.query(
    `WITH fresh AS (INSERT INTO check_result_keys (check_id, idempotency_key) VALUES ($1, $4) ON CONFLICT DO NOTHING RETURNING 1)
     INSERT INTO check_results (check_id, status, latency_ms, detail, source, idempotency_key) SELECT $1, $2, NULL, $3, 'worker', $4 FROM fresh`,
    [check.id, status, JSON.stringify(detail), key],
  );
  return true;
}

/** One pass over every rule: sync checks, evaluate, record results and let the normal incident pipeline open/close incidents. Returns counts. */
export async function runAlertRules(pool: Pool, flappingCooldownMinutes: number): Promise<{ rules: number; targets: number; firing: number }> {
  const client = await pool.connect();
  let targets = 0, firing = 0;
  try {
    const rules = (await client.query(`SELECT ${RULE_COLUMNS} FROM alert_rules WHERE enabled = true ORDER BY created_at`)).rows as RuleRow[];
    const live: Array<{ ruleId: string; serverId: string }> = [];
    for (const rule of rules) {
      try {
        const spec = toSpec(rule);
        for (const server of await resolveTargets(client, rule)) {
          live.push({ ruleId: rule.id, serverId: server.id });
          targets += 1;
          const check = await ensureCheck(client, rule, server);
          const { points, lastMs } = await loadSeries(client, rule.metric, server.id, Date.now() - (lookbackMinutes(spec) + 2) * 60_000);
          const ev = evaluateRule(spec, points, Date.now(), lastMs);
          const status = ev.firing ? "fail" : ev.value === null && rule.condition.kind !== "no_data" ? "unknown" : "ok";
          if (ev.firing) firing += 1;
          const detail = { ruleId: rule.id, metric: rule.metric, description: describeCondition(rule.metric, spec), value: ev.value, reason: ev.reason, error: ev.firing ? `${describeCondition(rule.metric, spec)} (${ev.reason})` : undefined };
          if (await record(client, check, status, detail)) await evaluateIncident(client, check, flappingCooldownMinutes);
        }
      } catch (error) {
        console.error(JSON.stringify({ event: "alert_rule_error", ruleId: rule.id, error: error instanceof Error ? error.message : "Unknown error" }));
      }
    }
    await archiveStaleRuleChecks(client, live);
    return { rules: rules.length, targets, firing };
  } finally {
    client.release();
  }
}

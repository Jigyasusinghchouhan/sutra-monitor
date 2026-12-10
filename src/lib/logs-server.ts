import { db } from "@/lib/db";
import { buildLogCountSql, evaluateLogRule, type LogRule } from "@/lib/logs";

type Queryable = { query: (sql: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };

/** Number of log entries matching a saved search in the rule's trailing window. */
export async function countLogMatches(rule: Pick<LogRule, "search" | "windowMinutes">, client: Queryable = db, now = Date.now()): Promise<number> {
  const { sql, values } = buildLogCountSql(rule, now);
  const r = await client.query(sql, values);
  return Number(r.rows[0]?.n ?? 0);
}

/** Entry point for the alert-rules engine: true when the saved search breaches its count threshold. */
export async function logRuleBreached(rule: LogRule, client: Queryable = db, now = Date.now()): Promise<{ breached: boolean; count: number }> {
  const count = await countLogMatches(rule, client, now);
  return { breached: evaluateLogRule(rule, count), count };
}

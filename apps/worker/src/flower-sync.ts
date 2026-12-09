import { flowerInstanceNames } from "./flower-instances.js";
import { promises as fs } from "node:fs";
import path from "node:path";
import { PoolClient } from "pg";
import type { Check } from "./incidents.js";

const FLOWER_MONITOR_DIR = process.env.FLOWER_MONITOR_DIR ?? path.resolve(process.cwd(), "apps/flower-monitor");

type IniSections = Record<string, Record<string, string>>;

function parseIni(content: string): IniSections {
  const result: IniSections = {};
  let currentSection: string | null = null;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;
    const sectionMatch = line.match(/^\[(.+)\]$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1];
      result[currentSection] = {};
      continue;
    }
    const separatorIndex = line.indexOf("=");
    if (separatorIndex > 0 && currentSection) {
      result[currentSection][line.slice(0, separatorIndex).trim()] = line.slice(separatorIndex + 1).trim();
    }
  }
  return result;
}

interface AlertWorkerState {
  consecutive_fails?: number;
}

export async function syncFlowerChecks(client: PoolClient): Promise<Check[]> {
  let config: IniSections;
  try {
    config = parseIni(await fs.readFile(path.join(FLOWER_MONITOR_DIR, "config.ini"), "utf-8"));
  } catch {
    return [];
  }

  let alertState: Record<string, Record<string, AlertWorkerState | boolean | undefined>> = {};
  try {
    alertState = JSON.parse(await fs.readFile(path.join(FLOWER_MONITOR_DIR, "alert_state.json"), "utf-8"));
  } catch {
    // No alert state yet is not an error — instances just report unknown until it exists.
  }

  const instanceNames = flowerInstanceNames(config);
  const touched: Check[] = [];

  for (const name of instanceNames) {
    const section = config[name] ?? {};
    const state = alertState[name] ?? {};
    const requiredWorkers = (section.required_workers ?? "").split(",").map((s) => s.trim()).filter(Boolean);

    const httpFails = (state["HTTP Reachability"] as AlertWorkerState | undefined)?.consecutive_fails ?? 0;
    const workerDown = requiredWorkers.some((w) => ((state[w] as AlertWorkerState | undefined)?.consecutive_fails ?? 0) > 0);
    const down = httpFails > 0 || workerDown;

    const upserted = await client.query(
      `INSERT INTO checks (check_type, name, config, severity, failure_threshold, recovery_threshold)
       VALUES ('celery_worker', $1, $2, 'critical', 2, 2)
       ON CONFLICT (check_type, name) WHERE check_type IN ('aws_instance', 'celery_worker') AND archived_at IS NULL
       DO UPDATE SET config = EXCLUDED.config
       RETURNING id, check_type AS "checkType", name, config, server_id AS "serverId", interval_sec AS "intervalSec",
         failure_threshold AS "failureThreshold", recovery_threshold AS "recoveryThreshold", severity`,
      [name, JSON.stringify({ environment: section.environment ?? "unknown", url: section.url ?? "" })],
    );
    const check = upserted.rows[0] as Check;

    const idempotencyKey = `flower:${check.id}:${Math.floor(Date.now() / 60_000)}`;
    await client.query(
      `INSERT INTO check_results (check_id, status, detail, source, idempotency_key)
       VALUES ($1, $2, $3, 'worker', $4) ON CONFLICT DO NOTHING`,
      [check.id, down ? "fail" : "ok", JSON.stringify({ httpFails, workerDown }), idempotencyKey],
    );
    touched.push(check);
  }

  return touched;
}

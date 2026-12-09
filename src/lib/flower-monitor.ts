import { promises as fs } from "fs";
import path from "path";
import { flowerInstanceNames } from "../../apps/worker/src/flower-instances";

// apps/flower-monitor is a read-only Python job that already
// polls Celery/Flower for stage4/stage6 and writes alert_state.json + config.ini. We read those
// two files as a read-only data source rather than reimplementing its polling logic here.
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
      const key = line.slice(0, separatorIndex).trim();
      const value = line.slice(separatorIndex + 1).trim();
      result[currentSection][key] = value;
    }
  }
  return result;
}

interface AlertWorkerState {
  consecutive_fails?: number;
  alerted?: boolean;
}

type AlertState = Record<string, Record<string, AlertWorkerState | boolean | undefined>>;

export interface FlowerWorkerStatus {
  name: string;
  consecutiveFails: number;
  alerted: boolean;
  ok: boolean;
}

export interface FlowerInstanceStatus {
  name: string;
  environment: string;
  url: string;
  httpReachable: boolean;
  workers: FlowerWorkerStatus[];
  down: boolean;
}

async function loadConfig(): Promise<IniSections> {
  const raw = await fs.readFile(path.join(FLOWER_MONITOR_DIR, "config.ini"), "utf-8");
  return parseIni(raw);
}

async function loadAlertState(): Promise<AlertState> {
  try {
    const raw = await fs.readFile(path.join(FLOWER_MONITOR_DIR, "alert_state.json"), "utf-8");
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export interface FlowerWorkerRow {
  worker: string;
  up: boolean;
  active: number;
  processed: number;
  failed: number;
  succeeded: number;
  retried: number;
  loadAverage: string;
}

export interface FlowerInstanceWorkers {
  name: string;
  environment: string;
  url: string;
  workers: FlowerWorkerRow[];
  error: string | null;
}

/** Flower's own `/workers` page already computes Active/Processed/Failed/Succeeded/Retried per
 * worker server-side (from raw Celery event counters) — reimplementing that aggregation from
 * `/api/workers`'s raw per-task/per-queue dump would mean duplicating Flower's internal logic.
 * Scraping the rendered table is the pragmatic shortcut: the markup is simple, fixed, and ours
 * (apps/flower-monitor already points at it), so a small regex parse is lower-risk than a new HTML-parser
 * dependency for one table. */
function parseWorkersTable(html: string): FlowerWorkerRow[] {
  const tbodyMatch = html.match(/<tbody>([\s\S]*?)<\/tbody>/);
  if (!tbodyMatch) return [];
  const rowMatches = [...tbodyMatch[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)];
  return rowMatches
    .map((rowMatch) => {
      const cells = [...rowMatch[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1].replace(/<[^>]+>/g, "").trim());
      const [worker, status, active, processed, failed, succeeded, retried, loadAverage] = cells;
      return {
        worker: worker ?? "",
        up: status === "True",
        active: Number(active) || 0,
        processed: Number(processed) || 0,
        failed: Number(failed) || 0,
        succeeded: Number(succeeded) || 0,
        retried: Number(retried) || 0,
        loadAverage: loadAverage ?? "-",
      };
    })
    .filter((row) => row.worker);
}

async function fetchWorkersTable(url: string, username: string, password: string): Promise<FlowerWorkerRow[]> {
  const workersUrl = new URL("workers", url.endsWith("/") ? url : `${url}/`).toString();
  const response = await fetch(workersUrl, {
    headers: { Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}` },
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error(`Flower returned ${response.status}`);
  return parseWorkersTable(await response.text());
}

export async function fetchFlowerWorkerTables(): Promise<FlowerInstanceWorkers[]> {
  const config = await loadConfig();
  const instanceNames = flowerInstanceNames(config);

  return Promise.all(
    instanceNames.map(async (name) => {
      const section = config[name] ?? {};
      const url = section.url ?? "";
      const environment = section.environment ?? "unknown";
      try {
        const workers = url ? await fetchWorkersTable(url, section.username ?? "", section.password ?? "") : [];
        return { name, environment, url, workers, error: url ? null : "No URL configured for this instance." };
      } catch (error) {
        return { name, environment, url, workers: [], error: error instanceof Error ? error.message : "Failed to reach Flower." };
      }
    }),
  );
}

export async function fetchFlowerStatus(): Promise<FlowerInstanceStatus[]> {
  const config = await loadConfig();
  const alertState = await loadAlertState();
  const instanceNames = flowerInstanceNames(config);

  return instanceNames.map((name) => {
    const section = config[name] ?? {};
    const state = (alertState[name] ?? {}) as Record<string, AlertWorkerState | boolean | undefined>;
    const requiredWorkers = (section.required_workers ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const workers: FlowerWorkerStatus[] = requiredWorkers.map((workerName) => {
      const workerState = (state[workerName] as AlertWorkerState) ?? {};
      const consecutiveFails = workerState.consecutive_fails ?? 0;
      return {
        name: workerName,
        consecutiveFails,
        alerted: workerState.alerted ?? false,
        ok: consecutiveFails === 0,
      };
    });

    const httpState = (state["HTTP Reachability"] as AlertWorkerState) ?? {};
    const httpReachable = (httpState.consecutive_fails ?? 0) === 0;

    return {
      name,
      environment: section.environment ?? "unknown",
      url: section.url ?? "",
      httpReachable,
      workers,
      down: !httpReachable || workers.some((w) => !w.ok),
    };
  });
}

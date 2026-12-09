// Which config.ini sections are Flower instances. Shared by the worker sync and the web app so a new [section] in
// apps/flower-monitor/config.ini shows up everywhere without also editing the `instances =` line.
const RESERVED = new Set(["flower", "thresholds", "monitoring", "smtp", "teams"]);
const REQUIRED = ["url", "required_workers", "environment"] as const;

type Ini = Record<string, Record<string, string> | undefined>;

export function flowerInstanceNames(config: Ini): string[] {
  const listed = (config.flower?.instances ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const discovered = Object.keys(config).filter((name) => {
    const section = config[name];
    return !RESERVED.has(name) && section !== undefined && REQUIRED.every((k) => (section[k] ?? "").trim() !== "");
  });
  return [...new Set([...listed, ...discovered])];
}

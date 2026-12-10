// Starter dashboard templates. They are BUILT from real inventory (servers / website checks passed in by the caller)
// when a user asks for one; nothing is seeded. Pure: no server-only imports.
import type { DashboardDefinition, SeriesSpec, Widget } from "./dashboards";

export const TEMPLATE_KEYS = ["fleet", "server", "website"] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];
export const TEMPLATE_INFO: Record<TemplateKey, { name: string; description: string }> = {
  fleet: { name: "Fleet overview", description: "Open incidents, failing checks, server status, and CPU/memory for your busiest servers." },
  server: { name: "Single server", description: "Pick a server from the $server dropdown: CPU, memory, disk and its current values." },
  website: { name: "Website uptime", description: "Response time and status for your monitored websites." },
};

export type TemplateServer = { id: string; name: string };
export type TemplateWebsite = { id: string; name: string };

const MAX_SERIES = 6;

function w(id: string, title: string, wd: number, h: number, config: Widget["config"]): Widget {
  return { id, title, w: wd, h, config };
}

export function buildTemplate(key: TemplateKey, data: { servers: TemplateServer[]; websites: TemplateWebsite[] }): DashboardDefinition {
  const base = { version: 1 as const, defaults: { range: "1h" as const, refreshSec: 60 } };
  if (key === "fleet") {
    const top = data.servers.slice(0, MAX_SERIES);
    const series = (metric: "cpu" | "mem"): SeriesSpec[] => top.map((s) => ({ source: "server", metric, server: s.id, label: s.name }));
    const widgets: Widget[] = [
      w("open", "Open incidents", 1, 1, { type: "number", value: { source: "open_incidents" }, unit: "", decimals: 0, thresholds: { warn: 1, crit: 3, direction: "above" } }),
      w("failing", "Failing checks", 1, 1, { type: "number", value: { source: "failing_checks" }, unit: "", decimals: 0, thresholds: { warn: 1, crit: 3, direction: "above" } }),
      w("servers", "Servers", 2, 2, { type: "statuslist", kind: "servers", tag: "", limit: 20 }),
    ];
    if (top.length) {
      widgets.push(w("cpu", "CPU by server", 2, 2, { type: "timeseries", series: series("cpu") }));
      widgets.push(w("mem", "Memory by server", 2, 2, { type: "timeseries", series: series("mem") }));
    }
    widgets.push(w("inc", "Open incidents", 4, 2, { type: "incidents", status: "open", limit: 10 }));
    return { ...base, vars: [], widgets };
  }
  if (key === "server") {
    const ref = "$server";
    const th = { warn: 80, crit: 90, direction: "above" as const };
    const num = (metric: "cpu" | "mem" | "disk") => ({ type: "number" as const, value: { source: "server" as const, metric, server: ref, agg: "last" as const }, unit: "%", decimals: 1, thresholds: th });
    return {
      ...base,
      vars: [{ name: "server", kind: "server" }],
      widgets: [
        w("cpun", "CPU now", 1, 1, num("cpu")),
        w("memn", "Memory now", 1, 1, num("mem")),
        w("diskn", "Disk now", 1, 1, num("disk")),
        w("inc", "Open incidents", 1, 1, { type: "number", value: { source: "open_incidents" }, unit: "", decimals: 0, thresholds: { warn: 1, crit: 3, direction: "above" } }),
        w("cpu", "CPU", 2, 2, { type: "timeseries", series: [{ source: "server", metric: "cpu", server: ref }] }),
        w("mem", "Memory", 2, 2, { type: "timeseries", series: [{ source: "server", metric: "mem", server: ref }] }),
        w("disk", "Disk", 2, 2, { type: "timeseries", series: [{ source: "server", metric: "disk", server: ref }] }),
        w("incs", "Open incidents", 2, 2, { type: "incidents", status: "open", limit: 10 }),
      ],
    };
  }
  const sites = data.websites.slice(0, MAX_SERIES);
  const widgets: Widget[] = [
    w("open", "Open incidents", 1, 1, { type: "number", value: { source: "open_incidents" }, unit: "", decimals: 0, thresholds: { warn: 1, crit: 3, direction: "above" } }),
    w("failing", "Failing checks", 1, 1, { type: "number", value: { source: "failing_checks" }, unit: "", decimals: 0, thresholds: { warn: 1, crit: 3, direction: "above" } }),
    w("sites", "Websites", 2, 2, { type: "statuslist", kind: "websites", tag: "", limit: 30 }),
  ];
  if (sites.length) widgets.push(w("lat", "Response time (ms)", 4, 2, { type: "timeseries", series: sites.map((s) => ({ source: "check_latency" as const, check: s.id, label: s.name })) }));
  widgets.push(w("inc", "Open incidents", 4, 2, { type: "incidents", status: "open", limit: 10 }));
  return { ...base, vars: [], widgets };
}

import { createSocket } from "node:dgram";
import { createServer, type Server } from "node:net";

// Optional StatsD-compatible listener (UDP + TCP, loopback only). Gauges keep the last value, counters are summed and
// timers/sets are averaged per flush; each heartbeat drains the aggregate into the `metrics` field.
// Enabled with MONITOR_STATSD_ENABLED=true; address/port via MONITOR_STATSD_HOST (default 127.0.0.1) / MONITOR_STATSD_PORT (8125).

export type StatsdType = "g" | "c" | "ms" | "s";
export type StatsdSample = { name: string; value: number; type: StatsdType; tags: Record<string, string> };
export type AgentMetric = { name: string; value: number; tags: Record<string, string>; timestamp: number };

const NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_.:-]{0,127}$/;
const TAG_KEY_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/;
const MAX_SERIES = 1000;
const MAX_LINE = 512;

/** Parses one line: name:value|type[|@rate][|#tag1:v,tag2:v] (DogStatsD tags). Null for junk. */
export function parseStatsdLine(line: string): StatsdSample | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > MAX_LINE) return null;
  const m = trimmed.match(/^([^:|]+):([^|]+)\|(g|c|ms|s)(?:\|@([0-9.]+))?(?:\|#(.*))?$/);
  if (!m || !NAME_RE.test(m[1])) return null;
  let value = Number(m[2]);
  if (!Number.isFinite(value)) return null;
  if (m[3] === "c" && m[4]) { const rate = Number(m[4]); if (rate > 0 && rate <= 1) value /= rate; }
  const tags: Record<string, string> = {};
  if (m[5]) for (const t of m[5].split(",").slice(0, 10)) {
    const i = t.indexOf(":");
    const k = i < 0 ? t : t.slice(0, i);
    if (TAG_KEY_RE.test(k)) tags[k] = i < 0 ? "true" : t.slice(i + 1, i + 65);
  }
  return { name: m[1], value, type: m[3] as StatsdType, tags };
}

export class StatsdAggregator {
  private series = new Map<string, { s: StatsdSample; sum: number; count: number }>();
  dropped = 0;

  ingest(payload: string) {
    for (const line of payload.split("\n")) {
      if (!line.trim()) continue;
      const s = parseStatsdLine(line);
      if (!s) { this.dropped += 1; continue; }
      const key = `${s.type === "c" ? "c" : "g"}|${s.name}|${JSON.stringify(Object.entries(s.tags).sort())}`;
      const cur = this.series.get(key);
      if (!cur) {
        if (this.series.size >= MAX_SERIES) { this.dropped += 1; continue; }
        this.series.set(key, { s, sum: s.value, count: 1 });
      } else if (s.type === "g") { cur.sum = s.value; cur.count = 1; }
      else { cur.sum += s.value; cur.count += 1; }
    }
  }

  /** Returns the aggregate since the last drain and resets. Timers/sets report their mean, counters their sum. */
  drain(now = Date.now()): AgentMetric[] {
    const out: AgentMetric[] = [];
    for (const { s, sum, count } of this.series.values()) {
      out.push({ name: s.name, value: s.type === "ms" || s.type === "s" ? sum / count : sum, tags: s.tags, timestamp: now });
    }
    this.series.clear();
    return out;
  }
}

export const statsdAggregator = new StatsdAggregator();

/** Starts the loopback listeners. Failures to bind are logged (not fatal: the agent keeps monitoring). */
export function startStatsd(env: NodeJS.ProcessEnv = process.env): { stop: () => void } | null {
  if (env.MONITOR_STATSD_ENABLED !== "true") return null;
  const host = env.MONITOR_STATSD_HOST ?? "127.0.0.1";
  const port = Number(env.MONITOR_STATSD_PORT ?? 8125);
  const udp = createSocket("udp4");
  udp.on("message", (msg) => statsdAggregator.ingest(msg.toString("utf8", 0, 8192)));
  udp.on("error", (e) => console.error(JSON.stringify({ event: "statsd_udp_error", error: e.message })));
  udp.bind(port, host, () => console.log(JSON.stringify({ event: "statsd_listening", host, port })));
  const tcp: Server = createServer((socket) => {
    let buffered = "";
    socket.setTimeout(30_000, () => socket.destroy());
    socket.on("data", (chunk) => {
      buffered += chunk.toString("utf8");
      const cut = buffered.lastIndexOf("\n");
      if (cut >= 0) { statsdAggregator.ingest(buffered.slice(0, cut)); buffered = buffered.slice(cut + 1); }
      if (buffered.length > 8192) socket.destroy();
    });
    socket.on("end", () => { if (buffered) statsdAggregator.ingest(buffered); });
    socket.on("error", () => undefined);
  });
  tcp.on("error", (e) => console.error(JSON.stringify({ event: "statsd_tcp_error", error: e.message })));
  tcp.listen(port, host);
  return { stop: () => { udp.close(); tcp.close(); } };
}

import { describe, expect, it } from "vitest";
import { parseAgentMetrics, parseIngestBody, parseMetricQuery, parseTagFilter, promEscape, renderPrometheus, tagsKey } from "../src/lib/custom-metrics";
import { StatsdAggregator, parseStatsdLine } from "../apps/agent/src/statsd";

const NOW = Date.parse("2026-01-01T00:00:00Z");

describe("parseIngestBody", () => {
  it("accepts a bare array and { metrics }", () => {
    const pt = { name: "queue.depth", value: 4, tags: { host: "a" }, timestamp: NOW - 1000 };
    expect(parseIngestBody([pt], NOW).ok).toBe(true);
    const r = parseIngestBody({ metrics: [{ name: "x", value: 1 }] }, NOW);
    expect(r.ok && r.points[0].ts.getTime()).toBe(NOW);
  });
  it("rejects the whole batch on any invalid point", () => {
    const r = parseIngestBody([{ name: "ok", value: 1 }, { name: "bad name", value: 1 }, { name: "n", value: Infinity }], NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.length).toBe(2);
  });
  it("enforces limits", () => {
    expect(parseIngestBody([], NOW).ok).toBe(false);
    expect(parseIngestBody(Array.from({ length: 501 }, () => ({ name: "a", value: 1 })), NOW).ok).toBe(false);
    expect(parseIngestBody([{ name: "a", value: 1, timestamp: NOW - 8 * 86400_000 }], NOW).ok).toBe(false);
    expect(parseIngestBody([{ name: "a", value: 1, timestamp: NOW + 3600_000 }], NOW).ok).toBe(false);
    expect(parseIngestBody([{ name: "a", value: 1, tags: { "bad-key": "x" } }], NOW).ok).toBe(false);
    expect(parseIngestBody([{ name: "a", value: 1, tags: { k: "x".repeat(65) } }], NOW).ok).toBe(false);
    expect(parseIngestBody([{ name: "a", value: "1" }], NOW).ok).toBe(false);
    expect(parseIngestBody("nope", NOW).ok).toBe(false);
  });
  it("treats small numeric timestamps as seconds", () => {
    const r = parseIngestBody([{ name: "a", value: 1, timestamp: NOW / 1000 }], NOW);
    expect(r.ok && r.points[0].ts.getTime()).toBe(NOW);
  });
});

describe("parseAgentMetrics", () => {
  it("drops invalid entries instead of failing", () => {
    const r = parseAgentMetrics([{ name: "a", value: 1 }, { name: "!", value: 1 }], NOW);
    expect(r.points).toHaveLength(1);
    expect(r.dropped).toBe(1);
  });
});

describe("tagsKey", () => { it("is order independent", () => expect(tagsKey({ a: "1", b: "2" })).toBe(tagsKey({ b: "2", a: "1" }))); });

describe("parseMetricQuery", () => {
  const q = (s: string) => parseMetricQuery(new URLSearchParams(s), NOW);
  it("defaults to 1h avg and derives a step within the bucket cap", () => {
    const r = q("name=cpu.load");
    expect("query" in r && r.query.agg).toBe("avg");
    expect("query" in r && r.query.stepSec).toBe(4);
  });
  it("validates inputs", () => {
    expect("error" in q("name=bad name")).toBe(true);
    expect("error" in q("name=a&agg=median")).toBe(true);
    expect("error" in q("name=a&range=3y")).toBe(true);
    expect("error" in q("name=a&range=7d&step=1")).toBe(true);
    expect("error" in q("name=a&from=2026-01-02T00:00:00Z&to=2026-01-01T00:00:00Z")).toBe(true);
    expect("query" in q("name=a&agg=p95&tags=host:web1,env:prod&step=60")).toBe(true);
  });
  it("parses tag filters", () => {
    expect(parseTagFilter("a:1,b=2")).toEqual({ tags: { a: "1", b: "2" } });
    expect("error" in parseTagFilter("1bad:x")).toBe(true);
  });
});

describe("prometheus", () => {
  it("escapes label values", () => expect(promEscape('a"b\\c\n')).toBe('a\\"b\\\\c\\n'));
  it("renders fleet and custom metrics", () => {
    const out = renderPrometheus(
      { servers: [{ id: "1", name: "web", environment: "prod", up: true, heartbeatAgeSec: 5 }], openIncidents: [{ severity: "critical", count: 2 }] },
      [{ name: "queue.depth", tags: { host: "a" }, value: 7, atMs: 1000, source: "ingest" }],
    );
    expect(out).toContain('sutra_server_up{server="web",server_id="1",environment="prod"} 1');
    expect(out).toContain('sutra_incidents_open{severity="critical"} 2');
    expect(out).toContain('sutra_custom_queue_depth{host="a",source="ingest"} 7 1000');
  });
});

describe("statsd", () => {
  it("parses lines with rate and tags", () => {
    expect(parseStatsdLine("hits:2|c|@0.5|#env:prod,k")).toEqual({ name: "hits", value: 4, type: "c", tags: { env: "prod", k: "true" } });
    expect(parseStatsdLine("garbage")).toBeNull();
    expect(parseStatsdLine("x:NaN|g")).toBeNull();
  });
  it("aggregates gauges (last), counters (sum), timers (mean) and resets on drain", () => {
    const a = new StatsdAggregator();
    a.ingest("g:1|g\ng:5|g\nc:1|c\nc:2|c\nt:10|ms\nt:20|ms\nbad line");
    const m = Object.fromEntries(a.drain(1).map((x) => [x.name, x.value]));
    expect(m).toEqual({ g: 5, c: 3, t: 15 });
    expect(a.dropped).toBe(1);
    expect(a.drain()).toEqual([]);
  });
});

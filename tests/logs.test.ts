import { describe, expect, it } from "vitest";
import {
  buildLogCountSql, buildLogWhere, decodeCursor, encodeCursor, evaluateLogRule, histogramBucketSeconds, normalizeLevel,
  parseIngestBatch, parseLogQuery, redactMessage,
} from "../src/lib/logs";
import { expiredLogPartitions } from "../apps/worker/src/logs-maintenance";

const NOW = Date.parse("2026-12-10T12:00:00Z");

describe("redactMessage", () => {
  it("masks bearer tokens, passwords, keys and URL credentials", () => {
    expect(redactMessage("Authorization: Bearer abcdef123456789")).not.toContain("abcdef123456789");
    expect(redactMessage("login password=hunter2 ok")).toBe("login password=[REDACTED] ok");
    expect(redactMessage('{"api_key":"sk_live_abc","user":"bob"}')).toBe('{"api_key":[REDACTED],"user":"bob"}'.replace("[REDACTED]", "[REDACTED]"));
    expect(redactMessage("connect postgres://app:s3cret@db:5432/x")).toBe("connect postgres://app:[REDACTED]@db:5432/x");
    expect(redactMessage("key AKIAABCDEFGHIJKLMNOP end")).toContain("[REDACTED AWS KEY]");
    expect(redactMessage("-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----")).toBe("[REDACTED PRIVATE KEY]");
  });
  it("leaves ordinary text alone", () => { expect(redactMessage("GET /health 200 12ms")).toBe("GET /health 200 12ms"); });
});

describe("normalizeLevel", () => {
  it("maps aliases and syslog numbers, defaulting to info", () => {
    expect(normalizeLevel("WARNING")).toBe("warn");
    expect(normalizeLevel("critical")).toBe("fatal");
    expect(normalizeLevel(3)).toBe("error");
    expect(normalizeLevel("weird")).toBe("info");
    expect(normalizeLevel(undefined)).toBe("info");
  });
});

describe("parseIngestBatch", () => {
  const opts = { defaultHost: "web-1", now: NOW };
  it("accepts lines, applies defaults, redacts and drops bad lines", () => {
    const r = parseIngestBatch({ service: "api", lines: [
      { message: "token=abc123 failed", level: "ERR", timestamp: "2026-12-10T11:59:00Z", tags: { env: "prod", n: 3, bad: { a: 1 } } },
      { message: "   " }, "plain line", 42,
    ] }, opts);
    if ("fatal" in r) throw new Error(r.fatal);
    expect(r.entries).toHaveLength(2);
    expect(r.rejected).toBe(2);
    expect(r.entries[0]).toMatchObject({ level: "error", service: "api", host: "web-1", message: "token=[REDACTED] failed", tags: { env: "prod", n: "3" } });
    expect(r.entries[1].message).toBe("plain line");
  });
  it("rejects stale lines, clamps future timestamps, and enforces batch shape", () => {
    const r = parseIngestBatch([{ message: "old", timestamp: NOW - 4 * 86400_000 }, { message: "future", timestamp: NOW + 3600_000 }], opts);
    if ("fatal" in r) throw new Error(r.fatal);
    expect(r.entries).toHaveLength(1);
    expect(r.entries[0].ts).toBe(new Date(NOW).toISOString());
    expect("fatal" in parseIngestBatch({}, opts)).toBe(true);
    expect("fatal" in parseIngestBatch([], opts)).toBe(true);
    expect("fatal" in parseIngestBatch(Array.from({ length: 1001 }, () => "x"), opts)).toBe(true);
  });
  it("truncates oversized messages", () => {
    const r = parseIngestBatch([{ message: "a".repeat(20000) }], opts);
    if ("fatal" in r) throw new Error(r.fatal);
    expect(r.entries[0].message.length).toBe(8192);
  });
});

describe("search query", () => {
  it("defaults to the last hour and validates inputs", () => {
    const ok = parseLogQuery(new URLSearchParams("level=error,warn&q=timeout"), NOW);
    expect(ok.ok && ok.value.levels).toEqual(["error", "warn"]);
    expect(ok.ok && ok.value.limit).toBe(100);
    expect(parseLogQuery(new URLSearchParams("level=loud"), NOW).ok).toBe(false);
    expect(parseLogQuery(new URLSearchParams("limit=9999"), NOW).ok).toBe(false);
    expect(parseLogQuery(new URLSearchParams("cursor=garbage"), NOW).ok).toBe(false);
    expect(parseLogQuery(new URLSearchParams("from=2026-01-01T00:00:00Z&to=2026-12-01T00:00:00Z"), NOW).ok).toBe(false);
    expect(parseLogQuery(new URLSearchParams("from=2026-12-10T12:00:00Z&to=2026-12-10T11:00:00Z"), NOW).ok).toBe(false);
  });
  it("builds a parameterised WHERE with the full-text expression of the index", () => {
    const { where, values } = buildLogWhere({ from: "a", to: "b", levels: ["error"], service: "api", host: null, q: "boom" });
    expect(where).toContain("to_tsvector('simple', message) @@ websearch_to_tsquery('simple', $5)");
    expect(values).toEqual(["a", "b", ["error"], "api", "boom"]);
    expect(where).not.toContain("boom");
  });
  it("round-trips cursors", () => {
    const c = encodeCursor("2026-12-10T11:00:00.123456Z", "42");
    expect(decodeCursor(c)).toEqual({ ts: "2026-12-10T11:00:00.123456Z", id: "42" });
    expect(decodeCursor("!!")).toBeNull();
  });
  it("picks sensible histogram buckets", () => {
    expect(histogramBucketSeconds("2026-12-10T11:00:00Z", "2026-12-10T12:00:00Z")).toBe(60);
    expect(histogramBucketSeconds("2026-12-03T12:00:00Z", "2026-12-10T12:00:00Z")).toBe(10800);
  });
});

describe("log-based alert hook", () => {
  it("evaluates thresholds", () => {
    expect(evaluateLogRule({ comparator: "gt", threshold: 5 }, 5)).toBe(false);
    expect(evaluateLogRule({ comparator: "gte", threshold: 5 }, 5)).toBe(true);
    expect(evaluateLogRule({ comparator: "gt", threshold: 5 }, 6)).toBe(true);
  });
  it("counts in the trailing window", () => {
    const { sql, values } = buildLogCountSql({ search: { levels: ["error"], service: null, host: null, q: null }, windowMinutes: 5 }, NOW);
    expect(sql).toContain("count(*)");
    expect(values[0]).toBe("2026-12-10T11:55:00.000Z");
    expect(values[1]).toBe("2026-12-10T12:00:00.000Z");
  });
});

describe("log retention", () => {
  it("expires only whole partitions before the cutoff", () => {
    const names = ["log_entries_p20261201", "log_entries_p20261209", "log_entries_p20261210", "log_entries_default", "other_p20200101"];
    expect(expiredLogPartitions(names, 7, NOW)).toEqual(["log_entries_p20261201"]);
  });
});

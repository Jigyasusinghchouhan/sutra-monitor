import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { legacyGet, sharedJson } from "../src/lib/api-client";

describe("shared GET requests", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-01-01T00:00:00Z")); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  const stub = (status = 200, body: unknown = { ok: true }) => { const f = vi.fn(async () => new Response(JSON.stringify(body), { status })); vi.stubGlobal("fetch", f); return f; };

  it("components asking for the same endpoint at the same time cost one network call", async () => {
    const f = stub();
    const [a, b, c] = await Promise.all([sharedJson("/a-1"), sharedJson("/a-1"), legacyGet("/a-1")]);
    expect(f).toHaveBeenCalledTimes(1);
    expect(a.data).toEqual({ ok: true }); expect(b.data).toEqual({ ok: true }); expect(c).toEqual({ ok: true });
  });
  it("a longer ttl is honoured, and after it the endpoint is fetched again", async () => {
    const f = stub();
    await sharedJson("/b-1", 10_000);
    vi.advanceTimersByTime(5_000); await sharedJson("/b-1", 10_000);
    expect(f).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(6_000); await sharedJson("/b-1", 10_000);
    expect(f).toHaveBeenCalledTimes(2);
  });
  it("an HTTP error does not throw from sharedJson but legacyGet reports it", async () => {
    stub(503, { ready: false });
    expect((await sharedJson("/c-1")).status).toBe(503);
    vi.advanceTimersByTime(5_000);
    stub(500, { error: "boom" });
    await expect(legacyGet("/c-2")).rejects.toThrow("boom");
  });
});

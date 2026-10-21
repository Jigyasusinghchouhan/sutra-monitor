import { describe, expect, it } from "vitest";
import { clientIp, rateLimit } from "../src/lib/rate-limit";

describe("rateLimit", () => {
  it("allows up to the limit then blocks with retry-after", () => {
    const key = `t:${Math.random()}`;
    for (let i = 0; i < 3; i++) expect(rateLimit(key, 3, 60_000).ok).toBe(true);
    const blocked = rateLimit(key, 3, 60_000);
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);
  });
  it("keys are independent", () => {
    expect(rateLimit(`a:${Math.random()}`, 1, 1000).ok).toBe(true);
    expect(rateLimit(`b:${Math.random()}`, 1, 1000).ok).toBe(true);
  });
});

describe("clientIp", () => {
  it("prefers x-real-ip, else last x-forwarded-for hop (the one nginx appended)", () => {
    expect(clientIp(new Request("http://x", { headers: { "x-real-ip": "1.2.3.4" } }))).toBe("1.2.3.4");
    expect(clientIp(new Request("http://x", { headers: { "x-forwarded-for": "6.6.6.6, 5.5.5.5" } }))).toBe("5.5.5.5");
    expect(clientIp(new Request("http://x"))).toBe("unknown");
  });
});

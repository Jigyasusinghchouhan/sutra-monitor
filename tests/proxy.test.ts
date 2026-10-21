import { describe, expect, it, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "../src/proxy";

beforeEach(() => { process.env.NEXT_PUBLIC_APP_URL = "https://app.example.com"; });
const req = (method: string, path: string, headers: Record<string, string> = {}) =>
  new NextRequest(`https://app.example.com${path}`, { method, headers: { host: "app.example.com", ...headers } });
const blocked = (r: Response) => r.status === 403;

describe("CSRF origin check", () => {
  it("lets safe methods through", () => { expect(blocked(proxy(req("GET", "/api/servers", { cookie: "monitor_session=x" })))).toBe(false); });
  it("allows same-origin browser requests", () => {
    expect(blocked(proxy(req("POST", "/api/checks", { origin: "https://app.example.com", cookie: "monitor_session=x" })))).toBe(false);
    expect(blocked(proxy(req("DELETE", "/api/checks/1", { "sec-fetch-site": "same-origin", cookie: "monitor_session=x" })))).toBe(false);
  });
  it("blocks cross-site and foreign-origin state changes", () => {
    expect(blocked(proxy(req("POST", "/api/checks", { origin: "https://evil.example", cookie: "monitor_session=x" })))).toBe(true);
    expect(blocked(proxy(req("POST", "/api/checks", { "sec-fetch-site": "cross-site", cookie: "monitor_session=x" })))).toBe(true);
    expect(blocked(proxy(req("POST", "/api/auth/login", { origin: "null" })))).toBe(true);
    expect(blocked(proxy(req("PATCH", "/api/incidents/1", { origin: "https://app.example.com.evil.example" })))).toBe(true);
  });
  it("refuses cookie-bearing requests that carry no origin information", () => {
    expect(blocked(proxy(req("POST", "/api/checks", { cookie: "monitor_session=x" })))).toBe(true);
  });
  it("leaves cookie-less header-less calls to the route's own 401", () => {
    expect(blocked(proxy(req("POST", "/api/checks")))).toBe(false);
  });
  it("exempts the bearer-token agent API", () => {
    expect(blocked(proxy(req("POST", "/api/agent/heartbeat", { authorization: "Bearer x" })))).toBe(false);
  });
});

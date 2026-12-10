import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));

import { authorize, roleHas, type Permission } from "../src/lib/authz";

const API_ROOT = join(__dirname, "..", "src", "app", "api");
function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? routeFiles(full) : name === "route.ts" ? [full] : [];
  });
}
const routes = routeFiles(API_ROOT).map((file) => ({ file, rel: relative(API_ROOT, file).replaceAll("\\", "/"), src: readFileSync(file, "utf8") }));

// Routes that are intentionally NOT session-authorized, with the reason each is safe.
const PUBLIC: Record<string, string> = {
  "health/route.ts": "liveness only, no data",
  "ready/route.ts": "pass/fail per dependency, no detail",
  "status/route.ts": "public status page: rate-limited, cached, public checks only",
  "status/[slug]/route.ts": "public per-page status JSON: rate-limited, cached, published pages only, admin-chosen display names only",
  "auth/login/route.ts": "credential exchange, throttled",
  "auth/logout/route.ts": "only deletes the caller's own session",
  "auth/mfa/route.ts": "login step 2: needs the short-lived mfa_pending cookie + a valid TOTP/recovery code; throttled and attempt-limited",
  "auth/bootstrap/route.ts": "closed unless MONITOR_BOOTSTRAP_TOKEN; first-admin only",
  "kiosk/enter/route.ts": "exchanges a revocable kiosk key for a READ-ONLY viewer session; rate-limited, wrong key = 401",
  "contact/route.ts": "public contact form: per-IP rate-limited, honeypot, server-side validation, sends only when SMTP is configured, no data read",
  "heartbeat/[token]/route.ts": "cron check-in: the unguessable per-check token is the credential (SHA-256 stored); per-IP rate-limited, unknown token = 404, only bumps last_ping_at",
  "metrics/ingest/route.ts": "token-authenticated metric push: bearer token (SHA-256 stored, scope ingest), per-IP and per-token rate-limited, strict validation, size and series caps",
  "metrics/prometheus/route.ts": "Prometheus scrape: bearer token (scope scrape), per-IP rate-limited, read-only",
  "auth/sso/start/route.ts": "OIDC step 1: only redirects to the configured IdP after storing hashed state/nonce/PKCE; per-IP rate-limited; 404 when SSO is off",
  "auth/sso/callback/route.ts": "OIDC step 2: needs the single-use state bound to the initiating browser cookie, a code the IdP issued for our PKCE verifier, and a fully validated ID token (signature, iss, aud, exp, nonce); audited",
  "auth/sso/status/route.ts": "login-page hint: whether SSO is on and its display name; no secrets, rate-limited",
  "openapi.json/route.ts": "public API description (OpenAPI 3.1) generated from the checked-in route registry; contains no data",
  "kiosk/renew/route.ts": "renews a read-only session from the httpOnly kiosk cookie; rate-limited, revoked key falls back to /login",
  "on-call/[id]/ical/route.ts": "calendar feed: the unguessable per-schedule token (SHA-256 stored, constant-time compare) is the credential; per-IP rate-limited, wrong token or schedule = 404, read-only",
};
PUBLIC["dashboards/shared/[token]/route.ts"] = "read-only dashboard via its HMAC-signed link (nonce on the row; revoke = rotate): per-IP rate-limited, bad/revoked token = 404, only widgets stored in the dashboard are evaluated";
PUBLIC["logs/ingest/route.ts"] = "log shipping: authenticated by the agent bearer credential (resolveAgentServerId, revocable with its server); per-server rate-limited, size-bounded, redacted at ingest";
PUBLIC["k8s/ingest/route.ts"] = "Kubernetes collector snapshot: bearer cluster token (SHA-256 stored, revocable), per-cluster rate-limited, size-bounded, strictly validated and capped";
PUBLIC["inbound/alerts/[token]/route.ts"] = "inbound alert webhook (Alertmanager/Grafana/generic/AWS SNS): the unguessable per-source token in the URL is the credential (SHA-256 stored), per-IP rate-limited, body-size capped, unknown/disabled token = 404; SNS messages also need a valid AWS signature (certificate host-pinned, SSRF-guarded fetch)";
const isAgentRoute = (rel: string) => rel.startsWith("agent/") || rel.startsWith("probe/"); // probe/* = remote probe locations, same bearer model

describe("every API route is protected", () => {
  it("found the routes", () => { expect(routes.length).toBeGreaterThan(40); });

  for (const route of routes) {
    if (PUBLIC[route.rel]) continue;
    if (isAgentRoute(route.rel)) {
      it(`${route.rel} (agent API) authenticates a bearer credential or an enrollment token`, () => {
        expect(/Bearer|credential|token/i.test(route.src)).toBe(true);
        expect(route.src).not.toMatch(/authorize\(/); // machine API must never accept a browser session by accident
      });
      continue;
    }
    it(`${route.rel} authorizes every exported handler`, () => {
      const handlers = [...route.src.matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1]);
      expect(handlers.length).toBeGreaterThan(0);
      const authCalls = [...route.src.matchAll(/authorize\(\s*"([a-z:]+)"/g)].length + [...route.src.matchAll(/requireAdmin\(\)/g)].length;
      expect(authCalls).toBeGreaterThanOrEqual(handlers.length);
    });

    it(`${route.rel}: state-changing handlers require a write permission, not read-only access`, () => {
      const blocks = route.src.split(/export async function /).slice(1);
      for (const block of blocks) {
        const method = block.slice(0, block.indexOf("("));
        if (method === "GET") continue;
        const perm = block.match(/authorize\(\s*"([a-z:]+)"/)?.[1];
        if (!perm) continue; // delegated helper (e.g. requireAdmin -> users:manage), covered above
        if (route.rel === "auth/change-password/route.ts") { expect(perm).toBe("session"); continue; }
        if (route.rel.startsWith("saved-views/")) { expect(perm).toBe("session"); continue; } // F10: personal views, scoped to the caller's admin id
        if (route.rel.startsWith("dashboards/")) { expect(perm).toBe("session"); continue; } // personal dashboards: owner-scoped writes (404 for anyone else)
        if (route.rel === "me/mfa/route.ts") { expect(perm).toBe("session"); continue; } // own MFA enrollment only (keyed by session id)
        if (route.rel.startsWith("me/tokens/") || route.rel === "me/tokens/route.ts") { expect(perm).toBe("session"); continue; } // personal API tokens: the caller's OWN tokens only (keyed by session id); tokens themselves can never use "session"
        if (route.rel === "me/push/route.ts" || route.rel === "me/push/test/route.ts") { expect(perm).toBe("session"); continue; } // own web-push devices only (keyed by session id); the test sends to the caller's devices only
        if (route.rel === "me/alert-preferences/route.ts") { expect(perm).toBe("session"); continue; } // F14: the caller's OWN preferences only (keyed by session id)
        if (route.rel === "aws/route.ts") continue; // POST only carries the region list for a read-only query (regions are validated)
        expect(["monitoring:read", "session"]).not.toContain(perm);
      }
    });
  }

  it("no route reads the role directly (all decisions go through authorize)", () => {
    for (const route of routes) expect(route.src, route.rel).not.toMatch(/\badmin\.role\s*(===|!==)/);
  });
});

describe("authorize()", () => {
  beforeEach(() => getCurrentAdmin.mockReset());
  const WRITE: Permission[] = ["audit:read", "logs:read", "servers:write", "checks:write", "incidents:manage", "maintenance:write", "commands:execute", "settings:manage", "users:manage"];

  it("401 when not signed in", async () => {
    getCurrentAdmin.mockResolvedValue(null);
    const r = await authorize("monitoring:read");
    expect("error" in r && r.error.status).toBe(401);
  });
  it("viewer: read-only — allowed monitoring:read/session, denied everything else", async () => {
    getCurrentAdmin.mockResolvedValue({ id: "1", email: "v@x", role: "viewer", mustChangePassword: false });
    expect("admin" in (await authorize("monitoring:read"))).toBe(true);
    expect("admin" in (await authorize("session"))).toBe(true);
    for (const p of WRITE) { const r = await authorize(p); expect("error" in r && r.error.status, p).toBe(403); }
  });
  it("admin: allowed everything", async () => {
    getCurrentAdmin.mockResolvedValue({ id: "1", email: "a@x", role: "admin", mustChangePassword: false });
    for (const p of [...WRITE, "monitoring:read", "session"] as Permission[]) expect("admin" in (await authorize(p)), p).toBe(true);
  });
  it("unknown role is denied by default", () => { expect(roleHas("superuser", "monitoring:read")).toBe(false); expect(roleHas("", "session")).toBe(false); });
  it("a pending password change blocks everything except the change flow", async () => {
    getCurrentAdmin.mockResolvedValue({ id: "1", email: "a@x", role: "admin", mustChangePassword: true });
    const blocked = await authorize("monitoring:read");
    expect("error" in blocked && blocked.error.status).toBe(403);
    expect("admin" in (await authorize("session", { allowMustChange: true }))).toBe(true);
  });
});

describe("route handlers enforce the matrix end to end", () => {
  beforeEach(() => getCurrentAdmin.mockReset());
  const viewer = { id: "v", email: "v@x", role: "viewer", mustChangePassword: false };
  const post = (path: string, body: unknown = {}) => new NextRequest(`http://x${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const params = (id = "00000000-0000-0000-0000-000000000000") => ({ params: Promise.resolve({ id }) });

  it("a viewer cannot create checks, restart services, change settings, manage users, view logs or the audit log", async () => {
    getCurrentAdmin.mockResolvedValue(viewer);
    const checks = await import("../src/app/api/checks/route");
    expect((await checks.POST(post("/api/checks", { name: "x", checkType: "website", config: { url: "https://example.com" } }))).status).toBe(403);
    const commands = await import("../src/app/api/servers/[id]/commands/route");
    expect((await commands.POST(post("/x", { commandType: "restart_service", target: "nginx.service" }), params())).status).toBe(403);
    const settings = await import("../src/app/api/notifications/settings/route");
    expect((await settings.GET()).status).toBe(403);
    const audit = await import("../src/app/api/audit-log/route");
    expect((await audit.GET(new NextRequest("http://x/api/audit-log"))).status).toBe(403);
    const admins = await import("../src/app/api/admins/route");
    expect((await admins.GET()).status).toBe(403);
    const retry = await import("../src/app/api/notifications/[id]/retry/route");
    expect((await retry.POST(post("/x"), params())).status).toBe(403);
    const escalate = await import("../src/app/api/incidents/[id]/escalate/route");
    expect((await escalate.POST(post("/x"), params())).status).toBe(403);
    const snooze = await import("../src/app/api/checks/[id]/snooze/route");
    expect((await snooze.POST(post("/x", { minutes: 15 }), params())).status).toBe(403);
    expect((await snooze.DELETE(new NextRequest("http://x/x", { method: "DELETE" }), params())).status).toBe(403);
    const subscribers = await import("../src/app/api/alert-subscriptions/route"); // F14 admin view
    expect((await subscribers.GET()).status).toBe(403);
    const alertRules = await import("../src/app/api/alert-rules/route");
    expect((await alertRules.POST(post("/api/alert-rules", {}))).status).toBe(403);
    const alertRule = await import("../src/app/api/alert-rules/[id]/route");
    expect((await alertRule.DELETE(new NextRequest("http://x/x", { method: "DELETE" }), params())).status).toBe(403);
    const alertPreview = await import("../src/app/api/alert-rules/preview/route");
    expect((await alertPreview.POST(post("/x", {}))).status).toBe(403);
    const tickets = await import("../src/app/api/ticket-integrations/route"); // integrations hold vendor credentials: settings:manage only
    expect((await tickets.GET()).status).toBe(403);
    expect((await tickets.POST(post("/api/ticket-integrations", {}))).status).toBe(403);
    const ticket = await import("../src/app/api/ticket-integrations/[id]/route");
    expect((await ticket.DELETE(new NextRequest("http://x/x", { method: "DELETE" }), params())).status).toBe(403);
    const ticketTest = await import("../src/app/api/ticket-integrations/[id]/test/route");
    expect((await ticketTest.POST(post("/x"), params())).status).toBe(403);
    const sources = await import("../src/app/api/alert-sources/route");
    expect((await sources.GET()).status).toBe(403);
    expect((await sources.POST(post("/api/alert-sources", {}))).status).toBe(403);
    const source = await import("../src/app/api/alert-sources/[id]/route");
    expect((await source.PATCH(post("/x", { rotateToken: true }), params())).status).toBe(403);
    const logSearch = await import("../src/app/api/logs/search/route"); // log management: raw log text is sensitive
    expect((await logSearch.GET(new NextRequest("http://x/api/logs/search"))).status).toBe(403);
    const logHistogram = await import("../src/app/api/logs/histogram/route");
    expect((await logHistogram.GET(new NextRequest("http://x/api/logs/histogram"))).status).toBe(403);
    const reportSchedules = await import("../src/app/api/reports/schedules/route"); // SLA reports: schedules + share links are admin-only
    expect((await reportSchedules.GET()).status).toBe(403);
    expect((await reportSchedules.POST(post("/x", {}))).status).toBe(403);
    const reportSchedule = await import("../src/app/api/reports/schedules/[id]/route");
    expect((await reportSchedule.DELETE(new NextRequest("http://x/x", { method: "DELETE" }), params())).status).toBe(403);
    const reportSend = await import("../src/app/api/reports/schedules/[id]/send/route");
    expect((await reportSend.POST(post("/x"), params())).status).toBe(403);
    const reportShare = await import("../src/app/api/reports/share/route");
    expect((await reportShare.POST(post("/x", {}))).status).toBe(403);
  });
  it("unauthenticated callers get 401 from the same handlers", async () => {
    getCurrentAdmin.mockResolvedValue(null);
    const checks = await import("../src/app/api/checks/route");
    expect((await checks.POST(post("/api/checks"))).status).toBe(401);
  });
});

describe("state changes are audited", () => {
  // Handlers that legitimately do not write an audit entry, with the reason.
  const NO_AUDIT = new Set([
    "auth/logout/route.ts:POST",          // only deletes the caller's own session
    "notifications/test/route.ts:POST",   // sends a test message; no state change
    "notifications/preview/route.ts:POST", // renders a sample alert; read-only, nothing sent or stored
    "alert-rules/preview/route.ts:POST", // replays a rule over stored metrics; read-only
    "aws/route.ts:POST",                  // read-only query carried in a POST body
  ]);
  for (const route of routes) {
    if (PUBLIC[route.rel] && route.rel !== "auth/login/route.ts" && route.rel !== "auth/mfa/route.ts" && route.rel !== "auth/bootstrap/route.ts") continue;
    if (isAgentRoute(route.rel)) continue;
    for (const block of route.src.split(/export async function /).slice(1)) {
      const method = block.slice(0, block.indexOf("("));
      if (method === "GET") continue;
      if (NO_AUDIT.has(`${route.rel}:${method}`)) continue;
      it(`${route.rel} ${method} writes an audit entry`, () => { expect(block).toMatch(/logAudit\(/); });
    }
  }
});

describe("PM2 command/log endpoints validate targets server-side", () => {
  beforeEach(() => getCurrentAdmin.mockReset());
  const admin = { id: "a", email: "a@x", role: "admin", mustChangePassword: false };
  const post = (body: unknown) => new NextRequest("http://x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const params = { params: Promise.resolve({ id: "00000000-0000-0000-0000-000000000000" }) };
  it("rejects malformed restart_pm2 and pm2_process log targets before touching the database", async () => {
    getCurrentAdmin.mockResolvedValue(admin);
    const commands = await import("../src/app/api/servers/[id]/commands/route");
    const logs = await import("../src/app/api/servers/[id]/logs/route");
    for (const target of ["api", "root:--all", "x:a;b", "ROOT:api", ":api"]) {
      expect((await commands.POST(post({ commandType: "restart_pm2", target }), params)).status, target).toBe(400);
      expect((await logs.POST(post({ targetType: "pm2_process", target }), params)).status, target).toBe(400);
    }
  });
});

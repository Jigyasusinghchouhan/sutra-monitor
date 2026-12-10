import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getCurrentAdmin, resolveApiToken } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn(), resolveApiToken: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
vi.mock("@/lib/api-tokens", () => ({ resolveApiToken, auditTokenRefusal: vi.fn(async () => undefined) }));

import { authorize, type Permission } from "../src/lib/authz";
import { generateToken, hashToken, parseBearerToken, scopeAllows, validateTokenInput } from "../src/lib/api-token-core";
import { API_OPERATIONS } from "../src/lib/api-registry";
import { buildOpenApi } from "../src/lib/openapi";

describe("token format", () => {
  it("generates parseable, hashed-at-rest tokens", () => {
    const t = generateToken();
    expect(parseBearerToken(`Bearer ${t.token}`)).toBe(t.token);
    expect(t.hash).toBe(hashToken(t.token));
    expect(t.hash).not.toContain(t.token);
    expect(t.token.startsWith(t.prefix)).toBe(true);
    expect(generateToken().token).not.toBe(t.token);
  });
  it("rejects malformed bearer values", () => {
    for (const h of [null, "", "Bearer abc", "Basic x", "Bearer sutra_pat_short", `Bearer ${generateToken().token}x`]) expect(parseBearerToken(h)).toBeNull();
  });
  it("validates creation input", () => {
    expect(validateTokenInput({ name: "ci", scope: "read", expiresInDays: 30 }).ok).toBe(true);
    expect(validateTokenInput({ name: "ci", scope: "read", expiresInDays: null }).ok).toBe(true);
    for (const b of [{ name: "", scope: "read" }, { name: "x", scope: "admin" }, { name: "x", scope: "read", expiresInDays: 0 }, { name: "x", scope: "read", expiresInDays: 9999 }, { name: "x", scope: "read", expiresInDays: 1.5 }, null]) {
      expect(validateTokenInput(b).ok).toBe(false);
    }
  });
});

describe("scopes", () => {
  it("read cannot write; neither scope reaches sensitive permissions", () => {
    expect(scopeAllows("read", "monitoring:read")).toBe(true);
    expect(scopeAllows("read", "checks:write")).toBe(false);
    expect(scopeAllows("write", "checks:write")).toBe(true);
    for (const p of ["session", "users:manage", "settings:manage", "commands:execute", "logs:read"] as Permission[]) {
      expect(scopeAllows("read", p), p).toBe(false); expect(scopeAllows("write", p), p).toBe(false);
    }
    expect(scopeAllows("bogus", "monitoring:read")).toBe(false);
  });
});

describe("authorize() with a personal token", () => {
  beforeEach(() => { getCurrentAdmin.mockReset(); resolveApiToken.mockReset(); });
  const owner = { id: "1", email: "a@x", role: "admin", mustChangePassword: false, mfaEnrollmentRequired: false };
  it("allows what the scope allows and denies the rest", async () => {
    resolveApiToken.mockResolvedValue({ admin: owner, tokenId: "t", scope: "read" });
    expect("admin" in (await authorize("monitoring:read"))).toBe(true);
    const w = await authorize("checks:write"); expect("error" in w && w.error.status).toBe(403);
    const s = await authorize("session"); expect("error" in s && s.error.status).toBe(403);
    expect(getCurrentAdmin).not.toHaveBeenCalled();
  });
  it("a viewer's write token still cannot exceed the viewer role", async () => {
    resolveApiToken.mockResolvedValue({ admin: { ...owner, role: "viewer" }, tokenId: "t", scope: "write" });
    const r = await authorize("checks:write"); expect("error" in r && r.error.status).toBe(403);
  });
  it("an invalid token is 401 and never falls back to the cookie session", async () => {
    resolveApiToken.mockResolvedValue("invalid");
    getCurrentAdmin.mockResolvedValue(owner);
    const r = await authorize("monitoring:read"); expect("error" in r && r.error.status).toBe(401);
    expect(getCurrentAdmin).not.toHaveBeenCalled();
  });
  it("without a token the cookie session is used", async () => {
    resolveApiToken.mockResolvedValue("none"); getCurrentAdmin.mockResolvedValue(owner);
    expect("admin" in (await authorize("session"))).toBe(true);
  });
  it("a pending password change blocks token use", async () => {
    resolveApiToken.mockResolvedValue({ admin: { ...owner, mustChangePassword: true }, tokenId: "t", scope: "read" });
    const r = await authorize("monitoring:read"); expect("error" in r && r.error.status).toBe(403);
  });
});

describe("token routes require a session, not a token", () => {
  it("the create handler is session-only", async () => {
    resolveApiToken.mockResolvedValue({ admin: owner2, tokenId: "t", scope: "write" });
    const mod = await import("../src/app/api/me/tokens/route");
    const res = await mod.POST(new NextRequest("http://x/api/me/tokens", { method: "POST", body: JSON.stringify({ name: "x", scope: "read" }), headers: { "content-type": "application/json" } }));
    expect(res.status).toBe(403); // a token cannot mint tokens
  });
});
const owner2 = { id: "1", email: "a@x", role: "admin", mustChangePassword: false, mfaEnrollmentRequired: false };

describe("API registry and OpenAPI", () => {
  const apiRoot = join(__dirname, "..", "src", "app", "api");
  it("every registered operation exists in a real route file with the same permission", () => {
    for (const o of API_OPERATIONS) {
      const file = join(apiRoot, ...o.path.slice(1).split("/").map((s) => s.replace(/^\{(\w+)\}$/, "[$1]")), "route.ts");
      expect(existsSync(file), `${o.method} ${o.path} -> ${file}`).toBe(true);
      const src = readFileSync(file, "utf8");
      const block = src.split(/export async function /).slice(1).find((b) => b.startsWith(`${o.method}(`));
      expect(block, `${o.method} ${o.path} handler`).toBeDefined();
      expect(block, `${o.method} ${o.path} permission`).toContain(`authorize("${o.permission}"`);
      expect(scopeAllows("write", o.permission), `${o.path} must be token-reachable`).toBe(true);
    }
  });
  it("has unique operations and produces a valid-looking OpenAPI 3.1 document", () => {
    const keys = API_OPERATIONS.map((o) => `${o.method} ${o.path}`);
    expect(new Set(keys).size).toBe(keys.length);
    const doc = buildOpenApi(API_OPERATIONS, { version: "1", serverUrl: "/api" }) as { openapi: string; paths: Record<string, Record<string, { security: unknown[]; parameters?: unknown[] }>> };
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths).length).toBeGreaterThan(20);
    expect(doc.paths["/servers/{id}"].get.parameters).toHaveLength(1);
    expect(doc.paths["/checks"].post.security).toEqual([{ bearerAuth: ["write"] }]);
    expect(doc.paths["/checks"].get.security).toEqual([{ bearerAuth: ["read", "write"] }]);
  });
});

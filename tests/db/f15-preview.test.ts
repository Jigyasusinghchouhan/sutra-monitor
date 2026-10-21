import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hasDb, makePool, reset } from "./helpers";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); });

const post = (path: string, body?: unknown) => new NextRequest(`http://x${path}`, {
  method: "POST",
  headers: body === undefined ? undefined : { "content-type": "application/json" },
  body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
});

describe.skipIf(!hasDb)("F15 POST /api/notifications/preview + per-channel test (real Postgres)", () => {
  const viewer = { id: "v", email: "v@x", role: "viewer", mustChangePassword: false };
  const admin = { id: "a", email: "a@x", role: "admin", mustChangePassword: false };
  beforeEach(async () => { await reset(pool); getCurrentAdmin.mockReset(); });

  describe("preview", () => {
    it("401 when signed out, 403 for a viewer — both in the { success, data, message } envelope", async () => {
      const { POST } = await import("../../src/app/api/notifications/preview/route");
      getCurrentAdmin.mockResolvedValue(null);
      const anon = await POST(post("/api/notifications/preview", { channel: "teams", eventType: "failure" }));
      expect(anon.status).toBe(401);
      expect(await anon.json()).toMatchObject({ success: false, data: null });
      getCurrentAdmin.mockResolvedValue(viewer);
      const res = await POST(post("/api/notifications/preview", { channel: "teams", eventType: "failure" }));
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ success: false, data: null, message: "Forbidden" });
    });

    it("validates channel and eventType", async () => {
      const { POST } = await import("../../src/app/api/notifications/preview/route");
      getCurrentAdmin.mockResolvedValue(admin);
      for (const body of [
        undefined, "not json", {}, { channel: "teams" }, { eventType: "failure" }, { channel: "sms", eventType: "failure" },
        { channel: "teams", eventType: "delivery_failure" }, { channel: "smtp", eventType: "failure" }, { channel: ["teams"], eventType: "failure" },
        { channel: "toString", eventType: "failure" },
      ]) {
        const res = await POST(post("/api/notifications/preview", body));
        expect(res.status, JSON.stringify(body)).toBe(400);
        const json = await res.json();
        expect(json.success).toBe(false);
        expect(json.message).toMatch(/channel|eventType/);
      }
    });

    it("returns the per-channel shape, marked as a sample, without touching the database", async () => {
      const { POST } = await import("../../src/app/api/notifications/preview/route");
      getCurrentAdmin.mockResolvedValue(admin);
      const before = await pool.query("SELECT (SELECT count(*) FROM notifications)::int AS n, (SELECT count(*) FROM audit_log)::int AS a");

      const teams = await (await POST(post("/api/notifications/preview", { channel: "teams", eventType: "failure" }))).json();
      expect(teams).toMatchObject({ success: true, message: null, data: { sample: true, channel: "teams", eventType: "failure", teamsCard: { type: "AdaptiveCard", version: "1.4" } } });
      expect(teams.data.html).toBeUndefined();
      expect(JSON.stringify(teams.data.teamsCard)).toContain("SAMPLE");

      const email = await (await POST(post("/api/notifications/preview", { channel: "email", eventType: "recovery" }))).json();
      expect(email.success).toBe(true);
      expect(email.data).toMatchObject({ sample: true, channel: "email", eventType: "recovery" });
      expect(email.data.subject).toMatch(/^\[RESOLVED\] .*nginx\.service/);   // the redesigned e-mail subject: [EVENT] headline
      expect(email.data.html).toContain("Recovered");
      expect(email.data.text.startsWith(email.data.subject)).toBe(true);
      expect(email.data.teamsCard).toBeUndefined();

      const pa = await (await POST(post("/api/notifications/preview", { channel: "power_automate", eventType: "reminder" }))).json();
      expect(pa.data).toMatchObject({ sample: true, channel: "power_automate", eventType: "reminder", json: { eventType: "reminder", status: "Still failing", serverName: "web-01 (SAMPLE)" } });

      // the escalation webhook only ever carries escalations, whatever was selected
      const esc = await (await POST(post("/api/notifications/preview", { channel: "escalation", eventType: "failure" }))).json();
      expect(esc.data).toMatchObject({ sample: true, channel: "escalation", eventType: "escalation", teamsCard: { type: "AdaptiveCard" } });
      expect(JSON.stringify(esc.data.teamsCard)).toContain("Escalated — unacknowledged");

      const after = await pool.query("SELECT (SELECT count(*) FROM notifications)::int AS n, (SELECT count(*) FROM audit_log)::int AS a");
      expect(after.rows[0]).toEqual(before.rows[0]);
    });
  });

  describe("test endpoint: optional channel", () => {
    // A settings row with NO destinations: nothing can be sent, and the env fallbacks are not used.
    beforeEach(async () => { await pool.query("INSERT INTO notification_settings (id) VALUES (true) ON CONFLICT (id) DO NOTHING"); });

    it("viewer 403", async () => {
      const { POST } = await import("../../src/app/api/notifications/test/route");
      getCurrentAdmin.mockResolvedValue(viewer);
      expect((await POST(post("/api/notifications/test", { channel: "teams" }))).status).toBe(403);
    });

    it("no body / no channel = the original three channels (backward compatible)", async () => {
      const { POST } = await import("../../src/app/api/notifications/test/route");
      getCurrentAdmin.mockResolvedValue(admin);
      for (const body of [undefined, {}, { channel: null }, { channel: "" }]) {
        const res = await POST(post("/api/notifications/test", body));
        expect(res.status).toBe(200);
        const { results } = await res.json();
        expect(results.map((r: { channel: string }) => r.channel)).toEqual(["teams", "smtp", "power_automate"]);
        expect(results.every((r: { ok: boolean; error?: string }) => !r.ok && r.error === "Not configured.")).toBe(true);
      }
    });

    it("one channel only; 'email' is an alias of smtp; escalation only when asked for", async () => {
      const { POST } = await import("../../src/app/api/notifications/test/route");
      getCurrentAdmin.mockResolvedValue(admin);
      for (const [channel, expected] of [["teams", "teams"], ["email", "smtp"], ["smtp", "smtp"], ["power_automate", "power_automate"], ["escalation", "escalation"]] as const) {
        const { results } = await (await POST(post("/api/notifications/test", { channel }))).json();
        expect(results).toEqual([{ channel: expected, ok: false, error: "Not configured." }]);
      }
    });

    it("rejects an unknown channel", async () => {
      const { POST } = await import("../../src/app/api/notifications/test/route");
      getCurrentAdmin.mockResolvedValue(admin);
      for (const channel of ["sms", "toString", 5, ["teams"]]) {
        expect((await POST(post("/api/notifications/test", { channel }))).status, String(channel)).toBe(400);
      }
    });
  });
});

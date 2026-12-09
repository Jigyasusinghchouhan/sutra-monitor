import { execFileSync } from "node:child_process";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hasDb, makePool, reset } from "./helpers";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); });

const seed = (url: string) => execFileSync(process.execPath, ["scripts/seed-demo-data.mjs"], { env: { ...process.env, DATABASE_URL: url, DATABASE_SSL: "disable" }, encoding: "utf8", stdio: "pipe" });

describe("scripts/seed-demo-data.mjs", () => {
  it("refuses a non-local database", () => {
    for (const url of ["postgres://u:p@db.internal.example.com:5432/x", "postgres://u:p@10.0.0.5/x", ""]) {
      let failed = false;
      try { seed(url); } catch (e) { failed = true; expect(String((e as { stderr?: string }).stderr)).toMatch(/Refusing to seed/); }
      expect(failed).toBe(true);
    }
  });

  describe.skipIf(!hasDb)("on a local database (real Postgres)", () => {
    beforeEach(async () => { await reset(pool); getCurrentAdmin.mockResolvedValue({ id: "a", email: "a@x", role: "admin", mustChangePassword: false }); });

    it("is idempotent and produces every UI state through the real API", async () => {
      if (!/127\.0\.0\.1|localhost/.test(process.env.TEST_DATABASE_URL!)) return; // the script's own safety rule
      seed(process.env.TEST_DATABASE_URL!); seed(process.env.TEST_DATABASE_URL!);
      expect((await pool.query("SELECT count(*)::int n FROM servers WHERE 'demo-seed' = ANY(tags)")).rows[0].n).toBe(5);
      const { GET } = await import("../../src/app/api/servers/route");
      const servers = (await (await GET()).json()).data.servers as Array<any>;
      const by = (n: string) => servers.find((s) => s.name === n);
      expect(by("demo-aws-web-01")).toMatchObject({ environment: "aws", agentStatus: "connected", healthStatus: "healthy" });
      expect(by("demo-aws-api-02")).toMatchObject({ agentStatus: "connected", healthStatus: "unhealthy" });
      expect(by("demo-aws-api-02").healthReasons).toEqual(expect.arrayContaining(["Redis service is stopped", "Docker container sutra-api is unhealthy"]));
      expect(by("demo-onprem-db-01")).toMatchObject({ environment: "on_prem", agentStatus: "stale", healthStatus: "unhealthy" });
      expect(by("demo-onprem-batch-01")).toMatchObject({ agentStatus: "offline", healthStatus: "unhealthy" });
      expect(by("demo-onprem-new-01")).toMatchObject({ agentStatus: "pending", healthStatus: "unknown" });
      const { GET: incidents } = await import("../../src/app/api/incidents/route");
      const list = (await (await incidents(new NextRequest("http://x/api/incidents"))).json()).data.incidents as Array<any>;
      expect(new Set(list.map((i) => i.status))).toEqual(new Set(["open", "resolved", "auto_resolved"]));
    });
  });
});

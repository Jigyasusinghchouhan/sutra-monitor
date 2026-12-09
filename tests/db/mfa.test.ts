import { afterAll, describe, expect, it } from "vitest";
import { hasDb, makePool } from "./helpers";
import { randomUUID } from "node:crypto";

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.MONITOR_ENCRYPTION_KEY ??= "00".repeat(32);
const pool = hasDb ? makePool() : (null as never);
const adminId = randomUUID();
afterAll(async () => { if (pool) { await pool.query("DELETE FROM admins WHERE id = $1", [adminId]); await pool.end(); } });

describe.skipIf(!hasDb)("TOTP MFA lifecycle (real Postgres)", () => {
  it("enroll -> activate -> pending login step: replay, wrong code and recovery code behave", async () => {
    await pool.query("INSERT INTO admins (id, email, password_hash, role) VALUES ($1, $2, 'x:y', 'admin')", [adminId, `mfa-${adminId}@test.local`]);
    const mfa = await import("../../src/lib/mfa");
    const { totpAt, currentStep } = await import("../../src/lib/totp");

    const secret = (await mfa.beginEnrollment(adminId))!;
    expect(await mfa.activateEnrollment(adminId, "000000")).toBeNull(); // wrong code
    const step = currentStep();
    const codes = await mfa.activateEnrollment(adminId, totpAt(secret, step));
    expect(codes).toHaveLength(10);
    expect(await mfa.hasMfa(adminId)).toBe(true);
    expect(await mfa.beginEnrollment(adminId)).toBeNull(); // already enrolled

    // the activation code's step is consumed: it cannot be replayed at login
    const p1 = await mfa.createPending(adminId);
    expect((await mfa.completePending(p1.token, totpAt(secret, step))).ok).toBe(false);
    expect((await mfa.completePending(p1.token, totpAt(secret, step + 1))).ok).toBe(true);
    expect((await mfa.completePending(p1.token, totpAt(secret, step + 1))).ok).toBe(false); // pending row consumed

    // recovery codes are single-use
    const p2 = await mfa.createPending(adminId);
    expect((await mfa.completePending(p2.token, codes![0])).ok).toBe(true);
    const p3 = await mfa.createPending(adminId);
    expect((await mfa.completePending(p3.token, codes![0])).ok).toBe(false);

    // lock after 5 wrong codes
    for (let i = 0; i < 5; i++) await mfa.completePending(p3.token, "111111");
    const locked = await mfa.completePending(p3.token, codes![1]);
    expect(locked.ok).toBe(false);

    await mfa.resetMfa(adminId);
    expect(await mfa.hasMfa(adminId)).toBe(false);
  });
});

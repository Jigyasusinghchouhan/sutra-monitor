import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { hasDb, makeCheck, makePool, reset } from "./helpers";

const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); });
const OLD = "c".repeat(64), NEW = "d".repeat(64);
const run = (args: string[], env: Record<string, string>) => promisify(execFile)(process.execPath, ["scripts/rotate-encryption-key.mjs", ...args], { env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL!, DATABASE_SSL: "disable", ...env } }).catch((e) => ({ stdout: e.stdout as string, stderr: e.stderr as string, failed: true }));

describe.skipIf(!hasDb)("encryption key rotation (real Postgres)", () => {
  it("dry run changes nothing; --apply re-encrypts everything so only the NEW key decrypts; a wrong OLD key aborts with no change", async () => {
    process.env.MONITOR_ENCRYPTION_KEY = OLD;
    const { encryptSecret, decryptSecret } = await import("../../src/lib/secrets");
    await reset(pool);
    await pool.query("INSERT INTO notification_settings (id, teams_webhook_ciphertext, smtp_password_ciphertext) VALUES (true, $1, $2) ON CONFLICT (id) DO UPDATE SET teams_webhook_ciphertext = $1, smtp_password_ciphertext = $2", [encryptSecret("https://hook"), encryptSecret("pw")]);
    const check = await makeCheck(pool);
    await pool.query("UPDATE checks SET config = $2 WHERE id = $1", [check.id, JSON.stringify({ url: "https://x", authPasswordCiphertext: encryptSecret("basic") })]);

    const before = (await pool.query("SELECT teams_webhook_ciphertext t FROM notification_settings")).rows[0].t;
    const dry = await run([], { OLD_KEY: OLD, NEW_KEY: NEW });
    expect((dry as { stdout: string }).stdout).toMatch(/dry run OK: 3/);
    expect((await pool.query("SELECT teams_webhook_ciphertext t FROM notification_settings")).rows[0].t).toBe(before);

    const wrong = await run(["--apply"], { OLD_KEY: "e".repeat(64), NEW_KEY: NEW });
    expect((wrong as { failed?: boolean }).failed).toBe(true);
    expect((await pool.query("SELECT teams_webhook_ciphertext t FROM notification_settings")).rows[0].t).toBe(before);

    await run(["--apply"], { OLD_KEY: OLD, NEW_KEY: NEW });
    const after = (await pool.query("SELECT teams_webhook_ciphertext t, smtp_password_ciphertext p FROM notification_settings")).rows[0];
    expect(() => decryptSecret(after.t)).toThrow();      // old key no longer works
    process.env.MONITOR_ENCRYPTION_KEY = NEW;
    expect(decryptSecret(after.t)).toBe("https://hook"); expect(decryptSecret(after.p)).toBe("pw");
    const cfg = (await pool.query("SELECT config FROM checks WHERE id = $1", [check.id])).rows[0].config;
    expect(decryptSecret(cfg.authPasswordCiphertext)).toBe("basic");
  });
});

import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, currentStep, otpauthUri, totpAt, verifyTotp } from "../src/lib/totp";

describe("TOTP (RFC 6238)", () => {
  // RFC 6238 appendix B SHA1 vectors; secret "12345678901234567890", 6-digit truncation of the 8-digit values.
  const secret = base32Encode(Buffer.from("12345678901234567890"));
  it("matches the RFC test vectors", () => {
    expect(totpAt(secret, Math.floor(59 / 30))).toBe("287082");
    expect(totpAt(secret, Math.floor(1111111109 / 30))).toBe("081804");
    expect(totpAt(secret, Math.floor(20000000000 / 30))).toBe("353130");
  });
  it("base32 round-trips", () => { const b = Buffer.from("hello world!"); expect(base32Decode(base32Encode(b)).equals(b)).toBe(true); });
  it("accepts ±1 step, rejects further drift and bad input", () => {
    const now = 1_700_000_000_000; const step = currentStep(now);
    expect(verifyTotp(secret, totpAt(secret, step), 0, now)).toBe(step);
    expect(verifyTotp(secret, totpAt(secret, step - 1), 0, now)).toBe(step - 1);
    expect(verifyTotp(secret, totpAt(secret, step + 1), 0, now)).toBe(step + 1);
    expect(verifyTotp(secret, totpAt(secret, step + 3), 0, now)).toBeNull();
    expect(verifyTotp(secret, "abcdef", 0, now)).toBeNull();
  });
  it("blocks replay of an already-used step", () => {
    const now = 1_700_000_000_000; const step = currentStep(now);
    expect(verifyTotp(secret, totpAt(secret, step), step, now)).toBeNull();
  });
  it("builds an otpauth URI", () => { expect(otpauthUri("ABC", "a@x.com")).toContain("secret=ABC"); });
});

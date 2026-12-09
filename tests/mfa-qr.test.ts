import { describe, expect, it } from "vitest";
import { otpauthUri } from "../src/lib/totp";
import { otpauthQrSvg } from "../src/lib/mfa-qr";

const SECRET = "JBSWY3DPEHPK3PXP";

describe("otpauth URI", () => {
  it("encodes issuer and account label", () => {
    const uri = otpauthUri(SECRET, "ad min+x@example.com", "Sutra Monitor");
    expect(uri).toBe(`otpauth://totp/Sutra%20Monitor:ad%20min%2Bx%40example.com?secret=${SECRET}&issuer=Sutra%20Monitor&algorithm=SHA1&digits=6&period=30`);
    const u = new URL(uri);
    expect(u.searchParams.get("secret")).toBe(SECRET);
    expect(u.searchParams.get("issuer")).toBe("Sutra Monitor");
  });
});

describe("otpauthQrSvg", () => {
  const uri = otpauthUri(SECRET, "admin@example.com");
  it("is deterministic and valid-looking SVG", async () => {
    const a = await otpauthQrSvg(uri);
    expect(await otpauthQrSvg(uri)).toBe(a);
    expect(a).toContain("<svg");
    expect(a).toContain("viewBox=");
    expect(a).toContain("</svg>");
    expect(a).toMatch(/<path[^>]*d="M/);
    expect(a).toContain("#000000");
    expect(a).toContain("#ffffff");
    expect(a).not.toMatch(/https?:\/\/(?!www\.w3\.org)/); // no external references
  });
  it("differs per input and rejects non-otpauth input", async () => {
    expect(await otpauthQrSvg(otpauthUri("GEZDGNBVGY3TQOJQ", "admin@example.com"))).not.toBe(await otpauthQrSvg(uri));
    await expect(otpauthQrSvg("https://example.com")).rejects.toThrow();
  });
});

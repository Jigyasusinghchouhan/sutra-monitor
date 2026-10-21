import { describe, expect, it } from "vitest";
import { allowedEmailDomain, emailDomainMessage, isAllowedEmail } from "../src/lib/email-domain";

describe("only @sutra.ai addresses are allowed", () => {
  it("accepts company addresses, in any case, with surrounding spaces", () => {
    for (const e of ["devops@sutra.ai", "Jigyasu.Chauhan@sutra.ai", " jugal@sutra.ai ", "a+tag@sutra.ai", "first_last-2@sutra.ai"]) expect(isAllowedEmail(e), e).toBe(true);
  });
  it("rejects every other domain, including look-alikes and subdomains", () => {
    for (const e of ["x@gmail.com", "x@sutra.com", "x@sutra.ai.evil.com", "x@evilsutra.ai", "x@sub.sutra.ai", "x@sutra.ai.", "x@sutra", "x@sutra.ai@evil.com", "x@evil.com@sutra.ai"]) expect(isAllowedEmail(e), e).toBe(false);
  });
  it("rejects malformed input", () => {
    for (const e of ["", "sutra.ai", "@sutra.ai", "a b@sutra.ai", "a@@sutra.ai", null, undefined, 5, {}, "x".repeat(260) + "@sutra.ai"]) expect(isAllowedEmail(e as unknown), String(e).slice(0, 20)).toBe(false);
  });
  it("the domain can be overridden for isolated test setups, and the message names it", () => {
    expect(allowedEmailDomain({})).toBe("sutra.ai");
    expect(allowedEmailDomain({ MONITOR_ALLOWED_EMAIL_DOMAIN: "@Example.com " })).toBe("example.com");
    expect(isAllowedEmail("a@example.com", { MONITOR_ALLOWED_EMAIL_DOMAIN: "example.com" })).toBe(true);
    expect(isAllowedEmail("a@sutra.ai", { MONITOR_ALLOWED_EMAIL_DOMAIN: "example.com" })).toBe(false);
    expect(emailDomainMessage({})).toBe("Only @sutra.ai email addresses can be used.");
  });
});

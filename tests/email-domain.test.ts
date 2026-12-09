import { describe, expect, it } from "vitest";
import { allowedEmailDomain, emailDomainMessage, isAllowedEmail } from "../src/lib/email-domain";

const restricted = { MONITOR_ALLOWED_EMAIL_DOMAIN: "example.com" };

describe("unrestricted by default (open-source installs)", () => {
  it("has no domain restriction unless configured", () => {
    expect(allowedEmailDomain({})).toBeNull();
    expect(allowedEmailDomain({ MONITOR_ALLOWED_EMAIL_DOMAIN: "  " })).toBeNull();
  });
  it("accepts any well-formed address", () => {
    for (const e of ["a@gmail.com", "Jane.Doe@Example.org", " ops@sub.example.co.uk ", "a+tag@example.io", "first_last-2@example.com"]) expect(isAllowedEmail(e, {}), e).toBe(true);
  });
  it("still rejects malformed input", () => {
    for (const e of ["", "example.com", "@example.com", "a b@example.com", "a@@example.com", "a@example", "a@example.com.", "a@-bad.com", null, undefined, 5, {}, "x".repeat(260) + "@example.com"]) expect(isAllowedEmail(e as unknown, {}), String(e).slice(0, 20)).toBe(false);
  });
  it("asks for a valid address", () => expect(emailDomainMessage({})).toBe("Enter a valid email address."));
});

describe("restricted to one domain when MONITOR_ALLOWED_EMAIL_DOMAIN is set", () => {
  it("normalises the configured value", () => expect(allowedEmailDomain({ MONITOR_ALLOWED_EMAIL_DOMAIN: "@Example.com " })).toBe("example.com"));
  it("accepts that domain in any case, with surrounding spaces", () => {
    for (const e of ["devops@example.com", "Jane.Doe@EXAMPLE.com", " ops@example.com ", "a+tag@example.com"]) expect(isAllowedEmail(e, restricted), e).toBe(true);
  });
  it("rejects every other domain, including look-alikes and subdomains", () => {
    for (const e of ["x@gmail.com", "x@example.org", "x@example.com.evil.com", "x@evilexample.com", "x@sub.example.com", "x@example.com.", "x@example", "x@example.com@evil.com", "x@evil.com@example.com"]) expect(isAllowedEmail(e, restricted), e).toBe(false);
  });
  it("names the domain in the message", () => expect(emailDomainMessage(restricted)).toBe("Only @example.com email addresses can be used."));
});

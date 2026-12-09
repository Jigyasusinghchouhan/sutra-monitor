import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SLUG_RE, overallOf, parsePageInput } from "../src/lib/status-pages";

const CHECK = "11111111-1111-4111-8111-111111111111";

describe("status page input validation", () => {
  it("accepts a valid page and normalizes the slug", () => {
    const r = parsePageInput({ slug: " Main-Site ", title: "Main", items: [{ checkId: CHECK, displayName: " Website " }] }, { requireSlug: true });
    expect("value" in r && r.value.slug).toBe("main-site");
    expect("value" in r && r.value.items).toEqual([{ checkId: CHECK, displayName: "Website" }]);
  });
  it("rejects bad slugs and reserved words", () => {
    for (const slug of ["", "-a", "a-", "A B", "a/b", "../x", "x".repeat(51), "api"]) {
      expect("error" in parsePageInput({ slug, title: "t", items: [] }, { requireSlug: true }), slug).toBe(true);
    }
    expect(SLUG_RE.test("ok-1")).toBe(true);
  });
  it("requires a public display name for every item (no leaking internal names by default)", () => {
    expect("error" in parsePageInput({ slug: "a", title: "t", items: [{ checkId: CHECK, displayName: "  " }] }, { requireSlug: true })).toBe(true);
    expect("error" in parsePageInput({ slug: "a", title: "t", items: [{ checkId: CHECK }] }, { requireSlug: true })).toBe(true);
  });
  it("rejects duplicate or malformed check ids", () => {
    const dup = { checkId: CHECK, displayName: "x" };
    expect("error" in parsePageInput({ slug: "a", title: "t", items: [dup, dup] }, { requireSlug: true })).toBe(true);
    expect("error" in parsePageInput({ slug: "a", title: "t", items: [{ checkId: "nope", displayName: "x" }] }, { requireSlug: true })).toBe(true);
  });
  it("partial updates only validate the fields supplied", () => {
    const r = parsePageInput({ published: true }, { requireSlug: false });
    expect("value" in r && r.value).toEqual({ published: true });
    expect("error" in parsePageInput({ published: "yes" }, { requireSlug: false })).toBe(true);
  });
});

describe("overall state", () => {
  it("down beats unknown beats operational; empty is its own state", () => {
    expect(overallOf([])).toBe("empty");
    expect(overallOf([{ status: "operational" }, { status: "unknown" }])).toBe("unknown");
    expect(overallOf([{ status: "unknown" }, { status: "down" }])).toBe("down");
    expect(overallOf([{ status: "operational" }])).toBe("operational");
  });
});

describe("public status page does not leak internals", () => {
  const src = readFileSync(join(__dirname, "..", "src", "lib", "status-pages.ts"), "utf8");
  const build = src.slice(src.indexOf("async function build"), src.indexOf("export async function getPublicStatusPage"));
  it("only reads published pages and public updates, never hostnames, check names, summaries or config", () => {
    expect(build).toMatch(/published = true/);
    expect(build).toMatch(/is_public = true/);
    for (const forbidden of ["hostname", "servers", "config", "summary", "c.name", "check_id AS", "root_cause"]) expect(build, forbidden).not.toContain(forbidden);
  });
});

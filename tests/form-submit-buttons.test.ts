import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// <Button> defaults to type="button" (src/components/ui/button.tsx). Inside a <form> every Button must say whether it
// submits, otherwise the form silently never submits — that is how the Sign in button went dead.
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : p.endsWith(".tsx") ? [p] : []; });

describe("forms", () => {
  it("every <Button> inside a <form> declares its type", () => {
    const offenders: string[] = [];
    for (const file of walk("src")) {
      const src = readFileSync(file, "utf8");
      for (const form of src.matchAll(/<form\b/g)) {
        const end = src.indexOf("</form>", form.index);
        if (end < 0) continue;
        for (const b of src.slice(form.index, end).matchAll(/<Button\b[^>]*>/gs)) {
          if (!/\btype=/.test(b[0])) offenders.push(`${file}:${src.slice(0, form.index).split("\n").length} ${b[0].replace(/\s+/g, " ").slice(0, 80)}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

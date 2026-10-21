import { describe, expect, it } from "vitest";
import {
  applyResolvedTheme, effectiveTheme, parseThemePreference, resolveTheme, routeTheme, THEME_INIT_SCRIPT, THEME_STORAGE_KEY,
  type ResolvedTheme,
} from "../src/lib/features/f12-theme";

describe("f12 resolveTheme(stored, systemPrefersDark)", () => {
  it("explicit light/dark win over the OS preference", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("light", false)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("dark", true)).toBe("dark");
  });
  it("system follows prefers-color-scheme", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });
  it("missing or invalid stored values behave as system", () => {
    for (const bad of [null, undefined, "", "DARK", "auto", "1", 1, {}, []]) {
      expect(resolveTheme(bad, true)).toBe("dark");
      expect(resolveTheme(bad, false)).toBe("light");
    }
  });
});

describe("f12 parseThemePreference", () => {
  it("keeps the three known values and maps everything else to system", () => {
    expect(parseThemePreference("system")).toBe("system");
    expect(parseThemePreference("light")).toBe("light");
    expect(parseThemePreference("dark")).toBe("dark");
    expect(parseThemePreference(null)).toBe("system");
    expect(parseThemePreference(" dark")).toBe("system");
  });
});

describe("f12 route policy", () => {
  it("TV is always light", () => {
    expect(routeTheme("/tv")).toBe("light");
    expect(routeTheme("/tv/")).toBe("light");
    expect(routeTheme("/tv/wall-1")).toBe("light");
    expect(effectiveTheme({ pathname: "/tv", stored: "dark", systemPrefersDark: true })).toBe("light");
  });
  it("light-only public pages stay light", () => {
    for (const p of ["/login", "/change-password", "/status", "/status/"]) expect(routeTheme(p)).toBe("light");
    expect(effectiveTheme({ pathname: "/login", stored: "dark", systemPrefersDark: true })).toBe("light");
  });
  it("other routes follow the preference (no prefix false-positives)", () => {
    for (const p of ["/", "/servers", "/tvx", "/tv-old", "/statuses", "/profile", "/loginx", null, undefined, ""]) expect(routeTheme(p)).toBeNull();
    expect(effectiveTheme({ pathname: "/servers", stored: "dark", systemPrefersDark: false })).toBe("dark");
  });
  it("forced theme beats route and preference", () => {
    expect(effectiveTheme({ forced: "dark", pathname: "/tv", stored: "light", systemPrefersDark: false })).toBe("dark");
  });
});

type FakeRoot = { classes: Set<string>; classList: { toggle(t: string, force?: boolean): boolean }; style: { colorScheme: string } };
function fakeRoot(initial: string[] = []): FakeRoot {
  const classes = new Set(initial);
  return {
    classes,
    classList: { toggle(t, force) { const on = force ?? !classes.has(t); if (on) classes.add(t); else classes.delete(t); return on; } },
    style: { colorScheme: "" },
  };
}

describe("f12 applyResolvedTheme", () => {
  it("sets/clears the .dark class and color-scheme", () => {
    const root = fakeRoot(["h-full"]);
    applyResolvedTheme(root, "dark");
    expect(root.classes.has("dark")).toBe(true);
    expect(root.classes.has("h-full")).toBe(true);
    expect(root.style.colorScheme).toBe("dark");
    applyResolvedTheme(root, "light");
    expect(root.classes.has("dark")).toBe(false);
    expect(root.style.colorScheme).toBe("light");
  });
});

describe("f12 inline no-flash script mirrors effectiveTheme", () => {
  function run(opts: { path: string; stored: string | null; prefersDark: boolean; storageThrows?: boolean; noMatchMedia?: boolean }) {
    const root = fakeRoot();
    const document = { documentElement: root };
    const location = { pathname: opts.path };
    const localStorage = {
      getItem(key: string) { if (opts.storageThrows) throw new Error("blocked"); return key === THEME_STORAGE_KEY ? opts.stored : null; },
    };
    const window = opts.noMatchMedia ? {} : { matchMedia: (q: string) => ({ matches: q.includes("dark") && opts.prefersDark }) };
    new Function("document", "location", "localStorage", "window", THEME_INIT_SCRIPT)(document, location, localStorage, window);
    return root;
  }
  const cases: Array<[string, string | null, boolean, ResolvedTheme]> = [
    ["/", "dark", false, "dark"],
    ["/", "light", true, "light"],
    ["/", "system", true, "dark"],
    ["/", null, false, "light"],
    ["/servers", "garbage", true, "dark"],
    ["/tv", "dark", true, "light"],
    ["/login", "dark", true, "light"],
  ];
  it.each(cases)("path %s stored %s prefersDark %s -> %s", (path, stored, prefersDark, expected) => {
    const root = run({ path, stored, prefersDark });
    expect(root.classes.has("dark")).toBe(expected === "dark");
    expect(root.style.colorScheme).toBe(expected);
    expect(effectiveTheme({ pathname: path, stored, systemPrefersDark: prefersDark })).toBe(expected);
  });
  it("falls back to the OS when storage is blocked, and to light without matchMedia", () => {
    expect(run({ path: "/", stored: "light", prefersDark: true, storageThrows: true }).style.colorScheme).toBe("dark");
    expect(run({ path: "/", stored: null, prefersDark: true, noMatchMedia: true }).style.colorScheme).toBe("light");
  });
});

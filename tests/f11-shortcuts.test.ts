import { describe, expect, it } from "vitest";
import {
  GO_TARGETS,
  INITIAL_MATCHER_STATE,
  SEQUENCE_TIMEOUT_MS,
  SHORTCUT_HELP,
  isTypingTarget,
  matchShortcut,
  type KeyInput,
  type MatcherState,
} from "../src/lib/features/f11-shortcuts";

/** Feed a sequence of [key, atMs] presses through the matcher; return every action produced. */
function run(presses: Array<[KeyInput | string, number]>) {
  let state: MatcherState = INITIAL_MATCHER_STATE;
  const actions: unknown[] = [];
  const consumed: boolean[] = [];
  for (const [press, at] of presses) {
    const input = typeof press === "string" ? { key: press } : press;
    const result = matchShortcut(state, input, at);
    state = result.state;
    consumed.push(result.consumed);
    if (result.action) actions.push(result.action);
  }
  return { actions, consumed, state };
}

describe("f11 key-sequence matcher", () => {
  it("maps every g-sequence to its route", () => {
    const expected: Record<string, string> = { d: "/", s: "/servers", a: "/agents", i: "/incidents", n: "/notifications", w: "/websites", c: "/configuration", t: "/tv" };
    expect(GO_TARGETS.map((t) => t.key).sort()).toEqual(Object.keys(expected).sort());
    for (const [key, href] of Object.entries(expected)) {
      expect(run([["g", 1000], [key, 1200]]).actions).toEqual([{ type: "navigate", href }]);
    }
  });

  it("marks the pending g as consumed and keeps it pending", () => {
    const r = run([["g", 1000]]);
    expect(r.actions).toEqual([]);
    expect(r.consumed).toEqual([true]);
    expect(r.state.pendingGAt).toBe(1000);
  });

  it("accepts the second key exactly at the timeout and rejects it after", () => {
    expect(run([["g", 0], ["d", SEQUENCE_TIMEOUT_MS]]).actions).toEqual([{ type: "navigate", href: "/" }]);
    expect(run([["g", 0], ["d", SEQUENCE_TIMEOUT_MS + 1]]).actions).toEqual([]);
  });

  it("an expired g lets the next key act on its own", () => {
    expect(run([["g", 0], ["r", SEQUENCE_TIMEOUT_MS + 50]]).actions).toEqual([{ type: "refresh" }]);
  });

  it("an unknown second key cancels the sequence without acting", () => {
    const r = run([["g", 0], ["r", 100], ["d", 200]]);
    expect(r.actions).toEqual([]);
    expect(r.state.pendingGAt).toBeNull();
  });

  it("g g restarts the sequence", () => {
    expect(run([["g", 0], ["g", 1000], ["s", 2400]]).actions).toEqual([{ type: "navigate", href: "/servers" }]);
  });

  it("single keys: / search, r refresh, ? help", () => {
    expect(run([["/", 0]]).actions).toEqual([{ type: "search" }]);
    expect(run([["r", 0]]).actions).toEqual([{ type: "refresh" }]);
    expect(run([[{ key: "?", shiftKey: true }, 0]]).actions).toEqual([{ type: "help" }]);
  });

  it("is case-insensitive for letters without Shift (Caps Lock)", () => {
    expect(run([["G", 0], ["I", 100]]).actions).toEqual([{ type: "navigate", href: "/incidents" }]);
    expect(run([["R", 0]]).actions).toEqual([{ type: "refresh" }]);
  });

  it("ignores Ctrl / Meta / Alt combos (keeps Ctrl/⌘K free) and resets a pending g", () => {
    expect(run([[{ key: "k", ctrlKey: true }, 0]]).actions).toEqual([]);
    expect(run([[{ key: "k", metaKey: true }, 0]]).consumed).toEqual([false]);
    expect(run([[{ key: "r", altKey: true }, 0]]).actions).toEqual([]);
    expect(run([["g", 0], [{ key: "d", ctrlKey: true }, 100], ["d", 200]]).actions).toEqual([]);
    expect(run([[{ key: "?", shiftKey: true, ctrlKey: true }, 0]]).actions).toEqual([]);
  });

  it("allows Shift only for ?", () => {
    expect(run([[{ key: "R", shiftKey: true }, 0]]).actions).toEqual([]);
    expect(run([["g", 0], [{ key: "D", shiftKey: true }, 100]]).actions).toEqual([]);
  });

  it("a bare modifier keydown does not break a pending sequence", () => {
    expect(run([["g", 0], [{ key: "Shift", shiftKey: true }, 100], ["w", 200]]).actions).toEqual([{ type: "navigate", href: "/websites" }]);
  });

  it("ignores auto-repeat", () => {
    expect(run([[{ key: "r", repeat: true }, 0]]).actions).toEqual([]);
  });

  it("ignores unrelated keys", () => {
    const r = run([["x", 0], ["Enter", 10], ["Escape", 20]]);
    expect(r.actions).toEqual([]);
    expect(r.consumed).toEqual([false, false, false]);
  });

  it("lists every go-target and action in the help rows", () => {
    expect(SHORTCUT_HELP.filter((s) => s.keys[0] === "g")).toHaveLength(GO_TARGETS.length);
    for (const key of ["/", "r", "?"]) expect(SHORTCUT_HELP.some((s) => s.keys.length === 1 && s.keys[0] === key)).toBe(true);
  });
});

function el(tagName: string, attrs: Record<string, string> = {}, extra: { type?: string; isContentEditable?: boolean } = {}) {
  return { tagName, ...extra, getAttribute: (name: string) => (name in attrs ? attrs[name] : null) };
}

describe("f11 typing-target filter", () => {
  it("treats text inputs, textareas and selects as typing", () => {
    expect(isTypingTarget(el("INPUT", {}, { type: "text" }))).toBe(true);
    expect(isTypingTarget(el("INPUT", {}, { type: "search" }))).toBe(true);
    expect(isTypingTarget(el("INPUT", {}, { type: "password" }))).toBe(true);
    expect(isTypingTarget(el("INPUT", {}, { type: "number" }))).toBe(true);
    expect(isTypingTarget(el("input"))).toBe(true); // no type → text
    expect(isTypingTarget(el("TEXTAREA"))).toBe(true);
    expect(isTypingTarget(el("SELECT"))).toBe(true);
  });

  it("does not treat non-text inputs as typing", () => {
    for (const type of ["checkbox", "radio", "button", "submit", "range"]) {
      expect(isTypingTarget(el("INPUT", {}, { type }))).toBe(false);
    }
    expect(isTypingTarget(el("INPUT", { type: "checkbox" }))).toBe(false);
  });

  it("treats contenteditable and textbox roles as typing", () => {
    expect(isTypingTarget(el("DIV", {}, { isContentEditable: true }))).toBe(true);
    expect(isTypingTarget(el("DIV", { contenteditable: "true" }))).toBe(true);
    expect(isTypingTarget(el("DIV", { contenteditable: "" }))).toBe(true);
    expect(isTypingTarget(el("DIV", { contenteditable: "false" }))).toBe(false);
    expect(isTypingTarget(el("DIV", { role: "textbox" }))).toBe(true);
    expect(isTypingTarget(el("DIV", { role: "combobox" }))).toBe(true);
  });

  it("does not treat ordinary elements or no target as typing", () => {
    expect(isTypingTarget(el("BODY"))).toBe(false);
    expect(isTypingTarget(el("BUTTON"))).toBe(false);
    expect(isTypingTarget(el("A"))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget(undefined)).toBe(false);
  });
});

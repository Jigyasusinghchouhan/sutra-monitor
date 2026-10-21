/**
 * F11 — keyboard shortcuts: pure, DOM-free logic (unit-tested in tests/f11-shortcuts.test.ts).
 *
 * The React side (src/components/features/f11-shortcuts/*) feeds every window `keydown` through
 * `isTypingTarget()` and `matchShortcut()` and performs the returned action.
 */

/** Window CustomEvent that opens the "Keyboard shortcuts" dialog (dispatched by the CommandPalette entry). */
export const SHORTCUTS_EVENT = "sutra:shortcuts";

/**
 * Window CustomEvent fired by the `r` shortcut. It is cancelable: a page that owns its own refresh cycle can
 * listen for it, refresh, and call `event.preventDefault()` to claim it. When nobody claims it, the shortcut
 * clicks the page's visible "Refresh now" button (RefreshControls / LiveIndicator), else `router.refresh()`.
 */
export const REFRESH_EVENT = "sutra:refresh";

/** The second key of a `g <key>` sequence must arrive within this many ms of the `g`. */
export const SEQUENCE_TIMEOUT_MS = 1500;

export type GoTarget = { key: string; href: string; label: string };

/** `g <key>` destinations. Paths match the routes in src/app/(dashboard) (and /tv, added by F08). */
export const GO_TARGETS: readonly GoTarget[] = [
  { key: "d", href: "/", label: "Dashboard" },
  { key: "s", href: "/servers", label: "Servers" },
  { key: "a", href: "/agents", label: "Agents" },
  { key: "i", href: "/incidents", label: "Incidents" },
  { key: "n", href: "/notifications", label: "Notifications" },
  { key: "w", href: "/websites", label: "Websites" },
  { key: "c", href: "/configuration", label: "Configuration" },
  { key: "t", href: "/tv", label: "TV view" },
];

export type ShortcutAction =
  | { type: "navigate"; href: string }
  | { type: "search" }
  | { type: "refresh" }
  | { type: "help" };

/** Matcher state: when the last unconsumed `g` was pressed (ms), or null. */
export type MatcherState = { pendingGAt: number | null };

export const INITIAL_MATCHER_STATE: MatcherState = { pendingGAt: null };

/** The subset of a KeyboardEvent the matcher needs (so tests can pass plain objects). */
export type KeyInput = {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
};

export type MatchResult = {
  state: MatcherState;
  action: ShortcutAction | null;
  /** True when the key belongs to a shortcut (incl. a pending `g`) and the caller should preventDefault. */
  consumed: boolean;
};

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "AltGraph", "Meta", "CapsLock", "OS", "Fn"]);

/**
 * Feed one keydown into the sequence matcher.
 *  - Ctrl / ⌘ / Alt held → never a shortcut (keeps Ctrl/⌘K and browser shortcuts intact); resets a pending `g`.
 *  - Shift held → only `?` (help) is allowed.
 *  - Pressing a bare modifier key (e.g. Shift on its way to `?`) leaves the state untouched.
 *  - `g` then one of GO_TARGETS within SEQUENCE_TIMEOUT_MS → navigate. Any other second key cancels the
 *    sequence and does nothing (so `g r` does not refresh); `g g` restarts the sequence.
 */
export function matchShortcut(state: MatcherState, input: KeyInput, now: number): MatchResult {
  const reset: MatcherState = { pendingGAt: null };
  if (MODIFIER_KEYS.has(input.key)) return { state, action: null, consumed: false };
  if (input.ctrlKey || input.metaKey || input.altKey) return { state: reset, action: null, consumed: false };
  if (input.repeat) return { state, action: null, consumed: false };

  if (input.key === "?") return { state: reset, action: { type: "help" }, consumed: true };
  if (input.shiftKey) return { state: reset, action: null, consumed: false };

  // Letters are compared case-insensitively (Caps Lock on, Shift not held).
  const key = input.key.length === 1 ? input.key.toLowerCase() : input.key;

  const pending = state.pendingGAt !== null && now - state.pendingGAt >= 0 && now - state.pendingGAt <= SEQUENCE_TIMEOUT_MS;
  if (pending) {
    const target = GO_TARGETS.find((t) => t.key === key);
    if (target) return { state: reset, action: { type: "navigate", href: target.href }, consumed: true };
    if (key === "g") return { state: { pendingGAt: now }, action: null, consumed: true };
    return { state: reset, action: null, consumed: false };
  }

  if (key === "g") return { state: { pendingGAt: now }, action: null, consumed: true };
  if (key === "/") return { state: reset, action: { type: "search" }, consumed: true };
  if (key === "r") return { state: reset, action: { type: "refresh" }, consumed: true };
  return { state: reset, action: null, consumed: false };
}

/** The subset of an EventTarget/Element the typing filter needs (so tests can pass plain objects). */
export type TargetLike = {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
} | null | undefined;

/** <input> types that do not take text, so single-key shortcuts stay active while they are focused. */
const NON_TEXT_INPUT_TYPES = new Set(["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image"]);

/** True when the keydown target is somewhere the user is typing (shortcuts must then be ignored). */
export function isTypingTarget(target: TargetLike): boolean {
  if (!target) return false;
  const tag = (target.tagName ?? "").toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (target.type ?? target.getAttribute?.("type") ?? "text").toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }
  if (target.isContentEditable) return true;
  const editable = target.getAttribute?.("contenteditable");
  if (editable != null && editable.toLowerCase() !== "false") return true;
  const role = target.getAttribute?.("role");
  if (role === "textbox" || role === "combobox" || role === "searchbox") return true;
  return false;
}

/** Rows shown in the help dialog (single source of truth with the matcher above). */
export const SHORTCUT_HELP: ReadonlyArray<{ group: string; keys: string[]; label: string }> = [
  ...GO_TARGETS.map((t) => ({ group: "Go to", keys: ["g", t.key], label: t.label })),
  { group: "Actions", keys: ["/"], label: "Focus the page's search box" },
  { group: "Actions", keys: ["r"], label: "Refresh the page's data" },
  { group: "Actions", keys: ["Ctrl", "K"], label: "Open the command palette (⌘K on Mac)" },
  { group: "Actions", keys: ["?"], label: "Show this list" },
];

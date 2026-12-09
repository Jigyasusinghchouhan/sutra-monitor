import { REFRESH_EVENT } from "@/lib/features/f11-shortcuts";

/** Page-level search boxes, most specific first: DataTable toolbar search, then section-level search boxes
 *  (Configuration → Checks / Websites use `.global-search` wrappers), then any search input in the page. */
const SEARCH_SELECTORS = [
  "main .dt-search input",
  "main .global-search input",
  "main input[type='search']",
];

/** Visible "Refresh now" controls: RefreshControls (title) and LiveIndicator (aria-label). */
const REFRESH_BUTTON_SELECTOR = "button[title='Refresh now'], button[aria-label='Refresh now']";

function isVisible(el: HTMLElement): boolean {
  return el.getClientRects().length > 0;
}

/** `/`: focus the page's search box; with none on the page, open the Ctrl/⌘K command palette (the global search),
 *  the same way the Topbar search button does. */
export function focusPageSearch(): void {
  for (const selector of SEARCH_SELECTORS) {
    const inputs = Array.from(document.querySelectorAll<HTMLInputElement>(selector));
    const input = inputs.find((el) => !el.disabled && isVisible(el));
    if (input) {
      input.focus();
      input.select();
      return;
    }
  }
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true }));
}

/** `r`: dispatch the cancelable `sutra:refresh` window event; if no page claims it (preventDefault), click the
 *  page's visible "Refresh now" button. Returns false when nothing handled it (caller falls back to router.refresh()). */
export function triggerPageRefresh(): boolean {
  const event = new CustomEvent(REFRESH_EVENT, { cancelable: true });
  const notClaimed = window.dispatchEvent(event);
  if (!notClaimed) return true;
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(REFRESH_BUTTON_SELECTOR));
  const button = buttons.find((b) => !b.disabled && isVisible(b));
  if (button) {
    button.click();
    return true;
  }
  // A visible-but-disabled button means a refresh is already in flight: treat as handled.
  return buttons.some((b) => b.disabled && isVisible(b));
}

/** True while any Radix dialog (CommandPalette, Modal, Sheet, this feature's own dialog) is open. */
export function isDialogOpen(): boolean {
  return document.querySelector("[role='dialog'][data-state='open'], [role='alertdialog'][data-state='open']") !== null;
}

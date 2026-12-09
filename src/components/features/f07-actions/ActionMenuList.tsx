"use client";

import Link from "next/link";
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { IconActivity, IconCopy, IconKey, IconRefreshCw, IconTerminal, IconWifi } from "@/components/icons";
import { groupActionItems, wrapIndex, type ActionId, type ActionItem } from "./helpers";

const ITEM_SELECTOR = "[data-f07-item]:not(:disabled)";

function iconFor(id: ActionId): ReactNode {
  if (id === "restart") return <IconRefreshCw className="icon-svg" />;
  if (id === "logs") return <IconTerminal className="icon-svg" />;
  if (id.startsWith("monitor:")) return <IconActivity className="icon-svg" />;
  if (id === "open-agents") return <IconWifi className="icon-svg" />;
  if (id === "enroll") return <IconKey className="icon-svg" />;
  return <IconCopy className="icon-svg" />;
}

/** Icon + label + hint (or the On/Off pill for toggles); shared by the desktop DropdownMenu and the phone Sheet list. */
export function ActionItemBody({ item }: { item: ActionItem }) {
  return (
    <>
      {iconFor(item.id)}
      <span className="f07-item-label">{item.label}</span>
      {item.kind === "toggle"
        ? <span className={`f07-pill${item.checked ? " is-on" : ""}`} aria-hidden="true">{item.hint}</span>
        : item.hint && <span className="f07-item-hint mono">{item.hint}</span>}
    </>
  );
}

/**
 * The phone variant of the Actions menu, rendered inside the bottom Sheet (a Radix Dialog, which already handles Esc,
 * the Tab trap, initial focus and returning focus to the trigger). This adds the menu's roving focus: ↑/↓ wrap,
 * Home/End jump. The desktop variant is the shadcn DropdownMenu in ServerActionsMenu.
 */
export function ActionMenuList({ id, labelledBy, items, onSelect }: {
  id: string;
  labelledBy: string;
  items: ActionItem[];
  onSelect: (item: ActionItem) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const list = Array.from(ref.current?.querySelectorAll<HTMLElement>(ITEM_SELECTOR) ?? []);
    const current = list.indexOf(document.activeElement as HTMLElement);
    switch (e.key) {
      case "ArrowDown": e.preventDefault(); list[wrapIndex(current, 1, list.length)]?.focus(); break;
      case "ArrowUp": e.preventDefault(); list[wrapIndex(current, -1, list.length)]?.focus(); break;
      case "Home": e.preventDefault(); list[0]?.focus(); break;
      case "End": e.preventDefault(); list[list.length - 1]?.focus(); break;
    }
  }

  const groups = groupActionItems(items);
  return (
    <div ref={ref} id={id} role="menu" aria-labelledby={labelledBy} aria-orientation="vertical" className="f07-menu-list f07-menu-list-sheet" onKeyDown={onKeyDown}>
      {groups.map((g, gi) => (
        <div key={g.group} role="group" aria-label={g.group}>
          {gi > 0 && <div role="separator" className="f07-sep" />}
          <div className="f07-group-label" aria-hidden="true">{g.group}</div>
          {g.items.map((item) => {
            if (item.kind === "link" && item.href) {
              return (
                <Link key={item.id} href={item.href} role="menuitem" tabIndex={-1} data-f07-item="" className="f07-item" onClick={() => onSelect(item)}>
                  <ActionItemBody item={item} />
                </Link>
              );
            }
            return (
              <button
                key={item.id}
                type="button"
                role={item.kind === "toggle" ? "menuitemcheckbox" : "menuitem"}
                aria-checked={item.kind === "toggle" ? item.checked === true : undefined}
                tabIndex={-1}
                disabled={item.disabled}
                data-f07-item=""
                className="f07-item"
                onClick={() => onSelect(item)}
              >
                <ActionItemBody item={item} />
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

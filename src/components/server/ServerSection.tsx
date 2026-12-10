"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { IconChevronLeft } from "@/components/icons";

export type SectionNavItem = { id: string; label: string; count?: number | string | null };
const OPEN_EVENT = "srv-section-open";

/** Collapsible page section with a count in the header. Opens itself when the in-page nav targets it. */
export function ServerSection({ id, title, count, hint, children, defaultOpen = true }: { id: string; title: string; count?: number | string | null; hint?: ReactNode; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  useEffect(() => {
    const on = (e: Event) => { if ((e as CustomEvent<string>).detail === id) setOpen(true); };
    window.addEventListener(OPEN_EVENT, on);
    return () => window.removeEventListener(OPEN_EVENT, on);
  }, [id]);
  return (
    <section id={id} className="stack" style={{ scrollMarginTop: 150 }} aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`} className="section-head" style={{ margin: 0 }}>
        <button type="button" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((v) => !v)}
          style={{ alignItems: "center", background: "none", border: 0, color: "inherit", cursor: "pointer", display: "flex", font: "inherit", gap: 8, padding: "6px 0", textAlign: "left", width: "100%" }}>
          <IconChevronLeft className="icon-svg" aria-hidden="true" style={{ transform: open ? "rotate(-90deg)" : "rotate(180deg)", transition: "transform .15s", width: 16, height: 16 }} />
          <span>{title}</span>
          {count !== undefined && count !== null && <span className="count" aria-label={`${count} items`}>{count}</span>}
          {hint && <span className="muted" style={{ fontSize: 12, fontWeight: 400, marginLeft: "auto" }}>{hint}</span>}
        </button>
      </h2>
      <div id={bodyId} hidden={!open} className="stack">{open ? children : null}</div>
    </section>
  );
}

/** Anchor nav for the page sections; scrolls and expands the target. */
export function SectionNav({ items }: { items: SectionNavItem[] }) {
  return (
    <nav aria-label="Jump to section" style={{ display: "flex", flexWrap: "wrap", gap: 6, overflowX: "auto" }}>
      {items.map((s) => (
        <a key={s.id} href={`#${s.id}`} className="badge-link" style={{ border: "1px solid var(--border)", borderRadius: 999, color: "var(--text-secondary)", fontSize: 12, padding: "3px 10px", textDecoration: "none", whiteSpace: "nowrap" }}
          onClick={(e) => {
            e.preventDefault();
            window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: s.id }));
            window.setTimeout(() => { document.getElementById(s.id)?.scrollIntoView({ behavior: "smooth", block: "start" }); history.replaceState(null, "", `#${s.id}`); }, 0);
          }}>
          {s.label}{s.count !== undefined && s.count !== null && <span className="muted"> · {s.count}</span>}
        </a>
      ))}
    </nav>
  );
}

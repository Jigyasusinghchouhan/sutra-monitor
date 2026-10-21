"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

export type TabItem = { id: string; label: string; count?: number | string; href?: string };

/** Accessible tab strip — shadcn <Tabs> (Radix: roving focus, arrow keys). Items with `href` render as links
 *  (route tabs); otherwise as triggers driven by `onChange`. Same props as before. */
export function TabBar({ tabs, active, onChange, label = "Sections", end, style }: { tabs: TabItem[]; active: string; onChange?: (id: string) => void; label?: string; end?: ReactNode; style?: React.CSSProperties }) {
  const routed = tabs.some((t) => t.href);
  if (routed) {
    return (
      <nav className="tabs" aria-label={label} style={style}>
        {tabs.map((t) => {
          const content = <>{t.label}{t.count !== undefined && <span className="count">{t.count}</span>}</>;
          const isAct = active === t.id;
          return (
            <Link
              key={t.id}
              href={t.href ?? "#"}
              className={`tab ${isAct ? "active" : ""}`}
              aria-current={isAct ? "page" : undefined}
              data-state={isAct ? "active" : "inactive"}
            >
              {content}
            </Link>
          );
        })}
        {end && <div className="tab-bar-end">{end}</div>}
      </nav>
    );
  }

  return (
    <Tabs variant="Sutra" value={active} onValueChange={(id) => onChange?.(id)}>
      <TabsList variant="Sutra" aria-label={label} style={style}>
        {tabs.map((t) => {
          const content = <>{t.label}{t.count !== undefined && <span className="count">{t.count}</span>}</>;
          const cls = active === t.id ? "active" : undefined;
          return (
            <TabsTrigger key={t.id} value={t.id} variant="Sutra" className={cls} aria-controls={undefined}>
              {content}
            </TabsTrigger>
          );
        })}
        {end && <div className="tab-bar-end">{end}</div>}
      </TabsList>
    </Tabs>
  );
}

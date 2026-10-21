"use client";

import type { ReactNode } from "react";
import type { F15AdaptiveCard, F15AdaptiveElement } from "@/lib/features/f15-types";

/* A reasonable approximation of how Teams draws an Adaptive Card: TextBlock, Container (with style/bleed), FactSet,
   ColumnSet/Column, ActionSet and card-level actions. Everything is rendered as plain text (React escapes it); actions
   are drawn but never navigate, and images are not fetched. Unknown elements show a small placeholder. */

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const lower = (value: unknown): string => str(value).toLowerCase();
const list = (value: unknown): F15AdaptiveElement[] =>
  Array.isArray(value) ? value.filter((v): v is F15AdaptiveElement => Boolean(v) && typeof v === "object" && typeof (v as { type?: unknown }).type === "string") : [];

function spacingClass(element: F15AdaptiveElement, index: number): string {
  if (index === 0) return "f15-sp-none";
  const spacing = lower(element.spacing) || "default";
  return ["none", "small", "default", "medium", "large", "extralarge"].includes(spacing) ? `f15-sp-${spacing}` : "f15-sp-default";
}

function Actions({ actions }: { actions: F15AdaptiveElement[] }) {
  if (actions.length === 0) return null;
  return (
    <div className="f15-ac-actions">
      {actions.map((action, i) => (
        <span key={i} className="f15-ac-action" title={str(action.url) || undefined}>{str(action.title) || str(action.type)}</span>
      ))}
    </div>
  );
}

function Elements({ items }: { items: F15AdaptiveElement[] }): ReactNode {
  return items.map((element, i) => <Element key={i} element={element} className={spacingClass(element, i)} />);
}

function Element({ element, className }: { element: F15AdaptiveElement; className: string }): ReactNode {
  switch (element.type) {
    case "TextBlock": {
      const classes = [
        "f15-ac-text", className,
        element.wrap === true ? "is-wrap" : "is-nowrap",
        lower(element.weight) === "bolder" ? "is-bold" : "",
        element.isSubtle === true ? "is-subtle" : "",
        lower(element.fontType) === "monospace" ? "is-mono" : "",
        ["small", "medium", "large", "extralarge"].includes(lower(element.size)) ? `size-${lower(element.size)}` : "",
      ].filter(Boolean).join(" ");
      return <div className={classes}>{str(element.text)}</div>;
    }
    case "Container": {
      const style = lower(element.style);
      const classes = ["f15-ac-container", className, element.bleed === true ? "is-bleed" : "", style && style !== "default" ? `style-${style}` : ""].filter(Boolean).join(" ");
      return <div className={classes}><Elements items={list(element.items)} /></div>;
    }
    case "FactSet": {
      const facts = Array.isArray(element.facts) ? (element.facts as Array<{ title?: unknown; value?: unknown }>) : [];
      return (
        <table className={`f15-ac-facts ${className}`}>
          <tbody>
            {facts.map((fact, i) => (
              <tr key={i}><th scope="row">{str(fact?.title)}</th><td>{str(fact?.value)}</td></tr>
            ))}
          </tbody>
        </table>
      );
    }
    case "ColumnSet":
      return (
        <div className={`f15-ac-columns ${className}`}>
          {list(element.columns).map((column, i) => <div key={i} className="f15-ac-column"><Elements items={list(column.items)} /></div>)}
        </div>
      );
    case "ActionSet":
      return <div className={className}><Actions actions={list(element.actions)} /></div>;
    case "Image":
      return <div className={`f15-ac-unknown ${className}`}>[image{str(element.altText) ? `: ${str(element.altText)}` : ""}]</div>;
    default:
      return <div className={`f15-ac-unknown ${className}`}>Unsupported element: {element.type}</div>;
  }
}

export function AdaptiveCardView({ card }: { card: F15AdaptiveCard }) {
  return (
    <section className="f15-card" aria-label="Teams Adaptive Card preview">
      <Elements items={list(card.body)} />
      <Actions actions={list(card.actions)} />
    </section>
  );
}

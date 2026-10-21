"use client";

import {
  ACTIVE_STATE, AGENT_STATUS, CHECK_STATUS, COMPONENT_STATUS, HEALTH_STATUS, HOSTING, INCIDENT_STATUS, NOTIFICATION_STATUS, SEVERITY, type Tone,
} from "@/lib/status";
import { CATEGORY_LABEL } from "@/lib/ui-format";
import type { ComponentCategory } from "@/lib/components";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "./ui";

type Entry = { label: string; tone: Tone };
const TABLES = {
  agent: AGENT_STATUS, health: HEALTH_STATUS, component: COMPONENT_STATUS, check: CHECK_STATUS, incident: INCIDENT_STATUS,
  notification: NOTIFICATION_STATUS, hosting: HOSTING, active: ACTIVE_STATE, severity: SEVERITY,
} as const satisfies Record<string, Record<string, Entry>>;
export type StatusKind = keyof typeof TABLES;

/** label + tone for a backend value, straight from src/lib/status.ts. Unknown values degrade to a neutral badge. */
export function statusMeta(kind: StatusKind, value: string | null | undefined): Entry {
  const table = TABLES[kind] as Record<string, Entry>;
  return (value && table[value]) || { label: value ?? "Unknown", tone: "unknown" };
}

/** THE way to render a status anywhere in the dashboard. */
export function StatusTag({ kind, value, withIcon = false }: { kind: StatusKind; value: string | null | undefined; withIcon?: boolean }) {
  const { label, tone } = statusMeta(kind, value);
  return <StatusBadge status={tone} label={label} withIcon={withIcon} />;
}

export function HostingTag({ value }: { value: string | null | undefined }) {
  if (!value) return <span className="muted">–</span>;
  const { label } = statusMeta("hosting", value);
  return <Badge variant="tag" className={`tag-${value}`}>{label}</Badge>;
}

export function CategoryTag({ category }: { category: ComponentCategory | "other" }) {
  return <Badge variant="chip">{CATEGORY_LABEL[category]}</Badge>;
}

/** Select options for a status table, in declaration order. */
export function statusOptions(kind: StatusKind): { value: string; label: string }[] {
  return Object.entries(TABLES[kind] as Record<string, Entry>).map(([value, e]) => ({ value, label: e.label }));
}

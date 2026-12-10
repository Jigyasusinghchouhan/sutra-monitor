"use client";

import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { EmptyState } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Pagination } from "@/components/Pagination";
import { usePagination } from "@/lib/usePagination";
import { setSnooze, useCanSnooze } from "@/lib/features/f04-snooze";
import type { SnoozeMinutes } from "@/lib/features/f04-types";
import { IconAlertTriangle, IconAlertCircle, IconCheckCircle, IconClock, IconMoreHorizontal, IconSearch, IconX } from "@/components/icons";
import { ToastRegion, useToasts } from "./Toasts";

export type ListIncident = {
  id: string; checkName: string; serverName?: string; serverId?: string; severity: string; summary: string;
  status: string; openedAt: string; hasReport?: boolean; autoResolved?: boolean; checkId?: string; snoozedUntil?: string | null;
  /** Who acknowledged (else resolved) it. Shown when the API provides it. */
  ownerEmail?: string | null;
};

type SortKey = "newest" | "worst";
type StatusChip = "open" | "acknowledged" | "resolved";
type SevChip = "critical" | "warning" | "info";

const STATUS_LABEL: Record<StatusChip, string> = { open: "Open", acknowledged: "Acknowledged", resolved: "Resolved" };
const SEV_LABEL: Record<SevChip, string> = { critical: "Critical", warning: "Warning", info: "Info" };
const SEV_RANK: Record<string, number> = { critical: 0, warning: 1, info: 2 };
const SILENCE: Array<{ minutes: SnoozeMinutes; label: string }> = [{ minutes: 60, label: "1 hour" }, { minutes: 240, label: "4 hours" }, { minutes: 1440, label: "24 hours" }];

export function formatAge(iso: string, now: number): string {
  const m = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  if (m < 1440) return `${Math.floor(m / 60)}h ${m % 60}m`;
  return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
}

export function SeverityMark({ severity }: { severity: string }) {
  const critical = severity === "critical";
  const Icon = critical ? IconAlertCircle : IconAlertTriangle;
  const color = critical ? "var(--critical-text)" : severity === "warning" ? "var(--warning-text)" : "var(--info-text)";
  return <span style={{ display: "inline-flex", alignItems: "center", gap: 5, color, fontWeight: 600, fontSize: 12 }}><Icon className="icon-svg" aria-hidden style={{ width: 14, height: 14 }} />{SEV_LABEL[severity as SevChip] ?? severity}</span>;
}

export function IncidentStatusMark({ status }: { status: string }) {
  const tone = status === "open" ? "var(--critical-text)" : status === "acknowledged" ? "var(--warning-text)" : "var(--good-text)";
  const Icon = status === "resolved" ? IconCheckCircle : status === "acknowledged" ? IconClock : IconAlertCircle;
  return <span style={{ display: "inline-flex", alignItems: "center", gap: 5, color: tone, fontSize: 12, fontWeight: 600 }}><Icon className="icon-svg" aria-hidden style={{ width: 13, height: 13 }} />{STATUS_LABEL[status as StatusChip] ?? status}</span>;
}

function Chip({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: ReactNode }) {
  return <Button type="button" size="sm" variant={pressed ? "primary" : "secondary"} aria-pressed={pressed} onClick={onClick}>{children}</Button>;
}

export function IncidentListSkeleton() {
  return (
    <Card style={{ padding: 12 }} aria-busy="true" aria-label="Loading incidents">
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} style={{ display: "grid", gridTemplateColumns: "90px 2fr 1fr 60px 100px 120px", gap: 12, padding: "10px 0", borderBottom: i < 5 ? "1px solid var(--border)" : "none" }}>
          <Skeleton style={{ height: 14 }} /><Skeleton style={{ height: 14 }} /><Skeleton style={{ height: 14 }} /><Skeleton style={{ height: 14 }} /><Skeleton style={{ height: 14 }} /><Skeleton style={{ height: 14 }} />
        </div>
      ))}
    </Card>
  );
}

export function IncidentList({ incidents, now, onChanged, onResolve, onReport, onDelete, emptyHealthy }: {
  incidents: ListIncident[];
  /** ms clock used for ages; null until mounted. */
  now: number | null;
  /** Called after any successful state change so the parent refetches. */
  onChanged: () => void;
  onResolve: (i: ListIncident) => void;
  onReport: (i: ListIncident) => void;
  onDelete: (i: ListIncident) => void;
  emptyHealthy: boolean;
}) {
  const [search, setSearch] = useState("");
  const [statuses, setStatuses] = useState<StatusChip[]>([]);
  const [severities, setSeverities] = useState<SevChip[]>([]);
  const [sort, setSort] = useState<SortKey>("newest");
  const [busy, setBusy] = useState<string | null>(null);
  const [silenceTarget, setSilenceTarget] = useState<{ incident: ListIncident; minutes: SnoozeMinutes; label: string } | null>(null);
  const canSilence = useCanSnooze();
  const toasts = useToasts();

  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rows = incidents.filter((i) =>
      (statuses.length === 0 || statuses.includes(i.status as StatusChip)) &&
      (severities.length === 0 || severities.includes(i.severity as SevChip)) &&
      (!q || [i.checkName, i.serverName, i.summary, i.ownerEmail].some((v) => v?.toLowerCase().includes(q))));
    return rows.sort((a, b) => {
      const t = new Date(b.openedAt).getTime() - new Date(a.openedAt).getTime();
      if (sort === "newest") return t;
      const closed = Number(a.status === "resolved") - Number(b.status === "resolved");
      return closed || (SEV_RANK[a.severity] ?? 9) - (SEV_RANK[b.severity] ?? 9) || t;
    });
  }, [incidents, search, statuses, severities, sort]);

  const pg = usePagination(visible);
  const filtered = search.trim() !== "" || statuses.length > 0 || severities.length > 0;

  async function acknowledge(i: ListIncident) {
    setBusy(i.id);
    try {
      const res = await fetch(`/api/incidents/${i.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "acknowledge" }) });
      const payload = await res.json().catch(() => null) as { error?: string; message?: string } | null;
      if (!res.ok) throw new Error(payload?.error ?? payload?.message ?? `Request failed (${res.status}).`);
      toasts.success(`Acknowledged "${i.checkName}".`);
      onChanged();
    } catch (e) {
      toasts.error(`Could not acknowledge "${i.checkName}": ${e instanceof Error ? e.message : "unknown error"}`);
    } finally { setBusy(null); }
  }

  async function silence() {
    if (!silenceTarget) return;
    const { incident, minutes, label } = silenceTarget;
    if (!incident.checkId) { toasts.error("This incident has no check to silence."); return; }
    setBusy(incident.id);
    try {
      await setSnooze(incident.checkId, minutes);
      toasts.success(`Alerts for "${incident.checkName}" silenced for ${label}.`);
      onChanged();
    } catch (e) {
      toasts.error(e instanceof Error ? e.message : "Could not silence alerts.");
    } finally { setBusy(null); }
  }

  if (incidents.length === 0) {
    return (
      <Card>
        <EmptyState icon={<IconCheckCircle className="icon-svg" />} tone={emptyHealthy ? "positive" : "neutral"}
          title={emptyHealthy ? "No incidents. Everything is healthy." : "Nothing to show in this view."}
          body={emptyHealthy ? "All checks are reporting normally." : "Switch to another view to see more incidents."} />
      </Card>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }} role="search">
        <div className="global-search" style={{ maxWidth: 300, width: "100%" }}>
          <IconSearch className="icon-svg" aria-hidden />
          <Input variant="bare" aria-label="Search incidents" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search check, server, owner, reason..." />
          {search && <Button variant="ghost" size="xs" aria-label="Clear search" onClick={() => setSearch("")}><IconX style={{ width: 12, height: 12 }} /></Button>}
        </div>
        <div role="group" aria-label="Filter by status" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {(Object.keys(STATUS_LABEL) as StatusChip[]).map((s) => <Chip key={s} pressed={statuses.includes(s)} onClick={() => setStatuses((l) => toggle(l, s))}>{STATUS_LABEL[s]}</Chip>)}
        </div>
        <div role="group" aria-label="Filter by severity" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {(Object.keys(SEV_LABEL) as SevChip[]).map((s) => <Chip key={s} pressed={severities.includes(s)} onClick={() => setSeverities((l) => toggle(l, s))}>{SEV_LABEL[s]}</Chip>)}
        </div>
        <div role="group" aria-label="Sort order" style={{ display: "flex", gap: 6, marginLeft: "auto", alignItems: "center" }}>
          <span style={{ fontSize: 11.5, color: "var(--text-faint)" }}>Sort</span>
          <Chip pressed={sort === "newest"} onClick={() => setSort("newest")}>Newest</Chip>
          <Chip pressed={sort === "worst"} onClick={() => setSort("worst")}>Worst first</Chip>
        </div>
        {filtered && <Button variant="ghost" size="sm" onClick={() => { setSearch(""); setStatuses([]); setSeverities([]); }}>Reset filters</Button>}
      </div>

      <div className="mono" style={{ fontSize: 12, color: "var(--text-faint)" }} aria-live="polite">{visible.length} of {incidents.length} {incidents.length === 1 ? "incident" : "incidents"}</div>

      {visible.length === 0 ? (
        <Card><EmptyState icon={<IconSearch className="icon-svg" />} title="No matching incidents" body="Try adjusting or clearing your search and filters." /></Card>
      ) : (
        <div className="table-wrap">
          <Table variant="Sutra">
            <TableHeader>
              <TableRow>
                <TableHead>Severity</TableHead>
                <TableHead>Incident</TableHead>
                <TableHead>Server / check</TableHead>
                <TableHead>Age</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Owner</TableHead>
                <TableHead style={{ textAlign: "right" }}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pg.pageItems.map((i) => {
                const active = i.status !== "resolved";
                const rowBusy = busy === i.id;
                const silenced = i.snoozedUntil && new Date(i.snoozedUntil).getTime() > (now ?? 0);
                return (
                  <TableRow key={i.id}>
                    <TableCell><SeverityMark severity={i.severity} /></TableCell>
                    <TableCell>
                      <Link href={`/incidents/${i.id}`} className="cell-title link-accent">{i.checkName}</Link>
                      <div style={{ fontSize: 11, color: "var(--text-faint)", maxWidth: 360, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={i.summary}>{i.summary}</div>
                    </TableCell>
                    <TableCell>
                      <div style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 12 }}>
                        {i.serverId ? <Link href={`/servers/${i.serverId}`} className="link-accent">{i.serverName ?? "Server"}</Link> : <span>{i.serverName ?? "Worker-run"}</span>}
                        {i.checkId ? <Link href={`/checks/${i.checkId}`} className="link-accent" style={{ color: "var(--text-faint)", fontSize: 11 }}>View check</Link> : null}
                      </div>
                    </TableCell>
                    <TableCell className="mono" style={{ fontSize: 11.5, whiteSpace: "nowrap" }}>
                      <time dateTime={i.openedAt} title={new Date(i.openedAt).toLocaleString()}>{now === null ? "…" : formatAge(i.openedAt, now)}</time>
                    </TableCell>
                    <TableCell>
                      <IncidentStatusMark status={i.status} />
                      {silenced && <div style={{ fontSize: 10.5, color: "var(--text-faint)" }}>Alerts silenced</div>}
                    </TableCell>
                    <TableCell style={{ fontSize: 12 }}>{i.ownerEmail ?? <span style={{ color: "var(--text-faint)" }}>Unassigned</span>}</TableCell>
                    <TableCell style={{ textAlign: "right" }}>
                      <div style={{ display: "inline-flex", gap: 6, alignItems: "center", justifyContent: "flex-end" }}>
                        {active && <Button variant="secondary" size="sm" disabled={i.status !== "open" || rowBusy} onClick={() => void acknowledge(i)}>{rowBusy ? "Working…" : i.status === "open" ? "Acknowledge" : "Acknowledged"}</Button>}
                        {active && canSilence && i.checkId && (
                          <DropdownMenu modal={false}>
                            <DropdownMenuTrigger asChild disabled={rowBusy}>
                              <Button type="button" variant="secondary" size="sm" aria-label={`Silence alerts for ${i.checkName}`}><IconClock className="icon-svg" aria-hidden /> Silence</Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" collisionPadding={8}>
                              <DropdownMenuLabel>Silence alerts for</DropdownMenuLabel>
                              {SILENCE.map((s) => <DropdownMenuItem key={s.minutes} onSelect={() => setSilenceTarget({ incident: i, minutes: s.minutes, label: s.label })}>{s.label}</DropdownMenuItem>)}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )}
                        <DropdownMenu modal={false}>
                          <DropdownMenuTrigger asChild>
                            <Button type="button" variant="ghost" size="sm" aria-label={`More actions for ${i.checkName}`}><IconMoreHorizontal className="icon-svg" aria-hidden /></Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" collisionPadding={8}>
                            <DropdownMenuItem asChild><Link href={`/incidents/${i.id}`}>Open details</Link></DropdownMenuItem>
                            {active && <DropdownMenuItem onSelect={() => onResolve(i)}>Resolve…</DropdownMenuItem>}
                            <DropdownMenuItem onSelect={() => onReport(i)}>{i.hasReport ? "Edit report" : "Add report"}</DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => onDelete(i)}>Delete…</DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      <Pagination page={pg.page} setPage={pg.setPage} pageSize={pg.pageSize} setPageSize={pg.setPageSize} pageCount={pg.pageCount} totalItems={pg.totalItems} />

      <ConfirmDialog
        open={silenceTarget !== null}
        title="Silence alerts"
        description={silenceTarget && <span>Silence notifications for <strong>{silenceTarget.incident.checkName}</strong> for {silenceTarget.label}? The check keeps running, but no alerts are sent until then. You can unsilence it from the check.</span>}
        confirmLabel={silenceTarget ? `Silence for ${silenceTarget.label}` : "Silence"}
        confirmVariant="primary"
        onConfirm={silence}
        onClose={() => setSilenceTarget(null)}
      />
      <ToastRegion toasts={toasts.toasts} onDismiss={toasts.dismiss} />
    </div>
  );
}

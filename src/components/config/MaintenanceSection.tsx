"use client";

import { FormEvent, useEffect, useState } from "react";
import { StatusBadge, EmptyState } from "@/components/ui";
import { IconClock, IconPlus, IconX } from "@/components/icons";
import { usePagination } from "@/lib/usePagination";
import { Pagination } from "@/components/Pagination";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/ConfirmDialog";

type Window = {
  id: string;
  scope: "server" | "check";
  reason: string | null;
  startsAt: string;
  endsAt: string | null;
  endedAt: string | null;
  createdAt: string;
  createdBy: string | null;
  serverName: string | null;
  checkName: string | null;
  suppressedChecks: number;
  suppressedFailures: number;
};
type Server = { id?: string; name: string };
type Check = { id: string; name: string };
type Suppression = {
  checkId: string;
  checkName: string;
  consecutiveFailures: number;
  firstSuppressedAt: string;
  lastSuppressedAt: string;
};

function notOver(w: Window) {
  return !w.endedAt && (!w.endsAt || new Date(w.endsAt) > new Date());
}
/** In effect right now (silencing alerts). */
function isActive(w: Window) {
  return notOver(w) && new Date(w.startsAt) <= new Date();
}
/** Planned for later: nothing is silenced until it starts. */
function isScheduled(w: Window) {
  return notOver(w) && new Date(w.startsAt) > new Date();
}

export default function MaintenanceSection() {
  const [windows, setWindows] = useState<Window[]>([]);
  const [servers, setServers] = useState<Server[]>([]);
  const [checks, setChecks] = useState<Check[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [scope, setScope] = useState<"server" | "check">("server");
  const [targetId, setTargetId] = useState("");
  const [reason, setReason] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [error, setError] = useState("");
  const [endingWindowId, setEndingWindowId] = useState<string | null>(null);
  const [viewingSuppressions, setViewingSuppressions] = useState<Window | null>(null);
  const [suppressions, setSuppressions] = useState<Suppression[]>([]);

  function refresh() {
    Promise.all([fetch("/api/maintenance"), api.servers(), fetch("/api/checks")])
      .then(async ([mr, serverList, cr]) => {
        if (mr.ok) {
          const mp = (await mr.json()) as { windows?: Window[] };
          setWindows(mp.windows ?? []);
        }
        const sList = serverList.map((s) => ({ id: s.id, name: s.name }));
        setServers(sList);
        if (cr.ok) {
          const cp = (await cr.json()) as { checks?: Check[] };
          setChecks(cp.checks ?? []);
        }
      })
      .catch(() => undefined);
  }

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 10000);
    return () => window.clearInterval(timer);
  }, []);

  function setPresetDuration(minutes: number | null) {
    if (minutes === null) {
      setEndsAt("");
      return;
    }
    const d = new Date(Date.now() + minutes * 60 * 1000);
    const offset = d.getTimezoneOffset() * 60000;
    const localIso = new Date(d.getTime() - offset).toISOString().slice(0, 16);
    setEndsAt(localIso);
  }

  function openStartModal(presetMins?: number, defaultReason?: string) {
    setError("");
    if (presetMins != null) {
      setPresetDuration(presetMins);
    } else {
      setEndsAt("");
    }
    if (defaultReason) {
      setReason(defaultReason);
    }
    if (scope === "server" && servers.length > 0 && !targetId) {
      setTargetId(servers[0].id || "");
    }
    setShowForm(true);
  }

  async function startMaintenance(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (!targetId) {
      setError("Choose a target.");
      return;
    }
    const response = await fetch("/api/maintenance", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scope,
        targetId,
        reason: reason.trim() || null,
        startsAt: startsAt ? new Date(startsAt).toISOString() : null,
        endsAt: endsAt ? new Date(endsAt).toISOString() : null,
      }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      setError(body?.error ?? "Could not start maintenance.");
      return;
    }
    setShowForm(false);
    setTargetId("");
    setReason("");
    setEndsAt("");
    setStartsAt("");
    refresh();
  }

  async function performEndWindow() {
    if (!endingWindowId) return;
    const response = await fetch(`/api/maintenance/${endingWindowId}`, { method: "PATCH" });
    if (response.ok) {
      setEndingWindowId(null);
      refresh();
    }
  }

  function viewSuppressions(w: Window) {
    setViewingSuppressions(w);
    fetch(`/api/maintenance/${w.id}/suppressions`)
      .then((r) => r.json())
      .then((p: { suppressions?: Suppression[] }) => setSuppressions(p.suppressions ?? []))
      .catch(() => setSuppressions([]));
  }

  const active = windows.filter(isActive);
  const scheduled = windows.filter(isScheduled);
  const past = windows.filter((w) => !notOver(w));
  const { page, setPage, pageSize, setPageSize, pageCount, pageItems, totalItems } = usePagination(windows);

  return (
    <div className="stack">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h2 style={{ fontSize: 16, margin: 0, fontWeight: 700 }}>Maintenance Windows</h2>
          <p style={{ margin: "4px 0 0", color: "var(--text-faint)", fontSize: 12.5 }}>
            Suppress incident creation and alert delivery during planned deployments, server reboots, and upgrades.
          </p>
        </div>
        <div className="page-actions" style={{ display: "flex", gap: 8 }}>
          <Button
            variant="secondary"
            onClick={() => openStartModal(60, "Quick 1-Hour Maintenance")}
          >
            <IconClock className="icon-svg" style={{ height: 13, width: 13 }} />
            Quick 1-Hour Window
          </Button>
          <Button variant="primary" onClick={() => openStartModal()}>
            <IconPlus className="icon-svg" style={{ height: 13, width: 13 }} />
            Start maintenance
          </Button>
        </div>
      </div>

      {active.length > 0 && (
        <Card style={{ borderColor: "var(--warning)", background: "rgba(234, 179, 8, 0.08)", marginBottom: 0 }}>
          <CardContent style={{ padding: "14px 18px", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span className="dot" style={{ background: "var(--warning)", width: 8, height: 8 }} />
                <strong style={{ fontSize: 14, color: "var(--warning-text, var(--warning))" }}>
                  Active Maintenance ({active.length} window{active.length === 1 ? "" : "s"} in effect)
                </strong>
              </div>
              <p style={{ margin: "4px 0 0", fontSize: 12.5, color: "var(--text-secondary)" }}>
                Alert notifications and automated incident creation are currently silenced for:{" "}
                <strong style={{ color: "var(--text-primary)" }}>
                  {active.map((w) => (w.scope === "server" ? `${w.serverName} (Server)` : `${w.checkName} (Check)`)).join(", ")}
                </strong>
              </p>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              {active.map((w) => (
                <Button key={w.id} variant="secondary" size="sm" onClick={() => setEndingWindowId(w.id)}>
                  End &ldquo;{w.scope === "server" ? w.serverName : w.checkName}&rdquo; now
                </Button>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <div className="metric-row metric-row-2" style={{ marginBottom: 0 }}>
        <div className="metric-tile">
          <div className="label">Active Windows (Silencing Alerts)</div>
          <div className="value tabular" style={{ color: active.length > 0 ? "var(--warning)" : "var(--good)" }}>
            {active.length}
          </div>
        </div>
        <div className="metric-tile">
          <div className="label">Scheduled · Past Maintenance Windows</div>
          <div className="value tabular">{scheduled.length} · {past.length}</div>
        </div>
      </div>

      {windows.length === 0 ? (
        <Card>
          <EmptyState
            icon={<IconClock className="icon-svg" />}
            title="No maintenance windows"
            body="Start a maintenance window before deploying releases or restarting servers to prevent false alarm alerts."
            action={
              <Button variant="primary" size="sm" onClick={() => openStartModal()}>
                Start maintenance
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="table-wrap">
          <Table variant="Sutra">
            <TableHeader>
              <TableRow>
                <TableHead>Status</TableHead>
                <TableHead>Scope</TableHead>
                <TableHead>Target</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Started</TableHead>
                <TableHead>Ends</TableHead>
                <TableHead>Suppressed</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pageItems.map((w) => (
                <TableRow key={w.id}>
                  <TableCell>
                    <StatusBadge status={isActive(w) ? "warning" : isScheduled(w) ? "info" : "unknown"} label={isActive(w) ? "Active" : isScheduled(w) ? "Scheduled" : "Ended"} />
                  </TableCell>
                  <TableCell style={{ textTransform: "capitalize" }}>{w.scope}</TableCell>
                  <TableCell>
                    <span className="cell-title">{w.scope === "server" ? w.serverName : w.checkName}</span>
                  </TableCell>
                  <TableCell>{w.reason ?? "-"}</TableCell>
                  <TableCell className="mono">{new Date(w.startsAt).toLocaleString()}</TableCell>
                  <TableCell className="mono">
                    {w.endedAt
                      ? `Ended ${new Date(w.endedAt).toLocaleString()}`
                      : w.endsAt
                        ? new Date(w.endsAt).toLocaleString()
                        : "Manual end"}
                  </TableCell>
                  <TableCell>
                    {w.suppressedChecks > 0 ? (
                      <Button variant="ghost" size="sm" onClick={() => viewSuppressions(w)}>
                        {w.suppressedChecks} check{w.suppressedChecks === 1 ? "" : "s"}
                      </Button>
                    ) : (
                      <span className="mono" style={{ color: "var(--text-faint)" }}>
                        None
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    {notOver(w) && (
                      <Button variant="secondary" size="sm" onClick={() => setEndingWindowId(w.id)}>
                        {isScheduled(w) ? "Cancel" : "End now"}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Pagination
            page={page}
            setPage={setPage}
            pageSize={pageSize}
            setPageSize={setPageSize}
            pageCount={pageCount}
            totalItems={totalItems}
          />
        </div>
      )}

      {showForm && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setShowForm(false);
          }}
        >
          <DialogContent variant="Sutra" asChild aria-describedby={undefined}>
            <form className="modal" onSubmit={startMaintenance}>
              <div className="modal-head">
                <DialogTitle variant="Sutra">Schedule Maintenance Window</DialogTitle>
                <Button type="button" variant="icon" aria-label="Close" onClick={() => setShowForm(false)}>
                  <IconX />
                </Button>
              </div>
              <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div className="field">
                  <Label>Scope</Label>
                  <NativeSelect
                    value={scope}
                    onChange={(e) => {
                      const newScope = e.target.value as "server" | "check";
                      setScope(newScope);
                      if (newScope === "server" && servers.length > 0) {
                        setTargetId(servers[0].id || "");
                      } else if (newScope === "check" && checks.length > 0) {
                        setTargetId(checks[0].id || "");
                      } else {
                        setTargetId("");
                      }
                    }}
                  >
                    <NativeSelectOption value="server">Entire Server (All checks on server)</NativeSelectOption>
                    <NativeSelectOption value="check">Single Check</NativeSelectOption>
                  </NativeSelect>
                </div>
                <div className="field">
                  <Label>{scope === "server" ? "Target Server" : "Target Check"}</Label>
                  <NativeSelect value={targetId} onChange={(e) => setTargetId(e.target.value)} required>
                    <NativeSelectOption value="">Select a target…</NativeSelectOption>
                    {scope === "server"
                      ? servers
                        .filter((s) => s.id)
                        .map((s) => (
                          <NativeSelectOption key={s.id} value={s.id}>
                            {s.name}
                          </NativeSelectOption>
                        ))
                      : checks.map((c) => (
                        <NativeSelectOption key={c.id} value={c.id}>
                          {c.name}
                        </NativeSelectOption>
                      ))}
                  </NativeSelect>
                </div>

                <div className="field">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                    <Label style={{ margin: 0 }}>Duration Quick Presets</Label>
                    <span style={{ fontSize: 11, color: "var(--text-faint)" }}>Auto-fills end time</span>
                  </div>
                  <div className="row-wrap" style={{ gap: 6 }}>
                    <Button type="button" variant="secondary" size="sm" onClick={() => setPresetDuration(30)}>
                      +30m
                    </Button>
                    <Button type="button" variant="secondary" size="sm" onClick={() => setPresetDuration(60)}>
                      +1 hour
                    </Button>
                    <Button type="button" variant="secondary" size="sm" onClick={() => setPresetDuration(120)}>
                      +2 hours
                    </Button>
                    <Button type="button" variant="secondary" size="sm" onClick={() => setPresetDuration(240)}>
                      +4 hours
                    </Button>
                    <Button type="button" variant="ghost" size="sm" onClick={() => setPresetDuration(null)}>
                      Manual End
                    </Button>
                  </div>
                </div>

                <div className="field">
                  <Label>
                    Starts at <span className="hint">(optional — leave blank to start now; a future time schedules the window)</span>
                  </Label>
                  <Input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
                </div>

                <div className="field">
                  <Label>
                    Ends at <span className="hint">(optional — leave blank to end manually)</span>
                  </Label>
                  <Input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} />
                </div>

                <div className="field">
                  <Label>
                    Reason <span className="hint">(optional)</span>
                  </Label>
                  <Input
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="e.g. Deploying v2.4, Kernel upgrade"
                  />
                  <div className="row-wrap" style={{ gap: 6, marginTop: 8 }}>
                    {["Deploying release", "OS updates & reboot", "Database maintenance", "Network change"].map(
                      (preset) => (
                        <button
                          key={preset}
                          type="button"
                          style={{
                            fontSize: 11,
                            padding: "3px 8px",
                            background: "var(--surface-2)",
                            border: "1px solid var(--border)",
                            borderRadius: 6,
                            color: "var(--text-secondary)",
                            cursor: "pointer",
                          }}
                          onClick={() => setReason(preset)}
                        >
                          {preset}
                        </button>
                      )
                    )}
                  </div>
                </div>

                {error && <p style={{ color: "var(--critical-text)", fontSize: 12, margin: 0 }}>{error}</p>}
              </div>
              <div className="modal-foot">
                <Button type="button" variant="ghost" onClick={() => setShowForm(false)}>
                  Cancel
                </Button>
                <Button variant="primary" type="submit">
                  Start Maintenance
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      )}

      {viewingSuppressions && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setViewingSuppressions(null);
          }}
        >
          <DialogContent variant="Sutra" asChild aria-describedby={undefined}>
            <section className="modal" style={{ maxWidth: 560 }}>
              <div className="modal-head">
                <DialogTitle variant="Sutra">Suppressed Failures</DialogTitle>
                <Button variant="icon" aria-label="Close" onClick={() => setViewingSuppressions(null)}>
                  <IconX />
                </Button>
              </div>
              <div className="modal-body">
                <p style={{ color: "var(--text-faint)", fontSize: 12, marginTop: 0 }}>
                  These checks failed while this maintenance window was active. Automated incident creation was
                  suppressed.
                </p>
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {suppressions.map((s) => (
                    <div
                      key={s.checkId}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        padding: "8px 10px",
                        background: "var(--surface-2)",
                        border: "1px solid var(--border)",
                        borderRadius: 7,
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 12.5, fontWeight: 600 }}>{s.checkName}</div>
                        <div className="mono" style={{ color: "var(--text-faint)", fontSize: 10.5 }}>
                          Last suppressed {new Date(s.lastSuppressedAt).toLocaleString()}
                        </div>
                      </div>
                      <Badge variant="chip">{s.consecutiveFailures} consecutive fails</Badge>
                    </div>
                  ))}
                  {suppressions.length === 0 && (
                    <div style={{ color: "var(--text-faint)", fontSize: 12 }}>Loading…</div>
                  )}
                </div>
              </div>
              <div className="modal-foot">
                <Button variant="primary" onClick={() => setViewingSuppressions(null)}>
                  Close
                </Button>
              </div>
            </section>
          </DialogContent>
        </Dialog>
      )}

      <ConfirmDialog
        open={Boolean(endingWindowId)}
        title="End Maintenance Window"
        description="End this maintenance window now? Incident suppression and alert silencing will immediately terminate."
        confirmLabel="End Maintenance"
        confirmVariant="primary"
        onConfirm={performEndWindow}
        onClose={() => setEndingWindowId(null)}
      />
    </div>
  );
}

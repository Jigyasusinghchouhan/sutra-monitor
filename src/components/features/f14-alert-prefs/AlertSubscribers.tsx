"use client";

import { useEffect, useState } from "react";
import type { AlertSubscriptionRowDto } from "@/lib/features/f14-types";
import { Card, CardHeader, CardContent } from "@/components/ui/card";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import "./f14.css";

const SEVERITY_LABEL = { info: "Info+", warning: "Warning+", critical: "Critical" } as const;

/** F14 admin view (Configuration → Notifications): who gets personal alerts, for what. Read-only, no secrets. */
export function AlertSubscribers() {
  const [rows, setRows] = useState<AlertSubscriptionRowDto[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/alert-subscriptions", { cache: "no-store" })
      .then(async (r) => {
        const payload = await r.json().catch(() => null) as { success?: boolean; data?: { subscriptions: AlertSubscriptionRowDto[] }; message?: string | null } | null;
        if (!r.ok || !payload?.success || !payload.data) throw new Error(payload?.message ?? `Request failed (${r.status}).`);
        setRows(payload.data.subscriptions);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load subscribers."));
  }, []);

  return (
    <Card className="f14-subscribers">
      <CardHeader>
        <h2>Subscribers{rows ? ` (${rows.length})` : ""}</h2>
        <span className="f14-muted">Personal alerts people set up under Profile → My alerts</span>
      </CardHeader>
      {error && <CardContent><span className="f14-err">{error}</span></CardContent>}
      {!error && rows && rows.length === 0 && <CardContent><span className="f14-muted">Nobody has set up personal alerts yet.</span></CardContent>}
      {!error && rows && rows.length > 0 && (
        <div className="table-wrap" style={{ border: "none", borderRadius: 0 }}>
          <Table variant="Sutra">
            <TableHeader>
              <TableRow><TableHead>User</TableHead><TableHead>Channels</TableHead><TableHead>Servers</TableHead><TableHead>Severity</TableHead><TableHead>Events</TableHead><TableHead>Quiet hours</TableHead><TableHead>Status</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.adminId}>
                  <TableCell><span className="cell-title">{r.email}</span> <Badge variant="chip">{r.role}</Badge></TableCell>
                  <TableCell className="f14-cell-wrap">
                    <div className="f14-tags">
                      {r.personalEmail && <Badge variant="tag" title={r.personalEmail}>Email</Badge>}
                      {r.hasWebhook && <Badge variant="tag">Webhook</Badge>}
                      {!r.personalEmail && !r.hasWebhook && <span className="f14-muted">None</span>}
                    </div>
                  </TableCell>
                  <TableCell className="f14-cell-wrap">{r.serverScope === "all" ? "All servers" : r.serverNames.length > 0 ? r.serverNames.join(", ") : "—"}</TableCell>
                  <TableCell>{SEVERITY_LABEL[r.minSeverity] ?? r.minSeverity}</TableCell>
                  <TableCell className="f14-cell-wrap">{r.eventTypes.length > 0 ? r.eventTypes.join(", ") : "—"}</TableCell>
                  <TableCell className="mono">{r.quietStart && r.quietEnd ? `${r.quietStart}–${r.quietEnd} ${r.timezone}` : "—"}</TableCell>
                  <TableCell>
                    {!r.isActive ? <Badge variant="unknown">User disabled</Badge> : r.paused ? <Badge variant="warning">Paused</Badge> : <Badge variant="good">Active</Badge>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </Card>
  );
}

export default AlertSubscribers;

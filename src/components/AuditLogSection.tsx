"use client";

import { useMemo, useState, useEffect } from "react";
import { EmptyState } from "@/components/ui";
import { Pagination } from "@/components/Pagination";
import { usePagination } from "@/lib/usePagination";
import { IconDownload, IconList, IconSearch, IconX } from "@/components/icons";
import { Card, CardHeader, CardContent } from "@/components/ui/card";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

function downloadAuditCsv(records: AuditEntry[]) {
  const headers = ["Timestamp", "Actor", "Action", "Target Type", "Target ID", "Details"];
  const rows = records.map((e) => [
    `"${new Date(e.createdAt).toISOString()}"`,
    `"${(e.actorEmail ?? "System").replace(/"/g, '""')}"`,
    `"${e.action.replace(/"/g, '""')}"`,
    `"${e.targetType.replace(/"/g, '""')}"`,
    `"${(e.targetId ?? "").replace(/"/g, '""')}"`,
    `"${e.detail ? JSON.stringify(e.detail).replace(/"/g, '""') : ""}"`,
  ]);
  const csvContent = "\uFEFF" + [headers.join(","), ...rows.map((r) => r.join(","))].join("\r\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `audit-log-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}


type AuditEntry = {
  id: string;
  action: string;
  targetType: string;
  targetId: string | null;
  detail: Record<string, unknown> | null;
  createdAt: string;
  actorEmail: string | null;
};

function actionVariant(action: string): "good" | "critical" | "warning" | "chip" {
  const act = action.toLowerCase();
  if (act.includes("delete") || act.includes("remove") || act.includes("fail")) return "critical";
  if (act.includes("create") || act.includes("add") || act.includes("resolve")) return "good";
  if (act.includes("update") || act.includes("edit") || act.includes("patch")) return "chip";
  return "chip";
}

export default function AuditLogSection() {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [search, setSearch] = useState("");
  const [selectedEntry, setSelectedEntry] = useState<AuditEntry | null>(null);

  useEffect(() => {
    fetch("/api/audit-log")
      .then((r) => r.json())
      .then((p: { entries?: AuditEntry[] }) => {
        if (p.entries) setEntries(p.entries);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => {
      const actor = (e.actorEmail ?? "system").toLowerCase();
      const action = e.action.toLowerCase();
      const target = `${e.targetType} ${e.targetId ?? ""}`.toLowerCase();
      const detailStr = e.detail ? JSON.stringify(e.detail).toLowerCase() : "";
      return actor.includes(q) || action.includes(q) || target.includes(q) || detailStr.includes(q);
    });
  }, [entries, search]);

  const { page, setPage, pageSize, setPageSize, pageCount, pageItems, totalItems } = usePagination(filtered, 25);

  if (!loaded) return <Card><CardContent style={{ color: "var(--text-faint)", padding: 24 }}>Loading audit activity&hellip;</CardContent></Card>;

  if (entries.length === 0) {
    return <Card><EmptyState icon={<IconList className="icon-svg" />} title="No activity yet" body="Every create, edit, delete, and settings change made from this dashboard is recorded here." /></Card>;
  }

  return (
    <Card>
      <CardHeader style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
        <div>
          <h2>Audit log</h2>
          <span className="mono" style={{ fontSize: 11.5, color: "var(--text-faint)" }}>
            {filtered.length} of {entries.length} recorded events
          </span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <div className="global-search" style={{ maxWidth: 280, margin: 0 }}>
            <IconSearch className="icon-svg" />
            <Input
              variant="bare"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search action, actor, target…"
              aria-label="Search audit log"
            />
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => downloadAuditCsv(filtered)}
            title="Download active/filtered audit events as CSV"
          >
            <IconDownload className="icon-svg" />
            Export CSV
          </Button>
        </div>
      </CardHeader>
      <CardContent style={{ padding: 0 }}>
        <div className="table-wrap" style={{ border: "none", borderRadius: 0 }}>
          <Table variant="Sutra" className="table">
            <TableHeader>
              <TableRow>
                <TableHead>Time</TableHead>
                <TableHead>Actor</TableHead>
                <TableHead>Action</TableHead>
                <TableHead>Target</TableHead>
                <TableHead>Detail</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pageItems.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} style={{ textAlign: "center", padding: 32, color: "var(--text-faint)" }}>
                    No audit records match &ldquo;{search}&rdquo;
                  </TableCell>
                </TableRow>
              ) : (
                pageItems.map((entry) => {
                  const hasDetail = entry.detail && Object.keys(entry.detail).length > 0;
                  return (
                    <TableRow key={entry.id}>
                      <TableCell className="mono" style={{ whiteSpace: "nowrap" }}>
                        {new Date(entry.createdAt).toLocaleString()}
                      </TableCell>
                      <TableCell>
                        <span style={{ fontWeight: 500, color: "var(--text-primary)" }}>
                          {entry.actorEmail ?? "System"}
                        </span>
                      </TableCell>
                      <TableCell>
                        <Badge variant={actionVariant(entry.action)} className="mono" style={{ fontSize: 11 }}>
                          {entry.action}
                        </Badge>
                      </TableCell>
                      <TableCell className="mono" style={{ color: "var(--text-secondary)" }}>
                        {entry.targetType}
                        {entry.targetId && (
                          <span style={{ color: "var(--text-faint)" }}> &middot; {entry.targetId.slice(0, 8)}</span>
                        )}
                      </TableCell>
                      <TableCell style={{ maxWidth: 540 }}>
                        {hasDetail ? (
                          <button
                            type="button"
                            onClick={() => setSelectedEntry(entry)}
                            className="mono"
                            style={{
                              background: "none",
                              border: "none",
                              padding: 0,
                              cursor: "pointer",
                              textAlign: "left",
                              color: "var(--accent)",
                              fontSize: 11.5,
                              maxWidth: "100%",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                              display: "block",
                            }}
                            title="Click to view full event payload"
                          >
                            {JSON.stringify(entry.detail)}
                          </button>
                        ) : (
                          <span style={{ color: "var(--text-faint)" }}>—</span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
        <Pagination page={page} setPage={setPage} pageSize={pageSize} setPageSize={setPageSize} pageCount={pageCount} totalItems={totalItems} />
      </CardContent>

      {/* JSON payload detail modal */}
      {selectedEntry && (
        <Dialog open onOpenChange={(open) => { if (!open) setSelectedEntry(null); }}>
          <DialogContent variant="Sutra" asChild aria-describedby={undefined}>
            <section className="modal" style={{ maxWidth: 600 }}>
              <div className="modal-head">
                <DialogTitle variant="Sutra">Audit Event Details</DialogTitle>
                <Button variant="icon" aria-label="Close" onClick={() => setSelectedEntry(null)}>
                  <IconX />
                </Button>
              </div>
              <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, fontSize: 12.5 }}>
                  <div><strong>Action:</strong> <span className="mono">{selectedEntry.action}</span></div>
                  <div><strong>Actor:</strong> {selectedEntry.actorEmail ?? "System"}</div>
                  <div><strong>Target:</strong> <span className="mono">{selectedEntry.targetType}</span></div>
                  <div><strong>Time:</strong> <span className="mono">{new Date(selectedEntry.createdAt).toLocaleString()}</span></div>
                </div>
                <div>
                  <strong style={{ fontSize: 12, display: "block", marginBottom: 6 }}>Payload / Parameters:</strong>
                  <pre
                    className="mono"
                    style={{
                      background: "var(--surface-3)",
                      border: "1px solid var(--border)",
                      borderRadius: 6,
                      padding: "12px",
                      fontSize: 11.5,
                      maxHeight: 280,
                      overflowY: "auto",
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-all",
                      margin: 0,
                    }}
                  >
                    {JSON.stringify(selectedEntry.detail, null, 2)}
                  </pre>
                </div>
              </div>
              <div className="modal-foot">
                <Button variant="secondary" onClick={() => setSelectedEntry(null)}>Close</Button>
              </div>
            </section>
          </DialogContent>
        </Dialog>
      )}
    </Card>
  );
}

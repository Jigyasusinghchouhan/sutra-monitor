"use client";

import { useCallback, useState } from "react";
import { StatusBadge, ErrorState, EmptyState } from "@/components/ui";
import { IconZap, IconExternalLink, IconCheckCircle, IconAlertCircle, IconX } from "@/components/icons";
import { useAutoRefresh } from "@/lib/useAutoRefresh";
import { RefreshControls } from "@/components/RefreshControls";
import type { FlowerInstanceStatus, FlowerInstanceWorkers } from "@/lib/flower-monitor";
import { Button } from "@/components/ui/button";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

export default function CeleryWorkersPage() {
  const [instances, setInstances] = useState<FlowerInstanceStatus[]>([]);
  const [workerTables, setWorkerTables] = useState<FlowerInstanceWorkers[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [viewing, setViewing] = useState<FlowerInstanceStatus | null>(null);

  const fetchData = useCallback(async () => {
    const [statusResponse, workersResponse] = await Promise.all([fetch("/api/flower"), fetch("/api/flower/workers")]);
    if (!statusResponse.ok) throw new Error("Unable to read Flower monitor data.");
    const payload = await statusResponse.json() as { instances: FlowerInstanceStatus[] };
    setInstances(payload.instances ?? []);
    if (workersResponse.ok) {
      const workersPayload = await workersResponse.json() as { instances: FlowerInstanceWorkers[] };
      setWorkerTables(workersPayload.instances ?? []);
    }
    setLoaded(true);
  }, []);

  const refreshState = useAutoRefresh(fetchData);
  const error = Boolean(refreshState.lastError) && !loaded;

  const downCount = instances.filter((i) => i.down).length;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Celery Workers</h1>
          <p>Flower-reported task queue health for stage4/stage6.</p>
        </div>
        <div className="page-actions"><RefreshControls {...refreshState} /></div>
      </div>

      <div className="metric-row metric-row-3">
        <div className="metric-tile"><div className="label">Instances</div><div className="value tabular">{instances.length}</div></div>
        <div className="metric-tile"><div className="label">Down</div><div className={`value tabular ${downCount ? "critical" : "good"}`}>{downCount}</div></div>
        <div className="metric-tile"><div className="label">Healthy</div><div className="value tabular good">{instances.length - downCount}</div></div>
      </div>

      {error && <ErrorState message="Unable to read Flower monitor data." onRetry={refreshState.refresh} details={refreshState.lastError} />}

      {!error && loaded && instances.length === 0 && (
        <div className="card"><EmptyState icon={<IconZap className="icon-svg" />} title="No Flower monitor data found" body="Check that the flower-monitor timer is running on the host (apps/flower-monitor)." /></div>
      )}

      {!error && instances.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {instances.map((instance) => {
            const liveTable = workerTables.find((w) => w.name === instance.name);
            return (
              <div
                key={instance.name}
                className="card"
                style={{ borderColor: instance.down ? "var(--critical-border)" : undefined }}
              >
                <div className="card-head" style={{ alignItems: "flex-start", flexWrap: "wrap", gap: 12 }}>
                  <div>
                    <h2 style={{ textTransform: "uppercase" }}>{instance.name}</h2>
                    <a href={instance.url} target="_blank" rel="noopener noreferrer" className="mono" style={{ color: "var(--accent)", fontSize: 11.5 }}>{instance.url}</a>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <StatusBadge status={instance.down ? "critical" : "good"} label={instance.down ? "DOWN" : "HEALTHY"} />
                    {instance.url && (
                      <>
                        <Button variant={instance.down ? "danger" : "secondary"} size="sm" onClick={() => setViewing(instance)}>
                          <IconZap className="icon-svg" style={{ width: 13, height: 13 }} /> View Flower Dashboard
                        </Button>
                        <Button asChild variant="secondary" size="sm">
                          <a href={instance.url} target="_blank" rel="noopener noreferrer" title="Open in a new tab" aria-label="Open in a new tab">
                            <IconExternalLink className="icon-svg" style={{ width: 13, height: 13 }} />
                          </a>
                        </Button>
                      </>
                    )}
                  </div>
                </div>

                <div className="card-body" style={{ paddingTop: 0, display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ display: "flex", gap: 16, fontSize: 12 }}>
                    <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      {instance.httpReachable ? <IconCheckCircle className="icon-svg" style={{ width: 14, height: 14, color: "var(--good-text)" }} /> : <IconAlertCircle className="icon-svg" style={{ width: 14, height: 14, color: "var(--critical-text)" }} />}
                      <span style={{ color: instance.httpReachable ? "var(--text-faint)" : "var(--critical-text)", fontWeight: instance.httpReachable ? 400 : 700 }}>HTTP Reachability</span>
                    </span>
                  </div>

                  {liveTable?.error ? (
                    <div style={{ color: "var(--critical-text)", fontSize: 12 }}>Could not reach Flower: {liveTable.error}</div>
                  ) : liveTable && liveTable.workers.length > 0 ? (
                    <div className="table-wrap">
                      <Table variant="Sutra">
                        <TableHeader>
                          <TableRow>
                            <TableHead>Worker</TableHead><TableHead>Status</TableHead><TableHead>Active</TableHead><TableHead>Processed</TableHead><TableHead>Failed</TableHead><TableHead>Succeeded</TableHead><TableHead>Retried</TableHead><TableHead>Load Average</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {liveTable.workers.map((worker) => (
                            <TableRow key={worker.worker}>
                              <TableCell className="mono">{worker.worker}</TableCell>
                              <TableCell><StatusBadge status={worker.up ? "good" : "critical"} label={worker.up ? "UP" : "DOWN"} /></TableCell>
                              <TableCell className="mono">{worker.active}</TableCell>
                              <TableCell className="mono">{worker.processed}</TableCell>
                              <TableCell className="mono" style={{ color: worker.failed > 0 ? "var(--critical-text)" : undefined }}>{worker.failed}</TableCell>
                              <TableCell className="mono">{worker.succeeded}</TableCell>
                              <TableCell className="mono">{worker.retried}</TableCell>
                              <TableCell className="mono">{worker.loadAverage}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  ) : (
                    <div style={{ color: "var(--text-faint)", fontSize: 12 }}>No live worker data yet.</div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {viewing && (
        <Dialog open onOpenChange={(open) => { if (!open) setViewing(null); }}>
          <DialogContent variant="Sutra" asChild aria-describedby={undefined}>
            <section className="modal" style={{ maxWidth: "min(96vw, 1600px)", width: "100%", height: "85vh", display: "flex", flexDirection: "column" }}>
              <div className="modal-head">
                <DialogTitle variant="Sutra">Flower &mdash; {viewing.name}</DialogTitle>
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <Button asChild variant="secondary" size="sm">
                    <a href={viewing.url} target="_blank" rel="noopener noreferrer">
                      <IconExternalLink className="icon-svg" style={{ width: 12, height: 12 }} /> Open in new tab
                    </a>
                  </Button>
                  <Button variant="icon" aria-label="Close" onClick={() => setViewing(null)}><IconX /></Button>
                </div>
              </div>
              <div style={{ padding: "0 16px", color: "var(--text-faint)", fontSize: 11 }}>
                If the embed prompts for a login, use <strong>admin / admin</strong> &mdash; some browsers don&apos;t honor credentials embedded in the URL for framed pages.
              </div>
              <div style={{ flex: 1, minHeight: 0, padding: "12px 16px 16px" }}>
                <iframe
                  src={viewing.url}
                  title={`Flower - ${viewing.name}`}
                  style={{ width: "100%", height: "100%", border: "1px solid var(--border)", borderRadius: 8, background: "var(--surface-1)" }}
                />
              </div>
            </section>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
